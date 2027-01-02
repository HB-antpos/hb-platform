import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PRIMARY_TAB_BADGE_MAX,
  buildPrimaryNavigation,
  formatUnreadBadgeText,
  resolveMeTabLabel,
  resolvePrimaryNavigationAction,
  resolvePrimaryTabBadge,
  resolvePrimaryTabDot,
  shouldHidePrimaryTabBar,
  type PrimaryNavigationKey,
} from "./primary-navigation";
import {
  areAllWorkbenchSectionsCollapsed,
  buildSupportFaqUrl,
  buildWorkbenchSections,
  formatWorkbenchBadgeCount,
  SUPPORT_FAQ_ROUTE,
  summarizeWorkbenchSectionBadge,
  summarizeWorkbenchSectionDot,
  toggleAllWorkbenchSections,
  toggleWorkbenchSectionCollapsed,
  withLocalWorkbenchRoutes,
} from "./workbench";
import { TAB_PATHS } from "./default-route";

const localeRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../locales"
);
const zhWorkbench = JSON.parse(
  readFileSync(resolve(localeRoot, "zh/screens/workbench.json"), "utf8")
);
const enWorkbench = JSON.parse(
  readFileSync(resolve(localeRoot, "en/screens/workbench.json"), "utf8")
);
const zhOrders = JSON.parse(
  readFileSync(resolve(localeRoot, "zh/screens/orders.json"), "utf8")
);
const enOrders = JSON.parse(
  readFileSync(resolve(localeRoot, "en/screens/orders.json"), "utf8")
);

assert.equal(zhWorkbench.routes.orders, "HB订单", "中文工作台必须显示 HB订单");
assert.equal(enWorkbench.routes.orders, "HB Orders", "英文工作台必须显示 HB Orders");
assert.equal(zhWorkbench.routes.containerNewProducts, "HB新品", "中文工作台必须显示 HB新品");
assert.equal(enWorkbench.routes.containerNewProducts, "HB new arrivals", "英文工作台必须显示 HB new arrivals");
assert.equal(zhWorkbench.routes.appInstall, "App 安装", "中文工作台必须显示 App 安装");
assert.equal(enWorkbench.routes.appInstall, "Install app", "英文工作台必须显示 Install app");
assert.equal(zhOrders.title, "订单列表", "中文订单业务页标题不得随工作台入口改名");
assert.equal(enOrders.title, "Orders", "英文订单业务页标题不得随工作台入口改名");

function compactPrimaryItems(
  activeRouteName: string | undefined,
  visibleRouteNames: string[],
  isDeviceMode = false
) {
  return buildPrimaryNavigation({
    activeRouteName,
    visibleRouteNames,
    isDeviceMode,
  }).map((item) => ({
    key: item.key,
    targetRouteName: item.targetRouteName,
    labelKey: item.labelKey,
    icon: item.icon,
    active: item.active,
  }));
}

const fullMenu = [
  "home",
  "orders",
  "cart",
  "product-query",
  "warehouse",
  "domestic-purchase",
  "local-supplier-invoices",
  "advertisements",
  "promotions",
  "reports",
  "attendance-personal",
  "chat",
  "attendance-management",
  "users",
  "employee-profile-review",
  "device-management",
  "employee-profile",
  "settings",
];

const accountPrimaryItems = compactPrimaryItems("workbench", fullMenu);
assert.deepEqual(
  accountPrimaryItems.map(({ icon: _icon, ...item }) => item),
  [
    {
      key: "workbench",
      targetRouteName: "workbench",
      labelKey: "tabs.workbench",
      active: true,
    },
    {
      key: "scan",
      targetRouteName: "product-query",
      labelKey: "tabs.scan",
      active: false,
    },
    {
      key: "attendance",
      targetRouteName: "attendance-personal",
      labelKey: "tabs.checkIn",
      active: false,
    },
    {
      key: "chat",
      targetRouteName: "chat",
      labelKey: "tabs.chat",
      active: false,
    },
    {
      key: "reports",
      targetRouteName: "reports",
      labelKey: "tabs.reports",
      active: false,
    },
    {
      key: "me",
      targetRouteName: "settings",
      labelKey: "tabs.me",
      active: false,
    },
  ],
  "全权限账号必须按工作台、扫码查询、打卡、群聊、报表、我的顺序显示六项"
);
assert.equal(
  accountPrimaryItems.every((item) => typeof item.icon === "string" && item.icon.length > 0),
  true,
  "六个一级入口必须都声明图标"
);
assert.match(
  accountPrimaryItems[2]?.icon ?? "",
  /clock/,
  "打卡入口必须使用时钟语义图标"
);
assert.equal(
  accountPrimaryItems[4]?.icon,
  "chart-box-outline",
  "报表入口必须使用清晰的报表语义图标"
);

assert.equal(
  compactPrimaryItems("orders", fullMenu)[0]?.active,
  true,
  "订单等业务页必须回归工作台上下文"
);
assert.equal(
  compactPrimaryItems("product-query", fullMenu)[1]?.active,
  true,
  "商品查询页必须高亮扫码查询"
);
assert.equal(
  compactPrimaryItems("promo-poster-editor", fullMenu)[1]?.active,
  true,
  "促销海报编辑页从扫码查询进入，必须继续高亮扫码查询"
);
assert.equal(
  compactPrimaryItems("promo-poster-queue", fullMenu)[1]?.active,
  true,
  "待打印海报页从扫码查询进入，必须继续高亮扫码查询"
);
assert.equal(
  resolvePrimaryNavigationAction(
    "promo-poster-queue",
    buildPrimaryNavigation({ activeRouteName: "promo-poster-queue", visibleRouteNames: fullMenu })[1]!
  ),
  "dismiss-to",
  "在海报子页点扫码查询必须弹回扫码页，而不是再推一个新页面"
);
assert.equal(
  compactPrimaryItems("product-insights", [...fullMenu, "product-insights"])[0]?.active,
  true,
  "商品进销查询作为商品功能子页必须回归工作台上下文，不能新增一级导航"
);
assert.equal(
  compactPrimaryItems("warehouse-product-insights", [
    ...fullMenu,
    "warehouse-product-insights",
  ])[0]?.active,
  true,
  "仓库商品进销查询同样从工作台进入，不能新增一级导航"
);
assert.equal(
  compactPrimaryItems("sales-orders", [...fullMenu, "sales-orders"])[0]?.active,
  true,
  "销售订单查询从工作台进入，不能新增一级导航"
);
assert.equal(
  compactPrimaryItems("warehouse-picking", [...fullMenu, "warehouse-picking"])[0]?.active,
  true,
  "订单拣货从工作台进入，不能新增一级导航"
);
assert.equal(
  compactPrimaryItems("packing", [...fullMenu, "packing"])[0]?.active,
  true,
  "扫码打包从工作台进入，不能新增一级导航"
);
assert.equal(shouldHidePrimaryTabBar("/packing"), true, "扫码打包是全屏作业，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/packing/receive"), true, "签收页同样不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/packing/carton/abc123"), true, "箱页同样不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/packingx"), false, "只按完整路径段匹配，避免误伤相似路由");
assert.equal(shouldHidePrimaryTabBar("/warehouse-picking"), true, "拣货入口是 PDA 全屏作业，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/warehouse-picking/abc123/finish"), true, "拣货子页同样不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/warehouse-picking/abc123/pack"), true, "先拣后装页在拣货前缀下，底部是封箱操作栏，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/warehouse-picking/abc123/pack-review"), true, "提交拣货前核对页同样不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/packing/receive-order"), true, "按订单签收页在打包前缀下，底部是签收按钮，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/warehouse"), false, "仓库页等其它页面仍显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/warehouse-pickingx"), false, "只按完整路径段匹配，避免误伤相似路由");
assert.equal(shouldHidePrimaryTabBar("/attendance-leave-paid"), true, "带薪假申请页底部有固定提交按钮，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/attendance-overtime"), true, "加班页底部有固定按钮，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/attendance-overtime-shifts"), false, "选班次页没有底部按钮，仍显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/seasonal-card-count"), true, "贺卡填数量页底部是合计和提交按钮，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/seasonal-cards"), false, "贺卡任务列表仍显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/store-inventory/receipt"), true, "核对实收页底部是「确认入库」，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/store-inventory/receipts"), false, "入库单据列表仍显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/store-inventory"), false, "库存管理首页仍显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/store-inventory/count"), true, "录数量页底部是数字键盘，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/store-inventory/count-review"), true, "提交前核对底部是提交按钮，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/store-inventory/adjust"), true, "自用损耗登记底部是提交按钮，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/store-inventory/stocktake"), false, "盘点区域仍显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/store-inventory/count-records"), false, "盘点记录仍显示全局底栏，不能被 count 误伤");
assert.equal(shouldHidePrimaryTabBar("/store-inventory/count-record"), false, "一张盘点单仍显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/store-reorder/supplier"), true, "订货推荐的供应商明细底部是合计和「已下单」，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/store-reorder"), false, "订货推荐首页仍显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/device-agent/policy"), true, "策略编辑底部是保存栏，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/device-agent/policy/kiosk"), true, "策略分类页同样不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/device-agent/enroll"), true, "开通新平板底部是「生成开通码」按钮，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/device-agent"), false, "设备管家列表仍显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/pos-messages"), true, "收银屏消息记录底部是「发新消息」按钮，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/pos-messages/new"), true, "写消息底部是「发送到 N 台设备」按钮，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/pos-messages/detail"), true, "消息详情底部是「撤回消息 / 再发一次」，不显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/pos-messagesx"), false, "只按完整路径段匹配，避免误伤相似路由");
assert.equal(shouldHidePrimaryTabBar("/pos-settings"), false, "收银端设置仍显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/chat"), false, "群聊列表是一级页，显示全局底栏");
assert.equal(shouldHidePrimaryTabBar("/chat/room"), true, "聊天页底部是输入栏，不显示全局底栏");
for (const path of ["/chat/new", "/chat/info", "/chat/members", "/chat/add-members", "/chat/call-people", "/chat/calls", "/chat/call-check", "/chat/new-direct", "/chat/direct-info", "/chat/history"]) {
  assert.equal(shouldHidePrimaryTabBar(path), true, `${path} 是群聊的二级页，不显示全局底栏`);
}
assert.equal(shouldHidePrimaryTabBar("/attendance-personal"), false, "我的考勤仍显示全局底栏");
assert.equal(
  compactPrimaryItems("legacy-employee-logs", [...fullMenu, "legacy-employee-logs"])[0]?.active,
  true,
  "员工操作日志从工作台进入，不能新增一级导航"
);
assert.equal(
  compactPrimaryItems("daily-closes", [...fullMenu, "daily-closes"])[0]?.active,
  true,
  "日结记录从工作台进入，不能新增一级导航"
);
assert.equal(
  compactPrimaryItems("face-hub", [...fullMenu, "face-hub"])[0]?.active,
  true,
  "人脸比对合并入口从工作台进入，不能新增一级导航"
);
assert.equal(
  compactPrimaryItems("face-unwelcome", [...fullMenu, "face-hub"])[0]?.active,
  true,
  "旧的不受欢迎人员名单路由（重定向壳）同样归工作台上下文"
);
assert.equal(
  compactPrimaryItems("face-match-settings", [...fullMenu, "face-hub"])[0]?.active,
  true,
  "人脸比对设置从工作台进入，不能新增一级导航"
);
assert.equal(
  compactPrimaryItems("face-capture-results", [...fullMenu, "face-hub"])[0]?.active,
  true,
  "抓拍与比对从工作台进入，不能新增一级导航"
);
assert.equal(
  compactPrimaryItems("notifications", [...fullMenu, "notifications"])[0]?.active,
  true,
  "通知收件箱从工作台进入，不能新增一级导航"
);
assert.equal(
  compactPrimaryItems("attendance-management", fullMenu)[2]?.active,
  true,
  "考勤管理页也必须高亮打卡，而不是改变打卡的个人考勤目标"
);
assert.equal(
  compactPrimaryItems("chat", fullMenu)[3]?.active,
  true,
  "群聊列表和聊天页必须高亮群聊"
);
assert.equal(
  compactPrimaryItems("reports", fullMenu)[4]?.active,
  true,
  "报表中心必须高亮独立的报表入口"
);
assert.equal(
  compactPrimaryItems("employee-profile", fullMenu)[5]?.active,
  true,
  "个人资料页必须高亮我的"
);

const primaryItemsForNavigationActions = buildPrimaryNavigation({
  activeRouteName: "workbench",
  visibleRouteNames: fullMenu,
});
assert.equal(
  primaryItemsForNavigationActions.every((item) => !("locked" in item)),
  true,
  "可见一级导航不得再携带锁定展示状态"
);

function primaryItem(key: "workbench" | "scan" | "attendance" | "reports" | "me") {
  const item = primaryItemsForNavigationActions.find((candidate) => candidate.key === key);
  assert.ok(item, `必须存在 ${key} 一级入口`);
  return item;
}

assert.equal(
  resolvePrimaryNavigationAction("workbench", primaryItem("workbench")),
  "none",
  "已在工作台根页时重复点击不得产生重复导航"
);
assert.equal(
  resolvePrimaryNavigationAction("orders", primaryItem("workbench")),
  "dismiss-to",
  "工作台二级业务页点击工作台必须清理子栈并回到工作台根页"
);
assert.equal(
  resolvePrimaryNavigationAction("reports", primaryItem("workbench")),
  "dismiss-to",
  "报表页点击工作台必须清理报表栈并回到工作台根页"
);
assert.equal(
  resolvePrimaryNavigationAction(
    "attendance-management",
    buildPrimaryNavigation({
      activeRouteName: "attendance-management",
      visibleRouteNames: fullMenu,
    }).find((item) => item.key === "attendance")!
  ),
  "dismiss-to",
  "考勤管理作为打卡上下文子页时必须返回个人考勤根页"
);
assert.equal(
  resolvePrimaryNavigationAction(
    "employee-profile",
    buildPrimaryNavigation({
      activeRouteName: "employee-profile",
      visibleRouteNames: fullMenu,
    }).find((item) => item.key === "me")!
  ),
  "dismiss-to",
  "个人资料作为我的上下文子页时必须返回设置根页"
);
assert.equal(
  resolvePrimaryNavigationAction("orders", primaryItem("scan")),
  "navigate",
  "跨一级入口时必须导航到目标首页，而不能错误地清理当前业务栈"
);
assert.equal(
  resolvePrimaryNavigationAction("orders", primaryItem("reports")),
  "navigate",
  "业务页进入报表必须导航到现有报表根页"
);
assert.equal(
  resolvePrimaryNavigationAction(
    "reports",
    buildPrimaryNavigation({
      activeRouteName: "reports",
      visibleRouteNames: fullMenu,
    }).find((item) => item.key === "reports")!
  ),
  "none",
  "已在报表根页时重复点击不得产生重复导航"
);

const devicePrimaryItems = compactPrimaryItems(
  "product-query",
  [...fullMenu, "attendance-personal"],
  true
);
assert.deepEqual(
  devicePrimaryItems.map((item) => item.key),
  ["workbench", "scan", "me"],
  "设备模式即使收到个人考勤、群聊和报表菜单，也必须完全隐藏这几个入口"
);
assert.equal(
  devicePrimaryItems.find((item) => item.key === "scan")?.active,
  true,
  "设备模式扫码查询必须保持可用且高亮"
);

const attendanceUnavailableItems = compactPrimaryItems(
  "workbench",
  fullMenu.filter((routeName) => routeName !== "attendance-personal")
);
assert.deepEqual(
  attendanceUnavailableItems.map((item) => item.key),
  ["workbench", "scan", "chat", "reports", "me"],
  "只有考勤管理权限但没有个人考勤菜单时，不得显示个人打卡入口"
);

const attendanceManagementOnlyItems = compactPrimaryItems(
  "attendance-management",
  ["workbench", "attendance-management", "settings"]
);
assert.deepEqual(
  attendanceManagementOnlyItems.map((item) => ({
    key: item.key,
    active: item.active,
  })),
  [
    { key: "workbench", active: true },
    { key: "me", active: false },
  ],
  "个人打卡主入口不可见时，合法考勤管理页必须回落到工作台上下文"
);

const reportsUnavailableItems = compactPrimaryItems(
  "workbench",
  fullMenu.filter((routeName) => routeName !== "reports")
);
assert.deepEqual(
  reportsUnavailableItems.map((item) => item.key),
  ["workbench", "scan", "attendance", "chat", "me"],
  "没有报表菜单时必须完全隐藏报表入口"
);
assert.equal(
  compactPrimaryItems("workbench", fullMenu.filter((routeName) => routeName !== "chat")).some((item) => item.key === "chat"),
  false,
  "没有群聊菜单（没权限，或旧安装包）时必须完全隐藏群聊入口"
);

const orderAccountItems = compactPrimaryItems("workbench", [
  "home",
  "orders",
  "cart",
  "product-query",
  "local-supplier-invoices",
  "settings",
]);
assert.deepEqual(
  orderAccountItems.map((item) => item.key),
  ["workbench", "scan", "me"],
  "无打卡与报表权限的账号只能显示工作台、扫码查询和我的"
);

assert.deepEqual(
  compactPrimaryItems("workbench", ["home", "settings"]).map((item) => item.key),
  ["workbench", "me"],
  "没有任何可用业务主入口时只显示两个本地安全壳"
);

const sparseSections = buildWorkbenchSections([
  "orders",
  "warehouse",
  "reports",
  "users",
  "user-admin",
  "roles",
]);
assert.deepEqual(
  sparseSections.map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    { key: "product-purchasing", itemRouteNames: ["orders"] },
    { key: "warehouse-purchase", itemRouteNames: ["warehouse"] },
    { key: "operations-reports", itemRouteNames: ["reports"] },
    // 人员管理合并后只有 users 一个入口，user-admin / roles 即使出现在可见路由里也不是工作台砖。
    { key: "people-management", itemRouteNames: ["users"] },
  ],
  "工作台仅按显式可见路由显示各类业务入口"
);

const salesAndSupplierInvoiceSections = buildWorkbenchSections([
  "local-supplier-invoices",
  "warehouse",
  "orders",
]);
assert.deepEqual(
  salesAndSupplierInvoiceSections.map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    {
      key: "product-purchasing",
      itemRouteNames: ["orders", "local-supplier-invoices"],
    },
    { key: "warehouse-purchase", itemRouteNames: ["warehouse"] },
  ],
  "供应商发票必须归入商品进货并紧跟 HB订单，仓库与采购不得再包含该入口"
);
assert.deepEqual(
  buildWorkbenchSections(["container-new-products"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [{ key: "product-purchasing", itemRouteNames: ["container-new-products"] }],
  "HB新品必须在工作台商品进货分区显示"
);
assert.deepEqual(
  buildWorkbenchSections(["store-vouchers", "store-cash"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [{ key: "product-sales", itemRouteNames: ["store-vouchers", "store-cash"] }],
  "现金必须在工作台商品销售分区显示，并紧跟门店代金券"
);
assert.equal(zhWorkbench.routes.storeCash, "现金", "中文工作台必须显示现金");
assert.equal(enWorkbench.routes.storeCash, "Cash", "英文工作台必须显示 Cash");
assert.deepEqual(
  buildWorkbenchSections(["app-install", "app-downloads"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [{ key: "people-management", itemRouteNames: ["app-install", "app-downloads"] }],
  "App 安装必须在人员与管理分区、紧挨版本管理之前显示"
);

// 使用帮助：店长与管理员本地补入、排在人员与管理末尾，打开 Web 公开 FAQ 页，不进入后端菜单与 TAB_PATHS 契约。
const supportFaqViewer = {
  isStoreManager: false,
  isAdmin: false,
  isDeviceMode: false,
  isIosReviewSession: false,
};
assert.deepEqual(
  withLocalWorkbenchRoutes(["users"], { ...supportFaqViewer, isStoreManager: true }),
  ["users", SUPPORT_FAQ_ROUTE],
  "店长账号工作台必须补上使用帮助入口"
);
assert.deepEqual(
  withLocalWorkbenchRoutes(["users"], { ...supportFaqViewer, isAdmin: true }),
  ["users", SUPPORT_FAQ_ROUTE],
  "管理员账号工作台也必须补上使用帮助入口"
);
assert.deepEqual(
  withLocalWorkbenchRoutes(["users"], supportFaqViewer),
  ["users"],
  "非店长、非管理员账号不显示使用帮助"
);
assert.deepEqual(
  withLocalWorkbenchRoutes(["users"], { ...supportFaqViewer, isStoreManager: true, isDeviceMode: true }),
  ["users"],
  "设备会话没有登录人，不显示使用帮助"
);
assert.deepEqual(
  withLocalWorkbenchRoutes(["users"], { ...supportFaqViewer, isAdmin: true, isIosReviewSession: true }),
  ["users"],
  "iOS 审核会话（审核账号是管理员）不显示跳外部网页的使用帮助"
);
assert.deepEqual(
  withLocalWorkbenchRoutes(["users", SUPPORT_FAQ_ROUTE], { ...supportFaqViewer, isStoreManager: true }),
  ["users", SUPPORT_FAQ_ROUTE],
  "使用帮助不得重复补入"
);
assert.deepEqual(
  buildWorkbenchSections(
    withLocalWorkbenchRoutes(["app-install", "app-downloads"], { ...supportFaqViewer, isStoreManager: true })
  ).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [{ key: "people-management", itemRouteNames: ["app-install", "app-downloads", SUPPORT_FAQ_ROUTE] }],
  "使用帮助必须排在人员与管理分区末尾"
);
assert.equal(TAB_PATHS[SUPPORT_FAQ_ROUTE], undefined, "使用帮助是外部网页，不得登记为 App 内路由");
assert.equal(buildSupportFaqUrl("zh"), "https://hotbargain.vip/support/faq?lang=zh&tab=mobile");
assert.equal(buildSupportFaqUrl("en"), "https://hotbargain.vip/support/faq?lang=en&tab=mobile");
assert.equal(zhWorkbench.routes.supportFaq, "使用帮助", "中文工作台必须显示使用帮助");
assert.equal(enWorkbench.routes.supportFaq, "Help", "英文工作台必须显示 Help");
assert.deepEqual(
  buildWorkbenchSections(["product-query", "product-insights"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [{ key: "product-sales", itemRouteNames: ["product-query", "product-insights"] }],
  "商品查询与商品进销查询必须同属商品销售，并且只依赖后端显式菜单"
);
assert.deepEqual(
  buildWorkbenchSections(["orders", "sales-orders"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    { key: "product-purchasing", itemRouteNames: ["orders"] },
    { key: "product-sales", itemRouteNames: ["sales-orders"] },
  ],
  "HB订单归入商品进货、销售订单归入商品销售，同样只依赖后端显式菜单"
);
assert.equal(
  buildWorkbenchSections(["orders"]).some((section) =>
    section.items.some((item) => item.routeName === "sales-orders")
  ),
  false,
  "后端菜单未显式下发 sales-orders 时工作台不得自行显示销售订单入口"
);
assert.deepEqual(
  buildWorkbenchSections(["warehouse", "warehouse-product-insights"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    {
      key: "warehouse-purchase",
      itemRouteNames: ["warehouse", "warehouse-product-insights"],
    },
  ],
  "仓库商品进销查询必须归入仓库与采购并紧跟仓库入口，同样只依赖后端显式菜单"
);
assert.deepEqual(
  buildWorkbenchSections(["warehouse", "warehouse-picking", "warehouse-product-insights"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    {
      key: "warehouse-purchase",
      itemRouteNames: ["warehouse", "warehouse-picking", "warehouse-product-insights"],
    },
  ],
  "订单拣货归入仓库与采购并紧跟仓库入口，只依赖后端显式菜单"
);
assert.deepEqual(
  buildWorkbenchSections(["orders", "packing", "warehouse", "warehouse-picking"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    { key: "product-purchasing", itemRouteNames: ["orders", "packing"] },
    { key: "warehouse-purchase", itemRouteNames: ["warehouse", "warehouse-picking"] },
  ],
  "扫码打包放在分店区（商品进货）紧跟订货单，不放在仓库与采购里"
);
assert.deepEqual(
  buildWorkbenchSections(["warehouse", "containers", "warehouse-picking"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    {
      key: "warehouse-purchase",
      itemRouteNames: ["warehouse", "containers", "warehouse-picking"],
    },
  ],
  "货柜管理必须作为独立入口归入仓库与采购，并紧跟商品和货位管理"
);
assert.deepEqual(
  buildWorkbenchSections(["containers"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [{ key: "warehouse-purchase", itemRouteNames: ["containers"] }],
  "只有 Container.View 的账号也要在仓库与采购分区看到货柜管理"
);
assert.deepEqual(
  buildWorkbenchSections(["reports", "legacy-employee-logs"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    {
      key: "operations-reports",
      itemRouteNames: ["reports", "legacy-employee-logs"],
    },
  ],
  "员工操作日志必须归入运营与报表并紧跟报表中心，只依赖后端显式菜单"
);
assert.deepEqual(
  buildWorkbenchSections(["reports", "legacy-employee-logs", "daily-closes"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    {
      key: "operations-reports",
      itemRouteNames: ["reports", "legacy-employee-logs", "daily-closes"],
    },
  ],
  "日结记录必须归入运营与报表并紧跟员工操作日志，只依赖后端显式菜单"
);
assert.deepEqual(
  buildWorkbenchSections(["employee-profile-review", "face-hub", "device-management"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    {
      key: "people-management",
      itemRouteNames: ["employee-profile-review", "face-hub", "device-management"],
    },
  ],
  "人脸比对合并入口必须归入人员与管理，紧跟资料审核，只依赖后端显式菜单"
);
assert.deepEqual(
  buildWorkbenchSections(["device-management", "pos-settings"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
    icons: section.items.map((item) => item.icon),
  })),
  [
    {
      key: "people-management",
      itemRouteNames: ["device-management", "pos-settings"],
      icons: ["cellphone-cog", "tune-variant"],
    },
  ],
  "收银端设置必须归入人员与管理并紧跟设备管理，图标为 tune-variant"
);
assert.equal(zhWorkbench.routes.posSettings, "收银端设置", "中文工作台必须显示收银端设置");
assert.equal(enWorkbench.routes.posSettings, "POS Settings", "英文工作台必须显示 POS Settings");
assert.deepEqual(
  buildWorkbenchSections(["face-unwelcome", "face-capture-results", "face-match-settings"]),
  [],
  "旧三个人脸比对入口不再出现在工作台（新版只显示 face-hub）"
);
assert.equal(
  buildWorkbenchSections(["face-hub"])[0]?.items[0]?.icon,
  "face-recognition",
  "人脸比对入口使用 face-recognition 图标"
);
assert.equal(zhWorkbench.routes.faceHub, "人脸比对", "中文工作台必须显示人脸比对");
assert.equal(enWorkbench.routes.faceHub, "Face matching", "英文工作台必须显示 Face matching");
assert.deepEqual(
  buildWorkbenchSections(["daily-closes", "notifications"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    {
      key: "operations-reports",
      itemRouteNames: ["daily-closes", "notifications"],
    },
  ],
  "通知收件箱必须归入运营与报表，只依赖后端显式菜单"
);
assert.equal(zhWorkbench.routes.notifications, "通知", "中文工作台必须显示通知");
assert.equal(enWorkbench.routes.notifications, "Notifications", "英文工作台必须显示 Notifications");
assert.equal(zhWorkbench.routes.dailyCloses, "日结记录", "中文工作台必须显示日结记录");
assert.equal(enWorkbench.routes.dailyCloses, "Daily closes", "英文工作台必须显示 Daily closes");
assert.equal(zhWorkbench.routes.storeInventory, "库存管理", "中文工作台必须显示库存管理");
assert.equal(enWorkbench.routes.storeInventory, "Store stock", "英文工作台必须显示 Store stock");
assert.equal(zhWorkbench.routes.storeReorder, "订货推荐", "中文工作台必须显示订货推荐");
assert.equal(enWorkbench.routes.storeReorder, "Reorder suggestions", "英文工作台必须显示 Reorder suggestions");
assert.deepEqual(
  buildWorkbenchSections(["local-supplier-invoices"]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    {
      key: "product-purchasing",
      itemRouteNames: ["local-supplier-invoices"],
    },
  ],
  "只有供应商发票权限时必须只生成商品进货分组"
);
assert.deepEqual(
  buildWorkbenchSections([
    "product-query",
    "product-insights",
    "seasonal-product-insights",
    "container-new-products",
    "price-updates",
    "home",
    "cart",
    "orders",
    "sales-orders",
    "store-reorder",
    "store-inventory",
    "local-supplier-invoices",
    "installment-orders",
    "store-vouchers",
    "seasonal-cards",
  ]).map((section) => ({
    key: section.key,
    itemRouteNames: section.items.map((item) => item.routeName),
  })),
  [
    {
      key: "product-purchasing",
      itemRouteNames: ["container-new-products", "home", "cart", "orders", "local-supplier-invoices", "store-inventory", "store-reorder"],
    },
    {
      key: "product-sales",
      itemRouteNames: [
        "product-query",
        "product-insights",
        "seasonal-product-insights",
        "price-updates",
        "sales-orders",
        "installment-orders",
        "store-vouchers",
        "seasonal-cards",
      ],
    },
  ],
  "原销售与商品分组拆为商品进货在前、商品销售在后，入口不得遗漏或重复"
);

const visibleSectionRoutes = sparseSections.flatMap((section) =>
  section.items.map((item) => item.routeName)
);
assert.deepEqual(
  visibleSectionRoutes,
  ["orders", "warehouse", "reports", "users"],
  "工作台不得从角色或默认配置推断未授权入口"
);
assert.deepEqual(
  buildWorkbenchSections([]),
  [],
  "空菜单必须 fail-closed，不得泄露任何工作台业务入口"
);
assert.deepEqual(
  buildWorkbenchSections(["task-center", "unknown-route"]),
  [],
  "任务中心和未知路由不得成为工作台入口"
);

assert.equal(
  resolveMeTabLabel({ fullName: "张伟", username: "zhangwei", fallbackLabel: "我的" }),
  "张伟",
  "底栏「我的」优先显示姓名"
);
assert.equal(
  resolveMeTabLabel({ fullName: "  ", username: "zhangwei", fallbackLabel: "我的" }),
  "zhangwei",
  "姓名为空白时回落到用户名"
);
assert.equal(
  resolveMeTabLabel({ fallbackLabel: "我的" }),
  "我的",
  "未登录时保持「我的」"
);
assert.equal(
  resolveMeTabLabel({
    fullName: "张伟",
    username: "zhangwei",
    isDeviceMode: true,
    fallbackLabel: "我的",
  }),
  "我的",
  "设备模式没有个人账号，不显示残留的用户名"
);

// 工作台分组折叠：默认全部展开；单组切换互不影响；全部折叠/展开只作用于当前可见分组。
{
  const sections = buildWorkbenchSections(["orders", "product-query", "warehouse"]);
  const none = new Set<string>();
  assert.equal(areAllWorkbenchSectionsCollapsed(sections, none), false, "默认空集合即全部展开");
  assert.equal(areAllWorkbenchSectionsCollapsed([], none), false, "没有分组时不得显示为已全部折叠");

  const oneCollapsed = toggleWorkbenchSectionCollapsed(none, "product-sales");
  assert.deepEqual([...oneCollapsed], ["product-sales"]);
  assert.equal(none.size, 0, "切换分组不得修改原集合");
  assert.deepEqual(
    [...toggleWorkbenchSectionCollapsed(oneCollapsed, "product-sales")],
    [],
    "再次点按同一分组恢复展开"
  );

  const allCollapsed = toggleAllWorkbenchSections(sections, oneCollapsed);
  assert.deepEqual(
    [...allCollapsed].sort(),
    ["product-purchasing", "product-sales", "warehouse-purchase"],
    "部分折叠时点全部折叠，折叠全部可见分组"
  );
  assert.equal(areAllWorkbenchSectionsCollapsed(sections, allCollapsed), true);
  assert.deepEqual([...toggleAllWorkbenchSections(sections, allCollapsed)], [], "已全部折叠时点全部展开清空");

  assert.equal(
    areAllWorkbenchSectionsCollapsed(sections, new Set(["product-purchasing", "product-sales", "people-management"])),
    false,
    "失效分组键不得让可见分组被判定为全部折叠"
  );
}

{
  const workbenchScreenSource = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../workbench/workbench-screen.tsx"),
    "utf8"
  );
  assert.match(
    workbenchScreenSource,
    /useState<ReadonlySet<string>>\(\s*\(\) => new Set\(\)\s*\)/,
    "工作台分组必须默认全部展开"
  );
  assert.match(
    workbenchScreenSource,
    /accessibilityState=\{\{ expanded \}\}[\s\S]*toggleWorkbenchSectionCollapsed\(current, section\.key\)/,
    "分组标题必须可点按折叠，并向读屏暴露展开状态"
  );
  assert.match(
    workbenchScreenSource,
    /sections\.length > 1 \?[\s\S]*toggleAllWorkbenchSections\(sections, current\)/,
    "多个分组时必须提供全部折叠/展开"
  );
  assert.match(
    workbenchScreenSource,
    /\{expanded \? section\.items\.map/,
    "折叠的分组不得渲染其功能入口"
  );
  assert.match(
    workbenchScreenSource,
    /const collapsedBadge = expanded\s*\?\s*null\s*:\s*summarizeWorkbenchSectionBadge\(/,
    "分组展开时标题不得重复显示汇总角标，折叠后才汇总"
  );
  assert.match(
    workbenchScreenSource,
    /\{collapsedBadgeText \? \(\s*<View style=\{styles\.countBadge\}>/,
    "折叠分组标题必须用与入口相同的角标样式显示汇总数"
  );
}

// 折叠分组汇总角标：累加组内入口角标，封顶值取组内最大。
{
  const [purchasing, sales] = buildWorkbenchSections([
    "container-new-products",
    "orders",
    "product-query",
    "price-updates",
  ]);
  const counts = { "container-new-products": 134, "price-updates": 3, orders: 0 };
  const maxCounts = { "container-new-products": 999 };

  assert.deepEqual(
    summarizeWorkbenchSectionBadge(purchasing, counts, maxCounts),
    { count: 134, maxCount: 999 },
    "含 HB新品的分组按 999 封顶，与展开时入口角标一致"
  );
  assert.deepEqual(
    summarizeWorkbenchSectionBadge(sales, counts, maxCounts),
    { count: 3, maxCount: 99 },
    "价格更新待办汇总到商品销售分组"
  );
  assert.deepEqual(
    summarizeWorkbenchSectionBadge(sales, {}, maxCounts),
    { count: 0, maxCount: 99 },
    "组内无角标时汇总为 0，不显示角标"
  );
  assert.deepEqual(
    summarizeWorkbenchSectionBadge(purchasing, { "container-new-products": 0, orders: 5 }, maxCounts),
    { count: 5, maxCount: 99 },
    "数量为 0 的入口不得抬高封顶值"
  );

  assert.equal(formatWorkbenchBadgeCount(99), "99");
  assert.equal(formatWorkbenchBadgeCount(100), "99+");
  assert.equal(formatWorkbenchBadgeCount(1000, 999), "999+");
  assert.equal(formatWorkbenchBadgeCount(137, 999), "137");
}

// ───────── 底部导航徽标（红色数字）：> 0 才显示、99+ 封顶、只挂「工作台」 ─────────
{
  assert.equal(PRIMARY_TAB_BADGE_MAX, 99);
  assert.equal(formatUnreadBadgeText(0), null, "0 不显示徽标");
  assert.equal(formatUnreadBadgeText(-3), null, "负数按 0 处理");
  assert.equal(formatUnreadBadgeText(Number.NaN), null, "NaN 按 0 处理");
  assert.equal(formatUnreadBadgeText(Number.POSITIVE_INFINITY), null, "Infinity 按 0 处理，不显示 Infinity+");
  assert.equal(formatUnreadBadgeText(1), "1");
  assert.equal(formatUnreadBadgeText(3.9), "3", "小数取整");
  assert.equal(formatUnreadBadgeText(99), "99", "恰好 99 不加 +");
  assert.equal(formatUnreadBadgeText(100), "99+", "超过 99 封顶显示 99+");
  assert.equal(formatUnreadBadgeText(12345), "99+");

  assert.deepEqual(resolvePrimaryTabBadge("workbench", { faceHitUnreadCount: 3 }), { count: 3, text: "3" });
  assert.deepEqual(
    resolvePrimaryTabBadge("workbench", { faceHitUnreadCount: 250 }),
    { count: 250, text: "99+" },
    "徽标文字封顶，但无障碍标签用真实数字"
  );
  assert.equal(resolvePrimaryTabBadge("workbench", { faceHitUnreadCount: 0 }), null);
  assert.equal(resolvePrimaryTabBadge("workbench", { faceHitUnreadCount: -1 }), null);
  for (const key of ["scan", "attendance", "reports", "me"] as PrimaryNavigationKey[]) {
    assert.equal(resolvePrimaryTabBadge(key, { faceHitUnreadCount: 5 }), null, `${key} 页签不挂黑名单命中徽标`);
  }

  assert.deepEqual(resolvePrimaryTabBadge("chat", { faceHitUnreadCount: 5, chatUnreadCount: 120 }), { count: 120, text: "99+" }, "群聊页签只看未读消息数");
  assert.equal(resolvePrimaryTabBadge("chat", { faceHitUnreadCount: 5 }), null, "黑名单命中不算到群聊上");
  assert.equal(resolvePrimaryTabBadge("workbench", { faceHitUnreadCount: 0, chatUnreadCount: 8 }), null, "未读消息不算到工作台上");

  // 底栏源码：徽标样式按设计稿（红底 #D92D20、白字 11px 加粗、白色 1.5px 描边、最小 18×18），无障碍标签带数字，中英文案齐全
  const tabBar = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../components/navigation/PrimaryTabBar.tsx"), "utf8");
  assert.ok(tabBar.includes("resolvePrimaryTabBadge(item.key, { faceHitUnreadCount, chatUnreadCount })"));
  assert.ok(tabBar.includes('"tabs.unreadHitsLabel"') && tabBar.includes("count: badge.count"), "无障碍标签带上真实数字");
  assert.ok(/backgroundColor:\s*"#D92D20"/.test(tabBar) && /borderWidth:\s*1\.5/.test(tabBar) && /minWidth:\s*18/.test(tabBar) && /fontSize:\s*11/.test(tabBar));
  const zhCommon = JSON.parse(readFileSync(resolve(localeRoot, "zh/common.json"), "utf8"));
  const enCommon = JSON.parse(readFileSync(resolve(localeRoot, "en/common.json"), "utf8"));
  assert.equal(zhCommon.tabs.unreadHitsLabel, "{{label}}，{{count}} 条未读不受欢迎命中");
  assert.equal(enCommon.tabs.unreadHitsLabel, "{{label}}, {{count}} unread unwelcome hits");
  assert.equal(zhCommon.tabs.faceHub, "人脸比对");
  assert.equal(enCommon.tabs.faceHub, "Face matching");
}

// ───────── 员工操作日志圆点（红 / 橙，无数字）：工作台页签、折叠分组头、工作台入口 ─────────
{
  // 工作台页签：没有数字徽标时显示圆点，数字优先不叠加
  assert.equal(resolvePrimaryTabDot("workbench", { faceHitUnreadCount: 0, legacyLogBadgeLevel: "danger" }), "danger");
  assert.equal(resolvePrimaryTabDot("workbench", { faceHitUnreadCount: 0, legacyLogBadgeLevel: "warning" }), "warning");
  assert.equal(resolvePrimaryTabDot("workbench", { faceHitUnreadCount: 0, legacyLogBadgeLevel: null }), null);
  assert.equal(resolvePrimaryTabDot("workbench", { faceHitUnreadCount: 0 }), null, "字段缺省不显示");
  assert.equal(resolvePrimaryTabDot("workbench", { faceHitUnreadCount: 3, legacyLogBadgeLevel: "danger" }), null, "已有数字徽标时圆点让位");
  assert.deepEqual(resolvePrimaryTabBadge("workbench", { faceHitUnreadCount: 3, legacyLogBadgeLevel: "danger" }), { count: 3, text: "3" }, "数字徽标不受圆点影响");
  assert.equal(resolvePrimaryTabDot("workbench", { faceHitUnreadCount: -1, legacyLogBadgeLevel: "warning" }), "warning", "非法数字按 0，圆点照常显示");
  for (const key of ["scan", "attendance", "reports", "me"] as PrimaryNavigationKey[]) {
    assert.equal(resolvePrimaryTabDot(key, { faceHitUnreadCount: 0, legacyLogBadgeLevel: "danger" }), null, `${key} 页签不挂日志圆点`);
  }

  // 折叠分组头：取组内最高级别（红 > 橙），与数字合计互不影响
  const group = { items: [{ routeName: "a" }, { routeName: "legacy-employee-logs" }, { routeName: "b" }].map((item) => ({ ...item, labelKey: "", icon: "" })) };
  assert.equal(summarizeWorkbenchSectionDot(group, { "legacy-employee-logs": "warning" }), "warning");
  assert.equal(summarizeWorkbenchSectionDot(group, { "legacy-employee-logs": "danger", a: "warning" }), "danger");
  assert.equal(summarizeWorkbenchSectionDot(group, { "legacy-employee-logs": null }), null);
  assert.equal(summarizeWorkbenchSectionDot(group, { other: "danger" }), null, "组外入口的圆点不计入");
  assert.deepEqual(
    summarizeWorkbenchSectionBadge(group, { a: 4 }, {}),
    { count: 4, maxCount: 99 },
    "数字合计口径不变（圆点不进合计）",
  );

  // 源码契约：底栏 / 工作台接入圆点，无障碍标签与中英文案齐全，颜色符合口径
  const navDir = dirname(fileURLToPath(import.meta.url));
  const tabBarSource = readFileSync(resolve(navDir, "../../components/navigation/PrimaryTabBar.tsx"), "utf8");
  assert.ok(tabBarSource.includes("resolvePrimaryTabDot(item.key, { faceHitUnreadCount, legacyLogBadgeLevel })"));
  assert.ok(tabBarSource.includes('"tabs.logDangerLabel"') && tabBarSource.includes('"tabs.logWarningLabel"'), "圆点有无障碍标签");
  const workbenchSource = readFileSync(resolve(navDir, "../workbench/workbench-screen.tsx"), "utf8");
  assert.ok(/"legacy-employee-logs":\s*legacyLogBadgeLevel/.test(workbenchSource), "员工操作日志入口接入圆点");
  assert.ok(workbenchSource.includes("summarizeWorkbenchSectionDot(section, dotByRouteName)"), "折叠分组头显示组内最高级圆点");
  assert.ok(workbenchSource.includes("DOT_ACCESSIBILITY_KEY"), "工作台圆点有无障碍标签");
  const dotSource = readFileSync(resolve(navDir, "../../components/legacy-employee-logs/LogBadgeDot.tsx"), "utf8");
  assert.ok(/width:\s*10/.test(dotSource) && /height:\s*10/.test(dotSource) && /borderWidth:\s*1\.5/.test(dotSource), "圆点约 10px、1.5 描边");
  assert.ok(!dotSource.includes("<Text"), "圆点不显示数字");
  const layoutSource = readFileSync(resolve(navDir, "../../../app/(shell)/_layout.tsx"), "utf8");
  assert.ok(layoutSource.includes("legacyLogBadgeLevel: legacyLogBadgeEnabled ? resolveLogBadgeLevel(legacyLogBadgeQuery.data) : null"));
  assert.ok(layoutSource.includes("subscribeLegacyLogReviewed") && layoutSource.includes("invalidateQueries({ queryKey: legacyLogBadgeQueryKey(userGuid) })"), "核查后立即刷新圆点");
  assert.ok(/legacyLogBadgeLevel:\s*LogBadgeLevel \| null/.test(readFileSync(resolve(navDir, "access-context.tsx"), "utf8")));
  assert.ok(/#D92D20/.test(readFileSync(resolve(navDir, "../legacy-employee-logs/badge.ts"), "utf8")) && /#F79009/.test(readFileSync(resolve(navDir, "../legacy-employee-logs/badge.ts"), "utf8")), "红 #D92D20 / 橙 #F79009");
  for (const lang of ["zh", "en"]) {
    const common = JSON.parse(readFileSync(resolve(localeRoot, `${lang}/common.json`), "utf8"));
    const workbench = JSON.parse(readFileSync(resolve(localeRoot, `${lang}/screens/workbench.json`), "utf8"));
    assert.ok(common.tabs.logDangerLabel.includes("{{label}}") && common.tabs.logWarningLabel.includes("{{label}}"), `${lang} 底栏圆点文案`);
    assert.ok(workbench.accessibility.logDangerPending.includes("{{label}}") && workbench.accessibility.logAbnormalPending.includes("{{label}}"), `${lang} 工作台圆点文案`);
  }
}
