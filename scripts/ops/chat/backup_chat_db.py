#!/usr/bin/env python3
"""群聊库每晚备份：导出 → 核对能读 → 传到腾讯云 COS 私有桶 → 删掉本机过期的旧备份。

在群聊机器上由 cron 用 root 运行，只用标准库。步骤见 docs/runbooks/chat-service.md。
任何一步失败都以非 0 退出，而且不删旧备份。
"""

import argparse
import base64
import fcntl
import hashlib
import hmac
import http.client
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

CONTAINER = "hb-chat-postgres"
DATABASE = "hbchat"
COS_PREFIX = "db-backups/"
# 只认自己生成的文件名，目录里的其他文件一律不碰。
BACKUP_NAME = re.compile(r"^hbchat-(\d{8}T\d{6}Z)\.dump$")
COS_KEYS = ("HBCHAT_BACKUP_COS_BUCKET", "HBCHAT_BACKUP_COS_REGION", "HBCHAT_BACKUP_COS_SECRET_ID", "HBCHAT_BACKUP_COS_SECRET_KEY")


def read_env_file(path):
    values = {}
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            key, separator, value = line.partition("=")
            if separator:
                values[key.strip()] = value.strip()
    missing = [key for key in COS_KEYS if not values.get(key)]
    if missing:
        raise ValueError(f"{path} 缺少配置: {', '.join(missing)}")
    return values


def cos_authorization(method, path, headers, secret_id, secret_key, start, seconds):
    """腾讯云 COS XML API 签名，与主后台 TencentCloudUploadService 同一算法（COS 只支持 sha1）。"""

    def encode(value):
        return quote(value, safe="-_.~")

    def hmac_sha1(key, text):
        return hmac.new(key.encode(), text.encode(), hashlib.sha1).hexdigest()

    pairs = sorted((encode(key.lower()), encode(value)) for key, value in headers.items())
    header_text = "&".join(f"{key}={value}" for key, value in pairs)
    key_time = f"{start};{start + seconds}"
    http_string = f"{method.lower()}\n{path}\n\n{header_text}\n"
    string_to_sign = f"sha1\n{key_time}\n{hashlib.sha1(http_string.encode()).hexdigest()}\n"
    signature = hmac_sha1(hmac_sha1(secret_key, key_time), string_to_sign)
    return (
        f"q-sign-algorithm=sha1&q-ak={secret_id}&q-sign-time={key_time}&q-key-time={key_time}"
        f"&q-header-list={';'.join(key for key, _ in pairs)}&q-url-param-list=&q-signature={signature}"
    )


def dump_database(directory, now):
    """先写成 .partial，核对过再改名：看到 .dump 就说明它是完整的。"""
    target = directory / f"hbchat-{now:%Y%m%dT%H%M%SZ}.dump"
    partial = target.with_suffix(".partial")
    try:
        with open(partial, "xb") as output:
            subprocess.run(
                ["docker", "exec", CONTAINER, "pg_dump", "--username", "postgres", "--format", "custom", DATABASE],
                stdout=output, check=True)
            output.flush()
            os.fsync(output.fileno())
        with open(partial, "rb") as source:
            listing = subprocess.run(
                ["docker", "exec", "--interactive", CONTAINER, "pg_restore", "--list"],
                stdin=source, stdout=subprocess.PIPE, check=True).stdout.decode()
        if "TABLE DATA public message " not in listing:
            raise RuntimeError("导出的文件里没有消息表，不当成有效备份")
        partial.rename(target)
    finally:
        partial.unlink(missing_ok=True)
    return target


def upload(path, config, now, connect=http.client.HTTPSConnection):
    host = f"{config['HBCHAT_BACKUP_COS_BUCKET']}.cos.{config['HBCHAT_BACKUP_COS_REGION']}.myqcloud.com"
    key = f"/{COS_PREFIX}{path.name}"
    md5 = hashlib.md5()
    with open(path, "rb") as source:
        while chunk := source.read(1024 * 1024):
            md5.update(chunk)
    # Content-MD5 让 COS 核对收到的内容，传坏了直接拒收。
    headers = {"Host": host, "Content-MD5": base64.b64encode(md5.digest()).decode()}
    authorization = cos_authorization(
        "PUT", key, headers, config["HBCHAT_BACKUP_COS_SECRET_ID"], config["HBCHAT_BACKUP_COS_SECRET_KEY"],
        int(now.timestamp()) - 60, 3600)
    connection = connect(host, timeout=300)
    try:
        with open(path, "rb") as source:
            connection.request("PUT", key, body=source, headers={
                **headers, "Content-Length": str(path.stat().st_size), "Authorization": authorization})
            response = connection.getresponse()
            response.read()
        if response.status != 200:
            raise RuntimeError(f"上传 COS 失败: HTTP {response.status}")
    finally:
        connection.close()


def expired_backups(names, now, keep_days):
    """返回过期的备份名。最新的一份永远不算过期，哪怕时钟或保留天数配错了。"""
    backups = sorted(name for name in names if BACKUP_NAME.match(name))
    limit = now - timedelta(days=keep_days)
    return [
        name for name in backups[:-1]
        if datetime.strptime(BACKUP_NAME.match(name).group(1), "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc) < limit
    ]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=Path("/srv/hb-chat/backups"))
    parser.add_argument("--env-file", type=Path, default=Path("/srv/hb-chat/backup.env"))
    parser.add_argument("--keep-days", type=int, default=7)
    parser.add_argument("--local-only", action="store_true", help="只导出到本机，不上传也不删旧备份")
    options = parser.parse_args(argv)
    if options.keep_days < 1:
        parser.error("--keep-days 至少是 1")

    # 聊天内容是敏感数据：新建的文件只有 root 能读。
    os.umask(0o077)
    started = time.monotonic()
    config = None if options.local_only else read_env_file(options.env_file)
    with open(options.directory / ".lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        now = datetime.now(timezone.utc)
        backup = dump_database(options.directory, now)
        print(f"已导出 {backup.name}，{backup.stat().st_size} 字节")
        if config:
            upload(backup, config, now)
            print("已上传 COS")
            for name in expired_backups(os.listdir(options.directory), now, options.keep_days):
                (options.directory / name).unlink()
                print(f"已删除过期备份 {name}")
    print(f"备份完成，用时 {time.monotonic() - started:.0f} 秒")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError, http.client.HTTPException) as error:
        print(f"备份失败: {error}", file=sys.stderr)
        sys.exit(1)
