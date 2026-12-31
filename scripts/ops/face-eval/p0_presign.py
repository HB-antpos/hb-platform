# 在新加坡服务器上运行：从主后台容器的环境变量取对象存储只读凭据（不打印、不落盘），
# 为标准输入里的每个对象键生成限时下载链接。凭据不离开这台服务器。
# 用法：python3 p0_presign.py <有效秒数> [--probe]   （--probe 只对第一条做一次 1 字节读取，输出状态码）
import hashlib, hmac, re, subprocess, sys, time, urllib.error, urllib.parse, urllib.request
ttl = int(sys.argv[1]); probe = "--probe" in sys.argv
env = subprocess.run(["sudo", "docker", "inspect", "hb-platform-vite-api", "--format", "{{range .Config.Env}}{{println .}}{{end}}"],
                     capture_output=True, text=True, check=True).stdout
cfg = dict(line.split("=", 1) for line in env.splitlines() if line.startswith(("FaceCapture__Cos__", "TencentCloud__Secret")) and "=" in line)
# 与主后台同一规则：人脸专用密钥两个都为空时，回退主后台的 TencentCloud 密钥
sid, skey = cfg.get("FaceCapture__Cos__SecretId", ""), cfg.get("FaceCapture__Cos__SecretKey", "")
if not sid and not skey:
    sid, skey = cfg["TencentCloud__SecretId"], cfg["TencentCloud__SecretKey"]
host = f'{cfg["FaceCapture__Cos__Bucket"]}.cos.{cfg["FaceCapture__Cos__Region"]}.myqcloud.com'
now = int(time.time()); key_time = f"{now - 60};{now + ttl}"
sign_key = hmac.new(skey.encode(), key_time.encode(), hashlib.sha1).hexdigest()
def presign(key):
    path = "/" + key.lstrip("/")
    http_string = f"get\n{path}\n\n\n"
    to_sign = f"sha1\n{key_time}\n{hashlib.sha1(http_string.encode()).hexdigest()}\n"
    sig = hmac.new(sign_key.encode(), to_sign.encode(), hashlib.sha1).hexdigest()
    return (f"https://{host}{urllib.parse.quote(path)}?q-sign-algorithm=sha1&q-ak={sid}&q-sign-time={urllib.parse.quote(key_time, safe='')}"
            f"&q-key-time={urllib.parse.quote(key_time, safe='')}&q-header-list=&q-url-param-list=&q-signature={sig}")
pairs = [line.rstrip("\n").split("\t", 1) for line in sys.stdin if "\t" in line]
keys = [k for _, k in pairs]
if probe:
    req = urllib.request.Request(presign(keys[0]), headers={"Range": "bytes=0-0"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            print("probe status", r.status, "content-range", r.headers.get("Content-Range", "").split("/")[-1], "bytes total")
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        m = re.search(r"<Code>([^<]+)</Code>", body)
        print("probe status", e.code, m.group(1) if m else "")
else:
    for name, k in pairs:
        print(name + "\t" + presign(k))
