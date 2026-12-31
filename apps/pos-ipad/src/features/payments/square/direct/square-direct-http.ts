import { SQUARE_API_VERSION, type SquareDirectHttpRequest } from "./square-direct-wire";

/**
 * 直连 Square 专用的 HTTP 客户端，和 POS API 的网络层完全分开：
 * 那一层会附上设备和收银员凭据、收到 401 会让收银员重新登录、还会拒绝我们域名以外的地址。
 */
export type SquareDirectHttpResponse = Readonly<{
  status: number;
  /** 解析后的 JSON；正文不是 JSON 时为 null。 */
  body: unknown;
}>;

export type SquareDirectHttpClient = (
  request: SquareDirectHttpRequest,
  accessToken: string,
  signal: AbortSignal,
) => Promise<SquareDirectHttpResponse>;

type FetchLike = (
  url: string,
  init: Readonly<{
    method: string;
    headers: Readonly<Record<string, string>>;
    body?: string;
    signal: AbortSignal;
    credentials: "omit";
  }>,
) => Promise<Readonly<{ status: number; text(): Promise<string> }>>;

/**
 * 用 fetch 而不用 axios：axios 的异常对象里带着整个请求配置，包括 Authorization 头，
 * 万一被别处记进日志就泄露了令牌。
 */
export function createSquareDirectHttpClient(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): SquareDirectHttpClient {
  return async (request, accessToken, signal) => {
    const response = await fetchImpl(request.url, {
      method: request.method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
        "Square-Version": SQUARE_API_VERSION,
        // 查询结账状态不能用系统网络层缓存的旧响应。
        "Cache-Control": "no-cache",
        ...(request.body === null ? {} : { "Content-Type": "application/json" }),
      },
      ...(request.body === null ? {} : { body: request.body }),
      credentials: "omit",
      signal,
    });
    return { status: response.status, body: parseJson(await response.text()) };
  };
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}
