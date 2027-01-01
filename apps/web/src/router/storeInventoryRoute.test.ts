import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import type { CurrentUser } from '../types/auth'
import { P } from '../types/permissions'
import { buildAccess } from '../utils/access'
import { buildWebRoleMenuPreview, getAccessKeyPermissionCodes, type WebMenuPreviewNode } from '../utils/webMenuPreview'
import { getDefaultWebPath, hasBackendNavigationAccess, resolveAuthorizedWebTarget } from '../utils/webPortalAccess'

// 「分店库存」的登记：路由、权限、菜单（后端菜单和角色菜单预览）、登录后落到哪一页。

const PATH = '/pos-admin/store-inventory'

function accessOf(permissions: string[], roleNames = ['User']) {
  const user: CurrentUser = {
    userGUID: 'inventory-user', username: 'inventory-user', email: 'inventory@example.invalid', permissions, exactPermissions: permissions, roleNames, storeNames: [],
  }
  return buildAccess(user)
}

function findNode(nodes: WebMenuPreviewNode[] | undefined, path: string): WebMenuPreviewNode | undefined {
  return nodes?.map((node) => (node.path === path ? node : findNode(node.children, path))).find(Boolean)
}

// 路由：懒加载、保活、用本页的访问键。
const routes = readFileSync(resolve('src/router/routes.tsx'), 'utf8')
assert.ok(routes.includes("const StoreInventoryPage = lazy(() => import('../pages/PosAdmin/StoreInventory'))"), '页面必须懒加载，不进首屏包')
const start = routes.indexOf(`path: '${PATH}'`)
assert.ok(start >= 0, '必须登记路由')
const route = routes.slice(start, routes.indexOf('/>', start))
for (const text of ["title: 'menu.storeInventory'", "icon: 'DatabaseOutlined'", 'keepAlive: true', "accessKey: 'canViewStoreInventory'", 'element: <StoreInventoryPage ']) {
  assert.ok(route.includes(text), `路由缺少 ${text}`)
}
// 本地菜单里不显示：没有一家店启用库存时，后端菜单会去掉这一项；本地要是写着可见，整个菜单就会退回本地那份。
assert.ok(route.includes('hidden: true'), '菜单项只由后端菜单提供')
assert.ok(routes.includes('DatabaseOutlined: <DatabaseOutlined />'), '后端菜单的图标要在 iconMap 里')

// 后端菜单：同一路径、同一权限；只有库存权限的账号也要拿得到后台菜单。
const navigation = readFileSync(resolve('../../services/backend/BlazorApp.Api/Services/NavigationService.cs'), 'utf8')
assert.ok(navigation.includes(`Path = "${PATH}", TitleKey = "menu.storeInventory", Icon = "DatabaseOutlined", Permission = Permissions.Inventory.View`))
const backendAccess = navigation.slice(navigation.indexOf('private static bool HasBackendNavigationAccess'))
assert.ok(backendAccess.slice(0, backendAccess.indexOf('private static bool CanAccess')).includes('Permissions.Inventory.View'))

// 权限：能看或能管的都能进；只有入库权限、别的权限都不行。
assert.deepEqual([P.Inventory.View, P.Inventory.Receive, P.Inventory.Manage], ['Inventory.View', 'Inventory.Receive', 'Inventory.Manage'])
assert.deepEqual(getAccessKeyPermissionCodes('canViewStoreInventory'), [P.Inventory.View, P.Inventory.Manage])
for (const permission of [P.Inventory.View, P.Inventory.Manage]) {
  const access = accessOf([permission])
  assert.equal(access.canViewStoreInventory, true)
  assert.equal(hasBackendNavigationAccess(access), true, '只有库存权限也要能进后台')
  assert.equal(getDefaultWebPath(access), PATH)
  assert.equal(resolveAuthorizedWebTarget(`${PATH}?tab=receipts&store=1013`, access), `${PATH}?tab=receipts&store=1013`, '带筛选的地址要保留')
  assert.equal(resolveAuthorizedWebTarget('/pos-admin/local-supplier-invoices', access), undefined, '不能顺带放行进货单')
  const preview = buildWebRoleMenuPreview(access, (key) => key, { includeHidden: true })
  assert.equal(findNode(preview, PATH)?.visible, true, '角色菜单预览要显示这一页')
}
for (const permission of [P.Inventory.Receive, P.LocalPurchase.View, P.StorePacking.Use, P.Orders.View]) {
  assert.equal(accessOf([permission]).canViewStoreInventory, false, `${permission} 不能进分店库存`)
}
assert.equal(accessOf([], ['Admin']).canViewStoreInventory, true, '管理员自动有')

// 这批权限给了店长和订货账号：原来登录落到哪一页，加了之后还落到哪一页。
for (const permission of [P.StorePacking.Use, P.Cash.OverviewView, P.LocalPurchase.View, P.SeasonalCards.Remaining.ViewAllStores, P.Dashboard.View]) {
  const before = getDefaultWebPath(accessOf([permission]))
  assert.notEqual(before, PATH)
  assert.equal(getDefaultWebPath(accessOf([permission, P.Inventory.View, P.Inventory.Receive])), before, `加了库存权限之后，${permission} 的默认页变了`)
}

console.log('storeInventoryRoute.test: ok')
