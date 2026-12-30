import type { ApplicationLogDraft } from "./application-log";

/**
 * 「被吞掉的异常」诊断出口。
 *
 * 背景（2026-12-04 Kotara POS_1028_0539）：收银界面很多地方「捕获异常 → 改显示固定错误码 / 静默退回」，
 * 原始异常从不上报，门店卡单时中心日志里什么都查不到。付款、退货已有各自的诊断端口；
 * 其余几十处（分期、挂单、恢复中心、销售页、设置、日结等）不值得逐个往构造函数里穿依赖，
 * 统一走这里：运行时启动后安装一次写中心日志的出口，各处 catch 里直接调用 reportSwallowedError。
 *
 * 约束：
 * - 只做旁路，绝不改变调用方行为：未安装出口时静默，出口自身抛错也在这里吞掉。
 * - 只记录区域 / 动作 / 错误码 / 内部 ID 等上下文；不要传金额以外的付款资料、密码、令牌、卡号或客户资料。
 *   原始异常交给中心日志统一脱敏、截断（exceptionType / exceptionMessage / stackTrace）。
 */
export type SwallowedErrorEvent = Readonly<{
  /** 业务区域，决定中心日志类别 `<area>.diagnostic`，如 installment、held-order、sales、settings。 */
  area: string;
  /** 具体动作，如 resume、recall、load-stores。 */
  action: string;
  /** 本次显示给界面的错误码；静默吞掉（界面无提示）时不填。 */
  errorCode?: string | null | undefined;
  error: unknown;
  /** 额外的内部上下文（订单 / 操作 id、状态名等），只接受短字符串、数字与布尔。 */
  context?: Readonly<Record<string, string | number | boolean | null | undefined>> | undefined;
  /** 默认 Warning；影响收银员继续收款的（卡单、无法结账）用 Error。 */
  level?: "Warning" | "Error" | undefined;
}>;

export type SwallowedErrorSink = (draft: ApplicationLogDraft) => void;

let installedSink: SwallowedErrorSink | null = null;

/**
 * 安装写中心日志的出口（运行时启动时调用一次）。返回卸载函数；只有仍是自己装的出口时才卸载，
 * 避免旧运行时关闭时把新运行时的出口拆掉。
 */
export function installSwallowedErrorSink(sink: SwallowedErrorSink): () => void {
  installedSink = sink;
  return () => {
    if (installedSink === sink) installedSink = null;
  };
}

/** 在 catch 里调用：把原始异常写进中心日志；绝不抛出、绝不影响调用方。 */
export function reportSwallowedError(event: SwallowedErrorEvent): void {
  const sink = installedSink;
  if (!sink) return;
  try {
    sink(toSwallowedErrorLogDraft(event));
  } catch {
    // 中文注释：日志写入失败只丢这条诊断，业务结果照常返回。
  }
}

function errorOwnCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.trim()) return code.trim().slice(0, 120);
  }
  return "none";
}

function errorName(error: unknown): string {
  if (error instanceof Error) return error.name || "Error";
  return error === null ? "null" : typeof error;
}

/** 区域名进类别，只保留安全字符，防止拼出奇怪的类别。 */
function normalizeArea(area: string): string {
  const normalized = area.trim().toLowerCase().replace(/[^a-z0-9-]+/gu, "-").slice(0, 48);
  return normalized || "pos";
}

export function toSwallowedErrorLogDraft(event: SwallowedErrorEvent): ApplicationLogDraft {
  const area = normalizeArea(event.area);
  const context: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(event.context ?? {})) {
    if (value === null || value === undefined) continue;
    // 上下文字段名加前缀，避免覆盖固定字段（area / action / errorCode 等）。
    context[`ctx.${key}`] = typeof value === "string" ? value.slice(0, 200) : value;
  }
  return {
    level: event.level ?? "Warning",
    message: `POS ${area} ${event.action} failed.`,
    category: `${area}.diagnostic`,
    error: event.error,
    properties: {
      area,
      action: event.action.slice(0, 120),
      errorCode: event.errorCode ?? "none",
      errorName: errorName(event.error),
      errorOwnCode: errorOwnCode(event.error),
      ...context,
    },
  };
}
