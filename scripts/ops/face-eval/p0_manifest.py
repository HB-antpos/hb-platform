# 只读：导出阶段 0 评测清单。
#   manifest.tsv  每条抓拍的元数据与腾讯云判定（不含图片）
#   refs.tsv      名单参考照片清单
#   标准输出       "本地文件名\t对象键"，交给新加坡服务器生成限时下载链接
import json, os, sys, pymssql
out_dir = sys.argv[1]
cfg = json.load(open(os.environ['HB_DEV_APPSETTINGS']))  # 指向主 API 的 appsettings.Development.json
kv = {k.strip().lower(): v.strip() for k, v in (p.split('=', 1) for p in cfg['ConnectionStrings']['DefaultConnection'].split(';') if '=' in p)}
host, _, port = (kv.get('server') or kv.get('data source')).partition(',')
conn = pymssql.connect(server=host, port=int(port or 1433), user=kv.get('user id') or kv.get('uid'), password=kv.get('password') or kv.get('pwd'), database=kv.get('database') or kv.get('initial catalog'), login_timeout=15)
cur = conn.cursor(); cur.execute('SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED')
# 每条抓拍取第一张人脸小图（海康一条一张）；名单命中按时间 2 秒内对应到抓拍
cur.execute("""
SELECT e.CaptureId, i.ObjectKey, CONVERT(varchar(27), e.ReceivedAtUtc, 126) receivedUtc, i.FaceScore, i.Width, i.Height,
       ev.Decision, ev.StaffScore, ev.VisitScore,
       (SELECT TOP 1 t.EntryId FROM FaceMatchTask t WHERE t.StoreCode = e.StoreCode AND t.CameraId = e.CameraId
          AND ABS(DATEDIFF(millisecond, t.CapturedAtUtc, e.ReceivedAtUtc)) < 2000) hitEntry
FROM FaceCaptureEvent e
JOIN FaceCaptureImage i ON i.CaptureId = e.CaptureId AND i.Kind = 0 AND i.Storage = 'cos'
LEFT JOIN FaceMatchEvaluation ev ON ev.CaptureId = e.CaptureId
WHERE e.StoreCode = '1013' AND e.ReceivedAtUtc >= '2026-11-27'
  AND i.PartIndex = (SELECT MIN(x.PartIndex) FROM FaceCaptureImage x WHERE x.CaptureId = e.CaptureId AND x.Kind = 0)
ORDER BY e.ReceivedAtUtc""")
rows = cur.fetchall()
with open(out_dir + "/manifest.tsv", "w") as f:
    f.write("capture_id\treceived_utc\tcam_score\twidth\theight\tdecision\tstaff_score\tvisit_score\thit_entry\n")
    for cid, key, ts, score, w, h, dec, ss, vs, hit in rows:
        f.write("\t".join("" if v is None else str(v) for v in (cid.strip(), ts, score, w, h, dec, ss, vs, hit)) + "\n")
        print(f"img/{cid.strip()}.jpg\t{key}")
cur.execute("SELECT EntryId, Status, PhotoObjectKeysJson FROM FaceUnwelcomeEntry WHERE StoreScope LIKE '%1013%'")
with open(out_dir + "/refs.tsv", "w") as f:
    f.write("entry_id\tstatus\tfile\n")
    for eid, status, js in cur.fetchall():
        for n, key in enumerate(json.loads(js or "[]")):
            name = f"ref/{eid.strip()}_{n}.jpg"
            f.write(f"{eid.strip()}\t{status}\t{name}\n")
            print(f"{name}\t{key}")
sys.stderr.write(f"captures={len(rows)} hits={sum(1 for r in rows if r[9])}\n")
