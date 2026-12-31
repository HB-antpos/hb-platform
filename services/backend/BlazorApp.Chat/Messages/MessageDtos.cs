using System.Text.Json;

namespace BlazorApp.Chat.Messages;

internal static class MessageKinds
{
    public const string Text = "text";
    public const string Image = "image";
    public const string Voice = "voice";
    public const string File = "file";
    public const string Product = "product";
    public const string Order = "order";
    public const string System = "system";

    /// <summary>打卡卡片，见 <see cref="PunchCardService"/>。</summary>
    public const string Punch = "punch";
}

public sealed record PersonDto(string UserGuid, string DisplayName);

/// <param name="Body">文字消息的内容；撤回后为空。</param>
/// <param name="Payload">图片、语音、文件、商品卡片、订货单、系统消息、打卡卡片的附加数据；撤回后为空。</param>
/// <param name="ReadCount">多少人已读，只有自己发的消息才有。</param>
public sealed record MessageDto(
    Guid Id,
    Guid ConversationId,
    long Seq,
    string Kind,
    PersonDto? Sender,
    string? ClientMessageId,
    string? Body,
    JsonElement? Payload,
    ReplyDto? ReplyTo,
    IReadOnlyList<PersonDto> Mentions,
    DateTimeOffset CreatedAt,
    DateTimeOffset? RecalledAt,
    PersonDto? RecalledBy,
    long? ReadCount);

/// <summary>被引用的消息，现查现拼：原消息撤回后这里也看不到内容。</summary>
/// <param name="Text">文字的前 100 个字，或商品名称、文件名。</param>
public sealed record ReplyDto(long Seq, string Kind, PersonDto? Sender, string? Text, bool Recalled);

/// <summary>找聊天记录的条件，都可以不填，填了的要同时满足。</summary>
/// <param name="Kinds">只看这几种消息；撤回了的不算。</param>
/// <param name="From">从这一刻起（含）。「哪一天」由 App 按手机时区算好再传。</param>
/// <param name="To">到这一刻为止（不含）。</param>
public sealed record MessageFilter(string? Keyword, string[]? Kinds, string? SenderGuid, DateTimeOffset? From, DateTimeOffset? To);

/// <summary>按序号从小到大。</summary>
public sealed record MessagePage(IReadOnlyList<MessageDto> Items, bool HasMore);

/// <summary>手机上存了聊天记录的 App 用：离开期间，已经存下的消息有哪些变化。</summary>
/// <param name="Cursor">下次从这一刻起问。故意比现在早一点，见 <see cref="MessageService.GetChangesAsync"/>。</param>
/// <param name="Conversations">我现在所在的全部会话，没有撤回的也列出来：不在里面的，手机上的记录要删掉。</param>
public sealed record MessageChanges(DateTimeOffset Cursor, IReadOnlyList<ConversationChanges> Conversations);

/// <param name="VisibleAfterSeq">只看得到这个序号之后的消息，更早的手机上也要删掉。</param>
public sealed record ConversationChanges(Guid ConversationId, long VisibleAfterSeq, IReadOnlyList<RecalledMessage> Recalled);

public sealed record RecalledMessage(long Seq, DateTimeOffset RecalledAt, PersonDto RecalledBy);

public sealed record SendMessageRequest(
    string? ClientMessageId,
    string? Kind,
    string? Body,
    Guid? AttachmentId,
    ProductCard? Product,
    OrderCard? Order,
    long? ReplyToSeq,
    IReadOnlyList<string>? Mentions);

/// <summary>不存价格和库存：看的人打开时用自己的身份向主后台现查。</summary>
public sealed record ProductCard(string? ProductCode, string? ItemNumber, string? Name, string? StoreCode);

public sealed record OrderCard(string? OrderGuid, string? OrderNo);

public sealed record MarkReadRequest(long Seq);

public sealed record MarkReadResult(long LastReadSeq, long UnreadCount);
