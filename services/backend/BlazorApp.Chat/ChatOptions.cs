using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat;

/// <summary>配置节 <c>Chat</c>。密钥只从环境变量来，不写进 appsettings。</summary>
public sealed class ChatOptions
{
    public const string SectionName = "Chat";

    public DatabaseOptions Database { get; set; } = new();

    public MainApiOptions MainApi { get; set; } = new();

    public StorageOptions Storage { get; set; } = new();

    public sealed class DatabaseOptions
    {
        public string? ConnectionString { get; set; }
    }

    public sealed class MainApiOptions
    {
        /// <summary>主后台地址，例如 http://10.0.0.2:5002。</summary>
        public string? BaseUrl { get; set; }

        /// <summary>在主后台创建的、用途为 chat-service 的服务令牌。</summary>
        public string? Token { get; set; }
    }

    /// <summary>存图片和语音的腾讯云 COS 私有桶。四项要么都填，要么都不填；不填时只是不能收发图片和语音。</summary>
    public sealed class StorageOptions
    {
        public string? Bucket { get; set; }

        public string? Region { get; set; }

        public string? SecretId { get; set; }

        public string? SecretKey { get; set; }

        public bool IsConfigured => !string.IsNullOrEmpty(Bucket);
    }
}

/// <summary>启动时就检查，缺配置直接起不来，不拖到第一个员工请求才报错。错误信息只写缺哪一项，不带值。</summary>
internal sealed partial class ChatOptionsValidator : IValidateOptions<ChatOptions>
{
    public ValidateOptionsResult Validate(string? name, ChatOptions options)
    {
        var errors = new List<string>();
        if (string.IsNullOrWhiteSpace(options.Database.ConnectionString))
        {
            errors.Add("缺少 Chat:Database:ConnectionString。");
        }

        if (!Uri.TryCreate(options.MainApi.BaseUrl, UriKind.Absolute, out var baseUrl)
            || baseUrl.Scheme is not ("http" or "https")
            || !string.IsNullOrEmpty(baseUrl.Query)
            || !string.IsNullOrEmpty(baseUrl.UserInfo))
        {
            errors.Add("Chat:MainApi:BaseUrl 必须是完整的 http(s) 地址，不带参数和账号。");
        }

        if (string.IsNullOrWhiteSpace(options.MainApi.Token)
            || !options.MainApi.Token.StartsWith("hbsvc_", StringComparison.Ordinal))
        {
            errors.Add("Chat:MainApi:Token 必须是主后台创建的服务令牌（hbsvc_ 开头）。");
        }

        var storage = options.Storage;
        string?[] storageValues = [storage.Bucket, storage.Region, storage.SecretId, storage.SecretKey];
        if (storageValues.Any(value => !string.IsNullOrEmpty(value))
            && (!BucketPattern().IsMatch(storage.Bucket ?? "")
                || !RegionPattern().IsMatch(storage.Region ?? "")
                || !SecretPattern().IsMatch(storage.SecretId ?? "")
                || !SecretPattern().IsMatch(storage.SecretKey ?? "")))
        {
            errors.Add("Chat:Storage 的 Bucket（名称-数字）、Region、SecretId、SecretKey 要么四项都填对，要么都不填。");
        }

        return errors.Count == 0 ? ValidateOptionsResult.Success : ValidateOptionsResult.Fail(errors);
    }

    [GeneratedRegex(@"\A[a-z0-9][a-z0-9-]*-\d+\z")]
    private static partial Regex BucketPattern();

    [GeneratedRegex(@"\A[a-z]+(-[a-z0-9]+)+\z")]
    private static partial Regex RegionPattern();

    [GeneratedRegex(@"\A[A-Za-z0-9_-]+\z")]
    private static partial Regex SecretPattern();
}
