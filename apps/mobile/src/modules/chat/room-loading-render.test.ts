// 列表页提前取、聊天页直接显示的真实渲染测试：真 hook、真 react-query，只把网络、路由和登录状态换成桩。
// 接口每次慢 0.3 秒（店里到新加坡差不多这么久），钉住：点进去第一帧就有消息；离开列表页、切到后台不再取；不标已读。
import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { create } from "zustand";
import { createChatCache } from "./cache";
import { NO_HISTORY } from "./local-history";
import { chatKeys } from "./routes";
import { conversationOf, detailOf, ME, messageOf } from "./test-data";
import type { ConversationSummary } from "./types";

const DELAY_MS = 300;

test("列表页提前取好：点进去第一帧就有消息，不出现转圈", async () => {
  Object.assign(globalThis, { __DEV__: false, IS_REACT_ACT_ENVIRONMENT: true, React });
  const mockModule = (name: string, exports: object) => {
    const filename = require.resolve(name);
    const module = new Module(filename);
    module.filename = filename;
    module.loaded = true;
    module.exports = exports;
    require.cache[filename] = module;
  };
  const rendererReact = require.resolve("react", { paths: [require.resolve("test-renderer")] });
  if (rendererReact !== require.resolve("react")) mockModule(rendererReact, React);

  const useRoute = create(() => ({ focused: true }));
  mockModule("expo-router", { useIsFocused: () => useRoute((state) => state.focused) });
  mockModule("expo-crypto", { randomUUID: () => "id" });
  mockModule(require.resolve("../../store/auth-store"), { useAuthStore: create(() => ({ user: { userGUID: ME.userGuid } })) });
  mockModule(require.resolve("./local-history-runtime"), { localHistoryOf: () => NO_HISTORY });
  mockModule(require.resolve("./availability"), { isChatAvailable: true });
  mockModule(require.resolve("./attachment-files"), { uploadAttachment: async () => "", releaseAttachmentFile: () => undefined });
  const requests: string[] = [];
  const slow = async <T>(name: string, result: T): Promise<T> => {
    requests.push(name);
    await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
    return result;
  };
  let listed: ConversationSummary[] = [conversationOf({ id: "a" }), conversationOf({ id: "b", isMember: false })];
  mockModule(require.resolve("./client"), {
    chatApi: {
      conversations: () => slow("列表", listed),
      messages: (id: string) => slow(`消息 ${id}`, { items: [1, 2, 3, 4, 5].map((seq) => messageOf(seq, { conversationId: id })), hasMore: false }),
      detail: (id: string) => slow(`群信息 ${id}`, detailOf({ conversation: conversationOf({ id }) })),
      markRead: () => slow("标已读", { lastReadSeq: 5 }),
    },
  });

  const { createRoot } = await import("test-renderer");
  const { useChatRoom, useConversationDetail, useConversations, useWarmRooms } = await import("./hooks");
  const { useChatConnectionStore } = await import("./connection-store");
  const client = new QueryClient();
  let refetchList: () => Promise<unknown> = async () => undefined;
  const List = () => {
    const conversations = useConversations();
    refetchList = conversations.refetch;
    useWarmRooms(conversations.data);
    return null;
  };
  /** 每画一帧记一次：转圈，还是几条消息。 */
  const frames: string[] = [];
  const Room = ({ id }: { id: string }) => {
    const { messages, detail } = useChatRoom(id);
    frames.push(messages.isLoading ? "转圈" : `${messages.data?.items.length} 条${detail.data ? "，有群信息" : ""}`);
    return null;
  };
  const root = createRoot();
  // 和真 App 一样：聊天页盖在上面时，列表页还挂着，只是不在前面了。
  const show = (room: string | null) =>
    act(async () => {
      useRoute.setState({ focused: room === null });
      root.render(
        React.createElement(QueryClientProvider, { client }, React.createElement(List), room ? React.createElement(Room, { key: room, id: room }) : null),
      );
    });
  const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

  await show(null);
  await wait(DELAY_MS * 4);
  assert.deepEqual(requests, ["列表", "消息 a", "群信息 a"], "自己不在的群 b 不取，也没有标已读");

  await show("a");
  assert.equal(frames[0], "5 条，有群信息");
  assert.equal(frames.includes("转圈"), false);
  await wait(DELAY_MS * 2);
  assert.deepEqual(requests.splice(0), ["列表", "消息 a", "群信息 a", "消息 a"], "进去以后后台核对一遍");

  // 聊天页开着时来了新会话：列表页不在前面，先不取；回到列表页再补。
  listed = [conversationOf({ id: "a" }), conversationOf({ id: "c" })];
  await act(async () => { await refetchList(); });
  await wait(DELAY_MS * 2);
  assert.deepEqual(requests.splice(0), ["列表"]);
  await act(async () => useChatConnectionStore.setState({ foreground: false }));
  await show(null);
  await wait(DELAY_MS);
  assert.deepEqual(requests.splice(0), [], "App 在后台，不取");
  await act(async () => useChatConnectionStore.setState({ foreground: true }));
  await wait(DELAY_MS * 3);
  assert.deepEqual(requests.splice(0), ["消息 c", "群信息 c"]);

  // 聊天页上面开着群信息页时退群，两页一起关：消息和群信息都不留。
  const Info = ({ id }: { id: string }) => {
    useConversationDetail(id);
    return null;
  };
  const showPages = (...pages: React.ReactElement[]) =>
    act(async () => { root.render(React.createElement(QueryClientProvider, { client }, React.createElement(List), ...pages)); });
  await showPages(React.createElement(Room, { key: "room", id: "a" }), React.createElement(Info, { key: "info", id: "a" }));
  await wait(DELAY_MS * 2);
  createChatCache(client, ME.userGuid, NO_HISTORY).removeConversation("a");
  assert.ok(client.getQueryData(chatKeys.detail(ME.userGuid, "a")));
  await showPages();
  assert.equal(client.getQueryData(chatKeys.messages(ME.userGuid, "a")), undefined);
  assert.equal(client.getQueryData(chatKeys.detail(ME.userGuid, "a")), undefined);

  await act(async () => { root.unmount(); });
  client.clear();
});
