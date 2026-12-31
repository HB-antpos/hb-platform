using Microsoft.AspNetCore.DataProtection;

namespace BlazorApp.Api.Security;

/// <summary>
/// 丢失平板解锁 PIN 的加解密。复用主后端持久化 key ring（与远程维护密码同一个环），只用独立的 purpose 隔离。
/// 密文存 DeviceAgentLostCase.PinCipher，结案时清空；明文只在两处出现：下发给那台平板的策略、持权限的人点「查看解锁 PIN」。
/// </summary>
public sealed class DeviceAgentLostPinProtector(IDataProtector protector)
{
    public const string Purpose = "HB.Platform.DeviceAgent.LostModePin.v1";

    public static DeviceAgentLostPinProtector Create(IDataProtectionProvider provider) =>
        new(provider.CreateProtector(Purpose));

    public string Protect(string pin) => protector.Protect(pin);

    public string Unprotect(string cipher) => protector.Unprotect(cipher);
}
