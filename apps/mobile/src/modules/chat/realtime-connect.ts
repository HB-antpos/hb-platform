// 建一条到群聊服务的 SignalR 连接。只收不发：发消息、标已读都走普通接口。
import { chatApi, openChatSession, resolveChatEntry } from "./client";
import { CHAT_EVENTS, type ChatConnection, type ChatConnectionHandlers } from "./realtime";

export async function connectChatRealtime({ onEvent, onClose }: ChatConnectionHandlers): Promise<ChatConnection> {
  // 先走一次普通请求：令牌过期时它会续好，入口不通时它会换备用的。
  // SignalR 握手被拒时只给一句文字，分不出是不是 401，没法自己续。
  await chatApi.checkSession();
  // 用到才加载：没有群聊权限的人启动 App 时不必解析这个库。
  const { HubConnectionBuilder, LogLevel } = await import("@microsoft/signalr");
  const [session, entry] = await Promise.all([openChatSession(), resolveChatEntry(true)]);
  const connection = new HubConnectionBuilder()
    .withUrl(`${entry.baseUrl}/hubs/chat`, { accessTokenFactory: () => session.token, timeout: 20_000 })
    // 它的日志会带出收到的内容和连接编号。
    .configureLogging(LogLevel.None)
    .build();
  for (const name of CHAT_EVENTS) {
    connection.on(name, (payload: unknown) => onEvent(name, payload));
  }
  connection.onclose(() => onClose());
  await connection.start();
  return { stop: () => connection.stop() };
}
