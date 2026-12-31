using CommunityToolkit.Mvvm.ComponentModel;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>「按住 2 秒」的按钮：提前松手不算数，按满才触发。提醒弹窗和预定明细共用。</summary>
public sealed partial class HoldToConfirmViewModel : ObservableObject
{
    internal static readonly TimeSpan HoldDuration = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan ProgressInterval = TimeSpan.FromMilliseconds(50);

    private readonly TimeProvider _time;
    private readonly IUiTimerFactory _timers;
    private readonly Func<string, string> _text;
    private readonly string _idleKey;
    private readonly Action _confirmed;
    private IDisposable? _timer;
    private long _startedTimestamp;

    [ObservableProperty]
    private bool _isHolding;

    /// <summary>按住进度 0–1。</summary>
    [ObservableProperty]
    private double _progress;

    /// <summary>已经按满、正在保存：再按没有反应。</summary>
    [ObservableProperty]
    private bool _isBusy;

    [ObservableProperty]
    private string _buttonText = string.Empty;

    internal HoldToConfirmViewModel(BalloonBookingUiContext context, string idleKey, Action confirmed)
    {
        _time = context.Time;
        _timers = context.Timers;
        _text = context.Text.T;
        _idleKey = idleKey;
        _confirmed = confirmed;
        RefreshText();
    }

    public void BeginHold()
    {
        if (IsBusy || IsHolding)
        {
            return;
        }

        _startedTimestamp = _time.GetTimestamp();
        Progress = 0;
        IsHolding = true;
        _timer = _timers.Start(ProgressInterval, AdvanceHold);
    }

    /// <summary>提前松手、移出按钮，或者按钮所在的界面收起了：回到初始状态。</summary>
    public void CancelHold()
    {
        if (!IsHolding)
        {
            return;
        }

        StopTimer();
        IsHolding = false;
        Progress = 0;
    }

    internal void AdvanceHold()
    {
        if (!IsHolding)
        {
            return;
        }

        var elapsed = _time.GetElapsedTime(_startedTimestamp);
        if (elapsed < HoldDuration)
        {
            Progress = Math.Clamp(elapsed / HoldDuration, 0, 1);
            return;
        }

        StopTimer();
        IsHolding = false;
        Progress = 0;
        _confirmed();
    }

    internal void RefreshText() =>
        ButtonText = _text(IsBusy ? "action.saving" : IsHolding ? "action.holding" : _idleKey);

    partial void OnIsHoldingChanged(bool value) => RefreshText();

    partial void OnIsBusyChanged(bool value) => RefreshText();

    private void StopTimer()
    {
        _timer?.Dispose();
        _timer = null;
    }
}
