# yunet_dynamic.onnx

找脸模型 YuNet，来自 OpenCV Zoo（`face_detection_yunet`），MIT 许可。用 `scripts/ops/face-eval/make_dynamic_yunet.py`
转成输入尺寸可变的版本，和人脸接收服务用的是同一个文件。

- 大小：229,797 字节
- SHA-256：`5a7616f989621786270204329626ca6faa9bf22c139fb23d21de25441c07ae11`

只用来判断员工头像里脸的位置和大小，不提取人脸特征，不做比对。
