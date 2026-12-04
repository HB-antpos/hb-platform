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
