import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import type { CurrentUser } from '../types/auth'
import { P } from '../types/permissions'
import { buildAccess } from '../utils/access'
import { buildWebRoleMenuPreview, getAccessKeyPermissionCodes, type WebMenuPreviewNode } from '../utils/webMenuPreview'
import { getDefaultWebPath, hasBackendNavigationAccess, resolveAuthorizedWebTarget } from '../utils/webPortalAccess'

// 「供应商订货推荐」的登记：路由、权限、菜单（后端菜单和角色菜单预览）、登录后落到哪一页。

const PATH = '/pos-admin/store-reorder'
const INVENTORY_PATH = '/pos-admin/store-inventory'

function accessOf(permissions: string[], roleNames = ['User']) {
  const user: CurrentUser = {
    userGUID: 'reorder-user', username: 'reorder-user', email: 'reorder@example.invalid', permissions, exactPermissions: permissions, roleNames, storeNames: [],
  }
  return buildAccess(user)
}

function findNode(nodes: WebMenuPreviewNode[] | undefined, path: string): WebMenuPreviewNode | undefined {
  return nodes?.map((node) => (node.path === path ? node : findNode(node.children, path))).find(Boolean)
}

// 路由：懒加载、保活、用本页的访问键。
const routes = readFileSync(resolve('src/router/routes.tsx'), 'utf8')
assert.ok(routes.includes("const StoreReorderPage = lazy(() => import('../pages/PosAdmin/StoreReorder'))"), '页面必须懒加载，不进首屏包')
const start = routes.indexOf(`path: '${PATH}'`)
assert.ok(start >= 0, '必须登记路由')
const route = routes.slice(start, routes.indexOf('/>', start))
for (const text of ["title: 'menu.storeReorder'", "icon: 'ShoppingCartOutlined'", 'keepAlive: true', "accessKey: 'canViewStoreReorder'", 'element: <StoreReorderPage ']) {
  assert.ok(route.includes(text), `路由缺少 ${text}`)
}
// 本地菜单里不显示：名下没有店启用库存时，后端菜单会去掉这一项；本地要是写着可见，整个菜单就会退回本地那份。
assert.ok(route.includes('hidden: true'), '菜单项只由后端菜单提供')
assert.ok(routes.includes('ShoppingCartOutlined: <ShoppingCartOutlined />'), '后端菜单的图标要在 iconMap 里')
// 紧跟在分店库存后面。
assert.ok(routes.indexOf(`path: '${INVENTORY_PATH}'`) < start && start < routes.indexOf("path: '/packing'", start))

// 后端菜单：同一路径、同一标题、同一图标、同一权限，也紧跟在分店库存后面；只有订货推荐权限的账号也要拿得到后台菜单。
const navigation = readFileSync(resolve('../../services/backend/BlazorApp.Api/Services/NavigationService.cs'), 'utf8')
const backendNode = `Path = "${PATH}", TitleKey = "menu.storeReorder", Icon = "ShoppingCartOutlined", Permission = Permissions.Inventory.Reorder`
assert.ok(navigation.includes(backendNode))
assert.ok(navigation.indexOf(`Path = "${INVENTORY_PATH}"`) < navigation.indexOf(backendNode) && navigation.indexOf(backendNode) < navigation.indexOf('Path = "/packing"'))
const backendAccess = navigation.slice(navigation.indexOf('private static bool HasBackendNavigationAccess'))
assert.ok(backendAccess.slice(0, backendAccess.indexOf('private static bool CanAccess')).includes('Permissions.Inventory.Reorder'))

// 菜单文案中英文都有，叫法是定好的。
for (const [locale, title] of [['zh', '供应商订货推荐'], ['en', 'Reorder suggestions']]) {
  const messages = JSON.parse(readFileSync(resolve(`src/i18n/locales/${locale}.json`), 'utf8')) as { menu: Record<string, string> }
  assert.equal(messages.menu.storeReorder, title)
}

// 权限：有订货推荐权限的（店长、订货账号）和能管库存的（总部）都能进；别的库存权限不顺带放行。
assert.equal(P.Inventory.Reorder, 'Inventory.Reorder')
assert.deepEqual(getAccessKeyPermissionCodes('canViewStoreReorder'), [P.Inventory.Reorder, P.Inventory.Manage])
for (const permission of [P.Inventory.Reorder, P.Inventory.Manage]) {
  const access = accessOf([permission])
  assert.equal(access.canViewStoreReorder, true)
  assert.equal(hasBackendNavigationAccess(access), true)
  assert.equal(resolveAuthorizedWebTarget(`${PATH}?store=9001`, access), `${PATH}?store=9001`, '带筛选的地址要保留')
  assert.equal(resolveAuthorizedWebTarget('/pos-admin/local-supplier-invoices', access), undefined, '不能顺带放行进货单')
  const preview = buildWebRoleMenuPreview(access, (key) => key, { includeHidden: true })
  assert.equal(findNode(preview, PATH)?.visible, true, '角色菜单预览要显示这一页')
}
{
  // 只有订货推荐权限：能进后台，落在这一页；分店库存页不顺带放行。
  const access = accessOf([P.Inventory.Reorder])
  assert.equal(access.canViewStoreInventory, false)
  assert.equal(getDefaultWebPath(access), PATH)
  assert.equal(resolveAuthorizedWebTarget(INVENTORY_PATH, access), undefined)
  assert.notEqual(findNode(buildWebRoleMenuPreview(access, (key) => key, { includeHidden: true }), INVENTORY_PATH)?.visible, true)
  // 能管库存的总部账号原来落在分店库存，现在还是。
  assert.equal(getDefaultWebPath(accessOf([P.Inventory.Manage])), INVENTORY_PATH)
}
for (const permission of [P.Inventory.View, P.Inventory.Receive, P.LocalPurchase.View, P.StorePacking.Use, P.Warehouse.StoreAllocation, P.Orders.View]) {
  const access = accessOf([permission])
  assert.equal(access.canViewStoreReorder, false, `${permission} 不能进订货推荐`)
  assert.equal(resolveAuthorizedWebTarget(PATH, access), undefined, `${permission} 登录后不能被带到订货推荐`)
  const preview = buildWebRoleMenuPreview(access, (key) => key, { includeHidden: true })
  assert.notEqual(findNode(preview, PATH)?.visible, true, `${permission} 的角色菜单预览不该显示订货推荐`)
}
assert.equal(accessOf([], ['Admin']).canViewStoreReorder, true, '管理员自动有')

// 这个权限默认给店长和订货账号，它们本来就有分店库存的查看和入库权限（第 1 批给的）：
// 原来进不进得了后台、登录落到哪一页，加了之后一样。入口规则排在最后一条，轮不到它先匹配。
const inventory = [P.Inventory.View, P.Inventory.Receive]
for (const others of [[], [P.StorePacking.Use], [P.Cash.OverviewView], [P.LocalPurchase.View], [P.SeasonalCards.Remaining.ViewAllStores], [P.Dashboard.View], [P.Warehouse.StoreAllocation]]) {
  const before = accessOf([...inventory, ...others])
  const after = accessOf([...inventory, ...others, P.Inventory.Reorder])
  assert.notEqual(getDefaultWebPath(before), PATH)
  assert.equal(getDefaultWebPath(after), getDefaultWebPath(before), `加了订货推荐权限之后，${others.join() || '只有库存权限'} 的默认页变了`)
  assert.equal(after.canAccessAdminShell, before.canAccessAdminShell)
}
// 纯订货员账号在网页上只有订货前台：加了之后还是进不了后台，地址也带不过去。
for (const roleName of ['Order', '订货员']) {
  const before = accessOf([P.OrderFront.View, ...inventory], [roleName])
  const after = accessOf([P.OrderFront.View, ...inventory, P.Inventory.Reorder], [roleName])
  assert.deepEqual([before.onlyOrder, before.canAccessAdminShell, getDefaultWebPath(before)], [true, false, '/shop'])
  assert.deepEqual([after.onlyOrder, after.canAccessAdminShell, getDefaultWebPath(after)], [true, false, '/shop'])
  assert.equal(resolveAuthorizedWebTarget(PATH, after), '/shop')
}

// 角色菜单里单独勾上这一页时只补订货推荐这一个权限，不连带给工作台（它自己就是一条后台入口规则）。
const menuPreview = readFileSync(resolve('src/utils/webMenuPreview.ts'), 'utf8')
const selfEntry = menuPreview.slice(menuPreview.indexOf('const SELF_ENTRY_MENU_PATHS'))
assert.ok(selfEntry.slice(0, selfEntry.indexOf('\n')).includes(`'${PATH}'`))

console.log('storeReorderRoute.test: ok')
