using System.Text.RegularExpressions;
using BlazorApp.Chat.Directory;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat;

/// <summary>配置节 <c>Chat</c>。密钥只从环境变量来，不写进 appsettings。</summary>
public sealed class ChatOptions
{
    public const string SectionName = "Chat";

    public DatabaseOptions Database { get; set; } = new();

    public MainApiOptions MainApi { get; set; } = new();

    public StorageOptions Storage { get; set; } = new();

    public IntercomOptions Intercom { get; set; } = new();

    public CallOptions Call { get; set; } = new();

    public DirectOptions Direct { get; set; } = new();

    public TranslateOptions Translate { get; set; } = new();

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

    /// <summary>存图片、语音和文件的腾讯云 COS 私有桶。四项要么都填，要么都不填；不填时只是不能收发图片、语音和文件。</summary>
    public sealed class StorageOptions
    {
        public string? Bucket { get; set; }

        public string? Region { get; set; }

        public string? SecretId { get; set; }

        public string? SecretKey { get; set; }

        public bool IsConfigured => !string.IsNullOrEmpty(Bucket);
    }

    /// <summary>对讲。三组都可以不填：对讲照样能用，只是打卡变化要等每分钟的重查、锁屏的手机叫不醒。</summary>
    public sealed class IntercomOptions
    {
        /// <summary>主后台通知「打卡有变化」、发打卡卡片时带的共享密钥，和主后台的 ChatService:InternalKey 是同一个值。</summary>
        public string? InternalKey { get; set; }

        public ApnsOptions Apns { get; set; } = new();

        public FcmOptions Fcm { get; set; } = new();
    }

    /// <summary>苹果推送密钥（.p8），叫醒锁屏的苹果手机用。四项要么都填，要么都不填。</summary>
    public sealed class ApnsOptions
    {
        public string? KeyId { get; set; }

        public string? TeamId { get; set; }

        /// <summary>App 的包名，例如 com.hbweb.expo。</summary>
        public string? BundleId { get; set; }

        /// <summary>.p8 文件的内容，整份做 base64 后的一行。</summary>
        public string? PrivateKey { get; set; }

        public bool IsConfigured => !string.IsNullOrEmpty(KeyId);
    }

    /// <summary>谷歌 Firebase 的服务账号，叫醒锁屏的安卓手机用。</summary>
    public sealed class FcmOptions
    {
        /// <summary>服务账号 JSON 文件的内容，整份做 base64 后的一行。</summary>
        public string? ServiceAccount { get; set; }

        public bool IsConfigured => !string.IsNullOrEmpty(ServiceAccount);
    }

    /// <summary>
    /// 视频和语音通话。地址、密钥名、密钥三项要么都填，要么都不填；不填就是没有通话，群聊和对讲不受影响。
    /// 叫醒锁屏手机的推送用的是对讲那两组（<see cref="IntercomOptions"/>）。
    /// </summary>
    public sealed class CallOptions
    {
        /// <summary>总开关。关掉后 App 里的通话按钮都消失，正在打的不会断。</summary>
        public bool Enabled { get; set; } = true;

        /// <summary>自建 LiveKit 的地址，例如 wss://rtc.example.com。App 直接连它，群聊服务也从这里调它的管理接口。</summary>
        public string? LiveKitUrl { get; set; }

        public string? ApiKey { get; set; }

        public string? ApiSecret { get; set; }

        /// <summary>一通电话最多几个人，含打电话的人。</summary>
        public int MaxParticipants { get; set; } = 6;

        public bool IsConfigured => !string.IsNullOrEmpty(LiveKitUrl);

        public bool IsEnabled => Enabled && IsConfigured;
    }

    /// <summary>两个人之间的私聊。默认关着：关着时列表里没有、打不开、不能新建，已有的记录都留着。</summary>
    public sealed class DirectOptions
    {
        public bool Enabled { get; set; }

        /// <summary>先在几家店试用时填分店代码，逗号分隔，例如 1042；不填 = 所有店。两个人都得是名单里的店的人。</summary>
        public string? StoreCodes { get; set; }

        /// <summary>这个人能不能用私聊、能和哪些店的人用；空 = 不能用。</summary>
        public DirectScope? ScopeFor(ChatUser user)
        {
            if (!Enabled)
            {
                return null;
            }

            var codes = ParseStoreCodes(StoreCodes);
            return codes.Length == 0
                ? new DirectScope(null)
                : user.StoreCodes.Any(codes.Contains) ? new DirectScope(codes) : null;
        }
    }

    /// <summary>
    /// 中英翻译，用 Claude 官方接口。默认关着；没填密钥时也等于关着，群聊不受影响。
    /// 密钥单独建一个，不和主后台的看图翻译共用：费用分开看，也能单独停。
    /// </summary>
    public sealed class TranslateOptions
    {
        public bool Enabled { get; set; }

        /// <summary>只给管理员用。默认就是，漏配也不会放开；改成 false 才按 <see cref="StoreCodes"/> 开给其他人。</summary>
        public bool AdminOnly { get; set; } = true;

        /// <summary>先在几家店试用时填分店代码，逗号分隔；不填 = 所有店。只给管理员用时不看这一项，总部的人多半不挂分店。</summary>
        public string? StoreCodes { get; set; }

        public string? ApiKey { get; set; }

        /// <summary>和主后台的看图翻译同一个。嫌贵或嫌慢可以换成 claude-haiku-5-5（便宜约 20 倍）。</summary>
        public string Model { get; set; } = "claude-sonnet-5-5";

        /// <summary>全公司一天最多翻多少次，到了就停，第二天恢复。</summary>
        public int DailyLimit { get; set; } = 15_000;

        /// <summary>服务器上补充的词表（中文=英文，一行一个）；不填或文件不存在就只用自带的。</summary>
        public string? GlossaryPath { get; set; }

        public bool IsConfigured => !string.IsNullOrEmpty(ApiKey);

        public bool IsEnabledFor(ChatUser user)
        {
            if (!Enabled || !IsConfigured) return false;
            if (AdminOnly) return user.IsSuperAdmin;
            var codes = ParseStoreCodes(StoreCodes);
            return codes.Length == 0 || user.StoreCodes.Any(codes.Contains);
        }
    }

    private static string[] ParseStoreCodes(string? value) =>
        (value ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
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

        var intercom = options.Intercom;
        if (!string.IsNullOrEmpty(intercom.InternalKey) && intercom.InternalKey.Trim().Length < 32)
        {
            errors.Add("Chat:Intercom:InternalKey 至少 32 个字符，或者不填。");
        }

        var apns = intercom.Apns;
        string?[] apnsValues = [apns.KeyId, apns.TeamId, apns.BundleId, apns.PrivateKey];
        if (apnsValues.Any(value => !string.IsNullOrEmpty(value))
            && (!AppleIdPattern().IsMatch(apns.KeyId ?? "")
                || !AppleIdPattern().IsMatch(apns.TeamId ?? "")
                || !BundleIdPattern().IsMatch(apns.BundleId ?? "")
                || !Intercom.IntercomSecrets.IsApnsKey(apns.PrivateKey)))
        {
            errors.Add("Chat:Intercom:Apns 的 KeyId、TeamId、BundleId、PrivateKey（.p8 整份 base64）要么四项都填对，要么都不填。");
        }

        if (intercom.Fcm.IsConfigured && Intercom.IntercomSecrets.ParseFcmAccount(intercom.Fcm.ServiceAccount) == null)
        {
            errors.Add("Chat:Intercom:Fcm:ServiceAccount 必须是服务账号 JSON 文件整份 base64，或者不填。");
        }

        var call = options.Call;
        string?[] callValues = [call.LiveKitUrl, call.ApiKey, call.ApiSecret];
        if (callValues.Any(value => !string.IsNullOrEmpty(value))
            && (!Uri.TryCreate(call.LiveKitUrl, UriKind.Absolute, out var liveKit)
                || liveKit.Scheme is not ("ws" or "wss")
                || liveKit.AbsolutePath != "/" || !string.IsNullOrEmpty(liveKit.Query) || !string.IsNullOrEmpty(liveKit.UserInfo)
                || !SecretPattern().IsMatch(call.ApiKey ?? "")
                || call.ApiSecret is not { Length: >= 32 } || !SecretPattern().IsMatch(call.ApiSecret)))
        {
            errors.Add("Chat:Call 的 LiveKitUrl（wss:// 开头，不带路径）、ApiKey、ApiSecret（至少 32 个字符）要么三项都填对，要么都不填。");
        }

        if (call.MaxParticipants is < 2 or > 12)
        {
            errors.Add("Chat:Call:MaxParticipants 要在 2 到 12 之间。");
        }

        var translate = options.Translate;
        if (translate.IsConfigured && !ClaudeKeyPattern().IsMatch(translate.ApiKey!))
        {
            errors.Add("Chat:Translate:ApiKey 必须是 Claude 接口密钥（sk-ant- 开头），或者不填。");
        }

        if (!ClaudeModelPattern().IsMatch(translate.Model) || translate.DailyLimit < 0)
        {
            errors.Add("Chat:Translate 的 Model 要写 Claude 模型名（claude- 开头），DailyLimit 不能是负数。");
        }

        return errors.Count == 0 ? ValidateOptionsResult.Success : ValidateOptionsResult.Fail(errors);
    }

    [GeneratedRegex(@"\A[a-z0-9][a-z0-9-]*-\d+\z")]
    private static partial Regex BucketPattern();

    [GeneratedRegex(@"\A[a-z]+(-[a-z0-9]+)+\z")]
    private static partial Regex RegionPattern();

    [GeneratedRegex(@"\A[A-Za-z0-9_-]+\z")]
    private static partial Regex SecretPattern();

    [GeneratedRegex(@"\Ask-ant-[A-Za-z0-9_-]+\z")]
    private static partial Regex ClaudeKeyPattern();

    [GeneratedRegex(@"\Aclaude-[a-z0-9-]+\z")]
    private static partial Regex ClaudeModelPattern();

    [GeneratedRegex(@"\A[A-Z0-9]{10}\z")]
    private static partial Regex AppleIdPattern();

    [GeneratedRegex(@"\A[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\z")]
    private static partial Regex BundleIdPattern();
}
