import { MaterialCommunityIcons } from "@expo/vector-icons";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Animated,
  FlatList,
  Image,
  Modal,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type ListRenderItemInfo,
  type StyleProp,
  type ViewStyle,
  type TextInput as NativeTextInput,
} from "react-native";

import {
  CART_LINE_TOTAL_LARGE_WIDTH,
  pickCartLineTotalFontSize,
} from "./cart-line-total-font";
import {
  CHECKOUT_BUTTON_ACTION_MAX_FONT_SIZE_MULTIPLIER,
  pickCheckoutButtonAmountFontSize,
} from "./checkout-button-font";
import {
  CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER,
  checkoutTotalMinInlineWidth,
  pickCheckoutTotalFontSize,
  type CheckoutTotalFontOptions,
} from "./checkout-total-font";
import {
  drawerWarningCopyKey,
  resolveSalesLocale,
  salesText,
  type SalesCopyKey,
  type SalesLocale,
} from "./sales-copy";
import {
  applySalesNumberKey,
  SalesNumberKeypad,
  type SalesNumberKey,
} from "./sales-number-keypad";
import {
  deriveCashDraft,
  formatAud,
  getCashDueCents,
  MIN_TOUCH_TARGET,
  parseCashInput,
  type SalesLookupCandidate,
  type SalesPresenter,
  type SalesProductSearchItem,
} from "./sales-presenter";
import {
  applySalesSearchKey,
  SalesSearchKeyboard,
  type SalesSearchKey,
} from "./sales-search-keyboard";
import { useDelayedVisibility } from "./use-delayed-visibility";

import type { CartLine, CartSnapshot } from "@/core/contracts";
import type {
  CatalogSetCodeKey,
  SetSaleMark,
} from "@hb/pos-domain/core/contracts/catalog-set-codes";
import type { NewTransactionGate } from "@/core/contracts/app-updates";
import type { CameraScanMode } from "@/core/contracts/scanner";
import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { usePosLinkState } from "@/core/runtime/pos-link-state";
import type { AttendanceQrDisplaySource } from "@/features/attendance-audit/attendance-audit-runtime";
import {
  AttendanceQrEmptyCartCard,
  AttendanceQrModal,
  AttendanceQrRailTile,
  useAttendanceQrState,
} from "@/features/attendance-audit/attendance-qr-sales-panels";
import { CartLineSetSale } from "@/features/catalog/set-sale-tag";
import {
  isClearanceCartLine,
  MAX_MANUAL_UNIT_PRICE_DISPLAY,
} from "@/features/sales/domain";
import {
  CameraScannerInline,
  CameraScannerModal,
  type CameraScannerPort,
} from "@/features/scanner-camera";
import { PosButton, type PosIconName } from "@/ui/controls/pos-button";
import {
  PosKeyboardAwareScrollView,
  PosKeyboardAwareTextInput,
} from "@/ui/controls/pos-keyboard-aware-scroll-view";
import { PosPanResponderView } from "@/ui/controls/pos-pan-responder-view";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { PosSwitch } from "@/ui/controls/pos-switch";
import {
  PosMorePanel,
  usePinnedCapacity,
  type PosNavEntry,
  type PosNavModel,
  type PosNavOrderingEntry,
} from "@/ui/shell/pos-app-rail";
import {
  DEFAULT_PINNED_DESTINATIONS,
  POS_DESTINATION_META,
  type PosDestinationId,
} from "@/ui/shell/pos-navigation";
import { PosScreenFrame } from "@/ui/shell/pos-screen-frame";
import { usePosShellStore } from "@/ui/shell/pos-shell-store";
import { usePosViewport } from "@/ui/shell/pos-viewport-fit";
import { createPosStyles, posColors, usePosThemeVersion } from "@/ui/theme";

const CATALOG_VERIFYING_SHOW_DELAY_MS = 300;
const CATALOG_VERIFYING_MIN_VISIBLE_MS = 500;
const QUICK_DISCOUNTS = [0, 1_000, 2_000, 3_000, 4_000, 5_000] as const;
const AVERAGE_CART_LINE_HEIGHT = 128;
const CART_LINE_REMOVE_ACTION_WIDTH = 96;
/** 商品名和「清仓」标记同排时，名称至少要有的宽度。 */
const CART_LINE_NAME_MIN_INLINE_WIDTH = 110;
const CART_LINE_SWIPE_ACTIVATION_DISTANCE = 12;
/** 右栏键盘：5 行，行间距 6，右侧动作列宽 104。 */
const KEYPAD_ROWS = 5;
const KEYPAD_GAP = 6;
const KEYPAD_ACTION_COLUMN_WIDTH = 104;
/** 连续扫码相机占据「交易功能 + 选中行提示条」的位置。 */
const SELECTION_BAR_HEIGHT = 40;
/** 窗口高度达到这个值按 13 寸档排版（13 寸横屏 1024，11 寸横屏 834）。 */
const LARGE_PANE_MIN_WINDOW_HEIGHT = 960;
/** 重打 / 开箱结果在提示条位置停留的时间，之后自动回到选中行提示。 */
const UTILITY_RESULT_VISIBLE_MS = 4_000;

/** 右栏各固定行的高度：大屏键更高，剩余高度全部分给键盘。 */
type FunctionPaneSizes = Readonly<{
  search: number;
  functions: number;
  buffer: number;
  quickKey: number;
  gap: number;
}>;

const COMPACT_PANE_SIZES: FunctionPaneSizes = {
  search: 52,
  functions: 58,
  buffer: 56,
  quickKey: 52,
  gap: 8,
};

const LARGE_PANE_SIZES: FunctionPaneSizes = {
  search: 56,
  functions: 64,
  buffer: 64,
  quickKey: 56,
  gap: 10,
};

type QuickDiscountScope = "line" | "order";

type QuickDiscountApplied = Readonly<{
  scope: QuickDiscountScope;
  lineId: string | null;
  basisPoints: number;
  revision: number;
}>;

/**
 * 键盘列宽：3 个数字列均分「总宽 − 动作列 − 3 个列间距」。
 * 显式给宽度而不靠 flex 分配剩余空间：第 5 行「无码商品」横跨两格，flex 按内容分配时会和上面几行错位。
 */
function salesKeypadDigitWidth(keypadWidth: number): number {
  return Math.max(
    MIN_TOUCH_TARGET,
    Math.floor((keypadWidth - KEYPAD_ACTION_COLUMN_WIDTH - KEYPAD_GAP * 3) / 3),
  );
}

/** 键盘行高 = （键盘区高度 − 4 个行间距）÷ 5，不低于 44 的触控下限。 */
function salesKeypadRowHeight(keypadHeight: number): number {
  return Math.max(
    MIN_TOUCH_TARGET,
    Math.floor((keypadHeight - KEYPAD_GAP * (KEYPAD_ROWS - 1)) / KEYPAD_ROWS),
  );
}

export type SalesUtilityActionResult = Readonly<{
  kind:
    "completed" | "not-found" | "denied" | "unavailable" | "failed" | "unknown";
  /** 仅手动开箱的 not-found 携带：本机设置挡住了开箱，提示里指明去哪里改。 */
  drawerBlock?: "disabled" | "printer-missing";
}>;

type SalesUtilityAction = "reprint" | "drawer";

export type SalesCameraScannerControl = Readonly<{
  active: boolean;
  mode: CameraScanMode;
  scanner: CameraScannerPort;
  onModeChange(mode: CameraScanMode): void;
  onOpen(): void;
  onClose(): void;
  onScan(value: string): boolean | Promise<boolean>;
}>;

export type SalesCartProductDetails = Readonly<{
  barcode: string | null;
  imageUri: string | null;
}>;

export type SalesScreenProps = Readonly<{
  presenter: SalesPresenter;
  /**
   * 员工打卡二维码（路由在收银页聚焦时创建、失焦时销毁）。不传或为 null 时不显示：
   * 空购物车显示原来的「扫描商品」提示，左侧栏也没有「考勤」格子。
   */
  attendanceQr?: AttendanceQrDisplaySource | null;
  cameraScanner?: SalesCameraScannerControl;
  /**
   * 商品目录正在后台更新（含注册后首次全量导入）。导入会给收银让路，但首枪仍可能稍慢，
   * 搜索框里给一条不打扰的提示；不传等同未在更新。
   */
  catalogUpdating?: boolean;
  locale?: SalesLocale;
  newTransactionGate?: NewTransactionGate;
  resolveCartProductDetails?: (input: {
    productCode: string;
    lookupCode: string;
  }) => Promise<SalesCartProductDetails | null>;
  resolveCartProductImage?: (input: {
    productCode: string;
    lookupCode: string;
  }) => Promise<string | null>;
  /** 查这一行卖的是套装的哪个子项还是整套，只用来在商品名下面显示；不传就不显示。 */
  resolveCartSetSale?: (line: CatalogSetCodeKey) => Promise<SetSaleMark | null>;
  onOpenAttendanceAudit?: () => void;
  onOpenCashDrawer?: () => Promise<SalesUtilityActionResult>;
  /**
   * 打开「钱箱」弹窗（现金存入 / 取出 / 今日记录）。路由仅在本机开关 cashMovement.enabled 开启时才传，
   * 不传则不显示「钱箱」按钮，原有「开箱」按钮不变。
   */
  onOpenCashMovement?: () => void;
  onOpenCatalogMaintenance?: () => void;
  onOpenDailyClose?: () => void;
  onOpenHeldOrders?: () => void;
  onOpenInstallments?: () => void;
  onOpenLocalHistory?: () => void;
  onOpenPaymentRecovery?: () => void;
  /**
   * 恢复中心未结数量（付款 + 分期 + 退货合计）：大于 0 时「恢复中心」入口显示角标；
   * 0 / 缺省 / 读取失败都不显示。纯提示，不阻断任何操作。
   */
  recoveryPendingCount?: number;
  onOpenPayment?: (cart: CartSnapshot) => void;
  onOpenRequiredUpdate?: () => void;
  onReprintReceipt?: () => Promise<SalesUtilityActionResult>;
  /**
   * 刚付完一单时的「支付完成」卡片（路由层组装），盖在购物车位置直到开始下一单；不传就是平常的购物车。
   * 不用 Modal：安卓上 Modal 是另一个窗口，扫码枪的按键进不到收银页。
   */
  paymentCompleteCard?: ReactNode;
  onOpenRemoteHistory?: () => void;
  onOpenReturns?: () => void;
  onOpenSettings?: () => void;
  onOpenSpecialProducts?: () => void;
  onOpenSyncHistory?: () => void;
  /** 「全部功能」面板里的「订货」入口（路由层从导航桥取来）；不传就没有。 */
  orderingEntry?: PosNavOrderingEntry;
  onSwitchLanguage?: () => void;
  /** 固定到左侧栏的入口发生变化（在「全部功能」面板里点了图钉）。 */
  onPinnedDestinationsChange?: (pinned: PosDestinationId[]) => void;
  onManualInputFocusChange?: (focused: boolean) => void;
  /** 原生版本号与 build 号（路由层读取），显示在头部，便于门店报告问题时核对安装的包。 */
  appVersionLabel?: string;
  showStatusStrip?: boolean;
  /** 固定到左侧栏的入口；不传用默认的五个常用入口。 */
  pinnedDestinations?: readonly PosDestinationId[];
}>;

type ActionButtonProps = Readonly<{
  label: string;
  onPress(): void;
  disabled?: boolean;
  tone?: "primary" | "secondary" | "danger" | "quiet" | "warning" | "info";
  sound?: "tap" | "key" | "navigate" | "danger";
  testID?: string;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  icon?: PosIconName;
  /** 对应 posTouch：primary 88 / large 72 / button 64 / medium 56（默认）/ small 48。 */
  size?: "primary" | "large" | "button" | "medium" | "small";
  /** 自定义文字区，见 PosButton 的 renderLabel。 */
  renderLabel?: (color: string) => ReactNode;
}>;

type NumericValueDisplayProps = Readonly<{
  accessibilityLabel: string;
  currencyPrefix?: string;
  placeholder: string;
  testID: string;
  value: string;
}>;

/**
 * 三栏（购物车 | 键盘 | 功能键）各档尺寸。能不能放下三栏取决于窗口宽度而不是宽高比：
 * iPad Air / 10 代横屏 1180×820（1.44）、iPad 13 寸 1366×1024（1.33）宽高比都不到 1.5，但宽度够。
 */
type ThreeColumnLayout = Readonly<{
  /** 中栏（输入框 + 键盘 + 快捷折扣）宽度。 */
  keypadPaneWidth: number;
  /** 最右栏（两列功能键 + 整行锁屏）宽度。 */
  railWidth: number;
  /** 购物车下方「跳转支付」按钮宽度。 */
  checkoutButtonWidth: number;
  /** 最右栏网格功能键的尺寸；安卓宽屏档用默认（null）。 */
  railTile: RailTileSizing | null;
  /**
   * 商品行放大版（安卓宽屏档）：序号挪到缩略图角标，商品名 / 货号条码 / 单价 / 行金额放大。
   * 安卓平板 1dp 比 iPad 1pt 实际小约 15%，同样字号看着偏小。
   */
  largeCartRow: boolean;
  /**
   * 紧凑档（iPad Air / 10 代 / Pro 11）：购物车不显示缩略图，把宽度留给商品名；
   * 小计 / 折扣叠成两行，留出横向空间给应收大字。
   */
  compact: boolean;
  /**
   * 最右栏「考勤」格里的缩略码边长（侧栏默认 46）。格子只画二维码、不写「考勤」二字，
   * 码按各档行高放大到格子里留几 pt 余量；缩略码只是入口，点开放大再扫。
   */
  attendanceQrSize: number;
}>;

/**
 * iPad 的第三栏很窄（每个键约 89～97 宽）：图标方块缩小、文字 13pt、左右内边距收到 2，
 * 「钱箱」「更多」的灰色提示小字放不下就不画（读屏的 accessibilityHint 照旧保留）。
 */
type RailTileSizing = Readonly<{
  iconBoxSize: number;
  iconSize: number;
}>;

const NARROW_RAIL_TILE_MEDIUM: RailTileSizing = {
  iconBoxSize: 34,
  iconSize: 22,
};

const NARROW_RAIL_TILE_COMPACT: RailTileSizing = {
  iconBoxSize: 30,
  iconSize: 20,
};

/**
 * 宽度 ≥ 1400（三星 Tab S10 FE 1440，iPad 最宽的 13 寸 M4 只有 1376，进不到这一档）：
 * 键盘列 372、功能键列 236，让购物车到约 784，并放大商品行。
 */
const THREE_COLUMN_STANDARD: ThreeColumnLayout = {
  keypadPaneWidth: 372,
  railWidth: 236,
  checkoutButtonWidth: 300,
  railTile: null,
  largeCartRow: true,
  compact: false,
  // Tab S10+（1400×876）每行约 78.8，格子内高约 67：码 56 + 外框 6。
  attendanceQrSize: 56,
};

/** 宽度 1300–1399（iPad 13 寸 1366）：功能键列收窄到 200，让购物车到约 746。 */
const THREE_COLUMN_MEDIUM: ThreeColumnLayout = {
  keypadPaneWidth: 372,
  railWidth: 200,
  checkoutButtonWidth: 260,
  railTile: NARROW_RAIL_TILE_MEDIUM,
  largeCartRow: false,
  compact: false,
  // iPad 13 寸每行约 101，格子约 96 宽：码 64。
  attendanceQrSize: 64,
};

/** 宽度 1150–1299（iPad Air / 10 代 1180、Pro 11 寸 1194）：功能键列收窄到 184，购物车约 608。 */
const THREE_COLUMN_COMPACT: ThreeColumnLayout = {
  keypadPaneWidth: 340,
  railWidth: 184,
  checkoutButtonWidth: 236,
  railTile: NARROW_RAIL_TILE_COMPACT,
  largeCartRow: false,
  compact: true,
  // iPad Air / 10 代每行约 76，格子内高约 65：码 50。
  attendanceQrSize: 50,
};

/** 两栏时快捷折扣一行 6 个键、每个只有约 55 宽：键名放大超过这个倍率会截成「10…」。 */
const TWO_COLUMN_QUICK_DISCOUNT_MAX_FONT_SIZE_MULTIPLIER = 1.2;

/** 低于这个宽度（iPad mini 1133、10.2 寸 iPad 1080）三栏放不下，保持原来的两栏 + 导航栏。 */
const THREE_COLUMN_MIN_WINDOW_WIDTH = 1150;

/** 按窗口宽度选三栏档位；返回 null 表示用两栏。 */
function resolveThreeColumnLayout(
  windowWidth: number,
): ThreeColumnLayout | null {
  if (windowWidth >= 1400) return THREE_COLUMN_STANDARD;
  if (windowWidth >= 1300) return THREE_COLUMN_MEDIUM;
  if (windowWidth >= THREE_COLUMN_MIN_WINDOW_WIDTH) return THREE_COLUMN_COMPACT;
  return null;
}

export function SalesScreen({
  appVersionLabel,
  attendanceQr = null,
  presenter,
  cameraScanner,
  catalogUpdating = false,
  locale: localeOverride,
  newTransactionGate,
  resolveCartProductDetails,
  resolveCartProductImage,
  resolveCartSetSale,
  onOpenAttendanceAudit,
  onOpenCashDrawer,
  onOpenCashMovement,
  onOpenCatalogMaintenance,
  onOpenDailyClose,
  onOpenHeldOrders,
  onOpenInstallments,
  onOpenLocalHistory,
  onOpenPaymentRecovery,
  recoveryPendingCount = 0,
  onOpenPayment,
  onOpenRequiredUpdate,
  onReprintReceipt,
  paymentCompleteCard,
  onOpenRemoteHistory,
  onOpenReturns,
  onOpenSettings,
  onOpenSpecialProducts,
  onOpenSyncHistory,
  orderingEntry,
  onSwitchLanguage,
  onPinnedDestinationsChange,
  onManualInputFocusChange,
  showStatusStrip = true,
  pinnedDestinations = DEFAULT_PINNED_DESTINATIONS,
}: SalesScreenProps) {
  usePosThemeVersion();
  const state = useSyncExternalStore(
    presenter.subscribe,
    presenter.getState,
    presenter.getState,
  );
  const connectivity = usePosShellStore((current) => current.connectivity);
  const linkState = usePosLinkState();
  const locale = localeOverride ?? resolveSalesLocale();
  const t = useCallback(
    (
      key: SalesCopyKey,
      values?: Readonly<Record<string, string | number>>,
    ) => salesText(locale, key, values),
    [locale],
  );
  const keypadLabels = {
    backspace: t("keypad.backspace"),
    clear: t("keypad.clear"),
    decimal: t("keypad.decimal"),
    quick50: t("keypad.quick50"),
    quick99: t("keypad.quick99"),
  };
  const [clearCartVisible, setClearCartVisible] = useState(false);
  // 右栏键盘只往这个缓冲区里打数，按右列动作键（数量 / 单价 / 折扣 / 无码商品）才生效（对齐 WPF KeypadBuffer）。
  const [keypadBuffer, setKeypadBuffer] = useState("");
  const keypadActionPendingRef = useRef(false);
  // 键盘区实际高度（onLayout 量出）；量出之前各行按 flex 均分。
  const [keypadHeight, setKeypadHeight] = useState<number | null>(null);
  const [keypadWidth, setKeypadWidth] = useState<number | null>(null);
  // 结算条「应收」列宽（onLayout 量出），用来给应收大字挑字号；不靠 adjustsFontSizeToFit（安卓会缩过头且不回弹）。
  const [checkoutTotalWidth, setCheckoutTotalWidth] = useState<number | null>(
    null,
  );
  const { fontScale } = useWindowDimensions();
  // 用缩放前的排版尺寸分档：iPad 竖屏 / 小窗口时整套界面按横屏尺寸排版再缩小，分档要跟实际排版一致。
  const { height: windowHeight, width: windowWidth } = usePosViewport();
  // 横屏宽度够（安卓平板、iPad Air / 10 代 / Pro / 13 寸）用三栏：购物车 | 键盘 | 功能键；
  // 更窄的窗口（iPad mini、10.2 寸 iPad、分屏）保持原来的两栏 + 导航栏。
  const threeColumnLayout =
    windowHeight > 0 ? resolveThreeColumnLayout(windowWidth) : null;
  const threeColumn = threeColumnLayout !== null;
  const compactThreeColumn = threeColumnLayout?.compact === true;
  const largeCartRow = threeColumnLayout?.largeCartRow === true;
  const paneSizes =
    windowHeight >= LARGE_PANE_MIN_WINDOW_HEIGHT
      ? LARGE_PANE_SIZES
      : COMPACT_PANE_SIZES;
  // 「整单」开关：默认单行；打开后折扣 $ / % 键与快捷折扣作用于整单，用过一次自动回到单行（对齐 WPF ConsumeWholeOrderOperation）。
  const [quickDiscountScope, setQuickDiscountScope] =
    useState<QuickDiscountScope>("line");
  // 购物车快照不记录「打的是哪一档」（整单折扣会摊到各行），
  // 只高亮刚刚成功打的那一档；购物车之后再有任何变动就不再高亮，避免显示过期状态。
  const [quickDiscountApplied, setQuickDiscountApplied] =
    useState<QuickDiscountApplied | null>(null);
  const attendanceQrState = useAttendanceQrState(attendanceQr);
  const [attendanceQrModalVisible, setAttendanceQrModalVisible] =
    useState(false);
  useEffect(() => {
    // 离开收银页（考勤码随之销毁）或锁屏后弹窗自动关闭，回来时不会自己弹出。
    if (!attendanceQr) setAttendanceQrModalVisible(false);
  }, [attendanceQr]);
  // 宽屏三栏不显示导航栏，最右栏的「更多」自己打开「全部功能」面板；
  // 转回窄屏（导航栏重新出现、它有自己的面板）时关掉，避免再转回来时面板自己弹出。
  const [morePanelVisible, setMorePanelVisible] = useState(false);
  const pinnedCapacity = usePinnedCapacity();
  useEffect(() => {
    if (!threeColumn) setMorePanelVisible(false);
  }, [threeColumn]);
  const [searchDrawerVisible, setSearchDrawerVisible] = useState(false);
  const [searchDrawerQuery, setSearchDrawerQuery] = useState("");
  const [searchResultsQuery, setSearchResultsQuery] = useState<string | null>(
    null,
  );
  const [combinedSearchPending, setCombinedSearchPending] = useState(false);
  const [utilityActionPending, setUtilityActionPending] =
    useState<SalesUtilityAction | null>(null);
  const [utilityActionResult, setUtilityActionResult] = useState<Readonly<{
    action: SalesUtilityAction;
    result: SalesUtilityActionResult;
  }> | null>(null);
  const [searchSoftInputOnFocus, setSearchSoftInputOnFocus] = useState(false);
  const [searchKeyboardVisible, setSearchKeyboardVisible] = useState(false);
  const searchInputRef = useRef<NativeTextInput>(null);
  const cartListRef = useRef<FlatList<CartLine>>(null);
  const cartLinesRef = useRef(state.cart.lines);
  cartLinesRef.current = state.cart.lines;
  const cartRevealRetryTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const cartRevealGenerationRef = useRef(0);
  const cartRevealIndexRef = useRef<number | null>(null);
  const searchKeyboardRequestPhaseRef = useRef<
    "idle" | "awaiting-blur" | "enabling" | "awaiting-focus"
  >("idle");
  const searchKeyboardRequestGenerationRef = useRef(0);
  const searchKeyboardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const manualInputFocusChangeRef = useRef(onManualInputFocusChange);
  const manualInputActiveRef = useRef(false);
  const numericInputModalActiveRef = useRef(false);
  const manualInputBlurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const searchRequestGenerationRef = useRef(0);
  const combinedSearchPendingRef = useRef(false);
  const beginNumericInputRef = useRef<() => void>(() => undefined);
  const cameraCloseRequestedRef = useRef(false);
  manualInputFocusChangeRef.current = onManualInputFocusChange;
  const successDrawerWarning = state.success
    ? drawerWarningCopyKey(state.success.drawerDisposition)
    : null;
  const cartEmpty = state.cart.lines.length === 0;
  const searchResultsAreCurrent =
    state.searchStatus === "ready" &&
    searchResultsQuery !== null &&
    searchResultsQuery === searchDrawerQuery &&
    state.query.trim() === searchDrawerQuery;
  const visibleSearchResults = searchResultsAreCurrent
    ? state.searchResults
    : [];
  // 一码多商品待选只在收银态展示；结账准备、锁屏或成功页一律不弹出。
  const lookupSelection =
    state.phase === "selling" ? state.lookupSelection : null;
  // 收起后弹窗隐藏、待选仍在队列里，由常驻提示条重新展开。
  const lookupSelectionModalVisible =
    lookupSelection !== null && !state.lookupSelectionCollapsed;
  const newTransactionBlocked =
    cartEmpty && newTransactionGate?.canStartNewTransaction === false;
  const checkoutVerifying = state.phase === "verifying-checkout";
  // 在线时每扫一枪都会后台核验（本地命中也要校准单价），通常几百毫秒就结束：
  // 超过 300ms 才显示、显示后至少停 500ms，避免每枪都闪；点结账等待时立即显示。
  const catalogVerifyingVisible = useDelayedVisibility(
    state.pendingLookupCount > 0 || checkoutVerifying,
    {
      immediate: checkoutVerifying,
      minVisibleMs: CATALOG_VERIFYING_MIN_VISIBLE_MS,
      showDelayMs: CATALOG_VERIFYING_SHOW_DELAY_MS,
    },
  );
  // 目录更新提示与核验提示共用搜索框里的同一位置：核验是本枪的即时反馈，优先显示。
  const catalogUpdatingVisible = catalogUpdating && !catalogVerifyingVisible;
  const cameraScannerActive = cameraScanner?.active === true;
  const closeCameraScanner = cameraScanner?.onClose;
  const transactionActionsDisabled =
    state.phase !== "selling" || cameraScannerActive;
  const mergeCartDisabled =
    transactionActionsDisabled || !presenter.canMergeCompatibleLines();
  const catalogActionsDisabled =
    !state.capabilities.catalog ||
    newTransactionBlocked ||
    transactionActionsDisabled;
  // 连续相机扫码期间也要能选择候选，只受目录能力、新交易门禁与在途点选约束。
  const lookupCandidatesDisabled =
    !state.capabilities.catalog ||
    newTransactionBlocked ||
    state.lookupSelectionPending;
  const manualInputTreeUnavailable =
    state.phase === "success" ||
    state.phase === "locked" ||
    checkoutVerifying ||
    newTransactionBlocked;

  const retryCartReveal = useCallback(
    (info: Readonly<{ averageItemLength: number; index: number }>): void => {
      if (cartRevealIndexRef.current !== info.index) return;
      const revealGeneration = cartRevealGenerationRef.current;
      const averageItemLength =
        info.averageItemLength > 0
          ? info.averageItemLength
          : AVERAGE_CART_LINE_HEIGHT;
      cartListRef.current?.scrollToOffset({
        animated: false,
        offset: Math.max(0, averageItemLength * info.index),
      });
      if (cartRevealRetryTimerRef.current !== null) {
        clearTimeout(cartRevealRetryTimerRef.current);
      }
      cartRevealRetryTimerRef.current = setTimeout(() => {
        cartRevealRetryTimerRef.current = null;
        if (
          cartRevealGenerationRef.current !== revealGeneration ||
          cartRevealIndexRef.current !== info.index
        ) {
          return;
        }
        cartListRef.current?.scrollToIndex({
          animated: true,
          index: info.index,
          viewPosition: 1,
        });
      }, 32);
    },
    [],
  );

  useEffect(() => {
    cartRevealGenerationRef.current += 1;
    if (cartRevealRetryTimerRef.current !== null) {
      clearTimeout(cartRevealRetryTimerRef.current);
      cartRevealRetryTimerRef.current = null;
    }
    const lineId = state.revealLineId;
    if (!lineId) {
      cartRevealIndexRef.current = null;
      return;
    }
    const index = state.cart.lines.findIndex((line) => line.lineId === lineId);
    if (index < 0) {
      cartRevealIndexRef.current = null;
      return;
    }
    cartRevealIndexRef.current = index;
    cartListRef.current?.scrollToIndex({
      animated: true,
      index,
      viewPosition: 1,
    });
  }, [state.cart.lines, state.revealLineId, state.revealRevision]);

  useEffect(
    () => () => {
      if (cartRevealRetryTimerRef.current !== null) {
        clearTimeout(cartRevealRetryTimerRef.current);
      }
    },
    [],
  );

  const clearManualInputBlurTimer = (): void => {
    if (manualInputBlurTimerRef.current === null) return;
    clearTimeout(manualInputBlurTimerRef.current);
    manualInputBlurTimerRef.current = null;
  };

  const clearSearchKeyboardTimer = (): void => {
    if (searchKeyboardTimerRef.current === null) return;
    clearTimeout(searchKeyboardTimerRef.current);
    searchKeyboardTimerRef.current = null;
  };

  const scheduleSearchKeyboardEnable = (
    requestGeneration: number,
  ): void => {
    clearSearchKeyboardTimer();
    searchKeyboardRequestPhaseRef.current = "enabling";
    searchKeyboardTimerRef.current = setTimeout(() => {
      searchKeyboardTimerRef.current = null;
      if (
        requestGeneration !== searchKeyboardRequestGenerationRef.current ||
        searchKeyboardRequestPhaseRef.current !== "enabling"
      ) {
        return;
      }
      setSearchSoftInputOnFocus(true);
    }, 0);
  };

  const requestSearchKeyboard = (): void => {
    const previousPhase = searchKeyboardRequestPhaseRef.current;
    clearSearchKeyboardTimer();
    const requestGeneration =
      searchKeyboardRequestGenerationRef.current + 1;
    searchKeyboardRequestGenerationRef.current = requestGeneration;
    const searchInput = searchInputRef.current;
    searchInput?.setNativeProps({ showSoftInputOnFocus: false });
    setSearchSoftInputOnFocus(false);
    if (searchInput?.isFocused()) {
      searchKeyboardRequestPhaseRef.current = "awaiting-blur";
      // 重复点击复用唯一在途 blur，避免多个迟到事件影响下一次焦点周期。
      if (previousPhase !== "awaiting-blur") {
        searchInput.blur();
      }
      return;
    }
    scheduleSearchKeyboardEnable(requestGeneration);
  };

  // 连着蓝牙扫码枪时 iPadOS 处于外接键盘模式，聚焦输入框只给工具条、不会自动弹出系统软键盘；
  // 键盘图标因此改为开关 App 内搜索键盘，系统键盘（如需中文输入）仍可从面板的「系统键盘」键唤起。
  const toggleSearchKeyboard = (): void => {
    setSearchKeyboardVisible((visible) => !visible);
  };

  const handleSearchKeyboardKey = (key: SalesSearchKey): void => {
    switch (key.kind) {
      case "search":
        setSearchKeyboardVisible(false);
        runCombinedProductSearch();
        return;
      case "close":
        setSearchKeyboardVisible(false);
        return;
      case "system":
        setSearchKeyboardVisible(false);
        requestSearchKeyboard();
        return;
      default:
        // 读 presenter 最新状态再拼接，连续快速点按时不会基于过期的渲染值。
        presenter.setQuery(
          applySalesSearchKey(presenter.getState().query, key),
        );
    }
  };

  const notifyManualInputFocused = (): void => {
    clearManualInputBlurTimer();
    if (manualInputActiveRef.current) return;
    manualInputActiveRef.current = true;
    manualInputFocusChangeRef.current?.(true);
  };

  const notifyManualInputBlurred = (): void => {
    if (!manualInputActiveRef.current || manualInputBlurTimerRef.current)
      return;
    // TextInput 切换时先触发 blur 再触发 focus；延后一轮才释放 HID 捕获。
    manualInputBlurTimerRef.current = setTimeout(() => {
      manualInputBlurTimerRef.current = null;
      if (!manualInputActiveRef.current) return;
      manualInputActiveRef.current = false;
      manualInputFocusChangeRef.current?.(false);
    }, 0);
  };

  const resetSearchInputToHidMode = (): void => {
    clearSearchKeyboardTimer();
    searchKeyboardRequestGenerationRef.current += 1;
    searchKeyboardRequestPhaseRef.current = "idle";
    searchInputRef.current?.setNativeProps({ showSoftInputOnFocus: false });
    setSearchSoftInputOnFocus(false);
  };

  const openCameraScanner = (): void => {
    setSearchKeyboardVisible(false);
    resetSearchInputToHidMode();
    searchInputRef.current?.blur();
    // TextInput 被连续扫码区域替换时不保证触发 onBlur，必须主动释放 HID 暂停态。
    notifyManualInputBlurred();
    cameraScanner?.onOpen();
  };

  const beginNumericInput = (): void => {
    setSearchKeyboardVisible(false);
    numericInputModalActiveRef.current = true;
    resetSearchInputToHidMode();
    searchInputRef.current?.blur();
    notifyManualInputFocused();
  };
  beginNumericInputRef.current = beginNumericInput;

  const handleSearchInputBlur = (): void => {
    if (searchKeyboardRequestPhaseRef.current === "awaiting-blur") {
      const requestGeneration = searchKeyboardRequestGenerationRef.current;
      searchInputRef.current?.setNativeProps({
        showSoftInputOnFocus: false,
      });
      setSearchSoftInputOnFocus(false);
      scheduleSearchKeyboardEnable(requestGeneration);
      return;
    }
    if (
      searchKeyboardRequestPhaseRef.current === "enabling" ||
      searchKeyboardRequestPhaseRef.current === "awaiting-focus"
    ) {
      return;
    }
    resetSearchInputToHidMode();
    if (!numericInputModalActiveRef.current) {
      notifyManualInputBlurred();
    }
  };

  const handleSearchInputFocus = (): void => {
    if (searchKeyboardRequestPhaseRef.current === "awaiting-focus") {
      searchKeyboardRequestPhaseRef.current = "idle";
    }
    notifyManualInputFocused();
  };

  const closeCashInput = (): void => {
    if (!presenter.closeCash()) return;
    numericInputModalActiveRef.current = false;
    notifyManualInputBlurred();
  };

  // 单价上限提示只属于弹窗里这一次输入：关闭弹窗或切换编辑项时清掉，下次打开不再残留旧提示。
  const dismissPriceTooHighError = (): void => {
    if (presenter.getState().errorCode === "price-too-high") {
      presenter.dismissError();
    }
  };

  const handleCashKey = (key: SalesNumberKey): void => {
    presenter.setCashTenderedText(
      applySalesNumberKey(state.cashTenderedText, key, { mode: "decimal" }),
    );
  };

  // 键盘数字键：规则照 WPF AppendKeypadBuffer（最多两位小数、「.」只加一次、.50 / .99 只替换小数部分）。
  const handleKeypadKey = (key: SalesNumberKey): void => {
    dismissPriceTooHighError();
    setKeypadBuffer((current) =>
      applySalesNumberKey(current, key, { mode: "decimal" }),
    );
  };

  useEffect(
    () => () => {
      clearManualInputBlurTimer();
      clearSearchKeyboardTimer();
      searchKeyboardRequestGenerationRef.current += 1;
      searchKeyboardRequestPhaseRef.current = "idle";
      searchInputRef.current?.setNativeProps({
        showSoftInputOnFocus: false,
      });
      searchRequestGenerationRef.current += 1;
      numericInputModalActiveRef.current = false;
      if (!manualInputActiveRef.current) return;
      manualInputActiveRef.current = false;
      manualInputFocusChangeRef.current?.(false);
    },
    [],
  );

  useEffect(() => {
    if (
      !searchSoftInputOnFocus ||
      searchKeyboardRequestPhaseRef.current !== "enabling"
    ) {
      return;
    }
    const requestGeneration = searchKeyboardRequestGenerationRef.current;
    clearSearchKeyboardTimer();
    searchKeyboardTimerRef.current = setTimeout(() => {
      searchKeyboardTimerRef.current = null;
      if (
        requestGeneration !== searchKeyboardRequestGenerationRef.current ||
        searchKeyboardRequestPhaseRef.current !== "enabling"
      ) {
        return;
      }
      searchKeyboardRequestPhaseRef.current = "awaiting-focus";
      searchInputRef.current?.setNativeProps({ showSoftInputOnFocus: true });
      searchInputRef.current?.focus();
    }, 0);
  }, [searchSoftInputOnFocus]);

  useEffect(() => {
    if (!catalogActionsDisabled && !manualInputTreeUnavailable) return;
    setSearchKeyboardVisible(false);
    if (searchKeyboardTimerRef.current !== null) {
      clearTimeout(searchKeyboardTimerRef.current);
      searchKeyboardTimerRef.current = null;
    }
    searchKeyboardRequestGenerationRef.current += 1;
    searchKeyboardRequestPhaseRef.current = "idle";
    searchInputRef.current?.setNativeProps({
      showSoftInputOnFocus: false,
    });
    setSearchSoftInputOnFocus(false);
    searchInputRef.current?.blur();
    numericInputModalActiveRef.current = false;
    notifyManualInputBlurred();
  }, [catalogActionsDisabled, manualInputTreeUnavailable]);

  useEffect(() => {
    if (!cameraScannerActive || state.phase === "selling") {
      cameraCloseRequestedRef.current = false;
      return;
    }
    if (cameraCloseRequestedRef.current) return;
    cameraCloseRequestedRef.current = true;
    closeCameraScanner?.();
  }, [cameraScannerActive, closeCameraScanner, state.phase]);

  useEffect(() => {
    if (
      (state.phase !== "cash" && state.phase !== "submitting-cash") ||
      numericInputModalActiveRef.current
    ) {
      return;
    }
    // 现金入口已迁入统一支付页；若恢复流程仍进入旧现金态，继续安全接管手动输入。
    beginNumericInputRef.current();
  }, [state.phase]);

  const runCombinedProductSearch = (): void => {
    if (combinedSearchPendingRef.current) return;
    const query = state.query.trim();
    const generation = ++searchRequestGenerationRef.current;
    combinedSearchPendingRef.current = true;
    setCombinedSearchPending(true);
    setSearchDrawerQuery(query);
    setSearchResultsQuery(null);
    setSearchDrawerVisible(false);
    void presenter
      .searchProducts()
      .then(async (searched) => {
        if (generation !== searchRequestGenerationRef.current) return;
        const latest = presenter.getState();
        if (latest.query.trim() !== query) return;
        if (!searched) {
          if (latest.errorCode) setSearchDrawerVisible(true);
          return;
        }

        setSearchResultsQuery(query);
        if (latest.searchResults.length !== 1) {
          setSearchDrawerVisible(true);
          return;
        }

        const added = await presenter.addProduct(latest.searchResults[0]!);
        if (generation !== searchRequestGenerationRef.current || added) return;
        if (presenter.getState().query.trim() === query) {
          setSearchResultsQuery(query);
          setSearchDrawerVisible(true);
        }
      })
      .finally(() => {
        if (generation !== searchRequestGenerationRef.current) return;
        combinedSearchPendingRef.current = false;
        setCombinedSearchPending(false);
      });
  };

  const runUtilityAction = (
    action: SalesUtilityAction,
    operation: (() => Promise<SalesUtilityActionResult>) | undefined,
  ): void => {
    if (!operation || utilityActionPending) return;
    setUtilityActionPending(action);
    setUtilityActionResult(null);
    void operation()
      .then((result) => {
        setUtilityActionResult({ action, result });
      })
      .catch((error: unknown) => {
        // 重打 / 开钱箱意外抛错只显示「失败」，原始异常写中心日志。
        reportSwallowedError({
          area: "sales",
          action: `utility-${action}`,
          errorCode: "failed",
          error,
        });
        setUtilityActionResult({ action, result: { kind: "failed" } });
      })
      .finally(() => {
        setUtilityActionPending(null);
      });
  };

  // 重打 / 开箱结果借用选中行提示条的位置显示，几秒后自动退回，不推挤下面的键盘。
  useEffect(() => {
    if (!utilityActionResult) return;
    const timer = setTimeout(
      () => setUtilityActionResult(null),
      UTILITY_RESULT_VISIBLE_MS,
    );
    return () => clearTimeout(timer);
  }, [utilityActionResult]);

  /**
   * 动作键统一出口：同一时间只跑一个；成功后清空缓冲区（期间又改过输入则保留新输入），
   * 失败保留缓冲区，错误提示沿用 presenter 写入的 errorCode。
   */
  const runKeypadAction = (
    submittedBuffer: string,
    submission: Promise<boolean>,
    onApplied?: () => void,
  ): void => {
    keypadActionPendingRef.current = true;
    void submission
      .then((applied) => {
        if (!applied) return;
        dismissPriceTooHighError();
        setKeypadBuffer((current) =>
          current === submittedBuffer ? "" : current,
        );
        onApplied?.();
      })
      .finally(() => {
        keypadActionPendingRef.current = false;
      });
  };

  // 「数量」：改选中行数量，缓冲区须是正整数（不是正整数时由 presenter 提示 invalid-quantity）。
  const applyKeypadQuantity = (): void => {
    const lineId = state.selectedLineId;
    if (!lineId || keypadActionPendingRef.current) return;
    const buffer = keypadBuffer;
    runKeypadAction(
      buffer,
      presenter.setLineQuantity(lineId, parsePositiveInteger(buffer) ?? 0),
    );
  };

  // 「单价」：改选中行单价；超价上限、权限与主管授权都走 presenter 现有路径。
  const applyKeypadPrice = (): void => {
    const lineId = state.selectedLineId;
    if (!lineId || keypadActionPendingRef.current) return;
    const buffer = keypadBuffer;
    runKeypadAction(
      buffer,
      presenter.setLineUnitPriceCents(lineId, parseCashInput(buffer) ?? -1),
    );
  };

  // 「折扣 $ / 折扣 %」：整单开关关 = 作用于选中行；开 = 作用于整单，成功后开关回到单行（一次性）。
  const applyKeypadDiscount = (kind: "amount" | "percent"): void => {
    if (keypadActionPendingRef.current) return;
    const buffer = keypadBuffer;
    const wholeOrder = quickDiscountScope === "order";
    const lineId = state.selectedLineId;
    if (!wholeOrder && !lineId) return;
    const value =
      kind === "amount"
        ? (parseCashInput(buffer) ?? -1)
        : (parsePercentageBasisPoints(buffer) ?? -1);
    const submission = wholeOrder
      ? kind === "amount"
        ? presenter.applyOrderDiscountAmountCents(value)
        : presenter.applyOrderManualDiscountBasisPoints(value)
      : kind === "amount"
        ? presenter.applyLineDiscountAmountCents(lineId!, value)
        : presenter.applyLineManualDiscountBasisPoints(lineId!, value);
    runKeypadAction(buffer, submission, () => {
      if (wholeOrder) setQuickDiscountScope("line");
    });
  };

  // 「无码商品」：按缓冲区金额加一件无码商品（权限与上限同原来的输价弹窗）。
  const applyKeypadOpenItem = (): void => {
    if (keypadActionPendingRef.current) return;
    const buffer = keypadBuffer;
    runKeypadAction(buffer, presenter.addOpenItem(parseCashInput(buffer) ?? 0));
  };

  const applyQuickDiscount = (basisPoints: number): void => {
    const scope = quickDiscountScope;
    const lineId = scope === "line" ? state.selectedLineId : null;
    if (scope === "line" && !lineId) return;
    // 整单「无」= 把整单折扣设回 0%（走整单手动折扣权限）；单行「无」由 presenter 按 0 处理。
    const submission =
      scope === "order"
        ? basisPoints === 0
          ? presenter.applyOrderManualDiscountBasisPoints(0)
          : presenter.applyOrderQuickDiscount(basisPoints)
        : presenter.applyLineDiscount(lineId!, basisPoints);
    void submission.then((applied) => {
      if (!applied) return;
      if (scope === "order") {
        // 整单开关一次性：打完整单折扣回到单行；整单折扣摊到各行，不再高亮某一档。
        setQuickDiscountScope("line");
        setQuickDiscountApplied(null);
        return;
      }
      setQuickDiscountApplied(
        basisPoints === 0
          ? null
          : {
              scope,
              lineId,
              basisPoints,
              revision: presenter.getState().cart.revision,
            },
      );
    });
  };

  const handleSelectCartLine = useCallback(
    (lineId: string) => presenter.selectLine(lineId),
    [presenter],
  );
  const handleDecreaseCartLine = useCallback(
    (lineId: string) => {
      void presenter.decreaseLine(lineId);
    },
    [presenter],
  );
  const handleIncreaseCartLine = useCallback(
    (lineId: string) => {
      void presenter.increaseLine(lineId);
    },
    [presenter],
  );
  const handleRemoveCartLine = useCallback(
    (lineId: string) => {
      void presenter.removeLine(lineId);
    },
    [presenter],
  );

  const renderCartLine = useCallback(
    ({ item, index }: ListRenderItemInfo<CartLine>) => (
      <CartLineRow
        disabled={
          !state.capabilities.cartEditing || transactionActionsDisabled
        }
        index={index}
        isSelected={state.selectedLineId === item.lineId}
        item={item}
        locale={locale}
        onDecrease={handleDecreaseCartLine}
        onIncrease={handleIncreaseCartLine}
        onRemove={handleRemoveCartLine}
        onSelect={handleSelectCartLine}
        {...(resolveCartProductDetails
          ? { resolveProductDetails: resolveCartProductDetails }
          : {})}
        {...(resolveCartProductImage
          ? { resolveProductImage: resolveCartProductImage }
          : {})}
        {...(resolveCartSetSale ? { resolveSetSale: resolveCartSetSale } : {})}
        // 紧凑三栏（iPad Air / 10 代 / Pro 11）购物车只有约 568 宽，不画缩略图，把宽度留给商品名。
        showThumbnail={!compactThreeColumn}
        large={largeCartRow}
        t={t}
      />
    ),
    [
      compactThreeColumn,
      largeCartRow,
      locale,
      handleDecreaseCartLine,
      handleIncreaseCartLine,
      handleRemoveCartLine,
      handleSelectCartLine,
      resolveCartProductDetails,
      resolveCartProductImage,
      resolveCartSetSale,
      state.capabilities.cartEditing,
      state.selectedLineId,
      t,
      transactionActionsDisabled,
    ],
  );

  const selectedLine =
    state.cart.lines.find((line) => line.lineId === state.selectedLineId) ??
    null;
  useEffect(() => {
    // 购物车清空（结账、挂单、清空）后回到默认的单行模式。
    if (cartEmpty) {
      setQuickDiscountScope("line");
      setQuickDiscountApplied(null);
    }
  }, [cartEmpty]);

  if (state.phase === "success" && state.success) {
    return (
      <PosScreenFrame
        appVersionLabel={appVersionLabel ?? null}
        language={locale}
        {...(onSwitchLanguage ? { onSwitchLanguage } : {})}
        rail="none"
        testID="sales-screen"
        topBar={showStatusStrip ? undefined : false}
      >
        <View style={styles.successScreen} testID="sales-success">
          <View style={styles.successBanner}>
            <MaterialCommunityIcons
              accessible={false}
              color={posColors.green}
              name="check-circle"
              size={76}
            />
            <View style={styles.successCopy}>
              <Text style={styles.successEyebrow}>{t("success.eyebrow")}</Text>
              <Text style={styles.successTitle}>
                {t(
                  state.success.cashDueCents === 0
                    ? "success.titleZero"
                    : "success.title",
                )}
              </Text>
              <Text numberOfLines={1} style={styles.successOrder}>
                {t("success.order", { orderGuid: state.success.orderGuid })}
              </Text>
            </View>
          </View>
          {/* 0 元订单没有收款也没有找零，不显示「应找金额」。 */}
          {state.success.cashDueCents === 0 ? null : (
            <View style={styles.changeCard}>
              <Text style={styles.changeLabel}>{t("success.change")}</Text>
              <Text
                adjustsFontSizeToFit
                numberOfLines={1}
                style={styles.changeAmount}
              >
                {formatAud(state.success.changeCents, locale)}
              </Text>
            </View>
          )}
          <Text style={styles.successSync}>
            {connectivity === "offline"
              ? t("success.syncOffline")
              : t("success.syncOnline")}
          </Text>
          {successDrawerWarning ? (
            <Text style={styles.successWarning} testID="sales-drawer-warning">
              {t(successDrawerWarning)}
            </Text>
          ) : null}
          {state.errorCode === "cart-clear-failed" ? (
            <ErrorBanner
              dismissLabel={t("common.dismiss")}
              message={t("error.cartClearFailed")}
              onDismiss={() => presenter.dismissError()}
            />
          ) : null}
          {/* 更新门禁暂时关闭时点「新交易」要有说明，否则收银员看到的是按钮没反应。 */}
          {state.errorCode === "new-transactions-disabled" ? (
            <ErrorBanner
              dismissLabel={t("common.dismiss")}
              message={t("error.newTransactionsDisabled")}
              onDismiss={() => presenter.dismissError()}
            />
          ) : null}
          <ActionButton
            // 清车失败时也保持可点：点一下即重试清车，成功后进入下一单（见 presenter.startNewSale）。
            icon="arrow-right-circle"
            label={t("success.newSale")}
            onPress={() => presenter.startNewSale()}
            size="primary"
            style={styles.successAction}
            testID="sales-new-sale"
          />
        </View>
      </PosScreenFrame>
    );
  }

  if (state.phase === "locked") {
    return (
      <PosScreenFrame
        appVersionLabel={appVersionLabel ?? null}
        language={locale}
        {...(onSwitchLanguage ? { onSwitchLanguage } : {})}
        rail="none"
        testID="sales-screen"
        topBar={showStatusStrip ? undefined : false}
      >
        <View style={styles.lockedScreen} testID="sales-locked">
          <View style={styles.lockIcon}>
            <MaterialCommunityIcons
              accessible={false}
              color={posColors.onInverse}
              name="lock-outline"
              size={68}
            />
          </View>
          <Text style={styles.lockedTitle}>{t("locked.title")}</Text>
          <Text style={styles.lockedHint}>{t("locked.hint")}</Text>
          <View style={styles.lockedNotice}>
            <Text style={styles.lockedNoticeText}>
              {t("locked.unlockPending")}
            </Text>
          </View>
        </View>
      </PosScreenFrame>
    );
  }

  const runtimeUnavailable =
    !state.capabilities.catalog ||
    !state.capabilities.cartEditing ||
    !state.capabilities.cashCheckout;
  const cashDraft = deriveCashDraft(state.cart, state.cashTenderedText);
  // 合计恰好 0 元的整单：结账按钮与现金弹窗都改成零元结账的样子（无需收款、没有键盘）。
  const zeroTotalSale =
    state.cart.lines.length > 0 && state.cart.actualAmount.cents === 0;
  // 左侧栏与「全部功能」面板的入口：路由层没给回调（没权限）的入口不出现。
  const navEntries: PosNavEntry[] = [];
  const addNavEntry = (
    id: PosDestinationId,
    labelKey: SalesCopyKey,
    descriptionKey: SalesCopyKey,
    onPress: (() => void) | undefined,
    testID: string,
  ): void => {
    if (!onPress) return;
    navEntries.push({
      description: t(descriptionKey),
      id,
      label: t(labelKey),
      onPress,
      testID,
      // 「恢复中心」入口带未结数量角标（窄屏侧栏用 badge，宽屏右栏网格键读同一个字段）。
      ...(id === "payment-recovery" && recoveryPendingCount > 0
        ? { badge: recoveryPendingCount }
        : {}),
    });
  };
  addNavEntry(
    "held-orders",
    "header.heldOrders",
    "navDesc.heldOrders",
    onOpenHeldOrders
      ? () => {
          // 取单会替换当前购物车：有一码多商品待选时先拦下并展开待选。
          if (presenter.requireNoPendingLookupSelections()) onOpenHeldOrders();
        }
      : undefined,
    "sales-open-held-orders",
  );
  addNavEntry(
    "returns",
    "header.returns",
    "navDesc.returns",
    onOpenReturns,
    "sales-open-returns",
  );
  addNavEntry(
    "installments",
    "header.installments",
    "navDesc.installments",
    onOpenInstallments,
    "sales-open-installments",
  );
  addNavEntry(
    "payment-recovery",
    "functions.paymentRecovery",
    "navDesc.paymentRecovery",
    onOpenPaymentRecovery,
    "sales-open-payment-recovery",
  );
  addNavEntry(
    "local-history",
    "functions.localHistory",
    "navDesc.localHistory",
    onOpenLocalHistory,
    "sales-open-local-history",
  );
  addNavEntry(
    "remote-history",
    "header.remoteHistory",
    "navDesc.remoteHistory",
    onOpenRemoteHistory,
    "sales-open-remote-history",
  );
  addNavEntry(
    "sync-history",
    "header.syncHistory",
    "navDesc.syncHistory",
    onOpenSyncHistory,
    "sales-open-sync-history",
  );
  addNavEntry(
    "daily-close",
    "header.dailyClose",
    "navDesc.dailyClose",
    onOpenDailyClose,
    "sales-open-daily-close",
  );
  addNavEntry(
    "attendance-audit",
    "header.attendanceAudit",
    "navDesc.attendanceAudit",
    onOpenAttendanceAudit,
    "sales-open-attendance-audit",
  );
  addNavEntry(
    "catalog-maintenance",
    "header.catalogMaintenance",
    "navDesc.catalogMaintenance",
    onOpenCatalogMaintenance,
    "sales-open-catalog-maintenance",
  );
  addNavEntry(
    "settings",
    "header.settings",
    "navDesc.settings",
    onOpenSettings,
    "sales-open-settings",
  );
  const navModel: PosNavModel = {
    entries: navEntries,
    lockDisabled: !state.capabilities.lock,
    lockTestID: "sales-lock",
    onLock: () => {
      void presenter.lockTerminal();
    },
    pinned: pinnedDestinations,
    ...(onPinnedDestinationsChange
      ? { onPinnedChange: onPinnedDestinationsChange }
      : {}),
    ...(onSwitchLanguage ? { onSwitchLanguage } : {}),
    ...(orderingEntry ? { ordering: orderingEntry } : {}),
    // 「考勤」格子固定在「更多 / 锁屏」上方；缩略码只是入口，点开放大再扫。
    ...(attendanceQrState
      ? {
          accessory: (
            <AttendanceQrRailTile
              active={attendanceQrModalVisible}
              language={locale}
              onPress={() => setAttendanceQrModalVisible(true)}
              state={attendanceQrState}
            />
          ),
        }
      : {}),
  };
  const cartEditingDisabled =
    cartEmpty || !state.capabilities.cartEditing || transactionActionsDisabled;
  const selectedLineNumber = selectedLine
    ? state.cart.lines.indexOf(selectedLine) + 1
    : 0;
  // 改选中行的动作（数量 / 单价 / 单行折扣 / 删除）：没有选中行时置灰。
  const lineEditorDisabled =
    !selectedLine ||
    !state.capabilities.cartEditing ||
    transactionActionsDisabled;
  const wholeOrderScope = quickDiscountScope === "order";
  const keypadBufferEmpty = keypadBuffer.length === 0;
  const keypadBufferCents = parseCashInput(keypadBuffer);
  // 数字键只受交易门禁约束：空购物车也要能先输价再点「无码商品」。
  const keypadInputDisabled = transactionActionsDisabled;
  const keypadQuantityDisabled = lineEditorDisabled || keypadBufferEmpty;
  // 单价允许改成 0 元（对齐 WPF：键盘取值只要求 ≥ 0）；只有输入为空 / 非法时置灰。
  const keypadPriceDisabled =
    lineEditorDisabled || keypadBufferEmpty || keypadBufferCents === null;
  const keypadDiscountDisabled =
    keypadBufferEmpty ||
    (wholeOrderScope ? cartEditingDisabled : lineEditorDisabled);
  // 输入为空或 0 时「无码商品」置灰。
  const keypadOpenItemDisabled =
    catalogActionsDisabled ||
    keypadBufferCents === null ||
    keypadBufferCents <= 0;
  const keypadRowHeight =
    keypadHeight === null ? null : salesKeypadRowHeight(keypadHeight);
  const continuousCameraVisible =
    cameraScanner?.active === true && cameraScanner.mode === "continuous";
  // 取单待恢复时的提示条：终端状态为真就常驻（进页面即显示），加购被拒的错误码沿用同一条。
  const recoveryTargetBar =
    (state.terminalRecoveryRequired ||
      state.errorCode === "terminal-recovery-required") &&
    onOpenHeldOrders ? (
      <View
        style={[styles.selectionBar, styles.selectionBarWarning]}
        testID="sales-line-target"
      >
        <Text
          numberOfLines={1}
          style={[styles.selectionBarText, styles.selectionBarWarningText]}
        >
          {t("target.recoveryRequired")}
        </Text>
        <ActionButton
          label={t("openItem.resolveRecovery")}
          onPress={() => {
            presenter.dismissError();
            onOpenHeldOrders();
          }}
          size="small"
          sound="navigate"
          style={styles.selectionBarAction}
          testID="sales-recovery-open-held-orders"
          tone="secondary"
        />
      </View>
    ) : null;
  const handleKeypadLayout = (event: LayoutChangeEvent): void => {
    const height = Math.round(event.nativeEvent.layout.height);
    const width = Math.round(event.nativeEvent.layout.width);
    setKeypadHeight((current) => (current === height ? current : height));
    setKeypadWidth((current) => (current === width ? current : width));
  };
  const keypadDigitWidth =
    keypadWidth === null ? null : salesKeypadDigitWidth(keypadWidth);
  // 「无码商品」= 第 3 列 + 列间距 + 动作列，与上面几行严格对齐。
  const keypadOpenItemWidth =
    keypadWidth === null || keypadDigitWidth === null
      ? null
      : keypadWidth - keypadDigitWidth * 2 - KEYPAD_GAP * 2;
  const quickDiscountDisabled =
    cartEditingDisabled || (quickDiscountScope === "line" && !selectedLine);
  const quickDiscountBaseCents =
    quickDiscountScope === "order"
      ? state.cart.subtotal.cents
      : selectedLine
        ? selectedLine.unitPrice.cents * (Number(selectedLine.quantity) || 0)
        : 0;
  const activeQuickDiscount =
    quickDiscountApplied &&
    quickDiscountApplied.revision === state.cart.revision &&
    quickDiscountApplied.scope === quickDiscountScope &&
    (quickDiscountScope === "order" ||
      quickDiscountApplied.lineId === state.selectedLineId)
      ? quickDiscountApplied.basisPoints
      : null;

  // 搜索行：窄屏（iPad）放在右侧功能区顶部；宽屏三栏时移到购物车上方，与 v3 设计图一致。
  // 搜索行包在不滚动的键盘感知容器里：唤起系统键盘时仍能把输入框滚到键盘上沿，
  // 同时满足「系统软键盘输入都在键盘感知容器内」的约束。
  const searchRowElement = (
    <PosKeyboardAwareScrollView
      contentContainerStyle={styles.searchHostContent}
      scrollEnabled={false}
      showsVerticalScrollIndicator={false}
      style={[styles.searchHost, { height: paneSizes.search }]}
      testID="sales-search-keyboard-host"
    >
      <View
        style={[styles.searchInputRow, { height: paneSizes.search }]}
        testID="sales-search-input-row"
      >
        <View style={styles.searchBox} testID="sales-search-box">
          <CatalogIconButton
            accessibilityLabel={t("catalog.searchAndAdd")}
            disabled={catalogActionsDisabled || combinedSearchPending}
            icon="magnify"
            iconTestID="sales-search-icon"
            loading={combinedSearchPending}
            onPress={runCombinedProductSearch}
            testID="sales-search-button"
          />
          <PosKeyboardAwareTextInput
            ref={searchInputRef}
            accessibilityLabel={t("catalog.searchPlaceholder")}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!catalogActionsDisabled}
            onBlur={handleSearchInputBlur}
            onChangeText={(value) => presenter.setQuery(value)}
            onFocus={handleSearchInputFocus}
            onSubmitEditing={() => {
              resetSearchInputToHidMode();
              void presenter.addLookupCode();
            }}
            placeholder={t("catalog.searchPlaceholder")}
            placeholderTextColor={posColors.placeholder}
            returnKeyType="done"
            selectionColor={posColors.accent}
            showSoftInputOnFocus={searchSoftInputOnFocus}
            style={styles.searchInput}
            submitBehavior="blurAndSubmit"
            testID="sales-search-input"
            value={state.query}
          />
          {/* 核验提示放在搜索框里：只占横向空间，出现 / 消失不改变任何一行的高度。 */}
          {catalogVerifyingVisible ? (
            <View
              style={styles.verifyingIndicator}
              testID="sales-catalog-verifying-indicator"
            >
              <ActivityIndicator color={posColors.mutedInk} size="small" />
              <Text
                accessibilityLiveRegion="polite"
                numberOfLines={1}
                style={styles.verifyingMessage}
                testID="sales-catalog-verifying"
              >
                {t("catalog.verifying")}
              </Text>
            </View>
          ) : null}
          {catalogUpdatingVisible ? (
            <View
              style={styles.catalogUpdatingIndicator}
              testID="sales-catalog-updating-indicator"
            >
              {/* 后台长任务用静态图标而非转圈，避免让收银员误以为在等当前这一枪。 */}
              <MaterialCommunityIcons
                color={posColors.mutedInk}
                name="database-sync-outline"
                size={16}
              />
              <Text
                accessibilityLiveRegion="polite"
                numberOfLines={2}
                style={styles.verifyingMessage}
                testID="sales-catalog-updating"
              >
                {t("catalog.updating")}
              </Text>
            </View>
          ) : null}
          <CatalogIconButton
            accessibilityLabel={t("catalog.keyboard")}
            disabled={catalogActionsDisabled}
            icon="keyboard-outline"
            iconTestID="sales-keyboard-icon"
            onPress={toggleSearchKeyboard}
            testID="sales-show-keyboard"
          />
        </View>
        {cameraScanner ? (
          cameraScanner.active ? (
            // 连续扫码打开时相机键变成「关闭」，单次扫码由弹窗自己关闭。
            <SearchRowIconKey
              accessibilityLabel={t("catalog.cameraClose")}
              disabled={false}
              icon="camera-off-outline"
              label={t("catalog.cameraClose")}
              onPress={cameraScanner.onClose}
              size={paneSizes.search}
              testID="sales-close-camera-scanner"
            />
          ) : (
            <SearchRowIconKey
              accessibilityLabel={t("catalog.cameraScanner")}
              disabled={catalogActionsDisabled}
              icon="camera-outline"
              label={t("catalog.cameraShort")}
              onPress={openCameraScanner}
              size={paneSizes.search}
              testID="sales-open-camera-scanner"
            />
          )
        ) : null}
        {cameraScanner ? (
          <SearchRowIconKey
            accessibilityLabel={t("catalog.cameraModeSwitch")}
            accessibilityValue={t(
              cameraScanner.mode === "continuous"
                ? "catalog.cameraModeContinuous"
                : "catalog.cameraModeSingle",
            )}
            checked={cameraScanner.mode === "continuous"}
            disabled={catalogActionsDisabled}
            icon="repeat"
            label={t("catalog.cameraModeContinuous")}
            onPress={() =>
              cameraScanner.onModeChange(
                cameraScanner.mode === "continuous"
                  ? "single"
                  : "continuous",
              )
            }
            size={paneSizes.search}
            testID="sales-camera-mode-toggle"
          />
        ) : null}
      </View>
    </PosKeyboardAwareScrollView>
  );
  // 交易功能键：每个键只定义一次。窄屏（iPad）排成功能区里的一横排；
  // 宽屏三栏时放进最右栏的 2 列网格（grid），开箱 / 钱箱换成浅绿底，与 WPF 右栏一致。
  // 窄网格尺寸与文字行数：只有最右栏的网格键会用到；中文固定 1 行，英文最多 2 行。
  const railTileProps: Pick<FunctionTileProps, "narrow" | "labelLines"> = {
    narrow: threeColumnLayout?.railTile ?? null,
    labelLines: locale === "zh" ? 1 : 2,
  };
  const specialProductsTile = onOpenSpecialProducts ? (
    <FunctionTile
      key="special-products"
      {...railTileProps}
      grid={threeColumn}
      disabled={catalogActionsDisabled}
      icon="star-outline"
      label={t("catalog.specialProducts")}
      onPress={onOpenSpecialProducts}
      sound="navigate"
      testID="sales-open-special-products"
      tone="info"
    />
  ) : null;
  const holdTile = (
    <FunctionTile
      key="hold"
      {...railTileProps}
      grid={threeColumn}
      disabled={
        !state.capabilities.hold || cartEmpty || transactionActionsDisabled
      }
      icon="pause-circle-outline"
      label={t("functions.hold")}
      onPress={() => {
        void presenter.holdCart();
      }}
      testID="sales-hold"
    />
  );
  const reprintTile = (
    <FunctionTile
      key="reprint"
      {...railTileProps}
      grid={threeColumn}
      disabled={
        transactionActionsDisabled ||
        !onReprintReceipt ||
        utilityActionPending !== null
      }
      icon="printer-outline"
      label={
        utilityActionPending === "reprint"
          ? t("functions.reprinting")
          : t("functions.reprintReceipt")
      }
      onPress={() => runUtilityAction("reprint", onReprintReceipt)}
      testID="sales-reprint-receipt"
      tone={threeColumn ? "default" : "quiet"}
    />
  );
  const cashDrawerTile = (
    <FunctionTile
      key="cash-drawer"
      {...railTileProps}
      grid={threeColumn}
      disabled={
        transactionActionsDisabled ||
        !onOpenCashDrawer ||
        utilityActionPending !== null
      }
      icon="archive-arrow-up-outline"
      label={
        utilityActionPending === "drawer"
          ? t("functions.openingDrawer")
          : t("functions.openDrawer")
      }
      onPress={() => runUtilityAction("drawer", onOpenCashDrawer)}
      testID="sales-open-cash-drawer"
      tone={threeColumn ? "cash" : "quiet"}
    />
  );
  const cashMovementTile = onOpenCashMovement ? (
    <FunctionTile
      key="cash-movement"
      {...railTileProps}
      grid={threeColumn}
      disabled={transactionActionsDisabled || utilityActionPending !== null}
      hint={t("functions.cashMovementHint")}
      icon="cash-plus"
      label={t("functions.cashMovement")}
      onPress={onOpenCashMovement}
      sound="navigate"
      testID="sales-cash-movement"
      tone={threeColumn ? "cash" : "quiet"}
    />
  ) : null;
  // 窄屏：原来的一横排。
  const functionTilesElement = (
    <View
      style={[styles.functionTileRow, { height: paneSizes.functions }]}
      testID="sales-transaction-functions"
    >
      {specialProductsTile}
      {holdTile}
      {reprintTile}
      {cashDrawerTile}
      {cashMovementTile}
    </View>
  );

  // 宽屏三栏的最右栏（对照 WPF 收银页右侧 2 列功能键）：收银页不再单独显示导航栏，
  // 导航栏里的入口直接排进这里；没有权限的入口路由层不会传回调，对应的键就不出现，后面的键顺次补位。
  const navEntryById = new Map(navEntries.map((entry) => [entry.id, entry]));
  const navTile = (
    id: PosDestinationId,
    tone: FunctionTileTone = "default",
  ): ReactElement | null => {
    const entry = navEntryById.get(id);
    if (!entry) return null;
    return (
      <FunctionTile
        key={id}
        {...railTileProps}
        disabled={entry.disabled === true}
        grid
        icon={POS_DESTINATION_META[id].icon as PosIconName}
        label={entry.label}
        onPress={entry.onPress}
        sound="navigate"
        {...(entry.badge ? { badge: entry.badge } : {})}
        testID={entry.testID ?? `sales-open-${id}`}
        tone={tone}
      />
    );
  };
  // 直接放在最右栏的导航入口；其余入口（远程历史、同步历史、考勤与审计、目录更新）收进「更多」。
  const railDirectDestinations = new Set<PosDestinationId>([
    "held-orders",
    "returns",
    "payment-recovery",
    "local-history",
    "daily-close",
    "installments",
    "settings",
  ]);
  const moreHint = navEntries
    .filter((entry) => !railDirectDestinations.has(entry.id))
    .map((entry) => entry.label)
    .join(" · ");
  const salesGroupTiles = threeColumn
    ? compactTiles([
        specialProductsTile,
        holdTile,
        navTile("held-orders"),
        navTile("returns"),
        reprintTile,
        cashDrawerTile,
        cashMovementTile,
        navTile("payment-recovery", "warn"),
      ])
    : [];
  const recordsGroupTiles = threeColumn
    ? compactTiles([
        navTile("local-history"),
        navTile("daily-close"),
        navTile("installments"),
        navTile("settings"),
        attendanceQrState ? (
          <AttendanceQrRailTile
            key="attendance-qr"
            active={attendanceQrModalVisible}
            language={locale}
            onPress={() => setAttendanceQrModalVisible(true)}
            {...(threeColumnLayout
              ? { qrSize: threeColumnLayout.attendanceQrSize }
              : {})}
            // 右栏的考勤格只画二维码，不写「考勤」二字（读屏仍念「考勤」）。
            showLabel={false}
            state={attendanceQrState}
            style={[
              styles.functionRailAttendance,
              threeColumnLayout?.railTile ? styles.functionTileNarrow : null,
            ]}
          />
        ) : null,
        <FunctionTile
          key="more"
          {...railTileProps}
          disabled={false}
          grid
          hint={moreHint}
          hintVisible={false}
          icon="dots-horizontal"
          label={t("functions.more")}
          onPress={() => setMorePanelVisible(true)}
          sound="navigate"
          testID="sales-open-more"
        />,
      ])
    : [];
  const functionRailElement = threeColumnLayout ? (
    <View
      style={[styles.functionRail, { flexBasis: threeColumnLayout.railWidth }]}
      testID="sales-function-rail"
    >
      <Text style={styles.functionRailHeading}>{t("functions.groupSales")}</Text>
      <FunctionRailGroup
        testID="sales-transaction-functions"
        tiles={salesGroupTiles}
      />
      <Text style={styles.functionRailHeading}>
        {t("functions.groupRecords")}
      </Text>
      <FunctionRailGroup
        footer={
          <FunctionTile
            disabled={!state.capabilities.lock}
            grid
            icon="lock-outline"
            label={t("header.lock")}
            onPress={() => {
              void presenter.lockTerminal();
            }}
            sound="navigate"
            testID="sales-lock"
            tone="danger"
            wide
          />
        }
        testID="sales-record-functions"
        tiles={recordsGroupTiles}
      />
    </View>
  ) : null;

  // 快捷折扣键的分行：三栏（iPad / 安卓平板）3 个一行共两行；两栏一行 6 个。
  const quickDiscountRows: readonly (readonly (typeof QUICK_DISCOUNTS)[number][])[] =
    threeColumn
      ? [QUICK_DISCOUNTS.slice(0, 3), QUICK_DISCOUNTS.slice(3)]
      : [QUICK_DISCOUNTS];

  // 「跳转支付」按钮：有商品时动作和金额分两行单独排版（见 CheckoutButtonLabel），
  // 下面拼好的一整句只作读屏文案「跳转支付 · 金额」。
  const checkoutActionLabel = t(
    zeroTotalSale ? "summary.completeZeroTotal" : "summary.goToPayment",
  );
  const checkoutAmountLabel = formatAud(state.cart.actualAmount.cents, locale);
  const checkoutButtonLabel = cartEmpty
    ? t("summary.checkoutDisabled")
    : `${checkoutActionLabel} · ${checkoutAmountLabel}`;
  // 应收大字按实际画出来的宽度挑字号：要算上系统字号倍率，且 iOS / 安卓字宽不同。
  const checkoutTotalFontOptions = {
    fontScale,
    typeface: Platform.OS === "ios" ? "sf-pro" : "roboto",
  } as const;
  const checkoutTotalFontSize = pickCheckoutTotalFontSize(
    checkoutAmountLabel,
    checkoutTotalWidth,
    checkoutTotalFontOptions,
  );
  const checkoutTotalInlineWidth = checkoutTotalMinInlineWidth(
    checkoutAmountLabel,
    checkoutTotalFontOptions,
  );
  // 两栏和紧凑三栏的结算条很窄，系统字号放大后横排的小计 / 折扣也会挤占应收：这几种情况叠成两行。
  const stackedCheckoutSummary =
    !threeColumn || compactThreeColumn || fontScale > 1;

  return (
    <PosScreenFrame
      active="sales"
      appVersionLabel={appVersionLabel ?? null}
      language={locale}
      {...(onSwitchLanguage ? { onSwitchLanguage } : {})}
      // 宽屏三栏：导航入口已并进最右栏，不再单独显示导航栏（其它页面照旧显示）。
      rail={threeColumn ? "none" : navModel}
      testID="sales-screen"
      topBar={showStatusStrip ? undefined : false}
    >
      {runtimeUnavailable ? (
        <View
          accessibilityRole="alert"
          style={styles.runtimeBanner}
          testID="sales-runtime-unavailable"
        >
          <Text style={styles.runtimeBannerText}>
            {t("app.runtimeUnavailable")}
          </Text>
        </View>
      ) : null}
      {newTransactionBlocked ? (
        <View
          accessibilityRole="alert"
          style={styles.updateGateBanner}
          testID="sales-new-transaction-gate"
        >
          <View style={styles.updateGateCopy}>
            <Text style={styles.updateGateTitle}>
              {t(
                newTransactionGate?.state === "force-update"
                  ? "updateGate.forceTitle"
                  : newTransactionGate?.state === "ota-update"
                    ? "updateGate.otaTitle"
                  : newTransactionGate?.state === "disabled"
                    ? "updateGate.disabledTitle"
                    : "updateGate.uncheckedTitle",
              )}
            </Text>
            <Text style={styles.updateGateHint}>{t("updateGate.hint")}</Text>
          </View>
          {newTransactionGate?.state === "force-update" &&
          onOpenRequiredUpdate ? (
            <ActionButton
              label={t("updateGate.openStore")}
              onPress={onOpenRequiredUpdate}
              sound="navigate"
              testID="sales-open-required-update"
              tone="secondary"
            />
          ) : null}
        </View>
      ) : null}

      {lookupSelection && !lookupSelectionModalVisible ? (
        <PosPressable
          accessibilityHint={t("lookupSelection.pendingHint")}
          accessibilityLabel={t("lookupSelection.pendingBar", {
            count: state.lookupSelectionQueueLength,
          })}
          accessibilityLiveRegion="polite"
          accessibilityRole="button"
          onPress={() => presenter.expandLookupSelection()}
          sound="navigate"
          style={styles.lookupPendingBar}
          testID="sales-lookup-selection-pending-bar"
        >
          <Text numberOfLines={1} style={styles.lookupPendingBarTitle}>
            {t("lookupSelection.pendingBar", {
              count: state.lookupSelectionQueueLength,
            })}
          </Text>
          <Text style={styles.lookupPendingBarAction}>
            {t("lookupSelection.pendingAction")}
          </Text>
        </PosPressable>
      ) : null}

      <View style={styles.workspaceRow}>
        <View style={styles.cartColumn}>
        {threeColumn ? searchRowElement : null}
        <View style={styles.cartPane} testID="sales-transaction-pane">
          <View style={styles.cartHeader}>
            <Text style={styles.paneTitle}>{t("cart.title")}</Text>
            <Text style={styles.cartCount}>
              {t(state.cart.lines.length === 1 ? "cart.itemsOne" : "cart.items", { count: state.cart.lines.length })}
            </Text>
            <View style={styles.cartHeaderActions}>
              <ActionButton
                disabled={mergeCartDisabled}
                icon="call-merge"
                label={t("functions.mergeCart")}
                onPress={() => {
                  void presenter.mergeCompatibleLines();
                }}
                size="small"
                testID="sales-merge-cart"
                tone="quiet"
              />
              <ActionButton
                disabled={cartEditingDisabled}
                icon="trash-can-outline"
                label={t("summary.clearCart")}
                onPress={() => setClearCartVisible(true)}
                size="small"
                testID="sales-clear-cart"
                tone="danger"
              />
            </View>
          </View>
          {paymentCompleteCard ? (
            <ScrollView
              contentContainerStyle={styles.paymentCompleteContent}
              // 隐藏扫码输入框一直占着焦点；不设这一项，第一次点按钮只会让它失焦、按钮没反应。
              keyboardShouldPersistTaps="always"
              style={styles.cartListViewport}
              testID="sales-payment-complete"
            >
              {paymentCompleteCard}
            </ScrollView>
          ) : cartEmpty && attendanceQrState ? (
            // 空购物车直接显示大码：上班、下班、交接时员工不用收银员点任何按钮就能扫。
            <View style={styles.emptyCartWithQr} testID="sales-cart-empty">
              <View style={styles.emptyCartCompactHint}>
                <MaterialCommunityIcons
                  accessible={false}
                  color={posColors.mutedInk}
                  name="barcode-scan"
                  size={22}
                />
                <Text style={styles.emptyCartHint}>{t("cart.emptyHint")}</Text>
              </View>
              <AttendanceQrEmptyCartCard
                language={locale}
                state={attendanceQrState}
              />
            </View>
          ) : cartEmpty ? (
            <View style={styles.emptyCart} testID="sales-cart-empty">
              <MaterialCommunityIcons
                accessible={false}
                color={posColors.mutedInk}
                name="barcode-scan"
                size={56}
              />
              <Text style={styles.emptyCartTitle}>{t("cart.emptyTitle")}</Text>
              <Text style={styles.emptyCartHint}>{t("cart.emptyHint")}</Text>
            </View>
          ) : (
            <FlatList
              contentContainerStyle={styles.cartList}
              data={state.cart.lines}
              initialNumToRender={10}
              keyExtractor={cartLineKeyExtractor}
              maxToRenderPerBatch={8}
              onScrollToIndexFailed={retryCartReveal}
              ref={cartListRef}
              removeClippedSubviews
              renderItem={renderCartLine}
              style={styles.cartListViewport}
              testID="sales-cart-list"
              updateCellsBatchingPeriod={32}
              windowSize={7}
            />
          )}
        </View>
          {connectivity === "offline" ? (
            <View
              accessibilityRole="alert"
              style={styles.offlineCard}
              testID="sales-offline-cash-only"
            >
              {/* 离线分两种：服务器断开时直连的刷卡机还能用，没有网络时只剩现金和手动刷卡。 */}
              <Text style={styles.offlineTitle}>
                {t(
                  linkState === "server-unreachable"
                    ? "summary.serverUnreachable"
                    : "summary.noNetwork",
                )}
              </Text>
              <Text style={styles.offlineHint}>
                {t(
                  linkState === "server-unreachable"
                    ? "summary.serverUnreachableHint"
                    : "summary.noNetworkHint",
                )}
              </Text>
            </View>
          ) : null}
          {/* 结算条在购物车下方：眼睛看完商品和金额，手直接落在右边的收款按钮上。 */}
          <View style={styles.checkoutBar} testID="sales-checkout-bar">
            <View
              style={[
                styles.checkoutSummary,
                stackedCheckoutSummary && styles.checkoutSummaryStacked,
              ]}
              testID="sales-summary-pane"
            >
              {stackedCheckoutSummary ? (
                // 小计 / 折扣叠成两行，横向空间留给应收大字。
                <View style={styles.checkoutStack} testID="sales-summary-stack">
                  <View style={styles.checkoutStackRow}>
                    <Text style={styles.checkoutCellLabel}>
                      {t("summary.subtotal")}
                    </Text>
                    <Text style={styles.checkoutStackAmount}>
                      {formatAud(state.cart.subtotal.cents, locale)}
                    </Text>
                  </View>
                  <View style={styles.checkoutStackRow}>
                    <Text style={styles.checkoutCellLabel}>
                      {t("summary.discount")}
                    </Text>
                    <Text
                      style={[
                        styles.checkoutStackAmount,
                        styles.discountAmountText,
                      ]}
                      testID="sales-summary-discount-amount"
                    >
                      {`−${formatAud(state.cart.discount.cents, locale)}`}
                    </Text>
                  </View>
                </View>
              ) : (
                <>
                  <View style={styles.checkoutCell}>
                    <Text style={styles.checkoutCellLabel}>
                      {t("summary.subtotal")}
                    </Text>
                    <Text style={styles.checkoutCellAmount}>
                      {formatAud(state.cart.subtotal.cents, locale)}
                    </Text>
                  </View>
                  <View style={styles.checkoutCell}>
                    <Text style={styles.checkoutCellLabel}>
                      {t("summary.discount")}
                    </Text>
                    <Text
                      style={[
                        styles.checkoutCellAmount,
                        styles.discountAmountText,
                      ]}
                      testID="sales-summary-discount-amount"
                    >
                      {`−${formatAud(state.cart.discount.cents, locale)}`}
                    </Text>
                  </View>
                </>
              )}
              <View
                onLayout={(event) => {
                  // 应收列宽只取决于剩余宽度和下面的 flexBasis（按金额和系统字号定），
                  // 不随挑出的字号变化，不会来回抖。
                  const width = Math.floor(event.nativeEvent.layout.width);
                  setCheckoutTotalWidth((current) =>
                    current === width ? current : width,
                  );
                }}
                style={[
                  styles.checkoutTotal,
                  // 同一行剩余宽度小于 flexBasis 时，应收换到下一行独占整宽（否则会被挤没或截断）。
                  { flexBasis: checkoutTotalInlineWidth },
                ]}
                testID="sales-summary-total"
              >
                <Text style={styles.checkoutCellLabel}>{t("summary.total")}</Text>
                <Text
                  maxFontSizeMultiplier={
                    CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER
                  }
                  numberOfLines={1}
                  style={[
                    styles.checkoutTotalAmount,
                    { fontSize: checkoutTotalFontSize },
                  ]}
                  testID="sales-summary-total-amount"
                >
                  {checkoutAmountLabel}
                </Text>
              </View>
            </View>
            <ActionButton
              disabled={
                cartEmpty ||
                !onOpenPayment ||
                !state.capabilities.cartEditing ||
                transactionActionsDisabled
              }
              icon="arrow-right-circle"
              label={checkoutButtonLabel}
              onPress={() => {
                if (!onOpenPayment) return;
                // 合计恰好 0 元时 presenter 自己打开零元结账确认弹窗，不进付款页（付款页不接收 0 元订单）。
                void presenter.startCheckout().then((route) => {
                  if (route?.kind === "payment") onOpenPayment(route.cart);
                });
              }}
              {...(cartEmpty
                ? {}
                : {
                    renderLabel: (color: string) => (
                      <CheckoutButtonLabel
                        action={checkoutActionLabel}
                        amount={checkoutAmountLabel}
                        color={color}
                        fontOptions={checkoutTotalFontOptions}
                        longAction={zeroTotalSale}
                      />
                    ),
                  })}
              size="primary"
              sound="navigate"
              style={[
                styles.checkoutButton,
                // 三栏按档位定宽（安卓 300 / iPad 13 寸 260 / iPad Air 236）。
                threeColumnLayout && {
                  flexBasis: threeColumnLayout.checkoutButtonWidth,
                },
              ]}
              testID="sales-open-payment"
            />
          </View>
        </View>

        {/*
          右栏不再滚动：搜索行、交易功能、选中行提示条、输入框、快捷折扣都是固定高度，
          剩余高度全部分给键盘（5 行等高），11 寸屏上键盘不会再滑到快捷折扣后面被盖住。
        */}
        <View
          style={[
            styles.functionPane,
            { gap: paneSizes.gap },
            // 三栏时中栏按档位定宽（安卓 404 / iPad 13 寸 372 / iPad Air 340）。
            threeColumnLayout && { flexBasis: threeColumnLayout.keypadPaneWidth },
          ]}
          testID="sales-function-pane"
        >
          {threeColumn ? null : searchRowElement}

          {continuousCameraVisible && cameraScanner ? (
            // 连续扫码：相机占据「交易功能 + 选中行提示条」的位置，键盘随之变矮。
            // 取单待恢复时扫什么都会被拒，挂单管理入口仍须留在相机上方。
            <>
              {recoveryTargetBar}
              <View style={styles.cameraInlineSlot} testID="sales-camera-inline-slot">
                <CameraScannerInline
                  context="product"
                  onClose={cameraScanner.onClose}
                  onScan={cameraScanner.onScan}
                  scanner={cameraScanner.scanner}
                  visible
                />
              </View>
            </>
          ) : (
            <>
              {threeColumn ? null : functionTilesElement}
              {/* 选中行提示条：固定 40 高；重打 / 开箱结果、取单恢复提示临时借用这个位置，不推挤键盘。 */}
              {utilityActionResult ? (
                <PosPressable
                  accessibilityLiveRegion="polite"
                  accessibilityRole="button"
                  onPress={() => setUtilityActionResult(null)}
                  sound="navigate"
                  style={[
                    styles.selectionBar,
                    styles.utilityResult,
                    utilityActionResult.result.kind !== "completed" &&
                      styles.utilityResultWarning,
                  ]}
                  testID="sales-utility-action-result"
                >
                  <Text
                    numberOfLines={2}
                    style={[
                      styles.utilityResultText,
                      utilityActionResult.result.kind !== "completed" &&
                        styles.utilityResultWarningText,
                    ]}
                  >
                    {t(
                      utilityResultCopyKey(
                        utilityActionResult.action,
                        utilityActionResult.result,
                      ),
                    )}
                  </Text>
                </PosPressable>
              ) : recoveryTargetBar ? (
                recoveryTargetBar
              ) : wholeOrderScope ? (
                <View
                  style={[styles.selectionBar, styles.selectionBarActive]}
                  testID="sales-line-target"
                >
                  <MaterialCommunityIcons
                    accessible={false}
                    color={posColors.accent}
                    name="receipt"
                    size={18}
                  />
                  <Text
                    numberOfLines={1}
                    style={[styles.selectionBarText, styles.selectionBarAccentText]}
                    testID="sales-line-target-text"
                  >
                    {t("target.order", { count: state.cart.lines.length })}
                  </Text>
                </View>
              ) : selectedLine ? (
                <View
                  style={[styles.selectionBar, styles.selectionBarActive]}
                  testID="sales-line-target"
                >
                  <Text style={styles.selectionBarNumber}>
                    {t("cart.lineNumber", { number: selectedLineNumber })}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={styles.selectionBarText}
                    testID="sales-line-target-text"
                  >
                    {t("target.lineDetail", {
                      name: selectedLine.displayName,
                      price: formatAud(selectedLine.unitPrice.cents, locale),
                      quantity: selectedLine.quantity,
                    })}
                  </Text>
                  <ActionButton
                    disabled={lineEditorDisabled}
                    icon="trash-can-outline"
                    label={t("target.remove")}
                    onPress={() => {
                      void presenter.removeLine(selectedLine.lineId);
                    }}
                    size="small"
                    style={styles.selectionBarAction}
                    testID="sales-line-edit-remove"
                    tone="danger"
                  />
                </View>
              ) : (
                <View style={styles.selectionBar} testID="sales-line-target">
                  <Text
                    numberOfLines={1}
                    style={[styles.selectionBarText, styles.selectionBarMutedText]}
                    testID="sales-line-target-text"
                  >
                    {t("target.empty")}
                  </Text>
                </View>
              )}
            </>
          )}

          {/* 输入框：键盘只往这里打数；连续扫码时让位给相机（键盘此时整块不可用）。 */}
          {continuousCameraVisible ? null : (
            <View
              accessibilityLabel={t("keypad.input")}
              accessibilityLiveRegion="polite"
              accessibilityValue={{ text: keypadBuffer || "0" }}
              accessible
              style={[styles.keypadBuffer, { height: paneSizes.buffer }]}
              testID="sales-keypad-buffer"
            >
              <Text style={styles.keypadBufferLabel}>{t("keypad.input")}</Text>
              <Text
                adjustsFontSizeToFit
                minimumFontScale={0.6}
                numberOfLines={1}
                style={[
                  styles.keypadBufferValue,
                  keypadBufferEmpty && styles.keypadBufferPlaceholder,
                ]}
                testID="sales-keypad-buffer-value"
              >
                {keypadBuffer || "0"}
              </Text>
              <View style={styles.keypadBufferCursor} />
              <PosPressable
                accessibilityLabel={t("keypad.backspace")}
                accessibilityRole="button"
                accessibilityState={{
                  disabled: keypadInputDisabled || keypadBufferEmpty,
                }}
                disabled={keypadInputDisabled || keypadBufferEmpty}
                onPress={() => handleKeypadKey("backspace")}
                sound="key"
                style={({ pressed }) => [
                  styles.keypadBackspace,
                  {
                    height: paneSizes.buffer - 12,
                    width: paneSizes.buffer - 12,
                  },
                  (keypadInputDisabled || keypadBufferEmpty) &&
                    styles.keypadKeyDisabled,
                  pressed && styles.actionButtonPressed,
                ]}
                testID="sales-keypad-key-backspace"
              >
                <MaterialCommunityIcons
                  accessible={false}
                  color={posColors.red}
                  name="backspace-outline"
                  size={22}
                />
              </PosPressable>
            </View>
          )}

          {/* 键盘：3 个数字列 + 104 宽动作列，5 行等高，行高 = 剩余高度 ÷ 5。 */}
          <View
            onLayout={handleKeypadLayout}
            style={styles.keypad}
            testID="sales-keypad"
          >
            {(
              [
                ["1", "2", "3"],
                ["4", "5", "6"],
                ["7", "8", "9"],
                ["clear", "0", "decimal"],
              ] as const
            ).map((digits, rowIndex) => (
              <View
                key={rowIndex}
                style={[
                  styles.keypadRow,
                  keypadRowHeight === null
                    ? styles.keypadRowFlex
                    : { height: keypadRowHeight },
                ]}
                testID={`sales-keypad-row-${rowIndex + 1}`}
              >
                {digits.map((key) => (
                  <KeypadKey
                    accessibilityLabel={
                      key === "clear"
                        ? t("keypad.clear")
                        : key === "decimal"
                          ? t("keypad.decimal")
                          : key
                    }
                    disabled={keypadInputDisabled}
                    key={key}
                    label={
                      key === "clear"
                        ? t("keypad.clear")
                        : key === "decimal"
                          ? "."
                          : key
                    }
                    onPress={() => handleKeypadKey(key)}
                    testID={`sales-keypad-key-${key}`}
                    tone={key === "clear" ? "clear" : "digit"}
                    width={keypadDigitWidth}
                  />
                ))}
                {rowIndex === 0 ? (
                  <KeypadKey
                    disabled={keypadQuantityDisabled}
                    label={t("keypad.quantity")}
                    onPress={applyKeypadQuantity}
                    testID="sales-keypad-quantity"
                    tone="action"
                  />
                ) : rowIndex === 1 ? (
                  <KeypadKey
                    disabled={keypadPriceDisabled}
                    label={t("keypad.price")}
                    onPress={applyKeypadPrice}
                    testID="sales-keypad-price"
                    tone="action"
                  />
                ) : (
                  <KeypadKey
                    accessibilityLabel={`${t(
                      rowIndex === 2
                        ? "keypad.discountAmount"
                        : "keypad.discountPercent",
                    )} · ${t(
                      wholeOrderScope ? "keypad.scopeOrder" : "keypad.scopeLine",
                    )}`}
                    disabled={keypadDiscountDisabled}
                    label={t(
                      rowIndex === 2
                        ? "keypad.discountAmount"
                        : "keypad.discountPercent",
                    )}
                    onPress={() =>
                      applyKeypadDiscount(rowIndex === 2 ? "amount" : "percent")
                    }
                    sublabel={t(
                      wholeOrderScope ? "keypad.scopeOrder" : "keypad.scopeLine",
                    )}
                    testID={
                      rowIndex === 2
                        ? "sales-keypad-discount-amount"
                        : "sales-keypad-discount-percent"
                    }
                    tone={wholeOrderScope ? "actionOrder" : "action"}
                  />
                )}
              </View>
            ))}
            <View
              style={[
                styles.keypadRow,
                keypadRowHeight === null
                  ? styles.keypadRowFlex
                  : { height: keypadRowHeight },
              ]}
              testID="sales-keypad-row-5"
            >
              <KeypadKey
                accessibilityLabel={t("keypad.quick50")}
                disabled={keypadInputDisabled}
                label=".50"
                onPress={() => handleKeypadKey("quick-50")}
                testID="sales-keypad-key-quick-50"
                tone="quiet"
                width={keypadDigitWidth}
              />
              <KeypadKey
                accessibilityLabel={t("keypad.quick99")}
                disabled={keypadInputDisabled}
                label=".99"
                onPress={() => handleKeypadKey("quick-99")}
                testID="sales-keypad-key-quick-99"
                tone="quiet"
                width={keypadDigitWidth}
              />
              {/* 「无码商品」横跨后两格：输 3.50 → 点它 = 加一件 $3.50 的无码商品。 */}
              <KeypadKey
                accessibilityLabel={
                  keypadOpenItemDisabled || keypadBufferCents === null
                    ? t("catalog.openItem")
                    : `${t("catalog.openItem")} ${formatAud(keypadBufferCents, locale)}`
                }
                disabled={keypadOpenItemDisabled}
                icon="tag-outline"
                label={t("catalog.openItem")}
                onPress={applyKeypadOpenItem}
                sound="navigate"
                testID="sales-keypad-open-item"
                tone="openItem"
                width={keypadOpenItemWidth}
                trailing={
                  keypadOpenItemDisabled || keypadBufferCents === null
                    ? null
                    : formatAud(keypadBufferCents, locale)
                }
              />
            </View>
          </View>

          {/* 快捷折扣固定在右栏最下方，与左侧结算条底边对齐。 */}
          <View style={styles.quickDiscountSection} testID="sales-quick-discount">
            <View style={styles.quickDiscountHeader}>
              <Text numberOfLines={1} style={styles.functionSectionTitle}>
                {t("quickDiscount.title")}
                <Text
                  style={styles.quickDiscountTarget}
                  testID="sales-quick-discount-target"
                >
                  {` · ${
                    wholeOrderScope
                      ? t("quickDiscount.scopeOrder")
                      : selectedLine
                        ? t("cart.lineNumber", { number: selectedLineNumber })
                        : t("quickDiscount.scopeNone")
                  }`}
                </Text>
              </Text>
              <View style={styles.quickDiscountToggle}>
                <PosSwitch
                  accessibilityLabel={t("quickDiscount.orderToggle")}
                  disabled={cartEditingDisabled}
                  ios_backgroundColor={posColors.border}
                  onValueChange={(order) => {
                    setQuickDiscountScope(order ? "order" : "line");
                  }}
                  style={styles.quickDiscountSwitch}
                  testID="sales-quick-discount-order-toggle"
                  thumbColor={
                    wholeOrderScope ? posColors.accent : posColors.surface
                  }
                  trackColor={{
                    false: posColors.border,
                    true: posColors.accentSoft,
                  }}
                  value={wholeOrderScope}
                />
                <Text
                  style={[
                    styles.quickDiscountToggleLabel,
                    wholeOrderScope && styles.quickDiscountToggleLabelSelected,
                  ]}
                >
                  {t("quickDiscount.orderToggle")}
                </Text>
              </View>
            </View>
            {/*
              三栏时中栏只有 340～404 宽，6 个键排一行每个只剩约 52～62，真机上「10%」会被截成「10…」：
              改成 3 个一行、共两行；多出的一行高度由上面的键盘（flex: 1）让出，键盘各行随之变矮。
              两栏（iPad mini / 10.2 寸）仍是一行 6 个。
            */}
            {quickDiscountRows.map((row, rowIndex) => (
              <View
                key={rowIndex}
                style={[styles.quickDiscountRow, { height: paneSizes.quickKey }]}
                testID={`sales-quick-discount-row-${rowIndex + 1}`}
              >
                {row.map((basisPoints) => (
                  <QuickDiscountKey
                    disabled={quickDiscountDisabled}
                    key={basisPoints}
                    label={
                      basisPoints === 0
                        ? t("quickDiscount.none")
                        : `${basisPoints / 100}%`
                    }
                    labelMaxFontSizeMultiplier={
                      threeColumn
                        ? undefined
                        : TWO_COLUMN_QUICK_DISCOUNT_MAX_FONT_SIZE_MULTIPLIER
                    }
                    onPress={() => applyQuickDiscount(basisPoints)}
                    preview={
                      basisPoints === 0 || quickDiscountBaseCents <= 0
                        ? null
                        : `−${formatAud(
                            Math.round(
                              (quickDiscountBaseCents * basisPoints) / 10_000,
                            ),
                            locale,
                          )}`
                    }
                    selected={activeQuickDiscount === basisPoints}
                    testID={`sales-discount-${basisPoints}`}
                  />
                ))}
              </View>
            ))}
          </View>
        </View>
        {functionRailElement}
      </View>

      {/* 取单待恢复是终端状态：横幅常驻且没有关闭键，恢复或退回挂单后才消失。 */}
      {state.terminalRecoveryRequired ? (
        <ErrorBanner message={t("error.terminalRecoveryRequired")} />
      ) : null}
      {state.errorCode &&
      !(
        state.terminalRecoveryRequired &&
        state.errorCode === "terminal-recovery-required"
      ) ? (
        <ErrorBanner
          dismissLabel={t("common.dismiss")}
          message={t(errorCopyKey(state.errorCode), ERROR_COPY_VALUES)}
          onDismiss={() => presenter.dismissError()}
        />
      ) : null}

      {/* 不用 Modal：面板不抢第一响应者，隐藏 HID 输入保持聚焦，打开期间扫码枪照常可用。 */}
      {searchKeyboardVisible && !catalogActionsDisabled ? (
        <View style={styles.searchKeyboardDock} testID="sales-search-keyboard-dock">
          <SalesSearchKeyboard
            labels={{
              title: t("searchKeyboard.title"),
              backspace: t("searchKeyboard.backspace"),
              space: t("searchKeyboard.space"),
              clear: t("searchKeyboard.clear"),
              search: t("searchKeyboard.search"),
              close: t("searchKeyboard.close"),
              system: t("searchKeyboard.system"),
            }}
            onKeyPress={handleSearchKeyboardKey}
          />
        </View>
      ) : null}

      {cameraScanner?.active && cameraScanner.mode === "single" ? (
        <CameraScannerModal
          context="product"
          onClose={cameraScanner.onClose}
          onScan={cameraScanner.onScan}
          scanner={cameraScanner.scanner}
          visible
        />
      ) : null}

      <Modal
        animationType="fade"
        onRequestClose={() => setSearchDrawerVisible(false)}
        presentationStyle="overFullScreen"
        supportedOrientations={["landscape-left", "landscape-right"]}
        transparent
        visible={searchDrawerVisible}
      >
        <View style={styles.searchDrawerBackdrop}>
          <PosPressable
            accessibilityLabel={t("catalog.closeResults")}
            accessibilityRole="button"
            onPress={() => setSearchDrawerVisible(false)}
            sound="navigate"
            style={styles.searchDrawerDismissArea}
            testID="sales-search-results-backdrop"
          />
          <View
            accessibilityViewIsModal
            style={styles.searchDrawer}
            testID="sales-search-results-drawer"
          >
            <View style={styles.searchDrawerHeader}>
              <View style={styles.searchDrawerHeading}>
                <Text style={styles.modalTitle}>
                  {t("catalog.resultsTitle")}
                </Text>
                <Text numberOfLines={1} style={styles.searchDrawerQuery}>
                  {searchDrawerQuery}
                </Text>
              </View>
              <ActionButton
                label={t("catalog.closeResults")}
                onPress={() => setSearchDrawerVisible(false)}
                sound="navigate"
                testID="sales-search-results-close"
                tone="quiet"
              />
            </View>
            {state.searchStatus === "searching" ? (
              <Text
                accessibilityLiveRegion="polite"
                style={styles.searchMessage}
                testID="sales-search-results-loading"
              >
                {t("catalog.searching")}
              </Text>
            ) : null}
            {searchResultsAreCurrent && visibleSearchResults.length === 0 ? (
              <Text
                accessibilityLiveRegion="polite"
                style={styles.searchMessage}
                testID="sales-search-results-empty"
              >
                {t("catalog.noResults")}
              </Text>
            ) : null}
            {state.errorCode === "search-required" ||
            state.errorCode === "search-failed" ||
            state.errorCode === "product-add-failed" ||
            state.errorCode === "terminal-recovery-required" ||
            state.errorCode === "authorization-denied" ? (
              <Text accessibilityRole="alert" style={styles.searchDrawerError}>
                {t(errorCopyKey(state.errorCode))}
              </Text>
            ) : null}
            <FlatList
              contentContainerStyle={styles.searchResults}
              data={visibleSearchResults}
              keyExtractor={(item) => `${item.productCode}:${item.lookupCode}`}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <ProductSearchRow
                  disabled={catalogActionsDisabled}
                  item={item}
                  locale={locale}
                  onAdd={() => {
                    void presenter.addProduct(item).then((added) => {
                      if (added) setSearchDrawerVisible(false);
                    });
                  }}
                  {...(resolveCartProductImage
                    ? { resolveProductImage: resolveCartProductImage }
                    : {})}
                  t={t}
                />
              )}
              style={styles.searchDrawerList}
              testID="sales-search-results-list"
            />
          </View>
        </View>
      </Modal>

      {lookupSelection && lookupSelectionModalVisible ? (
        <Modal
          animationType="fade"
          onRequestClose={() => presenter.collapseLookupSelection()}
          presentationStyle="overFullScreen"
          supportedOrientations={["landscape-left", "landscape-right"]}
          transparent
          visible
        >
          <View style={styles.searchDrawerBackdrop}>
            {/* 点遮罩只收起，不放弃：待选不能因误触而丢失（WPF 放弃须二次确认）。 */}
            <PosPressable
              accessibilityLabel={t("lookupSelection.later")}
              accessibilityRole="button"
              onPress={() => presenter.collapseLookupSelection()}
              sound="navigate"
              style={styles.searchDrawerDismissArea}
              testID="sales-lookup-selection-backdrop"
            />
            <View
              accessibilityViewIsModal
              style={styles.searchDrawer}
              testID="sales-lookup-selection"
            >
              <View style={styles.searchDrawerHeader}>
                <View style={styles.searchDrawerHeading}>
                  <Text style={styles.modalTitle}>
                    {t("lookupSelection.title")}
                  </Text>
                  <Text
                    style={styles.lookupSelectionHint}
                    testID="sales-lookup-selection-hint"
                  >
                    {t("lookupSelection.hint", {
                      code: lookupSelection.lookupCode,
                      count: lookupSelection.candidates.length,
                    })}
                  </Text>
                  {state.lookupSelectionQueueLength > 1 ? (
                    <Text
                      style={styles.lookupSelectionQueue}
                      testID="sales-lookup-selection-queue"
                    >
                      {t("lookupSelection.queue", {
                        count: state.lookupSelectionQueueLength,
                      })}
                    </Text>
                  ) : null}
                </View>
                <LookupSelectionActions
                  disabled={state.lookupSelectionPending}
                  // 换到下一个待选时重置二次确认，避免确认状态落到别的条目上。
                  key={lookupSelection.selectionId}
                  onAbandon={() => presenter.cancelLookupSelection()}
                  onLater={() => presenter.collapseLookupSelection()}
                  t={t}
                />
              </View>
              <FlatList
                contentContainerStyle={styles.searchResults}
                data={lookupSelection.candidates}
                keyExtractor={(item) => item.productCode}
                renderItem={({ item }) => (
                  <LookupCandidateRow
                    disabled={lookupCandidatesDisabled}
                    item={item}
                    locale={locale}
                    onChoose={() => {
                      void presenter.chooseLookupCandidate(item.productCode);
                    }}
                    {...(resolveCartProductImage
                      ? { resolveProductImage: resolveCartProductImage }
                      : {})}
                    t={t}
                  />
                )}
                style={styles.searchDrawerList}
                testID="sales-lookup-selection-list"
              />
            </View>
          </View>
        </Modal>
      ) : null}

      <Modal
        animationType="fade"
        onRequestClose={closeCashInput}
        presentationStyle="overFullScreen"
        supportedOrientations={["landscape-left", "landscape-right"]}
        transparent
        visible={state.phase === "cash" || state.phase === "submitting-cash"}
      >
        <View style={styles.modalBackdrop}>
          <PosPressable
            accessible={false}
            onPress={closeCashInput}
            sound="navigate"
            style={styles.modalDismissArea}
            testID="sales-cash-backdrop"
          />
          <View
            accessibilityViewIsModal
            style={styles.numericModal}
            testID="sales-cash-modal"
          >
            <Text style={styles.modalTitle}>
              {t(zeroTotalSale ? "cash.zeroTitle" : "cash.title")}
            </Text>
            <View style={styles.numericEditorBody}>
              <View style={styles.numericEditorSummary}>
                <Text style={styles.cashDueLabel}>{t("cash.amountDue")}</Text>
                <Text style={styles.cashDueAmount}>
                  {formatAud(getCashDueCents(state.cart), locale)}
                </Text>
                {zeroTotalSale ? (
                  // 0 元订单没有款项可收：不显示实收 / 正好 / 找零与键盘，只说明确认后会发生什么。
                  <Text style={styles.fieldLabel} testID="sales-cash-zero-hint">
                    {t("cash.zeroHint")}
                  </Text>
                ) : (
                  <>
                    <Text style={styles.fieldLabel}>{t("cash.tendered")}</Text>
                    <NumericValueDisplay
                      accessibilityLabel={t("cash.tendered")}
                      currencyPrefix="$"
                      placeholder={t("cash.tenderedPlaceholder")}
                      testID="sales-cash-tendered"
                      value={state.cashTenderedText}
                    />
                    <ActionButton
                      disabled={state.phase !== "cash"}
                      label={t("cash.exact")}
                      onPress={() => presenter.setExactCash()}
                      style={styles.cashExactAction}
                      testID="sales-cash-exact"
                      tone="secondary"
                    />
                    <View style={styles.changePreview}>
                      <Text style={styles.changePreviewLabel}>
                        {t("cash.change")}
                      </Text>
                      <Text style={styles.changePreviewAmount}>
                        {formatAud(cashDraft.changeCents, locale)}
                      </Text>
                    </View>
                  </>
                )}
                {state.errorCode === "cash-invalid" ||
                state.errorCode === "cash-insufficient" ||
                state.errorCode === "cash-failed" ? (
                  <Text accessibilityRole="alert" style={styles.cashError}>
                    {t(errorCopyKey(state.errorCode))}
                  </Text>
                ) : null}
              </View>
              {zeroTotalSale ? null : (
                <View style={styles.numericKeypadColumn}>
                  <SalesNumberKeypad
                    disabled={state.phase !== "cash"}
                    labels={keypadLabels}
                    mode="decimal"
                    onKeyPress={handleCashKey}
                    testIDPrefix="sales-cash"
                  />
                </View>
              )}
            </View>
            <View style={styles.modalActions}>
              <ActionButton
                disabled={state.phase === "submitting-cash"}
                label={t("cash.cancel")}
                onPress={closeCashInput}
                sound="navigate"
                style={styles.modalAction}
                testID="sales-cash-cancel"
                tone="secondary"
              />
              <ActionButton
                disabled={state.phase === "submitting-cash" || !cashDraft.valid}
                label={
                  state.phase === "submitting-cash"
                    ? t("cash.confirming")
                    : t(zeroTotalSale ? "cash.confirmZero" : "cash.confirm")
                }
                onPress={() => {
                  void presenter.submitCash();
                }}
                style={styles.modalAction}
                testID="sales-cash-confirm"
              />
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        animationType="fade"
        onRequestClose={() => setClearCartVisible(false)}
        presentationStyle="overFullScreen"
        supportedOrientations={["landscape-left", "landscape-right"]}
        transparent
        visible={clearCartVisible}
      >
        <View style={styles.modalBackdrop}>
          <PosPressable
            accessible={false}
            onPress={() => setClearCartVisible(false)}
            sound="navigate"
            style={styles.modalDismissArea}
            testID="sales-clear-cart-backdrop"
          />
          <View
            accessibilityViewIsModal
            style={styles.editorModal}
            testID="sales-clear-cart-modal"
          >
            <Text style={styles.modalTitle}>{t("clearCart.title")}</Text>
            <Text style={styles.discountHint}>{t("clearCart.hint")}</Text>
            <View style={styles.modalActions}>
              <ActionButton
                label={t("clearCart.cancel")}
                onPress={() => setClearCartVisible(false)}
                sound="navigate"
                style={styles.modalAction}
                testID="sales-clear-cart-cancel"
                tone="secondary"
              />
              <ActionButton
                label={t("clearCart.confirm")}
                onPress={() => {
                  void presenter.clearCart().then((cleared) => {
                    if (cleared) setClearCartVisible(false);
                  });
                }}
                style={styles.modalAction}
                testID="sales-clear-cart-confirm"
                tone="danger"
              />
            </View>
          </View>
        </View>
      </Modal>
      <AttendanceQrModal
        language={locale}
        onClose={() => setAttendanceQrModalVisible(false)}
        state={attendanceQrState}
        visible={attendanceQrModalVisible}
      />
      {threeColumn ? (
        <PosMorePanel
          active="sales"
          capacity={pinnedCapacity}
          edgeOffset={0}
          language={locale}
          model={navModel}
          onClose={() => setMorePanelVisible(false)}
          visible={morePanelVisible}
        />
      ) : null}
    </PosScreenFrame>
  );
}

function formatCatalogField(
  label: string,
  value: string,
  locale: SalesLocale,
): string {
  return `${label}${locale === "zh" ? "：" : ": "}${value}`;
}

function formatCatalogDiscountRate(
  discountRate: number | null,
  locale: SalesLocale,
): string | null {
  if (
    discountRate === null ||
    !Number.isFinite(discountRate) ||
    discountRate <= 0
  ) {
    return null;
  }
  return new Intl.NumberFormat(locale === "zh" ? "zh-AU" : "en-AU", {
    style: "percent",
    maximumFractionDigits: 2,
  }).format(discountRate);
}

function ProductSearchRow({
  disabled = false,
  item,
  locale,
  onAdd,
  resolveProductImage,
  t,
}: Readonly<{
  disabled?: boolean;
  item: SalesProductSearchItem;
  locale: SalesLocale;
  onAdd(): void;
  resolveProductImage?: (input: {
    productCode: string;
    lookupCode: string;
  }) => Promise<string | null>;
  t(
    key: SalesCopyKey,
    values?: Readonly<Record<string, string | number>>,
  ): string;
}>) {
  usePosThemeVersion();
  const [imageUri, setImageUri] = useState<string | null | undefined>();
  useEffect(() => {
    setImageUri(undefined);
    if (!resolveProductImage) return;
    let active = true;
    void resolveProductImage({
      productCode: item.productCode,
      lookupCode: item.lookupCode,
    })
      .then((resolved) => {
        if (active) setImageUri(resolved?.trim() || null);
      })
      .catch(() => {
        if (active) setImageUri(null);
      });
    return () => {
      active = false;
    };
  }, [item.lookupCode, item.productCode, resolveProductImage]);

  const itemNumber = item.itemNumber?.trim() || "—";
  const barcode = item.barcode?.trim() || item.lookupCode;
  const discountRate = formatCatalogDiscountRate(item.discountRate, locale);
  return (
    <View style={styles.productRow}>
      <View style={styles.productRowMain}>
        <CartProductThumbnail
          accessibilityLabel={t("cart.productImage", {
            product: item.displayName,
          })}
          imageUri={imageUri}
          placeholderLabel={t("cart.imagePlaceholder")}
          testID={`sales-product-${item.productCode}-image`}
        />
        <View style={styles.productIdentity}>
          <Text numberOfLines={2} style={styles.productName}>
            {item.displayName}
          </Text>
          <Text numberOfLines={1} style={styles.productCode}>
            {formatCatalogField(t("catalog.itemNumber"), itemNumber, locale)}
          </Text>
          <Text numberOfLines={1} style={styles.productCode}>
            {formatCatalogField(t("catalog.barcode"), barcode, locale)}
          </Text>
        </View>
      </View>
      <View style={styles.productRowFooter}>
        <View style={styles.productPricing}>
          <Text style={styles.productPrice}>
            {formatCatalogField(
              t("catalog.retailPrice"),
              formatAud(item.unitPriceCents, locale),
              locale,
            )}
          </Text>
          <Text style={styles.productDiscount}>
            {formatCatalogField(
              t("catalog.discount"),
              discountRate ?? t("catalog.noDiscount"),
              locale,
            )}
          </Text>
        </View>
        <ActionButton
          disabled={disabled}
          label={t("catalog.add")}
          onPress={onAdd}
          testID={`sales-product-${item.productCode}-add`}
          tone="secondary"
        />
      </View>
    </View>
  );
}

function priceSourceCopyKey(
  priceSource: SalesLookupCandidate["priceSource"],
): SalesCopyKey {
  switch (priceSource) {
    case 1:
      return "priceSource.1";
    case 2:
      return "priceSource.2";
    case 3:
      return "priceSource.3";
    case 4:
      return "priceSource.4";
    case 0:
    default:
      return "priceSource.0";
  }
}

/** 一码多商品候选行：整行即选择按钮，同码商品按名称、货号、价格与价格来源区分。 */
function LookupCandidateRow({
  disabled = false,
  item,
  locale,
  onChoose,
  resolveProductImage,
  t,
}: Readonly<{
  disabled?: boolean;
  item: SalesLookupCandidate;
  locale: SalesLocale;
  onChoose(): void;
  resolveProductImage?: (input: {
    productCode: string;
    lookupCode: string;
  }) => Promise<string | null>;
  t(
    key: SalesCopyKey,
    values?: Readonly<Record<string, string | number>>,
  ): string;
}>) {
  usePosThemeVersion();
  const [imageUri, setImageUri] = useState<string | null | undefined>();
  useEffect(() => {
    setImageUri(undefined);
    if (!resolveProductImage) return;
    let active = true;
    void resolveProductImage({
      productCode: item.productCode,
      lookupCode: item.lookupCode,
    })
      .then((resolved) => {
        if (active) setImageUri(resolved?.trim() || null);
      })
      .catch(() => {
        if (active) setImageUri(null);
      });
    return () => {
      active = false;
    };
  }, [item.lookupCode, item.productCode, resolveProductImage]);

  const itemNumber = item.itemNumber?.trim() || "—";
  const price = formatAud(item.unitPriceCents, locale);
  const discountRate = formatCatalogDiscountRate(item.discountRate, locale);
  return (
    <PosPressable
      accessibilityLabel={t("lookupSelection.chooseProduct", {
        product: item.displayName,
        price,
      })}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onChoose}
      style={({ pressed }) => [
        styles.lookupCandidateRow,
        disabled && styles.actionButtonDisabled,
        pressed && !disabled && styles.actionButtonPressed,
      ]}
      testID={`sales-lookup-candidate-${item.productCode}`}
    >
      <CartProductThumbnail
        accessibilityLabel={t("cart.productImage", {
          product: item.displayName,
        })}
        imageUri={imageUri}
        placeholderLabel={t("cart.imagePlaceholder")}
        testID={`sales-lookup-candidate-${item.productCode}-image`}
      />
      <View style={styles.productIdentity}>
        <Text numberOfLines={2} style={styles.productName}>
          {item.displayName}
        </Text>
        <Text numberOfLines={1} style={styles.productCode}>
          {formatCatalogField(t("catalog.itemNumber"), itemNumber, locale)}
        </Text>
        <Text numberOfLines={1} style={styles.productCode}>
          {formatCatalogField(
            t("lookupSelection.lookupCode"),
            item.lookupCode,
            locale,
          )}
        </Text>
        <View style={styles.lookupCandidateTags}>
          <Text
            numberOfLines={1}
            style={styles.lookupCandidateSource}
            testID={`sales-lookup-candidate-${item.productCode}-source`}
          >
            {t(priceSourceCopyKey(item.priceSource))}
          </Text>
          {discountRate ? (
            <Text numberOfLines={1} style={styles.productDiscount}>
              {formatCatalogField(t("catalog.discount"), discountRate, locale)}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.lookupCandidatePricing}>
        <Text
          style={styles.lookupCandidatePrice}
          testID={`sales-lookup-candidate-${item.productCode}-price`}
        >
          {price}
        </Text>
        <Text style={styles.lookupCandidateChoose}>
          {t("lookupSelection.choose")}
        </Text>
      </View>
    </PosPressable>
  );
}

type CartLineRowProps = Readonly<{
  disabled: boolean;
  index: number;
  isSelected: boolean;
  item: CartLine;
  locale: SalesLocale;
  onDecrease(lineId: string): void;
  onIncrease(lineId: string): void;
  onRemove(lineId: string): void;
  onSelect(lineId: string): void;
  resolveProductDetails?: (input: {
    productCode: string;
    lookupCode: string;
  }) => Promise<SalesCartProductDetails | null>;
  resolveProductImage?: (input: {
    productCode: string;
    lookupCode: string;
  }) => Promise<string | null>;
  resolveSetSale?: (line: CatalogSetCodeKey) => Promise<SetSaleMark | null>;
  /** 是否画商品缩略图；紧凑三栏不画。 */
  showThumbnail: boolean;
  /** 放大版商品行（安卓宽屏档）：序号做缩略图角标，字号整体放大。 */
  large: boolean;
  t(
    key: SalesCopyKey,
    values?: Readonly<Record<string, string | number>>,
  ): string;
}>;

const CartLineRow = memo(function CartLineRow({
  disabled,
  index,
  isSelected,
  item,
  locale,
  onDecrease,
  onIncrease,
  onRemove,
  onSelect,
  resolveProductDetails,
  resolveProductImage,
  resolveSetSale,
  showThumbnail,
  large,
  t,
}: CartLineRowProps) {
  usePosThemeVersion();
  const { fontScale } = useWindowDimensions();
  const [imageUri, setImageUri] = useState<string | null | undefined>();
  const [resolvedBarcode, setResolvedBarcode] = useState<
    string | null | undefined
  >();
  const [removeActionVisible, setRemoveActionVisible] = useState(false);
  const swipeOffset = useRef(new Animated.Value(0)).current;
  const swipeStartOffsetRef = useRef(0);
  const removeActionVisibleRef = useRef(false);

  const settleSwipe = useCallback(
    (visible: boolean): void => {
      removeActionVisibleRef.current = visible;
      setRemoveActionVisible(visible);
      Animated.spring(swipeOffset, {
        bounciness: 0,
        speed: 24,
        toValue: visible ? -CART_LINE_REMOVE_ACTION_WIDTH : 0,
        useNativeDriver: true,
      }).start();
    },
    [swipeOffset],
  );

  const removeLine = useCallback((): void => {
    settleSwipe(false);
    onRemove(item.lineId);
  }, [item.lineId, onRemove, settleSwipe]);

  const swipeResponder = useMemo(() => {
    const shouldBeginSwipe = (dx: number, dy: number): boolean =>
      !disabled &&
      Math.abs(dx) >= CART_LINE_SWIPE_ACTIVATION_DISTANCE &&
      Math.abs(dx) > Math.abs(dy) &&
      (dx < 0 || removeActionVisibleRef.current);

    return PanResponder.create({
      onMoveShouldSetPanResponder: (_event, gestureState) =>
        shouldBeginSwipe(gestureState.dx, gestureState.dy),
      onMoveShouldSetPanResponderCapture: (_event, gestureState) =>
        shouldBeginSwipe(gestureState.dx, gestureState.dy),
      onPanResponderGrant: () => {
        swipeOffset.stopAnimation();
        swipeStartOffsetRef.current = removeActionVisibleRef.current
          ? -CART_LINE_REMOVE_ACTION_WIDTH
          : 0;
      },
      onPanResponderMove: (_event, gestureState) => {
        const nextOffset = Math.max(
          -CART_LINE_REMOVE_ACTION_WIDTH,
          Math.min(0, swipeStartOffsetRef.current + gestureState.dx),
        );
        swipeOffset.setValue(nextOffset);
      },
      onPanResponderRelease: (_event, gestureState) => {
        const projectedOffset =
          swipeStartOffsetRef.current +
          gestureState.dx +
          gestureState.vx * 24;
        settleSwipe(
          projectedOffset <= -CART_LINE_REMOVE_ACTION_WIDTH / 2,
        );
      },
      onPanResponderTerminate: () => {
        settleSwipe(removeActionVisibleRef.current);
      },
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
    });
  }, [disabled, settleSwipe, swipeOffset]);

  useEffect(() => {
    if (disabled && removeActionVisibleRef.current) settleSwipe(false);
  }, [disabled, settleSwipe]);

  useEffect(() => {
    setImageUri(undefined);
    setResolvedBarcode(undefined);
    if (!resolveProductDetails && !resolveProductImage) return;
    let active = true;
    const identity = {
      productCode: item.productCode,
      lookupCode: item.lookupCode,
    };
    const pendingDetails = resolveProductDetails
      ? resolveProductDetails(identity)
      : resolveProductImage!(identity).then((resolvedImageUri) => ({
          barcode: null,
          imageUri: resolvedImageUri,
        }));
    void pendingDetails
      .then((resolved) => {
        if (!active) return;
        setImageUri(resolved?.imageUri?.trim() || null);
        setResolvedBarcode(resolved?.barcode?.trim() || null);
      })
      .catch(() => {
        if (!active) return;
        setImageUri(null);
        setResolvedBarcode(null);
      });
    return () => {
      active = false;
    };
  }, [
    item.lookupCode,
    item.productCode,
    resolveProductDetails,
    resolveProductImage,
  ]);

  const itemNumber = item.itemNumber?.trim() || "—";
  const fallbackLookupCode = item.lookupCode.trim() || "—";
  const barcode =
    resolveProductDetails && resolvedBarcode === undefined
      ? "—"
      : resolvedBarcode || fallbackLookupCode;

  return (
    <View style={styles.cartLineSwipeContainer}>
      <View
        accessibilityElementsHidden={!removeActionVisible}
        importantForAccessibility={
          removeActionVisible ? "auto" : "no-hide-descendants"
        }
        style={styles.cartLineRemoveAction}
        testID={`sales-line-${item.lineId}-remove-action`}
      >
        <ActionButton
          disabled={disabled}
          label={t("cart.remove")}
          onPress={removeLine}
          style={styles.cartLineRemoveButton}
          testID={`sales-line-${item.lineId}-remove`}
          tone="danger"
        />
      </View>
      {/*
        pointerEvents="box-none"：这层手势壳铺满整行，向左滑开后右侧 96 宽的区域是空的，
        露出的「删除」按钮在它下面。壳自己要是接触摸（默认 auto），点「删除」会被它截走，
        真机上就点不了；box-none 让壳只在子视图（滑动面）上触发手势，空白处的触摸交给下面的按钮。
      */}
      <PosPanResponderView
        panHandlers={swipeResponder.panHandlers}
        pointerEvents="box-none"
        testID={`sales-line-${item.lineId}-swipe-surface`}
      >
        <Animated.View
          style={[
            styles.cartLineSwipeSurface,
            { transform: [{ translateX: swipeOffset }] },
          ]}
        >
          <PosPressable
            accessibilityActions={[
              { label: t("cart.remove"), name: "delete" },
            ]}
            accessibilityHint={t("cart.editHint")}
            accessibilityRole="button"
            accessibilityState={{ selected: isSelected }}
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === "delete" && !disabled) {
                removeLine();
              }
            }}
            onPress={() => {
              if (removeActionVisibleRef.current) {
                settleSwipe(false);
                return;
              }
              // 点商品行 = 选中；数量 / 单价 / 折扣在右栏常驻编辑区修改。
              onSelect(item.lineId);
            }}
            sound="navigate"
            style={({ pressed }) => [
              styles.cartLine,
              large && styles.cartLineLarge,
              item.actualAmount.cents < 0 && styles.cartLineNegative,
              item.actualAmount.cents === 0 && styles.cartLineZero,
              isSelected && styles.cartLineSelected,
              pressed && styles.cartLinePressed,
            ]}
            testID={`sales-line-${item.lineId}`}
          >
            {large && showThumbnail ? null : (
              <Text
                accessibilityLabel={t("cart.lineNumber", {
                  number: index + 1,
                })}
                style={styles.cartLineNumber}
                testID={`sales-line-${item.lineId}-line-number`}
              >
                {index + 1}
              </Text>
            )}
            {showThumbnail ? (
              <View>
                <CartProductThumbnail
                  accessibilityLabel={t("cart.productImage", {
                    product: item.displayName,
                  })}
                  imageUri={imageUri}
                  large={large}
                  placeholderLabel={t("cart.imagePlaceholder")}
                  testID={`sales-line-${item.lineId}-image`}
                />
                {large ? (
                  // 角标画在缩略图外层：缩略图框要裁切图片（overflow hidden），放里面会被切掉一角。
                  <View
                    style={[
                      styles.cartLineBadge,
                      isSelected && styles.cartLineBadgeSelected,
                    ]}
                  >
                    <Text
                      accessibilityLabel={t("cart.lineNumber", {
                        number: index + 1,
                      })}
                      style={styles.cartLineBadgeText}
                      testID={`sales-line-${item.lineId}-line-number`}
                    >
                      {index + 1}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : null}
            <View style={styles.cartLineIdentity}>
              <View style={styles.cartLineNameRow}>
                {isClearanceCartLine(item) ? (
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.cartLineClearanceTag,
                      large && styles.cartLineClearanceTagLarge,
                    ]}
                    testID={`sales-line-${item.lineId}-clearance-tag`}
                  >
                    {t("cart.clearanceTag")}
                  </Text>
                ) : null}
                <Text
                  numberOfLines={2}
                  style={[
                    styles.cartLineName,
                    large && styles.cartLineNameLarge,
                  ]}
                >
                  {item.displayName}
                </Text>
              </View>
              {resolveSetSale ? (
                <CartLineSetSale
                  large={large}
                  line={item}
                  locale={locale}
                  resolve={resolveSetSale}
                  testID={`sales-line-${item.lineId}-set-sale`}
                />
              ) : null}
              <Text
                numberOfLines={large ? 1 : 2}
                style={[styles.cartLineCode, large && styles.cartLineCodeLarge]}
                testID={`sales-line-${item.lineId}-identifiers`}
              >
                {`${formatCatalogField(t("catalog.itemNumber"), itemNumber, locale)} · ${formatCatalogField(t("catalog.barcode"), barcode, locale)}`}
              </Text>
              <Text
                style={[
                  styles.cartLineUnitPrice,
                  large && styles.cartLineUnitPriceLarge,
                ]}
              >
                {formatAud(item.unitPrice.cents, locale)}
                {item.discount.cents > 0 ? (
                  <Text
                    style={styles.discountAmountText}
                    testID={`sales-line-${item.lineId}-discount-amount`}
                  >
                    {`  −${formatAud(item.discount.cents, locale)}`}
                  </Text>
                ) : null}
              </Text>
            </View>
            {/*
              加减区整列（含按钮之间、数量上、按钮上下的空白）都接住点击但什么也不做：
              整行点一下就开编辑弹窗，点偏一点（−/＋ 旁边）不能再落到行上。
            */}
            <PosPressable
              accessible={false}
              onPress={ignoreLineControlsPress}
              sound={false}
              style={styles.lineControls}
              testID={`sales-line-${item.lineId}-controls`}
            >
              <ActionButton
                accessibilityLabel={t("cart.decrease")}
                disabled={disabled}
                label="−"
                onPress={() => onDecrease(item.lineId)}
                size="small"
                style={[
                  styles.lineStepButton,
                  large && styles.lineStepButtonLarge,
                ]}
                testID={`sales-line-${item.lineId}-decrease`}
                tone="secondary"
              />
              <View
                accessibilityLabel={`${t("cart.quantity")}: ${item.quantity}`}
                style={[styles.quantityValue, large && styles.quantityValueLarge]}
              >
                <Text
                  style={[styles.quantityText, large && styles.quantityTextLarge]}
                >
                  {item.quantity}
                </Text>
              </View>
              <ActionButton
                accessibilityLabel={t("cart.increase")}
                disabled={disabled}
                label="+"
                onPress={() => onIncrease(item.lineId)}
                size="small"
                style={[
                  styles.lineStepButton,
                  large && styles.lineStepButtonLarge,
                ]}
                testID={`sales-line-${item.lineId}-increase`}
                tone="secondary"
              />
            </PosPressable>
            {large ? (
              // 放大版按固定列宽挑字号（安卓 adjustsFontSizeToFit 会缩过头）。
              <Text
                maxFontSizeMultiplier={CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER}
                numberOfLines={1}
                style={[
                  styles.cartLineTotal,
                  styles.cartLineTotalLarge,
                  {
                    fontSize: pickCartLineTotalFontSize(
                      formatAud(item.actualAmount.cents, locale),
                      CART_LINE_TOTAL_LARGE_WIDTH,
                      fontScale,
                    ),
                  },
                ]}
                testID={`sales-line-${item.lineId}-total`}
              >
                {formatAud(item.actualAmount.cents, locale)}
              </Text>
            ) : (
              <Text
                adjustsFontSizeToFit
                minimumFontScale={0.7}
                numberOfLines={1}
                style={styles.cartLineTotal}
                testID={`sales-line-${item.lineId}-total`}
              >
                {formatAud(item.actualAmount.cents, locale)}
              </Text>
            )}
          </PosPressable>
        </Animated.View>
      </PosPanResponderView>
    </View>
  );
}, cartLineRowPropsEqual);

/** 加减区空白处的点击：有意什么都不做，只是不让它冒泡成「点整行 → 打开编辑弹窗」。 */
function ignoreLineControlsPress(): void {}

function cartLineRowPropsEqual(
  previous: CartLineRowProps,
  next: CartLineRowProps,
): boolean {
  const before = previous.item;
  const after = next.item;
  return (
    previous.disabled === next.disabled &&
    previous.index === next.index &&
    previous.isSelected === next.isSelected &&
    previous.locale === next.locale &&
    previous.onDecrease === next.onDecrease &&
    previous.onIncrease === next.onIncrease &&
    previous.onRemove === next.onRemove &&
    previous.onSelect === next.onSelect &&
    previous.resolveProductDetails === next.resolveProductDetails &&
    previous.resolveProductImage === next.resolveProductImage &&
    previous.resolveSetSale === next.resolveSetSale &&
    previous.showThumbnail === next.showThumbnail &&
    previous.large === next.large &&
    previous.t === next.t &&
    before.lineId === after.lineId &&
    before.productCode === after.productCode &&
    before.itemNumber === after.itemNumber &&
    before.lookupCode === after.lookupCode &&
    before.displayName === after.displayName &&
    before.quantity === after.quantity &&
    before.unitPrice.cents === after.unitPrice.cents &&
    before.discount.cents === after.discount.cents &&
    before.actualAmount.cents === after.actualAmount.cents &&
    before.priceSource === after.priceSource &&
    // 价格来源变成（或不再是）清仓价时，标记要跟着出现或消失。
    isClearanceCartLine(before) === isClearanceCartLine(after)
  );
}

function CartProductThumbnail({
  accessibilityLabel,
  imageUri,
  large = false,
  placeholderLabel,
  testID,
}: Readonly<{
  accessibilityLabel: string;
  imageUri: string | null | undefined;
  large?: boolean;
  placeholderLabel: string;
  testID: string;
}>) {
  usePosThemeVersion();
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const showImage = Boolean(imageUri) && failedUri !== imageUri;
  return (
    <View
      accessible
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.cartProductImageFrame,
        large && styles.cartProductImageFrameLarge,
      ]}
      testID={testID}
    >
      {showImage ? (
        <Image
          accessible={false}
          onError={() => setFailedUri(imageUri ?? null)}
          resizeMode="contain"
          source={{ uri: imageUri as string }}
          style={styles.cartProductImage}
          testID={`${testID}-content`}
        />
      ) : (
        <Text
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.cartProductImagePlaceholder}
        >
          {placeholderLabel}
        </Text>
      )}
    </View>
  );
}

function NumericValueDisplay({
  accessibilityLabel,
  currencyPrefix,
  placeholder,
  testID,
  value,
}: NumericValueDisplayProps) {
  usePosThemeVersion();
  const displayValue = value || placeholder;
  return (
    <View
      accessible
      accessibilityLabel={accessibilityLabel}
      accessibilityLiveRegion="polite"
      accessibilityValue={{ text: displayValue }}
      style={styles.numericValueDisplay}
      testID={testID}
    >
      {currencyPrefix ? (
        <Text style={styles.numericValuePrefix}>{currencyPrefix}</Text>
      ) : null}
      <Text
        adjustsFontSizeToFit
        minimumFontScale={0.65}
        numberOfLines={1}
        style={[
          styles.numericValueText,
          value.length === 0 && styles.numericValuePlaceholder,
        ]}
      >
        {displayValue}
      </Text>
    </View>
  );
}


/** 不传 onDismiss 即为常驻横幅（反映终端状态，不能手动关掉）。 */
function ErrorBanner({
  dismissLabel,
  message,
  onDismiss,
}: Readonly<{
  dismissLabel?: string;
  message: string;
  onDismiss?: () => void;
}>) {
  usePosThemeVersion();
  return (
    <View
      accessibilityRole="alert"
      style={[styles.errorBanner, !onDismiss && styles.errorBannerPersistent]}
    >
      <Text style={styles.errorBannerText}>{message}</Text>
      {onDismiss ? (
        <PosPressable
          accessibilityLabel={dismissLabel}
          accessibilityRole="button"
          hitSlop={8}
          onPress={onDismiss}
          sound="navigate"
          style={styles.errorDismiss}
        >
          <Text style={styles.errorDismissText}>×</Text>
        </PosPressable>
      ) : null}
    </View>
  );
}

/**
 * 待选弹窗操作：「稍后选择」收起继续扫码；「放弃此项」须再点一次确认
 * （对齐 WPF），确认态由父级按条目 key 重置。
 */
function LookupSelectionActions({
  disabled,
  onAbandon,
  onLater,
  t,
}: Readonly<{
  disabled: boolean;
  onAbandon: () => void;
  onLater: () => void;
  t(
    key: SalesCopyKey,
    values?: Readonly<Record<string, string | number>>,
  ): string;
}>) {
  usePosThemeVersion();
  const [confirmingAbandon, setConfirmingAbandon] = useState(false);
  return (
    <View style={styles.lookupSelectionActions}>
      <ActionButton
        disabled={disabled}
        label={t("lookupSelection.later")}
        onPress={() => {
          setConfirmingAbandon(false);
          onLater();
        }}
        sound="navigate"
        testID="sales-lookup-selection-later"
        tone="quiet"
      />
      <ActionButton
        disabled={disabled}
        label={t(
          confirmingAbandon
            ? "lookupSelection.confirmAbandon"
            : "lookupSelection.cancel",
        )}
        onPress={() => {
          if (!confirmingAbandon) {
            setConfirmingAbandon(true);
            return;
          }
          setConfirmingAbandon(false);
          onAbandon();
        }}
        testID="sales-lookup-selection-cancel"
        tone={confirmingAbandon ? "danger" : "secondary"}
      />
    </View>
  );
}

/** 收银页内的按钮：尺寸与配色走通用 PosButton，保留「危险操作用警示音」的约定。 */
function ActionButton({
  accessibilityLabel,
  disabled = false,
  icon,
  label,
  onPress,
  renderLabel,
  size = "medium",
  sound,
  style,
  testID,
  tone = "primary",
}: ActionButtonProps) {
  return (
    <PosButton
      {...(accessibilityLabel ? { accessibilityLabel } : {})}
      disabled={disabled}
      {...(icon ? { icon } : {})}
      label={label}
      onPress={onPress}
      {...(renderLabel ? { renderLabel } : {})}
      size={size}
      sound={sound ?? (tone === "danger" ? "danger" : "tap")}
      style={style}
      {...(testID ? { testID } : {})}
      tone={tone}
    />
  );
}

/**
 * 支付键里的两行文字：动作一行（可折两行）、金额单独一行。
 * 金额字号按文字区实测宽度和系统字号挑，原因见 checkout-button-font.ts。
 */
function CheckoutButtonLabel({
  action,
  amount,
  color,
  fontOptions,
  longAction,
}: Readonly<{
  action: string;
  amount: string;
  color: string;
  fontOptions: CheckoutTotalFontOptions;
  /** 动作文字明显更长（0 元订单）：用小一号，否则窄档会折出孤字或截成「…」。 */
  longAction: boolean;
}>) {
  usePosThemeVersion();
  // 文字区占满按钮剩余宽度（flex: 1），列宽与挑出的字号无关，不会来回抖。
  const [width, setWidth] = useState<number | null>(null);
  return (
    <View
      onLayout={(event) => {
        const next = Math.floor(event.nativeEvent.layout.width);
        setWidth((current) => (current === next ? current : next));
      }}
      style={styles.checkoutButtonLabel}
      testID="sales-checkout-button-label"
    >
      <Text
        maxFontSizeMultiplier={CHECKOUT_BUTTON_ACTION_MAX_FONT_SIZE_MULTIPLIER}
        numberOfLines={2}
        style={[
          styles.checkoutButtonText,
          longAction && styles.checkoutButtonLongAction,
          { color },
        ]}
      >
        {action}
      </Text>
      <Text
        maxFontSizeMultiplier={CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER}
        numberOfLines={1}
        style={[
          styles.checkoutButtonText,
          styles.checkoutButtonAmount,
          {
            color,
            fontSize: pickCheckoutButtonAmountFontSize(
              amount,
              width,
              fontOptions,
            ),
          },
        ]}
        testID="sales-checkout-button-amount"
      >
        {amount}
      </Text>
    </View>
  );
}

/**
 * quiet：窄屏一横排里打印、开箱、钱箱这类辅助操作用浅底；info：特殊商品用信息色。
 * 以下只用于宽屏最右栏：cash 开箱 / 钱箱浅绿底；warn 支付恢复中心浅黄底；danger 锁屏浅红底。
 */
type FunctionTileTone = "default" | "quiet" | "info" | "cash" | "warn" | "danger";

type FunctionTileProps = Readonly<{
  disabled: boolean;
  icon: PosIconName;
  label: string;
  onPress(): void;
  /** 宽屏三栏时放在最右栏的 2 列网格里：图标放进方块、文字放大，高度跟随所在行。 */
  grid?: boolean;
  /** 网格里文字下方的灰色小字（「钱箱」的用途、「更多」里收了哪些入口），同时作读屏提示。 */
  hint?: string;
  /** 为 false 时 hint 只作读屏提示、不画灰色小字（「更多」键）。 */
  hintVisible?: boolean;
  sound?: "tap" | "navigate";
  testID: string;
  tone?: FunctionTileTone;
  /** 网格里占满整行、图标在左文字在右（锁屏）；行高与上面的功能键相同，图标方块同尺寸、文字 17。 */
  wide?: boolean;
  /** iPad 第三栏的窄网格尺寸（图标缩小、文字 13pt、不画提示小字）；只对网格键生效，null 为默认尺寸。 */
  narrow?: RailTileSizing | null;
  /** 窄网格键文字最多几行；中文固定 1 行（RN 中文任意处可折行，会拆开词语），英文可到 2 行。 */
  labelLines?: number;
  /** 右上角的未结数量角标（「恢复中心」）；0 / 缺省不画。 */
  badge?: number;
}>;

/** 交易功能小按钮：图标在上、文字在下，一排均分宽度，高度跟随所在行。 */
function FunctionTile({
  disabled,
  icon,
  label,
  labelLines = 1,
  narrow = null,
  onPress,
  grid = false,
  hint,
  hintVisible = true,
  sound = "tap",
  testID,
  tone = "default",
  wide = false,
  badge,
}: FunctionTileProps) {
  // 窄网格键（iPad 第三栏）：图标缩小、文字 13pt、不画灰色提示小字；锁屏整行键不套用。
  const narrowGrid = grid && !wide ? narrow : null;
  const showHint =
    grid && hintVisible && Boolean(hint) && !wide && narrowGrid === null;
  usePosThemeVersion();
  const inkColor = disabled
    ? posColors.disabledInk
    : tone === "info"
      ? posColors.blue
      : tone === "warn"
        ? posColors.yellowInk
        : tone === "danger"
          ? posColors.red
          : posColors.ink;
  // 浅绿底的键只把图标染成绿色，文字保持正文色，读起来不刺眼。
  const iconColor = !disabled && tone === "cash" ? posColors.green : inkColor;
  const toned = tone !== "default" && tone !== "quiet";
  return (
    <PosPressable
      {...(grid && hint ? { accessibilityHint: hint } : {})}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      sound={sound}
      style={({ pressed }) => [
        styles.functionTile,
        grid && styles.functionTileGridItem,
        narrowGrid !== null && styles.functionTileNarrow,
        grid && wide && styles.functionTileWide,
        tone === "quiet" && styles.functionTileQuiet,
        tone === "info" && styles.functionTileInfo,
        tone === "cash" && styles.functionTileCash,
        tone === "warn" && styles.functionTileWarn,
        tone === "danger" && styles.functionTileDanger,
        disabled && styles.actionButtonDisabled,
        pressed && !disabled && styles.actionButtonPressed,
      ]}
      testID={testID}
    >
      {grid ? (
        <View
          style={[
            styles.functionTileIconBox,
            narrowGrid !== null && {
              height: narrowGrid.iconBoxSize,
              width: narrowGrid.iconBoxSize,
            },
            toned && !disabled && styles.functionTileIconBoxToned,
          ]}
        >
          <MaterialCommunityIcons
            accessible={false}
            color={iconColor}
            name={icon}
            size={narrowGrid?.iconSize ?? 24}
          />
        </View>
      ) : (
        <MaterialCommunityIcons
          accessible={false}
          color={iconColor}
          name={icon}
          size={21}
        />
      )}
      <Text
        adjustsFontSizeToFit
        minimumFontScale={0.75}
        numberOfLines={grid && !wide ? labelLines : 1}
        style={[
          styles.functionTileLabel,
          grid && styles.functionTileGridLabel,
          narrowGrid !== null && styles.functionTileNarrowLabel,
          grid && wide && styles.functionTileWideLabel,
          { color: inkColor },
        ]}
      >
        {label}
      </Text>
      {showHint ? (
        <Text numberOfLines={1} style={styles.functionTileHint}>
          {hint}
        </Text>
      ) : null}
      {badge ? (
        <View
          pointerEvents="none"
          style={styles.functionTileBadge}
          testID={`${testID}-badge`}
        >
          <Text style={styles.functionTileBadgeText}>
            {badge > 99 ? "99+" : badge}
          </Text>
        </View>
      ) : null}
    </PosPressable>
  );
}

/** 去掉不显示的键（没有权限或本机没开的入口是 null），后面的键顺次补位。 */
function compactTiles(
  tiles: readonly (ReactElement | null)[],
): ReactElement[] {
  return tiles.filter((tile): tile is ReactElement => tile !== null);
}

/**
 * 宽屏最右栏的一组功能键：两个一行，每行等高、平分这一组的高度；
 * 组的 flexGrow 等于行数（含 footer 那一行），两组的行因此一样高。
 * footer 是占满整行的键（锁屏），作为本组最后一行和其他行一样高，不再是矮一截的固定高度。
 */
function FunctionRailGroup({
  footer = null,
  testID,
  tiles,
}: Readonly<{
  footer?: ReactElement | null;
  testID: string;
  tiles: readonly ReactElement[];
}>) {
  const rows: ReactElement[][] = [];
  for (let index = 0; index < tiles.length; index += 2) {
    rows.push(tiles.slice(index, index + 2));
  }
  const rowCount = rows.length + (footer ? 1 : 0);
  if (rowCount === 0) return null;
  return (
    <View
      style={[styles.functionRailGroup, { flexGrow: rowCount }]}
      testID={testID}
    >
      {rows.map((row, rowIndex) => (
        <View key={rowIndex} style={styles.functionRailRow}>
          {row}
          {/* 奇数个键时最后一行补一个空位，保持两列对齐。 */}
          {row.length === 1 ? <View style={styles.functionRailSpacer} /> : null}
        </View>
      ))}
      {footer ? <View style={styles.functionRailRow}>{footer}</View> : null}
    </View>
  );
}

type KeypadKeyTone =
  "digit" | "quiet" | "clear" | "action" | "actionOrder" | "openItem";

type KeypadKeyProps = Readonly<{
  accessibilityLabel?: string;
  disabled: boolean;
  icon?: PosIconName;
  label: string;
  onPress(): void;
  sound?: "key" | "tap" | "navigate" | "danger";
  /** 动作键下方的小字（「单行」/「整单」）。 */
  sublabel?: string;
  testID: string;
  tone: KeypadKeyTone;
  /** 「无码商品」右侧的金额小字。 */
  trailing?: string | null;
  /** 量出键盘宽度后的显式宽度；未量出前按 flex 均分。 */
  width?: number | null;
}>;

/** 右栏键盘的一个键：高度由所在行决定，宽度按列均分（「无码商品」横跨两格）。 */
function KeypadKey({
  accessibilityLabel,
  disabled,
  icon,
  label,
  onPress,
  sound,
  sublabel,
  testID,
  tone,
  trailing,
  width,
}: KeypadKeyProps) {
  usePosThemeVersion();
  const isAction = tone === "action" || tone === "actionOrder";
  return (
    <PosPressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      sound={
        sound ??
        (tone === "clear"
          ? "danger"
          : tone === "digit" || tone === "quiet"
            ? "key"
            : "tap")
      }
      style={({ pressed }) => [
        styles.keypadKey,
        tone === "quiet" && styles.keypadKeyQuiet,
        tone === "clear" && styles.keypadKeyClear,
        isAction && styles.keypadKeyAction,
        tone === "actionOrder" && styles.keypadKeyActionOrder,
        tone === "openItem" && styles.keypadKeyOpenItem,
        // 显式宽度用 width + flexBasis "auto"：数字形式的 flexBasis 会被 keypadKey 的 flexBasis 0 吃掉（实测只剩 minWidth）。
        typeof width === "number" && {
          flexBasis: "auto",
          flexGrow: 0,
          flexShrink: 0,
          width,
        },
        disabled && styles.keypadKeyDisabled,
        pressed && !disabled && styles.actionButtonPressed,
      ]}
      testID={testID}
    >
      {/* 图标 + 文字同一行；有金额（trailing）时金额另起一行，长金额不会把按钮撑出去。 */}
      <View style={styles.keypadKeyLabelRow}>
        {icon ? (
          <MaterialCommunityIcons
            accessible={false}
            color={posColors.yellowInk}
            name={icon}
            size={22}
          />
        ) : null}
        <Text
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          numberOfLines={1}
          style={[
            styles.keypadKeyText,
            styles.keypadKeyShrinkText,
            tone === "quiet" && styles.keypadKeyQuietText,
            tone === "clear" && styles.keypadKeyClearText,
            isAction && styles.keypadKeyActionText,
            tone === "actionOrder" && styles.keypadKeyActionOrderText,
            tone === "openItem" && styles.keypadKeyOpenItemText,
          ]}
        >
          {label}
        </Text>
      </View>
      {sublabel ? (
        <Text
          style={[
            styles.keypadKeySublabel,
            tone === "actionOrder" && styles.keypadKeyActionOrderText,
          ]}
        >
          {sublabel}
        </Text>
      ) : null}
      {trailing ? (
        <Text
          adjustsFontSizeToFit
          minimumFontScale={0.6}
          numberOfLines={1}
          style={[styles.keypadKeyTrailing, styles.keypadKeyShrinkText]}
          testID={`${testID}-trailing`}
        >
          {trailing}
        </Text>
      ) : null}
    </PosPressable>
  );
}

type SearchRowIconKeyProps = Readonly<{
  accessibilityLabel: string;
  /** 开关键（连续扫码）的当前值文案。 */
  accessibilityValue?: string;
  /** 传了即为开关键：true 时 accent 底色。 */
  checked?: boolean;
  disabled: boolean;
  icon: PosIconName;
  label: string;
  onPress(): void;
  size: number;
  testID: string;
}>;

/** 搜索行右侧的方形图标键（相机、连续扫码）：图标在上，小字在下。 */
function SearchRowIconKey({
  accessibilityLabel,
  accessibilityValue,
  checked,
  disabled,
  icon,
  label,
  onPress,
  size,
  testID,
}: SearchRowIconKeyProps) {
  usePosThemeVersion();
  const isSwitch = checked !== undefined;
  const color = disabled
    ? posColors.disabledInk
    : checked
      ? posColors.accent
      : posColors.ink;
  return (
    <PosPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={isSwitch ? "switch" : "button"}
      accessibilityState={
        isSwitch ? { checked, disabled } : { disabled }
      }
      {...(accessibilityValue
        ? { accessibilityValue: { text: accessibilityValue } }
        : {})}
      disabled={disabled}
      onPress={onPress}
      sound="navigate"
      style={({ pressed }) => [
        styles.searchRowKey,
        { height: size, width: size },
        checked && styles.searchRowKeyChecked,
        disabled && styles.actionButtonDisabled,
        pressed && !disabled && styles.actionButtonPressed,
      ]}
      testID={testID}
    >
      <MaterialCommunityIcons
        accessible={false}
        color={color}
        name={icon}
        size={22}
      />
      <Text numberOfLines={1} style={[styles.searchRowKeyLabel, { color }]}>
        {label}
      </Text>
    </PosPressable>
  );
}

type QuickDiscountKeyProps = Readonly<{
  disabled: boolean;
  label: string;
  /** 键名放大倍率上限；不传不限制。 */
  labelMaxFontSizeMultiplier?: number | undefined;
  onPress(): void;
  /** 这一档能减多少钱；「无」与没有基数时不显示。 */
  preview: string | null;
  selected: boolean;
  testID: string;
}>;

function QuickDiscountKey({
  disabled,
  label,
  labelMaxFontSizeMultiplier,
  onPress,
  preview,
  selected,
  testID,
}: QuickDiscountKeyProps) {
  usePosThemeVersion();
  return (
    <PosPressable
      accessibilityLabel={preview ? `${label} ${preview}` : label}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.quickDiscountKey,
        selected && styles.quickDiscountKeySelected,
        disabled && styles.actionButtonDisabled,
        pressed && !disabled && styles.actionButtonPressed,
      ]}
      testID={testID}
    >
      <Text
        maxFontSizeMultiplier={labelMaxFontSizeMultiplier}
        numberOfLines={1}
        style={[
          styles.quickDiscountKeyLabel,
          selected && styles.quickDiscountKeyLabelSelected,
          disabled && styles.actionButtonTextDisabled,
        ]}
      >
        {label}
      </Text>
      {preview ? (
        <Text
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          numberOfLines={1}
          style={[
            styles.quickDiscountKeyPreview,
            selected && styles.quickDiscountKeyPreviewSelected,
          ]}
        >
          {preview}
        </Text>
      ) : null}
    </PosPressable>
  );
}

function CatalogIconButton({
  accessibilityLabel,
  disabled,
  icon,
  iconTestID,
  loading = false,
  onPress,
  testID,
}: Readonly<{
  accessibilityLabel: string;
  disabled: boolean;
  icon: "keyboard-outline" | "magnify";
  iconTestID: string;
  loading?: boolean;
  onPress(): void;
  testID: string;
}>) {
  usePosThemeVersion();
  return (
    <PosPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ busy: loading, disabled }}
      disabled={disabled}
      onPress={onPress}
      sound="navigate"
      style={({ pressed }) => [
        styles.searchIconAction,
        disabled && styles.actionButtonDisabled,
        pressed && !disabled && styles.actionButtonPressed,
      ]}
      testID={testID}
    >
      {loading ? (
        <ActivityIndicator
          color={posColors.ink}
          size="small"
          testID="sales-search-progress"
        />
      ) : (
        <MaterialCommunityIcons
          color={posColors.ink}
          name={icon}
          size={22}
          testID={iconTestID}
        />
      )}
    </PosPressable>
  );
}

function cartLineKeyExtractor(line: CartLine): string {
  return line.lineId;
}

// 错误文案的占位值：单价上限来自共享常量，不在文案里写死。
const ERROR_COPY_VALUES = { max: MAX_MANUAL_UNIT_PRICE_DISPLAY } as const;

function errorCopyKey(errorCode: string): SalesCopyKey {
  switch (errorCode) {
    case "search-required":
      return "error.searchRequired";
    case "search-failed":
      return "error.searchFailed";
    case "product-add-failed":
      return "error.productAddFailed";
    case "open-item-unavailable":
      return "error.openItemUnavailable";
    case "terminal-recovery-required":
      return "error.terminalRecoveryRequired";
    case "authorization-denied":
      return "error.authorizationDenied";
    case "cart-update-failed":
      return "error.cartUpdateFailed";
    case "recalled-cart-clear-required":
      return "error.recalledCartClearRequired";
    case "invalid-quantity":
      return "error.invalidQuantity";
    case "invalid-price":
      return "error.invalidPrice";
    case "price-too-high":
      return "error.priceTooHigh";
    case "invalid-discount":
      return "error.invalidDiscount";
    case "empty-cart":
      return "error.emptyCart";
    case "total-not-payable":
      return "error.totalNotPayable";
    case "zero-price-item":
      return "error.zeroPriceItem";
    case "cash-invalid":
      return "error.cashInvalid";
    case "cash-insufficient":
      return "error.cashInsufficient";
    case "cash-failed":
      return "error.cashFailed";
    case "cart-clear-failed":
      return "error.cartClearFailed";
    case "hold-failed":
      return "error.holdFailed";
    case "lock-failed":
      return "error.lockFailed";
    case "new-transactions-disabled":
      return "error.newTransactionsDisabled";
    case "network-unavailable":
      return "error.networkUnavailable";
    case "lookup-selection-required":
      return "error.lookupSelectionRequired";
    case "lookup-selection-queue-full":
      return "error.lookupSelectionQueueFull";
    case "runtime-unavailable":
    default:
      return "error.runtimeUnavailable";
  }
}

function utilityResultCopyKey(
  action: SalesUtilityAction,
  { kind: result, drawerBlock }: SalesUtilityActionResult,
): SalesCopyKey {
  if (result === "completed") {
    return action === "reprint"
      ? "functions.reprintCompleted"
      : "functions.drawerCompleted";
  }
  if (result === "not-found") {
    if (action === "reprint") return "functions.reprintNotFound";
    if (drawerBlock === "disabled") return "functions.drawerDisabled";
    if (drawerBlock === "printer-missing") {
      return "functions.drawerPrinterMissing";
    }
    return "functions.drawerUnavailable";
  }
  if (result === "denied") {
    return "functions.actionDenied";
  }
  if (result === "unavailable") {
    return action === "reprint"
      ? "functions.reprintUnavailable"
      : "functions.drawerUnavailable";
  }
  if (result === "unknown") {
    return "functions.actionUnknown";
  }
  return action === "reprint"
    ? "functions.reprintFailed"
    : "functions.drawerFailed";
}

function parsePositiveInteger(value: string): number | null {
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) return null;
  const quantity = Number(normalized);
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null;
}

function parsePercentageBasisPoints(value: string): number | null {
  const normalized = value.trim().replace(/%$/, "").trim();
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(2, "0"));
  if (whole > 100 || (whole === 100 && fraction > 0)) return null;
  return whole * 100 + fraction;
}

const styles = createPosStyles((colors) => ({
  // ---- 右栏（不滚动：固定行 + 键盘吃掉剩余高度） ----
  functionPane: {
    flexBasis: 404,
    flexGrow: 0,
    flexShrink: 0,
    maxWidth: 420,
    minHeight: 0,
    minWidth: 340,
  },
  searchHost: {
    flexGrow: 0,
    flexShrink: 0,
  },
  searchHostContent: { flexGrow: 1 },
  searchInputRow: {
    alignItems: "stretch",
    flexDirection: "row",
    gap: 8,
  },
  searchBox: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1.5,
    flex: 1,
    flexDirection: "row",
    gap: 4,
    minWidth: 0,
    paddingHorizontal: 3,
  },
  searchInput: {
    alignSelf: "stretch",
    color: colors.ink,
    flex: 1,
    fontSize: 16,
    fontWeight: "600",
    minWidth: 0,
    paddingHorizontal: 4,
  },
  searchIconAction: {
    alignItems: "center",
    backgroundColor: colors.surfaceAlt,
    borderRadius: 9,
    height: MIN_TOUCH_TARGET,
    justifyContent: "center",
    minHeight: MIN_TOUCH_TARGET,
    minWidth: MIN_TOUCH_TARGET,
    width: MIN_TOUCH_TARGET,
  },
  searchRowKey: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1.5,
    flexShrink: 0,
    gap: 1,
    justifyContent: "center",
  },
  searchRowKeyChecked: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accent,
  },
  searchRowKeyLabel: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.5,
  },
  verifyingIndicator: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 1,
    gap: 4,
    maxWidth: 132,
  },
  verifyingMessage: {
    color: colors.mutedInk,
    flexShrink: 1,
    fontSize: 12,
  },
  catalogUpdatingIndicator: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 1,
    gap: 4,
    maxWidth: 176,
  },
  cameraInlineSlot: {
    flexShrink: 0,
  },
  functionTileRow: {
    flexDirection: "row",
    flexShrink: 0,
    gap: 6,
  },
  functionTile: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1.5,
    flex: 1,
    gap: 2,
    justifyContent: "center",
    minHeight: MIN_TOUCH_TARGET,
    paddingHorizontal: 4,
  },
  // 宽屏三栏的最右栏（v6 设计图）：固定 300 宽，「收银操作」「记录与门店」两组 2 列功能键，
  // 各行等高铺满整栏，底部整行锁屏（12-01 起与功能键同一行高，见 docs/design/pad-rail-lock-row）。
  functionRail: {
    flexBasis: 300,
    flexGrow: 0,
    flexShrink: 0,
    gap: 7,
    minHeight: 0,
  },
  functionRailHeading: {
    color: colors.mutedInk,
    fontSize: 12,
    fontWeight: "700",
    paddingHorizontal: 4,
  },
  functionRailGroup: {
    flexBasis: 0,
    gap: 7,
    minHeight: 0,
  },
  functionRailRow: {
    flex: 1,
    flexDirection: "row",
    gap: 7,
    minHeight: 0,
  },
  functionRailSpacer: { flex: 1 },
  // 考勤二维码格放进网格：跟着行高走，不再按侧栏预留的最小高度。
  // 左右内边距与功能键一致（窄档再套 functionTileNarrow）：Yoga 按 flex: 1 平分前先保底内边距，
  // 内边距不同会让这一格比同行的「更多」窄几 pt。
  functionRailAttendance: {
    flex: 1,
    gap: 4,
    minHeight: 0,
    paddingHorizontal: 4,
    paddingVertical: 4,
  },
  functionTileGridItem: {
    gap: 6,
    minHeight: 0,
    paddingVertical: 4,
  },
  // 整行锁屏：放在分组最后一行，flex: 1 跟随行高（与上面的功能键一样高），图标在左、文字在右。
  functionTileWide: {
    flexDirection: "row",
    gap: 10,
  },
  functionTileWideLabel: { fontSize: 17 },
  functionTileIconBox: {
    alignItems: "center",
    backgroundColor: colors.surfaceSunken,
    borderRadius: 10,
    height: 38,
    justifyContent: "center",
    width: 38,
  },
  functionTileNarrow: { paddingHorizontal: 2 },
  functionTileNarrowLabel: { fontSize: 13, lineHeight: 16, textAlign: "center" },
  functionTileIconBoxToned: { backgroundColor: colors.surface },
  functionTileQuiet: { backgroundColor: colors.surfaceAlt },
  functionTileInfo: {
    backgroundColor: colors.blueSoft,
    borderColor: colors.blueBorder,
  },
  functionTileCash: {
    backgroundColor: colors.greenSoft,
    borderColor: colors.greenBorder,
  },
  functionTileWarn: {
    backgroundColor: colors.yellowSoft,
    borderColor: colors.yellowBorder,
  },
  functionTileDanger: {
    backgroundColor: colors.redSoft,
    borderColor: colors.redBorder,
  },
  functionTileLabel: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: "900",
  },
  functionTileGridLabel: { fontSize: 15, textAlign: "center" },
  functionTileBadge: {
    alignItems: "center",
    backgroundColor: colors.red,
    borderRadius: 10,
    height: 20,
    justifyContent: "center",
    minWidth: 20,
    paddingHorizontal: 5,
    position: "absolute",
    right: 6,
    top: 6,
  },
  functionTileBadgeText: {
    color: colors.onAccent,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  functionTileHint: {
    color: colors.mutedInk,
    fontSize: 11,
    fontWeight: "600",
    marginTop: -3,
    maxWidth: "100%",
    paddingHorizontal: 6,
  },
  selectionBar: {
    alignItems: "center",
    backgroundColor: colors.surfaceSunken,
    borderRadius: 10,
    flexDirection: "row",
    flexShrink: 0,
    gap: 8,
    height: SELECTION_BAR_HEIGHT,
    overflow: "hidden",
    paddingLeft: 12,
    paddingRight: 5,
  },
  selectionBarActive: { backgroundColor: colors.accentSoft },
  selectionBarWarning: { backgroundColor: colors.yellowSoft },
  selectionBarNumber: {
    color: colors.accent,
    fontSize: 14,
    fontWeight: "900",
  },
  selectionBarText: {
    color: colors.ink,
    flex: 1,
    fontSize: 14,
    fontWeight: "800",
  },
  selectionBarAccentText: { color: colors.accent },
  selectionBarMutedText: { color: colors.mutedInk },
  selectionBarWarningText: { color: colors.yellowInk },
  selectionBarAction: {
    flexShrink: 0,
    minHeight: 30,
    paddingHorizontal: 10,
  },
  utilityResult: {
    backgroundColor: colors.greenSoft,
    borderColor: colors.green,
    borderWidth: 1,
  },
  utilityResultWarning: {
    backgroundColor: colors.yellowSoft,
    borderColor: colors.orange,
  },
  utilityResultText: {
    color: colors.green,
    flex: 1,
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 16,
  },
  utilityResultWarningText: { color: colors.yellowInk },
  keypadBuffer: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.accent,
    borderRadius: 12,
    borderWidth: 2,
    flexDirection: "row",
    flexShrink: 0,
    gap: 10,
    paddingLeft: 14,
    paddingRight: 5,
  },
  keypadBufferLabel: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "800",
  },
  keypadBufferValue: {
    color: colors.ink,
    flex: 1,
    fontSize: 30,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    textAlign: "right",
  },
  keypadBufferPlaceholder: { color: colors.placeholder },
  keypadBufferCursor: {
    backgroundColor: colors.accent,
    height: 30,
    width: 2,
  },
  keypadBackspace: {
    alignItems: "center",
    backgroundColor: colors.redSoft,
    borderColor: colors.redBorder,
    borderRadius: 9,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: MIN_TOUCH_TARGET,
    minWidth: MIN_TOUCH_TARGET,
  },
  // 键盘吃掉剩余高度；最矮也要放得下 5 行 44 的键。
  keypad: {
    // 宽度固定撑满右栏：键宽由这里量出的宽度算，容器宽度不能反过来被键宽撑小。
    alignSelf: "stretch",
    flex: 1,
    gap: KEYPAD_GAP,
    width: "100%",
    minHeight: KEYPAD_ROWS * MIN_TOUCH_TARGET + (KEYPAD_ROWS - 1) * KEYPAD_GAP,
  },
  keypadRow: {
    flexDirection: "row",
    gap: KEYPAD_GAP,
  },
  keypadRowFlex: { flex: 1 },
  // 数字键按宽度均分；动作键固定 104 宽（flexBasis 104、不伸缩）。
  // 量出键盘宽度后，数字键 / .50 / .99 / 「无码商品」改用显式宽度（见 salesKeypadDigitWidth），
  // 这里的 flex 值只是量出之前第一帧的兜底。
  keypadKey: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 10,
    borderWidth: 1.5,
    flexBasis: 0,
    flexGrow: 1,
    flexShrink: 1,
    justifyContent: "center",
    minHeight: MIN_TOUCH_TARGET,
    minWidth: MIN_TOUCH_TARGET,
    paddingHorizontal: 4,
  },
  keypadKeyQuiet: { backgroundColor: colors.surfaceAlt },
  keypadKeyClear: {
    backgroundColor: colors.redSoft,
    borderColor: colors.redBorder,
  },
  keypadKeyAction: {
    backgroundColor: colors.blueSoft,
    borderColor: colors.blueBorder,
    flexBasis: KEYPAD_ACTION_COLUMN_WIDTH,
    flexGrow: 0,
    flexShrink: 0,
    gap: 1,
  },
  keypadKeyActionOrder: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accent,
  },
  keypadKeyOpenItem: {
    backgroundColor: colors.yellowSoft,
    borderColor: colors.yellowBorder,
    flexBasis: KEYPAD_ACTION_COLUMN_WIDTH + KEYPAD_GAP,
    // 上下两行：图标 + 「无码商品」/ 金额，避免同一行放不下时溢出按钮。
    flexDirection: "column",
    gap: 2,
  },
  keypadKeyLabelRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    maxWidth: "100%",
  },
  /** 文字在按钮内可收缩（配合 adjustsFontSizeToFit），不把按钮撑宽。 */
  keypadKeyShrinkText: { flexShrink: 1, maxWidth: "100%" },
  keypadKeyDisabled: { opacity: 0.4 },
  keypadKeyText: {
    color: colors.ink,
    fontSize: 24,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  keypadKeyQuietText: { color: colors.mutedInk, fontSize: 17 },
  keypadKeyClearText: { color: colors.red, fontSize: 17 },
  keypadKeyActionText: { color: colors.blue, fontSize: 16 },
  keypadKeyActionOrderText: { color: colors.accent },
  keypadKeyOpenItemText: { color: colors.yellowInk, fontSize: 18 },
  keypadKeySublabel: {
    color: colors.blue,
    fontSize: 10.5,
    fontWeight: "800",
    opacity: 0.8,
  },
  keypadKeyTrailing: {
    color: colors.yellowInk,
    fontSize: 17,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  quickDiscountSection: {
    flexShrink: 0,
    gap: 7,
  },
  quickDiscountHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    minHeight: 26,
  },
  quickDiscountTarget: {
    color: colors.accent,
    fontWeight: "800",
    letterSpacing: 0,
  },
  quickDiscountToggle: {
    alignItems: "center",
    flexDirection: "row",
    gap: 7,
    minHeight: 26,
  },
  quickDiscountSwitch: {
    alignSelf: "center",
    flexShrink: 0,
  },
  quickDiscountToggleLabel: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "900",
  },
  quickDiscountToggleLabelSelected: { color: colors.accent },
  quickDiscountRow: {
    flexDirection: "row",
    gap: 6,
  },
  quickDiscountKey: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1.5,
    flex: 1,
    justifyContent: "center",
    minHeight: MIN_TOUCH_TARGET,
    paddingHorizontal: 2,
  },
  functionSectionTitle: {
    color: colors.mutedInk,
    flexShrink: 1,
    fontSize: 12.5,
    fontWeight: "900",
    letterSpacing: 1,
  },
  actionButtonDisabled: {
    backgroundColor: colors.disabledSurface,
    borderColor: colors.disabledBorder,
    opacity: 0.72,
  },
  actionButtonPressed: {
    opacity: 0.72,
    transform: [{ scale: 0.99 }],
  },
  actionButtonTextDisabled: {
    color: colors.disabledInk,
  },
  cartCount: {
    color: colors.mutedInk,
    fontSize: 14,
    fontWeight: "700",
  },
  cartHeader: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 10,
    minHeight: 64,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  cartLine: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 10,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 10,
    minHeight: 86,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  // 放大版商品行（安卓宽屏档）：序号在缩略图角标上，行高约 92。
  cartLineLarge: {
    gap: 12,
    minHeight: 92,
    paddingLeft: 16,
    paddingRight: 12,
    paddingVertical: 10,
  },
  cartLineBadge: {
    alignItems: "center",
    backgroundColor: colors.inverseSurface,
    borderColor: colors.surface,
    borderRadius: 11,
    borderWidth: 2,
    height: 22,
    justifyContent: "center",
    left: -7,
    minWidth: 22,
    paddingHorizontal: 4,
    position: "absolute",
    top: -7,
  },
  cartLineBadgeSelected: { backgroundColor: colors.green },
  cartLineBadgeText: {
    color: colors.onInverse,
    fontSize: 12.5,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    lineHeight: 15,
  },
  cartLineNameLarge: { fontSize: 20, lineHeight: 24 },
  // 「清仓」标记：字号比商品名小 3 号；标记加描边的高度等于商品名一行的行高，不撑高整行。
  cartLineClearanceTag: {
    backgroundColor: colors.yellowSoft,
    borderColor: colors.yellowBorder,
    borderRadius: 5,
    borderWidth: 1,
    color: colors.yellowInk,
    flexShrink: 0,
    fontSize: 12,
    fontWeight: "800",
    lineHeight: 16,
    // iOS 的 Text 要裁切溢出，圆角才会作用到底色上。
    overflow: "hidden",
    paddingHorizontal: 6,
  },
  cartLineClearanceTagLarge: { fontSize: 17, lineHeight: 22 },
  cartLineCodeLarge: { fontSize: 14, lineHeight: 18, marginTop: 3 },
  cartLineUnitPriceLarge: { fontSize: 16, marginTop: 2 },
  cartLineTotalLarge: { width: CART_LINE_TOTAL_LARGE_WIDTH },
  cartLineRemoveAction: {
    bottom: 0,
    position: "absolute",
    right: 0,
    top: 0,
    width: CART_LINE_REMOVE_ACTION_WIDTH,
  },
  cartLineRemoveButton: {
    borderRadius: 0,
    flex: 1,
    paddingHorizontal: 8,
  },
  cartLineSwipeContainer: {
    borderRadius: 4,
    overflow: "hidden",
    position: "relative",
  },
  cartLineSwipeSurface: {
    backgroundColor: colors.surface,
  },
  cartLineNegative: {
    backgroundColor: colors.redSoft,
    borderColor: colors.red,
  },
  cartLinePressed: {
    opacity: 0.82,
  },
  cartLineSelected: {
    backgroundColor: colors.greenSoft,
    borderColor: colors.green,
  },
  cartLineZero: {
    backgroundColor: colors.yellowSoft,
    borderColor: colors.yellow,
  },
  cartLineCode: {
    color: colors.mutedInk,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
    marginTop: 2,
  },
  cartLineIdentity: {
    flex: 1,
    minWidth: 0,
  },
  // 名称至少留 CART_LINE_NAME_MIN_INLINE_WIDTH：标记旁边放得下就同排；放不下（iPad mini / 10.2 寸两栏、英文标记）
  // 就换行，标记单独占上面一行、名称用整栏宽度，避免名称被挤得只剩一两个词。
  // 换不换行由名称的 minWidth 决定：只写 flexBasis 又允许收缩时，Yoga 会硬挤在同一行。
  cartLineNameRow: {
    alignItems: "flex-start",
    columnGap: 6,
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: 2,
  },
  cartLineName: {
    color: colors.ink,
    flex: 1,
    fontSize: 15,
    fontWeight: "800",
    lineHeight: 18,
    minWidth: CART_LINE_NAME_MIN_INLINE_WIDTH,
  },
  cartLineNumber: {
    color: colors.mutedInk,
    fontSize: 14,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
    textAlign: "center",
    width: 24,
  },
  cartLineTotal: {
    color: colors.ink,
    flexShrink: 0,
    fontSize: 19,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    textAlign: "right",
    width: 92,
  },
  cartLineUnitPrice: {
    color: colors.ink,
    fontSize: 13.5,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    marginTop: 1,
  },
  cartList: {
    gap: 6,
    padding: 8,
  },
  cartListViewport: {
    backgroundColor: colors.surfaceAlt,
    flex: 1,
  },
  cartPane: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1,
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden",
  },
  cartProductImage: {
    height: "100%",
    width: "100%",
  },
  cartProductImageFrame: {
    alignItems: "center",
    backgroundColor: colors.surfaceSunken,
    borderRadius: 8,
    height: 54,
    justifyContent: "center",
    overflow: "hidden",
    width: 54,
  },
  cartProductImageFrameLarge: { height: 60, width: 60 },
  cartProductImagePlaceholder: {
    color: colors.placeholder,
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.4,
  },
  cameraScannerAction: {
    flexBasis: "47%",
    flexGrow: 1,
  },
  cameraScannerRow: {
    alignItems: "stretch",
    flexDirection: "row",
    gap: 8,
  },
  cashDueAmount: {
    color: colors.ink,
    fontSize: 42,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    letterSpacing: -1,
    marginBottom: 18,
  },
  cashDueLabel: {
    color: colors.mutedInk,
    fontSize: 12,
    fontWeight: "800",
    marginTop: 18,
    textTransform: "uppercase",
  },
  cashError: {
    color: colors.red,
    fontSize: 13,
    fontWeight: "700",
    marginTop: 12,
  },
  cashExactAction: {
    marginTop: 12,
    width: "100%",
  },
  changeAmount: {
    color: colors.accent,
    fontSize: 72,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    letterSpacing: -2,
    lineHeight: 80,
  },
  changeCard: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1,
    maxWidth: 720,
    paddingHorizontal: 36,
    paddingVertical: 14,
    width: "100%",
  },
  changeLabel: {
    color: colors.accent,
    fontSize: 18,
    fontWeight: "900",
  },
  changePreview: {
    alignItems: "center",
    backgroundColor: colors.greenSoft,
    borderRadius: 4,
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 18,
    minHeight: 64,
    paddingHorizontal: 18,
  },
  changePreviewAmount: {
    color: colors.green,
    fontSize: 26,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  changePreviewLabel: {
    color: colors.green,
    fontSize: 14,
    fontWeight: "800",
  },
  cartColumn: {
    flex: 1,
    gap: 10,
    minHeight: 0,
    minWidth: 0,
  },
  checkoutBar: {
    alignItems: "stretch",
    flexDirection: "row",
    gap: 10,
  },
  checkoutSummary: {
    // 应收换行时两行整体仍在卡片里垂直居中。
    alignContent: "center",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1,
    columnGap: 24,
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    minWidth: 0,
    paddingHorizontal: 18,
    paddingVertical: 8,
    rowGap: 4,
  },
  checkoutCell: { gap: 2 },
  // 小计 / 折扣叠成两行（标签在左、金额在右）时收窄间距，应收大字照旧靠右。
  checkoutSummaryStacked: { columnGap: 16, paddingHorizontal: 16 },
  checkoutStack: { flexShrink: 0, gap: 5 },
  checkoutStackRow: {
    alignItems: "baseline",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
  },
  checkoutStackAmount: {
    color: colors.ink,
    fontSize: 16,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  checkoutCellLabel: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "800",
  },
  checkoutCellAmount: {
    color: colors.ink,
    fontSize: 18,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  checkoutTotal: {
    alignItems: "flex-end",
    // flexBasis 在组件里按金额给出，决定应收要不要换到下一行；maxWidth 防止独占一行时超出卡片。
    // flexShrink 必须是 0：Yoga 对容器里唯一「可伸又可缩」的子项会忽略 flexBasis（按 0 算），就永远不换行。
    flexGrow: 1,
    flexShrink: 0,
    gap: 2,
    maxWidth: "100%",
    minWidth: 0,
  },
  checkoutTotalAmount: {
    color: colors.ink,
    // 默认 34；实际字号由 pickCheckoutTotalFontSize 按列宽和系统字号覆盖（letterSpacing 与 checkout-total-font.ts 同步）。
    fontSize: 34,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    letterSpacing: -0.5,
    textAlign: "right",
  },
  checkoutButton: {
    flexBasis: 300,
    flexGrow: 0,
    flexShrink: 1,
    minWidth: 220,
    // 比主按钮默认（18）略窄：三栏支付键只有 236～260 宽，多出的宽度留给金额。
    paddingHorizontal: 14,
  },
  checkoutButtonLabel: {
    flex: 1,
    minWidth: 0,
  },
  // 与 PosButton primary 档的文字一致（26 号粗黑、居中）。
  checkoutButtonText: {
    fontSize: 26,
    fontWeight: "900",
    textAlign: "center",
  },
  checkoutButtonAmount: { fontVariant: ["tabular-nums"] },
  checkoutButtonLongAction: { fontSize: 22 },
  onlineCheckoutButton: {
    marginTop: 10,
    minHeight: 64,
    width: "100%",
  },
  discountAmountText: {
    color: colors.red,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  discountGrid: {
    gap: 8,
  },
  discountHint: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "600",
    lineHeight: 18,
  },
  editModeGrid: {
    gap: 10,
  },
  editorModal: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 6,
    borderWidth: 1,
    maxWidth: 560,
    padding: 26,
    width: "65%",
  },
  paymentCompleteContent: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 16,
  },
  emptyCart: {
    alignItems: "center",
    backgroundColor: colors.surfaceAlt,
    flex: 1,
    gap: 8,
    justifyContent: "center",
    padding: 24,
  },
  emptyCartCompactHint: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    paddingTop: 18,
  },
  emptyCartWithQr: {
    backgroundColor: colors.surfaceAlt,
    flex: 1,
  },
  emptyCartHint: {
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "600",
    textAlign: "center",
  },
  emptyCartIcon: {
    color: colors.chromeMuted,
    fontSize: 38,
    fontWeight: "300",
  },
  emptyCartTitle: {
    color: colors.ink,
    fontSize: 22,
    fontWeight: "900",
  },
  errorBanner: {
    alignItems: "center",
    backgroundColor: colors.redSoft,
    borderColor: colors.red,
    borderTopWidth: 1,
    flexDirection: "row",
    minHeight: 48,
    paddingLeft: 18,
  },
  // 常驻横幅没有关闭键，右侧补上与左侧一致的留白。
  errorBannerPersistent: { paddingRight: 18 },
  errorBannerText: {
    color: colors.red,
    flex: 1,
    fontSize: 13,
    fontWeight: "700",
  },
  errorDismiss: {
    alignItems: "center",
    height: MIN_TOUCH_TARGET,
    justifyContent: "center",
    width: MIN_TOUCH_TARGET,
  },
  errorDismissText: {
    color: colors.red,
    fontSize: 24,
    fontWeight: "700",
  },
  fieldLabel: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: "800",
    marginBottom: 7,
  },
  functionAction: {
    flexBasis: "47%",
    flexGrow: 1,
    minHeight: 76,
  },
  functionGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  quickDiscountKeySelected: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  quickDiscountKeyLabel: {
    color: colors.ink,
    fontSize: 17,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  quickDiscountKeyLabelSelected: { color: colors.onAccent },
  quickDiscountKeyPreview: {
    color: colors.mutedInk,
    fontSize: 10.5,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  quickDiscountKeyPreviewSelected: { color: colors.onAccent },

  lineControls: {
    alignItems: "center",
    alignSelf: "stretch",
    flexDirection: "row",
    flexShrink: 0,
    paddingHorizontal: 8,
  },
  lockIcon: {
    alignItems: "center",
    backgroundColor: colors.inverseSurface,
    borderRadius: 64,
    height: 128,
    justifyContent: "center",
    width: 128,
  },
  lockedHint: {
    color: colors.mutedInk,
    fontSize: 18,
    fontWeight: "700",
  },
  lockedNotice: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 4,
    borderWidth: 1,
    marginTop: 24,
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  lockedNoticeText: {
    color: colors.mutedInk,
    fontSize: 14,
  },
  lockedScreen: {
    alignItems: "center",
    flex: 1,
    gap: 12,
    justifyContent: "center",
    padding: 32,
  },
  lockedTitle: {
    color: colors.ink,
    fontSize: 36,
    fontWeight: "900",
    marginTop: 8,
  },
  lookupCandidateChoose: {
    color: colors.blue,
    fontSize: 13,
    fontWeight: "900",
  },
  lookupCandidatePrice: {
    color: colors.ink,
    fontSize: 18,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  lookupCandidatePricing: {
    alignItems: "flex-end",
    gap: 6,
    justifyContent: "center",
    minWidth: 72,
  },
  lookupCandidateRow: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 10,
    minHeight: 96,
    paddingVertical: 10,
  },
  lookupCandidateSource: {
    backgroundColor: colors.orangeSoft,
    borderRadius: 3,
    color: colors.orange,
    fontSize: 11,
    fontWeight: "900",
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  lookupCandidateTags: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 5,
  },
  lookupSelectionHint: {
    color: colors.mutedInk,
    fontSize: 13,
    lineHeight: 18,
    marginTop: 4,
  },
  lookupPendingBar: {
    alignItems: "center",
    backgroundColor: colors.yellowSoft,
    borderBottomColor: colors.orange,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 16,
    justifyContent: "space-between",
    minHeight: MIN_TOUCH_TARGET,
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  lookupPendingBarAction: {
    color: colors.orange,
    fontSize: 14,
    fontWeight: "900",
  },
  lookupPendingBarTitle: {
    color: colors.ink,
    flex: 1,
    fontSize: 15,
    fontWeight: "900",
  },
  lookupSelectionActions: {
    flexDirection: "row",
    gap: 10,
  },
  lookupSelectionQueue: {
    color: colors.orange,
    fontSize: 13,
    fontWeight: "800",
    marginTop: 4,
  },
  modalAction: {
    flex: 1,
  },
  modalActions: {
    flexDirection: "row",
    gap: 12,
    marginTop: 22,
  },
  modalBackdrop: {
    alignItems: "center",
    backgroundColor: colors.overlay,
    flex: 1,
    justifyContent: "center",
    padding: 28,
  },
  modalDismissArea: {
    ...StyleSheet.absoluteFillObject,
  },
  modalTitle: {
    color: colors.ink,
    fontSize: 24,
    fontWeight: "900",
  },
  numericEditorBody: {
    alignItems: "stretch",
    flexDirection: "row",
    gap: 24,
    marginTop: 18,
  },
  numericEditorSummary: {
    flex: 1,
    justifyContent: "center",
    minWidth: 0,
  },
  numericKeypadColumn: {
    flexBasis: 352,
    flexGrow: 0,
    flexShrink: 1,
    maxWidth: 380,
    minWidth: 292,
  },
  numericModal: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 6,
    borderWidth: 1,
    maxWidth: 820,
    padding: 26,
    width: "78%",
  },
  numericValueDisplay: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderRadius: 12,
    borderWidth: 2,
    flexDirection: "row",
    minHeight: 72,
    paddingHorizontal: 16,
  },
  numericValuePlaceholder: {
    color: colors.placeholder,
  },
  numericValuePrefix: {
    color: colors.mutedInk,
    fontSize: 24,
    fontWeight: "800",
    marginRight: 8,
  },
  numericValueText: {
    color: colors.ink,
    flex: 1,
    fontSize: 30,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    textAlign: "right",
  },
  mutedText: {
    color: colors.mutedInk,
  },
  offlineCard: {
    backgroundColor: colors.orangeSoft,
    borderColor: colors.orange,
    borderRadius: 4,
    borderWidth: 1,
    marginBottom: 10,
    marginTop: 8,
    padding: 14,
  },
  offlineHint: {
    color: colors.yellowInk,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 4,
  },
  offlineTitle: {
    color: colors.yellowInk,
    fontSize: 13,
    fontWeight: "900",
  },
  paneTitle: {
    color: colors.ink,
    fontSize: 20,
    fontWeight: "900",
  },
  productCode: {
    color: colors.mutedInk,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    marginTop: 3,
  },
  productIdentity: {
    flex: 1,
    minWidth: 0,
  },
  productName: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: "800",
    lineHeight: 17,
  },
  productPrice: {
    color: colors.ink,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  productDiscount: {
    color: colors.red,
    fontSize: 12,
    fontWeight: "800",
  },
  productPricing: {
    flex: 1,
    gap: 3,
    minWidth: 0,
  },
  productRow: {
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    minHeight: 116,
    paddingVertical: 10,
  },
  productRowFooter: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
    marginTop: 8,
  },
  productRowMain: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
  },
  quantityText: {
    color: colors.ink,
    fontSize: 22,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  quantityValue: {
    alignItems: "center",
    justifyContent: "center",
    width: 48,
  },
  runtimeBanner: {
    backgroundColor: colors.blueSoft,
    borderBottomColor: colors.blue,
    borderBottomWidth: 1,
    minHeight: 38,
    paddingHorizontal: 20,
    paddingVertical: 9,
  },
  runtimeBannerText: {
    color: colors.blue,
    fontSize: 12,
    fontWeight: "800",
  },
  updateGateBanner: {
    alignItems: "center",
    backgroundColor: colors.yellowSoft,
    borderBottomColor: colors.orange,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 16,
    justifyContent: "space-between",
    minHeight: 58,
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  updateGateCopy: {
    flex: 1,
    gap: 2,
  },
  updateGateHint: {
    color: colors.mutedInk,
    fontSize: 12,
    lineHeight: 17,
  },
  updateGateTitle: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: "900",
  },
  searchDrawer: {
    backgroundColor: colors.surface,
    borderLeftColor: colors.border,
    borderLeftWidth: 1,
    flexBasis: "38%",
    height: "100%",
    maxWidth: 460,
    minWidth: 360,
    paddingBottom: 16,
    paddingHorizontal: 18,
    paddingTop: 24,
  },
  searchDrawerBackdrop: {
    backgroundColor: colors.overlay,
    flex: 1,
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  searchDrawerDismissArea: {
    flex: 1,
  },
  searchDrawerError: {
    backgroundColor: colors.redSoft,
    color: colors.red,
    fontSize: 13,
    fontWeight: "700",
    marginVertical: 8,
    padding: 10,
  },
  searchDrawerHeader: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    paddingBottom: 12,
  },
  searchDrawerHeading: {
    flex: 1,
    minWidth: 0,
  },
  searchDrawerList: {
    flex: 1,
    minHeight: 0,
  },
  searchDrawerQuery: {
    color: colors.mutedInk,
    fontSize: 12,
    marginTop: 4,
  },
  // 贴底整宽面板，位置与系统键盘一致；底部多留空间避开 Home 指示条。
  searchKeyboardDock: {
    backgroundColor: colors.canvas,
    borderTopColor: colors.border,
    borderTopWidth: 1,
    bottom: 0,
    left: 0,
    paddingBottom: 20,
    paddingHorizontal: 16,
    paddingTop: 12,
    position: "absolute",
    right: 0,
  },
  searchMessage: {
    color: colors.mutedInk,
    fontSize: 13,
    paddingVertical: 16,
    textAlign: "center",
  },
  searchResults: {
    paddingBottom: 12,
  },
  successAction: {
    marginTop: 6,
    maxWidth: 720,
    width: "100%",
  },
  successEyebrow: {
    color: colors.green,
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 1.5,
    marginTop: 18,
  },
  successOrder: {
    color: colors.mutedInk,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    marginTop: 8,
  },
  successScreen: {
    alignItems: "center",
    flex: 1,
    gap: 14,
    justifyContent: "center",
    padding: 24,
  },
  successSync: {
    color: colors.mutedInk,
    fontSize: 14,
    lineHeight: 20,
    marginTop: 16,
    maxWidth: 480,
    textAlign: "center",
  },
  successTitle: {
    color: colors.green,
    fontSize: 32,
    fontWeight: "900",
  },
  successWarning: {
    backgroundColor: colors.yellowSoft,
    borderColor: colors.yellowBorder,
    borderRadius: 6,
    borderWidth: 1,
    color: colors.ink,
    fontSize: 14,
    lineHeight: 20,
    marginTop: 14,
    maxWidth: 560,
    paddingHorizontal: 14,
    paddingVertical: 10,
    textAlign: "center",
  },
  summaryAmount: {
    color: colors.ink,
    fontSize: 14,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  summaryLabel: {
    color: colors.ink,
    fontSize: 14,
  },
  summaryPane: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  summaryRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 30,
  },
  summaryRows: {
    marginTop: 15,
  },
  summarySpacer: {
    flex: 1,
  },
  summaryTotal: {
    alignItems: "baseline",
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    marginTop: 6,
    paddingTop: 6,
  },
  totalAmount: {
    color: colors.ink,
    flexShrink: 1,
    fontSize: 46,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    letterSpacing: -1,
    lineHeight: 52,
    textAlign: "right",
  },
  totalLabel: {
    color: colors.ink,
    fontSize: 18,
    fontWeight: "900",
  },
  totalRow: {
    alignItems: "flex-end",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  totalRule: {
    backgroundColor: colors.inverseSurface,
    height: 2,
    marginBottom: 14,
    marginTop: 10,
  },
  workspaceRow: {
    flex: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 0,
    padding: 12,
  },
  cartHeaderActions: {
    flexDirection: "row",
    gap: 8,
    marginLeft: "auto",
  },
  lineStepButton: {
    minHeight: 64,
    paddingHorizontal: 0,
    width: 60,
  },
  lineStepButtonLarge: { height: 56, minHeight: 56, width: 56 },
  quantityTextLarge: { fontSize: 24 },
  quantityValueLarge: { width: 44 },
  lineEditModal: {
    backgroundColor: colors.canvas,
    borderRadius: 16,
    gap: 14,
    maxWidth: 840,
    padding: 20,
    width: "90%",
  },
  lineEditHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 14,
  },
  lineEditHeading: {
    flex: 1,
    minWidth: 0,
  },
  lineEditSubtitle: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "600",
    marginTop: 3,
  },
  lineEditTotal: {
    alignItems: "flex-end",
  },
  lineEditTotalLabel: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "700",
  },
  lineEditTotalAmount: {
    color: colors.ink,
    fontSize: 24,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  lineEditBody: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 18,
  },
  lineEditModes: {
    flex: 1,
    gap: 8,
    minWidth: 0,
  },
  lineEditKeypad: {
    gap: 10,
    width: 356,
  },
  lineEditValue: {
    gap: 6,
  },
  lineEditFooter: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
  },
  lineEditFooterSpacer: {
    flex: 1,
  },
  lineEditCancel: {
    minWidth: 150,
  },
  lineEditConfirm: {
    minWidth: 220,
  },
  successBanner: {
    alignItems: "center",
    backgroundColor: colors.greenSoft,
    borderColor: colors.greenBorder,
    borderRadius: 14,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 18,
    maxWidth: 720,
    paddingHorizontal: 24,
    paddingVertical: 16,
    width: "100%",
  },
  successCopy: {
    flex: 1,
    minWidth: 0,
  },
}));
