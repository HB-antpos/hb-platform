using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>键盘上的一个字母键，大小写跟着 Shift 变。</summary>
public sealed partial class BalloonLetterKey : ObservableObject
{
    private readonly char _letter;

    [ObservableProperty]
    private string _label;

    public BalloonLetterKey(char letter, Action<char> press)
    {
        _letter = letter;
        _label = letter.ToString();
        PressCommand = new RelayCommand(() => press(Label[0]));
    }

    public IRelayCommand PressCommand { get; }

    internal void SetUpper(bool isUpper) =>
        Label = (isUpper ? char.ToUpperInvariant(_letter) : char.ToLowerInvariant(_letter)).ToString();
}

/// <summary>
/// 填姓名和备注的屏幕键盘：只有英文、数字和少数符号，小票打印机保证印得出。
/// 不用系统输入框，扫码枪扫到的码不会打进姓名里。
/// </summary>
public sealed partial class BalloonTextKeyboardViewModel : ObservableObject
{
    private readonly bool _isName;
    private readonly int _maximumLength;
    private readonly Action _changed;

    // null = 按自动大写走；点了 Shift 就按店员点的来，打完一个字恢复自动。
    private bool? _shift;

    [ObservableProperty]
    private string _value = string.Empty;

    [ObservableProperty]
    private bool _isUpper;

    internal BalloonTextKeyboardViewModel(bool isName, int maximumLength, Action changed)
    {
        _isName = isName;
        _maximumLength = maximumLength;
        _changed = changed;
        Digits = Row("1234567890");
        TopRow = Row("QWERTYUIOP");
        MiddleRow = Row("ASDFGHJKL");
        BottomRow = Row("ZXCVBNM");
        KeyCommand = new RelayCommand<string>(Press);
        RefreshCase();
    }

    public IReadOnlyList<BalloonLetterKey> Digits { get; }

    public IReadOnlyList<BalloonLetterKey> TopRow { get; }

    public IReadOnlyList<BalloonLetterKey> MiddleRow { get; }

    public IReadOnlyList<BalloonLetterKey> BottomRow { get; }

    /// <summary>参数：shift、backspace、clear、space，或一个字符。</summary>
    public IRelayCommand<string> KeyCommand { get; }

    internal void SetValue(string value)
    {
        _shift = null;
        Value = value;
        RefreshCase();
        _changed();
    }

    private IReadOnlyList<BalloonLetterKey> Row(string letters) =>
        letters.Select(letter => new BalloonLetterKey(letter, Type)).ToList();

    private void Type(char character) => SetValue(BalloonBookingForm.Append(Value, character, _maximumLength));

    private void Press(string? key)
    {
        switch (key)
        {
            case "shift":
                _shift = !IsUpper;
                RefreshCase();
                break;
            case "backspace":
                SetValue(BalloonBookingForm.Backspace(Value));
                break;
            case "clear":
                SetValue(string.Empty);
                break;
            case "space":
                Type(' ');
                break;
            case { Length: 1 }:
                Type(key[0]);
                break;
        }
    }

    private void RefreshCase()
    {
        IsUpper = _shift ?? BalloonBookingForm.ShouldCapitalizeNext(Value, _isName);
        foreach (var key in TopRow.Concat(MiddleRow).Concat(BottomRow))
        {
            key.SetUpper(IsUpper);
        }
    }
}
