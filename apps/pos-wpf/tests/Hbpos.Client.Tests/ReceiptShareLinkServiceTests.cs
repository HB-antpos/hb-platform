using System.Security.Cryptography;
using BlazorApp.Shared.Constants;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Tests;

/// <summary>
/// 顾客在线小票链接（客显二维码）：令牌由本机密钥对订单号派生，上传时带的令牌与事后拼出的链接必须是同一个。
/// </summary>
public sealed class ReceiptShareLinkServiceTests
{
    private static readonly Guid OrderGuid = Guid.Parse("6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2e");

    [Fact]
    public async Task 开关关闭时上传不带令牌_也不会生成本机密钥()
    {
        var repository = new MemoryRepository();
        var service = new ReceiptShareLinkService(repository, new ReversingProtector(), () => false);

        Assert.False(service.IsEnabled);
        Assert.Null(await service.TryGetUploadTokenAsync(OrderGuid));
        // 没开功能的门店不落任何密钥，也就不会登记任何小票链接。
        Assert.Empty(repository.Values);
    }

    [Fact]
    public async Task 上传令牌与二维码链接是同一个令牌_且与共享派生规则一致()
    {
        var repository = new MemoryRepository();
        var protector = new ReversingProtector();
        var service = new ReceiptShareLinkService(repository, protector, () => true);

        var token = await service.TryGetUploadTokenAsync(OrderGuid);
        var url = await service.TryCreateUrlAsync(OrderGuid);

        Assert.NotNull(token);
        Assert.Equal($"https://hotbargain.vip/r/{token}", url);
        // 用库里存下的密钥按共享规则再算一遍：服务端登记的哈希就是按这个令牌算的。
        var secret = protector.Unprotect(Convert.FromBase64String(repository.Values[ReceiptShareLinkService.SecretStorageKey]));
        Assert.Equal(PosReceiptTokenFormat.MinDeviceSecretBytes, secret.Length);
        Assert.Equal(PosReceiptTokenFormat.DeriveForOrder(secret, OrderGuid), token);
        Assert.True(PosReceiptTokenFormat.TryNormalize(token, out var normalized));
        Assert.Equal(token, normalized);
    }

    [Fact]
    public async Task 本机密钥只生成一次_重启后同一张单仍是同一个令牌_不同订单令牌不同()
    {
        var repository = new MemoryRepository();
        var first = new ReceiptShareLinkService(repository, new ReversingProtector(), () => true);

        var token = await first.TryGetUploadTokenAsync(OrderGuid);
        var again = await first.TryGetUploadTokenAsync(OrderGuid);
        var other = await first.TryGetUploadTokenAsync(Guid.Parse("6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2f"));

        Assert.Equal(token, again);
        Assert.NotEqual(token, other);
        Assert.Equal(1, repository.WriteCount);

        // 新实例 = 程序重启：从库里读回同一把密钥，上传重试带的仍是同一个令牌。
        var restarted = new ReceiptShareLinkService(repository, new ReversingProtector(), () => true);
        Assert.Equal(token, await restarted.TryGetUploadTokenAsync(OrderGuid));
        Assert.Equal(1, repository.WriteCount);
    }

    [Theory]
    [InlineData("not-base64!!")]
    [InlineData("AAAA")]
    public async Task 库里的密钥读不出来或太短_换一把新的继续工作(string stored)
    {
        var repository = new MemoryRepository();
        await repository.SetValueAsync(ReceiptShareLinkService.SecretStorageKey, stored);
        var service = new ReceiptShareLinkService(repository, new ReversingProtector(), () => true);

        var token = await service.TryGetUploadTokenAsync(OrderGuid);

        Assert.NotNull(token);
        Assert.NotEqual(stored, repository.Values[ReceiptShareLinkService.SecretStorageKey]);
    }

    [Fact]
    public async Task 密钥解不开时_例如换了Windows账号_换一把新的而不是抛异常()
    {
        var repository = new MemoryRepository();
        await repository.SetValueAsync(
            ReceiptShareLinkService.SecretStorageKey,
            Convert.ToBase64String(new byte[48]));
        var service = new ReceiptShareLinkService(repository, new ReversingProtector(failUnprotectOnce: true), () => true);

        Assert.NotNull(await service.TryGetUploadTokenAsync(OrderGuid));
    }

    [Fact]
    public async Task 取令牌失败只返回null_绝不向订单上传抛异常()
    {
        var service = new ReceiptShareLinkService(new ThrowingRepository(), new ReversingProtector(), () => true);

        Assert.Null(await service.TryGetUploadTokenAsync(OrderGuid));
        Assert.Null(await service.TryCreateUrlAsync(OrderGuid));
    }

    /// <summary>测试用的可逆「保护」：把字节反转，避免依赖 Windows DPAPI。</summary>
    private sealed class ReversingProtector(bool failUnprotectOnce = false) : IReceiptShareSecretProtector
    {
        private bool _failNext = failUnprotectOnce;

        public byte[] Protect(byte[] plaintext) => Enumerable.Reverse(plaintext).ToArray();

        public byte[] Unprotect(byte[] ciphertext)
        {
            if (_failNext)
            {
                _failNext = false;
                throw new CryptographicException("Key not valid for use in specified state.");
            }

            return Enumerable.Reverse(ciphertext).ToArray();
        }
    }

    private sealed class MemoryRepository : ILocalAppSettingsRepository
    {
        private readonly Dictionary<string, string> _values = new(StringComparer.Ordinal);

        public int WriteCount { get; private set; }

        public IReadOnlyDictionary<string, string> Values => _values;

        public Task<string?> GetValueAsync(string key, CancellationToken cancellationToken = default) =>
            Task.FromResult(_values.TryGetValue(key, out var value) ? value : null);

        public Task SetValueAsync(string key, string value, CancellationToken cancellationToken = default)
        {
            WriteCount++;
            _values[key] = value;
            return Task.CompletedTask;
        }

        public Task SetValuesAsync(
            IReadOnlyDictionary<string, string> values,
            CancellationToken cancellationToken = default)
        {
            WriteCount++;
            foreach (var pair in values)
            {
                _values[pair.Key] = pair.Value;
            }

            return Task.CompletedTask;
        }

        public Task DeleteValueAsync(string key, CancellationToken cancellationToken = default)
        {
            WriteCount++;
            _values.Remove(key);
            return Task.CompletedTask;
        }
    }

    private sealed class ThrowingRepository : ILocalAppSettingsRepository
    {
        public Task DeleteValueAsync(string key, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("database is locked");

        public Task<string?> GetValueAsync(string key, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("database is locked");

        public Task SetValueAsync(string key, string value, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("database is locked");

        public Task SetValuesAsync(
            IReadOnlyDictionary<string, string> values,
            CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("database is locked");
    }
}
