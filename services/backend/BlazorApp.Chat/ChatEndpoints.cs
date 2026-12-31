using BlazorApp.Chat.Attachments;
using BlazorApp.Chat.Auth;
using BlazorApp.Chat.Calls;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.Intercom;
using BlazorApp.Chat.Messages;
using BlazorApp.Chat.Roster;
using BlazorApp.Chat.Translation;

namespace BlazorApp.Chat;

/// <summary><c>/chat-api/v1</c> 下的接口。全部要求账号启用并且有「使用群聊」权限。</summary>
internal static class ChatEndpoints
{
    public static void Map(RouteGroupBuilder v1)
    {
        v1.MapGet("/me", (HttpContext http, CallService calls, TranslationService translation, AttachmentService attachments) =>
        {
            var user = http.GetChatUser();
            return ChatResponse.Ok(new
            {
                user.UserGuid,
                user.DisplayName,
                user.StoreCodes,
                user.PrimaryStoreCodes,
                user.CanManageMembers,
                user.CanManageStoreGroup,
                user.IsAdmin,
                // 没配置或者关了总开关时也是 false，App 里就没有通话按钮。
                CanCall = calls.CanCall(user),
                CallMaxParticipants = calls.MaxParticipants,
                // 没开放私聊时是 false，App 里就没有「发消息」和「发起私聊」。
                CanDirect = user.DirectScope != null,
                // 没开放翻译时是 false，App 里就没有翻译菜单和输入框里的翻译开关。
                CanTranslate = translation.CanTranslate(user),
                // 能发多大的文件。没配置对象存储时是 0，App 里就没有「文件」。
                MaxFileBytes = attachments.FileLimit,
            });
        });
        v1.MapGet("/unread-summary", async (HttpContext http, ConversationService service, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetUnreadSummaryAsync(http.GetChatUser(), ct)));

        v1.MapGet("/directory/users", async (
            HttpContext http, DirectoryQueries directory, DirectorySyncService sync,
            string? storeCode, string? keyword, Guid? conversationId, CancellationToken ct) =>
        {
            var user = http.GetChatUser();
            // App 每次打开选人页都会来取一次：名单旧了先找主后台同步，后台刚授权的人马上选得到。
            DirectoryQueries.RequireManager(user);
            await sync.RefreshIfStaleAsync(ct);
            return ChatResponse.Ok(await directory.GetUsersAsync(user, storeCode, keyword, conversationId, ct));
        });
        v1.MapGet("/directory/stores", async (HttpContext http, DirectoryQueries directory, CancellationToken ct) =>
            ChatResponse.Ok(await directory.GetStoresAsync(http.GetChatUser(), ct)));

        v1.MapGet("/conversations", async (
            HttpContext http, ConversationService service, string? keyword, bool? all, CancellationToken ct) =>
            ChatResponse.Ok(await service.ListAsync(http.GetChatUser(), keyword, all ?? false, ct)));
        v1.MapPost("/conversations", async (
            HttpContext http, ConversationService service, CreateConversationRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.CreateAsync(http.GetChatUser(), request, ct)));

        // 私聊：能找谁、打开和某个人的私聊（没有就建）。谁都能用，不限店长。
        v1.MapGet("/direct/people", async (
            HttpContext http, DirectService service, DirectorySyncService sync, CancellationToken ct) =>
        {
            // 和选人页一样先补一次目录：后台刚开通群聊的同事马上找得到。
            await sync.RefreshIfStaleAsync(ct);
            return ChatResponse.Ok(await service.GetPeopleAsync(http.GetChatUser(), ct));
        });
        v1.MapPost("/direct", async (HttpContext http, DirectService service, OpenDirectRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.OpenAsync(http.GetChatUser(), request, ct)));

        var conversation = v1.MapGroup("/conversations/{id:guid}");
        conversation.MapGet("", async (HttpContext http, ConversationService service, Guid id, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetAsync(http.GetChatUser(), id, ct)));
        conversation.MapPatch("", async (
            HttpContext http, ConversationService service, Guid id, UpdateConversationRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.UpdateAsync(http.GetChatUser(), id, request, ct)));
        conversation.MapDelete("", async (HttpContext http, ConversationService service, Guid id, CancellationToken ct) =>
        {
            await service.DissolveAsync(http.GetChatUser(), id, ct);
            return ChatResponse.Ok<object?>(null);
        });
        conversation.MapPost("/members", async (
            HttpContext http, ConversationService service, Guid id, AddMembersRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.AddMembersAsync(http.GetChatUser(), id, request, ct)));
        conversation.MapDelete("/members/{userGuid}", async (
            HttpContext http, ConversationService service, Guid id, string userGuid, CancellationToken ct) =>
            ChatResponse.Ok(await service.RemoveMemberAsync(http.GetChatUser(), id, userGuid, ct)));
        // 门店群顶上的排班那一行。不是门店群、没有可显示的排班时 weeks 是空的。
        conversation.MapGet("/roster", async (HttpContext http, RosterService service, Guid id, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetAsync(http.GetChatUser(), id, ct)));
        // 按人禁言：再调一次就是改时长。解除没禁言的人也算成功。
        conversation.MapPut("/members/{userGuid}/mute", async (
            HttpContext http, ConversationService service, Guid id, string userGuid, MuteMemberRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.MuteMemberAsync(http.GetChatUser(), id, userGuid, request, ct)));
        conversation.MapDelete("/members/{userGuid}/mute", async (
            HttpContext http, ConversationService service, Guid id, string userGuid, CancellationToken ct) =>
            ChatResponse.Ok(await service.UnmuteMemberAsync(http.GetChatUser(), id, userGuid, ct)));
        // 置顶消息：已经置顶的再置顶、没置顶的取消，都算成功。
        conversation.MapPost("/pins", async (
            HttpContext http, ConversationService service, Guid id, PinMessageRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.PinMessageAsync(http.GetChatUser(), id, request, ct)));
        conversation.MapDelete("/pins/{seq:long}", async (
            HttpContext http, ConversationService service, Guid id, long seq, CancellationToken ct) =>
            ChatResponse.Ok(await service.UnpinMessageAsync(http.GetChatUser(), id, seq, ct)));
        conversation.MapPost("/leave", async (HttpContext http, ConversationService service, Guid id, CancellationToken ct) =>
        {
            await service.LeaveAsync(http.GetChatUser(), id, ct);
            return ChatResponse.Ok<object?>(null);
        });
        conversation.MapPatch("/me", async (
            HttpContext http, ConversationService service, Guid id, UpdateMySettingsRequest request, CancellationToken ct) =>
        {
            await service.UpdateMySettingsAsync(http.GetChatUser(), id, request, ct);
            return ChatResponse.Ok<object?>(null);
        });

        // 只有私聊能用：删除自己这边的聊天、接收或不接收对方的消息。
        conversation.MapDelete("/my-messages", async (HttpContext http, DirectService service, Guid id, CancellationToken ct) =>
        {
            await service.DeleteHistoryAsync(http.GetChatUser(), id, ct);
            return ChatResponse.Ok<object?>(null);
        });
        conversation.MapPut("/receiving", async (
            HttpContext http, DirectService service, Guid id, SetReceivingRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.SetReceivingAsync(http.GetChatUser(), id, request, ct)));

        conversation.MapGet("/messages", async (
            HttpContext http, MessageService service, Guid id, long? beforeSeq, long? afterSeq, int? limit, string? keyword,
            string[]? kinds, string? senderGuid, DateTimeOffset? from, DateTimeOffset? to, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetPageAsync(
                http.GetChatUser(), id, beforeSeq, afterSeq, limit, new MessageFilter(keyword, kinds, senderGuid, from, to), ct)));
        conversation.MapPost("/messages", async (
            HttpContext http, MessageService service, Guid id, SendMessageRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.SendAsync(http.GetChatUser(), id, request, ct)));
        conversation.MapPost("/read", async (
            HttpContext http, MessageService service, Guid id, MarkReadRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.MarkReadAsync(http.GetChatUser(), id, request, ct)));

        // 中英翻译。前两个只传哪一条，原文由服务端自己取；最后一个翻的是还没发出去的字。
        conversation.MapPost("/messages/{seq:long}/translation", async (
            HttpContext http, TranslationService service, Guid id, long seq, TranslateRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.TranslateMessageAsync(http.GetChatUser(), id, seq, request, ct)));
        conversation.MapPost("/notice/translation", async (
            HttpContext http, TranslationService service, Guid id, TranslateRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.TranslateNoticeAsync(http.GetChatUser(), id, request, ct)));
        conversation.MapPost("/draft-translation", async (
            HttpContext http, TranslationService service, Guid id, TranslateDraftRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.TranslateDraftAsync(http.GetChatUser(), id, request, ct)));

        // 手机上存了聊天记录的 App 连上时来问：离开期间撤回了哪些、哪些已经看不到了。第一次不带 since。
        v1.MapGet("/message-changes", async (HttpContext http, MessageService service, DateTimeOffset? since, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetChangesAsync(http.GetChatUser(), since, ct)));
        v1.MapPost("/messages/{id:guid}/recall", async (HttpContext http, MessageService service, Guid id, CancellationToken ct) =>
            ChatResponse.Ok(await service.RecallAsync(http.GetChatUser(), id, ct)));

        v1.MapPost("/attachments/presign", async (
            HttpContext http, AttachmentService service, PresignRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.PresignAsync(http.GetChatUser(), request, ct)));
        v1.MapGet("/attachments/{id:guid}/url", async (HttpContext http, AttachmentService service, Guid id, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetUrlAsync(http.GetChatUser(), id, ct)));

        IntercomEndpoints.MapApp(v1);
        CallEndpoints.MapApp(v1);
    }
}
