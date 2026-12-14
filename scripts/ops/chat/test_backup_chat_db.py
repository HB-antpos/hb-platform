import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

import backup_chat_db as backup

NOW = datetime(2026, 12, 14, 17, 30, tzinfo=timezone.utc)
CONFIG = {
    "HBCHAT_BACKUP_COS_BUCKET": "chat-1300000000",
    "HBCHAT_BACKUP_COS_REGION": "ap-singapore",
    "HBCHAT_BACKUP_COS_SECRET_ID": "secret-id",
    "HBCHAT_BACKUP_COS_SECRET_KEY": "secret-key",
}


class FakeConnection:
    def __init__(self, status):
        self.status = status
        self.requests = []

    def __call__(self, host, timeout):
        self.host = host
        return self

    def request(self, method, path, body, headers):
        self.requests.append((method, path, body.read(), headers))

    def getresponse(self):
        return mock.Mock(status=self.status)

    def close(self):
        pass


class CosTests(unittest.TestCase):
    def test_签名与主后台的实现逐字一致(self):
        # 期望值来自 BlazorApp.Api.Tests/TencentCloudUploadServiceTests.cs（同一组假凭据和时间）。
        authorization = backup.cos_authorization(
            "put",
            "/mobile-app-builds/production/build-123.apk",
            {"Content-Type": "application/vnd.android.package-archive",
             "Host": "hb-sales-2019-1300114625.cos.ap-singapore.myqcloud.com"},
            "secret-id", "secret-key", 1782172800, 900)
        self.assertIn("q-header-list=content-type;host&", authorization)
        self.assertTrue(authorization.endswith("q-signature=8f1d72f7dee4b67d038564b34d71299f8a5ddf52"))

    def test_上传到备份前缀_失败要报错(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "hbchat-20261214T173000Z.dump"
            path.write_bytes(b"dump")
            connection = FakeConnection(200)
            backup.upload(path, CONFIG, NOW, connection)
            method, key, body, headers = connection.requests[0]
            self.assertEqual(("PUT", "/db-backups/hbchat-20261214T173000Z.dump", b"dump"), (method, key, body))
            self.assertEqual("chat-1300000000.cos.ap-singapore.myqcloud.com", connection.host)
            self.assertEqual("4", headers["Content-Length"])
            self.assertNotIn("secret-key", str(headers))

            with self.assertRaisesRegex(RuntimeError, "HTTP 403"):
                backup.upload(path, CONFIG, NOW, FakeConnection(403))


class RetentionTests(unittest.TestCase):
    def test_只挑自己生成的过期文件_最新一份永远留着(self):
        names = [
            "hbchat-20261201T173000Z.dump", "hbchat-20261207T172959Z.dump", "hbchat-20261207T173000Z.dump",
            "hbchat-20261214T173000Z.dump", "hbchat-20261201T173000Z.partial", "before-upgrade.dump", ".lock",
        ]
        self.assertEqual(
            ["hbchat-20261201T173000Z.dump", "hbchat-20261207T172959Z.dump"], backup.expired_backups(names, NOW, 7))
        self.assertEqual([], backup.expired_backups(["hbchat-20200101T000000Z.dump"], NOW, 7))


class MainTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.old = self.directory / "hbchat-20200101T000000Z.dump"
        self.old.write_bytes(b"old")
        self.env = self.directory / "backup.env"
        self.env.write_text("# 说明\n" + "\n".join(f"{key}={value}" for key, value in CONFIG.items()), encoding="utf-8")

    def run_main(self, listing, upload):
        def fake_docker(command, stdout, check, stdin=None):
            if "pg_dump" in command:
                stdout.write(b"dump")
                return None
            return mock.Mock(stdout=listing)

        with mock.patch.object(backup.subprocess, "run", side_effect=fake_docker), \
                mock.patch.object(backup, "upload", side_effect=upload), mock.patch("builtins.print"):
            backup.main(["--directory", str(self.directory), "--env-file", str(self.env)])

    def test_成功后才删旧备份(self):
        self.run_main(b"1; TABLE DATA public message hbchat", None)
        self.assertFalse(self.old.exists())
        self.assertEqual(1, len(list(self.directory.glob("*.dump"))))

    def test_上传失败_旧备份和新备份都留着(self):
        with self.assertRaises(RuntimeError):
            self.run_main(b"1; TABLE DATA public message hbchat", RuntimeError("上传失败"))
        self.assertEqual(2, len(list(self.directory.glob("*.dump"))))

    def test_导出内容不对_不留半截文件_也不动旧备份(self):
        with self.assertRaisesRegex(RuntimeError, "没有消息表"):
            self.run_main(b"", None)
        self.assertEqual([self.old], list(self.directory.glob("hbchat-*")))

    def test_缺配置直接报错_写明缺哪一项(self):
        self.env.write_text("HBCHAT_BACKUP_COS_BUCKET=x", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "HBCHAT_BACKUP_COS_SECRET_KEY"):
            self.run_main(b"", None)


if __name__ == "__main__":
    unittest.main()
