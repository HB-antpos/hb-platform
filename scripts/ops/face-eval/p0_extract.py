# 阶段 0：对每张人脸小图做「YuNet 检测 → 五点对齐 → AuraFace / SFace 提特征」，记录耗时。
# 用法：python p0_extract.py <清单 tsv（第一列是编号或文件）> <图片目录或空> <输出前缀> [最多张数]
import sys, time, os
import numpy as np, cv2, onnxruntime as ort

ARC = np.array([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]], dtype=np.float32)
so = ort.SessionOptions(); so.intra_op_num_threads = 2; so.log_severity_level = 3
aura = ort.InferenceSession("models/auraface.onnx", so, providers=["CPUExecutionProvider"])
sface = ort.InferenceSession("models/sface.onnx", so, providers=["CPUExecutionProvider"])
det = cv2.FaceDetectorYN.create("models/yunet.onnx", "", (160, 160), 0.5, 0.3, 50)

def detect(img):
    """返回 (五点坐标, 检测分, 路径)；路径 0=原图直接检出，1=补边放大后检出，-1=没检出。"""
    h, w = img.shape[:2]
    det.setInputSize((w, h))
    _, faces = det.detect(img)
    if faces is not None and len(faces):
        f = max(faces, key=lambda r: r[2] * r[3])
        return f[4:14].reshape(5, 2), float(f[14]), 0
    # 关键逻辑：海康给的小图里人脸常常顶满画面，检测器看不到完整轮廓；四周补边并放大两倍再试一次
    pad = int(max(h, w) * 0.3)
    big = cv2.copyMakeBorder(img, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
    big = cv2.resize(big, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
    det.setInputSize((big.shape[1], big.shape[0]))
    _, faces = det.detect(big)
    if faces is not None and len(faces):
        f = max(faces, key=lambda r: r[2] * r[3])
        return f[4:14].reshape(5, 2) / 2 - pad, float(f[14]), 1
    return None, 0.0, -1

def align(img, pts):
    m, _ = cv2.estimateAffinePartial2D(pts.astype(np.float32), ARC, method=cv2.LMEDS)
    return None if m is None else cv2.warpAffine(img, m, (112, 112), borderValue=0)

def norm(v):
    v = v.reshape(-1).astype(np.float32); n = np.linalg.norm(v)
    return v / n if n > 0 else v

def embed(crop):
    rgb = cv2.cvtColor(crop, cv2.COLOR_BGR2RGB).astype(np.float32).transpose(2, 0, 1)[None]
    t0 = time.perf_counter(); a = aura.run(None, {"data": (rgb - 127.5) / 127.5})[0]; t1 = time.perf_counter()
    s = sface.run(None, {"data": rgb})[0]; t2 = time.perf_counter()
    return norm(a), norm(s), (t1 - t0) * 1000, (t2 - t1) * 1000

manifest, img_dir, prefix = sys.argv[1], sys.argv[2], sys.argv[3]
limit = int(sys.argv[4]) if len(sys.argv) > 4 else 0
names = []
with open(manifest) as f:
    header = f.readline().rstrip("\n").split("\t")
    col = header.index("file") if "file" in header else 0
    for line in f:
        v = line.rstrip("\n").split("\t")[col]
        names.append((v, v if "file" in header else f"{img_dir}/{v}.jpg"))
if limit: names = names[:limit]
# 分片并行：第 5 个参数形如 k/n，只处理第 k 片；输出里带上原始序号，方便合并
shard = sys.argv[5] if len(sys.argv) > 5 else ''
if shard:
    k, n = (int(x) for x in shard.split('/')); names = names[k::n]; prefix = f'{prefix}_s{k}'
A = np.zeros((len(names), 512), np.float16); Sf = np.zeros((len(names), 128), np.float16)
t_start = time.time()
with open(prefix + "_meta.tsv", "w") as out:
    out.write("id\tw\th\tdet_path\tdet_score\teye_dist\tms_det\tms_aura\tms_sface\n")
    for i, (ident, path) in enumerate(names):
        img = cv2.imread(path)
        if img is None:
            out.write(f"{ident}\t0\t0\t-2\t0\t0\t0\t0\t0\n"); continue
        h, w = img.shape[:2]
        t0 = time.perf_counter(); pts, score, path_kind = detect(img); ms_det = (time.perf_counter() - t0) * 1000
        crop = align(img, pts) if pts is not None else None
        if crop is None:
            out.write(f"{ident}\t{w}\t{h}\t-1\t0\t0\t{ms_det:.1f}\t0\t0\n"); continue
        a, s, ms_a, ms_s = embed(crop)
        A[i], Sf[i] = a, s
        eye = float(np.linalg.norm(pts[0] - pts[1]))
        out.write(f"{ident}\t{w}\t{h}\t{path_kind}\t{score:.3f}\t{eye:.1f}\t{ms_det:.1f}\t{ms_a:.1f}\t{ms_s:.1f}\n")
        if (i + 1) % 500 == 0:
            out.flush(); el = time.time() - t_start
            print(f"{i + 1}/{len(names)} {el:.0f}s eta {el / (i + 1) * (len(names) - i - 1) / 60:.0f}min", flush=True)
np.save(prefix + "_aura.npy", A); np.save(prefix + "_sface.npy", Sf)
open(prefix + "_DONE", "w").write(str(time.time() - t_start))
print("done", len(names), f"{time.time() - t_start:.0f}s", flush=True)
