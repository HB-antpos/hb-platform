namespace Hbpos.Client.Tests;

/// <summary>
/// 记录一个测试类里创建过的假客屏窗口服务，供测试类在 <c>Dispose</c> 时统一触发"客屏关闭"。
/// </summary>
/// <remarks>
/// <para>
/// <c>CustomerDisplayOrchestrator</c> 没有 <c>Dispose</c>：生产里它是活到进程结束的单例，
/// 周期广告刷新只在"客屏关闭"时取消。测试里的假窗口服务从不关闭，于是每个加载过购物车的
/// 编排器都会留下一个跑到测试进程退出的刷新循环，持续往进程级 <c>ConsoleLog</c> 写日志，
/// 成为依赖全局日志状态的测试的并发干扰源。
/// </para>
/// <para>
/// 每个测试类的假窗口服务各持有一份静态实例（不要跨测试类共用）：xUnit 同一个类里的测试
/// 顺序执行，所以"上一条测试登记、Dispose 时清空"不会误关别的测试正在用的窗口；
/// 跨类共用则会在并行集合下互相关掉对方的窗口。
/// </para>
/// </remarks>
internal sealed class CustomerDisplayCloseRegistry
{
    private readonly object _gate = new();
    private readonly List<Action> _raiseClosedCallbacks = [];

    public void Register(Action raiseClosed)
    {
        lock (_gate)
        {
            _raiseClosedCallbacks.Add(raiseClosed);
        }
    }

    public void CloseAll()
    {
        Action[] callbacks;
        lock (_gate)
        {
            callbacks = _raiseClosedCallbacks.ToArray();
            _raiseClosedCallbacks.Clear();
        }

        foreach (var raiseClosed in callbacks)
        {
            raiseClosed();
        }
    }
}
