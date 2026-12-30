// 群聊客户端的真实接线：令牌、入口和网络。流程在 http.ts。
// 不写日志：消息内容、令牌都不能进中心日志。
import axios, { isAxiosError, isCancel } from "axios";
import {
  getAccountSessionGeneration,
  isAccountSwitchInProgress,
  isStaleSessionGeneration,
  waitForAccountSwitchIdle,
} from "@/modules/account-switch/account-switch-gate";
import { isIosReviewSessionActive } from "@/modules/ios-review/session";
import { apiClient } from "@/shared/api/client";
import { buildApiBaseUrl, getStoredApiHost } from "@/shared/api/config";
import { apiTransportSelector, ensureApiTransportHydrated } from "@/shared/api/transport";
import { classifyTransportFailure } from "@/shared/api/transport-failover";
import { SecureStorage } from "@/shared/storage/secure";
import { unwrapApiEnvelope } from "@/shared/api/api-envelope";
import { createChatApi } from "./api";
import { normalizeCall, type CallInfo } from "./call";
import { ACCOUNT_SESSION_CHANGED, ChatError, toChatError } from "./errors";
import { createChatHttp, toChatBaseUrl, type ChatEntry, type ChatSession } from "./http";

// 数组写成 kinds=a&kinds=b。axios 默认写成 kinds[]=a，群聊服务认不出来，等于没筛。
const chatAxios = axios.create({ timeout: 20_000, paramsSerializer: { indexes: null } });
/** 本机联调时群聊服务的端口；线上走域名，不用它。 */
const LOCAL_CHAT_PORT = process.env.EXPO_PUBLIC_CHAT_API_PORT?.trim() || "5005";

export async function openChatSession(): Promise<ChatSession> {
  await waitForAccountSwitchIdle();
  const generation = getAccountSessionGeneration();
  const isCurrent = () => !isAccountSwitchInProgress() && !isStaleSessionGeneration(generation);
  // 审核会话完全离线，绝不能碰到真实的群聊服务。
  const token = isIosReviewSessionActive() ? null : await SecureStorage.getToken();
  if (!token) throw new ChatError("CHAT_UNAUTHORIZED", 401);
  if (!isCurrent()) throw new ChatError(ACCOUNT_SESSION_CHANGED);
  return { token, isCurrent };
}

/**
 * 续令牌不另写一套：用主客户端发一个轻量请求，令牌过期时它会自己续期、排队、处理换账号，续不了就退出登录。
 * 回来以后读到的就是新令牌。
 */
export async function renewChatSession(rejectedToken: string): Promise<ChatSession> {
  const session = await openChatSession();
  // 别的请求已经续过了。
  if (session.token !== rejectedToken) return session;
  try {
    await apiClient.get("/auth/current");
  } catch (error) {
    // 主接口暂时连不上不等于登录失效，按网络问题提示，稍后重试。
    throw new ChatError(isAxiosError(error) && !error.response ? "CHAT_AUTH_UNAVAILABLE" : "CHAT_UNAUTHORIZED");
  }
  return openChatSession();
}

export async function resolveChatEntry(isRead: boolean): Promise<ChatEntry> {
  const [identityHost] = await Promise.all([getStoredApiHost(), ensureApiTransportHydrated()]);
  const entryOf = (usedHost: string): ChatEntry => ({
    baseUrl: toChatBaseUrl(buildApiBaseUrl(usedHost), LOCAL_CHAT_PORT),
    reportSuccess: () => apiTransportSelector.reportSuccess(identityHost, usedHost),
    fallbackFor: (error) => {
      const kind = classifyTransportFailure({
        code: isAxiosError(error) ? error.code : undefined,
        status: isAxiosError(error) ? error.response?.status : undefined,
        isCancel: isCancel(error),
      });
      // 超时不算：可能只是群聊那台机器慢，不该带着主接口一起换入口。
      if (kind !== "network" && kind !== "edge") return null;
      apiTransportSelector.reportFailure(identityHost, usedHost, kind);
      const fallback = apiTransportSelector.fallbackFor(identityHost, usedHost);
      return fallback ? entryOf(fallback) : null;
    },
  });
  return entryOf(apiTransportSelector.resolve(identityHost, { probe: isRead }));
}

export const chatApi = createChatApi(
  createChatHttp({
    openSession: openChatSession,
    renewSession: renewChatSession,
    resolveEntry: resolveChatEntry,
    send: async ({ method, path, params, data, signal }, baseUrl, token) =>
      (
        await chatAxios.request({
          method,
          url: `${baseUrl}/v1${path}`,
          params,
          data,
          signal,
          headers: { Authorization: `Bearer ${token}` },
        })
      ).data,
    readFailure: (error) =>
      isAxiosError(error) && !isCancel(error)
        ? { status: error.response?.status ?? null, data: error.response?.data }
        : null,
  }),
);

/**
 * 通话里用的接口：凭这一通的令牌，不看登录。锁着屏接起来时登录令牌早就过期了，也没有界面可以续。
 * 不换备用入口重发：通话页每隔几秒会再问一次。
 */
async function sendWithTicket(ticket: string, method: "get" | "post", path: string, data?: unknown): Promise<unknown> {
  const entry = await resolveChatEntry(method === "get");
  try {
    const response = await chatAxios.request({
      method,
      url: `${entry.baseUrl}/v1/calls/rt/${path}`,
      data,
      headers: { Authorization: `Call ${ticket}` },
    });
    return unwrapApiEnvelope(response.data);
  } catch (error) {
    if (!isAxiosError(error) || isCancel(error)) throw error;
    throw toChatError({ status: error.response?.status ?? null, data: error.response?.data });
  }
}

export const callTicketApi = {
  current: async (ticket: string): Promise<CallInfo | null> => normalizeCall(await sendWithTicket(ticket, "get", "current")),
  invite: async (ticket: string, userGuids: string[]): Promise<CallInfo | null> =>
    normalizeCall(await sendWithTicket(ticket, "post", "invite", { userGuids })),
  leave: async (ticket: string): Promise<void> => {
    await sendWithTicket(ticket, "post", "leave");
  },
};
