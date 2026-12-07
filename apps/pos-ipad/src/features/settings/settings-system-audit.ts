import type {
  SettingsDangerousActionResult,
  SettingsDangerousConfirmation,
} from "./settings-presenter";

import {
  auditActorPayload,
  type AuditActorInput,
  type AuditActorPayload,
  type AuditEventDraft,
  type AuditScope,
} from "@/core/contracts";

/**
 * 设置页「系统操作」员工审计（与 WPF OperationAuditTypes 同名）：
 * 重置商品目录、设备换绑 / 清除注册、修改服务器地址、重启收银端、安装远程协助。
 * 付款方式 / 付款终端 / 打印机设置保存不在这里（需要服务端新类型）。
 */
export type SettingsSystemAuditEventType =
  | "CATALOG_RESET"
  | "DEVICE_REREGISTER"
  | "API_SERVER_CHANGE"
  | "SYSTEM_RESTART"
  | "REMOTE_MAINTENANCE_INSTALL";

export type SettingsSystemAuditOutcome =
  | "Succeeded"
  | "Failed"
  | "Denied"
  | "Skipped";

export type SettingsSystemAuditAction =
  | Extract<
      SettingsDangerousConfirmation["kind"],
      | "reset-catalog"
      | "reregister-device"
      | "reset-device-registration"
      | "change-api-address"
      | "restart-app"
    >
  // 远程协助（公司版远程控制软件）安装不走危险动作确认，由设置页卡片在安装结束后上报。
  | "remote-maintenance-install";

/** 远程协助安装的结论：已校验安装包并调起系统安装器记 Succeeded，下载 / 校验 / 调起失败记 Failed。 */
export type SettingsRemoteMaintenanceInstallAudit = Readonly<{
  outcome: "Succeeded" | "Failed";
  result: "installer-opened" | "failed";
  error?: unknown;
}>;

/**
 * 组合根注入的审计写入端口。实现必须把 scope 冻结在写入时：
 * - append：按本机当前终端身份写入；设备未注册时持久层会抛 AUDIT_SCOPE_REQUIRED。
 *   requestUpload=true 时实现可以尽力唤醒一次上传；即将重载 / 重启的路径传 false。
 * - appendAfterDeviceRebind：换绑凭据已提交后按「新终端身份」写入；拿不到新身份必须抛错，
 *   绝不能退回旧 scope（旧 scope 的待传事件在新身份下永远选不中，还会一直计入待处理数据）。
 */
export type SettingsSystemAuditPort = Readonly<{
  createId(): string;
  nowIso(): string;
  /** 动作开始时的可信收银员；没有可信身份时返回 null（事件不带 actor 字段）。 */
  readActor(): AuditActorInput | null;
  /** 当前服务器地址，只取 host 写进 safeMessage。 */
  currentApiBaseUrl?: string | undefined;
  append(
    events: readonly AuditEventDraft[],
    options: Readonly<{ requestUpload: boolean }>,
  ): Promise<void>;
  appendAfterDeviceRebind?:
    | ((
        build: (
          scopes: Readonly<{ previous: AuditScope; next: AuditScope }>,
        ) => readonly AuditEventDraft[],
      ) => Promise<void>)
    | undefined;
}>;

const REASON_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/u;
const SAFE_MESSAGE_MAX_LENGTH = 500;
// 判定与替换分开，避免全局正则的 lastIndex 状态影响 test()。
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/gu;

/**
 * 一次危险动作对应一个记录器：动作开始时冻结收银员，同一动作的事件共用 correlationId，
 * 结束时只写一条结论；会改变终端身份的动作在身份变化后禁止再按旧 scope 写入。
 * 所有写入都是旁路尽力：任何异常都被吞掉，绝不改变设置动作的结果。
 */
export class SettingsSystemAuditRecorder {
  private recorded = false;
  private scopeLeft = false;
  private readonly actor: AuditActorPayload | null;
  // 首次写入时才生成：动作本身可能消耗同一 ID 工厂，审计不能抢在业务 ID 之前。
  private correlationId: string | null = null;

  public constructor(
    private readonly port: SettingsSystemAuditPort,
    public readonly action: SettingsSystemAuditAction,
  ) {
    this.actor = readActorPayload(port);
  }

  /**
   * 终端身份已经（或可能已经）变化：之后不得再按旧 scope 写入任何事件。
   * 清除注册成功后设备不再有可信身份，旧 scope 的事件既传不上去又会一直阻断危险动作。
   */
  public markScopeLeft(): void {
    this.scopeLeft = true;
  }

  public async record(
    input: Readonly<{
      outcome: SettingsSystemAuditOutcome;
      reasonCode: string;
      result: string;
      safeMessage?: string | null | undefined;
      itemCount?: number | undefined;
      requestUpload: boolean;
    }>,
  ): Promise<void> {
    if (this.scopeLeft) return;
    this.recorded = true;
    try {
      await this.port.append([this.event(input)], {
        requestUpload: input.requestUpload,
      });
    } catch {
      // 旁路审计：scope 缺失、键名校验或存储故障都不能改变设置动作结果。
    }
  }

  /** 换绑凭据提交后按新终端身份记录；拿不到新身份时放弃，不回退旧 scope。 */
  public async recordAfterDeviceRebind(
    input: Readonly<{
      reasonCode: string;
      result: string;
      /** 追加在「旧 → 新」之后的脱敏补充（强行换店时写被跳过的阻断类别与数量）。 */
      detail?: string | undefined;
    }>,
  ): Promise<void> {
    this.scopeLeft = true;
    if (this.recorded) return;
    this.recorded = true;
    const appendAfterDeviceRebind = this.port.appendAfterDeviceRebind;
    if (!appendAfterDeviceRebind) return;
    try {
      await appendAfterDeviceRebind(({ previous, next }) => [
        this.event({
          outcome: "Succeeded",
          reasonCode: input.reasonCode,
          result: input.result,
          safeMessage:
            `${previous.storeCode}/${previous.deviceCode} -> ` +
            `${next.storeCode}/${next.deviceCode}` +
            (input.detail ? `; ${input.detail}` : ""),
        }),
      ]);
    } catch {
      // 新身份读取或写入失败只丢失这条审计；凭据已提交，必须继续进入运行时重载。
    }
  }

  /** 外层收尾：按返回结果写一条结论（已在动作内写过或身份已变化时跳过）。 */
  public async settle(result: SettingsDangerousActionResult): Promise<void> {
    if (this.recorded || this.scopeLeft) return;
    if (result.status === "blocked") {
      const blockers =
        result.reason === "pending-local-data"
          ? `blockers=${result.blockers.map((blocker) => blocker.code).join(",")}`
          : null;
      await this.record({
        outcome:
          this.action === "restart-app"
            ? "Skipped"
            : result.reason === "candidate-unreachable"
              ? "Failed"
              : "Denied",
        reasonCode: blockedReasonCode(result.reason),
        result: "blocked",
        safeMessage: blockers,
        requestUpload: true,
      });
      return;
    }
    if (result.status === "completed" && result.kind === "reset-catalog") {
      await this.record({
        outcome: "Succeeded",
        reasonCode: "SETTINGS",
        result: "completed",
        itemCount: Number.isSafeInteger(result.catalog.itemCount)
          ? result.catalog.itemCount
          : undefined,
        requestUpload: true,
      });
    }
    // 其余终态（换绑已提交、清除注册完成 / 待恢复）要么已在动作内写过，要么不能按旧 scope 写。
  }

  /** 外层收尾：动作抛错时写 Failed（已写过或身份已变化时跳过）。 */
  public async fail(error: unknown, aborted: boolean): Promise<void> {
    if (this.recorded || this.scopeLeft) return;
    await this.record({
      outcome: "Failed",
      reasonCode: aborted
        ? "ABORTED"
        : settingsAuditErrorCode(error) ?? failureReasonCode(this.action),
      result: "failed",
      safeMessage: describeSettingsAuditError(error),
      requestUpload: true,
    });
  }

  /** 服务器地址切换的 safeMessage：只写 host，不写路径、查询串或凭据。 */
  public apiServerChangeMessage(targetApiBaseUrl: string): string | null {
    const previous = apiHost(this.port.currentApiBaseUrl);
    const target = apiHost(targetApiBaseUrl);
    if (!previous && !target) return null;
    return `${previous ?? "unknown"} -> ${target ?? "unknown"}`;
  }

  private event(
    input: Readonly<{
      outcome: SettingsSystemAuditOutcome;
      reasonCode: string;
      result: string;
      safeMessage?: string | null | undefined;
      itemCount?: number | undefined;
    }>,
  ): AuditEventDraft {
    const safeMessage = sanitizeSafeMessage(input.safeMessage);
    this.correlationId ??= this.port.createId();
    return {
      eventId: this.port.createId(),
      eventType: settingsAuditEventType(this.action),
      occurredAtIso: this.port.nowIso(),
      orderGuid: null,
      // 同一次动作的多条事件（如重启「发起」后被拦下的 Skipped）共用一个 correlationId。
      correlationId: this.correlationId,
      payload: {
        source: "ipad-pos",
        screen: "settings",
        action: this.action,
        result: input.result,
        outcome: input.outcome,
        reasonCode: REASON_CODE_PATTERN.test(input.reasonCode)
          ? input.reasonCode
          : "SETTINGS",
        ...(safeMessage ? { safeMessage } : {}),
        ...(input.itemCount !== undefined ? { itemCount: input.itemCount } : {}),
        ...(this.actor ?? {}),
      },
    };
  }
}

/** 只有设置页的系统操作才记录；付款 / Linkly 动作留给第二步（需要服务端新类型）。 */
export function isSettingsSystemAuditAction(
  kind: SettingsDangerousConfirmation["kind"],
): kind is Extract<SettingsSystemAuditAction, SettingsDangerousConfirmation["kind"]> {
  return (
    kind === "reset-catalog" ||
    kind === "reregister-device" ||
    kind === "reset-device-registration" ||
    kind === "change-api-address" ||
    kind === "restart-app"
  );
}

export function settingsAuditEventType(
  action: SettingsSystemAuditAction,
): SettingsSystemAuditEventType {
  switch (action) {
    case "reset-catalog":
      return "CATALOG_RESET";
    case "reregister-device":
    case "reset-device-registration":
      return "DEVICE_REREGISTER";
    case "change-api-address":
      return "API_SERVER_CHANGE";
    case "restart-app":
      return "SYSTEM_RESTART";
    case "remote-maintenance-install":
      return "REMOTE_MAINTENANCE_INSTALL";
  }
}

/** 取错误自带的稳定错误码（code 字段或全大写 message）；取不到返回 null。 */
export function settingsAuditErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && REASON_CODE_PATTERN.test(code)) return code;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && REASON_CODE_PATTERN.test(message)
    ? message
    : null;
}

/** 排障文本只写异常类型与错误码，不写 message（可能带地址、条码或服务端原文）。 */
export function describeSettingsAuditError(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const name = (error as { name?: unknown }).name;
  const code = settingsAuditErrorCode(error);
  const parts = [
    typeof name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(name)
      ? name
      : "Error",
    ...(code ? [code] : []),
  ];
  return parts.join(": ");
}

function blockedReasonCode(
  reason: "pending-local-data" | "safety-check-failed" | "candidate-unreachable",
): string {
  switch (reason) {
    case "pending-local-data":
      return "PENDING_LOCAL_DATA";
    case "safety-check-failed":
      return "SAFETY_CHECK_FAILED";
    case "candidate-unreachable":
      return "CANDIDATE_UNREACHABLE";
  }
}

function failureReasonCode(action: SettingsSystemAuditAction): string {
  switch (action) {
    case "reset-catalog":
      return "SETTINGS";
    case "reregister-device":
    case "change-api-address":
      return "PRE_COMMIT_FAILED";
    case "reset-device-registration":
      return "RESET_FAILED";
    case "restart-app":
      return "COMMAND_FAILED";
    case "remote-maintenance-install":
      return "SETTINGS";
  }
}

function readActorPayload(port: SettingsSystemAuditPort): AuditActorPayload | null {
  try {
    const actor = port.readActor();
    return actor ? auditActorPayload(actor) : null;
  } catch {
    // 没有可信收银员或字段不合法时不写 actor，绝不猜测操作人。
    return null;
  }
}

function sanitizeSafeMessage(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(CONTROL_CHARACTERS, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > SAFE_MESSAGE_MAX_LENGTH
    ? cleaned.slice(0, SAFE_MESSAGE_MAX_LENGTH)
    : cleaned;
}

/**
 * 只取 URL 的 host（不含 userinfo、路径、查询串）。不用 URL 对象：
 * 部分 RN 运行时的 URL 实现不支持 host getter。
 */
function apiHost(url: string | undefined): string | null {
  if (typeof url !== "string") return null;
  const match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?([^/?#]+)/iu.exec(url.trim());
  const host = match?.[1]?.trim().toLowerCase() ?? "";
  return host && host.length <= 255 ? host : null;
}
