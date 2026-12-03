# prepare_face_models.py 的下载核对逻辑：大小 / 哈希任何一项不对都拒绝、不留文件；已核对过的文件直接复用。
# 用 file:// 地址代替真实下载，不联网、不需要 onnx。CI：python3 -B -m unittest discover -s scripts/ops/face-models -p "test_*.py"
import hashlib
import pathlib
import tempfile
import unittest

import prepare_face_models as prepare


class FetchTests(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self._temp.name)
        self.source = self.root / "upstream.onnx"
        self.content = b"model-bytes-" * 100
        self.source.write_bytes(self.content)
        self.download_dir = self.root / ".download"
        self.download_dir.mkdir()

    def tearDown(self):
        self._temp.cleanup()

    def spec(self, size=None, sha256=None, url=None):
        return {
            "name": "model.onnx",
            "url": url or self.source.as_uri(),
            "size": len(self.content) if size is None else size,
            "sha256": hashlib.sha256(self.content).hexdigest() if sha256 is None else sha256,
        }

    def leftovers(self):
        return sorted(path.name for path in self.download_dir.iterdir())

    def test_downloads_and_verifies(self):
        path = prepare.fetch(self.spec(), self.download_dir)

        self.assertEqual(self.content, path.read_bytes())
        self.assertEqual(["model.onnx"], self.leftovers())

    def test_rejects_wrong_size_and_leaves_nothing(self):
        with self.assertRaises(SystemExit):
            prepare.fetch(self.spec(size=len(self.content) - 1), self.download_dir)

        self.assertEqual([], self.leftovers())

    def test_rejects_wrong_hash_and_leaves_nothing(self):
        # 大小相同、内容被换过：只有哈希能挡住。
        with self.assertRaises(SystemExit):
            prepare.fetch(self.spec(sha256="0" * 64), self.download_dir)

        self.assertEqual([], self.leftovers())

    def test_reuses_a_verified_download_without_fetching(self):
        prepare.fetch(self.spec(), self.download_dir)
        missing = (self.root / "gone.onnx").as_uri()

        # 地址已经不可用：能返回说明根本没有再去下载。
        path = prepare.fetch(self.spec(url=missing), self.download_dir)

        self.assertEqual(self.content, path.read_bytes())

    def test_redownloads_when_the_cached_file_is_corrupted(self):
        prepare.fetch(self.spec(), self.download_dir)
        (self.download_dir / "model.onnx").write_bytes(b"x" * len(self.content))

        path = prepare.fetch(self.spec(), self.download_dir)

        self.assertEqual(self.content, path.read_bytes())

    def test_pinned_specs_are_well_formed(self):
        for spec in (prepare.YUNET, prepare.AURAFACE):
            self.assertRegex(spec["sha256"], r"^[0-9a-f]{64}$")
            self.assertTrue(spec["url"].startswith("https://"))
            # 地址里必须带固定版本（提交号），不能指向会变的 main 分支。
            self.assertNotIn("/main/", spec["url"])
        self.assertRegex(prepare.EXPECTED_DYNAMIC_SHA256, r"^[0-9a-f]{64}$")


if __name__ == "__main__":
    unittest.main()
