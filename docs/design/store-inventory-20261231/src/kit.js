// 设计稿共用小工具：图标、手机壳、来源标记；出图前量画板尺寸并查有没有放不下的内容。
// 出图脚本读 <body data-w data-h data-bad data-err>：data-bad、data-err 都应为空。
window.onerror = (m) => { document.body.dataset.err = String(m); };

const ic = (n, s = '') => `<i class="ti ti-${n}"${s ? ` style="${s}"` : ''}></i>`;
const sb = (t = '9:41') => `<div class="sb"><span>${t}</span><span>${ic('wifi')}${ic('battery-3')}</span></div>`;
const appbar = (title, sub = '', right = '') =>
  `<div class="appbar">${ic('chevron-left')}<div class="ttl"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</div>${right}</div>`;
// 一部手机：状态栏 + 标题栏 + 页面 + 可选的底部按钮栏 + 可选的弹层
const phone = ({ time = '9:41', bar, body, foot = '', cover = '', flush = false, clip = false }) =>
  `<div class="phone">${sb(time)}${bar}<div class="pg${flush ? ' flush' : ''}${clip ? ' clip' : ''}">${body}</div>${foot}<div class="home"></div>${cover}</div>`;
const col = (n, title, desc, ph) =>
  `<div class="col">${ph}<div class="cap"><b>${n}</b><div><h3>${title}</h3><p>${desc}</p></div></div></div>`;
// 库存来源标记：real 实盘、acc 入库累计、est 预测、none 无库存数据、neg 卖超
const src = (type, text) => `<span class="pill s-${type}">${text}</span>`;
const th = (icon = 'photo', cls = '') => `<div class="th ${cls}">${ic(icon)}</div>`;

// ---------- Web 后台 ----------
// 外壳：顶栏 + 左侧图标导航 + 主区。sideOn 是高亮哪个图标（2 = POS 后台，3 = 仓库管理）
const shell = (crumb, main, sideOn = 2) => `<div class="screen"><div class="top"><div class="logo">HB</div><span class="crumb">${crumb}</span><span class="me">${ic('user-circle', 'font-size:18px')}Admin</span></div>
  <div class="body"><div class="side">${['home', 'shopping-cart', 'building-store', 'building-warehouse', 'chart-bar', 'users', 'settings'].map((n, i) => `<div class="${i === sideOn ? 'on' : ''}">${ic(n)}</div>`).join('')}</div><div class="main">${main}</div></div></div>`;
// 「分店库存」页的五个页签
const invTabs = (on) => `<div class="ptabs">${[['库存'], ['盘点'], ['入库单据', 3], ['自用和损耗'], ['预测校验']].map(([t, n], i) => `<div class="${i === on ? 'on' : ''}">${t}${n ? `<em>${n}</em>` : ''}</div>`).join('')}</div>`;
const prod = (name, code) => `<div class="fx" style="gap:8px">${th('photo', 'sm')}<div><div class="pn">${name}</div><div class="pc">${code}</div></div></div>`;
const note = (title, text) => `<div class="note"><h4>${title}</h4>${text}</div>`;

addEventListener('load', async () => {
  try { await document.fonts.ready; } catch (e) { /* 图标字体没加载到也照常量尺寸 */ }
  const bad = [];
  // 手机里的页面区、底部弹层、带 .ov 的容器：内容比容器高或宽就算放不下。
  // 带 .clip 的是故意让长列表在屏幕底部截断（表示还能往下滑），不算。
  document.querySelectorAll('.phone .pg:not(.clip), .phone .sheet, .ov').forEach((el, i) => {
    if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) {
      bad.push(`${el.className.split(' ')[0]}#${i} ${el.scrollWidth}x${el.scrollHeight}>${el.clientWidth}x${el.clientHeight}`);
    }
  });
  const c = document.querySelector('.canvas').getBoundingClientRect();
  document.body.dataset.w = Math.ceil(c.width);
  document.body.dataset.h = Math.ceil(c.height);
  document.body.dataset.bad = bad.join(' | ');
});
