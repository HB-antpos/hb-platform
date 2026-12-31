// 请求流程：401 续令牌、线路不通换入口、换账号作废；以及错误怎么变成提示。
import assert from "node:assert/strict";
import test from "node:test";
import { ACCOUNT_SESSION_CHANGED, ChatError, chatErrorKey, isConversationGone, isUnanswered, type HttpFailure } from "./errors";
import { createChatHttp, toChatBaseUrl, type ChatEntry } from "./http";

class Failure extends Error {
  constructor(readonly failure: HttpFailure | null) {
    super("failure");
  }
}
const refused = (status: number | null, errorCode?: string) =>
  new Failure({ status, data: errorCode ? { success: false, message: "后端文案", errorCode } : "<html>" });
const ok = (data: unknown) => ({ success: true, data });

/** outcomes 依次是每次发出的结果；Error 会抛出。 */
function setup(outcomes: unknown[], { fallback = false } = {}) {
  const sent: string[] = [];
  const state = { current: true, renewed: 0, reported: 0 };
  const session = (token: string) => ({ token, isCurrent: () => state.current });
  const entry = (baseUrl: string, next: ChatEntry | null): ChatEntry => ({
    baseUrl,
    reportSuccess: () => void (state.reported += 1),
    fallbackFor: (error) => ((error as Failure).failure?.status === null ? next : null),
  });
  const http = createChatHttp({
    openSession: async () => session("old"),
    renewSession: async () => {
      state.renewed += 1;
      return session("new");
    },
    resolveEntry: async () => entry("main", fallback ? entry("backup", entry("main", null)) : null),
    send: async (_request, baseUrl, token) => {
      sent.push(`${baseUrl}:${token}`);
      const outcome = outcomes.shift();
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
    readFailure: (error) => (error instanceof Failure ? error.failure : null),
  });
  return { sent, state, run: () => http({ method: "get", path: "/me" }), runOnce: () => http({ method: "post", path: "/conversations", once: true }) };
}
const codeOf = (code: string) => (error: unknown) => error instanceof ChatError && error.code === code;

test("令牌过期：续一次再发；新令牌还是被拒就报登录失效，不会一直续", async () => {
  const renewed = setup([refused(401, "CHAT_UNAUTHORIZED"), ok(7)]);
  assert.equal(await renewed.run(), 7);
  assert.deepEqual(renewed.sent, ["main:old", "main:new"]);
  assert.equal(renewed.state.reported, 1);

  const rejected = setup([refused(401, "CHAT_UNAUTHORIZED"), refused(401, "CHAT_UNAUTHORIZED")]);
  await assert.rejects(rejected.run, codeOf("CHAT_UNAUTHORIZED"));
  assert.equal(rejected.state.renewed, 1);
});

test("线路不通：换备用入口一次；没有备用或备用也不通时按断网提示", async () => {
  const switched = setup([refused(null), ok(1)], { fallback: true });
  assert.equal(await switched.run(), 1);
  assert.deepEqual(switched.sent, ["main:old", "backup:old"]);

  const down = setup([refused(null), refused(null)], { fallback: true });
  await assert.rejects(down.run, (error) => chatErrorKey(error) === "errors.network");
  assert.equal(down.sent.length, 2);
  await assert.rejects(setup([refused(null)]).run, (error) => chatErrorKey(error) === "errors.network");
});

test("建群这类不能重复的请求：线路不通时不换入口重发，令牌过期照样续", async () => {
  const down = setup([refused(null), ok(1)], { fallback: true });
  await assert.rejects(down.runOnce, (error) => isUnanswered(error));
  assert.deepEqual(down.sent, ["main:old"]);
  assert.equal(await setup([refused(401, "CHAT_UNAUTHORIZED"), ok(2)]).runOnce(), 2);
  assert.equal(isUnanswered(new ChatError("CHAT_STORE_GROUP_EXISTS", 409)), false);
});

test("中途换了账号：成功和失败的结果都作废", async () => {
  for (const outcome of [ok(1), refused(401, "CHAT_UNAUTHORIZED")]) {
    const run = setup([outcome]);
    run.state.current = false;
    await assert.rejects(run.run, codeOf(ACCOUNT_SESSION_CHANGED));
    assert.equal(run.state.renewed, 0);
  }
});

test("主动取消的请求原样抛出，不当成错误提示", async () => {
  const cancelled = new Failure(null);
  await assert.rejects(setup([cancelled]).run, (error) => error === cancelled);
});

test("错误按错误码提示；不是群聊服务的回答也认得出", async () => {
  const keyOf = (outcome: Failure) => setup([outcome]).run().then(() => "", chatErrorKey);
  assert.equal(await keyOf(refused(403, "CHAT_SEND_NOT_ALLOWED")), "errors.sendNotAllowed");
  assert.equal(await keyOf(refused(429, "CHAT_TOO_MANY_REQUESTS")), "errors.tooManyRequests");
  assert.equal(await keyOf(refused(502)), "errors.unavailable");
  assert.equal(await keyOf(refused(400, "以后新加的")), "errors.generic");
  assert.equal(isConversationGone(new ChatError("CHAT_CONVERSATION_NOT_FOUND", 404)), true);
  assert.equal(isConversationGone(new ChatError("CHAT_FORBIDDEN", 403)), false);
});

test("群聊地址跟着主接口走", () => {
  assert.equal(toChatBaseUrl("https://hotbargain.vip/api", "5005"), "https://hotbargain.vip/chat-api");
  assert.equal(toChatBaseUrl("http://192.168.1.8:5002/api", "5005"), "http://192.168.1.8:5005/chat-api");
});
