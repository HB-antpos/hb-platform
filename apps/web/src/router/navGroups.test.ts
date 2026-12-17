import type { CurrentUser } from '../types/auth'
import type { TabItem } from '../types/router'

// routes 初始化 i18n 时会读取浏览器语言；测试只提供最小只读存根，不写入持久化存储。
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: () => null },
})

const { buildAccess } = await import('../utils/access')
const {
  buildMenus,
  getBreadcrumbItems,
  getCurrentElement,
  getOpenMenuKeys,
  getSelectedMenuKeys,
  NAV_GROUPS,
  normalizePersistedTabs,
  resolveRoute,
  toTabItem,
} = await import('./routes')
const { getVisibleNavGroupTabs, matchNavGroupTab, shouldMountNavGroupTab } = await import('./navGroupLogic')
const { P } = await import('../types/permissions')

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

function createUser(permissions: string[], roleNames: string[] = ['User']): CurrentUser {
  return {
    userGUID: 'nav-group-test',
    username: 'tester',
    email: 'tester@example.invalid',
    permissions,
    exactPermissions: permissions,
    roleNames,
    storeNames: [],
  }
}

function collectMenuKeys(items: unknown[] | undefined): string[] {
  return (items ?? []).flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const node = item as { key?: unknown; children?: unknown[] }
    return [String(node.key), ...collectMenuKeys(node.children)]
  })
}

const groupPaths = NAV_GROUPS.map((group) => group.path)
assert(groupPaths.length === 9, '九个合并页')
assert(new Set(groupPaths).size === groupPaths.length, '合并页地址不重复')

// 每个标签的地址仍能解析，且挂在所属合并页上（菜单高亮、共用页签都靠 navGroup）
for (const group of NAV_GROUPS) {
  const groupRoute = resolveRoute(group.path)
  assert(groupRoute?.meta.navGroup === group.path, `${group.path} 合并页路由必须登记`)
  assert(!groupRoute?.meta.hidden, `${group.path} 合并页是可见菜单项`)
  for (const tab of group.tabs) {
    const route = resolveRoute(tab.path)
    assert(route, `${tab.path} 原地址必须保留`)
    assert(route?.meta.hidden === true, `${tab.path} 不再单独出现在侧栏`)
    assert(route?.meta.navGroup === group.path, `${tab.path} 必须挂在 ${group.path}`)
    assert(route?.meta.activeMenu === group.path, `${tab.path} 侧栏高亮合并页`)
    if (tab.anyAccessKeys?.length) {
      assert(route?.meta.accessKey === undefined, `${tab.path} 声明了任一访问键就不再要求单个 accessKey`)
      assert(route?.meta.anyAccessKeys?.join(',') === tab.anyAccessKeys.join(','), `${tab.path} 沿用任一访问键`)
    } else {
      assert(route?.meta.accessKey === tab.accessKey, `${tab.path} 沿用原访问键`)
    }
  }
}

// 敏感页面不保活；工资单含薪资，离开页签即丢掉内存里的数据，也不保活。
// MYOB 对接保活：授权回跳是整页重新加载，缓存本来就是空的，保活不影响读取 ?myob= 参数。
const sensitivePaths = ['/system/remote-maintenance', '/system/face-cameras', '/system/face-match', '/pos-admin/payslips']
for (const group of NAV_GROUPS) {
  for (const tab of group.tabs) {
    assert(tab.keepAlive === !sensitivePaths.includes(tab.path), `${tab.path} 保活设置与原路由一致`)
  }
}

// 菜单：只有现金管理权限 → 只显示「结算与现金」，不显示单页，也不显示别的合并页
const cashOnly = buildAccess(createUser([P.Cash.OverviewView]))
const cashMenuKeys = collectMenuKeys(buildMenus(cashOnly))
assert(cashMenuKeys.includes('/pos-admin/settlement-cash'), '任一标签有权限即显示合并页')
assert(!cashMenuKeys.includes('/pos-admin/store-cash'), '标签页不再单独出现在菜单里')
assert(!cashMenuKeys.includes('/pos-admin/products-pricing'), '无权限的合并页不显示')
const settlement = NAV_GROUPS.find((group) => group.path === '/pos-admin/settlement-cash')!
assert(
  getVisibleNavGroupTabs(settlement, cashOnly).map((tab) => tab.path).join(',') === '/pos-admin/store-cash',
  '只显示有权限的标签（Linkly 仅管理员、日结需独立权限）',
)
// 收银用户条码不再出现在侧栏
const admin = buildAccess(createUser([], ['Admin']))
const adminMenuKeys = collectMenuKeys(buildMenus(admin))
assert(!adminMenuKeys.includes('/pos-admin/cash-register-users'), '收银用户条码不在侧栏')
assert(resolveRoute('/pos-admin/cash-register-users'), '收银用户条码地址保留')
for (const path of groupPaths) {
  assert(adminMenuKeys.includes(path), `管理员菜单包含 ${path}`)
}

// 顶部页签：同组标签共用一个页签，path 跟随当前标签
const usersTab = toTabItem('/system/users', admin)
const rolesTab = toTabItem('/system/roles', admin)
assert(usersTab?.key === '/system/accounts' && rolesTab?.key === '/system/accounts', '同组共用页签 key')
assert(rolesTab?.path === '/system/roles', '页签记住当前标签地址')
assert(usersTab?.keepAlive === true, '合并页外壳按组缓存')
assert(getSelectedMenuKeys('/system/roles', admin).join(',') === '/system/accounts', '侧栏高亮合并页')
const crumbs = getBreadcrumbItems('/system/roles', admin, '账号与权限').map((item) => item.title)
assert(crumbs.length === 3, '面包屑：父菜单 / 合并页 / 当前标签')

// 考勤两个合并页：考勤审核成为排班考勤页内「考勤记录」后的子标签（外层只剩一个标签），MYOB 对接并入工时与工资
const scheduleGroup = NAV_GROUPS.find((group) => group.path === '/pos-admin/attendance')!
const payrollGroup = NAV_GROUPS.find((group) => group.path === '/pos-admin/payroll')!
assert(
  scheduleGroup.tabs.map((tab) => tab.path).join(',') === '/pos-admin/schedule-attendance',
  '排班考勤合并页只剩一个标签，考勤审核已并入页内子标签',
)
assert(
  scheduleGroup.tabs[0].anyAccessKeys?.join(',') === 'canViewAttendanceSchedule,canReviewAttendance',
  '排班考勤标签：排班查看或审核任一即可进入',
)
assert(
  payrollGroup.tabs.map((tab) => tab.path).join(',') === '/pos-admin/attendance-payroll,/pos-admin/payslips,/pos-admin/myob',
  '工时与工资合并页含工时与工资、工资单、MYOB 对接（顺序与设计图一致）',
)
assert(payrollGroup.tabs.find((tab) => tab.path === '/pos-admin/payslips')?.keepAlive === false, '工资单含薪资，不保活')
assert(
  payrollGroup.tabs.find((tab) => tab.path === '/pos-admin/myob')?.keepAlive === true,
  'MYOB 对接保活：切到别的页签再回来保留所选子页签、公司与视图',
)
for (const path of ['/pos-admin/attendance-review', '/pos-admin/myob', '/pos-admin/payslips']) {
  assert(!adminMenuKeys.includes(path), `${path} 不再单独出现在侧栏`)
}
// 只有审核权限：仍显示「排班考勤」合并页并能进入唯一的标签（页内只会显示「考勤审核」子标签），不能因合并丢入口
const reviewerOnly = buildAccess(createUser([P.Attendance.ApprovalReviewManagedStore]))
assert(collectMenuKeys(buildMenus(reviewerOnly)).includes('/pos-admin/attendance'), '审核权限显示排班考勤合并页')
assert(
  getVisibleNavGroupTabs(scheduleGroup, reviewerOnly).map((tab) => tab.path).join(',') === '/pos-admin/schedule-attendance',
  '审核权限能进入排班考勤标签',
)
assert(reviewerOnly.canViewAttendanceSchedule === false && reviewerOnly.canReviewAttendance === true, '审核权限不连带排班查看')
assert(Boolean(resolveRoute('/pos-admin/schedule-attendance')), '排班考勤路由登记')
// 只有排班查看权限：能进入，页内看不到审核（页面按 canReviewAttendance 控制）
const scheduleOnly = buildAccess(createUser([P.Attendance.ScheduleViewStore]))
assert(
  getVisibleNavGroupTabs(scheduleGroup, scheduleOnly).map((tab) => tab.path).join(',') === '/pos-admin/schedule-attendance',
  '排班查看权限能进入排班考勤标签',
)
assert(scheduleOnly.canReviewAttendance === false, '排班查看权限不连带审核')
// 两种权限都没有：看不到该合并页
const noAttendance = buildAccess(createUser([P.Cash.OverviewView]))
assert(getVisibleNavGroupTabs(scheduleGroup, noAttendance).length === 0, '无考勤相关权限不显示排班考勤标签')
assert(!collectMenuKeys(buildMenus(noAttendance)).includes('/pos-admin/attendance'), '无考勤相关权限不显示排班考勤菜单')
// 工时与工资菜单在「系统管理」下（地址仍是 /pos-admin/*），收银管理里不再有；面包屑和展开的父菜单跟着走
const menuChildren = (parentKey: string) =>
  collectMenuKeys((buildMenus(admin) ?? []).filter((item) => String(item?.key) === parentKey)).slice(1)
assert(menuChildren('/system').includes('/pos-admin/payroll'), '工时与工资在系统管理下')
assert(!menuChildren('/pos-admin').includes('/pos-admin/payroll'), '工时与工资不再在收银管理下')
for (const path of ['/pos-admin/payroll', ...payrollGroup.tabs.map((tab) => tab.path)]) {
  assert(getOpenMenuKeys(path, admin).join(',') === '/system', `${path} 展开系统管理`)
}
// 只有 MYOB 权限：只显示「工时与工资」合并页，且只剩 MYOB 对接一个标签
const myobOnly = buildAccess(createUser([P.Myob.ConnectionManage]))
assert(collectMenuKeys(buildMenus(myobOnly)).includes('/pos-admin/payroll'), 'MYOB 权限显示工时与工资合并页')
assert(
  getVisibleNavGroupTabs(payrollGroup, myobOnly).map((tab) => tab.path).join(',') === '/pos-admin/myob',
  'MYOB 权限只看到 MYOB 对接标签',
)
// 只有工资单权限：同样只显示「工时与工资」合并页，且只剩「工资单」一个标签（不连带工时与工资、MYOB 对接）
const payslipOnly = buildAccess(createUser([P.Myob.PayslipViewManagedStore]))
assert(collectMenuKeys(buildMenus(payslipOnly)).includes('/pos-admin/payroll'), '工资单权限显示工时与工资合并页')
assert(
  getVisibleNavGroupTabs(payrollGroup, payslipOnly).map((tab) => tab.path).join(',') === '/pos-admin/payslips',
  '工资单权限只看到工资单标签',
)
assert(
  getVisibleNavGroupTabs(payrollGroup, myobOnly).every((tab) => tab.path !== '/pos-admin/payslips'),
  'MYOB 连接权限不连带工资单标签',
)
assert(getBreadcrumbItems('/pos-admin/payslips', admin).length === 3, '工资单面包屑含合并页与标签')
assert(getSelectedMenuKeys('/pos-admin/payslips', admin).join(',') === '/pos-admin/payroll', '工资单侧栏高亮工时与工资')
// 面包屑：首个标签与合并页同名时只保留一级；其余标签仍是「父菜单 / 合并页 / 当前标签」
assert(getBreadcrumbItems('/pos-admin/schedule-attendance', admin).length === 2, '同名标签不重复面包屑')
assert(getBreadcrumbItems('/pos-admin/myob', admin).length === 3, 'MYOB 对接面包屑含合并页与标签')
// 旧「考勤审核」地址只做跳转（转到页内 ?tab=review），不生成页签，需要审核权限才放行，侧栏仍高亮排班考勤
const reviewRedirect = resolveRoute('/pos-admin/attendance-review')
assert(reviewRedirect?.meta.hidden === true && reviewRedirect.meta.accessKey === 'canReviewAttendance', '旧考勤审核地址保留为隐藏跳转路由')
assert(reviewRedirect?.meta.activeMenu === '/pos-admin/attendance', '旧考勤审核地址侧栏高亮排班考勤')
assert(toTabItem('/pos-admin/attendance-review', admin) === null, '旧考勤审核地址只跳转，不生成页签')
assert(getSelectedMenuKeys('/pos-admin/myob', admin).join(',') === '/pos-admin/payroll', 'MYOB 对接侧栏高亮工时与工资')

// 商品陈列图：「商品与价格」合并页的第 5 个标签（排在促销之后），保活；只有陈列图权限的账号只看到这一个标签，
// 且不连带出现商品维护 / 价格类标签；商品价格类权限也看不到它。
const productsGroup = NAV_GROUPS.find((group) => group.path === '/pos-admin/products-pricing')!
assert(
  productsGroup.tabs.map((tab) => tab.path).join(',') ===
    '/pos-admin/products,/pos-admin/store-product-price,/pos-admin/pricing-strategies,/pos-admin/promotions,/pos-admin/planograms',
  '商品与价格合并页含商品陈列图标签（排在促销之后）',
)
assert(productsGroup.tabs.find((tab) => tab.path === '/pos-admin/planograms')?.keepAlive === true, '商品陈列图保活')
assert(productsGroup.tabs.find((tab) => tab.path === '/pos-admin/planograms')?.accessKey === 'canViewPlanogram', '商品陈列图独立访问键')
assert(!adminMenuKeys.includes('/pos-admin/planograms'), '商品陈列图不单独出现在侧栏')
const planogramOnly = buildAccess(createUser([P.Planogram.View]))
assert(collectMenuKeys(buildMenus(planogramOnly)).includes('/pos-admin/products-pricing'), '陈列图权限显示商品与价格合并页')
assert(
  getVisibleNavGroupTabs(productsGroup, planogramOnly).map((tab) => tab.path).join(',') === '/pos-admin/planograms',
  '陈列图权限只看到商品陈列图标签',
)
const pricingOnly = buildAccess(createUser([P.PricingStrategy.View]))
assert(
  getVisibleNavGroupTabs(productsGroup, pricingOnly).every((tab) => tab.path !== '/pos-admin/planograms'),
  '价格策略权限不连带商品陈列图标签',
)
assert(resolveRoute('/pos-admin/planograms')?.meta.hidden === true, '商品陈列图是合并页内的隐藏路由')
assert(getBreadcrumbItems('/pos-admin/planograms', admin).length === 3, '商品陈列图面包屑含父菜单、合并页与标签')
assert(getSelectedMenuKeys('/pos-admin/planograms', admin).join(',') === '/pos-admin/products-pricing', '商品陈列图侧栏高亮商品与价格')
assert(toTabItem('/pos-admin/planograms', admin)?.key === '/pos-admin/products-pricing', '与同组标签共用一个顶部页签')

// 陈列方案设计器（批 2）：带参数的隐藏子页面，每个方案一个独立保活页签；不并进合并页的页签、不出现在侧栏，侧栏高亮「商品与价格」
const designerPath = '/pos-admin/planograms/0190f3c2-aaaa-7000-8000-0123456789ab/design'
const designerRoute = resolveRoute(designerPath)
assert(designerRoute?.path === '/pos-admin/planograms/:guid/design', '设计器路由按带参数的模式解析')
assert(designerRoute?.params.guid === '0190f3c2-aaaa-7000-8000-0123456789ab', '路由参数 guid 被解析出来')
assert(designerRoute?.meta.hidden === true && designerRoute?.meta.keepAlive === true, '设计器隐藏且保活')
assert(designerRoute?.meta.accessKey === 'canViewPlanogram', '设计器按查看权限进入')
assert(designerRoute?.meta.navGroup === undefined, '设计器不是合并页标签（有自己的页签）')
assert(!adminMenuKeys.includes('/pos-admin/planograms/:guid/design'), '设计器不出现在侧栏')
assert(getSelectedMenuKeys(designerPath, admin).join(',') === '/pos-admin/products-pricing', '设计器侧栏高亮商品与价格')
const designerTab = toTabItem(designerPath, admin)
assert(designerTab?.key === designerPath && designerTab.keepAlive === true, '每个方案一个独立保活页签（缓存键 = 路径）')
assert(designerTab?.routePath === '/pos-admin/planograms/:guid/design', '页签记录路由模式')
assert(
  toTabItem('/pos-admin/planograms/other-plan/design', admin)?.key !== designerTab?.key,
  '不同方案的设计器是不同页签',
)
assert(getCurrentElement(designerPath, planogramOnly) === designerRoute?.element, '只有查看权限的账号能打开设计器（页内按编辑权限只读）')
assert(getCurrentElement(designerPath, admin) === designerRoute?.element, '管理员能打开设计器')
assert(getCurrentElement(designerPath, pricingOnly) !== designerRoute?.element, '价格策略权限不能打开设计器（落到无权限页）')

// 本地存储里的旧页签归到合并页，同组只留一个
const persisted: TabItem[] = [
  { key: '/dashboard', path: '/dashboard', routePath: '/dashboard', title: '工作台', affix: true, closable: false, keepAlive: true },
  { key: '/system/users', path: '/system/users', routePath: '/system/users', title: '用户管理', closable: true, keepAlive: true },
  { key: '/system/roles', path: '/system/roles', routePath: '/system/roles', title: '角色管理', closable: true, keepAlive: true },
  { key: '/pos-admin/suppliers', path: '/pos-admin/suppliers', routePath: '/pos-admin/suppliers', title: '供应商管理', closable: true, keepAlive: true },
]
const normalized = normalizePersistedTabs(persisted)
assert(normalized.map((tab) => tab.key).join(',') === '/dashboard,/system/accounts,/pos-admin/suppliers', '旧页签归并且去重')
assert(normalized[1].path === '/system/users', '归并后保留第一个旧页签的地址')

// 标签挂载规则
const devices = NAV_GROUPS.find((group) => group.path === '/system/devices')!
const deviceTab = devices.tabs.find((tab) => tab.path === '/system/device-registration')!
const remoteTab = devices.tabs.find((tab) => tab.path === '/system/remote-maintenance')!
const visited = new Set([deviceTab.path, remoteTab.path])
assert(shouldMountNavGroupTab(deviceTab, { activePath: remoteTab.path, groupInForeground: true, visited }), '保活标签切走后仍挂载')
assert(!shouldMountNavGroupTab(deviceTab, { activePath: remoteTab.path, groupInForeground: true, visited: new Set() }), '没访问过的标签不挂载')
assert(!shouldMountNavGroupTab(remoteTab, { activePath: deviceTab.path, groupInForeground: true, visited }), '敏感标签切走即卸载')
assert(!shouldMountNavGroupTab(remoteTab, { activePath: remoteTab.path, groupInForeground: false, visited }), '离开合并页时敏感标签卸载')
assert(shouldMountNavGroupTab(remoteTab, { activePath: remoteTab.path, groupInForeground: true, visited }), '当前敏感标签挂载')
assert(matchNavGroupTab(devices.tabs, '/system/remote-maintenance/')?.path === remoteTab.path, '地址末尾斜杠也能匹配')
assert(matchNavGroupTab(devices.tabs, '/system/users') === undefined, '其他地址不匹配')

console.log('navGroups.test: ok')
