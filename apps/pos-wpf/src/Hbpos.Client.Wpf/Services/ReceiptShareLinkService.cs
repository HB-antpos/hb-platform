using System.Security.Cryptography;
using BlazorApp.Shared.Constants;

namespace Hbpos.Client.Wpf.Services;

/// <summary>
/// 顾客在线小票链接（客显二维码）。
/// 令牌由本机密钥对订单 GUID 做 HMAC 派生（规则见 <see cref="PosReceiptTokenFormat.DeriveForOrder"/>），不单独存库：
/// 上传订单时带上令牌让服务端登记，收银员点「显示小票二维码」时再算一次拼成链接，两次结果必然相同。
/// </summary>
public interface IReceiptShareLinkService
{
    /// <summary>本机是否开启了「客显小票二维码」（含总部下发的生效值）。</summary>
    bool IsEnabled { get; }

    /// <summary>
    /// 上传订单时要带的令牌。开关没开返回 null（这家店不登记任何链接）；
    /// 任何失败也返回 null——小票令牌只是旁路，绝不能让订单上传失败。
    /// </summary>
    Task<string?> TryGetUploadTokenAsync(Guid orderGuid, CancellationToken cancellationToken = default);

    /// <summary>顾客扫码打开的链接；拿不到本机密钥时返回 null。</summary>
    Task<string?> TryCreateUrlAsync(Guid orderGuid, CancellationToken cancellationToken = default);
}

/// <summary>本机密钥的落盘保护；抽成接口是为了测试里不依赖 Windows DPAPI。</summary>
public interface IReceiptShareSecretProtector
{
    byte[] Protect(byte[] plaintext);

    byte[] Unprotect(byte[] ciphertext);
}

/// <summary>用 Windows DPAPI（当前用户）保护本机密钥：把本地库文件拷到别的机器或别的账号下解不开。</summary>
public sealed class DpapiReceiptShareSecretProtector : IReceiptShareSecretProtector
{
    private static readonly byte[] Entropy = "Hbpos.ReceiptShare.DeviceSecret.v1"u8.ToArray();

    public byte[] Protect(byte[] plaintext) =>
        ProtectedData.Protect(plaintext, Entropy, DataProtectionScope.CurrentUser);

    public byte[] Unprotect(byte[] ciphertext) =>
        ProtectedData.Unprotect(ciphertext, Entropy, DataProtectionScope.CurrentUser);
}

/// <param name="isEnabled">
/// 读「客显小票二维码」开关的实际生效值（组合根里取自下发设置的内存快照）；不给就按关闭处理。
/// 传委托而不是整个设置服务，是为了每次都现读最新值，也让这个类不依赖设置服务的其余部分。
/// </param>
public sealed class ReceiptShareLinkService(
    ILocalAppSettingsRepository repository,
    IReceiptShareSecretProtector secretProtector,
    Func<bool>? isEnabled = null) : IReceiptShareLinkService
{
    /// <summary>
    /// 顾客网页的基址。写死在客户端而不是从接口取：二维码指向哪里不能被一次伪造的响应改掉。
    /// 与主 API 的 PosReceipt:PublicBaseUrl 默认值一致。
    /// </summary>
    internal const string PublicBaseUrl = "https://hotbargain.vip";

    internal const string SecretStorageKey = "ReceiptShare:DeviceSecret";

    private readonly SemaphoreSlim _secretGate = new(1, 1);
    private byte[]? _secret;

    public bool IsEnabled => isEnabled?.Invoke() ?? false;

    public async Task<string?> TryGetUploadTokenAsync(Guid orderGuid, CancellationToken cancellationToken = default)
    {
        if (!IsEnabled)
        {
            return null;
        }

        return await TryDeriveTokenAsync(orderGuid, cancellationToken);
    }

    public async Task<string?> TryCreateUrlAsync(Guid orderGuid, CancellationToken cancellationToken = default)
    {
        var token = await TryDeriveTokenAsync(orderGuid, cancellationToken);
        return token is null ? null : $"{PublicBaseUrl}/r/{token}";
    }

    private async Task<string?> TryDeriveTokenAsync(Guid orderGuid, CancellationToken cancellationToken)
    {
        try
        {
            var secret = await GetOrCreateSecretAsync(cancellationToken);
            return PosReceiptTokenFormat.DeriveForOrder(secret, orderGuid);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // 令牌等同凭据：日志里只写订单号与错误类型，不写令牌、不写密钥。
            ConsoleLog.Write("ReceiptShare", $"token derive failed orderGuid={orderGuid:D} error={ex.GetType().Name}");
            return null;
        }
    }

    private async Task<byte[]> GetOrCreateSecretAsync(CancellationToken cancellationToken)
    {
        if (_secret is { } cached)
        {
            return cached;
        }

        await _secretGate.WaitAsync(cancellationToken);
        try
        {
            if (_secret is { } loaded)
            {
                return loaded;
            }

            var stored = await repository.GetValueAsync(SecretStorageKey, cancellationToken);
            var secret = TryUnprotect(stored);
            if (secret is null)
            {
                // 第一次使用，或者库里的密文解不开（换了 Windows 账号 / 重装系统后恢复了旧库）：生成一把新的。
                // 换密钥只影响「已上传订单事后再出示二维码」这一种情况（链接对不上服务端登记的哈希），不影响收银。
                secret = RandomNumberGenerator.GetBytes(PosReceiptTokenFormat.MinDeviceSecretBytes);
                await repository.SetValueAsync(
                    SecretStorageKey,
                    Convert.ToBase64String(secretProtector.Protect(secret)),
                    cancellationToken);
            }

            _secret = secret;
            return secret;
        }
        finally
        {
            _secretGate.Release();
        }
    }

    private byte[]? TryUnprotect(string? stored)
    {
        if (string.IsNullOrWhiteSpace(stored))
        {
            return null;
        }

        try
        {
            var secret = secretProtector.Unprotect(Convert.FromBase64String(stored.Trim()));
            return secret.Length >= PosReceiptTokenFormat.MinDeviceSecretBytes ? secret : null;
        }
        catch (Exception ex) when (ex is FormatException or CryptographicException)
        {
            return null;
        }
    }
}
