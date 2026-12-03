# 只读：导出名单命中任务与对应抓拍（时间差 10 毫秒内，与主后台的对应规则一致）
import json, os, pymssql
cfg = json.load(open(os.environ['HB_DEV_APPSETTINGS']))  # 指向主 API 的 appsettings.Development.json
kv = {k.strip().lower(): v.strip() for k, v in (p.split('=', 1) for p in cfg['ConnectionStrings']['DefaultConnection'].split(';') if '=' in p)}
host, _, port = (kv.get('server') or kv.get('data source')).partition(',')
conn = pymssql.connect(server=host, port=int(port or 1433), user=kv.get('user id') or kv.get('uid'), password=kv.get('password') or kv.get('pwd'), database=kv.get('database') or kv.get('initial catalog'), login_timeout=15)
cur = conn.cursor(); cur.execute('SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED')
cur.execute("""SELECT t.TaskId, t.EntryId, t.Score, CONVERT(varchar(27), t.CapturedAtUtc, 126),
  (SELECT TOP 1 e.CaptureId FROM FaceCaptureEvent e WHERE e.StoreCode=t.StoreCode AND e.CameraId=t.CameraId
     AND ABS(DATEDIFF(millisecond, e.ReceivedAtUtc, t.CapturedAtUtc)) <= 10 ORDER BY ABS(DATEDIFF(microsecond, e.ReceivedAtUtc, t.CapturedAtUtc)))
  FROM FaceMatchTask t WHERE t.StoreCode='1013' AND t.CapturedAtUtc>='2026-11-27' ORDER BY t.CapturedAtUtc""")
print("task_id\tentry_id\ttencent_score\tcaptured_utc\tcapture_id")
for r in cur.fetchall(): print("\t".join("" if v is None else str(v).strip() for v in r))
