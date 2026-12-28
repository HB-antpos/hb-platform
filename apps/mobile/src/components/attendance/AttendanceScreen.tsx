import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AppState,
  Linking,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CameraView } from "expo-camera";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  ActivityIndicator,
  Button,
  Card,
  Icon,
  SegmentedButtons,
  Snackbar,
  Text,
} from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { AvailabilitySheet } from "@/components/attendance/AvailabilitySheet";
import { HolidayManagementCard } from "@/components/attendance/HolidayManagementCard";
import { LeaveManagementCard } from "@/components/attendance/LeaveManagementCard";
import { ManagedPunchRecordsCard } from "@/components/attendance/ManagedPunchRecordsCard";
import {
  AttendanceTodaySnapshot,
  ManagementTabBar,
  ManagementTitleBar,
} from "@/components/attendance/management/ManagementHeader";
import { ManagerApprovalList } from "@/components/attendance/ManagerApprovalList";
import { HB_COLORS } from "@/shared/theme/tokens";
import { PersonalNextShift } from "@/components/attendance/personal/PersonalNextShift";
import { PersonalWeekStrip } from "@/components/attendance/personal/PersonalWeekStrip";
import { nextShiftAfter } from "@/modules/attendance/attendance-punch-hero";
import { PunchAdjustmentCard } from "@/components/attendance/PunchAdjustmentCard";
import { LatenessRecordsSheet } from "@/components/attendance/work-time/LatenessRecordsSheet";
import { ShiftEndedNotice, type ShiftEndedInfo } from "@/components/attendance/work-time/ShiftEndedNotice";
import { WeeklyMakeupSheet } from "@/components/attendance/work-time/WeeklyMakeupSheet";
import { findEndedShift } from "@/modules/attendance/work-time-review";
import { invalidateAfterWorkTimeChange } from "@/modules/attendance/work-time-review-api";
import { ScheduleManagementCard } from "@/components/attendance/ScheduleManagementCard";
import { TodayPunchCard } from "@/components/attendance/TodayPunchCard";
import { MyRequestsPanel } from "@/components/attendance/MyRequestsPanel";
import { MySchedulePanel } from "@/components/attendance/MySchedulePanel";
import {
  MyScheduleScopeSwitch,
  StoreWeekPanel,
  type MyScheduleScope,
} from "@/components/attendance/schedule/StoreWeekPanel";
import { shiftDate } from "@/modules/attendance/attendance-my-week";
import { executePlacement } from "@/modules/attendance/schedule-placement-actions";
import type { PlacementTargetCell } from "@/modules/attendance/schedule-placement-actions";
import type { PlacementSource } from "@/modules/attendance/schedule-placement";
import { EmptyState } from "@/components/ui/EmptyState";
import { StorePickerModal } from "@/components/ui/StorePickerModal";
import {
  approveAttendanceApproval,
  cancelAvailability,
  copyAttendanceScheduleWeek,
  createAttendanceHoliday,
  createAttendanceSchedule,
  createAvailabilityBatch,
  verifyAvailabilityBatch,
  createMyAttendancePunchAdjustment,
  createManagedLeaveRequest,
  deleteAttendanceHoliday,
  deleteAttendanceSchedule,
  endMyMealBreak,
  getAttendanceHolidays,
  getAttendanceSchedulesWeek,
  getManagedAvailability,
  getMyAttendanceToday,
  getMyAttendanceWeek,
  getMyStoreWeek,
  getMyAvailability,
  getAttendanceEmployees,
  getAttendancePunchScheduleGuids,
  getPendingApprovalBoard,
  getProcessedApprovals,
  punchAttendance,
  publishAttendanceSchedulesWeek,
  previewMyAttendancePunchAdjustment,
  rejectAttendanceApproval,
  resolveAttendanceQr,
  restoreAttendanceSchedule,
  startMyMealBreak,
  syncAttendanceHolidays,
  updateAttendanceHoliday,
  updateAttendanceSchedule,
  updateAvailability,
} from "@/modules/attendance/api";
import {
  getAttendanceApprovalErrorKey,
  shouldRefreshAfterApprovalError,
} from "@/modules/attendance/attendance-approval";
import {
  applyAttendanceTrackingLifecycle,
  buildAttendanceQrPunchPayload,
  getAttendancePunchErrorCode,
  getAttendancePunchErrorKey,
  normalizeAttendanceQrTokenInput,
  prepareAttendanceQrPunch,
  resolveAttendanceQrStore,
  shouldEnableAttendanceQrScanning,
  validateAttendanceQrToken,
} from "@/modules/attendance/attendance-qr";
import {
  createAttendanceQrScanSessionGate,
  type AttendanceQrScanSession,
} from "@/modules/attendance/attendance-qr-scan-session";
import { completeAttendancePostSave } from "@/modules/attendance/attendance-post-save";
import {
  buildAttendanceMealDeclaration,
  findActiveMealSession,
  isMealClaimPendingReview,
  mealAddBackMinutes,
  shouldConfirmMealBeforeClockOut,
  type AttendanceMealCheckAnswer,
} from "@/modules/attendance/attendance-meal-break";
import { createAttendanceQrPerformance } from "@/modules/attendance/attendance-qr-performance";
import { createAppAwayTracker } from "@/modules/attendance/app-away-tracker";
import { stopAttendanceLocationTracking } from "@/modules/attendance/location-tracking";
import { syncForegroundShiftLocationContext } from "@/modules/attendance/foreground-shift-location-runtime";
import { readHttpStatus, type PunchDiagnosticEvent } from "@/modules/attendance/punch-diagnostics";
import {
  flushPunchDiagnostics,
  readLocationPermissionSnapshot,
  reportPunchDiagnostic,
} from "@/modules/attendance/punch-diagnostics-runtime";
import {
  PUBLIC_HOLIDAY_SYNC_DAYS_AHEAD,
  normalizeAustralianHolidayJurisdiction,
  resolveAustralianHolidayJurisdiction,
} from "@/modules/attendance/public-holiday-sync";
import { runSequentialBatch } from "@/modules/attendance/schedule-grid";
import type {
  AttendanceAvailability,
  AttendanceAvailabilityPayload,
  AttendanceMealDeclaration,
  AttendanceMealState,
  AttendancePunch,
  AttendancePunchMutationResult,
  AttendancePunchVerificationState,
  AttendanceSchedulePayload,
  AttendanceScheduleUpdatePayload,
  AttendanceStoreHolidayPayload,
} from "@/modules/attendance/types";
import { usePunchVerification } from "@/modules/attendance/use-punch-verification";
import { playAttendancePunchSuccessSound } from "@/modules/scanner/scan-sound";
import { useCameraScan } from "@/modules/scanner/use-camera-scan";
import type { Store } from "@/modules/shop/types";
import { useStores } from "@/modules/shop/use-stores";
import { refreshIntercomAfterPunch } from "@/modules/chat/intercom-refresh";
import { refreshTemporaryAccessAfterPunch } from "@/modules/temporary-access/refresh";
import {
  getPosEnabledStores,
  resolveScopedStoreCode,
} from "@/modules/shop/store-scope";
import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useAuthStore } from "@/store/auth-store";

type AttendanceMainTab = "personal" | "management";
type PersonalAttendanceTab = "punchRecords" | "availabilityWeek" | "requests";
type AttendanceManagementTab = "schedule" | "holidays" | "leave" | "punches";
export type AttendanceScreenMode = "personal" | "management" | "combined";

interface AttendanceScreenProps {
  mode?: AttendanceScreenMode;
}

function toDateString(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDate(value: Date | string) {
  const date =
    value instanceof Date ? new Date(value) : new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function getWeekStartDate(value: Date | string = new Date()) {
  const date = parseDate(value);
  const diff = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - diff);
  return toDateString(date);
}

function addWeeks(weekStartDate: string, weeks: number) {
  const date = new Date(`${weekStartDate}T00:00:00`);
  if (Number.isNaN(date.getTime())) {
    return getWeekStartDate();
  }
  date.setDate(date.getDate() + weeks * 7);
  return toDateString(date);
}

function isPrimaryStore(store: object) {
  return "isPrimary" in store && store.isPrimary === true;
}

function findStoreByCode(stores: Store[], storeCode?: string | null) {
  return storeCode
    ? stores.find((store) => store.storeCode === storeCode)
    : undefined;
}

const attendanceKeys = {
  today: (storeCode?: string, workDate?: string) =>
    [
      "attendance",
      "my",
      "today",
      storeCode ?? "all",
      workDate ?? "today",
    ] as const,
  week: (storeCode?: string, weekStartDate?: string) =>
    [
      "attendance",
      "my",
      "week",
      storeCode ?? "all",
      weekStartDate ?? "current",
    ] as const,
  availability: (storeCode?: string, weekStartDate?: string) =>
    [
      "attendance",
      "my",
      "availability",
      storeCode ?? "all",
      weekStartDate ?? "current",
    ] as const,
  approvals: (storeCode?: string) =>
    ["attendance", "approvals", "pending", storeCode ?? "all"] as const,
  holidays: (storeCode?: string) =>
    ["attendance", "holidays", storeCode ?? "all"] as const,
  schedulesWeek: (storeCode?: string, weekStartDate?: string) =>
    [
      "attendance",
      "schedules",
      "week",
      storeCode ?? "all",
      weekStartDate ?? "current",
    ] as const,
};

export function AttendanceScreen({ mode = "combined" }: AttendanceScreenProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t, language } = useAppTranslation(["attendance", "common"]);
  const user = useAuthStore((state) => state.user);
  const access = useAuthStore((state) => state.access);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const {
    stores,
    selectedStoreCode: rememberedStoreCode,
    isDeviceMode,
    deviceBoundStore,
    isHydratingSelection,
    selectStore,
  } = useStores();
  // 仅限制门店选择；扫码仍按原已分配分店与后端授权校验。
  const posEnabledStores = useMemo(() => getPosEnabledStores(stores), [stores]);
  const [activeMainTab, setActiveMainTab] = useState<AttendanceMainTab>(
    mode === "management" ? "management" : "personal",
  );
  // 从群聊门店群顶上的排班点「打开完整排班页」过来（?view=roster）：直接停在排班上，
  // 店员是「我的排班 → 整店排班」，店长是排班管理。别处进来不带这个参数，和原来一样。
  const openRoster = useLocalSearchParams<{ view?: string }>().view === "roster";
  const [activePersonalTab, setActivePersonalTab] =
    useState<PersonalAttendanceTab>(openRoster ? "availabilityWeek" : "punchRecords");
  // 「我的排班」页签里：我的班次 / 整店排班（只读，看同事的已发布班次）。
  const [myScheduleScope, setMyScheduleScope] = useState<MyScheduleScope>(openRoster ? "store" : "mine");
  const [activeManagementTab, setActiveManagementTab] =
    useState<AttendanceManagementTab>(() =>
      !openRoster && access.canViewAttendancePunchRecords ? "punches" : "schedule");
  // 审核「已处理」页签第一次打开后才拉取，避免每次进审核多一个请求。
  const [processedApprovalsRequested, setProcessedApprovalsRequested] = useState(false);
  const [leaveRegisterVisible, setLeaveRegisterVisible] = useState(false);
  const [availabilitySheet, setAvailabilitySheet] = useState<{
    dates: string[];
    item?: AttendanceAvailability;
  } | null>(null);
  const [selectedDate, setSelectedDate] = useState(() =>
    toDateString(new Date()),
  );
  const [selectedStoreCode, setSelectedStoreCode] = useState<
    string | undefined
  >(undefined);
  const [storePickerVisible, setStorePickerVisible] = useState(false);
  // 排班网格长按拖动期间锁住整页纵向滚动，避免拖动时页面跟着动
  const [isScheduleDragging, setIsScheduleDragging] = useState(false);
  const [managerWeekStartDate, setManagerWeekStartDate] =
    useState(getWeekStartDate);
  const [snackbarMessage, setSnackbarMessage] = useState("");
  const [snackbarVisible, setSnackbarVisible] = useState(false);
  // 带「撤销」按钮的提示（排班点选目标格放下后）：普通提示会清掉它
  const [snackbarUndo, setSnackbarUndo] = useState<(() => void) | null>(null);
  const [attendanceScannerVisible, setAttendanceScannerVisible] = useState(false);
  const [attendanceScannerError, setAttendanceScannerError] = useState("");
  const [attendanceScannerPaused, setAttendanceScannerPaused] = useState(false);
  const [attendanceScannerResetNonce, setAttendanceScannerResetNonce] = useState(0);
  const [attendanceScannerSubmitting, setAttendanceScannerSubmitting] = useState(false);
  const [punchStage, setPunchStage] = useState<"validating" | "locating" | "saving" | "tracking">();
  const [lastQrPunch, setLastQrPunch] = useState<AttendancePunch>();
  // 扫码下班前核对用餐期间（刷新今日状态 + 等员工回答）禁用打卡按钮，防止重复点。
  const [isPreparingScan, setIsPreparingScan] = useState(false);
  // 员工在扫码前对「吃饭休息了吗」的回答；随本次扫码的打卡请求提交，关闭扫码器或打卡成功后清空。
  const pendingMealDeclarationRef = useRef<AttendanceMealDeclaration | undefined>(undefined);
  const attendanceScannerSessionGateRef = useRef<
    ReturnType<typeof createAttendanceQrScanSessionGate> | null
  >(null);
  const attendanceScannerSessionRef = useRef<AttendanceQrScanSession | null>(null);
  if (!attendanceScannerSessionGateRef.current) {
    attendanceScannerSessionGateRef.current = createAttendanceQrScanSessionGate();
  }
  const attendanceScannerSessionGate = attendanceScannerSessionGateRef.current;
  // 诊断：记下扫码打卡期间 App 离开前台的次数和时长（每次扫码开始时清零）。
  const [appAwayTracker] = useState(createAppAwayTracker);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => appAwayTracker.onChange(next));
    return () => subscription.remove();
  }, [appAwayTracker]);

  useEffect(() => () => {
    attendanceScannerSessionGate.invalidate();
    attendanceScannerSessionRef.current = null;
  }, [attendanceScannerSessionGate]);
  const getErrorMessage = useCallback((error: unknown, fallbackKey: string) => (
    resolveLocalizedErrorMessage(error, {
      language,
      t,
      fallbackKey,
    })
  ), [language, t]);
  const {
    verification,
    isRefreshing: isRefreshingVerification,
    refreshVerification,
    prewarmLocation,
    stopLocationCapture,
  } = usePunchVerification();

  const managerStores = useMemo(
    () => (access.isAdmin ? posEnabledStores : posEnabledStores.filter(isPrimaryStore)),
    [access.isAdmin, posEnabledStores],
  );
  const canViewAttendanceManagement = access.canViewAttendanceManagement;
  const canReviewAttendance = access.canReviewAttendance;
  const canEditAttendanceHoliday = access.canEditAttendanceHoliday;
  const canSwitchMainTabs = mode === "combined" && canViewAttendanceManagement;
  const isManagementMode =
    mode === "management" ||
    (mode === "combined" && activeMainTab === "management");
  const isPersonalTab =
    mode === "personal" ||
    (mode === "combined" && activeMainTab === "personal");
  const isManagementTab =
    canViewAttendanceManagement &&
    (mode === "management" ||
      (mode === "combined" && activeMainTab === "management"));
  const isManagementUnavailable =
    mode === "management" && !canViewAttendanceManagement;
  const isPunchRecordsTab =
    isPersonalTab && activePersonalTab === "punchRecords";
  const isAvailabilityWeekTab =
    isPersonalTab && activePersonalTab === "availabilityWeek";
  const isScheduleManagementTab =
    isManagementTab && activeManagementTab === "schedule";
  const isHolidayManagementTab =
    isManagementTab && activeManagementTab === "holidays";
  const isLeaveManagementTab =
    isManagementTab && activeManagementTab === "leave";
  const isRequestsTab = isPersonalTab && activePersonalTab === "requests";
  const canViewManagedPunches = access.canViewAttendancePunchRecords;
  const isPunchManagementTab =
    isManagementTab && canViewManagedPunches && activeManagementTab === "punches";
  const sectionStores = isManagementMode ? managerStores : posEnabledStores;
  const employeeWeekStartDate = useMemo(
    () => getWeekStartDate(selectedDate),
    [selectedDate],
  );
  const todayDate = useMemo(() => toDateString(new Date()), []);
  const currentWeekStartDate = getWeekStartDate(todayDate);
  const [personalSheet, setPersonalSheet] = useState<"makeup" | "lateness">();
  const [shiftEndedInfo, setShiftEndedInfo] = useState<ShiftEndedInfo>();

  useEffect(() => {
    setSelectedStoreCode((current) => {
      // 设备绑定门店可能没有 POS 启用字段；它仍是查询作用域，但不能混入 Picker 候选。
      return resolveScopedStoreCode({
        currentStoreCode: current,
        persistedStoreCode: rememberedStoreCode,
        deviceBoundStoreCode: deviceBoundStore?.storeCode,
        isDeviceMode,
        stores: sectionStores,
      }) ?? sectionStores[0]?.storeCode;
    });
  }, [deviceBoundStore?.storeCode, isDeviceMode, rememberedStoreCode, sectionStores]);

  useEffect(() => {
    if (mode !== "combined") {
      return;
    }

    if (!canViewAttendanceManagement && activeMainTab !== "personal") {
      setActiveMainTab("personal");
    }
  }, [activeMainTab, canViewAttendanceManagement, mode]);

  const showMessage = useCallback((message: string) => {
    setSnackbarUndo(null);
    setSnackbarMessage(message);
    setSnackbarVisible(true);
  }, []);

  useEffect(() => {
    if (isAuthenticated && user) {
      return;
    }
    showMessage(t("messages.loginRequired"));
    router.navigate("/(shell)/settings");
  }, [isAuthenticated, router, showMessage, t, user]);

  const todayQuery = useQuery({
    queryKey: attendanceKeys.today(selectedStoreCode, selectedDate),
    queryFn: () => getMyAttendanceToday(selectedStoreCode, selectedDate),
    // 扫码期间统一由 fetchQuery 获取二维码门店状态，切店不能再发起重复的今日请求。
    enabled: Boolean(isAuthenticated && user && isPunchRecordsTab
      && (!attendanceScannerSubmitting || punchStage === "tracking")),
  });
  const weekQuery = useQuery({
    queryKey: attendanceKeys.week(selectedStoreCode, employeeWeekStartDate),
    queryFn: () =>
      getMyAttendanceWeek(selectedStoreCode, employeeWeekStartDate),
    // 打卡页的本周日期条与「下一个班」也用这份数据。
    enabled: Boolean(isAuthenticated && user && (isAvailabilityWeekTab || isPunchRecordsTab)),
  });
  const storeWeekQuery = useQuery({
    queryKey: ["attendance", "my", "store-week", selectedStoreCode ?? "all", employeeWeekStartDate],
    queryFn: () => getMyStoreWeek(selectedStoreCode, employeeWeekStartDate),
    // 只在「我的排班 → 整店排班」打开时才请求，平时不多一个请求。
    enabled: Boolean(isAuthenticated && user && isAvailabilityWeekTab && myScheduleScope === "store"),
  });
  const availabilityQuery = useQuery({
    queryKey: attendanceKeys.availability(
      selectedStoreCode,
      employeeWeekStartDate,
    ),
    queryFn: () => getMyAvailability(selectedStoreCode, employeeWeekStartDate),
    enabled: Boolean(isAuthenticated && user && isAvailabilityWeekTab),
  });
  const approvalsQuery = useQuery({
    queryKey: attendanceKeys.approvals(selectedStoreCode),
    // 打开审核即触发后端对账（近 14 天排班补生成漏下班 / 加班），返回列表与新增条数。
    queryFn: () => getPendingApprovalBoard(selectedStoreCode),
    // 页签上要显示待审数量，所以管理页任一页签都拉取。
    enabled: Boolean(isAuthenticated && user && isManagementTab),
  });
  const processedApprovalsQuery = useQuery({
    queryKey: ["attendance", "approvals", "processed", selectedStoreCode ?? "all"],
    queryFn: () => getProcessedApprovals(selectedStoreCode),
    enabled: Boolean(isAuthenticated && user && isManagementTab && processedApprovalsRequested),
  });
  // 排班与登记请假只需要本店员工身份，走考勤自己的接口，避免要求用户管理权限 Users.View。
  const storeUsersQuery = useQuery({
    queryKey: ["attendance", "employees", selectedStoreCode ?? ""],
    queryFn: () => getAttendanceEmployees(selectedStoreCode!),
    enabled: Boolean(
      isAuthenticated && user && selectedStoreCode
        && (isScheduleManagementTab || (isLeaveManagementTab && leaveRegisterVisible)),
    ),
  });
  const managerSchedulesQuery = useQuery({
    queryKey: attendanceKeys.schedulesWeek(
      selectedStoreCode,
      managerWeekStartDate,
    ),
    queryFn: () =>
      getAttendanceSchedulesWeek({
        storeCode: selectedStoreCode,
        weekStartDate: managerWeekStartDate,
      }),
    enabled: Boolean(
      isAuthenticated && user && isScheduleManagementTab && selectedStoreCode,
    ),
  });
  // 排班网格的「可」标记：本店员工本周可上班时间。失败只是不显示标记，不并入 managerLoadError。
  const managedAvailabilityQuery = useQuery({
    queryKey: [
      "attendance",
      "availability",
      "managed",
      selectedStoreCode ?? "",
      managerWeekStartDate,
    ],
    queryFn: () =>
      getManagedAvailability({
        storeCode: selectedStoreCode!,
        weekStartDate: managerWeekStartDate,
      }),
    enabled: Boolean(
      isAuthenticated && user && isScheduleManagementTab && selectedStoreCode,
    ),
  });
  // 本周有打卡的排班：周排班接口不带打卡汇总，店长要靠它判断哪些班次不能移动 / 复制。
  // 需要打卡查看权限；没有权限 / 失败只是「无法确认」，网格按保守规则锁今天及以前的班次。
  const managedPunchScheduleGuidsQuery = useQuery({
    queryKey: ["attendance", "punches", "week-schedule-guids", selectedStoreCode ?? "", managerWeekStartDate],
    queryFn: () =>
      getAttendancePunchScheduleGuids({
        storeCode: selectedStoreCode!,
        fromDate: managerWeekStartDate,
        toDate: shiftDate(managerWeekStartDate, 6),
      }),
    enabled: Boolean(
      isAuthenticated && user && isScheduleManagementTab && selectedStoreCode && canViewManagedPunches,
    ),
    retry: false,
  });
  const managedPunchScheduleGuids = useMemo(
    () => new Set(managedPunchScheduleGuidsQuery.data ?? []),
    [managedPunchScheduleGuidsQuery.data],
  );
  const holidaysQuery = useQuery({
    queryKey: attendanceKeys.holidays(selectedStoreCode),
    queryFn: () => getAttendanceHolidays({ storeCode: selectedStoreCode }),
    enabled: Boolean(
      isAuthenticated && user && isHolidayManagementTab && selectedStoreCode,
    ),
  });

  const invalidateEmployeeData = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["attendance", "my", "today"],
      }),
      queryClient.invalidateQueries({ queryKey: ["attendance", "my", "week"] }),
      queryClient.invalidateQueries({
        queryKey: ["attendance", "my", "availability"],
      }),
    ]);
  }, [queryClient]);

  const invalidateScheduleManagementData = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["attendance", "schedules", "week"],
      }),
      invalidateEmployeeData(),
    ]);
  }, [invalidateEmployeeData, queryClient]);

  const invalidateHolidayManagementData = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["attendance", "holidays"] }),
      invalidateScheduleManagementData(),
    ]);
  }, [invalidateScheduleManagementData, queryClient]);

  const punchMutation = useMutation({
    mutationFn: punchAttendance,
  });

  const previewPunchAdjustmentMutation = useMutation({
    mutationFn: previewMyAttendancePunchAdjustment,
  });

  const createPunchAdjustmentMutation = useMutation({
    mutationFn: createMyAttendancePunchAdjustment,
    onSuccess: async (adjustment) => {
      await invalidateEmployeeData();
      showMessage(
        adjustment.status.toLowerCase() === "applied"
          ? t("messages.adjustmentApplied")
          : t("messages.adjustmentSubmitted"),
      );
    },
  });

  // 当班一键开始/结束休息：成功后刷新今日状态，让用餐区、计时和下班前的核对都用最新数据。
  const mealBreakMutation = useMutation({
    mutationFn: ({ action, storeCode }: { action: "start" | "end"; storeCode: string }) =>
      action === "start" ? startMyMealBreak(storeCode) : endMyMealBreak(storeCode),
    onSuccess: async (_state, variables) => {
      showMessage(t(variables.action === "start" ? "messages.mealBreakStarted" : "messages.mealBreakEnded"));
      await queryClient.invalidateQueries({ queryKey: ["attendance", "my", "today"] });
    },
    onError: (error) => {
      const errorKey = getAttendancePunchErrorKey(getAttendancePunchErrorCode(error));
      showMessage(errorKey ? t(errorKey) : getErrorMessage(error, "messages.mealBreakFailed"));
    },
  });

  const createAvailabilityMutation = useMutation({
    mutationFn: createAvailabilityBatch,
    retry: false,
    onSuccess: () => {
      showMessage(t("messages.availabilitySaved"));
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.saveFailed"),
      ),
    onSettled: () => { void invalidateEmployeeData(); },
  });

  const updateAvailabilityMutation = useMutation({
    mutationFn: ({
      availabilityGuid,
      payload,
    }: {
      availabilityGuid: string;
      payload: AttendanceAvailabilityPayload;
    }) => updateAvailability(availabilityGuid, payload),
    retry: false,
    onSuccess: () => {
      showMessage(t("messages.availabilitySaved"));
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.saveFailed"),
      ),
    onSettled: () => { void invalidateEmployeeData(); },
  });

  const cancelAvailabilityMutation = useMutation({
    mutationFn: cancelAvailability,
    onSuccess: async () => {
      await invalidateEmployeeData();
      showMessage(t("messages.availabilityCancelled"));
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.cancelFailed"),
      ),
  });

  // 审核失败：认识的错误码（缺勤已自动取消 / 缺勤不能驳回）给本地文案；
  // 后端已自动取消的待审（NO_SHOW_RESOLVED）顺手刷新列表，让卡片消失。
  const handleApprovalError = (error: unknown) => {
    const code = getAttendancePunchErrorCode(error);
    const key = getAttendanceApprovalErrorKey(code);
    showMessage(key ? t(key) : getErrorMessage(error, "messages.approvalFailed"));
    if (shouldRefreshAfterApprovalError(code)) {
      void queryClient.invalidateQueries({ queryKey: ["attendance", "approvals"] });
      void invalidateEmployeeData();
    }
  };

  const approveMutation = useMutation({
    mutationFn: approveAttendanceApproval,
    onSuccess: async () => {
      // 待审与已处理两个列表，连同工时统计、补工时合计一起刷新。
      await invalidateAfterWorkTimeChange(queryClient);
      await invalidateEmployeeData();
      showMessage(t("messages.approvalApproved"));
    },
    onError: (error) => handleApprovalError(error),
  });

  const rejectMutation = useMutation({
    mutationFn: rejectAttendanceApproval,
    onSuccess: async () => {
      // 待审与已处理两个列表，连同工时统计、补工时合计一起刷新。
      await invalidateAfterWorkTimeChange(queryClient);
      await invalidateEmployeeData();
      showMessage(t("messages.approvalRejected"));
    },
    onError: (error) => handleApprovalError(error),
  });

  const createScheduleMutation = useMutation({
    mutationFn: createAttendanceSchedule,
    onSuccess: async (schedule) => {
      await invalidateScheduleManagementData();
      const count = schedule.minorCompliance?.findings.length ?? 0;
      showMessage(count > 0 ? t("minorCompliance.scheduleSavedWithWarnings", { count }) : t("messages.scheduleSaved"));
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.saveFailed"),
      ),
  });

  // 批量排班：依次新建（后端按员工+日期加锁并校验重叠），全部完成后只刷新一次、只提示一次。
  const createScheduleBatchMutation = useMutation({
    mutationFn: (payloads: AttendanceSchedulePayload[]) =>
      runSequentialBatch(payloads, createAttendanceSchedule),
    onSuccess: async ({ succeeded, failures }) => {
      await invalidateScheduleManagementData();
      if (!failures.length) {
        showMessage(t("messages.scheduleBatchSaved", { count: succeeded }));
        return;
      }
      showMessage(
        t("messages.scheduleBatchPartial", {
          succeeded,
          failed: failures.length,
          reason: getErrorMessage(failures[0].error, "messages.saveFailed"),
        }),
      );
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.saveFailed"),
      ),
  });

  const updateScheduleMutation = useMutation({
    mutationFn: ({
      scheduleGuid,
      payload,
    }: {
      scheduleGuid: string;
      payload: AttendanceScheduleUpdatePayload;
    }) => updateAttendanceSchedule(scheduleGuid, payload),
    onSuccess: async (schedule) => {
      await invalidateScheduleManagementData();
      const count = schedule.minorCompliance?.findings.length ?? 0;
      showMessage(count > 0 ? t("minorCompliance.scheduleSavedWithWarnings", { count }) : t("messages.scheduleSaved"));
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.saveFailed"),
      ),
  });

  const deleteScheduleMutation = useMutation({
    mutationFn: deleteAttendanceSchedule,
    onSuccess: async () => {
      await invalidateScheduleManagementData();
      showMessage(t("messages.scheduleDeleted"));
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.cancelFailed"),
      ),
  });

  // 点选目标格放下：移动 / 复制 / 常用班次添加（换员工 = 新建 + 删除，见 executePlacement）。成功后给 8 秒「撤销」。
  const placeShiftMutation = useMutation({
    mutationFn: ({ source, target }: { source: PlacementSource; target: PlacementTargetCell }) =>
      executePlacement(
        {
          createSchedule: createAttendanceSchedule,
          updateSchedule: updateAttendanceSchedule,
          deleteSchedule: deleteAttendanceSchedule,
          restoreSchedule: restoreAttendanceSchedule,
        },
        source,
        target,
      ).then((result) => ({ result, target })),
    onSuccess: async ({ result, target }) => {
      await invalidateScheduleManagementData();
      const name = storeUsersQuery.data?.find((item) => item.userGUID === target.userGuid);
      const params = {
        name: name ? (name.fullName || name.username || target.userGuid) : target.userGuid,
        date: target.workDate.slice(5),
      };
      if (result.outcome === "transferDeleteFailed") {
        showMessage(t("scheduleManagement.placement.transferDeleteFailed"));
        return;
      }
      const text = `${t(`scheduleManagement.placement.${result.outcome}`, params)}${
        result.downgraded ? t("scheduleManagement.placement.downgradedSuffix") : ""
      }`;
      showMessage(text);
      const { undo } = result;
      if (undo) {
        setSnackbarUndo(() => async () => {
          try {
            await undo();
            await invalidateScheduleManagementData();
            showMessage(t("scheduleManagement.placement.undone"));
          } catch {
            await invalidateScheduleManagementData();
            showMessage(t("scheduleManagement.placement.undoFailed"));
          }
        });
      }
    },
    onError: async (error) => {
      await invalidateScheduleManagementData();
      showMessage(
        t("scheduleManagement.placement.failed", {
          reason: getErrorMessage(error, "messages.saveFailed"),
        }),
      );
    },
  });

  const publishWeekMutation = useMutation({
    mutationFn: publishAttendanceSchedulesWeek,
    onSuccess: async () => {
      await invalidateScheduleManagementData();
      showMessage(t("messages.weekPublished"));
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.publishFailed"),
      ),
  });

  // 复制上周排班到当前周：新班次为草稿，目标周同人同日已有班次由后端跳过。
  const copyScheduleWeekMutation = useMutation({
    mutationFn: copyAttendanceScheduleWeek,
    onSuccess: async (result) => {
      await invalidateScheduleManagementData();
      showMessage(
        t("scheduleManagement.copyWeekResult", {
          created: result.createdCount,
          skipped: result.skippedCount,
        }),
      );
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "scheduleManagement.copyWeekFailed"),
      ),
  });

  const createHolidayMutation = useMutation({
    mutationFn: createAttendanceHoliday,
    onSuccess: async () => {
      await invalidateHolidayManagementData();
      showMessage(t("messages.holidaySaved"));
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.saveFailed"),
      ),
  });

  const updateHolidayMutation = useMutation({
    mutationFn: ({
      holidayGuid,
      payload,
    }: {
      holidayGuid: string;
      payload: AttendanceStoreHolidayPayload;
    }) => updateAttendanceHoliday(holidayGuid, payload),
    onSuccess: async () => {
      await invalidateHolidayManagementData();
      showMessage(t("messages.holidaySaved"));
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.saveFailed"),
      ),
  });

  const deleteHolidayMutation = useMutation({
    mutationFn: deleteAttendanceHoliday,
    onSuccess: async () => {
      await invalidateHolidayManagementData();
      showMessage(t("messages.holidayDeleted"));
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.cancelFailed"),
      ),
  });
  const syncHolidayMutation = useMutation({
    mutationFn: syncAttendanceHolidays,
    onSuccess: async (result) => {
      await invalidateHolidayManagementData();
      showMessage(
        t("messages.holidaySyncSuccess", {
          count: result.syncedCount,
          defaultValue: `Synced ${result.syncedCount} public holidays.`,
        }),
      );
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.saveFailed"),
      ),
  });

  const createManagedLeaveMutation = useMutation({
    mutationFn: createManagedLeaveRequest,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["attendance", "approvals", "pending"],
      });
      showMessage(t("messages.leaveSubmitted"));
    },
    onError: (error) =>
      showMessage(
        getErrorMessage(error, "messages.saveFailed"),
      ),
  });

  const isPersonalRefreshing = isPunchRecordsTab
    ? todayQuery.isRefetching
    : weekQuery.isRefetching || availabilityQuery.isRefetching || storeWeekQuery.isRefetching;
  const isManagementRefreshing =
    (isScheduleManagementTab &&
      (managerSchedulesQuery.isRefetching || storeUsersQuery.isRefetching)) ||
    (isHolidayManagementTab && holidaysQuery.isRefetching) ||
    (isLeaveManagementTab &&
      (approvalsQuery.isRefetching || storeUsersQuery.isRefetching));
  const isRefreshing = isPersonalTab
    ? isPersonalRefreshing
    : isManagementRefreshing;

  const isAvailabilityBusy =
    createAvailabilityMutation.isPending ||
    updateAvailabilityMutation.isPending ||
    cancelAvailabilityMutation.isPending;
  const isAdjustmentBusy =
    previewPunchAdjustmentMutation.isPending ||
    createPunchAdjustmentMutation.isPending;
  const isApprovalBusy = approveMutation.isPending || rejectMutation.isPending;
  const isScheduleBusy =
    createScheduleMutation.isPending ||
    createScheduleBatchMutation.isPending ||
    updateScheduleMutation.isPending ||
    deleteScheduleMutation.isPending ||
    placeShiftMutation.isPending ||
    publishWeekMutation.isPending;
  const isHolidayBusy =
    createHolidayMutation.isPending ||
    updateHolidayMutation.isPending ||
    deleteHolidayMutation.isPending ||
    syncHolidayMutation.isPending;
  const isLeaveBusy = createManagedLeaveMutation.isPending;

  const employeeInitialLoading =
    (isPunchRecordsTab && todayQuery.isLoading) ||
    (isAvailabilityWeekTab &&
      (weekQuery.isLoading || availabilityQuery.isLoading));
  const employeeLoadError = isPunchRecordsTab
    ? todayQuery.error
    : isAvailabilityWeekTab
      ? weekQuery.error || availabilityQuery.error
      : null;
  const isManagementContentLoading =
    (isHolidayManagementTab && holidaysQuery.isLoading) ||
    (isLeaveManagementTab && approvalsQuery.isLoading);
  const managerLoadError =
    (isScheduleManagementTab &&
      (storeUsersQuery.error || managerSchedulesQuery.error)) ||
    (isHolidayManagementTab && holidaysQuery.error) ||
    // 员工列表只服务「登记请假」，它的错误在登记区域内提示，不挡住审核列表。
    (isLeaveManagementTab && approvalsQuery.error);

  const nextShift = useMemo(() => nextShiftAfter(weekQuery.data, todayDate), [todayDate, weekQuery.data]);
  const pendingApprovals = useMemo(
    () => approvalsQuery.data?.items ?? [],
    [approvalsQuery.data],
  );

  const selectedStore = useMemo(
    () => findStoreByCode(stores, selectedStoreCode),
    [selectedStoreCode, stores],
  );
  const selectedStoreName = useMemo(
    () => selectedStore?.storeName,
    [selectedStore],
  );
  const selectedHolidayJurisdiction = useMemo(
    () =>
      normalizeAustralianHolidayJurisdiction(selectedStore?.stateCode) ??
      resolveAustralianHolidayJurisdiction(selectedStore?.postcode) ??
      null,
    [selectedStore?.postcode, selectedStore?.stateCode],
  );
  const canSyncHolidayManagement = Boolean(
    canEditAttendanceHoliday && selectedStoreCode,
  );
  const holidaySyncDisabledReason = useMemo(() => {
    if (!selectedStoreCode) {
      return t("holidayManagement.noStore");
    }

    return undefined;
  }, [selectedStoreCode, t]);
  const screenTitle =
    mode === "personal"
      ? t("tabs.personalAttendance")
      : mode === "management"
        ? t("tabs.attendanceManagement")
        : t("title");

  const handleSelectStore = useCallback(
    async (store: Store | null) => {
      if (!store) {
        return;
      }

      setSelectedStoreCode(store.storeCode);
      setStorePickerVisible(false);

      try {
        await selectStore(store);
      } catch (error) {
        console.warn("[attendance] failed to persist store selection", error);
      }
    },
    [selectStore],
  );

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.navigate("/(shell)/settings");
  }, [router]);

  const scopeSwitch = (
    <MyScheduleScopeSwitch value={myScheduleScope} onChange={setMyScheduleScope} />
  );

  const refresh = useCallback(async () => {
    try {
      await Promise.all([
        isPunchRecordsTab ? todayQuery.refetch() : Promise.resolve(),
        isAvailabilityWeekTab ? weekQuery.refetch() : Promise.resolve(),
        isAvailabilityWeekTab ? availabilityQuery.refetch() : Promise.resolve(),
        isAvailabilityWeekTab && myScheduleScope === "store" ? storeWeekQuery.refetch() : Promise.resolve(),
        isLeaveManagementTab ? approvalsQuery.refetch() : Promise.resolve(),
        (isScheduleManagementTab || isLeaveManagementTab) && selectedStoreCode
          ? storeUsersQuery.refetch()
          : Promise.resolve(),
        isScheduleManagementTab && selectedStoreCode
          ? managerSchedulesQuery.refetch()
          : Promise.resolve(),
        isScheduleManagementTab && selectedStoreCode
          ? managedAvailabilityQuery.refetch()
          : Promise.resolve(),
        isHolidayManagementTab && selectedStoreCode
          ? holidaysQuery.refetch()
          : Promise.resolve(),
        // 管理页的今日概况与打卡记录（含周红点）、本周工时一起刷新。
        isManagementTab && canViewManagedPunches
          ? queryClient.invalidateQueries({ queryKey: ["attendance", "managed", "records"] })
          : Promise.resolve(),
        isManagementTab && canViewManagedPunches
          ? queryClient.invalidateQueries({ queryKey: ["attendance", "payroll", "hours"] })
          : Promise.resolve(),
      ]);
    } catch (error) {
      showMessage(
        getErrorMessage(error, "messages.refreshFailed"),
      );
    }
  }, [
    approvalsQuery,
    availabilityQuery,
    canViewManagedPunches,
    holidaysQuery,
    isAvailabilityWeekTab,
    isManagementTab,
    isHolidayManagementTab,
    isLeaveManagementTab,
    isPunchRecordsTab,
    isScheduleManagementTab,
    managedAvailabilityQuery,
    managerSchedulesQuery,
    myScheduleScope,
    queryClient,
    selectedStoreCode,
    showMessage,
    storeUsersQuery,
    storeWeekQuery,
    t,
    todayQuery,
    weekQuery,
  ]);

  const withSelectedStore = <T extends { storeCode?: string }>(
    payload: T,
  ): T => ({
    ...payload,
    storeCode: payload.storeCode || selectedStoreCode,
  });

  // 进入打卡页时补传本机暂存的扫码打卡诊断（上次离线或未登录时没传出去的）；失败静默。
  useEffect(() => {
    void flushPunchDiagnostics();
  }, []);

  /**
   * 扫码下班前问「今天吃饭休息了吗」。放在打开扫码器之前：二维码与打卡授权都有有效期，
   * 扫完再让员工想会导致过期。返回 null 表示员工取消，本次不打开扫码器。
   */
  const confirmMealBeforeClockOut = useCallback(
    (meal: AttendanceMealState) =>
      new Promise<AttendanceMealCheckAnswer | null>((resolve) => {
        const missing = meal.missingCountIfClockOutNow;
        Alert.alert(
          t("mealCheck.title"),
          t("mealCheck.message", {
            count: missing,
            minutes: mealAddBackMinutes(missing),
          }),
          [
            {
              text: t("common:actions.cancel"),
              style: "cancel",
              onPress: () => resolve(null),
            },
            {
              text: t("mealCheck.notTaken"),
              onPress: () => resolve("notTaken"),
            },
            {
              text: t("mealCheck.taken"),
              onPress: () => resolve("taken"),
            },
          ],
          {
            cancelable: true,
            onDismiss: () => resolve(null),
          },
        );
      }),
    [t],
  );

  const openLocationSettings = useCallback(() => {
    // 只有用户明确选择前往设置时才离开 App，避免权限拒绝后自动跳转。
    void Linking.openSettings().catch(() => {
      showMessage(t("locationPermission.openSettingsFailed"));
    });
  }, [showMessage, t]);

  const showLocationPermissionSettingsPrompt = useCallback((kind: "denied" | "precise" = "denied") => {
    // precise：权限已给但只有大致位置，文案要指到系统设置里的「使用确切位置」开关。
    Alert.alert(
      t(kind === "precise" ? "locationPermission.preciseTitle" : "locationPermission.title"),
      t(kind === "precise" ? "locationPermission.preciseDescription" : "locationPermission.description"),
      [
        {
          text: t("common:actions.cancel"),
          style: "cancel",
        },
        {
          text: t("common:actions.goToSettings"),
          onPress: openLocationSettings,
        },
      ],
    );
  }, [openLocationSettings, t]);

  const pauseAttendanceScanner = (message: string) => {
    setAttendanceScannerError(message);
    setAttendanceScannerPaused(true);
  };

  const failAttendanceQrScan = (
    session: AttendanceQrScanSession,
    message: string,
  ) => {
    if (!attendanceScannerSessionGate.isActive(session)) return;
    pauseAttendanceScanner(message);
    attendanceScannerSessionGate.finishSubmitting(session);
    setAttendanceScannerSubmitting(false);
  };

  const hideAttendanceScannerForProcessing = () => {
    // 格式通过后只卸载相机，当前 session 继续保护后续异步链路。
    setAttendanceScannerVisible(false);
  };

  const failAttendanceQrProcessing = (
    session: AttendanceQrScanSession,
    message: string,
    silent = false,
  ) => {
    if (!attendanceScannerSessionGate.isActive(session)) return;
    if (!silent) showMessage(message);
    attendanceScannerSessionGate.finishSubmitting(session);
    attendanceScannerSessionGate.invalidate();
    attendanceScannerSessionRef.current = null;
    setAttendanceScannerSubmitting(false);
    setPunchStage(undefined);
    stopLocationCapture();
  };

  /**
   * 扫码解析 / 门店匹配 / 读取今日状态失败：此时还没走到定位和提交，什么都没保存，
   * 失败后必须让员工看见原因并能继续扫码。相机界面在处理期间已卸载，这里重新打开它，
   * 保持当前 session 与暂停态，在扫码界面上显示可复制的错误和「重试」按钮，
   * 而不是只弹一个页面底部的 Snackbar 就结束（员工看不到提示也回不到扫码）。
   */
  const failAttendanceQrReturnToScanner = (
    session: AttendanceQrScanSession,
    message: string,
  ) => {
    if (!attendanceScannerSessionGate.isActive(session)) return;
    // 暂停相机 + 显示错误 + 释放提交锁；点「重试」会开新 session 并恢复扫码。
    failAttendanceQrScan(session, message);
    setPunchStage(undefined);
    stopLocationCapture();
    setAttendanceScannerVisible(true);
  };

  const handleAttendanceQrScan = async (qrToken: string) => {
    const session = attendanceScannerSessionRef.current;
    const normalizedQrToken = normalizeAttendanceQrTokenInput(qrToken);
    if (!session
        || !attendanceScannerSessionGate.isActive(session)
        || !attendanceScannerSessionGate.tryStartSubmitting(session, normalizedQrToken)) {
      return;
    }
    setAttendanceScannerError("");
    setAttendanceScannerSubmitting(true);
    setPunchStage("validating");
    const timing = createAttendanceQrPerformance();
    // 诊断上报：失败发生在哪个阶段、业务错误码、HTTP 状态；严禁带入二维码 token、打卡授权凭证与请求体。
    const scanStartedAtMs = Date.now();
    appAwayTracker.reset(AppState.currentState ?? "active");
    const reportQrFailure = (
      stage: PunchDiagnosticEvent["stage"],
      error: unknown,
      extra: Partial<PunchDiagnosticEvent> = {},
    ) => reportPunchDiagnostic({
      stage,
      outcome: "failed",
      errorCode: getAttendancePunchErrorCode(error),
      httpStatus: readHttpStatus(error),
      errorMessage: error instanceof Error ? error.message : undefined,
      elapsedMs: Date.now() - scanStartedAtMs,
      stageMs: timing.durations(),
      appAway: appAwayTracker.snapshot(),
      ...extra,
    });
    try {
      validateAttendanceQrToken(normalizedQrToken);
    } catch (error) {
      const code = error instanceof Error ? error.message : undefined;
      reportQrFailure("format", error, { errorCode: code });
      failAttendanceQrScan(
        session,
        t(getAttendancePunchErrorKey(code) ?? "messages.qrFormatInvalid"),
      );
      return;
    }

    hideAttendanceScannerForProcessing();

    let resolvedQr;
    try {
      // 关键逻辑：客户端不解码身份，只信任后端解密并校验后的门店和设备。
      // 首个真实请求立即校验二维码，不能让 health 探测消耗 15 秒有效窗口。
      resolvedQr = await timing.measure("resolve", () => resolveAttendanceQr(normalizedQrToken));
    } catch (error) {
      if (!attendanceScannerSessionGate.isActive(session)) return;
      const code = getAttendancePunchErrorCode(error);
      if (code === "ATTENDANCE_QR_EXPIRED"
          && attendanceScannerSessionGate.resumeAfterExpired(session, normalizedQrToken)) {
        // 仅明确未提交的过期校验可自动恢复；同一旧码在相机 gate 之前过滤。
        resetAttendanceScannerUi();
        setAttendanceScannerError(t("scanner.waitingForFreshCode"));
        setAttendanceScannerVisible(true);
        return;
      }
      // 仅记录阶段与业务错误码，严禁输出二维码 token、请求体或完整响应。
      console.warn("[attendance] qr request failed", { stage: "resolve", code });
      reportQrFailure("resolve", error);
      const errorKey = getAttendancePunchErrorKey(code);
      failAttendanceQrReturnToScanner(
        session,
        errorKey ? t(errorKey) : getErrorMessage(error, "messages.punchFailed"),
      );
      return;
    }
    if (!attendanceScannerSessionGate.isActive(session)) return;

    let qrStore: Store;
    try {
      qrStore = resolveAttendanceQrStore(resolvedQr, stores);
    } catch (error) {
      const code = error instanceof Error ? error.message : undefined;
      reportQrFailure("store", error, { errorCode: code });
      failAttendanceQrReturnToScanner(
        session,
        t(getAttendancePunchErrorKey(code) ?? "messages.qrStoreForbidden"),
      );
      return;
    }
    let qrToday;
    try {
      // 必须读取二维码门店的实时状态，不能复用切店前闭包里的 Today 数据。
      qrToday = await timing.measure("today", async () => {
        const queryKey = attendanceKeys.today(qrStore.storeCode, todayDate);
        await queryClient.cancelQueries({ queryKey, exact: true });
        const request = queryClient.fetchQuery({
          queryKey,
          queryFn: () => getMyAttendanceToday(qrStore.storeCode, todayDate),
          staleTime: 0,
          // 保持原直接请求的失败行为，避免继承全局重试而额外拖长扫码等待。
          retry: false,
        });
        const [, today] = await Promise.all([handleSelectStore(qrStore), request]);
        return today;
      });
    } catch (error) {
      if (attendanceScannerSessionGate.isActive(session)) {
        reportQrFailure("today", error);
        failAttendanceQrReturnToScanner(
          session,
          getErrorMessage(error, "messages.qrNetworkRequired"),
        );
      }
      return;
    }
    if (!attendanceScannerSessionGate.isActive(session)) return;
    setPunchStage("locating");
    let latestVerification: AttendancePunchVerificationState | undefined;
    const preparation = await prepareAttendanceQrPunch({
      isActive: () => attendanceScannerSessionGate.isActive(session),
      refreshVerification: async () => {
        // resolve 和 today 的成功响应已证明联网，直接复用本次会话的新鲜定位。
        latestVerification = await timing.measure("location", () => refreshVerification({ networkVerified: true }));
        return latestVerification;
      },
    });
    if (preparation.status === "stale") return;
    if (preparation.status !== "ready") {
      // 诊断：定位准备没通过（GPS / 网络），连同当时系统给出的权限读数一起上报。
      const failedVerification = latestVerification;
      // 耗时和离开前台的读数要在失败这一刻取，不能等权限读数的异步回来再取。
      const locatingStageMs = timing.durations();
      const locatingAppAway = appAwayTracker.snapshot();
      void readLocationPermissionSnapshot().then((permissionAfter) => reportPunchDiagnostic({
        stage: "locating",
        outcome: "failed",
        reason: preparation.status,
        punchType: qrToday.nextPunchType,
        elapsedMs: Date.now() - scanStartedAtMs,
        stageMs: locatingStageMs,
        appAway: locatingAppAway,
        permissionAfter,
        ...(failedVerification
          ? {
              verification: {
                locationStatus: failedVerification.location.status,
                locationReason: failedVerification.location.reason,
                locationPermission: failedVerification.location.permissionStatus,
                networkStatus: failedVerification.network.status,
                networkVerification: failedVerification.network.verificationStatus,
              },
            }
          : {}),
      }));
      if (preparation.status === "gpsRequired"
          && latestVerification?.location.reason === "interrupted") {
        // 员工扫完码、定位还没拿到就切走或锁屏了：打卡没有提交，授权凭证也已过期。
        // 回到扫码界面并把原因写在上面，点「重新扫描」即可重来，不能只弹一句「信号不好」。
        failAttendanceQrReturnToScanner(session, t("messages.qrPunchInterrupted"));
        return;
      }
      const preciseRequired = preparation.status === "gpsRequired"
        && latestVerification?.location.reason === "preciseRequired";
      if (preciseRequired) {
        // 只有大致位置：引导去系统设置打开「使用确切位置」，不能让员工以为是信号问题。
        showLocationPermissionSettingsPrompt("precise");
      } else if (preparation.status === "gpsRequired"
          && latestVerification?.location.status === "permissionDenied") {
        // 前台定位被拒绝时，同样引导用户前往系统设置恢复授权。
        showLocationPermissionSettingsPrompt();
      }
      const messageKey = preparation.status === "gpsRequired"
        ? preciseRequired
          ? "messages.qrPreciseLocationRequired"
          : latestVerification?.location.reason === "timeout"
            ? "messages.qrGpsTimeout"
            : "messages.qrGpsRequired"
        : "messages.qrNetworkRequired";
      failAttendanceQrProcessing(session, t(messageKey));
      return;
    }

    let result: AttendancePunchMutationResult;
    try {
      stopLocationCapture();
      setPunchStage("saving");
      result = await timing.measure("punch", () => punchMutation.mutateAsync(
        buildAttendanceQrPunchPayload(
          normalizedQrToken,
          resolvedQr.punchAuthorizationToken,
          preparation.verification.payload,
          // 只有下班才带用餐回答；上班卡即使误带，后端也会忽略。
          qrToday.nextPunchType === "ClockOut" ? pendingMealDeclarationRef.current : undefined,
          qrToday.nextPunchType,
        ),
      ));
    } catch (error) {
      // 提交失败不论会话是否还有效都要记：服务端业务失败是 HTTP 200，nginx 与后端日志都看不到。
      reportQrFailure("punch", error, { punchType: qrToday.nextPunchType });
      if (attendanceScannerSessionGate.isActive(session)) {
        const errorCode = getAttendancePunchErrorCode(error);
        const errorKey = getAttendancePunchErrorKey(errorCode, qrToday.nextPunchType);
        const shiftEnded = errorCode === "SHIFT_ENDED_NO_PUNCH";
        failAttendanceQrProcessing(
          session,
          errorKey ? t(errorKey) : getErrorMessage(error, "messages.punchFailed"),
          // 整班没打卡、下班后才扫码：用整页说明代替一闪而过的提示条。
          shiftEnded,
        );
        if (shiftEnded) {
          const now = new Date();
          const scannedAt = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
          const shift = findEndedShift(qrToday, qrStore.storeCode, scannedAt);
          setShiftEndedInfo({ scannedAt, schedule: shift ? `${shift.startTime}–${shift.endTime}` : undefined });
          void invalidateEmployeeData();
        }
      }
      return;
    }

    try {
      await completeAttendancePostSave({
        notifySaved: () => {
          playAttendancePunchSuccessSound();
          timing.saved();
          if (!attendanceScannerSessionGate.isActive(session)) return;
          setLastQrPunch(result);
          setPunchStage("tracking");
          pendingMealDeclarationRef.current = undefined;
          const punchTypeLabel = t(`punchTypes.${result.punchType}`, result.punchType);
          // 声明没休息时告诉员工已提交店长审核，免得以为工时被白扣。
          showMessage(isMealClaimPendingReview(result.mealClaim)
            ? t("messages.mealClaimSubmitted", {
                punchType: punchTypeLabel,
                count: result.mealClaim?.notTakenCount ?? 0,
                minutes: result.mealClaim?.claimedMinutes ?? 0,
              })
            : t("messages.qrPunchSuccess", { punchType: punchTypeLabel }));
        },
        refresh: () => {
          refreshIntercomAfterPunch(queryClient);
          // 打卡决定临时权限能不能用：上班后临时页面出现，下班后收回。自己容错，不拖慢打卡后的刷新。
          void refreshTemporaryAccessAfterPunch();
          return timing.measure("refresh", invalidateEmployeeData);
        },
        onRefreshError: () => console.warn("[attendance] saved punch refresh failed"),
        // 班中后台定位已取消：上班不再启动任何后台任务；下班时兜底停掉旧版本可能留下的任务。
        // 服务端成功后必须跑完，不受 UI 会话失效影响；失败不影响已保存的打卡，也无需员工处理。
        track: () => timing.measure("tracking", async () => {
          await applyAttendanceTrackingLifecycle(result, {
            stop: () => stopAttendanceLocationTracking().catch((error) => {
              console.warn("[attendance] 下班停止旧版班中定位失败", error);
            }),
          });
          // 上班记下「正在上班」标记（之后每次回前台在前台取一次位置）；下班删除标记。永不抛错。
          await syncForegroundShiftLocationContext(result);
        }),
      });
    } catch (error) {
      // 打卡已保存成功；保存后的展示 / 清理环节出错只记日志，不再向员工报「定位启动失败」类提示。
      console.warn("[attendance] 打卡保存后的收尾步骤失败", error);
    }
    if (!attendanceScannerSessionGate.isActive(session)) return;

    closeAttendanceScanner(true);
  };

  const attendanceCameraScan = useCameraScan({
    disabled: !shouldEnableAttendanceQrScanning({
      isVisible: attendanceScannerVisible,
      isSubmitting: attendanceScannerSubmitting,
      isPaused: attendanceScannerPaused,
    }),
    ignoreWhileProcessing: true,
    singleScanUntilReset: true,
    resetKey: `${attendanceScannerVisible}:${attendanceScannerResetNonce}`,
    onBarcode: handleAttendanceQrScan,
  });

  const resetAttendanceScannerUi = () => {
    setAttendanceScannerError("");
    setAttendanceScannerPaused(false);
    setAttendanceScannerSubmitting(false);
    setPunchStage(undefined);
    setAttendanceScannerResetNonce((value) => value + 1);
  };

  const beginAttendanceScannerSession = () => {
    attendanceScannerSessionRef.current = attendanceScannerSessionGate.begin();
    resetAttendanceScannerUi();
    prewarmLocation();
  };

  const closeAttendanceScanner = (force = false) => {
    const session = attendanceScannerSessionRef.current;
    if (!force && session && attendanceScannerSessionGate.isSubmitting(session)) return;
    attendanceScannerSessionGate.invalidate();
    attendanceScannerSessionRef.current = null;
    // 关闭扫码器即放弃本次下班，下次点下班重新核对用餐。
    pendingMealDeclarationRef.current = undefined;
    setAttendanceScannerVisible(false);
    resetAttendanceScannerUi();
    stopLocationCapture();
  };

  const requestAttendanceCameraPermission = async () => {
    const session = attendanceScannerSessionRef.current;
    if (!session) return false;
    const permission = await attendanceCameraScan.requestPermission();
    if (!attendanceScannerSessionGate.isActive(session)) return false;
    if (permission.granted) {
      resetAttendanceScannerUi();
    } else {
      pauseAttendanceScanner(t("messages.qrCameraPermissionRequired"));
    }
    return permission.granted;
  };

  const retryAttendanceScan = async () => {
    const session = attendanceScannerSessionRef.current;
    if (session && attendanceScannerSessionGate.isSubmitting(session)) return;
    beginAttendanceScannerSession();
    if (!attendanceCameraScan.permission?.granted) {
      await requestAttendanceCameraPermission();
    }
  };

  /**
   * 扫码前的用餐核对。只有当前排班有用餐要求、且正在上班时才刷新一次今日状态：
   * 缓存里的「此刻下班缺几次」是上次请求时算的，可能已过时。刷新失败时沿用缓存，不能挡住下班。
   * 返回 "cancelled" 表示员工在确认框里取消；undefined 表示无需声明（上班、不缺休息、旧后端）。
   */
  const resolveClockOutMealDeclaration = async (): Promise<AttendanceMealDeclaration | undefined | "cancelled"> => {
    if (selectedDate !== todayDate || !findActiveMealSession(todayQuery.data?.scheduleSessions)) {
      return undefined;
    }
    let today = todayQuery.data;
    try {
      today = await queryClient.fetchQuery({
        queryKey: attendanceKeys.today(selectedStoreCode, todayDate),
        queryFn: () => getMyAttendanceToday(selectedStoreCode, todayDate),
        staleTime: 0,
        retry: false,
      });
    } catch {
      // 网络抖动时沿用缓存判断；后端在下班时仍会自己重算缺口。
    }
    const meal = findActiveMealSession(today?.scheduleSessions)?.meal;
    if (!meal || !shouldConfirmMealBeforeClockOut(meal)) return undefined;
    const answer = await confirmMealBeforeClockOut(meal);
    if (!answer) return "cancelled";
    return buildAttendanceMealDeclaration(answer, meal.missingCountIfClockOutNow);
  };

  const openAttendanceScanner = async () => {
    if (isPreparingScan) return;
    setIsPreparingScan(true);
    let declaration: AttendanceMealDeclaration | undefined | "cancelled";
    try {
      declaration = await resolveClockOutMealDeclaration();
    } finally {
      setIsPreparingScan(false);
    }
    if (declaration === "cancelled") return;
    beginAttendanceScannerSession();
    pendingMealDeclarationRef.current = declaration;
    setAttendanceScannerVisible(true);
    if (!attendanceCameraScan.permission?.granted) {
      await requestAttendanceCameraPermission();
    }
  };

  const handleCreateSchedule = (payload: AttendanceSchedulePayload) => {
    createScheduleMutation.mutate(payload);
  };

  const handlePublishWeek = () => {
    if (!selectedStoreCode) {
      showMessage(t("messages.selectStoreFirst"));
      return;
    }

    publishWeekMutation.mutate({
      storeCode: selectedStoreCode,
      weekStartDate: managerWeekStartDate,
    });
  };

  const handleCreateHoliday = (payload: AttendanceStoreHolidayPayload) => {
    const payloadWithStore = withSelectedStore(payload);
    if (!payloadWithStore.storeCode) {
      showMessage(t("messages.selectStoreFirst"));
      return;
    }

    createHolidayMutation.mutate(payloadWithStore);
  };

  const handleUpdateHoliday = (
    holidayGuid: string,
    payload: AttendanceStoreHolidayPayload,
  ) => {
    const payloadWithStore = withSelectedStore(payload);
    if (!payloadWithStore.storeCode) {
      showMessage(t("messages.selectStoreFirst"));
      return;
    }

    updateHolidayMutation.mutate({ holidayGuid, payload: payloadWithStore });
  };

  const handleSyncHolidays = () => {
    if (!selectedStoreCode) {
      showMessage(t("messages.selectStoreFirst"));
      return;
    }

    syncHolidayMutation.mutate({
      storeCode: selectedStoreCode,
      postcode: selectedStore?.postcode,
      jurisdiction: selectedHolidayJurisdiction ?? undefined,
      stateCode: selectedHolidayJurisdiction ?? undefined,
      daysAhead: PUBLIC_HOLIDAY_SYNC_DAYS_AHEAD,
    });
  };

  if (
    !isAuthenticated ||
    !user ||
    isHydratingSelection ||
    (employeeInitialLoading && !isAvailabilityWeekTab)
  ) {
    return (
      <SafeAreaView style={styles.container} edges={["top", "left", "right"]}>
        <View style={styles.centered}>
          <ActivityIndicator size="large" />
        </View>
        <Snackbar
          visible={snackbarVisible}
          onDismiss={() => setSnackbarVisible(false)}
        >
          {snackbarMessage}
        </Snackbar>
      </SafeAreaView>
    );
  }

  if (isPersonalTab && employeeLoadError && !isAvailabilityWeekTab) {
    return (
      <SafeAreaView style={styles.container} edges={["top", "left", "right"]}>
        <View style={styles.centered}>
          <EmptyState
            title={t("messages.loadFailed")}
            description={resolveLocalizedErrorMessage(employeeLoadError, {
              t,
              language,
              fallbackKey: "messages.loadFailed",
            })}
            primaryAction={{
              label: t("common:actions.retry"),
              icon: "refresh",
              onPress: () => void refresh(),
            }}
            secondaryAction={{
              label: t("common:actions.back"),
              icon: "arrow-left",
              onPress: handleBack,
            }}
          />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={["top", "left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        scrollEnabled={!isScheduleDragging}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => void refresh()}
          />
        }
      >
        {/* 管理模式：标题与门店胶囊一行，刷新靠下拉；个人考勤沿用原页头。 */}
        {isManagementMode ? (
          <ManagementTitleBar
            title={screenTitle}
            storeLabel={selectedStoreName || selectedStoreCode || "—"}
            canPickStore={!isManagementUnavailable && sectionStores.length > 1}
            onPickStore={() => setStorePickerVisible(true)}
          />
        ) : (
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text variant="headlineSmall" style={styles.screenTitle}>{screenTitle}</Text>
            <Text variant="bodyMedium" style={styles.muted}>
              {selectedStoreName || selectedStoreCode || t("subtitle")}
            </Text>
          </View>
          <Button
            compact
            mode="outlined"
            icon="refresh"
            onPress={() => void refresh()}
            disabled={isRefreshing}
          >
            {t("common:actions.refresh")}
          </Button>
        </View>
        )}

        {!isManagementMode && !isManagementUnavailable && sectionStores.length > 1 ? (
          <Button
            mode="outlined"
            icon="storefront-outline"
            onPress={() => setStorePickerVisible(true)}
            contentStyle={styles.storePickerButtonContent}
          >
            {selectedStoreName ||
              selectedStoreCode ||
              t("common:labels.selectStore")}
          </Button>
        ) : null}

        {canSwitchMainTabs ? (
          <SegmentedButtons
            value={activeMainTab}
            onValueChange={(value) =>
              setActiveMainTab(value as AttendanceMainTab)
            }
            buttons={[
              { value: "personal", label: t("tabs.personalAttendance") },
              { value: "management", label: t("tabs.attendanceManagement") },
            ]}
            style={styles.sectionTabs}
          />
        ) : null}

        {isPersonalTab ? (
          <>
            {/* 员工端页签：今天 / 我的排班 / 我的申请（下划线式，与考勤管理一致） */}
            <ManagementTabBar<PersonalAttendanceTab>
              value={activePersonalTab}
              onChange={setActivePersonalTab}
              tabs={[
                { key: "punchRecords", label: t("tabs.personal.today") },
                { key: "availabilityWeek", label: t("tabs.personal.mySchedule") },
                { key: "requests", label: t("tabs.personal.myRequests") },
              ]}
            />
            {isPunchRecordsTab ? (
              // 看过往日期后一键回到今天（今天才能打卡），与店长端打卡记录的「今天」快捷一致。
              // 本周日期条代替日期选择框：每天写自己的班，点哪天看哪天；看过往日期后一键回到今天（今天才能打卡）。
              <View style={styles.personalWeek}>
                <PersonalWeekStrip
                  weekStartDate={employeeWeekStartDate}
                  selectedDate={selectedDate}
                  today={todayDate}
                  week={weekQuery.data}
                  onSelect={setSelectedDate}
                  onPreviousWeek={() => setSelectedDate((current) => shiftDate(current, -7))}
                  onNextWeek={() => setSelectedDate((current) => shiftDate(current, 7))}
                />
                {selectedDate !== todayDate ? (
                  <Button
                    mode="text"
                    icon="calendar-today"
                    compact
                    onPress={() => setSelectedDate(todayDate)}
                    accessibilityLabel={t("datePicker.backToToday")}
                    style={styles.backToToday}
                  >
                    {t("datePicker.backToToday")}
                  </Button>
                ) : null}
              </View>
            ) : null}
            {isPunchRecordsTab ? (
              <>
                <TodayPunchCard
                title={
                  selectedDate === todayDate
                    ? t("sections.today")
                    : t("sections.selectedDay")
                }
                selectedDate={selectedDate}
                storeName={selectedStoreName}
                allowPunch={selectedDate === todayDate}
                today={todayQuery.data}
                isLoading={todayQuery.isFetching}
                isVerificationRefreshing={isRefreshingVerification}
                isPunching={attendanceScannerSubmitting || punchMutation.isPending || isPreparingScan}
                processingStage={punchStage}
                hasAuthorizedStores={stores.length > 0}
                verification={verification}
                lastQrPunch={lastQrPunch}
                onScan={() => void openAttendanceScanner()}
                isMealBreakBusy={mealBreakMutation.isPending}
                onStartMealBreak={(storeCode) => mealBreakMutation.mutate({ action: "start", storeCode })}
                onEndMealBreak={(storeCode) => mealBreakMutation.mutate({ action: "end", storeCode })}
                />
                <View style={styles.personalLinks}>
                <PunchAdjustmentCard
                  compact
                  style={styles.personalLinkTile}
                  today={todayQuery.data}
                  selectedDate={selectedDate}
                  storeCode={selectedStoreCode}
                  storeName={selectedStoreName}
                  // 本人补卡直接生效需要同时管理该店并持有补卡修改权限，与后端判定一致。
                  isManagerStore={Boolean(
                    access.canAdjustAttendancePunch &&
                    selectedStoreCode &&
                    managerStores.some((store) => store.storeCode === selectedStoreCode),
                  )}
                  isBusy={isAdjustmentBusy}
                  onPreview={(payload) => previewPunchAdjustmentMutation.mutateAsync(payload)}
                  onSubmit={async (payload) => {
                    await createPunchAdjustmentMutation.mutateAsync(payload);
                  }}
                />
                  {/* 请假：跳到「我的申请」页签里申请 */}
                  <Card
                    mode="outlined"
                    style={[styles.personalLeaveTile, styles.personalLinkTile]}
                    onPress={() => setActivePersonalTab("requests")}
                    accessibilityRole="button"
                  >
                    <Card.Content style={styles.personalLeaveContent}>
                      <Icon source="umbrella-outline" size={20} color={HB_COLORS.action} />
                      <View style={styles.personalLeaveText}>
                        <Text variant="titleSmall">{t("personal.leaveTile")}</Text>
                        <Text variant="bodySmall" style={styles.muted} numberOfLines={1}>{t("personal.leaveTileHint")}</Text>
                      </View>
                    </Card.Content>
                  </Card>
                </View>
                {/* 补工时进度和迟到早退记录：只在员工自己点开时看，不提醒、不推送。 */}
                <View style={styles.personalLinks}>
                  {([
                    ["makeup", "calendar-sync-outline", selectedDate >= currentWeekStartDate ? "weeklyMakeup.title" : "weeklyMakeup.pastTitle"],
                    ["lateness", "clock-alert-outline", "lateness.title"],
                  ] as const).map(([key, icon, titleKey]) => (
                    <Card
                      key={key}
                      mode="outlined"
                      style={[styles.personalLeaveTile, styles.personalLinkTile]}
                      onPress={() => setPersonalSheet(key)}
                      accessibilityRole="button"
                    >
                      <Card.Content style={styles.personalLeaveContent}>
                        <Icon source={icon} size={20} color={HB_COLORS.action} />
                        <View style={styles.personalLeaveText}>
                          <Text variant="titleSmall">{t(titleKey)}</Text>
                        </View>
                      </Card.Content>
                    </Card>
                  ))}
                </View>
                {personalSheet === "makeup" ? (
                  <WeeklyMakeupSheet
                    weekStart={employeeWeekStartDate}
                    title={t(selectedDate >= currentWeekStartDate ? "weeklyMakeup.title" : "weeklyMakeup.pastTitle")}
                    onDismiss={() => setPersonalSheet(undefined)}
                  />
                ) : null}
                {personalSheet === "lateness" ? <LatenessRecordsSheet onDismiss={() => setPersonalSheet(undefined)} /> : null}
                {nextShift && selectedDate === todayDate ? (
                  <PersonalNextShift schedule={nextShift} weekdayIndex={(new Date(`${nextShift.workDate.slice(0, 10)}T00:00:00Z`).getUTCDay() + 6) % 7} />
                ) : null}
              </>
            ) : null}
            {isAvailabilityWeekTab ? (
              <>
                {myScheduleScope === "store" ? (
                  <StoreWeekPanel
                    weekStartDate={employeeWeekStartDate}
                    today={todayDate}
                    storeCode={selectedStoreCode}
                    week={storeWeekQuery.data}
                    isLoading={storeWeekQuery.isLoading}
                    isError={storeWeekQuery.isError}
                    onRetry={() => void storeWeekQuery.refetch()}
                    onPreviousWeek={() => setSelectedDate((current) => shiftDate(current, -7))}
                    onNextWeek={() => setSelectedDate((current) => shiftDate(current, 7))}
                    onGoToMine={() => setMyScheduleScope("mine")}
                    scopeSwitch={scopeSwitch}
                  />
                ) : (
                  <>
                    {employeeLoadError ? (
                      <Text accessibilityRole="alert" style={styles.muted}>
                        {getErrorMessage(employeeLoadError, "messages.loadFailed")}
                      </Text>
                    ) : null}
                    <MySchedulePanel
                      weekStartDate={employeeWeekStartDate}
                      today={todayDate}
                      week={weekQuery.data}
                      availability={availabilityQuery.data ?? []}
                      isLoading={employeeInitialLoading}
                      onPreviousWeek={() => setSelectedDate((current) => shiftDate(current, -7))}
                      onNextWeek={() => setSelectedDate((current) => shiftDate(current, 7))}
                      onFillAvailability={(dates) => setAvailabilitySheet({ dates })}
                      onEditAvailability={(item) => setAvailabilitySheet({ dates: [item.workDate], item })}
                      onGoToToday={() => {
                        setSelectedDate(todayDate);
                        setActivePersonalTab("punchRecords");
                      }}
                      scopeSwitch={scopeSwitch}
                    />
                  </>
                )}
                <AvailabilitySheet
                  visible={availabilitySheet !== null}
                  weekStartDate={employeeWeekStartDate}
                  today={todayDate}
                  filledDates={(availabilityQuery.data ?? [])
                    .filter((item) => item.status.toLowerCase() !== "cancelled")
                    .map((item) => item.workDate.slice(0, 10))}
                  initialDates={availabilitySheet?.dates ?? []}
                  editingItem={availabilitySheet?.item}
                  isBusy={isAvailabilityBusy}
                  onCreate={(payload) =>
                    createAvailabilityMutation.mutateAsync(
                      withSelectedStore(payload),
                    )
                  }
                  onVerify={async (payload) => {
                    const confirmedDates = await verifyAvailabilityBatch(withSelectedStore(payload));
                    void invalidateEmployeeData();
                    return confirmedDates;
                  }}
                  onUpdate={(availabilityGuid, payload) =>
                    updateAvailabilityMutation.mutateAsync({
                      availabilityGuid,
                      payload: withSelectedStore(payload),
                    })
                  }
                  onCancelItem={(availabilityGuid) =>
                    cancelAvailabilityMutation.mutate(availabilityGuid)
                  }
                  onDismiss={() => setAvailabilitySheet(null)}
                />
              </>
            ) : null}
            {isRequestsTab ? (
              <MyRequestsPanel
                storeCode={selectedStoreCode}
                today={todayDate}
                canApplyLeave={access.canViewAttendancePersonal}
                onRequestCorrection={() => setActivePersonalTab("punchRecords")}
                onMessage={showMessage}
              />
            ) : null}
          </>
        ) : null}

        {isManagementUnavailable ? (
          <EmptyState
            title={t("messages.noManagedStoreTitle")}
            description={t("messages.noManagedStoreDescription")}
            primaryAction={{
              label: t("common:actions.goToSettings"),
              icon: "cog-outline",
              onPress: () => router.navigate("/(shell)/settings"),
            }}
          />
        ) : null}

        {isManagementTab && managerStores.length === 0 ? (
          <EmptyState
            title={t("messages.noManagedStoreTitle")}
            description={t("messages.noManagedStoreDescription")}
            primaryAction={{
              label: t("common:actions.goToSettings"),
              icon: "cog-outline",
              onPress: () => router.navigate("/(shell)/settings"),
            }}
          />
        ) : null}

        {/* 页签栏不随单个页签的加载错误消失，否则其他页签（如打卡记录）也无法进入 */}
        {isManagementTab && managerStores.length > 0 ? (
          <>
            {/* 今日概况：需要「查看管理分店打卡」权限（与打卡记录、工时统计同一权限）。 */}
            {canViewManagedPunches && selectedStoreCode ? (
              <AttendanceTodaySnapshot
                storeCode={selectedStoreCode}
                pendingCount={pendingApprovals.length}
                onOpenPunches={() => setActiveManagementTab("punches")}
                onOpenApprovals={() => setActiveManagementTab("leave")}
                onOpenHours={() =>
                  router.push({ pathname: "/(shell)/attendance-hours", params: { storeCode: selectedStoreCode } })
                }
              />
            ) : null}
            <ManagementTabBar<AttendanceManagementTab>
              value={activeManagementTab}
              onChange={setActiveManagementTab}
              tabs={[
                // 打卡记录依赖 Punch.ViewManagedStore；无权限时不出现该页签。
                ...(canViewManagedPunches ? [{ key: "punches" as const, label: t("tabs.short.punches") }] : []),
                { key: "schedule", label: t("tabs.short.schedule") },
                { key: "leave", label: t("tabs.short.approvals"), badge: pendingApprovals.length },
                { key: "holidays", label: t("tabs.short.holidays") },
              ]}
            />
          </>
        ) : null}

        {isManagementTab && managerStores.length > 0 && managerLoadError ? (
          <EmptyState
            title={t("messages.managerLoadFailedTitle")}
            description={
              managerLoadError instanceof Error
                ? managerLoadError.message
                : t("messages.loadFailed")
            }
            primaryAction={{
              label: t("common:actions.retry"),
              icon: "refresh",
              onPress: () => void refresh(),
            }}
            secondaryAction={{
              label: t("common:actions.back"),
              icon: "arrow-left",
              onPress: handleBack,
            }}
          />
        ) : null}

        {isManagementTab && managerStores.length > 0 && !managerLoadError ? (
          <>
            {isScheduleManagementTab ? (
              <Button
                mode="outlined"
                icon="clipboard-alert-outline"
                style={styles.minorReminderLink}
                onPress={() =>
                  router.push(
                    (`/(shell)/minor-employment-reminders${selectedStoreCode ? `?storeCode=${encodeURIComponent(selectedStoreCode)}` : ""}`) as never,
                  )
                }
              >
                {t("minorCompliance.reminderLink")}
              </Button>
            ) : null}
            {isManagementContentLoading ? (
              <View style={styles.inlineLoading}>
                <ActivityIndicator />
              </View>
            ) : null}
            {isPunchManagementTab ? (
              <ManagedPunchRecordsCard
                storeCode={selectedStoreCode}
                canAdjust={access.canAdjustAttendancePunch}
                onMessage={showMessage}
                pendingApprovals={pendingApprovals}
                onOpenApprovals={() => setActiveManagementTab("leave")}
              />
            ) : null}
            {isScheduleManagementTab ? (
              <ScheduleManagementCard
                weekStartDate={managerWeekStartDate}
                storeCode={selectedStoreCode}
                storeName={selectedStoreName}
                users={storeUsersQuery.data ?? []}
                schedules={managerSchedulesQuery.data ?? []}
                availability={managedAvailabilityQuery.data ?? []}
                isLoading={
                  storeUsersQuery.isLoading || managerSchedulesQuery.isLoading
                }
                isBusy={isScheduleBusy || copyScheduleWeekMutation.isPending}
                isCopying={copyScheduleWeekMutation.isPending}
                onPreviousWeek={() =>
                  setManagerWeekStartDate((current) => addWeeks(current, -1))
                }
                onNextWeek={() =>
                  setManagerWeekStartDate((current) => addWeeks(current, 1))
                }
                onThisWeek={() => setManagerWeekStartDate(getWeekStartDate())}
                currentWeekStartDate={getWeekStartDate()}
                onCreate={handleCreateSchedule}
                onCreateBatch={(payloads) => createScheduleBatchMutation.mutate(payloads)}
                onUpdate={(scheduleGuid, payload) =>
                  updateScheduleMutation.mutate({ scheduleGuid, payload })
                }
                onDelete={(scheduleGuid) =>
                  deleteScheduleMutation.mutate(scheduleGuid)
                }
                onPublishWeek={handlePublishWeek}
                punchScheduleGuids={managedPunchScheduleGuids}
                punchesKnown={managedPunchScheduleGuidsQuery.isSuccess}
                onPlaceShift={(source, target) =>
                  placeShiftMutation.mutate({ source, target })
                }
                onDragActiveChange={setIsScheduleDragging}
                onCopyPreviousWeek={() => {
                  if (!selectedStoreCode) {
                    showMessage(t("messages.selectStoreFirst"));
                    return;
                  }
                  copyScheduleWeekMutation.mutate({
                    storeCode: selectedStoreCode,
                    sourceWeekStartDate: addWeeks(managerWeekStartDate, -1),
                    targetWeekStartDate: managerWeekStartDate,
                  });
                }}
              />
            ) : null}
            {isHolidayManagementTab && !isManagementContentLoading ? (
              <HolidayManagementCard
                holidays={holidaysQuery.data ?? []}
                storeCode={selectedStoreCode}
                storeName={selectedStoreName}
                isBusy={isHolidayBusy}
                isSyncBusy={syncHolidayMutation.isPending}
                canSync={canSyncHolidayManagement}
                syncDisabledReason={holidaySyncDisabledReason}
                selectedDate={selectedDate}
                onCreate={handleCreateHoliday}
                onUpdate={handleUpdateHoliday}
                onDelete={(holidayGuid) =>
                  deleteHolidayMutation.mutate(holidayGuid)
                }
                onSync={handleSyncHolidays}
              />
            ) : null}
            {isLeaveManagementTab && !isManagementContentLoading ? (
              <>
                <ManagerApprovalList
                  emptyMessage={t("approvals.empty")}
                  approvals={pendingApprovals}
                  reconcile={approvalsQuery.data?.reconcile}
                  processedApprovals={processedApprovalsQuery.data}
                  isProcessedLoading={processedApprovalsQuery.isLoading}
                  onShowProcessed={() => setProcessedApprovalsRequested(true)}
                  isBusy={isApprovalBusy}
                  canReview={canReviewAttendance}
                  canReviewSelf={access.canReviewOwnAttendance}
                  canAdjustPunch={access.canAdjustAttendancePunch}
                  currentUserGuid={user?.userGUID}
                  storeCode={selectedStoreCode}
                  storeName={selectedStoreName}
                  // 详情页要等提交结果决定是否关闭，所以用 mutateAsync；失败提示仍由 mutation 的 onError 统一弹出。
                  onApprove={async (payload) => { await approveMutation.mutateAsync(payload); }}
                  onReject={async (payload) => { await rejectMutation.mutateAsync(payload); }}
                  onResolved={showMessage}
                  onCreateOvertime={
                    canReviewAttendance && selectedStoreCode
                      ? () =>
                          router.push({
                            pathname: "/(shell)/attendance-overtime-shifts",
                            params: { storeCode: selectedStoreCode, ...(selectedStoreName ? { storeName: selectedStoreName } : {}) },
                          })
                      : undefined
                  }
                />
                <Button
                  mode="outlined"
                  icon={leaveRegisterVisible ? "chevron-up" : "account-plus-outline"}
                  onPress={() => setLeaveRegisterVisible((current) => !current)}
                  style={styles.registerLeaveButton}
                >
                  {leaveRegisterVisible ? t("leaveManagement.hideRegister") : t("leaveManagement.registerAction")}
                </Button>
                {leaveRegisterVisible && storeUsersQuery.error ? (
                  <Text accessibilityRole="alert" style={styles.muted}>
                    {getErrorMessage(storeUsersQuery.error, "messages.loadFailed")}
                  </Text>
                ) : null}
                {leaveRegisterVisible ? (
                <LeaveManagementCard
                  storeCode={selectedStoreCode}
                  storeName={selectedStoreName}
                  users={storeUsersQuery.data ?? []}
                  isBusy={isLeaveBusy}
                  onSubmit={async (payload) =>
                    createManagedLeaveMutation.mutateAsync(
                      withSelectedStore(payload),
                    ).then(() => undefined)
                  }
                  onShowMessage={showMessage}
                />
                ) : null}
              </>
            ) : null}
          </>
        ) : null}
      </ScrollView>
      {attendanceScannerVisible ? (
        <Modal
          animationType="slide"
          presentationStyle="fullScreen"
          visible
          onRequestClose={() => closeAttendanceScanner()}
        >
        <SafeAreaView style={styles.cameraContainer}>
          {attendanceCameraScan.permission?.granted ? (
            <CameraView
              style={styles.cameraView}
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              {...attendanceCameraScan.cameraProps}
              onBarcodeScanned={(event) => {
                if (attendanceScannerSessionGate.isExpiredToken(normalizeAttendanceQrTokenInput(event.data))) return;
                return attendanceCameraScan.cameraProps.onBarcodeScanned(event);
              }}
            />
          ) : (
            <View style={styles.cameraPermission}>
              <Text variant="titleMedium" selectable>
                {t("scanner.permissionTitle")}
              </Text>
              <Text selectable>{t("scanner.permissionDescription")}</Text>
              {attendanceScannerError && !attendanceScannerSubmitting ? (
                <Text selectable style={styles.cameraError}>
                  {attendanceScannerError}
                </Text>
              ) : null}
              <Button
                mode="contained"
                onPress={() => void (
                  attendanceScannerError
                    ? retryAttendanceScan()
                    : requestAttendanceCameraPermission()
                )}
              >
                {t(attendanceScannerError ? "scanner.retry" : "scanner.grantPermission")}
              </Button>
              <Button onPress={() => closeAttendanceScanner()}>
                {t("common:actions.cancel")}
              </Button>
            </View>
          )}
          {attendanceCameraScan.permission?.granted ? (
            <View style={styles.cameraOverlay} pointerEvents="box-none">
              {attendanceScannerError && !attendanceScannerSubmitting ? (
                <Text selectable style={styles.cameraError}>
                  {attendanceScannerError}
                </Text>
              ) : (
                <Text variant="titleLarge" style={styles.cameraTitle} selectable>
                  {t("scanner.title")}
                </Text>
              )}
              <View style={styles.cameraFrame} />
              {attendanceScannerError && attendanceScannerPaused && !attendanceScannerSubmitting ? (
                <Button
                  mode="contained"
                  buttonColor="#FFFFFF"
                  textColor="#111827"
                  onPress={() => void retryAttendanceScan()}
                >
                  {t("scanner.retry")}
                </Button>
              ) : null}
              {attendanceScannerSubmitting ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Button
                  mode="contained"
                  buttonColor="#FFFFFF"
                  textColor="#111827"
                  onPress={() => closeAttendanceScanner()}
                >
                  {t("common:actions.cancel")}
                </Button>
              )}
            </View>
          ) : null}
        </SafeAreaView>
        </Modal>
      ) : null}
      {shiftEndedInfo ? <ShiftEndedNotice info={shiftEndedInfo} onClose={() => setShiftEndedInfo(undefined)} /> : null}
      <Snackbar
        visible={snackbarVisible}
        onDismiss={() => setSnackbarVisible(false)}
        duration={snackbarUndo ? 8000 : undefined}
        action={
          snackbarUndo
            ? {
                label: t("scheduleManagement.placement.undo"),
                onPress: () => {
                  const undo = snackbarUndo;
                  setSnackbarVisible(false);
                  setSnackbarUndo(null);
                  undo();
                },
              }
            : undefined
        }
      >
        {snackbarMessage}
      </Snackbar>
      <StorePickerModal
        visible={storePickerVisible}
        presentation="sheet"
        stores={sectionStores}
        selectedStoreCode={selectedStoreCode}
        renderStoreLabel={(store) => (
          <View>
            <Text variant="bodyMedium">{store.storeName || store.storeCode}</Text>
            <Text variant="bodySmall" style={styles.storePickerCode}>
              {store.storeCode}
            </Text>
          </View>
        )}
        title={t("common:labels.selectStore")}
        cancelLabel={t("common:actions.cancel")}
        onDismiss={() => setStorePickerVisible(false)}
        onSelectStore={handleSelectStore}
      />
    </SafeAreaView>
  );
}

export default AttendanceScreen;

const styles = StyleSheet.create({
  personalWeek: { gap: 2 },
  backToToday: { alignSelf: "flex-end" },
  personalLinks: { flexDirection: "row", gap: 8 },
  personalLinkTile: { flex: 1 },
  personalLeaveTile: {
    backgroundColor: "#FFFFFF",
    borderColor: "#E4E7EC",
    borderRadius: 12,
    borderWidth: 0.5,
    elevation: 0,
  },
  personalLeaveContent: { alignItems: "center", flexDirection: "row", gap: 12 },
  personalLeaveText: { flex: 1 },
  registerLeaveButton: {
    alignSelf: "stretch",
  },
  storePickerCode: {
    color: "#6B7280",
  },
  centered: {
    alignItems: "center",
    flex: 1,
    gap: 12,
    justifyContent: "center",
    padding: 20,
  },
  container: {
    backgroundColor: "#F4F6F8",
    flex: 1,
  },
  cameraContainer: {
    backgroundColor: "#000000",
    flex: 1,
  },
  cameraFrame: {
    borderColor: "#FFFFFF",
    borderRadius: 18,
    borderWidth: 3,
    height: 240,
    width: 240,
  },
  cameraError: {
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    color: "#B42318",
    paddingHorizontal: 14,
    paddingVertical: 10,
    textAlign: "center",
  },
  cameraOverlay: {
    alignItems: "center",
    bottom: 32,
    gap: 24,
    justifyContent: "space-between",
    left: 24,
    position: "absolute",
    right: 24,
    top: 32,
  },
  cameraPermission: {
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    flex: 1,
    gap: 16,
    justifyContent: "center",
    padding: 24,
  },
  cameraTitle: {
    color: "#FFFFFF",
    textAlign: "center",
  },
  cameraView: {
    flex: 1,
  },
  content: {
    gap: 16,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 32,
  },
  errorText: {
    color: "#B42318",
    textAlign: "center",
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
  headerText: {
    flex: 1,
  },
  screenTitle: {
    color: "#101828",
    fontWeight: "700",
  },
  inlineLoading: {
    alignItems: "center",
    padding: 20,
  },
  muted: {
    color: "#475467",
  },
  minorReminderLink: {
    alignSelf: "flex-end",
    marginBottom: 8,
  },
  sectionTabs: {
    backgroundColor: "#EEF2F6",
    borderRadius: 10,
    marginTop: 0,
    padding: 4,
  },
  storePickerButtonContent: {
    justifyContent: "flex-start",
  },
});
