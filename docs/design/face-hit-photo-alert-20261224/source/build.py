#!/usr/bin/env python3
"""名单命中照片提醒 设计图：生成 HTML 并用本机 Chrome 无头截图成 PNG。
用法：python3 build.py <图标字体 MaterialCommunityIcons.ttf> <收银页背景 png> <临时目录>
颜色、圆角、间距取自 apps/mobile/src/shared/theme/tokens.ts 与 apps/pos-ipad/src/ui/theme-palettes.ts（classic）。
人像全部是剪影示意，没有真实照片。"""
import subprocess, sys, pathlib
FONT, POSBG, TMP = sys.argv[1:4]
OUT = pathlib.Path(__file__).resolve().parent.parent
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
IC = dict(alert=0xf0b50, siren=0xf0bea, shield=0xf0ccc, close=0xf0156, left=0xf0141, right=0xf0142, ok=0xf05e1, acheck=0xf0be2,
          hold=0xf0d77, zoom=0xf06ed, store=0xf10c1, clock=0xf0150, info=0xf02fd, home=0xf06a1, bell=0xf009c, search=0xf0935,
          scan=0xf0072, cal=0xf0c44, chart=0xf0128, me=0xf0b55, warn=0xf002a, monitor=0xf0379, phone=0xf011c, hist=0xf02da,
          wifi=0xf05a9, bat=0xf0079, sig=0xf04a2, group=0xf0b58, torch=0xf0244, cam=0xf0100, imgoff=0xf11d1)
def i(n, s=20, c="currentColor", x=""): return f'<i class="ic" style="font-size:{s}px;color:{c};{x}">&#x{IC[n]:x};</i>'

def person(kind):
    """剪影：ref = 名单原始照片（正面、浅底）；cap = 当前抓拍（俯拍、略侧、暗一点）。"""
    if kind == "ref":
        return '''<svg viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice"><rect width="300" height="400" fill="#D7DEE7"/>
<path d="M20 400c4-82 58-112 130-112s126 30 130 112z" fill="#7C8CA0"/><path d="M118 236h64v62q-32 26-64 0z" fill="#94A3B5"/>
<ellipse cx="150" cy="172" rx="70" ry="88" fill="#A9B6C5"/><path d="M78 176c-10-78 26-112 74-112s82 36 70 112c-10-42-28-56-70-56s-62 14-74 56z" fill="#5E6E82"/></svg>'''
    return '''<svg viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice"><rect width="300" height="400" fill="#B9BFC7"/>
<path d="M0 0h300v120L0 190z" fill="#C6CBD2"/><path d="M210 0h90v400h-60z" fill="#ABB2BB"/>
<g transform="rotate(-5 150 200)"><path d="M12 420c2-92 60-124 136-124s132 34 138 124z" fill="#4F5B6B"/><path d="M112 244h62v60q-32 22-62 0z" fill="#758396"/>
<ellipse cx="142" cy="184" rx="68" ry="82" fill="#8D9AAA"/><path d="M68 178c-6-74 30-106 80-106s84 34 70 108c-12-34-32-50-74-50s-64 12-76 48z" fill="#38434F"/></g></svg>'''

CSS = f'''
@font-face{{font-family:mdi;src:url("file://{FONT}")}}
*{{box-sizing:border-box;margin:0}} body{{font-family:-apple-system,"PingFang SC","Helvetica Neue",sans-serif;background:#E9EDF2;color:#101828;-webkit-font-smoothing:antialiased}}
.ic{{font-family:mdi;font-style:normal;line-height:1;display:inline-block;flex:none}} .mono{{font-variant-numeric:tabular-nums}}
.board{{padding:44px 48px 48px}} h1{{font-size:28px;font-weight:700}} .lead{{font-size:16px;color:#475467;margin-top:8px;line-height:1.6}}
.row{{display:flex;gap:44px;margin-top:30px;align-items:flex-start}} .col{{width:390px}}
.cap{{display:flex;gap:12px;margin-top:18px}} .num{{width:28px;height:28px;border-radius:14px;background:#101828;color:#fff;font-weight:700;font-size:15px;display:flex;align-items:center;justify-content:center;flex:none}}
.cap b{{font-size:18px;display:block}} .cap p{{font-size:14.5px;color:#475467;line-height:1.6;margin-top:4px}}
.ph{{width:390px;height:844px;border-radius:46px;overflow:hidden;position:relative;background:#F4F6F8;box-shadow:0 18px 44px rgba(16,24,40,.16);outline:1px solid #C6D0DB}}
.st{{height:50px;padding:16px 26px 0;display:flex;justify-content:space-between;font-weight:600;font-size:16px}} .st span{{display:flex;gap:5px;align-items:center}}
.bar{{position:absolute;bottom:8px;left:128px;width:134px;height:5px;border-radius:3px;background:#101828}}
.dim{{position:absolute;inset:0;background:rgba(16,24,40,.52)}}
.sheet{{position:absolute;left:0;right:0;bottom:0;background:#fff;border-radius:16px 16px 0 0;padding:18px 16px 30px}}
.tag{{display:inline-flex;gap:4px;align-items:center;font-size:12px;font-weight:600;border-radius:6px;padding:3px 8px}}
.t-d{{background:#FEF3F2;color:#B42318}} .t-s{{background:#D92D20;color:#fff}} .t-ok{{background:#ECFDF3;color:#067647}} .t-n{{background:#F2F4F7;color:#475467}}
.pair{{display:flex;gap:8px;margin-top:14px}} .pair>div{{flex:1;min-width:0}} .pt{{font-size:13px;font-weight:700;margin-bottom:6px}} .muted{{font-size:12px;line-height:18px;color:#475467}}
.img{{aspect-ratio:3/4;border-radius:8px;overflow:hidden;position:relative;background:#F2F4F7}} .img svg{{width:100%;height:100%;display:block}}
.img em{{position:absolute;left:6px;bottom:6px;font-style:normal;font-size:10.5px;color:#fff;background:rgba(16,24,40,.55);border-radius:4px;padding:2px 6px}}
.notice{{display:flex;gap:8px;padding:12px;border-radius:8px;font-size:13px;line-height:19px;margin-top:12px}}
.n-i{{background:#EAF2FF;color:#0958D9}} .n-w{{background:#FFFAEB;color:#B54708}} .n-ok{{background:#ECFDF3;color:#067647}}
.btns{{display:flex;gap:8px;margin-top:14px}} .btn{{flex:1;height:48px;border-radius:24px;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:15px}}
.b1{{background:#0958D9;color:#fff}} .b2{{border:1px solid #98A2B3;color:#0958D9;background:#fff}} .b3{{height:44px;color:#475467;font-size:15px;font-weight:600;display:flex;align-items:center;justify-content:center;margin-top:4px}}
.hd{{display:flex;align-items:center;height:52px;padding:0 8px}} .hd b{{flex:1;font-size:17px}} .hd .ic{{width:40px;text-align:center}}
.card{{background:#fff;border:1px solid #E4E7EC;border-radius:12px;padding:14px 16px;margin:0 16px 12px}}
.card>.pair:first-child{{margin-top:0}} .kv{{display:flex;justify-content:space-between;font-size:13.5px;padding:7px 0;border-top:1px solid #F2F4F7;gap:16px}} .kv:first-of-type{{border-top:0}} .kv span{{color:#475467;flex:none}} .kv b{{font-weight:600;text-align:right}}
'''
def status(c="#101828", t="14:32"): return f'<div class="st" style="color:{c}"><b class="mono">{t}</b><span>{i("sig",17)}{i("wifi",17)}{i("bat",18)}</span></div>'
def pair(cap_extra=""):
    return f'''<div class="pair"><div><div class="pt">名单原始照片</div><div class="img">{person("ref")}<em>剪影示意</em></div><div class="muted" style="margin-top:6px">第 1 张，共 2 张</div></div>
<div><div class="pt">当前抓拍照片</div><div class="img">{person("cap")}<em>剪影示意</em></div><div class="muted mono" style="margin-top:6px">12-24 14:31:48</div></div></div>'''
def simi(): return '''<div style="display:flex;align-items:center;gap:8px;margin-top:12px"><b style="font-size:16px" class="mono">相似度 97%</b><span class="tag t-d">较高</span><span class="muted">不等于是同一个人的概率</span></div>'''
def home():
    tiles = [("cal","打卡"),("scan","商品查询"),("chart","销售报告"),("search","人脸比对"),("store","分店客流"),("group","群聊")]
    g = "".join(f'<div style="background:#fff;border:1px solid #E4E7EC;border-radius:12px;height:92px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;font-size:13px;font-weight:600">{i(a,26,"#0958D9")}{b}</div>' for a,b in tiles)
    return f'{status()}<div style="padding:10px 16px"><div style="font-size:22px;font-weight:700">工作台</div><div class="muted" style="font-size:13px;margin-top:4px">Orion 1013</div><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:16px">{g}</div></div>'
def cap(n,t,p): return f'<div class="cap"><span class="num">{n}</span><div><b>{t}</b><p>{p}</p></div></div>'
def sheet_head(): return f'''<div style="display:flex;align-items:flex-start;gap:10px"><div style="flex:1"><div style="font-size:19px;font-weight:700">疑似匹配，请核对照片</div>
<div class="muted" style="font-size:13px;margin-top:4px;display:flex;gap:5px;align-items:center">{i("store",15)}Orion 1013 · 门口摄像头 · 刚刚</div></div><span style="width:44px;height:44px;display:flex;align-items:center;justify-content:center;margin:-8px -8px 0 0">{i("close",22,"#475467")}</span></div>'''

p1 = f'''<div class="ph">{home()}<div class="dim"></div><div class="sheet">{sheet_head()}{pair()}{simi()}
<div class="btns"><div class="btn b2">不是同一个人</div><div class="btn b1">是同一个人</div></div><div class="b3">稍后看</div></div><div class="bar"></div></div>'''
p2 = f'''<div class="ph" style="background:linear-gradient(170deg,#26384D,#131C28)">{status("#fff")}<div style="text-align:center;color:#fff;margin-top:44px"><div style="font-size:18px;opacity:.85">12月24日 星期四</div><div class="mono" style="font-size:86px;font-weight:600;line-height:1.1">14:32</div></div>
<div style="position:absolute;left:14px;right:14px;bottom:150px;background:rgba(255,255,255,.88);border-radius:22px;padding:14px;display:flex;gap:12px;align-items:center"><div style="width:42px;height:42px;border-radius:10px;background:#1677FF;color:#fff;font-weight:800;display:flex;align-items:center;justify-content:center">HB</div>
<div style="flex:1"><div style="display:flex;justify-content:space-between;font-size:15px"><b>HB</b><span class="muted">now</span></div><div style="font-size:15px;line-height:1.35;margin-top:2px">Store alert. Open the app to view it.</div></div></div>
<div style="position:absolute;left:0;right:0;bottom:60px;padding:0 38px;display:flex;justify-content:space-between"><span style="width:50px;height:50px;border-radius:25px;background:rgba(255,255,255,.18);display:flex;align-items:center;justify-content:center">{i("torch",24,"#fff")}</span><span style="width:50px;height:50px;border-radius:25px;background:rgba(255,255,255,.18);display:flex;align-items:center;justify-content:center">{i("cam",24,"#fff")}</span></div><div class="bar" style="background:#fff"></div></div>'''
p3 = f'''<div class="ph">{home()}<div class="dim"></div><div class="sheet">{sheet_head()}{pair()}{simi()}
<div class="notice n-i">{i("info",18)}<span>你可以查看，但不能提交判断。请让有复核权限的同事处理。</span></div><div class="btns"><div class="btn b1">知道了</div></div></div><div class="bar"></div></div>'''
b1 = f'''<div class="board" style="width:1354px"><h1>手机 App：收到提醒</h1><div class="lead">两张照片并排放：左边是名单里的原始照片，右边是门口刚抓拍的照片。</div><div class="row">
<div class="col">{p1}{cap(1,"App 正开着：直接弹出","从底部弹出，手机震一下。可以当场判断，也可以「稍后看」，提醒会留在「人脸比对 · 命中」里。")}</div>
<div class="col">{p2}{cap(2,"锁屏或在后台：只发一句通用提醒","锁屏上不放照片、姓名和相似度。点开并解锁后，直接打开这一条的照片弹窗。")}</div>
<div class="col">{p3}{cap(3,"只有接收权限的人","照片照样能看，但没有判断按钮。能判断的只有持「复核」权限的人。")}</div></div></div>'''

def detail_top(title="命中详情", t="14:33"): return f'{status(t=t)}<div class="hd">{i("left",28)}<b>{title}</b></div>'
q1 = f'''<div class="ph">{detail_top()}<div class="card">{pair()}{simi()}</div><div class="card"><div class="kv"><span>分店</span><b>Orion 1013</b></div><div class="kv"><span>抓拍时间</span><b class="mono">12-24 14:31:48</b></div><div class="kv"><span>半小时内又拍到</span><b>3 次，已合并</b></div><div class="kv"><span>收银端</span><b>POS_1013_0256 已看到 14:33</b></div></div>
<div style="position:absolute;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #E4E7EC;padding:0 16px 34px"><div class="btns"><div class="btn b2">不是同一个人</div><div class="btn b1">是同一个人</div></div></div><div class="bar"></div></div>'''
q2 = f'''<div class="ph">{detail_top()}<div class="card">{pair()}{simi()}</div><div style="position:absolute;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #E4E7EC;padding:16px 16px 34px"><b style="font-size:16px">确认“不是同一个人”？</b><div class="muted" style="font-size:13px;margin-top:6px;line-height:20px">提交后这条提醒结束，本店手机和收银端的弹窗一起收起，抓拍照片提前删除。</div><div class="btns"><div class="btn b2">返回</div><div class="btn b1">确认提交</div></div></div><div class="bar"></div></div>'''
def gone(t): return f'<div style="flex:1"><div class="pt">{t}</div><div class="img" style="border:1px solid #E4E7EC;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px">{i("imgoff",28,"#475467")}<span class="muted">照片已删除</span></div></div>'
q3 = f'''<div class="ph">{detail_top(t="14:34")}<div class="card"><div class="notice n-ok" style="margin-top:0">{i("ok",18)}<span>已记录：不是同一个人，提醒已结束。</span></div><div class="pair">{gone("名单原始照片").replace("照片已删除","结束后不再显示")}{gone("当前抓拍照片")}</div></div>
<div class="card"><div class="kv"><span>结果</span><b><span class="tag t-n" style="color:#475467">已驳回</span></b></div><div class="kv"><span>判断人</span><b>店长 A</b></div><div class="kv"><span>判断时间</span><b class="mono">12-24 14:34</b></div><div class="kv"><span>收银端</span><b>已自动收起</b></div></div><div class="bar"></div></div>'''
b2 = f'''<div class="board" style="width:1354px"><h1>手机 App：点开后的详情和处理结果</h1><div class="lead">判断一次就结束，提交前多问一步，防止误按。</div><div class="row">
<div class="col">{q1}{cap(4,"命中详情","照片可点开放大。能看到合并了几次、收银端有没有人看到。")}</div>
<div class="col">{q2}{cap(5,"提交前再确认","沿用现在复核页的两步做法。选「是同一个人」也一样要确认。")}</div>
<div class="col">{q3}{cap(6,"处理完","留下结果、判断人和时间。同事已先处理时，也显示这一页。")}</div></div></div>'''

POSCSS = '''.pos{width:1440px;height:852px;position:relative;overflow:hidden;background:#F4F1EA;color:#10253A} .pos>img{width:1440px;position:absolute;left:0;top:0}
.patch{position:absolute;background:#fff} .ov{position:absolute;inset:0;background:rgba(16,37,58,.55);display:flex;align-items:center;justify-content:center;padding:24px}
.pc{width:860px;background:#fff;border:1px solid #D9D4C9;border-radius:16px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.35)}
.ph1{display:flex;gap:14px;align-items:center;padding:20px 26px 16px;border-bottom:1px solid #D9D4C9} .bd{width:52px;height:52px;border-radius:26px;background:#F9E7E5;display:flex;align-items:center;justify-content:center}
.pb{display:flex;gap:20px;padding:20px 26px} .pp{width:240px} .pp .img{aspect-ratio:4/5;border-radius:12px} .pl{font-size:17px;font-weight:700;margin-bottom:8px} .pm{color:#5D6D7E;font-size:14px;margin-top:8px}
.pf{background:#F8F6F1;border-top:1px solid #D9D4C9;padding:16px 26px 18px} .pa{display:flex;gap:16px} .later{width:210px;height:88px;border:1.5px solid #10253A;border-radius:12px;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px}
.hold{flex:1;height:88px;border-radius:12px;background:#E65A2F;border-bottom:4px solid #B8431F;color:#fff;font-size:25px;font-weight:800;display:flex;gap:12px;align-items:center;justify-content:center} .foot{display:flex;justify-content:space-between;gap:16px;margin-top:12px;font-size:14px;color:#5D6D7E}
.strip{position:absolute;left:0;right:0;top:37px;height:52px;background:#FFF5CF;border-bottom:2px solid #B98516;display:flex;align-items:center;gap:14px;padding-right:8px;box-shadow:0 2px 8px rgba(0,0,0,.25);color:#7A5A0E;font-size:16px} .ld{align-self:stretch;background:#B73932;color:#fff;font-weight:800;display:flex;gap:8px;align-items:center;padding:0 16px}
.op{background:#10253A;color:#fff;border-radius:8px;height:40px;display:flex;align-items:center;gap:4px;padding:0 16px;font-size:15px;font-weight:700}'''
# 空闲时的收银页：把背景里的购物车盖成空的（只有空闲才弹大卡片）
empty = '''<div class="patch" style="left:11px;top:206px;width:726px;height:540px;border-radius:0 0 12px 12px;display:flex;align-items:center;justify-content:center;color:#5D6D7E;font-size:18px">扫码开始新的一单</div><div class="patch" style="left:108px;top:168px;width:80px;height:24px;font-size:13px;color:#5D6D7E;padding-top:4px">0 件商品</div>
<div class="patch" style="left:14px;top:762px;width:388px;height:74px;border-radius:12px;display:flex;align-items:center;justify-content:flex-end;padding-right:12px;font-size:34px;font-weight:700">AU$0.00</div><div class="patch" style="left:416px;top:758px;width:324px;height:92px;background:#E4E1DA;border-radius:12px;display:flex;align-items:center;justify-content:center;color:#7C8287;font-size:24px;font-weight:700">跳转支付</div>'''
hdr = '<div class="patch" style="left:785px;top:46px;width:112px;height:26px;border-radius:13px;background:#23334E;color:#fff;font-size:13px;display:flex;align-items:center;justify-content:center">POS_1013_0256</div><div class="patch" style="left:174px;top:47px;width:88px;height:25px;border-radius:13px;background:#23334E;color:#fff;font-size:13px;display:flex;align-items:center;justify-content:center">Orion</div><div class="patch" style="left:16px;top:8px;width:140px;height:22px;background:#14213B;color:#fff;font-size:14px;font-weight:600">14:32&nbsp; 12月24日周四</div>'
poscard = f'''<div class="pos"><img src="file://{POSBG}">{empty}{hdr}<div class="ov"><div class="pc"><div class="ph1"><div class="bd">{i("alert",28,"#B73932")}</div><div style="flex:1"><div style="display:flex;gap:10px;align-items:center"><b style="font-size:24px">疑似匹配，请核对照片</b><span style="background:#B73932;color:#fff;font-weight:700;font-size:14px;border-radius:6px;height:26px;padding:0 10px;display:flex;gap:4px;align-items:center">{i("siren",16)}紧急</span></div><div style="color:#5D6D7E;font-size:15.5px;margin-top:3px">门口摄像头 · 发给本店全部收银设备</div></div><div style="text-align:right"><b class="mono" style="font-size:20px">14:32</b><div style="color:#5D6D7E;font-size:15px;margin-top:2px">刚刚</div></div></div>
<div class="pb"><div class="pp"><div class="pl">名单原始照片</div><div class="img">{person("ref")}<em>剪影示意</em></div><div class="pm">点图放大 · 1 / 2</div></div><div class="pp"><div class="pl">当前抓拍照片</div><div class="img">{person("cap")}<em>剪影示意</em></div><div class="pm mono">12-24 14:31:48</div></div>
<div style="flex:1;padding-top:30px"><div class="mono" style="font-size:25px;font-weight:800">相似度 97%</div><div style="font-size:15px;color:#5D6D7E;margin-top:4px;line-height:1.5">不等于是同一个人的概率</div><div style="font-size:18px;line-height:1.65;margin-top:20px;font-weight:500">先看两张照片是不是同一个人。<br>拿不准就告诉店长。</div><div style="font-size:15px;color:#5D6D7E;margin-top:14px;line-height:1.6">系统不会自动拒绝服务。</div></div></div>
<div class="pf"><div class="pa"><div class="later"><b style="font-size:20px">先收银</b><span style="font-size:12.5px;color:#5D6D7E">照片收起，提醒缩到顶栏</span></div><div class="hold">{i("hold",32)}按住 2 秒，确认已看到</div></div><div class="foot"><span>确认后记录：<b style="color:#10253A;font-weight:600">收银员 A 在 POS_1013_0256 看到了</b></span><span>是不是同一个人，由店长在手机上判断</span></div></div></div></div></div>'''
b3 = f'''<div class="board" style="width:1536px"><h1>收银端：空闲时弹出两张照片</h1><div class="lead">安卓大屏、iPad、Windows 收银用同一种卡片。只显示在收银员这一面，不上客显；卡片打开时扫码枪照常能用。</div><div style="margin-top:26px;border-radius:14px;overflow:hidden;box-shadow:0 18px 44px rgba(16,24,40,.18)">{poscard}</div></div>'''
posstrip = f'''<div class="pos"><img src="file://{POSBG}">{hdr}<div class="strip"><div class="ld">{i("bell",22)}门店提醒</div><b class="mono">14:32</b><span style="flex:1;font-weight:500">有一条提醒需要核对，方便时点开</span><span style="font-size:14px;font-weight:600">刚收到，还没人确认</span><div class="op">查看{i("right",20)}</div></div></div>'''
def rule(ic,t,p): return f'<div style="flex:1;background:#fff;border-radius:12px;padding:18px 20px;display:flex;gap:14px">{i(ic,26,"#B73932")}<div><b style="font-size:17px">{t}</b><p style="font-size:14.5px;color:#475467;line-height:1.6;margin-top:4px">{p}</p></div></div>'
b4 = f'''<div class="board" style="width:1536px"><h1>收银端：正在收银时只出一条提示</h1><div class="lead">购物车里有商品或正在付款时，不弹照片。顾客可能就站在柜台前，提示条上也不写原因。</div><div style="margin-top:26px;border-radius:14px;overflow:hidden;box-shadow:0 18px 44px rgba(16,24,40,.18)">{posstrip}</div>
<div style="display:flex;gap:16px;margin-top:20px">{rule("monitor","一台确认，全店收起","任意一台按住确认后，其他收银端下次刷新时收起，不用每台都按。")}{rule("acheck","手机判断后一起结束","店长在手机上判断“是”或“不是”后，收银端也会收起。")}{rule("clock","30 分钟自动消失","没人处理也会收起，照片链接同时失效。记录留在手机的命中列表里。")}</div></div>'''

def shot(name, body, w, extra=""):
    p = pathlib.Path(TMP)/f"{name}.html"
    html = f'<!doctype html><meta charset="utf-8"><style>{CSS}{extra}</style>{body}<script>document.fonts.ready.then(()=>document.body.dataset.h=document.querySelector(".board").offsetHeight)</script>'
    p.write_text(html, encoding="utf-8")
    base = [CHROME,"--headless=new","--disable-gpu","--hide-scrollbars","--allow-file-access-from-files","--virtual-time-budget=4000",f"--user-data-dir={TMP}/chrome"]
    dom = subprocess.run(base+[f"--window-size={w},1200","--dump-dom",f"file://{p}"],capture_output=True,text=True).stdout
    h = int(dom.split('data-h="')[1].split('"')[0])
    subprocess.run(base+["--force-device-scale-factor=2",f"--window-size={w},{h}",f"--screenshot={OUT/name}.png",f"file://{p}"],capture_output=True)
    print(name, w, h)
shot("1-手机-收到提醒", b1, 1354); shot("2-手机-详情与处理", b2, 1354)
shot("3-收银端-弹出照片", b3, 1536, POSCSS); shot("4-收银端-收银中提示条", b4, 1536, POSCSS)
