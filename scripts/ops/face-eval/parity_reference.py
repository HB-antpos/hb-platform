# 生成「对照样例」：同一张图由 Python + OpenCV 算出的人脸特征，供 C# 本地引擎的对照测试使用
# （BlazorApp.FaceIngest.Tests 的「引擎_与评测脚本的特征一致」）。
#
# 用法：
#   python parity_reference.py <模型目录> <输出目录> <含人脸的源图片> [更多源图片...]
# 模型目录里要有 yunet.onnx 与 auraface.onnx。每张源图片会派生四种样例（整图、宽松裁剪、贴着人脸框裁、比人脸框更小的裁剪），
# 输出目录里得到成对的 xxx.jpg 与 xxx.txt。源图片请用可公开使用的照片，不要用门店抓拍。
#
# 流程与 C# 引擎逐步对应：检测（YuNet，原图没检出就补边 30% 放大 2 倍再试）→ 五点最小二乘相似变换 →
# 双线性取像素摆正成 112×112 → AuraFace 提特征并归一化。
import os, sys
import numpy as np, cv2, onnxruntime as ort

ARC = np.array([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]], dtype=np.float64)
model_dir, out_dir, sources = sys.argv[1], sys.argv[2], sys.argv[3:]
os.makedirs(out_dir, exist_ok=True)
so = ort.SessionOptions(); so.log_severity_level = 3
aura = ort.InferenceSession(os.path.join(model_dir, "auraface.onnx"), so, providers=["CPUExecutionProvider"])
det = cv2.FaceDetectorYN.create(os.path.join(model_dir, "yunet.onnx"), "", (160, 160), 0.5, 0.3, 5000)

def detect(img, force_fallback=False):
    h, w = img.shape[:2]
    det.setInputSize((w, h)); _, faces = det.detect(img)
    if not force_fallback and faces is not None and len(faces):
        f = max(faces, key=lambda r: r[2] * r[3]); return f[4:14].reshape(5, 2).astype(np.float64), f[:4], 0
    pad = int(max(h, w) * 0.3)
    big = cv2.resize(cv2.copyMakeBorder(img, pad, pad, pad, pad, cv2.BORDER_REPLICATE), None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
    det.setInputSize((big.shape[1], big.shape[0])); _, faces = det.detect(big)
    if faces is not None and len(faces):
        f = max(faces, key=lambda r: r[2] * r[3]); return f[4:14].reshape(5, 2).astype(np.float64) / 2 - pad, f[:4] / 2 - np.array([pad, pad, 0, 0]), 1
    return None, None, -1

def similarity(src, dst):
    """五点最小二乘相似变换（只允许旋转、等比缩放、平移），与 C# 的 FaceAligner.Estimate 相同。"""
    ms, md = src.mean(0), dst.mean(0); s, d = src - ms, dst - md
    var = (s ** 2).sum(); a = (s * d).sum() / var; b = (s[:, 0] * d[:, 1] - s[:, 1] * d[:, 0]).sum() / var
    return np.array([[a, -b, md[0] - (a * ms[0] - b * ms[1])], [b, a, md[1] - (b * ms[0] + a * ms[1])]])

def embed(crop):
    rgb = cv2.cvtColor(crop, cv2.COLOR_BGR2RGB).astype(np.float32).transpose(2, 0, 1)[None]
    v = aura.run(None, {"data": (rgb - 127.5) / 127.5})[0].reshape(-1); return v / np.linalg.norm(v)

def reference(path, force_fallback=False):
    img = cv2.imread(path); pts, _, kind = detect(img, force_fallback)
    if pts is None: return None
    m = similarity(pts, ARC)
    e = embed(cv2.warpAffine(img, m, (112, 112), borderValue=0))
    # 阶段 0 评测用的是 OpenCV 的稳健估计（LMEDS）；顺带报告两种对齐方式算出的特征有多接近
    m0, _ = cv2.estimateAffinePartial2D(pts.astype(np.float32), ARC.astype(np.float32), method=cv2.LMEDS)
    e0 = embed(cv2.warpAffine(img, m0, (112, 112), borderValue=0))
    return e, kind, float(np.linalg.norm(pts[0] - pts[1])), float(e @ e0)

for source in sources:
    name = os.path.splitext(os.path.basename(source))[0]
    img = cv2.imread(source)
    _, box, _ = detect(img)
    if box is None:
        print(name, "源图片里没检出人脸，跳过"); continue
    x, y, w, h = [float(v) for v in box]
    def crop(expand, width):
        cx, cy = x + w / 2, y + h / 2; hw, hh = w * expand / 2, h * expand / 2
        x0, y0, x1, y1 = [int(round(v)) for v in (max(0, cx - hw), max(0, cy - hh), min(img.shape[1], cx + hw), min(img.shape[0], cy + hh))]
        c = img[y0:y1, x0:x1]; return cv2.resize(c, (width, int(round(c.shape[0] * width / c.shape[1]))), interpolation=cv2.INTER_AREA)
    # 四种样例：整图、宽松裁剪、贴着人脸框裁、裁到比人脸框还小（逼出「补边放大后重试」这条路）
    variants = {"full": img, "crop": crop(1.6, 120), "tight": crop(1.0, 100), "inner": crop(0.72, 90)}
    for label, image in variants.items():
        out = os.path.join(out_dir, f"{name}_{label}.jpg")
        cv2.imwrite(out, image, [cv2.IMWRITE_JPEG_QUALITY, 90])
        result = reference(out)
        if result is None:
            os.remove(out); print(f"{name}_{label}: 没检出人脸，不生成样例"); continue
        e, kind, eye, lmeds = result
        np.savetxt(os.path.splitext(out)[0] + ".txt", e, fmt="%.8f")
        # 再强制走一遍「补边放大后重试」，单独存一份参考，用来对照 C# 那条路（清晰照片平时不会触发它）
        forced = reference(out, force_fallback=True)
        if forced is not None:
            np.savetxt(os.path.splitext(out)[0] + ".fallback.txt", forced[0], fmt="%.8f")
        print(f"{name}_{label}: {image.shape[1]}x{image.shape[0]} 检出方式={'原图' if kind == 0 else '补边放大'} 两眼间距={eye:.1f} 与阶段0对齐方式的相似度={lmeds:.4f}")
