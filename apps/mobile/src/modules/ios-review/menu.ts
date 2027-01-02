import type { AppNavigationMenuItem } from "../navigation/types";

// 工作台是客户端安全壳，不属于业务菜单；真实员工敏感资料也不得进入离线审核菜单。
export const IOS_REVIEW_EXCLUDED_ROUTE_NAMES = [
  "app-downloads",
  "wpf-versions",
  "employee-profile-review",
  "user-admin",
  "roles",
  "permissions",
  "product-insights",
  "warehouse-product-insights",
  // 订单拣货依赖真实分店订单与拣货记录，审核模式没有离线演示数据。
  "warehouse-picking",
  // 扫码打包（仓库打包 / 分店打包）依赖真实的箱、托盘与分店间调货数据，并要连接标签打印机，审核模式没有离线演示数据。
  "warehouse-packing",
  "packing",
  // 季节商品查询依赖真实进销与其他分店库存，审核模式没有离线演示数据。
  "seasonal-product-insights",
  "sales-orders",
  "legacy-employee-logs",
  // 价格更新依赖真实分店任务与改价接口，审核模式没有对应的离线演示数据。
  "price-updates",
  // 货柜新品依赖真实到店数据与接口，审核模式没有离线演示数据。
  "container-new-products",
  // App 安装页依赖真实版本登记与构建记录，审核模式没有离线演示数据。
  "app-install",
  // 收银用户条码是真实员工登录凭据，审核模式不展示。
  "cash-register-users",
  // 现金管理是真实资金流水与票据照片，审核模式没有离线演示数据。
  "store-cash",
  // 收银端设置会改真实门店收银机的业务开关，审核模式没有离线演示数据，不展示。
  "pos-settings",
  // 收银屏消息会直接显示在真实门店的收银屏上，审核模式没有离线演示数据，不展示。
  "pos-messages",
  // 邮件是真实员工的工作邮箱，审核模式没有离线演示数据，不展示。
  "mail",
  // 群聊是真实员工之间的消息，审核模式没有离线演示数据，不展示。
  "chat",
  // 设备管家是真实门店平板的位置与远程锁机 / 响铃，审核模式没有离线演示数据，不展示。
  "device-agent",
  // 日结记录是真实门店现金对账数据，审核模式没有离线演示数据。
  "daily-closes",
  // 自动价格策略直接影响真实门店售价，审核模式没有离线演示数据。
  "pricing-strategies",
  // 特殊商品分类直接改真实门店的特殊商品归类并可批量同步到其他分店，审核模式没有离线演示数据。
  "special-product-categories",
  // 「人脸比对」合并入口（含其下的名单、设置、抓拍）涉及真实的生物识别照片与门店合规档案，审核模式没有离线演示数据，不展示。
  "face-hub",
  // 旧三个入口（不受欢迎人员名单、人脸比对设置、抓拍与比对）同理，路由保留为重定向壳，审核模式同样不展示。
  "face-unwelcome",
  "face-match-settings",
  // 抓拍与比对含真实的生物识别照片，通知收件箱是真实账号的服务端消息，审核模式都没有离线演示数据，不展示。
  "face-capture-results",
  "notifications",
  // 客流统计依赖真实门店摄像机计数，审核模式没有离线演示数据，不展示。
  "traffic-stats",
  // 工时统计依赖真实排班打卡汇总，审核模式没有离线演示数据，不展示。
  "attendance-hours",
  // 工资单是真实员工薪酬数据，审核模式没有离线演示数据，不展示。
  "payslips",
  // 订货助手打开真实供应商网站并显示真实分店订货 / 销量，审核模式没有离线演示数据，不展示。
  "supplier-assistant",
  "workbench",
] as const;

export const IOS_REVIEW_MENU_ITEMS: ReadonlyArray<AppNavigationMenuItem> = [
  { routeName: "home", titleKey: "tabs.home", icon: "home", permission: "Orders.Create", order: 10 },
  { routeName: "orders", titleKey: "tabs.orders", icon: "clipboard-list", permission: "Orders.View", order: 20 },
  { routeName: "cart", titleKey: "tabs.cart", icon: "cart-outline", permission: "Orders.Create", order: 30 },
  { routeName: "warehouse", titleKey: "tabs.warehouse", icon: "warehouse", permission: "Warehouse.ManageProducts", order: 40 },
  { routeName: "containers", titleKey: "tabs.containers", icon: "archive-outline", permission: "Container.View", order: 40 },
  { routeName: "domestic-purchase", titleKey: "tabs.domesticPurchase", icon: "shopping-outline", permission: "DomesticPurchase.ManageProducts", order: 45 },
  { routeName: "local-supplier-invoices", titleKey: "tabs.localSupplierInvoices", icon: "receipt-text-outline", permission: "LocalPurchase.View", order: 46 },
  { routeName: "store-inventory", titleKey: "tabs.storeInventory", icon: "package-variant-closed-check", permission: "Inventory.View", order: 46 },
  { routeName: "store-reorder", titleKey: "tabs.storeReorder", icon: "cart-arrow-down", permission: "Inventory.Reorder", order: 46 },
  { routeName: "advertisements", titleKey: "tabs.advertisements", icon: "image-multiple", permission: "Advertisements.View", order: 47 },
  { routeName: "promotions", titleKey: "tabs.promotions", icon: "ticket-percent-outline", permission: "Promotions.View", order: 48 },
  { routeName: "product-query", titleKey: "tabs.productQuery", icon: "barcode-scan", permission: "StoreProducts.View", order: 50 },
  { routeName: "installment-orders", titleKey: "tabs.installmentOrders", icon: "cash-clock", permission: "InstallmentOrders.View", order: 51 },
  { routeName: "store-vouchers", titleKey: "tabs.storeVouchers", icon: "ticket-percent-outline", permission: "StoreVouchers.View", order: 52 },
  { routeName: "attendance-personal", titleKey: "tabs.attendancePersonal", icon: "calendar-clock", permission: "Attendance.Schedule.ViewSelf", order: 55 },
  { routeName: "attendance-management", titleKey: "tabs.attendanceManagement", icon: "calendar-clock", permission: "Attendance.Schedule.ViewStore", order: 56 },
  { routeName: "seasonal-cards", titleKey: "tabs.seasonalCards", icon: "gift-outline", permission: "SeasonalCards.Remaining.ViewManagedStore", order: 56 },
  { routeName: "users", titleKey: "tabs.users", icon: "account-group-outline", permission: "Users.ViewStoreStaff", order: 57 },
  { routeName: "employee-profile", titleKey: "tabs.employeeProfile", icon: "card-account-details-outline", permission: "EmployeeProfiles.View", order: 58 },
  { routeName: "device-management", titleKey: "tabs.deviceManagement", icon: "cellphone-cog", permission: "DeviceRegistration.View", order: 59 },
  { routeName: "reports", titleKey: "tabs.reports", icon: "chart-box-outline", permission: "Reports.ProductMovement.View", order: 59 },
  { routeName: "settings", titleKey: "tabs.settings", icon: "account-circle-outline", order: 60 },
];

export const IOS_REVIEW_ROUTE_NAMES = IOS_REVIEW_MENU_ITEMS.map(
  (item) => item.routeName
);
