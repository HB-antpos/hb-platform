export const dailyCloseEnglishCopy = {
  eyebrow: "STORE OPERATIONS",
  title: "Daily close",
  subtitle:
    "Local store, terminal and business-day totals; every save creates a separate archive.",
  "action.back": "Back",
  "action.refresh": "Refresh",
  "action.refreshing": "Loading…",
  "action.save": "Save & print",
  "action.reprint": "Reprint selected",
  "action.working": "Working…",
  "summary.title": "Business-day summary",
  "summary.hint":
    "The time window is a half-open interval [from, to) from local midnight in the store time zone.",
  "businessDate.accessibility": "Business date",
  "tender.method": "Method",
  "tender.values": "Sales / Refunds / Net",
  "tender.sales": "Sales",
  "tender.refunds": "Refunds",
  "tender.net": "Net",
  "installment.title": "Lay-by payments: {{count}}",
  "metric.orders": "Orders",
  "metric.returnQuantity": "Return qty",
  "metric.cashRounding": "Cash rounding",
  "metric.cashIn": "Cash in",
  "metric.cashOut": "Cash out",
  "metric.expectedCash": "Expected cash",
  "summary.loading": "Loading local summary…",
  "summary.empty": "Select a business date and refresh",
  "count.title": "Cash count",
  "count.hint":
    "Tap a denomination, then use this keypad. It stays on screen even when a USB scanner is plugged in.",
  "count.notesGroup": "Notes",
  "count.coinsGroup": "Coins",
  "keypad.editing": "Entering",
  "keypad.quantity": "Qty {{quantity}}",
  "keypad.clear": "Clear",
  "keypad.backspace": "Delete last digit",
  "keypad.next": "Next {{denomination}}",
  "count.notes": "Notes {{amount}}",
  "count.coins": "Coins {{amount}}",
  "count.countedCash": "Counted cash",
  "count.variance": "Variance {{amount}}",
  "count.varianceLabel": "Variance",
  "permission.viewOnly": "View-only access: counting and saving are hidden.",
  "history.title": "Saved archives",
  "history.hint":
    "Multiple archives can be retained for one business date; reprinting always uses the selected frozen record.",
  "history.empty": "No saved archives",
  "archive.selected": "Selected archive",
  "archive.terminal": "Terminal: {{value}}",
  "archive.cashier": "Cashier: {{value}}",
  "archive.ordersReturns": "Orders: {{orders}} · Returns: {{returns}}",
  "archive.installments": "Lay-by: {{count}} payments · net {{amount}}",
  "archive.rounding": "Rounding {{amount}}",
  "archive.expected": "Expected {{amount}}",
  "archive.counted": "Counted {{amount}}",
  "archive.label.terminal": "Terminal",
  "archive.label.cashier": "Cashier",
  "archive.label.ordersReturns": "Orders · Returns",
  "archive.label.installments": "Lay-by",
  "archive.value.installments": "{{count}} payments · net {{amount}}",
  "archive.label.rounding": "Rounding",
  "archive.label.cashIn": "Cash in",
  "archive.label.cashOut": "Cash out",
  "archive.label.expected": "Expected",
  "archive.label.counted": "Counted",
  "denomination.accessibility": "{{denomination}} count",
  "method.cash": "Cash",
  "method.card": "Card",
  "method.voucher": "Voucher",
  "unavailable.title": "Daily close unavailable",
  "unavailable.subtitle":
    "The local archive or printing service is not configured.",
  "unavailable.back": "Back to sales",
  "status.invalid-business-date": "Invalid business date or store time zone.",
  "status.load-failed":
    "Local daily-close summary could not be loaded. Try again.",
  "status.permission-required": "Permission required.",
  "status.reprint-cash-slip-failed":
    "Daily close report reprinted, but the cash slip failed. Reprint again from history.",
  "status.reprint-failed":
    "Reprint failed. Check the printer, then try again. The saved archive is unchanged.",
  "status.reprint-printed": "Selected archive sent to print.",
  "status.reprint-printer-connect-failed":
    "Not printed: could not connect to the receipt printer. Check its power and connection, then try again.",
  "status.reprint-printer-not-selected":
    "Not printed: no receipt printer is selected. Choose one in Settings, then try again.",
  "status.save-failed": "Save failed; counts were preserved.",
  "status.saved-cash-slip-failed":
    "Saved safely and the daily close report printed, but the cash slip failed. Reprint from history.",
  "status.saved-print-failed":
    "Saved, but printing failed. Check the printer, then reprint from history. No need to save again.",
  "status.saved-printed": "Saved and sent to print.",
  "status.saved-printer-connect-failed":
    "Saved, but not printed: could not connect to the receipt printer. Check its power and connection, then reprint from history. No need to save again.",
  "status.saved-printer-not-selected":
    "Saved, but not printed: no receipt printer is selected. Choose one in Settings, then reprint from history. No need to save again.",
  "status.select-archive-required": "Select an archive first.",
  "zeroCount.title": "Save a $0.00 cash count?",
  "zeroCount.hint":
    "This business date already has saved archives: {{count}}. Saving now adds another one with $0.00 counted cash. If you only need the printout, go back and reprint a saved archive.",
  "zeroCount.cancel": "Go back",
  "zeroCount.confirm": "Save $0.00",
} as const;

export type DailyCloseCopyKey = keyof typeof dailyCloseEnglishCopy;

const dailyCloseChineseCopy = {
  eyebrow: "门店运营",
  title: "日结",
  subtitle: "本机、本门店、本营业日汇总；每次保存形成独立冻结归档。",
  "action.back": "返回",
  "action.refresh": "刷新",
  "action.refreshing": "刷新中…",
  "action.save": "保存并打印",
  "action.reprint": "补打所选归档",
  "action.working": "处理中…",
  "summary.title": "当日汇总",
  "summary.hint": "时间窗为门店本地午夜起止的半开区间 [from, to)。",
  "businessDate.accessibility": "营业日",
  "tender.method": "方式",
  "tender.values": "销售 / 退款 / 净额",
  "tender.sales": "销售",
  "tender.refunds": "退款",
  "tender.net": "净额",
  "installment.title": "分期付款：{{count}} 笔",
  "metric.orders": "订单",
  "metric.returnQuantity": "退货数量",
  "metric.cashRounding": "现金进位",
  "metric.cashIn": "现金存入",
  "metric.cashOut": "现金取出",
  "metric.expectedCash": "应有现金",
  "summary.loading": "正在读取本地汇总…",
  "summary.empty": "请选择营业日并刷新",
  "count.title": "现金点算",
  "count.hint":
    "点一个面额格，再用这里的键盘输入张数；插着 USB 扫码枪也始终显示。",
  "count.notesGroup": "纸币",
  "count.coinsGroup": "硬币",
  "keypad.editing": "正在输入",
  "keypad.quantity": "张数 {{quantity}}",
  "keypad.clear": "清零",
  "keypad.backspace": "删除一位",
  "keypad.next": "下一格 {{denomination}}",
  "count.notes": "纸币 {{amount}}",
  "count.coins": "硬币 {{amount}}",
  "count.countedCash": "实点现金",
  "count.variance": "差额 {{amount}}",
  "count.varianceLabel": "差额",
  "permission.viewOnly": "当前权限仅允许查看；点钞和保存已隐藏。",
  "history.title": "冻结归档",
  "history.hint": "同一营业日可保留多次归档；补打始终使用所选冻结事实。",
  "history.empty": "暂无归档",
  "archive.selected": "所选归档",
  "archive.terminal": "终端：{{value}}",
  "archive.cashier": "收银员：{{value}}",
  "archive.ordersReturns": "订单：{{orders}} · 退货：{{returns}}",
  "archive.installments": "分期：{{count}} 笔 · 净额 {{amount}}",
  "archive.rounding": "进位 {{amount}}",
  "archive.expected": "应有 {{amount}}",
  "archive.counted": "实点 {{amount}}",
  "archive.label.terminal": "终端",
  "archive.label.cashier": "收银员",
  "archive.label.ordersReturns": "订单 · 退货",
  "archive.label.installments": "分期",
  "archive.value.installments": "{{count}} 笔 · 净额 {{amount}}",
  "archive.label.rounding": "进位",
  "archive.label.cashIn": "现金存入",
  "archive.label.cashOut": "现金取出",
  "archive.label.expected": "应有",
  "archive.label.counted": "实点",
  "denomination.accessibility": "{{denomination}} 张数",
  "method.cash": "现金",
  "method.card": "银行卡",
  "method.voucher": "代金券",
  "unavailable.title": "日结暂不可用",
  "unavailable.subtitle": "本地归档或打印服务尚未接线，请返回销售页。",
  "unavailable.back": "返回销售",
  "status.invalid-business-date": "营业日或门店时区无效。",
  "status.load-failed": "本地日结汇总读取失败，请重试。",
  "status.permission-required": "当前收银员没有执行此操作的权限。",
  "status.reprint-cash-slip-failed": "日结单已补打，但现金单失败，请从历史再补打一次。",
  "status.reprint-failed": "补打失败，请检查打印机后再试。已保存的归档没有改变。",
  "status.reprint-printed": "所选归档已发送打印。",
  "status.reprint-printer-connect-failed":
    "没有打印：连不上小票打印机。请检查打印机电源和连接后再试。",
  "status.reprint-printer-not-selected":
    "没有打印：还没有选小票打印机。请先到设置里选择打印机，再补打。",
  "status.save-failed": "归档未保存，点钞数量已保留。",
  "status.saved-cash-slip-failed": "归档与审计已保存，日结单已打印，但现金单失败，请从历史补打。",
  "status.saved-print-failed":
    "日结已保存，但打印失败。请检查打印机，再从历史补打，不用重新保存。",
  "status.saved-printed": "归档与审计已保存并发送打印。",
  "status.saved-printer-connect-failed":
    "日结已保存，但没有打印：连不上小票打印机。请检查打印机电源和连接，再从历史补打，不用重新保存。",
  "status.saved-printer-not-selected":
    "日结已保存，但没有打印：还没有选小票打印机。请先到设置里选择打印机，再从历史补打，不用重新保存。",
  "status.select-archive-required": "请先选择一个归档。",
  "zeroCount.title": "实点现金是 $0.00，仍要保存？",
  "zeroCount.hint":
    "这个营业日已保存 {{count}} 份归档。现在保存会再多一份实点 $0.00 的归档。如果只是要小票，请返回并补打已保存的归档。",
  "zeroCount.cancel": "返回",
  "zeroCount.confirm": "仍按 $0.00 保存",
} as const satisfies Record<DailyCloseCopyKey, string>;

const dailyCloseCopy = {
  en: dailyCloseEnglishCopy,
  zh: dailyCloseChineseCopy,
} as const;

export type DailyCloseLocale = keyof typeof dailyCloseCopy;

export function resolveDailyCloseLocale(language?: string): DailyCloseLocale {
  return language?.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function dailyCloseText(
  locale: DailyCloseLocale,
  key: DailyCloseCopyKey,
  values?: Readonly<Record<string, string | number>>,
): string {
  const template = dailyCloseCopy[locale][key];
  if (!values) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (placeholder, name: string) => {
    const value = values[name];
    return value === undefined ? placeholder : String(value);
  });
}
