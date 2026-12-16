namespace BlazorApp.Chat.Conversations;

/// <summary>私聊现在为什么不能发。App 按它显示输入栏上的那行字。</summary>
internal static class DirectBlocks
{
    /// <summary>对方的账号停用了。系统分不出是不是离职。</summary>
    public const string PeerDisabled = "peerDisabled";

    /// <summary>对方没有群聊权限，或者私聊还没对他开放。</summary>
    public const string PeerNoAccess = "peerNoAccess";

    /// <summary>我关掉了接收。自己这边也不能发，免得只能单方面说话。</summary>
    public const string RefusedByMe = "refusedByMe";

    public const string RefusedByPeer = "refusedByPeer";
}

/// <summary>私聊的两个人现在的情况。</summary>
/// <param name="PeerIsManager">对方是店长或总部。会有工作安排，所以不能关掉接收他的消息。</param>
/// <param name="RefusedByMe">只算现在还起作用的：关了接收以后对方当了店长，就不再算。</param>
internal sealed record DirectState(
    string PeerGuid, bool PeerEnabled, bool PeerCanUse, bool PeerIsManager, bool RefusedByMe, bool RefusedByPeer)
{
    /// <summary>两边都关了接收时先说我自己的：这一条我能马上改。</summary>
    public string? Block =>
        !PeerEnabled ? DirectBlocks.PeerDisabled
        : !PeerCanUse ? DirectBlocks.PeerNoAccess
        : RefusedByMe ? DirectBlocks.RefusedByMe
        : RefusedByPeer ? DirectBlocks.RefusedByPeer
        : null;

    public static string Describe(string block) => block switch
    {
        DirectBlocks.PeerDisabled => "对方的账号已停用，不能再发消息",
        DirectBlocks.PeerNoAccess => "对方没有开通群聊，收不到消息",
        DirectBlocks.RefusedByMe => "你没有接收对方的消息，先恢复接收才能发",
        _ => "对方现在不接收消息",
    };
}
