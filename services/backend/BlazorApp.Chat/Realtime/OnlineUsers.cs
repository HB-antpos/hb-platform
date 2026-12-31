namespace BlazorApp.Chat.Realtime;

/// <summary>现在连着实时通道的人：已经实时收到消息，不用再推送。服务是单实例，放内存就够。</summary>
public sealed class OnlineUsers
{
    // 同一个人可能有几台手机，按连接数算。
    private readonly Dictionary<string, int> _connections = new(StringComparer.Ordinal);

    public void Add(string userGuid)
    {
        lock (_connections)
        {
            _connections[userGuid] = _connections.GetValueOrDefault(userGuid) + 1;
        }
    }

    public void Remove(string userGuid)
    {
        lock (_connections)
        {
            if (_connections.GetValueOrDefault(userGuid) <= 1)
            {
                _connections.Remove(userGuid);
            }
            else
            {
                _connections[userGuid]--;
            }
        }
    }

    public bool Contains(string userGuid)
    {
        lock (_connections)
        {
            return _connections.ContainsKey(userGuid);
        }
    }
}
