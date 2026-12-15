// 群聊请求的流程：带令牌发出 → 401 时续一次令牌再发 → 线路不通时换备用入口再发一次。
// 真正的网络、令牌和入口由 client.ts 注入，这里只管顺序，方便单测。
import { unwrapApiEnvelope } from "@/shared/api/api-envelope";
import { ACCOUNT_SESSION_CHANGED, ChatError, toChatError, type HttpFailure } from "./errors";

export interface ChatRequest {
  method: "get" | "post" | "put" | "patch" | "delete";
  /** 相对 /chat-api/v1 的路径。 */
  path: string;
  params?: Record<string, unknown>;
  data?: unknown;
  signal?: AbortSignal;
  /** 重复执行会出错的请求（建群）：线路不通时不换入口重发，因为前一次可能已经成功了。 */
  once?: boolean;
}

/** 一次登录会话。换账号以后 isCurrent 变成 false，旧账号的结果一律作废。 */
export interface ChatSession {
  token: string;
  isCurrent: () => boolean;
}

export interface ChatEntry {
  /** 形如 https://hotbargain.vip/chat-api。 */
  baseUrl: string;
  reportSuccess: () => void;
  /** 这次失败算不算线路问题；算的话返回备用入口，没有备用时返回 null。 */
  fallbackFor: (error: unknown) => ChatEntry | null;
}

export interface ChatHttpDeps {
  openSession: () => Promise<ChatSession>;
  /** 令牌被拒以后取一个新的；登录真的失效时由主客户端负责退出登录，这里会抛错。 */
  renewSession: (rejectedToken: string) => Promise<ChatSession>;
  resolveEntry: (isRead: boolean) => Promise<ChatEntry>;
  send: (request: ChatRequest, baseUrl: string, token: string) => Promise<unknown>;
  /** 取出 HTTP 状态和内容；不是 HTTP 错误（比如主动取消）时返回 null，原样抛出。 */
  readFailure: (error: unknown) => HttpFailure | null;
}

export type ChatHttp = (request: ChatRequest) => Promise<unknown>;

/**
 * 换入口重发对写请求也安全：发消息靠客户端编号去重，标已读、撤回、拉人、改群信息、禁言、置顶重复执行结果不变。
 * 不能重复执行的要带 once。令牌被拒时服务端还没处理，续完令牌再发不受影响。
 */
export function createChatHttp(deps: ChatHttpDeps): ChatHttp {
  return async (request) => {
    let session = await deps.openSession();
    let entry = await deps.resolveEntry(request.method === "get");
    let renewed = false;
    let switched = false;
    for (;;) {
      let result: unknown;
      try {
        result = await deps.send(request, entry.baseUrl, session.token);
      } catch (error) {
        const failure = deps.readFailure(error);
        if (!failure) throw error;
        if (!session.isCurrent()) throw new ChatError(ACCOUNT_SESSION_CHANGED);
        if (failure.status === 401 && !renewed) {
          renewed = true;
          session = await deps.renewSession(session.token);
          continue;
        }
        const fallback = entry.fallbackFor(error);
        if (fallback && !switched && !request.once) {
          switched = true;
          entry = fallback;
          continue;
        }
        throw toChatError(failure);
      }
      if (!session.isCurrent()) throw new ChatError(ACCOUNT_SESSION_CHANGED);
      entry.reportSuccess();
      return unwrapApiEnvelope(result);
    }
  };
}

/**
 * 群聊地址跟着主接口的地址走：HTTPS 的域名由 Nginx 按路径转到群聊机器，其余（局域网、本机联调）直连群聊服务自己的端口。
 * 从主接口地址推出来，就不用再维护一份「哪些主机走 HTTPS」的名单。
 */
export function toChatBaseUrl(apiBaseUrl: string, localPort: string): string {
  const url = new URL(apiBaseUrl);
  return url.protocol === "https:" ? `https://${url.host}/chat-api` : `http://${url.hostname}:${localPort}/chat-api`;
}
