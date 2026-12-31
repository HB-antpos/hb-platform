using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Hbpos.Client.Wpf.Services;

/// <summary>本机电源能力：能不能休眠、插电时是否允许唤醒定时器。</summary>
/// <param name="HibernateAllowed">系统允许休眠（powercfg /hibernate on 已开、固件支持）。</param>
/// <param name="AcWakeTimersSetting">
/// 当前电源计划「插电时允许使用唤醒定时器」的取值：0 = 禁用、1 = 启用、2 = 仅重要的唤醒定时器；读不到为 null。
/// 应用自己设的定时器不算「重要」，所以只有 1 才可靠。
/// </param>
public sealed record HibernateCapabilities(bool HibernateAllowed, int? AcWakeTimersSetting)
{
    public bool WakeTimersAllowed => AcWakeTimersSetting == 1;

    public string Describe() =>
        $"hibernateAllowed={HibernateAllowed} acWakeTimers={AcWakeTimersSetting?.ToString(System.Globalization.CultureInfo.InvariantCulture) ?? "unknown"}";
}

/// <summary>已设好的唤醒定时器；Dispose 时取消并释放。</summary>
public interface IWakeTimer : IDisposable
{
    DateTimeOffset WakeAtUtc { get; }

    /// <summary>定时器已经到点（用来区分「定时唤醒」与「有人按了电源键」）。</summary>
    bool HasFired { get; }
}

public sealed record SystemHibernateResult(bool Succeeded, int ErrorCode, string? Message = null);

/// <summary>Windows 电源操作的最窄抽象，只为让协调器能在测试里替换。</summary>
public interface IPowerManagementService
{
    HibernateCapabilities GetCapabilities();

    /// <summary>设一个能把电脑从休眠里叫醒的定时器；本机不支持时返回 null 并给出原因。</summary>
    IWakeTimer? TryArmWakeTimer(DateTimeOffset wakeAtUtc, out string? error);

    /// <summary>让电脑休眠。返回时电脑已经醒来（或休眠命令失败）。</summary>
    Task<SystemHibernateResult> HibernateAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// 打开 / 关闭「保持系统与屏幕常亮」。必须始终在同一个线程上调用（WPF UI 线程）：
    /// Windows 把这个状态记在调用线程上，换线程关不掉。
    /// </summary>
    void SetKeepAwake(bool enabled);

    /// <summary>记下「现在」的输入时间戳，配合 <see cref="HasUserInputSince"/> 判断之后有没有人碰过键盘 / 鼠标 / 扫码枪。</summary>
    int CaptureInputMarker();

    /// <summary>
    /// 自 <paramref name="marker"/> 之后有没有用户输入。有人操作过，Windows 就不再把这次唤醒当成「无人值守」，可以放心交还给电源计划。
    /// </summary>
    bool HasUserInputSince(int marker);
}

public sealed class WindowsPowerManagementService : IPowerManagementService
{
    private const string LogCategory = "Hibernate";

    // 电源设置 GUID：睡眠子组 / 允许使用唤醒定时器（powercfg 别名 SUB_SLEEP / RTCWAKE）。
    private static readonly Guid SleepSubgroup = new("238C9FA8-0AAD-41ED-83F4-97BE242C8F20");
    private static readonly Guid AllowWakeTimersSetting = new("BD3B718A-0680-4D9D-8AB2-E1D2B4AC806D");

    private const uint CreateWaitableTimerManualReset = 0x00000001;
    private const uint TimerAllAccess = 0x001F0003;
    private const int ErrorNotSupported = 50;
    private const uint WaitObject0 = 0;

    private const uint EsContinuous = 0x80000000;
    private const uint EsSystemRequired = 0x00000001;
    private const uint EsDisplayRequired = 0x00000002;

    public HibernateCapabilities GetCapabilities()
    {
        bool hibernateAllowed;
        try
        {
            hibernateAllowed = IsPwrHibernateAllowed();
        }
        catch (Exception ex) when (ex is DllNotFoundException or EntryPointNotFoundException)
        {
            hibernateAllowed = false;
        }

        return new HibernateCapabilities(hibernateAllowed, ReadAcWakeTimersSetting());
    }

    public IWakeTimer? TryArmWakeTimer(DateTimeOffset wakeAtUtc, out string? error)
    {
        var handle = CreateWaitableTimerExW(IntPtr.Zero, null, CreateWaitableTimerManualReset, TimerAllAccess);
        if (handle.IsInvalid)
        {
            error = $"create-timer-failed win32={Marshal.GetLastWin32Error()}";
            handle.Dispose();
            return null;
        }

        // 关键逻辑：正数 = 绝对时间（UTC FILETIME）；最后一个参数 true 表示到点时把电脑从睡眠 / 休眠里叫醒。
        var dueTime = wakeAtUtc.ToFileTime();
        var ok = SetWaitableTimer(handle, ref dueTime, 0, IntPtr.Zero, IntPtr.Zero, true);
        var lastError = Marshal.GetLastWin32Error();
        if (!ok || lastError == ErrorNotSupported)
        {
            // 成功但 GetLastError = ERROR_NOT_SUPPORTED：计时会照常走，但这台机器不支持定时唤醒。
            error = ok ? "resume-not-supported" : $"set-timer-failed win32={lastError}";
            CancelWaitableTimer(handle);
            handle.Dispose();
            return null;
        }

        error = null;
        return new WaitableWakeTimer(handle, wakeAtUtc);
    }

    public Task<SystemHibernateResult> HibernateAsync(CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        // SetSuspendState 会一直阻塞到电脑醒来，放到线程池执行，返回后协调器在 UI 线程上继续。
        return Task.Run(() =>
        {
            if (!TryEnableShutdownPrivilege(out var privilegeError))
            {
                return new SystemHibernateResult(false, privilegeError, "enable SeShutdownPrivilege failed");
            }

            // bHibernate=true 休眠（不是睡眠）；bWakeupEventsDisabled=false 才允许唤醒定时器生效。
            var ok = SetSuspendState(true, false, false);
            return ok
                ? new SystemHibernateResult(true, 0)
                : new SystemHibernateResult(false, Marshal.GetLastWin32Error(), "SetSuspendState failed");
        }, CancellationToken.None);
    }

    public void SetKeepAwake(bool enabled)
    {
        // ES_DISPLAY_REQUIRED 同时会点亮屏幕：定时唤醒默认是「无人值守唤醒」，不点亮、约 2 分钟后会自己睡回去。
        var flags = enabled ? EsContinuous | EsSystemRequired | EsDisplayRequired : EsContinuous;
        if (SetThreadExecutionState(flags) == 0)
        {
            ConsoleLog.WriteWarning(LogCategory, $"SetThreadExecutionState failed enabled={enabled}");
        }
    }

    public int CaptureInputMarker() => Environment.TickCount;

    public bool HasUserInputSince(int marker)
    {
        var info = new LastInputInfo { Size = (uint)Marshal.SizeOf<LastInputInfo>() };
        if (!GetLastInputInfo(ref info))
        {
            return false;
        }

        // 两个都是 GetTickCount 口径（约 49.7 天回绕一次），用有符号差值比较，回绕也不会算错。
        return unchecked((int)(info.Time - (uint)marker)) > 0;
    }

    private static int? ReadAcWakeTimersSetting()
    {
        var schemePointer = IntPtr.Zero;
        try
        {
            if (PowerGetActiveScheme(IntPtr.Zero, out schemePointer) != 0 || schemePointer == IntPtr.Zero)
            {
                return null;
            }

            var scheme = Marshal.PtrToStructure<Guid>(schemePointer);
            var subgroup = SleepSubgroup;
            var setting = AllowWakeTimersSetting;
            return PowerReadACValueIndex(IntPtr.Zero, ref scheme, ref subgroup, ref setting, out var value) == 0
                ? (int)value
                : null;
        }
        catch (Exception ex) when (ex is DllNotFoundException or EntryPointNotFoundException)
        {
            return null;
        }
        finally
        {
            if (schemePointer != IntPtr.Zero)
            {
                LocalFree(schemePointer);
            }
        }
    }

    // 休眠需要 SeShutdownPrivilege：普通用户也有这个权限，只是默认未启用，调用前要先启用。
    private static bool TryEnableShutdownPrivilege(out int error)
    {
        const uint TokenAdjustPrivileges = 0x0020;
        const uint TokenQuery = 0x0008;
        const uint SePrivilegeEnabled = 0x00000002;

        if (!OpenProcessToken(GetCurrentProcess(), TokenAdjustPrivileges | TokenQuery, out var token))
        {
            error = Marshal.GetLastWin32Error();
            return false;
        }

        using (token)
        {
            if (!LookupPrivilegeValueW(null, "SeShutdownPrivilege", out var luid))
            {
                error = Marshal.GetLastWin32Error();
                return false;
            }

            var privileges = new TokenPrivileges
            {
                PrivilegeCount = 1,
                Luid = luid,
                Attributes = SePrivilegeEnabled
            };
            var adjusted = AdjustTokenPrivileges(token, false, ref privileges, 0, IntPtr.Zero, IntPtr.Zero);
            // AdjustTokenPrivileges 返回 true 也可能没生效（ERROR_NOT_ALL_ASSIGNED = 1300），必须再看 LastError。
            error = Marshal.GetLastWin32Error();
            return adjusted && error == 0;
        }
    }

    private sealed class WaitableWakeTimer(SafeWaitHandle handle, DateTimeOffset wakeAtUtc) : IWakeTimer
    {
        private bool _disposed;

        public DateTimeOffset WakeAtUtc { get; } = wakeAtUtc;

        public bool HasFired => !_disposed && WaitForSingleObject(handle, 0) == WaitObject0;

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }

            _disposed = true;
            CancelWaitableTimer(handle);
            handle.Dispose();
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct LastInputInfo
    {
        public uint Size;
        public uint Time;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Luid
    {
        public uint LowPart;
        public int HighPart;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TokenPrivileges
    {
        public uint PrivilegeCount;
        public Luid Luid;
        public uint Attributes;
    }

    [DllImport("powrprof.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.I1)]
    private static extern bool SetSuspendState(
        [MarshalAs(UnmanagedType.I1)] bool hibernate,
        [MarshalAs(UnmanagedType.I1)] bool forceCritical,
        [MarshalAs(UnmanagedType.I1)] bool disableWakeEvent);

    [DllImport("powrprof.dll")]
    [return: MarshalAs(UnmanagedType.I1)]
    private static extern bool IsPwrHibernateAllowed();

    [DllImport("powrprof.dll")]
    private static extern uint PowerGetActiveScheme(IntPtr userRootPowerKey, out IntPtr activePolicyGuid);

    [DllImport("powrprof.dll")]
    private static extern uint PowerReadACValueIndex(
        IntPtr rootPowerKey,
        ref Guid schemeGuid,
        ref Guid subGroupOfPowerSettingsGuid,
        ref Guid powerSettingGuid,
        out uint acValueIndex);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafeWaitHandle CreateWaitableTimerExW(
        IntPtr timerAttributes,
        string? timerName,
        uint flags,
        uint desiredAccess);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetWaitableTimer(
        SafeWaitHandle timer,
        ref long dueTime,
        int period,
        IntPtr completionRoutine,
        IntPtr argToCompletionRoutine,
        bool resume);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CancelWaitableTimer(SafeWaitHandle timer);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(SafeWaitHandle handle, uint milliseconds);

    [DllImport("kernel32.dll")]
    private static extern uint SetThreadExecutionState(uint flags);

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LastInputInfo info);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out SafeAccessTokenHandle tokenHandle);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool LookupPrivilegeValueW(string? systemName, string name, out Luid luid);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool AdjustTokenPrivileges(
        SafeAccessTokenHandle tokenHandle,
        bool disableAllPrivileges,
        ref TokenPrivileges newState,
        uint bufferLength,
        IntPtr previousState,
        IntPtr returnLength);
}
