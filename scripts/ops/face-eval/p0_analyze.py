# 阶段 0 结果分析：检测对齐成功率、名单比对区分度、去重判定与腾讯云的一致性。只输出汇总数字，不输出图片或特征。
import csv, sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta
import numpy as np

N_SHARDS = 4
man = list(csv.DictReader(open("manifest.tsv"), delimiter="\t"))
n = len(man)
meta = [None] * n; A = np.zeros((n, 512), np.float32); S = np.zeros((n, 128), np.float32)
for k in range(N_SHARDS):
    rows = list(csv.DictReader(open(f"out/full_s{k}_meta.tsv"), delimiter="\t"))
    a = np.load(f"out/full_s{k}_aura.npy").astype(np.float32); s = np.load(f"out/full_s{k}_sface.npy").astype(np.float32)
    for j, r in enumerate(rows):
        i = k + j * N_SHARDS
        assert r["id"] == man[i]["capture_id"]
        meta[i] = r; A[i] = a[j]; S[i] = s[j]
det = np.array([int(m["det_path"]) for m in meta])
ok = det >= 0
dec = np.array([int(m["decision"]) if m["decision"] else -1 for m in man])   # 2 回头客 3 新访客 4 低质量
cam = np.array([float(m["cam_score"] or 0) for m in man])
edge = np.array([min(int(m["width"] or 0), int(m["height"] or 0)) for m in man])
ts = [datetime.fromisoformat(m["received_utc"][:26]) for m in man]
day = np.array([(t + timedelta(hours=10)).strftime("%m-%d") for t in ts])
eye = np.array([float(m["eye_dist"]) for m in meta])
print(f"抓拍总数 {n}")

print("\n## 1 检测与对齐")
print(f"原图直接检出 {int((det == 0).sum())}  补边放大后检出 {int((det == 1).sum())}  没检出 {int((det == -1).sum())}")
for d, name in ((2, "腾讯云判回头客"), (3, "腾讯云判新访客"), (4, "腾讯云判低质量")):
    m = dec == d
    print(f"  {name}: {int(m.sum())} 张，本地没检出 {int((m & ~ok).sum())}（{(m & ~ok).sum() / max(1, m.sum()):.1%}）")
usable = np.isin(dec, (2, 3))
print(f"两眼间距（像素，腾讯云可用的图）中位 {np.median(eye[usable & ok]):.0f}，一成分位 {np.percentile(eye[usable & ok], 10):.0f}，九成分位 {np.percentile(eye[usable & ok], 90):.0f}")
for k in range(N_SHARDS):
    pass
ms = {c: np.array([float(m[c]) for m in meta])[ok] for c in ("ms_det", "ms_aura", "ms_sface")}
print("本次全量跑的单张耗时（8 核机型四路并行，仅供参考）：" + "，".join(f"{c[3:]} 中位 {np.median(v):.0f}ms" for c, v in ms.items()))

refs = list(csv.DictReader(open("refs.tsv"), delimiter="\t"))
rmeta = list(csv.DictReader(open("out/refs_meta.tsv"), delimiter="\t"))
RA = np.load("out/refs_aura.npy").astype(np.float32); RS = np.load("out/refs_sface.npy").astype(np.float32)
rok = [int(m["det_path"]) >= 0 for m in rmeta]
hits = list(csv.DictReader(open("hits.tsv"), delimiter="\t"))
idx_of = {m["capture_id"]: i for i, m in enumerate(man)}
hit_idx = np.array([idx_of[h["capture_id"]] for h in hits])
hit_entry = hits[0]["entry_id"]
is_hit = np.zeros(n, bool); is_hit[hit_idx] = True

def namelist(name, E, R):
    print(f"\n## 2 名单比对 — {name}")
    by_entry = defaultdict(list)
    for j, r in enumerate(refs):
        if rok[j]: by_entry[(r["entry_id"], r["status"])].append(j)
    for (eid, status), js in by_entry.items():
        sim = (E @ R[js].T).max(axis=1); sim[~ok] = -1
        non = sim[~is_hit] if eid == hit_entry else sim
        top = np.sort(non)[::-1][:5]
        line = f"条目 {eid[:8]}（状态 {status}，参考照片 {len(js)} 张）：非命中抓拍里最高相似度 {top[0]:.3f}，前五 {', '.join(f'{x:.3f}' for x in top)}"
        if eid == hit_entry:
            hs = sim[hit_idx]
            print(line)
            print(f"  腾讯云的 15 次命中在本模型下的相似度：最低 {hs.min():.3f}，中位 {np.median(hs):.3f}，最高 {hs.max():.3f}；没检出人脸的 {int((~ok[hit_idx]).sum())} 次")
            print("  逐次：" + " ".join(f"{x:.2f}" for x in np.sort(hs)))
            for thr in sorted({round(float(top[0]) + 0.01, 2), 0.30, 0.35, 0.40, 0.45, 0.50}):
                print(f"  阈值 {thr:.2f}：15 次命中认出 {int((hs >= thr).sum())} 次；其余 {int((~is_hit).sum())} 张抓拍里超过阈值的 {int((non >= thr).sum())} 张")
            order = np.argsort(-np.where(is_hit, -1, sim))[:8]
            print("  相似度最高的非命中抓拍（需人工看图确认是不是同一人）：" + "；".join(f"{day[i]} {(ts[i] + timedelta(hours=10)).strftime('%H:%M:%S')} 相似度 {sim[i]:.2f} 海康评分 {cam[i]:.0f}" for i in order))
        else:
            print(line)

def dedup(name, E, gate_label, gate):
    print(f"\n## 3 去重判定 — {name}（{gate_label}）")
    # 每条抓拍与「当天更早的抓拍」里最像的一个比较；腾讯云判回头客的应该高，判新访客的应该低
    score = np.full(n, np.nan)
    for d in sorted(set(day)):
        idx = np.where((day == d) & usable & ok & gate)[0]
        if len(idx) < 2: continue
        sim = E[idx] @ E[idx].T
        sim[np.triu_indices(len(idx))] = -1          # 只看更早的
        score[idx] = sim.max(axis=1)
    m = ~np.isnan(score)
    rep, new = score[m & (dec == 2)], score[m & (dec == 3)]
    print(f"参与比较 {int(m.sum())} 张（腾讯云判回头客 {len(rep)}，新访客 {len(new)}）")
    print(f"相似度中位：回头客 {np.median(rep):.3f}，新访客 {np.median(new):.3f}")
    auc = (np.searchsorted(np.sort(new), rep, side='left').sum() + 0.5 * 0) / (len(rep) * len(new))
    print(f"区分度（1 为完全分开，0.5 为瞎猜）：{auc:.3f}")
    best = None
    for thr in np.arange(0.15, 0.71, 0.01):
        agree = ((rep >= thr).sum() + (new < thr).sum()) / (len(rep) + len(new))
        if best is None or agree > best[1]: best = (thr, agree)
    for thr in sorted({round(float(best[0]), 2), 0.30, 0.35, 0.40, 0.45}):
        agree = ((rep >= thr).sum() + (new < thr).sum()) / (len(rep) + len(new))
        print(f"  阈值 {thr:.2f}：与腾讯云一致 {agree:.1%}；腾讯云的回头客里本地也判回头客 {(rep >= thr).mean():.1%}；腾讯云的新访客里本地也判新访客 {(new < thr).mean():.1%}")
    thr = round(float(best[0]), 2)
    # 按真实流程重放：没命中就登记为新访客，后面的人只和已登记的新访客比
    print(f"  按流程重放（阈值 {thr:.2f}）每天的唯一访客数，本地 / 腾讯云：", end="")
    for d in sorted(set(day)):
        idx = np.where((day == d) & usable & ok & gate)[0]
        gal = []; cnt = 0
        for i in idx:
            if gal and float((E[gal] @ E[i]).max()) >= thr: continue
            gal.append(i); cnt += 1
        print(f" {d}: {cnt}/{int(((day == d) & (dec == 3) & gate).sum())}", end="")
    print()

for name, E, R in (("AuraFace", A, RA), ("SFace", S, RS)):
    namelist(name, E, R)
for name, E in (("AuraFace", A), ("SFace", S)):
    dedup(name, E, "全部", np.ones(n, bool))
    dedup(name, E, "海康评分不低于 35", cam >= 35)
print("\n## 4 评分门槛与本地检出的关系")
for lo, hi in ((0, 25), (25, 35), (35, 45), (45, 60), (60, 101)):
    m = (cam >= lo) & (cam < hi)
    print(f"  海康评分 {lo}-{hi}: {int(m.sum())} 张，本地检出 {ok[m].mean():.1%}，腾讯云可用 {usable[m].mean():.1%}")
