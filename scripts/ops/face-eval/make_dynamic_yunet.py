# 把 YuNet 检测模型改成「输入尺寸可变」的版本，供 C# 本地引擎（ONNX Runtime）使用。
#
# 为什么要改：官方模型文件把输入尺寸写死成 640×640。OpenCV 会忽略这个声明、按图片实际尺寸运行；
# ONNX Runtime 则严格按声明校验。如果把小图贴到 640×640 的黑底上再检测，对「人脸顶满画面」的图
# 关键点会偏，算出的人脸特征与阶段 0 评测不一致（实测相似度只有 0.946）。改成可变尺寸后，
# 两边检出的关键点相差不到万分之一像素。
#
# 只改输入 / 输出的尺寸声明，不改任何权重和运算。YuNet 为 MIT 许可，允许修改与再分发。
#
# 用法：python make_dynamic_yunet.py <原始 yunet.onnx> <输出 yunet_dynamic.onnx>
import sys, onnx
source, target = sys.argv[1], sys.argv[2]
model = onnx.load(source)
dims = model.graph.input[0].type.tensor_type.shape.dim
for index, name in ((2, "height"), (3, "width")):
    dims[index].ClearField("dim_value"); dims[index].dim_param = name
for output in model.graph.output:
    cells = output.type.tensor_type.shape.dim[1]
    cells.ClearField("dim_value"); cells.dim_param = "cells_" + output.name
del model.graph.value_info[:]
onnx.checker.check_model(model)
onnx.save(model, target)
print("written", target)
