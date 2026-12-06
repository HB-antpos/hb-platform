// 丢失模式的纯逻辑（不依赖 React Native）：取值白名单、表单校验、案件阶段、自动拍照状态、时间线说明的解析，
// 以及解锁 PIN 的「看 30 秒就清」控制器。取值与主后台 DeviceAgentLostMode.cs 一致，校验规则与网页端、主后台同一口径。
import type {
  DeviceAgentDevice,
  DeviceAgentEditLostCaseRequest,
  DeviceAgentLostAgentReport,
  DeviceAgentLostCase,
  DeviceAgentLostFoundReason,
  DeviceAgentLostForceCloseRequest,
  DeviceAgentLostFoundRequest,
  DeviceAgentLostPin,
  DeviceAgentLostPrecheck,
  DeviceAgentLostReasonCode,
  DeviceAgentMarkLostRequest,
} from "./types";

// ---------- 取值 ----------

export const DEVICE_AGENT_LOST_REASON_CODES: DeviceAgentLostReasonCode[] = ["STOLEN", "MISSING", "NOT_RETURNED", "OTHER"];
export const DEVICE_AGENT_LOST_FOUND_REASONS: DeviceAgentLostFoundReason[] = ["FOUND", "MISTAKEN"];

/** 主后台判断「不能标记丢失」的原因，顺序即优先级。 */
export const DEVICE_AGENT_LOST_UNAVAILABLE_REASONS = ["REVOKED", "ALREADY_LOST", "NOT_SUPPORTED", "NOT_IN_SCOPE"] as const;
export type DeviceAgentLostUnavailableReason = (typeof DEVICE_AGENT_LOST_UNAVAILABLE_REASONS)[number];

/** 不能标记的原因：认识的按原样，读不懂或没给的一律 other（「现在不能标记」）。 */
export function getDeviceAgentLostUnavailableReason(reason: string | null | undefined): DeviceAgentLostUnavailableReason | "other" {
  return DEVICE_AGENT_LOST_UNAVAILABLE_REASONS.find((item) => item === reason) ?? "other";
}

export const DEVICE_AGENT_LOST_EVENT_TYPES = [
  "MARKED",
  "PIN_APPLIED",
  "PIN_FAILED",
  "LOCKED",
  "EDITED",
  "RECONNECTED",
  "NOTIFIED",
  "AUTO_PHOTO_REQUESTED",
  "AUTO_PHOTO_SKIPPED",
  "AUTO_PHOTO_EXTENDED",
  "AUTO_PHOTO_STOPPED",
  "PIN_VIEWED",
  "ACKNOWLEDGED",
  "FOUND",
  "RELEASED",
  "FORCE_CLOSED",
  "PIN_ERASED",
] as const;

/** 平板上高频定位服务的状态。DISABLED：这个案件不定位（员工未归还），本来就不该起。 */
export const DEVICE_AGENT_LOST_SERVICE_STATES = [
  "RUNNING",
  "NOT_STARTED",
  "NO_PERMISSION",
  "LOCATION_OFF",
  "FGS_NOT_ALLOWED",
  "DISABLED",
] as const;

/** 平板设 / 清解锁 PIN 失败的原因。 */
export const DEVICE_AGENT_LOST_PIN_ERRORS = [
  "NO_TOKEN",
  "TOKEN_NOT_ACTIVE",
  "REJECTED_BY_SYSTEM",
  "SECURITY_EXCEPTION",
  "ILLEGAL_STATE",
  "ILLEGAL_ARGUMENT",
] as const;

/** 重新联网后没自动拍的原因。 */
export const DEVICE_AGENT_LOST_PHOTO_SKIP_REASONS = [
  "EXPIRED",
  "NOT_UNLOCKED",
  "IN_STORE",
  "RECENT",
  "COMMAND_PENDING",
  "STORAGE",
] as const;

/** 自动拍照的指令由主后台下，下达人、理由代码都是写死的常量，不是谁的登录名、也不是人选的理由。 */
export const DEVICE_AGENT_PHOTO_AUTO_REQUESTER = "lost-mode";
export const DEVICE_AGENT_PHOTO_AUTO_REASON_CODE = "LOST_MODE_AUTO";

export const DEVICE_AGENT_LOST_NOTE_MIN_LENGTH = 10;
export const DEVICE_AGENT_LOST_NOTE_MAX_LENGTH = 200;
export const DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH = 120;
export const DEVICE_AGENT_LOST_PHONE_MAX_LENGTH = 30;
export const DEVICE_AGENT_LOST_CONFIRM_CODE_LENGTH = 4;

/** 锁屏留言的预填模板：给捡到平板的人看，中英写在一起，所以不跟界面语言走（网页端用同一句）。 */
export const DEVICE_AGENT_LOST_MESSAGE_TEMPLATE =
  "This tablet has been reported lost. Please call the number below. 此平板已报失，请拨打下方电话。";

// ---------- 表单 ----------

// 澳洲号码：+61 / 0 开头的座机与手机、1300 / 1800、13 xx xx（与主后台 DeviceAgentLostRules 同一条规则）。
const PHONE_PATTERN = /^(?:(?:\+61|0)[2-478]\d{8}|1[38]00\d{6}|13\d{4})$/;

/**
 * 电话去首尾空格。从通讯录复制的号码常夹着不换行空格和看不见的方向符：主后台只认普通空格，
 * 不换掉会被当成格式不对，而人在屏幕上看不出哪里错。
 */
export function cleanDeviceAgentLostPhone(value: string): string {
  return value.replace(/[‎‏‪-‮⁦-⁩]/g, "").replace(/\s/g, " ").trim();
}

export function isDeviceAgentLostPhone(value: string): boolean {
  const phone = cleanDeviceAgentLostPhone(value);
  return phone.length <= DEVICE_AGENT_LOST_PHONE_MAX_LENGTH && PHONE_PATTERN.test(phone.replace(/[ ()-]/g, ""));
}

export type DeviceAgentLostContactError = "phoneRequired" | "phoneInvalid" | "messageRequired" | "messageTooLong";

function validateContact(input: { contactPhone: string; message: string }): {
  errors: DeviceAgentLostContactError[];
  contactPhone: string;
  message: string;
} {
  const contactPhone = cleanDeviceAgentLostPhone(input.contactPhone);
  const message = input.message.trim();
  const errors: DeviceAgentLostContactError[] = [];
  if (!contactPhone) errors.push("phoneRequired");
  else if (!isDeviceAgentLostPhone(contactPhone)) errors.push("phoneInvalid");
  if (!message) errors.push("messageRequired");
  else if (message.length > DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH) errors.push("messageTooLong");
  return { errors, contactPhone, message };
}

/** 为什么勾不了自动拍照；能勾返回 null。checking：检查结果还没回来。 */
export type DeviceAgentLostAutoPhotoBlocker = "noPermission" | "notReturned" | "checking" | "unavailable";

export function getDeviceAgentLostAutoPhotoBlocker(input: {
  canTakePhoto: boolean;
  reasonCode: DeviceAgentLostReasonCode | null;
  precheck: Pick<DeviceAgentLostPrecheck, "autoPhotoAvailable"> | null;
}): DeviceAgentLostAutoPhotoBlocker | null {
  if (!input.canTakePhoto) return "noPermission";
  if (input.reasonCode === "NOT_RETURNED") return "notReturned";
  if (!input.precheck) return "checking";
  return input.precheck.autoPhotoAvailable ? null : "unavailable";
}

/**
 * 二次确认要输的后 4 位；本机手上没有对应编号（列表旧了、序列号太短）时返回 null，只校验位数，由主后台把关。
 */
export function getDeviceAgentLostConfirmCode(
  device: Pick<DeviceAgentDevice, "deviceId" | "serialNumber">,
  source: DeviceAgentLostPrecheck["confirmCodeSource"],
): string | null {
  const value = (source === "SERIAL" ? device.serialNumber : device.deviceId)?.trim() ?? "";
  return value.length >= DEVICE_AGENT_LOST_CONFIRM_CODE_LENGTH ? value.slice(-DEVICE_AGENT_LOST_CONFIRM_CODE_LENGTH) : null;
}

export type DeviceAgentMarkLostFormError =
  | "reasonRequired"
  | "noteTooShort"
  | "noteTooLong"
  | DeviceAgentLostContactError
  | "autoPhotoAcknowledgeRequired"
  | "confirmCodeInvalid"
  | "inStoreAcknowledgeRequired"
  | "acknowledgeRequired";

export interface DeviceAgentMarkLostFormInput {
  reasonCode: DeviceAgentLostReasonCode | null;
  reasonNote: string;
  contactPhone: string;
  message: string;
  autoPhoto: boolean;
  acknowledgedAutoPhoto: boolean;
  confirmCode: string;
  acknowledged: boolean;
  acknowledgedInStore: boolean;
}

export type DeviceAgentMarkLostFormResult =
  | { ok: true; request: DeviceAgentMarkLostRequest }
  | { ok: false; errors: DeviceAgentMarkLostFormError[] };

/** 标记丢失的表单 → 请求体。错误按表单从上到下的顺序给；主后台还会再校验一遍。 */
export function buildDeviceAgentMarkLostRequest(
  input: DeviceAgentMarkLostFormInput,
  context: {
    device: Pick<DeviceAgentDevice, "deviceId" | "serialNumber">;
    precheck: DeviceAgentLostPrecheck;
    canTakePhoto: boolean;
  },
): DeviceAgentMarkLostFormResult {
  const errors: DeviceAgentMarkLostFormError[] = [];
  const note = input.reasonNote.trim();
  if (!input.reasonCode) errors.push("reasonRequired");
  if (note.length > DEVICE_AGENT_LOST_NOTE_MAX_LENGTH) errors.push("noteTooLong");
  else if (input.reasonCode === "OTHER" && note.length < DEVICE_AGENT_LOST_NOTE_MIN_LENGTH) errors.push("noteTooShort");

  const contact = validateContact(input);
  errors.push(...contact.errors);

  // 先勾了自动拍照、再把理由改成「员工未归还」：按没勾处理，不能把勾着的旧状态发出去。
  const autoPhoto = input.autoPhoto
    && getDeviceAgentLostAutoPhotoBlocker({ canTakePhoto: context.canTakePhoto, reasonCode: input.reasonCode, precheck: context.precheck }) === null;
  if (autoPhoto && !input.acknowledgedAutoPhoto) errors.push("autoPhotoAcknowledgeRequired");

  const typedCode = input.confirmCode.trim();
  const expectedCode = getDeviceAgentLostConfirmCode(context.device, context.precheck.confirmCodeSource);
  const codeMatches = expectedCode
    ? typedCode.toUpperCase() === expectedCode.toUpperCase()
    : typedCode.length === DEVICE_AGENT_LOST_CONFIRM_CODE_LENGTH;
  if (!codeMatches) errors.push("confirmCodeInvalid");

  if (context.precheck.likelyInUse && !input.acknowledgedInStore) errors.push("inStoreAcknowledgeRequired");
  if (!input.acknowledged) errors.push("acknowledgeRequired");

  if (errors.length > 0 || !input.reasonCode) return { ok: false, errors };
  return {
    ok: true,
    request: {
      reasonCode: input.reasonCode,
      reasonNote: note || null,
      contactPhone: contact.contactPhone,
      message: contact.message,
      autoPhoto,
      acknowledgedAutoPhoto: autoPhoto,
      serialLast4: expectedCode ?? typedCode,
      acknowledged: true,
      acknowledgedInStore: context.precheck.likelyInUse && input.acknowledgedInStore,
    },
  };
}

export type DeviceAgentEditLostCaseFormResult =
  | { ok: true; request: DeviceAgentEditLostCaseRequest; changed: boolean }
  | { ok: false; errors: DeviceAgentLostContactError[] };

/** 改留言与电话。changed=false：和现在一样，不用发（主后台每改一次都要平板重新同步）。 */
export function buildDeviceAgentEditLostCaseRequest(
  input: { contactPhone: string; message: string },
  current: Pick<DeviceAgentLostCase, "contactPhone" | "message">,
): DeviceAgentEditLostCaseFormResult {
  const { errors, contactPhone, message } = validateContact(input);
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    request: { contactPhone, message },
    changed: contactPhone !== current.contactPhone || message !== current.message,
  };
}

export type DeviceAgentLostFoundFormError = "reasonRequired" | "noteTooLong";

export function buildDeviceAgentLostFoundRequest(input: {
  reasonCode: DeviceAgentLostFoundReason | null;
  note: string;
}): { ok: true; request: DeviceAgentLostFoundRequest } | { ok: false; errors: DeviceAgentLostFoundFormError[] } {
  const note = input.note.trim();
  const errors: DeviceAgentLostFoundFormError[] = [];
  if (!input.reasonCode) errors.push("reasonRequired");
  if (note.length > DEVICE_AGENT_LOST_NOTE_MAX_LENGTH) errors.push("noteTooLong");
  if (errors.length > 0 || !input.reasonCode) return { ok: false, errors };
  return { ok: true, request: { reasonCode: input.reasonCode, note: note || null } };
}

export type DeviceAgentLostForceCloseFormError = "noteRequired" | "noteTooLong" | "acknowledgeRequired";

/** 强制结案：原因必填，再确认一次平板不需要 PIN 了。 */
export function buildDeviceAgentLostForceCloseRequest(input: {
  note: string;
  acknowledged: boolean;
}): { ok: true; request: DeviceAgentLostForceCloseRequest } | { ok: false; errors: DeviceAgentLostForceCloseFormError[] } {
  const note = input.note.trim();
  const errors: DeviceAgentLostForceCloseFormError[] = [];
  if (!note) errors.push("noteRequired");
  if (note.length > DEVICE_AGENT_LOST_NOTE_MAX_LENGTH) errors.push("noteTooLong");
  if (!input.acknowledged) errors.push("acknowledgeRequired");
  return errors.length > 0 ? { ok: false, errors } : { ok: true, request: { note, acknowledged: true } };
}

// ---------- 案件状态 ----------

/** 把接口返回的案件写回设备行：标签、排序、按钮立刻跟上，不用等列表重读。已结案的当没有案件，能不能再标记等重读。 */
export function applyDeviceAgentLostCase(device: DeviceAgentDevice, lostCase: DeviceAgentLostCase): DeviceAgentDevice {
  const { status } = lostCase;
  if (status === "CLOSED") return { ...device, lostCase: null };
  return {
    ...device,
    lostCase: {
      caseId: lostCase.caseId,
      status,
      reasonCode: lostCase.reasonCode,
      markedAtUtc: lostCase.markedAtUtc,
      pinAppliedAtUtc: lostCase.pinAppliedAtUtc,
      lockedAtUtc: lostCase.lockedAtUtc,
      lastContactAtUtc: lostCase.lastContactAtUtc,
      lastReconnectAtUtc: lostCase.lastReconnectAtUtc,
      reconnectUnacknowledged: lostCase.reconnectUnacknowledged,
      autoPhoto: lostCase.autoPhoto,
      autoPhotoUntilUtc: lostCase.autoPhotoUntilUtc,
    },
    canMarkLost: false,
    lostUnavailableReason: "ALREADY_LOST",
  };
}

/**
 * 案件走到哪一步：
 * waiting 已标记，等平板确认；pinSet 平板设上了 PIN，还没回报锁屏；locked 已锁；releasing 已点「已找回」，等平板确认；closed 已结案。
 */
export type DeviceAgentLostPhase = "waiting" | "pinSet" | "locked" | "releasing" | "closed";

export function getDeviceAgentLostPhase(
  lostCase: Pick<DeviceAgentLostCase, "status" | "pinAppliedAtUtc" | "lockedAtUtc">,
): DeviceAgentLostPhase {
  if (lostCase.status === "CLOSED") return "closed";
  if (lostCase.status === "RELEASING") return "releasing";
  if (lostCase.lockedAtUtc) return "locked";
  return lostCase.pinAppliedAtUtc ? "pinSet" : "waiting";
}

/** 自动拍照：off 标记时没勾；active 生效中；expired 过了 72 小时；stopped 有人停了；closed 案件不在丢失中，不会再拍。 */
export type DeviceAgentLostAutoPhotoState = "off" | "active" | "expired" | "stopped" | "closed";

export function getDeviceAgentLostAutoPhotoState(
  lostCase: Pick<DeviceAgentLostCase, "status" | "autoPhoto" | "autoPhotoUntilUtc">,
  now = Date.now(),
): DeviceAgentLostAutoPhotoState {
  if (!lostCase.autoPhotoUntilUtc) return "off";
  if (lostCase.status !== "OPEN") return "closed";
  if (!lostCase.autoPhoto) return "stopped";
  // 时间读不懂按过期：不能把「说不清」显示成还在拍。
  const until = Date.parse(lostCase.autoPhotoUntilUtc);
  return until > now ? "active" : "expired";
}

/** 续期只对标记时勾过自动拍照、还在丢失中的案件开放。 */
export function canExtendDeviceAgentLostAutoPhoto(state: DeviceAgentLostAutoPhotoState): boolean {
  return state === "active" || state === "expired" || state === "stopped";
}

/**
 * 平板这份上报说的是不是这个案件。刚标记完平板还没同步时，心跳里是「不在丢失中」或上一个案件的情况，
 * 不能拿来当这个案件的执行情况显示。
 */
export function isDeviceAgentLostReportCurrent(agent: DeviceAgentLostAgentReport | null, caseId: number): agent is DeviceAgentLostAgentReport {
  return agent !== null && agent.state === "ACTIVE" && agent.caseId === caseId;
}

// ---------- 时间线说明 ----------

export type DeviceAgentLostEventDetail =
  /** 没自动拍的原因。 */
  | { kind: "photoSkipped"; code: string }
  /** 没自动拍：平板现在不能拍，code 是远程拍照的不可用原因。 */
  | { kind: "photoUnavailable"; code: string }
  | { kind: "pinError"; code: string }
  | { kind: "marked"; reason: string; note: string | null; autoPhoto: boolean }
  | { kind: "found"; reason: string; note: string | null }
  | { kind: "edited"; phone: string; message: string }
  | { kind: "offline"; minutes: number }
  | { kind: "notified"; type: string; people: number }
  | { kind: "until"; atUtc: string }
  | { kind: "text"; text: string };

/** 已发通知的类型（说明里写的是「device-agent.<类型>:人数」）。 */
export const DEVICE_AGENT_LOST_NOTIFIED_TYPES = ["lost-locked", "lost-reconnected", "lost-photo-uploaded"] as const;

const PHOTO_UNAVAILABLE_PREFIX = "UNAVAILABLE:";
/** 标记时勾了自动拍照，主后台在说明末尾接这一句。 */
const MARKED_AUTO_PHOTO_SUFFIX = "；自动拍照 72 小时";

// 「代码」，有说明时接全角冒号和说明；说明里可能还有冒号，只按第一个拆。
function splitCodeAndNote(text: string): { reason: string; note: string | null } {
  const separator = text.indexOf("：");
  return separator < 0
    ? { reason: text, note: null }
    : { reason: text.slice(0, separator), note: text.slice(separator + 1).trim() || null };
}

/** 事件说明拆成「代码 + 补充」，由展示层翻成当前语言；格式对不上的按原文显示。 */
export function parseDeviceAgentLostEventDetail(eventType: string, detail: string | null): DeviceAgentLostEventDetail | null {
  const text = detail?.trim();
  if (!text) return null;
  if (eventType === "AUTO_PHOTO_SKIPPED") {
    return text.startsWith(PHOTO_UNAVAILABLE_PREFIX)
      ? { kind: "photoUnavailable", code: text.slice(PHOTO_UNAVAILABLE_PREFIX.length) }
      : { kind: "photoSkipped", code: text };
  }
  if (eventType === "PIN_FAILED") return { kind: "pinError", code: text };
  if (eventType === "FOUND") return { kind: "found", ...splitCodeAndNote(text) };
  if (eventType === "MARKED") {
    const autoPhoto = text.endsWith(MARKED_AUTO_PHOTO_SUFFIX);
    return { kind: "marked", ...splitCodeAndNote(autoPhoto ? text.slice(0, -MARKED_AUTO_PHOTO_SUFFIX.length) : text), autoPhoto };
  }
  if (eventType === "EDITED") {
    const matched = /^电话：([^；]*)；留言：([\s\S]*)$/.exec(text);
    if (matched) return { kind: "edited", phone: matched[1], message: matched[2] };
  }
  if (eventType === "RECONNECTED") {
    const matched = /^OFFLINE_MINUTES:(\d{1,9})$/.exec(text);
    if (matched) return { kind: "offline", minutes: Number(matched[1]) };
  }
  if (eventType === "NOTIFIED") {
    const matched = /^device-agent\.([a-z-]+):(\d{1,6})$/.exec(text);
    if (matched) return { kind: "notified", type: matched[1], people: Number(matched[2]) };
  }
  if (eventType === "AUTO_PHOTO_EXTENDED" && !Number.isNaN(Date.parse(text))) return { kind: "until", atUtc: text };
  return { kind: "text", text };
}

// ---------- 解锁 PIN：看 30 秒就清 ----------

/** PIN 在屏幕上最多停留多久。 */
export const DEVICE_AGENT_LOST_PIN_VISIBLE_MS = 30_000;

export type DeviceAgentLostPinState =
  /** 还没点「显示」。 */
  | { status: "idle" }
  | { status: "loading" }
  | { status: "visible"; pin: string; pinAppliedAtUtc: string | null; hideAtMs: number }
  /** 显示过、已经清掉（到时间、手动隐藏、App 进了后台）。 */
  | { status: "hidden" }
  | { status: "failed"; error: unknown };

export interface DeviceAgentLostPinViewer {
  reveal: () => Promise<void>;
  /** 立刻清掉，在途的请求结果也不要了；之后还可以再点「显示」。 */
  hide: () => void;
  /** 离开页面：清掉并不再通知。 */
  dispose: () => void;
  getState: () => DeviceAgentLostPinState;
}

/**
 * 解锁 PIN 的唯一存放处：只在这个闭包（和订阅它的组件 state）里，不进查询缓存、不落本机、不写日志。
 * 每次 reveal 都重新向主后台要（主后台每看一次记一条），到时间就清。
 * 取 PIN 途中被隐藏 / 进后台 / 离开页面，晚到的结果一律丢掉：否则 PIN 会在没人看着的时候重新冒出来。
 */
export function createDeviceAgentLostPinViewer(options: {
  fetchPin: (signal: AbortSignal) => Promise<DeviceAgentLostPin>;
  onChange: (state: DeviceAgentLostPinState) => void;
  visibleMs?: number;
  now?: () => number;
  setTimer?: (callback: () => void, delayMs: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): DeviceAgentLostPinViewer {
  const visibleMs = options.visibleMs ?? DEVICE_AGENT_LOST_PIN_VISIBLE_MS;
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((callback, delayMs) => setTimeout(callback, delayMs));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let state: DeviceAgentLostPinState = { status: "idle" };
  let timer: unknown = null;
  let request: AbortController | null = null;
  let disposed = false;

  const update = (next: DeviceAgentLostPinState) => {
    state = next;
    if (!disposed) options.onChange(next);
  };
  const stop = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    request?.abort();
    request = null;
  };
  const hide = () => {
    if (state.status !== "loading" && state.status !== "visible") return;
    stop();
    update({ status: "hidden" });
  };

  return {
    getState: () => state,
    hide,
    dispose: () => {
      disposed = true;
      stop();
      state = { status: "hidden" };
    },
    reveal: async () => {
      if (disposed || state.status === "loading") return;
      stop();
      const current = new AbortController();
      request = current;
      update({ status: "loading" });
      try {
        const result = await options.fetchPin(current.signal);
        // request 已换成别的（或清空）= 这次请求作废了。
        if (request !== current) return;
        request = null;
        update({ status: "visible", pin: result.pin, pinAppliedAtUtc: result.pinAppliedAtUtc, hideAtMs: now() + visibleMs });
        timer = setTimer(hide, visibleMs);
      } catch (error) {
        if (request !== current) return;
        request = null;
        update({ status: "failed", error });
      }
    },
  };
}
