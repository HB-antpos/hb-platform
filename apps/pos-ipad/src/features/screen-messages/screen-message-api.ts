import type { ScreenMessage, ScreenMessageImage } from "./screen-message-state";

import {
  HbposApiError,
  unwrapHbposEnvelope,
  type HbposEnvelope,
  type HbposTransport,
} from "@/core/api/hbpos-api";

/**
 * 收银屏消息的收银接口（契约第 3 节）。字段定义以
 * apps/pos-wpf/src/Hbpos.Contracts/ScreenMessages/ScreenMessageContracts.cs 为准，JSON 是 camelCase。
 * 接口只认设备凭据（由 transport 统一带上），没人登录的收银员登录页也能调。
 */
const SCREEN_MESSAGES_PATH = "/api/v1/stores/current/screen-messages";

/** 告诉服务端本机会显示比对提醒的两张照片；没有这一项的旧版收不到这类消息。 */
const SCREEN_MESSAGE_CAPABILITIES = "face-hit";
/** 打开了「充气预定」的收银机才声明：服务端会把本店待充气的预定放进同一次返回。 */
const BALLOON_BOOKING_CAPABILITY = "booking";
const FACE_HIT_KIND = "face-hit";

type PosScreenMessageImageDto = Readonly<{
  id?: unknown;
  url?: unknown;
  width?: unknown;
  height?: unknown;
  role?: unknown;
}>;

type PosScreenMessageDto = Readonly<{
  id?: unknown;
  body?: unknown;
  isUrgent?: unknown;
  senderName?: unknown;
  targetAllDevices?: unknown;
  createdAtUtc?: unknown;
  expiresAtUtc?: unknown;
  images?: unknown;
  kind?: unknown;
  scorePercent?: unknown;
  capturedAtUtc?: unknown;
}>;

type PosScreenMessageSyncDto = Readonly<{
  changed?: unknown;
  hash?: unknown;
  messages?: unknown;
  serverTimeUtc?: unknown;
  bookings?: unknown;
}>;

export type ScreenMessageSync = Readonly<{
  changed: boolean;
  hash: string;
  /** changed 为 false 时是 null：本机手里的列表已是最新。 */
  messages: readonly ScreenMessage[] | null;
  serverTimeMs: number | null;
  /** 只有声明了要预定才有这一项：原样交给充气预定去整理，收银屏消息自己不看。 */
  balloonBookings?: unknown;
}>;

export type ScreenMessageAckInput = Readonly<{
  /** 当前登录收银员；登录页（没人登录）确认时两项都是 null。 */
  cashierId: string | null;
  cashierName: string | null;
  /** 这条消息在本机被手动点「先收银」的次数。 */
  minimizeCount: number;
  appVersion: string | null;
}>;

/** acked = 已确认；gone = 服务端返回 404（已撤回 / 已过期 / 不是发给本机的），卡片直接撤掉。 */
export type ScreenMessageAckOutcome = "acked" | "gone";

/** bridge 依赖的最小接口，测试里直接给假实现。 */
export type ScreenMessagePort = Readonly<{
  fetchPending(knownHash: string): Promise<ScreenMessageSync>;
  /** 网络不通或服务端出错时抛出，由界面提示「稍后再按一次」。 */
  acknowledge(
    id: string,
    input: ScreenMessageAckInput,
  ): Promise<ScreenMessageAckOutcome>;
}>;

/** 运行时挂给界面的服务：接口 + 回执里要带的 App 版本号。 */
export type ScreenMessageRuntimeService = ScreenMessagePort &
  Readonly<{ appVersion: string }>;

export class HbposScreenMessageApi implements ScreenMessagePort {
  public constructor(private readonly transport: HbposTransport) {}

  public async fetchPending(
    knownHash: string,
    options: Readonly<{ balloonBookings?: boolean }> = {},
  ): Promise<ScreenMessageSync> {
    const withBookings = options.balloonBookings === true;
    const response = await this.transport.request<
      HbposEnvelope<PosScreenMessageSyncDto>
    >({
      method: "GET",
      url: `${SCREEN_MESSAGES_PATH}/pending`,
      params: {
        caps: withBookings
          ? `${SCREEN_MESSAGE_CAPABILITIES},${BALLOON_BOOKING_CAPABILITY}`
          : SCREEN_MESSAGE_CAPABILITIES,
        // 启动后第一次是空串：不带这个参数，服务端一定返回完整列表。
        ...(knownHash ? { knownHash } : {}),
      },
    });
    const body = unwrapHbposEnvelope(response.data);
    const sync = normalizeScreenMessageSync(body);
    return withBookings ? { ...sync, balloonBookings: body.bookings } : sync;
  }

  public async acknowledge(
    id: string,
    input: ScreenMessageAckInput,
  ): Promise<ScreenMessageAckOutcome> {
    try {
      const response = await this.transport.request<HbposEnvelope<unknown>>({
        method: "POST",
        url: `${SCREEN_MESSAGES_PATH}/${encodeURIComponent(id)}/ack`,
        data: input,
      });
      unwrapHbposEnvelope(response.data);
      return "acked";
    } catch (error: unknown) {
      // 404：消息已撤回 / 已过期，客户端直接把卡片撤掉。其余错误交给界面按「网络不通」提示。
      // 网关 / 认证页回的 404（正文不是 POS API 的信封）不算数：那不是服务端对这条消息的结论。
      if (
        error instanceof HbposApiError &&
        error.status === 404 &&
        error.apiEnvelope !== false
      ) {
        return "gone";
      }
      throw error;
    }
  }
}

/** 把接口返回整理成状态机用的结构；字段缺失或类型不对的消息整条丢弃，不让一条坏数据拖垮整个列表。 */
export function normalizeScreenMessageSync(
  dto: PosScreenMessageSyncDto,
): ScreenMessageSync {
  const changed = dto.changed === true;
  const messages =
    changed && Array.isArray(dto.messages)
      ? dto.messages
          .map((item) => normalizeMessage(item as PosScreenMessageDto | null))
          .filter((message): message is ScreenMessage => message !== null)
      : null;
  return {
    // changed 为 true 却没有列表（不该出现）时按「没变」处理，保留屏幕上已有的消息。
    changed: changed && messages !== null,
    hash: typeof dto.hash === "string" ? dto.hash : "",
    messages,
    serverTimeMs: parseTime(dto.serverTimeUtc),
  };
}

function normalizeMessage(dto: PosScreenMessageDto | null): ScreenMessage | null {
  if (!dto || typeof dto !== "object") return null;
  const id = typeof dto.id === "string" ? dto.id.trim() : "";
  const createdAtMs = parseTime(dto.createdAtUtc);
  if (!id || typeof dto.body !== "string" || createdAtMs === null) return null;
  const images = Array.isArray(dto.images)
    ? dto.images
        .map((item) => normalizeImage(item as PosScreenMessageImageDto | null))
        .filter((image): image is ScreenMessageImage => image !== null)
    : [];
  return {
    id,
    body: dto.body,
    isUrgent: dto.isUrgent === true,
    senderName: typeof dto.senderName === "string" ? dto.senderName.trim() : "",
    targetAllDevices: dto.targetAllDevices === true,
    createdAtMs,
    expiresAtMs: parseTime(dto.expiresAtUtc) ?? createdAtMs,
    images: Object.freeze(images),
    ...(dto.kind === FACE_HIT_KIND
      ? {
          faceHit: {
            scorePercent: positiveNumber(dto.scorePercent),
            capturedAtMs: parseTime(dto.capturedAtUtc),
          },
        }
      : {}),
  };
}

function normalizeImage(
  dto: PosScreenMessageImageDto | null,
): ScreenMessageImage | null {
  if (!dto || typeof dto !== "object") return null;
  const id = typeof dto.id === "string" ? dto.id.trim() : "";
  const url = typeof dto.url === "string" ? dto.url.trim() : "";
  // 只接受 http(s) 下载地址；别的协议一律当作没有这张图。
  if (!id || !/^https?:\/\//iu.test(url)) return null;
  return {
    id,
    url,
    width: positiveNumber(dto.width),
    height: positiveNumber(dto.height),
    ...(dto.role === "reference" || dto.role === "capture"
      ? { role: dto.role }
      : {}),
  };
}

function parseTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}
