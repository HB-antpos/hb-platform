import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import type { CurrentUser } from '../types/auth'
import { P } from '../types/permissions'
import { buildAccess } from '../utils/access'
import { buildWebRoleMenuPreview, getAccessKeyPermissionCodes, type WebMenuPreviewNode } from '../utils/webMenuPreview'
import { getDefaultWebPath, hasBackendNavigationAccess, resolveAuthorizedWebTarget } from '../utils/webPortalAccess'

// 「仓库配货」的登记：路由、权限、菜单（后端菜单和角色菜单预览）、登录后落到哪一页。

const PATH = '/warehouse/store-allocation'

function accessOf(permissions: string[], roleNames = ['User']) {
  const user: CurrentUser = {
    userGUID: 'allocation-user', username: 'allocation-user', email: 'allocation@example.invalid', permissions, exactPermissions: permissions, roleNames, storeNames: [],
  }
  return buildAccess(user)
}

function findNode(nodes: WebMenuPreviewNode[] | undefined, path: string): WebMenuPreviewNode | undefined {
  return nodes?.map((node) => (node.path === path ? node : findNode(node.children, path))).find(Boolean)
}

// 路由：懒加载、保活、用本页的访问键。
const routes = readFileSync(resolve('src/router/routes.tsx'), 'utf8')
assert.ok(routes.includes("const StoreAllocationPage = lazy(() => import('../pages/Warehouse/StoreAllocation'))"), '页面必须懒加载，不进首屏包')
const start = routes.indexOf(`path: '${PATH}'`)
assert.ok(start >= 0, '必须登记路由')
const route = routes.slice(start, routes.indexOf('/>', start))
for (const text of ["title: 'menu.storeAllocation'", "icon: 'ShopOutlined'", 'keepAlive: true', "accessKey: 'canUseStoreAllocation'", 'element: <StoreAllocationPage ']) {
  assert.ok(route.includes(text), `路由缺少 ${text}`)
}
// 本地菜单里不显示：没有一家店启用库存时，后端菜单会去掉这一项；本地要是写着可见，整个菜单就会退回本地那份。
assert.ok(route.includes('hidden: true'), '菜单项只由后端菜单提供')
assert.ok(routes.includes('ShopOutlined: <ShopOutlined />'), '后端菜单的图标要在 iconMap 里')
// 放在仓库管理下面、紧跟分店订货。
const warehouseGroup = routes.slice(routes.indexOf("path: '/warehouse',"))
assert.ok(
  warehouseGroup.indexOf("path: '/warehouse/store-orders'") < warehouseGroup.indexOf(`path: '${PATH}'`)
  && warehouseGroup.indexOf(`path: '${PATH}'`) < warehouseGroup.indexOf("path: '/warehouse/preorders'"),
)

// 后端菜单：同一路径、同一标题、同一图标、同一权限；只有配货权限的账号也要拿得到后台菜单。
const navigation = readFileSync(resolve('../../services/backend/BlazorApp.Api/Services/NavigationService.cs'), 'utf8')
assert.ok(navigation.includes(`Path = "${PATH}", TitleKey = "menu.storeAllocation", Icon = "ShopOutlined", Permission = Permissions.Warehouse.StoreAllocation`))
const backendAccess = navigation.slice(navigation.indexOf('private static bool HasBackendNavigationAccess'))
assert.ok(backendAccess.slice(0, backendAccess.indexOf('private static bool CanAccess')).includes('Permissions.Warehouse.StoreAllocation'))

// 菜单文案中英文都有。
for (const locale of ['zh', 'en']) {
  const messages = JSON.parse(readFileSync(resolve(`src/i18n/locales/${locale}.json`), 'utf8')) as { menu: Record<string, string> }
  assert.ok(messages.menu.storeAllocation, `${locale} 缺少 menu.storeAllocation`)
}

// 权限：只认 Warehouse.StoreAllocation；别的仓库权限（管订单、拣货、打包、总管）都不顺带放行。
assert.equal(P.Warehouse.StoreAllocation, 'Warehouse.StoreAllocation')
assert.deepEqual(getAccessKeyPermissionCodes('canUseStoreAllocation'), [P.Warehouse.StoreAllocation])
{
  const access = accessOf([P.Warehouse.StoreAllocation])
  assert.equal(access.canUseStoreAllocation, true)
  assert.equal(access.canManageWarehouseOrders, false, '有配货权限不等于能管仓库订单')
  assert.equal(hasBackendNavigationAccess(access), true, '只有配货权限也要能进后台')
  assert.equal(getDefaultWebPath(access), PATH)
  assert.equal(resolveAuthorizedWebTarget(PATH, access), PATH)
  assert.equal(resolveAuthorizedWebTarget('/warehouse/store-orders', access), undefined, '不能顺带放行分店订货列表')
  const preview = buildWebRoleMenuPreview(access, (key) => key, { includeHidden: true })
  assert.equal(findNode(preview, PATH)?.visible, true, '角色菜单预览要显示这一页')
  assert.equal(findNode(preview, '/warehouse/store-orders')?.visible, false)
}
for (const permission of [P.Warehouse.Manage, P.Warehouse.ManageOrders, P.Warehouse.Picking, P.Warehouse.Packing, P.Inventory.View, P.Inventory.Manage]) {
  const access = accessOf([permission])
  assert.equal(access.canUseStoreAllocation, false, `${permission} 不能进仓库配货`)
  const preview = buildWebRoleMenuPreview(access, (key) => key, { includeHidden: true })
  assert.notEqual(findNode(preview, PATH)?.visible, true, `${permission} 的角色菜单预览不该显示仓库配货`)
}
assert.equal(accessOf([], ['Admin']).canUseStoreAllocation, true, '管理员自动有')

// 这个权限给了仓库经理：原来登录落到哪一页，加了之后还落到哪一页。
for (const permission of [P.Warehouse.ManageOrders, P.Warehouse.Manage, P.Warehouse.Packing, P.Container.View, P.Inventory.View, P.Dashboard.View]) {
  const before = getDefaultWebPath(accessOf([permission]))
  assert.notEqual(before, PATH)
  assert.equal(getDefaultWebPath(accessOf([permission, P.Warehouse.StoreAllocation])), before, `加了配货权限之后，${permission} 的默认页变了`)
}

console.log('storeAllocationRoute.test: ok')
