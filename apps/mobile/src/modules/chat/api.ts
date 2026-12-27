// 群聊接口。路径对应 services/backend/BlazorApp.Chat/ChatEndpoints.cs。
import {
  normalizeCallInvite,
  normalizeCallJoined,
  normalizeCallPeople,
  normalizeCallRecords,
  type CallInvitation,
  type CallKind,
  type CallPerson,
  type CallRecordPage,
  type JoinedCall,
} from "./call";
import { ChatError } from "./errors";
import { HISTORY_PAGE_SIZE, type HistoryQuery } from "./history-filter";
import type { ChatHttp } from "./http";
import {
  normalizeIntercomMembers,
  normalizeIntercomOpened,
  normalizeIntercomState,
  type IntercomMember,
  type IntercomOpened,
  type IntercomState,
} from "./intercom";
import type { FetchMessagePage } from "./messages";
import { normalizeRoster, type RosterView } from "./roster";
import type { TranslationTarget } from "./translation";
import {
  normalizeAttachmentUrl,
  normalizeConversationDetail,
  normalizeConversationList,
  normalizeDirectPeople,
  normalizeDirectoryStores,
  normalizeDirectoryUsers,
  normalizeMarkReadResult,
  normalizeMe,
  normalizeMessageChanges,
  normalizeMessagePage,
  normalizeSentMessage,
  normalizeTranslation,
  normalizeUploadTicket,
} from "./normalize";
import type {
  ChatMe,
  ChatMessage,
  ConversationDetail,
  ConversationSummary,
  CreateConversationRequest,
  DirectoryStore,
  DirectoryUser,
  DirectPerson,
  MarkReadResult,
  MessageChanges,
  MessagePage,
  MuteMemberRequest,
  MyConversationSettings,
  PresignRequest,
  SendMessageRequest,
  UpdateConversationRequest,
  UploadTicket,
} from "./types";

export type ChatApi = ReturnType<typeof createChatApi>;

/** 登记「这台手机能接电话」。没有谷歌服务的 PDA 不带推送令牌，带自己生成的等来电令牌。 */
export interface RegisterCallDeviceRequest {
  deviceId: string;
  platform: "ios" | "android";
  pushKind: string | null;
  pushToken: string | null;
  sandbox: boolean;
  waitToken: string | null;
}

export function createChatApi(http: ChatHttp) {
  const room = (conversationId: string) => `/conversations/${encodeURIComponent(conversationId)}`;
  return {
    /** 确认登录有效。令牌过期时会顺带续好，建实时连接前用。 */
    async checkSession(): Promise<void> {
      await http({ method: "get", path: "/me" });
    },

    async me(signal?: AbortSignal): Promise<ChatMe> {
      return normalizeMe(await http({ method: "get", path: "/me", signal }));
    },

    // ---- 对讲。路径对应 BlazorApp.Chat/Intercom/IntercomEndpoints.cs 的 MapApp。

    /** 我现在能不能用对讲、在哪家店、开着还是关着。 */
    async intercomState(signal?: AbortSignal): Promise<IntercomState> {
      return normalizeIntercomState(await http({ method: "get", path: "/intercom/state", signal }));
    },

    /**
     * 开对讲。once：重发会再开一次，把刚拿到令牌的那一次顶掉。回答不完整时返回 null。
     * conversationId：在哪个门店群里点的；不带就是在班的那家店。管理员、店长没打卡手动开要带。
     */
    async openIntercom(
      deviceId: string,
      platform: "ios" | "android",
      conversationId: string | null,
    ): Promise<IntercomOpened | null> {
      return normalizeIntercomOpened(
        await http({
          method: "post",
          path: "/intercom/open",
          data: conversationId ? { deviceId, platform, conversationId } : { deviceId, platform },
          once: true,
        }),
      );
    },

    /** 自己关，或者提示里点「这次不开」。同一张上班卡不再弹提示。 */
    async closeIntercom(signal?: AbortSignal): Promise<void> {
      await http({ method: "post", path: "/intercom/close", signal });
    },

    /** 这个门店群谁开着对讲，再加上今天在这家店上班但没开的。群里有对讲权限的人都能看，不用打卡。 */
    async intercomMembers(conversationId: string, signal?: AbortSignal): Promise<IntercomMember[]> {
      return normalizeIntercomMembers(
        await http({ method: "get", path: "/intercom/members", params: { conversationId }, signal }),
      );
    },

    // ---- 视频 / 语音通话。路径对应 BlazorApp.Chat/Calls/CallEndpoints.cs。通话里用的几个接口凭通话令牌，在 client.ts。

    /** 这个群里每个人能不能打。自己不在里面。 */
    async callPeople(conversationId: string, signal?: AbortSignal): Promise<CallPerson[]> {
      return normalizeCallPeople(await http({ method: "get", path: "/calls/people", params: { conversationId }, signal }));
    },

    /** 打给这几个人。once：重发会再打一通。回答不完整时返回 null。 */
    async startCall(conversationId: string, kind: CallKind, userGuids: string[], deviceId: string): Promise<JoinedCall | null> {
      return normalizeCallJoined(
        await http({ method: "post", path: "/calls", data: { conversationId, kind, userGuids, deviceId }, once: true }),
      );
    },

    /** 还没结束的通话，中途进去。 */
    async joinCall(callId: string, deviceId: string): Promise<JoinedCall | null> {
      return normalizeCallJoined(
        await http({ method: "post", path: `/calls/${encodeURIComponent(callId)}/join`, data: { deviceId }, once: true }),
      );
    },

    /** 现在有没有正在响我的电话。推送丢了时，打开 App 靠它响。 */
    async activeCall(signal?: AbortSignal): Promise<CallInvitation | null> {
      return normalizeCallInvite(await http({ method: "get", path: "/calls/active", signal }));
    },

    async callRecords(missed: boolean, before: string | null, signal?: AbortSignal): Promise<CallRecordPage> {
      const params = { ...(missed ? { missed: true } : {}), ...(before ? { before } : {}) };
      return normalizeCallRecords(await http({ method: "get", path: "/calls", params, signal }));
    },

    async registerCallDevice(data: RegisterCallDeviceRequest): Promise<void> {
      await http({ method: "put", path: "/calls/device", data });
    },

    async removeCallDevice(deviceId: string, signal?: AbortSignal): Promise<void> {
      await http({ method: "delete", path: `/calls/device/${encodeURIComponent(deviceId)}`, signal });
    },

    /** 10 秒后让这台手机响一次。 */
    async testRing(deviceId: string): Promise<void> {
      await http({ method: "post", path: "/calls/test-ring", data: { deviceId } });
    },

    // ---- 私聊。发消息、图片、已读、撤回、免打扰、置顶聊天都用群聊的接口。

    /** 我能找的人；没开通群聊的也在里面，标着不能发。 */
    async directPeople(signal?: AbortSignal): Promise<DirectPerson[]> {
      return normalizeDirectPeople(await http({ method: "get", path: "/direct/people", signal }));
    },

    /** 打开和某个人的私聊，没有就建一个。重发不会建出第二个。 */
    async openDirect(userGuid: string): Promise<ConversationDetail> {
      return normalizeConversationDetail(await http({ method: "post", path: "/direct", data: { userGuid } }));
    },

    /** 删除聊天记录，只删自己这边。 */
    async deleteMyMessages(conversationId: string): Promise<void> {
      await http({ method: "delete", path: `${room(conversationId)}/my-messages` });
    },

    /** 接不接收对方的消息。关掉以后两边都不能发。 */
    async setReceiving(conversationId: string, receiving: boolean): Promise<ConversationDetail> {
      return normalizeConversationDetail(await http({ method: "put", path: `${room(conversationId)}/receiving`, data: { receiving } }));
    },

    /** 传 conversationId 时会标出谁已经在群里。 */
    async directoryUsers(conversationId: string | null, signal?: AbortSignal): Promise<DirectoryUser[]> {
      const params = conversationId ? { conversationId } : undefined;
      return normalizeDirectoryUsers(await http({ method: "get", path: "/directory/users", params, signal }));
    },

    async directoryStores(signal?: AbortSignal): Promise<DirectoryStore[]> {
      return normalizeDirectoryStores(await http({ method: "get", path: "/directory/stores", signal }));
    },

    async createConversation(data: CreateConversationRequest): Promise<ConversationDetail> {
      return normalizeConversationDetail(await http({ method: "post", path: "/conversations", data, once: true }));
    },

    async updateConversation(conversationId: string, data: UpdateConversationRequest): Promise<ConversationDetail> {
      return normalizeConversationDetail(await http({ method: "patch", path: room(conversationId), data }));
    },

    async dissolve(conversationId: string): Promise<void> {
      await http({ method: "delete", path: room(conversationId) });
    },

    async addMembers(conversationId: string, userGuids: string[]): Promise<ConversationDetail> {
      return normalizeConversationDetail(
        await http({ method: "post", path: `${room(conversationId)}/members`, data: { userGuids } }),
      );
    },

    async removeMember(conversationId: string, userGuid: string): Promise<ConversationDetail> {
      return normalizeConversationDetail(
        await http({ method: "delete", path: `${room(conversationId)}/members/${encodeURIComponent(userGuid)}` }),
      );
    },

    // ---- 按人禁言、置顶消息。成功都返回最新的群聊详情，直接写进缓存就行。

    /** 禁言一个人，或者给已经禁言的人改时长（再发一次就是改）。 */
    async muteMember(conversationId: string, userGuid: string, data: MuteMemberRequest): Promise<ConversationDetail> {
      return normalizeConversationDetail(
        await http({ method: "put", path: `${room(conversationId)}/members/${encodeURIComponent(userGuid)}/mute`, data }),
      );
    },

    async unmuteMember(conversationId: string, userGuid: string): Promise<ConversationDetail> {
      return normalizeConversationDetail(
        await http({ method: "delete", path: `${room(conversationId)}/members/${encodeURIComponent(userGuid)}/mute` }),
      );
    },

    /** 按消息在群里的序号置顶。满了服务端回 CHAT_PIN_LIMIT。 */
    async pinMessage(conversationId: string, seq: number): Promise<ConversationDetail> {
      return normalizeConversationDetail(await http({ method: "post", path: `${room(conversationId)}/pins`, data: { seq } }));
    },

    async unpinMessage(conversationId: string, seq: number): Promise<ConversationDetail> {
      return normalizeConversationDetail(
        await http({ method: "delete", path: `${room(conversationId)}/pins/${encodeURIComponent(String(seq))}` }),
      );
    },

    async leave(conversationId: string): Promise<void> {
      await http({ method: "post", path: `${room(conversationId)}/leave` });
    },

    async updateMySettings(conversationId: string, data: MyConversationSettings): Promise<void> {
      await http({ method: "patch", path: `${room(conversationId)}/me`, data });
    },

    /** 我在的群。带 keyword 时按群名和成员姓名搜。 */
    /** all：连自己不在的群一起找，只有总部能用。 */
    async conversations(keyword: string, signal?: AbortSignal, all = false): Promise<ConversationSummary[]> {
      const params = { ...(keyword ? { keyword } : {}), ...(all ? { all: true } : {}) };
      return normalizeConversationList(await http({ method: "get", path: "/conversations", params, signal }));
    },

    async detail(conversationId: string, signal?: AbortSignal): Promise<ConversationDetail> {
      return normalizeConversationDetail(await http({ method: "get", path: room(conversationId), signal }));
    },

    /** 门店群顶上的排班：本周和下周。还没同步过排班的店 weeks 是空的。 */
    async roster(conversationId: string, signal?: AbortSignal): Promise<RosterView> {
      return normalizeRoster(await http({ method: "get", path: `${room(conversationId)}/roster`, signal }));
    },

    async messages(conversationId: string, query: Parameters<FetchMessagePage>[0], signal?: AbortSignal): Promise<MessagePage> {
      return normalizeMessagePage(
        await http({ method: "get", path: `${room(conversationId)}/messages`, params: { ...query }, signal }),
      );
    },

    /** 离开期间撤回了哪些、哪些看不到了。since 是上次返回的 cursor，第一次为空。 */
    async messageChanges(since: string | null, signal?: AbortSignal): Promise<MessageChanges> {
      const changes = normalizeMessageChanges(
        await http({ method: "get", path: "/message-changes", params: since ? { since } : {}, signal }),
      );
      if (!changes) throw new ChatError("CHAT_SERVER_ERROR");
      return changes;
    },

    /** 按条件找消息，从最新的往前翻。 */
    async findMessages(conversationId: string, query: HistoryQuery, beforeSeq: number | null, signal?: AbortSignal): Promise<MessagePage> {
      const params = { ...query, limit: HISTORY_PAGE_SIZE, ...(beforeSeq === null ? {} : { beforeSeq }) };
      return normalizeMessagePage(await http({ method: "get", path: `${room(conversationId)}/messages`, params, signal }));
    },

    async presign(data: PresignRequest): Promise<UploadTicket> {
      return normalizeUploadTicket(await http({ method: "post", path: "/attachments/presign", data }));
    },

    /** 看图、听语音的地址，1 小时内有效。 */
    async attachmentUrl(attachmentId: string, signal?: AbortSignal): Promise<string> {
      return normalizeAttachmentUrl(
        await http({ method: "get", path: `/attachments/${encodeURIComponent(attachmentId)}/url`, signal }),
      );
    },

    async send(conversationId: string, data: SendMessageRequest): Promise<ChatMessage> {
      return normalizeSentMessage(await http({ method: "post", path: `${room(conversationId)}/messages`, data }));
    },

    // ---- 中英翻译。看消息和公告只说是哪一条，原文由服务端自己取。

    async translateMessage(conversationId: string, seq: number, target: TranslationTarget): Promise<string> {
      const path = `${room(conversationId)}/messages/${encodeURIComponent(String(seq))}/translation`;
      return normalizeTranslation(await http({ method: "post", path, data: { target } }));
    },

    async translateNotice(conversationId: string, target: TranslationTarget): Promise<string> {
      return normalizeTranslation(await http({ method: "post", path: `${room(conversationId)}/notice/translation`, data: { target } }));
    },

    /** 还没发出去的字。mentionNames：@ 了哪些人，名字不翻，也不发给外部服务。 */
    async translateDraft(
      conversationId: string,
      data: { text: string; target: TranslationTarget; mentionNames: readonly string[] },
      signal: AbortSignal,
    ): Promise<string> {
      return normalizeTranslation(await http({ method: "post", path: `${room(conversationId)}/draft-translation`, data, signal }));
    },

    async markRead(conversationId: string, seq: number): Promise<MarkReadResult> {
      return normalizeMarkReadResult(await http({ method: "post", path: `${room(conversationId)}/read`, data: { seq } }));
    },

    async recall(messageId: string): Promise<ChatMessage> {
      return normalizeSentMessage(await http({ method: "post", path: `/messages/${encodeURIComponent(messageId)}/recall` }));
    },
  };
}
