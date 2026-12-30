import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolveAuthorizedWebTarget } from '../utils/webPortalAccess'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

function source(path: string) {
  return readFileSync(resolve(path), 'utf8')
}

// 设备管家页挂在「设备与远程」合并页下面，登记点分散在路由、菜单预览、放行规则和菜单文案四处；
// 漏掉任何一处都不会编译报错，只会表现为页签不出现、角色预览里看不到，或没有工作台权限的账号被挡在外面。
const routes = source('src/router/routes.tsx')

assert(
  routes.includes("const PosAdminDeviceAgentPage = lazy(() => import('../pages/PosAdmin/DeviceAgent'))"),
  '设备管家页必须懒加载，不能进首屏包',
)

const devicesGroup = routes.slice(
  routes.indexOf('const DEVICES_NAV_GROUP'),
  routes.indexOf('const ACCOUNTS_NAV_GROUP'),
)
const tabLine = devicesGroup.split('\n').find((line) => line.includes("path: '/system/device-agent'"))
assert(tabLine, '设备管家页必须是「设备与远程」合并页里的一个页签')
assert(tabLine.includes("title: 'menu.deviceAgent'"), '页签标题用 menu.deviceAgent')
assert(tabLine.includes("accessKey: 'canViewDeviceRegistration'"), '页签沿用设备注册的查看权限')
assert(tabLine.includes('element: <PosAdminDeviceAgentPage />'), '页签渲染设备管家页')
// 与同组的设备管理页一样保活：切到别的页签再回来，没保存的策略修改和筛选条件还在。
assert(tabLine.includes('keepAlive: true'), '设备管家页保活')
// 保活的前提：开通码明文只活在结果弹窗自己的状态里，关闭弹窗即清空。
const tokenModal = source('src/pages/PosAdmin/DeviceAgent/EnrollmentTokenModal.tsx')
assert(/const close = \(\) => \{[^}]*setCreated\(null\)/.test(tokenModal), '关闭开通码弹窗必须清空明文')

const menuPreview = source('src/utils/webMenuPreview.ts')
assert(
  menuPreview.includes("{ path: '/system/device-agent', title: 'menu.deviceAgent', accessKey: 'canViewDeviceRegistration' }"),
  '角色菜单预览里要有设备管家页，且权限键与路由一致',
)

for (const language of ['zh', 'en'] as const) {
  const messages = JSON.parse(source(`src/i18n/locales/${language}.json`)) as { menu?: Record<string, string> }
  assert(messages.menu?.deviceAgent, `全局 ${language} 文案缺少 menu.deviceAgent`)
}

// 管理动作（生成开通码、吊销、保存策略）必须按设备注册的管理权限控制，只读账号只能看。
const page = source('src/pages/PosAdmin/DeviceAgent/index.tsx')
assert(page.includes('access.canManageDeviceRegistration'), '管理动作按设备注册的管理权限控制')

// 查找设备：地图按需加载、不进首屏，也不进设备管家页的主 chunk；只有地图组件能加载 OSM 图块。
const findDeviceSection = source('src/pages/PosAdmin/DeviceAgent/FindDeviceSection.tsx')
const locationMap = source('src/pages/PosAdmin/DeviceAgent/DeviceLocationMap.tsx')
assert(
  findDeviceSection.includes("const DeviceLocationMap = lazy(() => import('./DeviceLocationMap'))"),
  '设备位置地图必须 lazy() 按需加载',
)
assert(findDeviceSection.includes('mapVisible ?'), '地图必须由显式状态门控，打开详情时不得自动加载')
assert(locationMap.includes("await import('leaflet')"), 'Leaflet 必须在地图组件挂载后动态导入')
assert(locationMap.includes('https://tile.openstreetmap.org/'), '设备位置地图应使用明确的 OSM 图块地址')
assert(locationMap.includes('map?.remove()'), '关闭或切换时必须销毁 Leaflet 地图实例')
// 地图组件只依赖 antd / react / leaflet，不和页面共用运行时模块（类型导入除外）。
assert(!/^import (?!type )[^\n]*from '\.\//m.test(locationMap), '地图组件不得在运行时引用页面内的其他模块')
for (const file of ['index.tsx', 'DeviceDetailDrawer.tsx', 'FindDeviceSection.tsx', 'PolicyPanel.tsx', 'cells.tsx', 'logic.ts']) {
  const text = source(`src/pages/PosAdmin/DeviceAgent/${file}`)
  assert(!text.includes('tile.openstreetmap.org'), `${file} 不得直接加载 OSM 图块`)
  assert(!/from 'leaflet'/.test(text), `${file} 不得静态导入 Leaflet`)
}
// 电池曲线：手写 SVG 按需加载，不进设备管家页的主 chunk；曲线组件运行时只依赖同目录的纯计算文件（类型导入除外），不引图表库。
const batterySection = source('src/pages/PosAdmin/DeviceAgent/BatterySection.tsx')
const batteryChart = source('src/pages/PosAdmin/DeviceAgent/BatteryChart.tsx')
assert(batterySection.includes("const BatteryChart = lazy(() => import('./BatteryChart'))"), '电池曲线必须 lazy() 按需加载')
// 多行 import 也要认：花括号里没有引号，[^']*? 不会越过上一条 import 的路径。
const batteryChartLocalImports = [...batteryChart.matchAll(/^import (?!type )[^;']*?from '(\.[^']*)'/gm)].map((match) => match[1])
assert(batteryChartLocalImports.includes('./batteryChartLogic'), '电池曲线组件的计算放在 batteryChartLogic.ts')
assert(
  batteryChartLocalImports.every((path) => path === './batteryChartLogic'),
  `电池曲线组件不得在运行时引用页面内的其他模块：${batteryChartLocalImports.join(', ')}`,
)
for (const text of [batteryChart, source('src/pages/PosAdmin/DeviceAgent/batteryChartLogic.ts')]) {
  assert(!/from '(recharts|echarts|@ant-design\/charts|chart\.js|d3)/.test(text), '电池曲线不得引入图表库')
}

// 位置是敏感信息：没有「查看受管平板位置」权限时不请求位置接口；两个查找权限从权限码读，不复用设备注册的管理权限。
assert(findDeviceSection.includes('if (canViewLocation)'), '没有查看位置权限时不得请求位置接口')
assert(findDeviceSection.includes('{canViewLocation ? ('), '没有查看位置权限时不得显示位置区块')
assert(page.includes('P.DeviceRegistration.DeviceAgentViewLocation'), '看位置按单独的权限码控制')
assert(page.includes('P.DeviceRegistration.DeviceAgentFindDevice'), '立即定位 / 响铃按单独的权限码控制')

// 远程拍照：下指令与看照片各用一个权限码；没有 ViewPhoto 不渲染照片小节、不请求；照片字节只以 blob: 地址存在内存，用完 revoke。
// 照片小节与设备管家页同一个 chunk：单独 lazy 会让页面 chunk 被它静态引用，失去页面级动态入口。
const remotePhotos = source('src/pages/PosAdmin/DeviceAgent/RemotePhotosSection.tsx')
const photoLogic = source('src/pages/PosAdmin/DeviceAgent/photoLogic.ts')
assert(page.includes('P.DeviceRegistration.DeviceAgentTakePhoto'), '拍照按单独的权限码控制')
assert(page.includes('P.DeviceRegistration.DeviceAgentViewPhoto'), '看照片按单独的权限码控制')
assert(findDeviceSection.includes("import RemotePhotosSection from './RemotePhotosSection'"), '远程照片小节留在设备管家页的 chunk 里')
assert(!/import\(['"]\.\/(RemotePhotosSection|TakePhotoModal)['"]\)/.test(findDeviceSection), '照片组件不得单独 lazy 拆块')
assert(findDeviceSection.includes('{canViewPhoto ? ('), '没有看照片权限时不得渲染照片小节')
assert(findDeviceSection.includes('{canTakePhoto ? photoButton() : null}'), '没有拍照权限时不显示拍照按钮')
assert(photoLogic.includes('URL.createObjectURL(blob)') && photoLogic.includes('revokeObjectURL'), '照片以 blob: 地址显示，并在用完时释放')
assert(remotePhotos.includes('created.dispose()'), '照片小节卸载时释放全部 blob: 地址')
// 拍照审计（第 2 期）：不加新路由，页面层只挂一个抽屉；没有 ViewPhoto 不挂载、不显示入口；同样留在页面 chunk 里不单独 lazy。
const photoAudit = source('src/pages/PosAdmin/DeviceAgent/PhotoAuditDrawer.tsx')
assert(page.includes("import PhotoAuditDrawer, { type PhotoAuditDrawerPreset } from './PhotoAuditDrawer'"), '拍照审计抽屉留在设备管家页的 chunk 里')
assert(!/import\(['"]\.\/PhotoAuditDrawer['"]\)/.test(page), '拍照审计抽屉不得单独 lazy 拆块')
assert(/\{canViewPhoto \? \(\s*<PhotoAuditDrawer\b/.test(page), '没有看照片权限时不得挂载拍照审计抽屉')
assert(/\{canViewPhoto \? \(\s*<Button icon=\{<FileSearchOutlined \/>\}/.test(page), '没有看照片权限时不显示「拍照审计」按钮')
assert(!routes.includes('photo-audit') && !routes.includes('PhotoAudit'), '拍照审计不加新路由')
for (const text of [remotePhotos, photoLogic, photoAudit, source('src/pages/PosAdmin/DeviceAgent/TakePhotoModal.tsx')]) {
  assert(!/localStorage|sessionStorage|indexedDB/.test(text), '照片和拍照理由不得写进浏览器存储')
}

// 丢失模式：标记 / 看案件 / 已找回与看解锁 PIN 各用一个权限码；没有权限不挂载、不请求；都留在设备管家页的 chunk 里，不加新路由。
const detailDrawer = source('src/pages/PosAdmin/DeviceAgent/DeviceDetailDrawer.tsx')
const lostFiles = ['MarkLostModal.tsx', 'LostMessageFields.tsx', 'LostModeSection.tsx', 'LostCaseView.tsx', 'LostCaseModals.tsx', 'LostTrackBlock.tsx', 'LostCasesDrawer.tsx', 'LostBanner.tsx', 'lostLogic.ts']
const lostSources = new Map(lostFiles.map((file) => [file, source(`src/pages/PosAdmin/DeviceAgent/${file}`)]))
const lostSource = (file: string) => lostSources.get(file) ?? ''
assert(page.includes('P.DeviceRegistration.DeviceAgentLostMode'), '丢失模式按单独的权限码控制')
assert(page.includes('P.DeviceRegistration.DeviceAgentViewLostPin'), '看解锁 PIN 按单独的权限码控制')
assert(/\{canLostMode \? \(\s*<LostBanner\b/.test(page), '没有丢失模式权限时不显示丢失横幅')
assert(page.includes('onOpenCases={() => setLostCasesOpen(true)}'), '点丢失横幅打开案件列表')
assert(/\{canLostMode \? \(\s*<LostCasesDrawer\b/.test(page), '没有丢失模式权限时不得挂载丢失案件抽屉')
assert(/revokeTarget\.lostCase \? <Alert/.test(page), '吊销丢失中的平板前要提醒')
assert(page.includes('DEVICE_AGENT_LOST_MODE_ACTIVE'), '重置锁屏密码因丢失模式被拒时要说清楚')
assert(detailDrawer.includes('canLostMode={canLostMode}') && detailDrawer.includes('canViewLostPin={canViewLostPin}'), '两个权限都要传到查找设备区块')
assert(findDeviceSection.includes('{canLostMode && !device.lostCase ? markLostButton() : null}'), '没有权限、或已在丢失中，不显示「标记丢失」')
assert(/\{canLostMode \? \(\s*<MarkLostModal\b/.test(findDeviceSection), '没有权限时不挂载标记弹窗，也就不会去预检')
assert(/if \(canLostMode\) \{[\s\S]*<LostCaseView\b/.test(lostSource('LostModeSection.tsx')), '没有丢失模式权限时只显示摘要，不请求案件')
assert(/\{canViewLocation \? \([\s\S]*trackBlock\(\)/.test(lostSource('LostCaseView.tsx')), '没有查看位置权限时不请求轨迹')
assert(/if \(!detail\.trackLocation\) \{[\s\S]*<LostTrackBlock\b/.test(lostSource('LostCaseView.tsx')), '「员工未归还」不定位，不请求轨迹')
assert(lostSource('LostTrackBlock.tsx').includes("const DeviceLocationMap = lazy(() => import('./DeviceLocationMap'))"), '轨迹地图沿用现有组件，按需加载')
assert(/points\.length > 0 && mapVisible \?/.test(lostSource('LostTrackBlock.tsx')), '轨迹地图点了才加载')
for (const [file, text] of [['index.tsx', page], ['FindDeviceSection.tsx', findDeviceSection], ...lostSources] as const) {
  assert(!/import\(['"]\.\/(?:Mark)?Lost\w*['"]\)/.test(text), `${file} 不得把丢失模式组件单独 lazy 拆块`)
}
for (const [file, text] of lostSources) {
  assert(!text.includes('tile.openstreetmap.org') && !/from 'leaflet'/.test(text), `${file} 不得直接加载地图`)
  assert(!/localStorage|sessionStorage|indexedDB/.test(text), `${file} 不得写浏览器存储`)
}
assert(!routes.includes('lost-case') && !routes.includes('LostCase'), '丢失案件不加新路由')
// 解锁 PIN：只有 LostPinModal 会请求；关弹窗、到点都清掉；作废在途请求；不写日志、不提供复制。
const lostModals = lostSource('LostCaseModals.tsx')
const pinModal = lostModals.slice(lostModals.indexOf('export function LostPinModal'), lostModals.indexOf('interface LostCaseActionModalProps'))
assert(pinModal.includes('getDeviceAgentLostPin(caseId)'), '解锁 PIN 由查看弹窗请求')
for (const [file, text] of [['index.tsx', page], ['FindDeviceSection.tsx', findDeviceSection], ...lostSources] as const) {
  assert(file === 'LostCaseModals.tsx' || !/getDeviceAgentLostPin\b/.test(text), `${file} 不得请求解锁 PIN`)
}
assert(lostModals.split('getDeviceAgentLostPin(').length === 2, '解锁 PIN 只有一处请求')
assert(/onClick=\{\(\) => void view\(\)\}/.test(pinModal) && !/useEffect\([^)]*view\(\)/.test(pinModal), '点「查看」才请求，打开弹窗不自动请求')
assert(/if \(open\) \{\s*return\s*\}\s*requestIdRef\.current \+= 1\s*setShown\(null\)/.test(pinModal), '关弹窗要作废在途请求并清掉 PIN')
assert(/if \(left <= 0\) \{\s*setShown\(null\)/.test(pinModal), '到点要清掉 PIN')
assert(!/console\.|copyable/.test(pinModal), '解锁 PIN 不写控制台、不提供复制')

// 没有工作台权限、只有设备注册查看权限的账号也要能直达本页；没有该权限的不行。
type PortalAccess = Parameters<typeof resolveAuthorizedWebTarget>[1]
function portalAccess(overrides: Partial<PortalAccess>): PortalAccess {
  return new Proxy(overrides as PortalAccess, {
    // 其余权限一律视为没有；hasPermission 一律返回 false。
    get: (target, key) => (key in target
      ? target[key as keyof PortalAccess]
      : key === 'hasPermission' ? () => false : false),
  })
}
assert(
  resolveAuthorizedWebTarget('/system/device-agent', portalAccess({ canViewDeviceRegistration: true })) === '/system/device-agent',
  '有设备注册查看权限的账号可以直达设备管家页',
)
assert(
  resolveAuthorizedWebTarget('/system/device-agent', portalAccess({})) === undefined,
  '没有设备注册查看权限的账号不能直达设备管家页',
)

console.log('deviceAgentRoute.test: ok')
