"""通话转发服务的防回退检查：管理端口只能绑本机、资源上限不能丢、Nginx 只露两组地址、版本写死。"""
import re
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


def read(name: str) -> str:
    """去掉注释再查，免得说明文字里写到的端口和地址被当成配置。"""
    lines = (HERE / name).read_text(encoding="utf-8").splitlines()
    return "\n".join(line for line in lines if not line.lstrip().startswith("#"))


class LiveKitConfigTests(unittest.TestCase):
    def test_only_media_ports_are_public(self):
        ports = re.findall(r'^\s+- "((?:[\d.]+:)?\d+:\d+(?:/\w+)?)"$', read("compose.yml"), re.M)
        self.assertEqual(ports, ["127.0.0.1:7880:7880", "7881:7881/tcp", "7882:7882/udp"])

    def test_container_is_limited_and_pinned(self):
        compose = read("compose.yml")
        self.assertRegex(compose, r"mem_limit: \d+m")
        self.assertRegex(compose, r"cpus: [\d.]+")
        self.assertRegex(compose, r"image: livekit/livekit-server:v[\d.]+@sha256:[0-9a-f]{64}\n")

    def test_rooms_are_only_created_by_the_chat_service(self):
        config = read("livekit.yaml")
        self.assertRegex(config, r"auto_create: false")
        self.assertRegex(config, r"udp_port: 7882")
        self.assertRegex(config, r"tcp_port: 7881")
        # 密钥只从 .env 来。
        self.assertNotIn("keys:", config)

    def test_nginx_exposes_only_signalling_and_the_restricted_admin_api(self):
        conf = read("edge-nginx/rtc.conf")
        self.assertEqual(re.findall(r"location\s+(\S+)\s*\{", conf), ["/rtc", "/twirp/livekit.RoomService/", "/"])
        admin = conf[conf.index("location /twirp/"):conf.index("location / {")]
        self.assertRegex(admin, r"allow [^;]+;\s*deny all;")
        self.assertRegex(conf, r"location\s*/\s*\{\s*return 404;\s*\}")
        # 进房令牌在查询串里，不能进日志。
        self.assertIn("access_log off;", conf)
        self.assertIn("error_log /dev/null;", conf)

    def test_acme_site_only_serves_challenge_path(self):
        conf = read("edge-nginx/rtc-acme.conf")
        self.assertEqual(re.findall(r"location\s+(\S+)\s*\{", conf), ["/.well-known/acme-challenge/", "/"])
        self.assertRegex(conf, r"location\s*/\s*\{\s*return 404;\s*\}")

    def test_example_has_no_values(self):
        self.assertEqual(
            [line for line in read("env.example").splitlines() if line],
            ["HBRTC_PUBLIC_IP=", "HBRTC_API_KEY=", "HBRTC_API_SECRET="])


if __name__ == "__main__":
    unittest.main()
