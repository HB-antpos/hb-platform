namespace BlazorApp.Chat.Calls;

/// <summary>
/// 没有谷歌服务的 PDA 收不到推送，后台一直挂着一条连接等来电。这里只负责「有动静了，醒一醒」，
/// 醒来以后自己去库里查，所以通知丢一次、重复一次都没关系。服务是单实例，放内存就够。
/// </summary>
internal sealed class CallWaiters
{
    private readonly Dictionary<string, List<Waiter>> _waiters = new(StringComparer.Ordinal);

    // 点了「试响一次」的手机。等来电的连接正好断开重连时，也要能补上。
    private readonly Dictionary<string, DateTimeOffset> _tests = new(StringComparer.Ordinal);

    /// <summary>先登记再去查库，这样查库期间来的通知也不会漏。用完要释放。</summary>
    public Waiter Register(string userGuid)
    {
        var waiter = new Waiter(this, userGuid);
        lock (_waiters)
        {
            (_waiters.TryGetValue(userGuid, out var list) ? list : _waiters[userGuid] = []).Add(waiter);
        }

        return waiter;
    }

    public void Wake(string userGuid)
    {
        lock (_waiters)
        {
            foreach (var waiter in _waiters.GetValueOrDefault(userGuid) ?? [])
            {
                waiter.Signal();
            }
        }
    }

    public void RequestTest(string userGuid, string deviceId, DateTimeOffset until)
    {
        lock (_tests)
        {
            _tests[deviceId] = until;
        }

        Wake(userGuid);
    }

    /// <summary>这台手机要不要试响。问过一次就没有了。</summary>
    public bool TakeTest(string deviceId, DateTimeOffset now)
    {
        lock (_tests)
        {
            return _tests.Remove(deviceId, out var until) && now < until;
        }
    }

    private void Remove(Waiter waiter)
    {
        lock (_waiters)
        {
            if (_waiters.TryGetValue(waiter.UserGuid, out var list) && list.Remove(waiter) && list.Count == 0)
            {
                _waiters.Remove(waiter.UserGuid);
            }
        }
    }

    public sealed class Waiter(CallWaiters owner, string userGuid) : IDisposable
    {
        private readonly TaskCompletionSource _signal = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public string UserGuid => userGuid;

        public Task Signaled => _signal.Task;

        public void Signal() => _signal.TrySetResult();

        public void Dispose() => owner.Remove(this);
    }
}
