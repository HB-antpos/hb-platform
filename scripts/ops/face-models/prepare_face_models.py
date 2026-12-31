#!/usr/bin/env python3
# 准备人脸接收服务本地引擎的模型目录（docs/plans/2026-12-03-face-match-aws-self-hosted.md，部署见 docs/runbooks/face-ingest.md）。
#
# 做的事：
#   1. 按固定版本下载两份模型，逐个核对大小与 SHA-256（与阶段 0 评测、本地引擎对照测试用的是同一份）：
#      - YuNet 人脸检测（MIT）：OpenCV Zoo 提交 f12e127 的 face_detection_yunet_2023mar.onnx
#      - AuraFace-v1 人脸特征（Apache-2.0）：Hugging Face fal/AuraFace-v1 版本 af6d057 的 glintr100.onnx
#      不下载 AuraFace 包里的其它文件（scrfd 等检测器来自 InsightFace，不可商用）。
#   2. 用 scripts/ops/face-eval/make_dynamic_yunet.py 把 YuNet 转成输入尺寸可变的版本，并核对转换结果的 SHA-256。
#   3. 输出目录里只放本地引擎要的两个文件：yunet_dynamic.onnx、auraface.onnx，外加 MANIFEST.txt（来源与哈希）。
#      先写临时文件、全部核对通过再改名，中途失败不会留下半套模型。
#
# 用法（任意装了 Python 3.10+ 的机器；模型不是密钥，可以在本机准备好再拷到服务器）：
#   python3 -m venv .venv && .venv/bin/pip install -r scripts/ops/face-models/requirements.txt
#   .venv/bin/python scripts/ops/face-models/prepare_face_models.py /opt/hb-face-models
# 已经下载过的原始文件放在 <输出目录>/.download/，再次运行时核对通过就直接复用。
#
# 任何一步核对不通过都以非 0 退出、不写最终文件。--allow-unpinned-conversion 只放宽「转换结果哈希」这一项
# （换了 onnx 版本时字节可能不同），放宽后必须按 runbook 跑一遍模型对照测试再上线。
import argparse
import hashlib
import os
import pathlib
import shutil
import subprocess
import sys
import urllib.request

YUNET = {
    "name": "yunet.onnx",
    "url": "https://media.githubusercontent.com/media/opencv/opencv_zoo/"
           "f12e12798e8314f7c074a6656816c048dcc95b7a/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
    "size": 232589,
    "sha256": "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
}
AURAFACE = {
    "name": "auraface.onnx",
    "url": "https://huggingface.co/fal/AuraFace-v1/resolve/af6d057c9b0ec4071d4c49c80e3539258798b609/glintr100.onnx",
    "size": 260694151,
    "sha256": "a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60",
}
# make_dynamic_yunet.py 在 onnx==1.23.2 下的输出（转换只改尺寸声明，结果是确定的；本机重复转换两次字节相同）。
EXPECTED_DYNAMIC_SHA256 = "5a7616f989621786270204329626ca6faa9bf22c139fb23d21de25441c07ae11"

CONVERTER = pathlib.Path(__file__).resolve().parents[1] / "face-eval" / "make_dynamic_yunet.py"


def sha256_of(path: pathlib.Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fetch(spec: dict, download_dir: pathlib.Path) -> pathlib.Path:
    target = download_dir / spec["name"]
    if target.exists() and target.stat().st_size == spec["size"] and sha256_of(target) == spec["sha256"]:
        print(f"reuse    {spec['name']} (verified)")
        return target

    partial = target.with_suffix(".part")
    print(f"download {spec['name']} from {spec['url']}")
    request = urllib.request.Request(spec["url"], headers={"User-Agent": "hb-face-models-prepare"})
    digest = hashlib.sha256()
    size = 0
    with urllib.request.urlopen(request, timeout=60) as response, partial.open("wb") as output:
        for chunk in iter(lambda: response.read(1024 * 1024), b""):
            output.write(chunk)
            digest.update(chunk)
            size += len(chunk)
            if size > spec["size"]:
                break

    # 关键逻辑：大小或哈希任何一项对不上都不用这份文件——上游被替换、下载被截断、链路被篡改都会在这里被挡住。
    if size != spec["size"] or digest.hexdigest() != spec["sha256"]:
        partial.unlink(missing_ok=True)
        sys.exit(f"ERROR {spec['name']}: size {size} / sha256 {digest.hexdigest()} does not match the pinned "
                 f"{spec['size']} / {spec['sha256']}")

    partial.replace(target)
    print(f"verified {spec['name']} sha256={spec['sha256']}")
    return target


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare the local face engine model directory.")
    parser.add_argument("output", type=pathlib.Path, help="model directory to create / update, e.g. /opt/hb-face-models")
    parser.add_argument("--allow-unpinned-conversion", action="store_true",
                        help="accept a YuNet conversion whose bytes differ from the pinned hash (then run the model parity tests)")
    args = parser.parse_args()

    output = args.output.resolve()
    download_dir = output / ".download"
    download_dir.mkdir(parents=True, exist_ok=True)

    yunet = fetch(YUNET, download_dir)
    auraface = fetch(AURAFACE, download_dir)

    staged_yunet = output / "yunet_dynamic.onnx.tmp"
    subprocess.run([sys.executable, str(CONVERTER), str(yunet), str(staged_yunet)], check=True)
    dynamic_sha = sha256_of(staged_yunet)
    if dynamic_sha != EXPECTED_DYNAMIC_SHA256:
        if not args.allow_unpinned_conversion:
            staged_yunet.unlink(missing_ok=True)
            sys.exit(f"ERROR yunet_dynamic.onnx sha256 {dynamic_sha} != pinned {EXPECTED_DYNAMIC_SHA256}. "
                     "Install the pinned onnx version (requirements.txt), or pass --allow-unpinned-conversion "
                     "and run the model parity tests before using the result.")
        print(f"WARNING yunet_dynamic.onnx sha256 {dynamic_sha} differs from the pinned conversion; run the model parity tests.")

    staged_auraface = output / "auraface.onnx.tmp"
    shutil.copyfile(auraface, staged_auraface)
    if sha256_of(staged_auraface) != AURAFACE["sha256"]:
        staged_auraface.unlink(missing_ok=True)
        sys.exit("ERROR auraface.onnx changed while copying")

    manifest = output / "MANIFEST.txt.tmp"
    manifest.write_text(
        "# Prepared by scripts/ops/face-models/prepare_face_models.py\n"
        f"yunet_dynamic.onnx  sha256={dynamic_sha}  from {YUNET['url']} (sha256={YUNET['sha256']}) via make_dynamic_yunet.py\n"
        f"auraface.onnx       sha256={AURAFACE['sha256']}  from {AURAFACE['url']}\n",
        encoding="utf-8",
    )

    # 全部核对通过才换上最终文件名。模型不是密钥：文件 0644、目录 0755，容器里的 appuser（uid 1000）只读挂载即可。
    for staged in (staged_yunet, staged_auraface, manifest):
        os.chmod(staged, 0o644)
        staged.replace(staged.with_suffix(""))
    os.chmod(output, 0o755)
    print(f"ready    {output}")
    print(f"         yunet_dynamic.onnx sha256={dynamic_sha}")
    print(f"         auraface.onnx      sha256={AURAFACE['sha256']}")


if __name__ == "__main__":
    main()
