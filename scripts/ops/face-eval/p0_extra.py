# 阶段 0 补充分析：1) 高相似但腾讯云没报的抓拍，与 15 张命中图互相像不像；2) 本地质量门槛怎么定。只输出汇总数字。
import csv
from datetime import datetime, timedelta
import numpy as np
N = 4
man = list(csv.DictReader(open("manifest.tsv"), delimiter="\t")); n = len(man)
meta = [None] * n; A = np.zeros((n, 512), np.float32)
for k in range(N):
    rows = list(csv.DictReader(open(f"out/full_s{k}_meta.tsv"), delimiter="\t")); a = np.load(f"out/full_s{k}_aura.npy").astype(np.float32)
    for j, r in enumerate(rows): meta[k + j * N] = r; A[k + j * N] = a[j]
det = np.array([int(m["det_path"]) for m in meta]); ok = det >= 0
dec = np.array([int(m["decision"]) if m["decision"] else -1 for m in man])
cam = np.array([float(m["cam_score"] or 0) for m in man])
eye = np.array([float(m["eye_dist"]) for m in meta]); dscore = np.array([float(m["det_score"]) for m in meta])
ts = [datetime.fromisoformat(m["received_utc"][:26]) for m in man]
refs = list(csv.DictReader(open("refs.tsv"), delimiter="\t")); RA = np.load("out/refs_aura.npy").astype(np.float32)
hits = list(csv.DictReader(open("hits.tsv"), delimiter="\t")); idx_of = {m["capture_id"]: i for i, m in enumerate(man)}
hit_idx = np.array([idx_of[h["capture_id"]] for h in hits]); is_hit = np.zeros(n, bool); is_hit[hit_idx] = True
j = [i for i, r in enumerate(refs) if r["entry_id"].startswith("9385")][0]
sim_ref = A @ RA[j]; sim_ref[~ok] = -1
print("## A 名单条目 9385：非命中抓拍按相似度排序（UTC 时间；条目提交于 11-28 23:13:18 UTC）")
order = np.argsort(-np.where(is_hit, -1, sim_ref))[:12]
names = {2: "回头客", 3: "新访客", 4: "低质量", -1: "无判定"}
for i in order:
    s_hits = A[hit_idx] @ A[i]
    print(f"  {ts[i].strftime('%m-%d %H:%M:%S')} 与参考照片 {sim_ref[i]:.2f} | 与 15 张命中图的相似度 中位 {np.median(s_hits):.2f} 最高 {s_hits.max():.2f} | 海康评分 {cam[i]:.0f} 两眼间距 {eye[i]:.0f} 腾讯云判定 {names[dec[i]]}")
hh = A[hit_idx] @ A[hit_idx].T; print(f"  对照：15 张命中图两两之间的相似度 中位 {np.median(hh[np.triu_indices(15, 1)]):.2f} 最低 {hh[np.triu_indices(15, 1)].min():.2f}")
print("  对照：其余三条名单的参考照片与全部抓拍的最高相似度，分别是", ", ".join(f"{float((A[ok] @ RA[k]).max()):.3f}" for k, r in enumerate(refs) if not r["entry_id"].startswith("9385") and np.linalg.norm(RA[k]) > 0))
imp = np.concatenate([A[ok] @ RA[k] for k, r in enumerate(refs) if not r["entry_id"].startswith("9385") and np.linalg.norm(RA[k]) > 0])
print(f"  不同人之间的比对共 {len(imp)} 次：超过 0.35 的 {(imp >= 0.35).sum()} 次，超过 0.40 的 {(imp >= 0.40).sum()} 次，超过 0.45 的 {(imp >= 0.45).sum()} 次；99.9% 分位 {np.percentile(imp, 99.9):.3f}")
print("\n## B 本地质量门槛：腾讯云判可用 / 低质量 的图，在本地指标上的分布")
us = np.isin(dec, (2, 3)) & ok; lq = (dec == 4) & ok
for name, v in (("两眼间距(像素)", eye), ("检测置信度", dscore), ("海康评分", cam)):
    print(f"  {name}: 可用 一成/中位/九成 {np.percentile(v[us],10):.2f}/{np.median(v[us]):.2f}/{np.percentile(v[us],90):.2f} ； 低质量 {np.percentile(v[lq],10):.2f}/{np.median(v[lq]):.2f}/{np.percentile(v[lq],90):.2f}")
print("  组合门槛与腾讯云「可用 / 低质量」判定的一致率：")
for cs in (30, 35, 40, 45):
    for ed in (0, 16, 18, 20):
        g = ok & (cam >= cs) & (eye >= ed); m = np.isin(dec, (2, 3, 4))
        agree = ((g & np.isin(dec, (2, 3))) | (~g & (dec == 4)))[m].mean()
        print(f"    海康评分≥{cs} 且 两眼间距≥{ed}: 一致 {agree:.1%}；放行 {int(g[m].sum())} 张（腾讯云可用 {int(np.isin(dec,(2,3)).sum())} 张），其中腾讯云判低质量的 {int((g & (dec==4)).sum())}，挡掉的腾讯云可用图 {int((~g & np.isin(dec,(2,3))).sum())}")
