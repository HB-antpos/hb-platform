# 人脸比对模型离线评测脚本

配套文档：`docs/plans/2026-12-03-face-match-phase0-eval-results.md`（阶段 0 结果）、`docs/plans/2026-12-03-face-match-aws-self-hosted.md`（方案）。

用留存的门店抓拍人脸小图，离线对比开源模型（YuNet + AuraFace / SFace）与腾讯云当时的判定。**不改动线上任何东西。**

| 脚本 | 在哪运行 | 作用 |
|---|---|---|
| `p0_manifest.py` | 操作者电脑（只读连生产库） | 导出抓拍清单与腾讯云判定，并输出「本地文件名 + 对象键」 |
| `p0_hits.py` | 操作者电脑（只读连生产库） | 导出名单命中各自对应的抓拍 |
| `p0_presign.py` | 存放存储密钥的服务器 | 为对象键生成限时下载链接；密钥不离开该服务器 |
| `p0_extract.py` | 临时评测机器 | 检测、对齐、提取特征，记录耗时 |
| `p0_analyze.py` | 临时评测机器 | 汇总：检出率、名单区分度、去重一致率 |
| `p0_extra.py` | 临时评测机器 | 补充：高相似未报抓拍核对、质量门槛测算 |
| `make_dynamic_yunet.py` | 任意有 Python 的机器 | 把官方 YuNet 模型转成输入尺寸可变的版本；C# 本地引擎必须用转换后的文件 |
| `parity_reference.py` | 开发机 | 用公开照片生成「对照样例」，供 C# 本地引擎的对照测试核对实现是否与评测一致 |

注意：

- `p0_manifest.py`、`p0_hits.py` 需要环境变量 `HB_DEV_APPSETTINGS` 指向主 API 的 `appsettings.Development.json`，并且只做查询。
- 图片与人脸特征只放在临时评测机器上，评测结束随机器一起删除；带回来的只有汇总数字。
- 脚本里的门店编号、起始日期、分片数是按 2026-12-03 那次评测写死的，再用时按需修改。

## C# 本地引擎的对照测试

本地引擎（`services/backend/BlazorApp.FaceIngest/LocalEngine`）的流程必须和这里的评测脚本一致，否则阶段 0 标定的阈值不能沿用。模型文件有两百多兆、不进仓库，所以对照测试只在准备好模型的机器上运行：

1. 准备一个模型目录，放入 `yunet.onnx`（OpenCV Zoo 的 `face_detection_yunet_2023mar.onnx`）和 `auraface.onnx`（AuraFace-v1 的 `glintr100.onnx`）。
2. `python make_dynamic_yunet.py <模型目录>/yunet.onnx <模型目录>/yunet_dynamic.onnx`
3. `python parity_reference.py <模型目录> <样例目录> <含人脸的公开照片>`
4. 设置环境变量 `HB_FACE_MODEL_DIR=<模型目录>`、`HB_FACE_PARITY_DIR=<样例目录>` 后运行 `dotnet test BlazorApp.FaceIngest.Tests -p:HbFaceModelTests=true --filter LocalFaceEngineModelTests`。

这两项测试所在的文件默认不参与编译（CI 上没有模型，也不允许出现跳过的测试），所以必须带上 `-p:HbFaceModelTests=true` 才会运行。Python 依赖：`onnx`、`onnxruntime`、`opencv-python-headless`、`numpy`。
