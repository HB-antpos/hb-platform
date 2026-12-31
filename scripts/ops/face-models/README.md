# 人脸接收服务本地引擎的模型

`prepare_face_models.py` 按固定版本下载两份模型、逐个核对大小与 SHA-256、把 YuNet 转成输入尺寸可变的版本，
写出本地引擎要的模型目录（`yunet_dynamic.onnx`、`auraface.onnx`、`MANIFEST.txt`）。

```bash
python3 -m venv .venv && .venv/bin/pip install -r scripts/ops/face-models/requirements.txt
.venv/bin/python scripts/ops/face-models/prepare_face_models.py /opt/hb-face-models
```

| 文件 | 来源（固定版本） | 许可 | SHA-256 |
| --- | --- | --- | --- |
| `yunet.onnx`（下载） | OpenCV Zoo 提交 `f12e12798e8314f7c074a6656816c048dcc95b7a` 的 `face_detection_yunet_2023mar.onnx` | MIT | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` |
| `yunet_dynamic.onnx`（转换，`onnx==1.23.2`） | 由上面一行经 `scripts/ops/face-eval/make_dynamic_yunet.py` 转换 | MIT | `5a7616f989621786270204329626ca6faa9bf22c139fb23d21de25441c07ae11` |
| `auraface.onnx` | Hugging Face `fal/AuraFace-v1` 版本 `af6d057c9b0ec4071d4c49c80e3539258798b609` 的 `glintr100.onnx` | Apache-2.0 | `a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60` |

- 这三个哈希与阶段 0 评测（`docs/plans/2026-12-03-face-match-phase0-eval-results.md`）、本地引擎对照测试用的是同一份；
  接收服务启动时也会核对（`LocalFaceEngineHost.EvaluatedDetectorSha256` / `EvaluatedEmbeddingSha256`），不一致时记 Warning。
- AuraFace 包里的 `scrfd_10g_bnkps.onnx` 等其它文件来自 InsightFace，不可商用，不下载、不使用。
- 换模型 = 换阈值的依据：必须先重新做评测，再改这里的版本与哈希、改接收服务里的两个常量。
- 部署步骤见 `docs/runbooks/face-ingest.md` 17.13。
