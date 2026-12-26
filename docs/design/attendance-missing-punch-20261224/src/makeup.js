// 整周补工时设计图共用样例（网页、App 同一份数据）：Mia，每天 10:00–16:00，时间轴 09:00–17:00
const av=(i,c)=>`<div class="av" style="background:${c}">${i}</div>`;
const MIA=`<div style="display:flex;gap:10px;align-items:center">${av('MB','#C11574')}<div><b>Mia Brown</b> <span class="bg b-ty">兼职</span><div class="k">12-14 ~ 12-20 · 每天 10:00–16:00</div></div></div>`;
const pct=t=>{const [h,m]=t.split(':');return((+h-9)*60+ +m)/4.8};
const seg=(c,a,b)=>`<i class="${c}" style="left:${pct(a)}%;width:${pct(b)-pct(a)}%"></i>`;
const DAYS=[['周一','12-14','09:35–16:02','','25',seg('mu','9:35','10:00')+seg('b','10:00','16:00'),'早到 25'],
['周二','12-15','10:18–16:00','18','',seg('x','10:00','10:18')+seg('b','10:18','16:00'),'迟到 18'],
['周四','12-17','09:58–15:20','40','',seg('b','10:00','15:20')+seg('x','15:20','16:00'),'早退 40'],
['周五','12-18','09:38–16:30','','22',seg('mu','9:38','10:00')+seg('b','10:00','16:00')+seg('ot','16:00','16:30'),'早到 22；晚走 30 已算加班'],
['周六','12-19','09:57–16:35','','35',seg('b','10:00','16:00')+seg('mu','16:00','16:35'),'晚走 35']];
const lns=(...r)=>`<div class="mk" style="margin-top:0">${r.map(([a,b,c=''])=>`<div class="${c}"><span>${a}</span><b>${b}</b></div>`).join('')}</div>`;
