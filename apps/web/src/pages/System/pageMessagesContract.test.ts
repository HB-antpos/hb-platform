import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 分店管理 / 员工个人信息维护 / 分店进货单（列表与明细）/ 设备管理 / 支付终端配置 / 广告管理等页面的文案被拆成两处：既有键在全局 zh.json / en.json，
// 重设计新增的键在页面级消息文件里（随页面懒加载，不占首屏 i18n 包）。
// 拆开后键名写错不会有任何报错，界面会直接显示原始键名，所以在这里做静态核对。

type Json = { [key: string]: Json | string }

function readJson(path: string): Json {
  return JSON.parse(readFileSync(resolve(path), 'utf8')) as Json
}

function hasLeaf(resource: Json, path: string) {
  let node: Json | string | undefined = resource
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null) {
      return false
    }
    node = node[segment]
  }
  return typeof node === 'string'
}

function flattenKeys(resource: Json, prefix = ''): string[] {
  return Object.entries(resource).flatMap(([key, value]) =>
    typeof value === 'string' ? [`${prefix}${key}`] : flattenKeys(value, `${prefix}${key}.`),
  )
}

const globalMessages = { zh: readJson('src/i18n/locales/zh.json'), en: readJson('src/i18n/locales/en.json') }

const pages = [
  {
    name: '分店管理',
    keyPattern: /['"`](system\.stores\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/System/Stores/index.tsx',
      'src/pages/System/Stores/StoreFormFields.tsx',
      // 独立详情页（未挂路由）也展示代金券使用说明 / 分期条款，自己注册页面级消息文件
      'src/pages/System/Stores/Detail.tsx',
      // 小票资料下发：状态单元格 / 设备应用抽屉 / 下发确认弹窗用的也是 system.stores.* 文案
      'src/pages/System/Stores/ReceiptProfileCells.tsx',
      'src/pages/System/Stores/ReceiptProfileDevicesDrawer.tsx',
      'src/pages/System/Stores/ReceiptProfilePublishModal.tsx',
      'src/pages/System/Stores/StoreLocationModal.tsx',
    ],
    messages: {
      zh: 'src/pages/System/Stores/storesMessages.zh.json',
      en: 'src/pages/System/Stores/storesMessages.en.json',
    },
    registerImport: "from './storesMessages.zh.json'",
    registerSource: 'src/pages/System/Stores/index.tsx',
  },
  {
    name: '员工个人信息维护',
    keyPattern: /['"`](system\.employeeProfiles\.[A-Za-z0-9_.]+)['"`]/g,
    // 共用编辑器（员工资料页与用户管理「个人信息」页签共用）也用同一份页面级文案，需一并核对键名。
    sources: [
      'src/pages/System/EmployeeProfiles/index.tsx',
      'src/pages/System/EmployeeProfiles/ManagedEmployeeProfileEditor.tsx',
      'src/pages/System/EmployeeProfiles/AvatarReviewPanel.tsx',
    ],
    messages: {
      zh: 'src/pages/System/EmployeeProfiles/employeeProfilesMessages.zh.json',
      en: 'src/pages/System/EmployeeProfiles/employeeProfilesMessages.en.json',
    },
    registerImport: "from './employeeProfilesMessages.zh.json'",
    registerSource: 'src/pages/System/EmployeeProfiles/index.tsx',
  },
  {
    name: '分店进货单列表',
    keyPattern: /['"`](posAdmin\.invoiceList\.[A-Za-z0-9_.]+)['"`]/g,
    sources: ['src/pages/PosAdmin/LocalSupplierInvoices/index.tsx'],
    messages: {
      zh: 'src/pages/PosAdmin/LocalSupplierInvoices/invoiceMessages.zh.json',
      en: 'src/pages/PosAdmin/LocalSupplierInvoices/invoiceMessages.en.json',
    },
    registerImport: "from './invoiceMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/LocalSupplierInvoices/index.tsx',
  },
  {
    name: '进货单明细工作台',
    keyPattern: /['"`](posAdmin\.invoiceWorkbench\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/PosAdmin/LocalSupplierInvoices/InvoiceEdit/index.tsx',
      'src/pages/PosAdmin/LocalSupplierInvoices/InvoiceEdit/PricingEditor.tsx',
    ],
    messages: {
      zh: 'src/pages/PosAdmin/LocalSupplierInvoices/invoiceMessages.zh.json',
      en: 'src/pages/PosAdmin/LocalSupplierInvoices/invoiceMessages.en.json',
    },
    registerImport: "from '../invoiceMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/LocalSupplierInvoices/InvoiceEdit/index.tsx',
  },
  {
    name: '设备管理',
    keyPattern: /['"`](posAdmin\.devices\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/PosAdmin/DeviceRegistration/index.tsx',
      'src/pages/PosAdmin/DeviceRegistration/AppUsagePanel.tsx',
      'src/pages/PosAdmin/DeviceRegistration/AppVersionDistribution.tsx',
      'src/pages/PosAdmin/DeviceRegistration/DeviceDetailDrawer.tsx',
      'src/pages/PosAdmin/DeviceRegistration/EmergencyLoginModal.tsx',
      'src/pages/PosAdmin/DeviceRegistration/deviceCells.tsx',
      'src/pages/PosAdmin/DeviceRegistration/DeviceActivationCodePanel.tsx',
      // 收银入口视图 + 设备列表「线路」列
      'src/pages/PosAdmin/DeviceRegistration/PosApiEntryPanel.tsx',
      'src/pages/PosAdmin/DeviceRegistration/posApiEntryCells.tsx',
      // 线路用量视图（日 / 周 / 月）
      'src/pages/PosAdmin/DeviceRegistration/PosApiEntryUsagePanel.tsx',
    ],
    messages: {
      zh: 'src/pages/PosAdmin/DeviceRegistration/deviceManagementMessages.zh.json',
      en: 'src/pages/PosAdmin/DeviceRegistration/deviceManagementMessages.en.json',
    },
    registerImport: "from './deviceManagementMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/DeviceRegistration/index.tsx',
  },
  {
    // 设备管家（门店安卓平板）：文案全部在页面级消息文件
    name: '设备管家',
    keyPattern: /['"`](deviceAgent\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/PosAdmin/DeviceAgent/index.tsx',
      'src/pages/PosAdmin/DeviceAgent/cells.tsx',
      'src/pages/PosAdmin/DeviceAgent/DeviceDetailDrawer.tsx',
      // 详情里的本机锁机设置（实际生效、强制锁机 / 强制不锁、修改记录）
      'src/pages/PosAdmin/DeviceAgent/KioskOverrideSection.tsx',
      'src/pages/PosAdmin/DeviceAgent/EnrollmentTokenModal.tsx',
      'src/pages/PosAdmin/DeviceAgent/ChangeStoreModal.tsx',
      'src/pages/PosAdmin/DeviceAgent/PolicyPanel.tsx',
      // 策略页按分类拆开后的各分类表单、共用部件（生效范围、总开关）、改动摘要表
      'src/pages/PosAdmin/DeviceAgent/PolicyCategoryForms.tsx',
      'src/pages/PosAdmin/DeviceAgent/policyFormParts.tsx',
      'src/pages/PosAdmin/DeviceAgent/PolicyChangeTable.tsx',
      // 查找设备（立即定位 / 响铃 / 位置记录）区块
      'src/pages/PosAdmin/DeviceAgent/FindDeviceSection.tsx',
      // 远程拍照：拍照确认框、远程照片小节（按需加载）、结果文案
      'src/pages/PosAdmin/DeviceAgent/TakePhotoModal.tsx',
      'src/pages/PosAdmin/DeviceAgent/RemotePhotosSection.tsx',
      'src/pages/PosAdmin/DeviceAgent/photoLogic.ts',
      // 拍照审计明细抽屉（第 2 期）
      'src/pages/PosAdmin/DeviceAgent/PhotoAuditDrawer.tsx',
      // 电池监控：详情里的电池一节与按需加载的曲线
      'src/pages/PosAdmin/DeviceAgent/BatterySection.tsx',
      'src/pages/PosAdmin/DeviceAgent/BatteryChart.tsx',
      // 电池监控第 2 期：策略页的电池卡片（提醒开关、判定阈值）与估算健康度的文案键
      'src/pages/PosAdmin/DeviceAgent/BatteryPolicyCard.tsx',
      'src/pages/PosAdmin/DeviceAgent/batteryPolicyLogic.ts',
      // 位置记录的共用显示；丢失模式：标记弹窗、案件内容与各弹窗、轨迹、案件抽屉、页顶提醒条、文案转换
      'src/pages/PosAdmin/DeviceAgent/locationCells.tsx',
      'src/pages/PosAdmin/DeviceAgent/MarkLostModal.tsx',
      'src/pages/PosAdmin/DeviceAgent/LostMessageFields.tsx',
      'src/pages/PosAdmin/DeviceAgent/LostModeSection.tsx',
      'src/pages/PosAdmin/DeviceAgent/LostCaseView.tsx',
      'src/pages/PosAdmin/DeviceAgent/LostCaseModals.tsx',
      'src/pages/PosAdmin/DeviceAgent/LostTrackBlock.tsx',
      'src/pages/PosAdmin/DeviceAgent/LostCasesDrawer.tsx',
      'src/pages/PosAdmin/DeviceAgent/LostBanner.tsx',
      'src/pages/PosAdmin/DeviceAgent/lostLogic.ts',
    ],
    messages: {
      zh: 'src/pages/PosAdmin/DeviceAgent/deviceAgentMessages.zh.json',
      en: 'src/pages/PosAdmin/DeviceAgent/deviceAgentMessages.en.json',
    },
    registerImport: "from './deviceAgentMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/DeviceAgent/index.tsx',
  },
  {
    // 排班考勤页既有文案在全局；用餐未休息加工时（meal.*）、工资参数（payrollSettings.*）、已删除排班（deletedSchedules.*）、周排班单元格就地编辑（cellEditor.*）新增键在页面级消息文件。
    name: '排班考勤',
    keyPattern: /['"`](posAdmin\.scheduleAttendance\.(?:meal|payrollSettings|deletedSchedules|cellEditor|locationAnomaly)\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/PosAdmin/ScheduleAttendance/index.tsx',
      'src/pages/PosAdmin/ScheduleAttendance/AttendancePayrollSettingsFields.tsx',
      'src/pages/PosAdmin/ScheduleAttendance/DeletedSchedulesDrawer.tsx',
      'src/pages/PosAdmin/ScheduleAttendance/ScheduleCellEditor.tsx',
      'src/pages/PosAdmin/ScheduleAttendance/LocationAnomaliesPanel.tsx',
    ],
    messages: {
      zh: 'src/pages/PosAdmin/ScheduleAttendance/scheduleAttendanceMessages.zh.json',
      en: 'src/pages/PosAdmin/ScheduleAttendance/scheduleAttendanceMessages.en.json',
    },
    registerImport: "from './scheduleAttendanceMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/ScheduleAttendance/index.tsx',
  },
  {
    // 考勤审核工作台：文案全部在页面级消息文件
    name: '考勤审核',
    keyPattern: /['"`](attendanceReview\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/PosAdmin/AttendanceReview/index.tsx',
      'src/pages/PosAdmin/AttendanceReview/WorkTimeResolveDetail.tsx',
      'src/pages/PosAdmin/AttendanceReview/WeeklyMakeupDetail.tsx',
      'src/pages/PosAdmin/AttendanceReview/ReviewStartModal.tsx',
    ],
    messages: {
      zh: 'src/pages/PosAdmin/AttendanceReview/attendanceReviewMessages.zh.json',
      en: 'src/pages/PosAdmin/AttendanceReview/attendanceReviewMessages.en.json',
    },
    registerImport: "from './attendanceReviewMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/AttendanceReview/index.tsx',
  },
  {
    // 工时与工资（工时统计 / 工资表 / 个人时薪表）：文案全部在页面级消息文件
    name: '工时与工资',
    keyPattern: /['"`](attendancePayroll\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/PosAdmin/AttendancePayroll/index.tsx',
      'src/pages/PosAdmin/AttendancePayroll/HoursTab.tsx',
      'src/pages/PosAdmin/AttendancePayroll/HoursCellPopover.tsx',
      'src/pages/PosAdmin/AttendancePayroll/WeeklyMakeupTab.tsx',
      'src/pages/PosAdmin/AttendancePayroll/LatenessTab.tsx',
      'src/pages/PosAdmin/AttendancePayroll/PayTab.tsx',
      'src/pages/PosAdmin/AttendancePayroll/RatesTab.tsx',
      'src/pages/PosAdmin/AttendancePayroll/BirthdayRateReviewBanner.tsx',
      'src/pages/PosAdmin/AttendancePayroll/payrollExport.ts',
    ],
    messages: {
      zh: 'src/pages/PosAdmin/AttendancePayroll/attendancePayrollMessages.zh.json',
      en: 'src/pages/PosAdmin/AttendancePayroll/attendancePayrollMessages.en.json',
    },
    registerImport: "from './attendancePayrollMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/AttendancePayroll/index.tsx',
  },
  {
    // 店长创建加班抽屉：工时统计与考勤审核共用，文案独立成文件、由抽屉自己注册
    name: '店长创建加班',
    keyPattern: /['"`](managerOvertime\.[A-Za-z0-9_.]+)['"`]/g,
    sources: ['src/pages/PosAdmin/AttendancePayroll/ManagerOvertimeDrawer.tsx'],
    messages: {
      zh: 'src/pages/PosAdmin/AttendancePayroll/managerOvertimeMessages.zh.json',
      en: 'src/pages/PosAdmin/AttendancePayroll/managerOvertimeMessages.en.json',
    },
    registerImport: "from './managerOvertimeMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/AttendancePayroll/ManagerOvertimeDrawer.tsx',
  },
  {
    // MYOB 对接：文案全部在页面级消息文件（菜单标题 menu.myob 在全局语言包）；错误码 / 状态映射键写在 myobLogic.ts 与 myobEmployeeLogic.ts
    name: 'MYOB 对接',
    keyPattern: /['"`](myob\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/PosAdmin/Myob/index.tsx',
      'src/pages/PosAdmin/Myob/ConnectionsPanel.tsx',
      'src/pages/PosAdmin/Myob/StoreMappingsPanel.tsx',
      'src/pages/PosAdmin/Myob/AbnCell.tsx',
      'src/pages/PosAdmin/Myob/myobLogic.ts',
      // 阶段 1：员工绑定 + 发薪公司
      'src/pages/PosAdmin/Myob/myobEmployeeLogic.ts',
      'src/pages/PosAdmin/Myob/EmployeeBindingTab.tsx',
      'src/pages/PosAdmin/Myob/BindingListView.tsx',
      'src/pages/PosAdmin/Myob/BindingDrawer.tsx',
      'src/pages/PosAdmin/Myob/MissingPanels.tsx',
      // 我方建档（MYOB 有、我方没有）
      'src/pages/PosAdmin/Myob/CreateFromMyobDrawer.tsx',
      'src/pages/PosAdmin/Myob/myobCreateLogic.ts',
      'src/pages/PosAdmin/Myob/MyobBadges.tsx',
      'src/pages/PosAdmin/Myob/PayrollEmployersTab.tsx',
      'src/pages/PosAdmin/Myob/PayrollEmployerDrawer.tsx',
      // 阶段 2：工资类别映射 + 只读推送预览
      'src/pages/PosAdmin/Myob/myobTimesheetLogic.ts',
      'src/pages/PosAdmin/Myob/PayCategoryMappingCard.tsx',
      'src/pages/PosAdmin/Myob/PushPreviewTab.tsx',
      'src/pages/PosAdmin/Myob/PushDetailDrawer.tsx',
      'src/pages/PosAdmin/Myob/myobPushLogic.ts',
      'src/pages/PosAdmin/Myob/PushConfirmModal.tsx',
      // 考勤工资页的推送弹窗共用的小部件与可勾选面板
      'src/pages/PosAdmin/Myob/PushReadiness.tsx',
      'src/pages/PosAdmin/Myob/PushSelectionPanel.tsx',
      'src/pages/PosAdmin/Myob/PushBatchesDrawer.tsx',
    ],
    messages: {
      zh: 'src/pages/PosAdmin/Myob/myobMessages.zh.json',
      en: 'src/pages/PosAdmin/Myob/myobMessages.en.json',
    },
    registerImport: "from './myobMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/Myob/index.tsx',
  },
  {
    // 工资单（MYOB 历史工资单）：文案全部在页面级消息文件（菜单标题 menu.payslips 在全局语言包）；错误类型 / 预设键用静态映射写在 index.tsx 里
    name: '工资单',
    keyPattern: /['"`](payslips\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/PosAdmin/Payslips/index.tsx',
      'src/pages/PosAdmin/Payslips/PayslipDrawer.tsx',
      'src/pages/PosAdmin/Payslips/PayslipEmailModal.tsx',
      'src/pages/PosAdmin/Payslips/payslipLogic.ts',
    ],
    messages: {
      zh: 'src/pages/PosAdmin/Payslips/payslipMessages.zh.json',
      en: 'src/pages/PosAdmin/Payslips/payslipMessages.en.json',
    },
    registerImport: "from './payslipMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/Payslips/index.tsx',
  },
  {
    name: '支付终端配置',
    keyPattern: /['"`](paymentTerminalSettings\.[A-Za-z0-9_.]+)['"`]/g,
    sources: ['src/pages/System/PaymentTerminalSettings/index.tsx'],
    messages: {
      zh: 'src/pages/System/PaymentTerminalSettings/paymentTerminalSettingsMessages.zh.json',
      en: 'src/pages/System/PaymentTerminalSettings/paymentTerminalSettingsMessages.en.json',
    },
    registerImport: "from './paymentTerminalSettingsMessages.zh.json'",
    registerSource: 'src/pages/System/PaymentTerminalSettings/index.tsx',
  },
  {
    // 用户管理「创建用户」新建员工字段（电话 / 生日 / 监护人）的新增键在页面级消息文件。
    name: '用户管理新建员工',
    keyPattern: /['"`](system\.usersNewStaff\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/System/Users/NewStaffProfileFields.tsx',
      'src/pages/System/Users/newStaffProfileRules.ts',
      'src/pages/System/Users/createUserFeedback.ts',
    ],
    messages: {
      zh: 'src/pages/System/Users/usersPageMessages.zh.json',
      en: 'src/pages/System/Users/usersPageMessages.en.json',
    },
    registerImport: "from './usersPageMessages.zh.json'",
    registerSource: 'src/pages/System/Users/index.tsx',
  },
  {
    // 商品陈列图：文案全部在页面级消息文件（菜单标题 menu.planogram 在全局语言包）；错误码 → 文案键的映射写在 planogramLogic.ts 里
    name: '商品陈列图',
    keyPattern: /['"`](planogram\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/PosAdmin/Planogram/index.tsx',
      'src/pages/PosAdmin/Planogram/planogramLogic.ts',
      'src/pages/PosAdmin/Planogram/formParts.tsx',
      'src/pages/PosAdmin/Planogram/Models/ModelsTab.tsx',
      'src/pages/PosAdmin/Planogram/Models/ShelfModels.tsx',
      'src/pages/PosAdmin/Planogram/Models/ShelfModelDrawer.tsx',
      'src/pages/PosAdmin/Planogram/Models/HookModels.tsx',
      'src/pages/PosAdmin/Planogram/Models/HookModelDrawer.tsx',
      'src/pages/PosAdmin/Planogram/Models/modelList.tsx',
      'src/pages/PosAdmin/Planogram/ProductSpecs/ProductSpecs.tsx',
      'src/pages/PosAdmin/Planogram/ProductSpecs/ProductSpecDrawer.tsx',
      // 批 2：方案列表与设计器（设计器是独立懒加载页，自己也注册同一份消息文件）
      'src/pages/PosAdmin/Planogram/PlanList/PlanList.tsx',
      'src/pages/PosAdmin/Planogram/PlanList/NewPlanModal.tsx',
      'src/pages/PosAdmin/Planogram/PlanList/planListLogic.ts',
      'src/pages/PosAdmin/Planogram/Designer/index.tsx',
      'src/pages/PosAdmin/Planogram/Designer/DesignerWorkspace.tsx',
      'src/pages/PosAdmin/Planogram/Designer/DesignerHeader.tsx',
      'src/pages/PosAdmin/Planogram/Designer/DesignerToolbar.tsx',
      'src/pages/PosAdmin/Planogram/Designer/BoardCanvas.tsx',
      'src/pages/PosAdmin/Planogram/Designer/ProductLibraryPanel.tsx',
      'src/pages/PosAdmin/Planogram/Designer/InspectorPanel.tsx',
      'src/pages/PosAdmin/Planogram/Designer/conflictText.ts',
      'src/pages/PosAdmin/Planogram/Designer/deckText.ts',
      // 价签内容：价格 / 销量切换、销量区间、下架 / 断货（全屏看图的大图卡片也用到这些键）
      'src/pages/PosAdmin/Planogram/Designer/TagModeControl.tsx',
      'src/pages/PosAdmin/Planogram/Designer/useTagInsights.ts',
      'src/pages/PosAdmin/Planogram/Designer/FullscreenView.tsx',
      // 选中商品的就地操作：右栏的「零售价和等级」卡片、「改价 / 打折」弹窗
      'src/pages/PosAdmin/Planogram/Designer/ProductQuickActions.tsx',
      'src/pages/PosAdmin/Planogram/Designer/ProductPriceDialog.tsx',
      'src/pages/PosAdmin/Planogram/Designer/productActions.ts',
      'src/pages/PosAdmin/Planogram/Designer/productPricingLogic.ts',
      // 批 3：发布 / 版本历史 / 预览 / PDF 导出（页面与逻辑里的 planogram.pdf.* 键按导出语言取词）/ JSON 导入导出
      'src/pages/PosAdmin/Planogram/Designer/PublishModal.tsx',
      'src/pages/PosAdmin/Planogram/Designer/VersionsDrawer.tsx',
      'src/pages/PosAdmin/Planogram/Designer/VersionPreview.tsx',
      'src/pages/PosAdmin/Planogram/PlanList/ImportPlanModal.tsx',
      'src/pages/PosAdmin/Planogram/export/ExportPdfModal.tsx',
      'src/pages/PosAdmin/Planogram/export/PlanogramPrintPages.tsx',
      'src/pages/PosAdmin/Planogram/export/sheetLogic.ts',
      'src/pages/PosAdmin/Planogram/transferLogic.ts',
      // 附录 D：商品范围过滤（仓库分类 / 本地供应商分类 / 商品等级）与批量修改
      'src/pages/PosAdmin/Planogram/ProductSpecs/batchLogic.ts',
      'src/pages/PosAdmin/Planogram/categoryFilter/categoryFilterLogic.ts',
      'src/pages/PosAdmin/Planogram/categoryFilter/useCategoryFilter.ts',
      'src/pages/PosAdmin/Planogram/categoryFilter/CategoryFilterControls.tsx',
      'src/pages/PosAdmin/Planogram/ProductSpecs/BatchEditModal.tsx',
      'src/pages/PosAdmin/Planogram/ProductSpecs/useBatchEdit.ts',
      'src/pages/PosAdmin/Planogram/GradeTag.tsx',
      'src/pages/PosAdmin/Planogram/gradeDisplay.ts',
    ],
    messages: {
      zh: 'src/pages/PosAdmin/Planogram/planogramMessages.zh.json',
      en: 'src/pages/PosAdmin/Planogram/planogramMessages.en.json',
    },
    registerImport: "from './planogramMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/Planogram/index.tsx',
  },
  {
    name: '广告管理',
    keyPattern: /['"`](posAdmin\.advertisements\.[A-Za-z0-9_.]+)['"`]/g,
    sources: [
      'src/pages/PosAdmin/Advertisements/index.tsx',
      // 广告版式：列表版式列 / 版式选择 / 客显效果预览组件用的也是 posAdmin.advertisements.* 文案
      'src/pages/PosAdmin/Advertisements/OrientationParts.tsx',
      'src/pages/PosAdmin/Advertisements/DeviceTargetParts.tsx',
    ],
    messages: {
      zh: 'src/pages/PosAdmin/Advertisements/advertisementsMessages.zh.json',
      en: 'src/pages/PosAdmin/Advertisements/advertisementsMessages.en.json',
    },
    registerImport: "from './advertisementsMessages.zh.json'",
    registerSource: 'src/pages/PosAdmin/Advertisements/index.tsx',
  },
  {
    name: 'WPF 版本管理',
    keyPattern: /['"`](system\.wpfVersions\.[A-Za-z0-9_.]+)['"`]/g,
    // 推送规则卡片和规则逻辑（错误码对应的文案键）也用本页的页面级文案
    sources: [
      'src/pages/System/WpfVersions/index.tsx',
      'src/pages/System/WpfVersions/WpfUpdateRulesCard.tsx',
      'src/pages/System/WpfVersions/ruleLogic.ts',
    ],
    messages: {
      zh: 'src/pages/System/WpfVersions/wpfVersionsMessages.zh.json',
      en: 'src/pages/System/WpfVersions/wpfVersionsMessages.en.json',
    },
    registerImport: "from './wpfVersionsMessages.zh.json'",
    registerSource: 'src/pages/System/WpfVersions/index.tsx',
  },
]

for (const page of pages) {
  const pageMessages = { zh: readJson(page.messages.zh), en: readJson(page.messages.en) }

  // 1) 中英文页面消息文件的键集合必须一致，否则切换语言时会有一边缺文案。
  const zhKeys = flattenKeys(pageMessages.zh).sort()
  const enKeys = flattenKeys(pageMessages.en).sort()
  if (zhKeys.join('|') !== enKeys.join('|')) {
    const onlyZh = zhKeys.filter((key) => !enKeys.includes(key))
    const onlyEn = enKeys.filter((key) => !zhKeys.includes(key))
    throw new Error(`${page.name} 页面消息文件中英文键集合不一致。仅中文: ${onlyZh.join(',')}；仅英文: ${onlyEn.join(',')}`)
  }

  // 2) 页面里必须真的注册了这两份消息文件，否则新增文案在运行时全部缺失。
  const registerSource = readFileSync(resolve(page.registerSource), 'utf8')
  if (!registerSource.includes('registerPageMessages(') || !registerSource.includes(page.registerImport)) {
    throw new Error(`${page.name} 页面没有注册页面级消息文件`)
  }

  // 3) 源码里出现的每个字面量键，在「全局 ∪ 页面消息」里中英文都必须存在。
  const usedKeys = new Set<string>()
  for (const source of page.sources) {
    const text = readFileSync(resolve(source), 'utf8')
    for (const match of text.matchAll(page.keyPattern)) {
      usedKeys.add(match[1])
    }
  }
  if (usedKeys.size === 0) {
    throw new Error(`${page.name} 没有扫描到任何文案键，检查正则或源码路径是否失效`)
  }

  for (const key of usedKeys) {
    for (const language of ['zh', 'en'] as const) {
      if (!hasLeaf(globalMessages[language], key) && !hasLeaf(pageMessages[language], key)) {
        throw new Error(`${page.name} 使用了不存在的${language === 'zh' ? '中文' : '英文'}文案键: ${key}`)
      }
    }
  }

  // 4) 页面消息文件不应与全局语言包重复定义同一个键（重复只会白白占首屏之外的体积，且后注册的不会覆盖前者，容易误导）。
  // 页面消息文件本身就是从根开始的完整键路径，直接比对，不再按页面名推导命名空间。
  for (const key of zhKeys) {
    if (hasLeaf(globalMessages.zh, key)) {
      throw new Error(`${page.name} 页面消息文件重复定义了全局已有的键: ${key}`)
    }
  }
}

console.log('pageMessagesContract.test: ok')
