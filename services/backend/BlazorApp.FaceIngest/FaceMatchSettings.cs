using System.Globalization;
using System.Text.RegularExpressions;

namespace BlazorApp.FaceIngest;

/// <summary>
/// 人脸比对（节 <c>FaceMatch</c>）的已校验配置快照。业务口径（设计第 13.2、13.5、15 节）：
/// - 腾讯云凭据只认 <c>FaceMatch:Tencent:SecretId/SecretKey</c>（compose 里由 FACE_MATCH_TENCENT_SECRET_ID/KEY 映射），
///   缺失时匹配整体关闭；<b>绝不</b>回退到 COS 密钥或任何别的密钥；
/// - 地域取 <c>FaceMatch:Tencent:Region</c>（出厂 appsettings 默认 ap-guangzhou），空或不在白名单时匹配整体关闭，
///   并记明确原因，<b>绝不</b>静默回退到别的地域；
/// - 任何一项配置非法都只关闭匹配（不让接收端点启动失败：接收落盘是 P0 的底线，不能被比对配置拖垮）；
/// - 只在启动时读取一次，修改后需重启容器（与 COS 配置一致）。
/// 本类不打印、不暴露任何密钥内容。
/// </summary>
internal sealed partial class FaceMatchSettings
{
    /// <summary>配置节名。</summary>
    public const string SectionName = "FaceMatch";

    /// <summary>允许的腾讯云地域白名单（设计第 13.2 节）。</summary>
    public static readonly IReadOnlyList<string> AllowedRegions = ["ap-guangzhou", "ap-shanghai", "ap-singapore"];

    // 偏严的出厂阈值（设计第 5、14.3 节：试点用内部人员标定后再调；名单阈值须明显高于员工与去重）。
    // 腾讯云文档：一般 80 分左右适用大部分场景、建议不超过 90；这里员工 / 访客取 85，名单取 95。
    public const double DefaultStaffThreshold = 85;
    public const double DefaultVisitorThreshold = 85;
    public const double DefaultUnwelcomeThreshold = 95;

    // 本地引擎的出厂阈值。刻度是「余弦相似度 × 100」，与腾讯云的分数不可比，所以单独一套。
    // 依据 docs/plans/2026-12-03-face-match-phase0-eval-results.md（YuNet + AuraFace，1013 店两万张抓拍）：
    // 名单 15 次真命中最低 47、不同人最高 37 → 名单取 45；去重取 48 时与腾讯云的判定最接近。
    // 员工阈值还没有用真实员工数据标定，先与名单同值（同样是「拿登记照比对」），启用员工排除前须复核。
    // 注意：这里名单阈值低于去重阈值，腾讯云那套「名单阈值必须最高」的规则对本地引擎不成立。
    public const double DefaultLocalStaffThreshold = 45;
    public const double DefaultLocalVisitorThreshold = 48;
    public const double DefaultLocalUnwelcomeThreshold = 45;

    private readonly Dictionary<string, StoreThresholds> _storeThresholds;
    private readonly Dictionary<string, StoreThresholds> _storeLocalThresholds = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, FaceEngineKind> _storeEngines = new(StringComparer.OrdinalIgnoreCase);

    private FaceMatchSettings()
    {
        _storeThresholds = new Dictionary<string, StoreThresholds>(StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>匹配整体是否可用：地域合法、凭据齐全、其余配置合法。为 false 时不会发出任何腾讯云请求。</summary>
    public bool MatcherEnabled { get; private set; }

    /// <summary>
    /// 腾讯云引擎是否可用：比对可用，且腾讯云地域与凭据齐全有效。通常与 <see cref="MatcherEnabled"/> 相同；
    /// 只有影子模式允许不配腾讯云（那时为 false，腾讯云客户端不会被创建，也不会发出任何腾讯云请求）。
    /// </summary>
    public bool TencentAvailable { get; private set; }

    /// <summary>
    /// 影子模式（<c>FaceMatch:Shadow:Enabled</c>）：本服务照常收抓拍并用本地引擎判定，但<b>不写生产库、不存图</b>，
    /// 只把判定记到 <see cref="ShadowResultDirectory"/>。所有门店强制用本地引擎。
    /// 注意：只要配置里要求了影子模式，这里就是 true——即使其余配置不合格、<see cref="MatcherEnabled"/> 为 false，
    /// 处理器也只会丢弃抓拍，绝不退回正常入库。
    /// </summary>
    public bool ShadowEnabled { get; private set; }

    /// <summary>影子模式结果文件的目录（<c>FaceMatch:Shadow:ResultDirectory</c>，绝对路径）。</summary>
    public string ShadowResultDirectory { get; private set; } = string.Empty;

    /// <summary>影子模式结果文件保留天数（<c>FaceMatch:Shadow:RetentionDays</c>，默认 30）。</summary>
    public int ShadowRetentionDays { get; private set; } = 30;

    /// <summary>不可用的原因（只含键名与结论，不含任何值）；可用时为 null。</summary>
    public string? DisabledReason { get; private set; }

    /// <summary>
    /// 是否配置了任一腾讯云凭据。它是「档案闸门」的总开关：完全没配凭据 = 功能未启用，处理器保持 P1 现状；
    /// 一旦配了（即使不完整），没有档案的门店按 Off 处理（设计第 13.5 节）。
    /// </summary>
    public bool CredentialsConfigured { get; private set; }

    /// <summary>已配置且在白名单内的地域名；非法或缺失为空串（不回显非法值）。</summary>
    public string Region { get; private set; } = string.Empty;

    internal string SecretId { get; private set; } = string.Empty;

    internal string SecretKey { get; private set; } = string.Empty;

    public double StaffThreshold { get; private set; } = DefaultStaffThreshold;

    public double VisitorThreshold { get; private set; } = DefaultVisitorThreshold;

    public double UnwelcomeThreshold { get; private set; } = DefaultUnwelcomeThreshold;

    /// <summary>员工命中后同摄像机内相邻抓拍直接计员工、不再搜索的秒数（设计第 5 节起步 30）。</summary>
    public int StaffSuppressSeconds { get; private set; } = 30;

    /// <summary>同摄像机相同请求体哈希视为重复推送的窗口（秒），窗口内不重复搜索也不重复计数。</summary>
    public int DuplicateBodyWindowSeconds { get; private set; } = 300;

    /// <summary>质量闸门：人脸图最小边长（像素）。同时作为腾讯云 MinFaceSize（官方建议 80）。</summary>
    public int MinFaceEdgePixels { get; private set; } = 80;

    /// <summary>质量闸门：人脸图最小体积（字节），低于此值多半是空白 / 损坏图。</summary>
    public int MinFaceBytes { get; private set; } = 4096;

    /// <summary>
    /// 质量闸门：摄像机人脸评分下限（海康 faceScore，0–100）。0 = 不启用（默认，行为与加这项之前一致）。
    /// 2026-12 用 1013 店实测：门槛 35 可少发约三成搜索，而被挡掉的图里只有约 3.5% 原本能得出有效判定。
    /// 只拦客流与员工比对；名单比对不受它限制（评分低的抓拍仍会单独搜一次名单库）。
    /// </summary>
    public int MinCameraFaceScore { get; private set; }

    /// <summary>档案刷新周期（秒），设计第 13.5 节为 30。</summary>
    public int ProfileRefreshSeconds { get; private set; } = 30;

    /// <summary>单次腾讯云调用的最大尝试次数（含首次）。</summary>
    public int ApiMaxAttempts { get; private set; } = 3;

    /// <summary>退避基数（毫秒）；第 n 次失败后等待 min(基数 × 2^(n-1), 上限)，限频再 ×4。</summary>
    public int ApiRetryBaseDelayMilliseconds { get; private set; } = 500;

    /// <summary>退避上限（毫秒）。</summary>
    public int ApiRetryMaxDelayMilliseconds { get; private set; } = 8000;

    /// <summary>账号级致命错误（认证失败、欠费、服务未开通）后暂停调用腾讯云的秒数，避免每条抓拍都去撞同一个错误。</summary>
    public int FatalCooldownSeconds { get; private set; } = 60;

    /// <summary>
    /// 旧 Match「匹配后丢弃」的单条最多尝试次数。2026-10-16 起 Match 走 Capture 入库（重试按 ProcessingMaxAttempts），本项不再使用，仅保留配置兼容。
    /// </summary>
    public int MatchMaxAttempts { get; private set; } = 3;

    /// <summary>旧 Match 报文本地最长滞留分钟数。2026-10-16 起不再使用（Match 与 Capture 同一留存口径），仅保留配置兼容。</summary>
    public int MatchMaxLocalAgeMinutes { get; private set; } = 15;

    /// <summary>名单命中任务的人脸图保留天数（设计第 14.3 节为 7 天）。</summary>
    public int UnwelcomeImageRetentionDays { get; private set; } = 7;

    /// <summary>全局比对引擎（<c>FaceMatch:Engine</c>：tencent / local，默认 tencent）。</summary>
    public FaceEngineKind Engine { get; private set; } = FaceEngineKind.Tencent;

    /// <summary>配置里是否有任何地方（全局或某个门店）选了本地引擎。</summary>
    public bool UsesLocalEngine => Engine == FaceEngineKind.Local || _storeEngines.ContainsValue(FaceEngineKind.Local);

    /// <summary>取某门店用哪个引擎：先看 <c>FaceMatch:Stores:{storeCode}:Engine</c>，没有则用全局值。</summary>
    public FaceEngineKind EngineFor(string storeCode)
        => _storeEngines.TryGetValue(storeCode, out var engine) ? engine : Engine;

    /// <summary>本地引擎的全局阈值（<c>FaceMatch:Local:StaffThreshold / VisitorThreshold / UnwelcomeThreshold</c>）。</summary>
    public StoreThresholds LocalThresholds { get; private set; }
        = new(DefaultLocalStaffThreshold, DefaultLocalVisitorThreshold, DefaultLocalUnwelcomeThreshold);

    /// <summary>
    /// 本地引擎的模型目录（<c>FaceMatch:Local:ModelDirectory</c>，绝对路径）。空 = 没配本地引擎，不加载模型。
    /// 目录里要有 yunet_dynamic.onnx 与 auraface.onnx（准备方法见 scripts/ops/face-eval/README.md）。
    /// </summary>
    public string LocalModelDirectory { get; private set; } = string.Empty;

    /// <summary>本地人脸特征库目录（<c>FaceMatch:Local:LibraryDirectory</c>，绝对路径，必须在加密硬盘上）。</summary>
    public string LocalLibraryDirectory { get; private set; } = string.Empty;

    /// <summary>本地引擎推理用的线程数（<c>FaceMatch:Local:Threads</c>）。</summary>
    public int LocalThreads { get; private set; } = 2;

    /// <summary>
    /// 内部管理接口的签名密钥（<c>FaceMatch:Local:AdminKey</c>）：主后台用它给「往本机名单库 / 员工库里加人、删人」的请求签名。
    /// 空 = 内部管理接口整体关闭（一律 404）。与主后台那边配置的必须是同一个值；属于密钥，不打印、不写日志。
    /// </summary>
    internal string LocalAdminKey { get; private set; } = string.Empty;

    /// <summary>是否配置了本地引擎（配了模型目录）。配了不代表可用：模型加载失败时本地引擎仍不可用。</summary>
    public bool LocalConfigured => LocalModelDirectory.Length > 0;

    /// <summary>
    /// 取某门店在某个引擎下的阈值。两个引擎的分数刻度不同，阈值各有一套，绝不能混用：
    /// 腾讯云看 <c>FaceMatch:Stores:{storeCode}:*</c>，本地引擎看 <c>FaceMatch:Stores:{storeCode}:Local:*</c>，没有覆盖则用各自的全局值。
    /// </summary>
    public StoreThresholds ThresholdsFor(string storeCode, FaceEngineKind engine)
    {
        if (engine == FaceEngineKind.Local)
        {
            return _storeLocalThresholds.TryGetValue(storeCode, out var localOverrides) ? localOverrides : LocalThresholds;
        }

        return _storeThresholds.TryGetValue(storeCode, out var overrides)
            ? overrides
            : new StoreThresholds(StaffThreshold, VisitorThreshold, UnwelcomeThreshold);
    }

    /// <summary>
    /// 从配置读取并校验。任何问题都只关闭匹配，原因汇总进 <see cref="DisabledReason"/>（只含键名）。
    /// 读取的是原始字符串再手工解析：ConfigurationBinder 遇到坏值会抛异常，那样会拖垮启动。
    /// </summary>
    public static FaceMatchSettings Create(IConfiguration configuration)
    {
        var settings = new FaceMatchSettings();
        var problems = new List<string>();
        // 腾讯云地域 / 凭据的问题单独收集：影子模式只跑本地引擎，不要求腾讯云配置（见下面「影子模式」一段）。
        var tencentProblems = new List<string>();

        var section = configuration.GetSection(SectionName);
        var secretId = section["Tencent:SecretId"]?.Trim() ?? string.Empty;
        var secretKey = section["Tencent:SecretKey"]?.Trim() ?? string.Empty;
        settings.CredentialsConfigured = secretId.Length > 0 || secretKey.Length > 0;

        // 地域：精确匹配白名单，不做大小写 / 别名归一化，更不回退默认值（未配置 = 关闭）。
        var region = section["Tencent:Region"]?.Trim() ?? string.Empty;
        if (region.Length == 0)
        {
            tencentProblems.Add("FaceMatch:Tencent:Region is missing");
        }
        else if (!AllowedRegions.Contains(region, StringComparer.Ordinal))
        {
            tencentProblems.Add("FaceMatch:Tencent:Region is not in the allowed list (" + string.Join(", ", AllowedRegions) + ")");
        }
        else
        {
            settings.Region = region;
        }

        if (secretId.Length == 0)
        {
            tencentProblems.Add("FaceMatch:Tencent:SecretId is missing");
        }
        else if (!SecretIdPattern().IsMatch(secretId))
        {
            tencentProblems.Add("FaceMatch:Tencent:SecretId has an invalid format");
        }

        if (secretKey.Length == 0)
        {
            tencentProblems.Add("FaceMatch:Tencent:SecretKey is missing");
        }
        else if (!SecretKeyPattern().IsMatch(secretKey))
        {
            tencentProblems.Add("FaceMatch:Tencent:SecretKey has an invalid format");
        }

        settings.StaffThreshold = ReadDouble(section, "StaffThreshold", DefaultStaffThreshold, problems);
        settings.VisitorThreshold = ReadDouble(section, "VisitorThreshold", DefaultVisitorThreshold, problems);
        settings.UnwelcomeThreshold = ReadDouble(section, "Unwelcome:Threshold", DefaultUnwelcomeThreshold, problems);
        CheckThresholdOrder("FaceMatch", settings.StaffThreshold, settings.VisitorThreshold, settings.UnwelcomeThreshold, problems);

        settings.StaffSuppressSeconds = ReadInt(section, "StaffSuppressSeconds", 30, 0, 3600, problems);
        settings.DuplicateBodyWindowSeconds = ReadInt(section, "DuplicateBodyWindowSeconds", 300, 0, 86400, problems);
        settings.MinFaceEdgePixels = ReadInt(section, "Quality:MinEdgePixels", 80, 64, 4000, problems);
        settings.MinFaceBytes = ReadInt(section, "Quality:MinBytes", 4096, 1, 5_000_000, problems);
        settings.MinCameraFaceScore = ReadInt(section, "Quality:MinCameraScore", 0, 0, 100, problems);
        settings.ProfileRefreshSeconds = ReadInt(section, "ProfileRefreshSeconds", 30, 1, 3600, problems);
        settings.ApiMaxAttempts = ReadInt(section, "Retry:MaxAttempts", 3, 1, 10, problems);
        settings.ApiRetryBaseDelayMilliseconds = ReadInt(section, "Retry:BaseDelayMilliseconds", 500, 1, 60_000, problems);
        settings.ApiRetryMaxDelayMilliseconds = ReadInt(section, "Retry:MaxDelayMilliseconds", 8000, 1, 120_000, problems);
        settings.FatalCooldownSeconds = ReadInt(section, "FatalCooldownSeconds", 60, 0, 3600, problems);
        settings.MatchMaxAttempts = ReadInt(section, "MatchMaxAttempts", 3, 1, 10, problems);
        settings.MatchMaxLocalAgeMinutes = ReadInt(section, "MatchMaxLocalAgeMinutes", 15, 1, 1440, problems);
        settings.UnwelcomeImageRetentionDays = ReadInt(section, "Unwelcome:ImageRetentionDays", 7, 1, 30, problems);

        settings.Engine = ReadEngine(section, "Engine", FaceEngineKind.Tencent, problems, "FaceMatch:");

        // 本地引擎：阈值、模型目录、特征库目录。
        var localSection = section.GetSection("Local");
        settings.LocalThresholds = ReadLocalThresholds(localSection, settings.LocalThresholds, problems, "FaceMatch:Local:");
        settings.LocalThreads = ReadInt(section, "Local:Threads", 2, 1, 16, problems);
        var adminKey = localSection["AdminKey"]?.Trim() ?? string.Empty;
        if (adminKey.Length > 0 && !AdminKeyPattern().IsMatch(adminKey))
        {
            // 太短的密钥等于没有：能往名单库里加人的人，就能让店员收到针对任意顾客的提醒。
            problems.Add("FaceMatch:Local:AdminKey must be 32-256 printable ASCII characters without spaces");
            adminKey = string.Empty;
        }

        var modelDirectory = localSection["ModelDirectory"]?.Trim() ?? string.Empty;
        var libraryDirectory = localSection["LibraryDirectory"]?.Trim() ?? string.Empty;
        if (modelDirectory.Length > 0)
        {
            // 关键逻辑：两个目录都要求绝对路径，不依赖进程当前目录；配了模型目录就必须同时配特征库目录，
            // 不给默认位置——特征是生物识别信息，落在哪块盘上必须是部署时明确决定的。
            if (!Path.IsPathFullyQualified(modelDirectory))
            {
                problems.Add("FaceMatch:Local:ModelDirectory must be an absolute path");
            }
            else if (libraryDirectory.Length == 0)
            {
                problems.Add("FaceMatch:Local:LibraryDirectory is required when FaceMatch:Local:ModelDirectory is set");
            }
            else if (!Path.IsPathFullyQualified(libraryDirectory))
            {
                problems.Add("FaceMatch:Local:LibraryDirectory must be an absolute path");
            }
            else
            {
                settings.LocalModelDirectory = modelDirectory;
                settings.LocalLibraryDirectory = libraryDirectory;
            }
        }

        // 按门店覆盖阈值与引擎：FaceMatch:Stores:{storeCode}:StaffThreshold / VisitorThreshold / UnwelcomeThreshold / Engine。
        foreach (var storeSection in section.GetSection("Stores").GetChildren())
        {
            var storeKey = storeSection.Key;
            if (!FaceIngestSettings.IsValidStoreCode(storeKey))
            {
                problems.Add("FaceMatch:Stores contains an invalid store code key");
                continue;
            }

            var staff = ReadDouble(storeSection, "StaffThreshold", settings.StaffThreshold, problems, "FaceMatch:Stores:*:");
            var visitor = ReadDouble(storeSection, "VisitorThreshold", settings.VisitorThreshold, problems, "FaceMatch:Stores:*:");
            var unwelcome = ReadDouble(storeSection, "UnwelcomeThreshold", settings.UnwelcomeThreshold, problems, "FaceMatch:Stores:*:");
            CheckThresholdOrder("FaceMatch:Stores:*", staff, visitor, unwelcome, problems);
            settings._storeThresholds[storeKey] = new StoreThresholds(staff, visitor, unwelcome);
            if (!string.IsNullOrWhiteSpace(storeSection["Engine"]))
            {
                settings._storeEngines[storeKey] = ReadEngine(storeSection, "Engine", settings.Engine, problems, "FaceMatch:Stores:*:");
            }

            var storeLocalSection = storeSection.GetSection("Local");
            if (storeLocalSection.Exists())
            {
                settings._storeLocalThresholds[storeKey] = ReadLocalThresholds(storeLocalSection, settings.LocalThresholds, problems, "FaceMatch:Stores:*:Local:");
            }
        }

        // 影子模式（docs/plans/2026-12-03-face-match-aws-self-hosted.md 阶段 2）：照常收抓拍、用本地引擎判定，
        // 但不写生产库、不存图，只把判定记到本机。
        var shadowRaw = section["Shadow:Enabled"]?.Trim() ?? string.Empty;
        // 关键逻辑：只要这一项不是空 / false，就按影子模式对待（即使下面的配置不合格、比对被整体关闭）。
        // 影子机器收到的是生产抓拍的镜像副本，配置写错时宁可什么都不做，也绝不能退回「正常入库」把同一批抓拍在生产库里再写一遍。
        settings.ShadowEnabled = shadowRaw.Length > 0 && !shadowRaw.Equals("false", StringComparison.OrdinalIgnoreCase);
        if (settings.ShadowEnabled)
        {
            if (!shadowRaw.Equals("true", StringComparison.OrdinalIgnoreCase))
            {
                problems.Add("FaceMatch:Shadow:Enabled must be true or false");
            }

            if (!settings.LocalConfigured)
            {
                problems.Add("FaceMatch:Shadow:Enabled requires the local engine (FaceMatch:Local:ModelDirectory and LibraryDirectory)");
            }

            var resultDirectory = section["Shadow:ResultDirectory"]?.Trim() ?? string.Empty;
            if (resultDirectory.Length == 0 || !Path.IsPathFullyQualified(resultDirectory))
            {
                problems.Add("FaceMatch:Shadow:ResultDirectory must be an absolute path");
            }
            else
            {
                settings.ShadowResultDirectory = resultDirectory;
            }

            settings.ShadowRetentionDays = ReadInt(section, "Shadow:RetentionDays", 30, 1, 365, problems);
            // 影子模式下有没有腾讯云凭据都算「功能已配置」：门店按档案走，没有档案的门店按 Off。
            settings.CredentialsConfigured = true;
        }
        else
        {
            problems.InsertRange(0, tencentProblems);
        }

        if (problems.Count == 0)
        {
            settings.MatcherEnabled = true;
            settings.LocalAdminKey = adminKey;
            if (tencentProblems.Count == 0)
            {
                settings.TencentAvailable = true;
                settings.SecretId = secretId;
                settings.SecretKey = secretKey;
            }
        }
        else
        {
            // 关键逻辑：不可用时连密钥也不保留在快照里，下游即使误调用也拿不到可用凭据。
            settings.MatcherEnabled = false;
            settings.DisabledReason = string.Join("; ", problems);
        }

        return settings;
    }

    /// <summary>名单阈值必须不低于员工与访客阈值（设计第 14.3 节：名单阈值明显更高）。</summary>
    private static void CheckThresholdOrder(string label, double staff, double visitor, double unwelcome, List<string> problems)
    {
        if (unwelcome < Math.Max(staff, visitor))
        {
            problems.Add(label + " unwelcome threshold must not be lower than the staff or visitor threshold");
        }
    }

    /// <summary>读一套本地引擎阈值；没写的项沿用 <paramref name="defaults"/>。不做「名单必须最高」的检查（见出厂阈值的说明）。</summary>
    private static StoreThresholds ReadLocalThresholds(IConfiguration section, StoreThresholds defaults, List<string> problems, string labelPrefix)
        => new(
            ReadDouble(section, "StaffThreshold", defaults.Staff, problems, labelPrefix),
            ReadDouble(section, "VisitorThreshold", defaults.Visitor, problems, labelPrefix),
            ReadDouble(section, "UnwelcomeThreshold", defaults.Unwelcome, problems, labelPrefix));

    private static double ReadDouble(IConfiguration section, string key, double defaultValue, List<string> problems, string labelPrefix = "FaceMatch:")
    {
        var raw = section[key];
        if (string.IsNullOrWhiteSpace(raw))
        {
            return defaultValue;
        }

        // 阈值是相似度分数，取值范围 (0, 100]；腾讯云 FaceMatchThreshold 的范围是 [0, 100)。
        if (!double.TryParse(raw.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var value)
            || double.IsNaN(value) || value <= 0 || value > 100)
        {
            problems.Add(labelPrefix + key + " must be a number in (0, 100]");
            return defaultValue;
        }

        return value;
    }

    /// <summary>
    /// 读引擎种类。只认 tencent / local（不分大小写）；写错不猜，记为配置问题——
    /// 引擎决定人脸发往哪里，拼错时悄悄落回默认值是不能接受的。
    /// </summary>
    private static FaceEngineKind ReadEngine(IConfiguration section, string key, FaceEngineKind defaultValue, List<string> problems, string labelPrefix)
    {
        var raw = section[key]?.Trim();
        if (string.IsNullOrEmpty(raw))
        {
            return defaultValue;
        }

        if (raw.Equals("tencent", StringComparison.OrdinalIgnoreCase))
        {
            return FaceEngineKind.Tencent;
        }

        if (raw.Equals("local", StringComparison.OrdinalIgnoreCase))
        {
            return FaceEngineKind.Local;
        }

        problems.Add(labelPrefix + key + " must be tencent or local");
        return defaultValue;
    }

    private static int ReadInt(IConfiguration section, string key, int defaultValue, int min, int max, List<string> problems)
    {
        var raw = section[key];
        if (string.IsNullOrWhiteSpace(raw))
        {
            return defaultValue;
        }

        if (!int.TryParse(raw.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) || value < min || value > max)
        {
            problems.Add(string.Create(CultureInfo.InvariantCulture, $"FaceMatch:{key} must be an integer in [{min}, {max}]"));
            return defaultValue;
        }

        return value;
    }

    // SecretId 进 Authorization 头，只允许字母数字与 _-，防止头注入；SecretKey 不得含空白 / 控制字符。
    [GeneratedRegex(@"^[A-Za-z0-9_-]{8,128}\z", RegexOptions.CultureInvariant)]
    private static partial Regex SecretIdPattern();

    [GeneratedRegex(@"^[\x21-\x7E]{8,128}\z", RegexOptions.CultureInvariant)]
    private static partial Regex SecretKeyPattern();

    [GeneratedRegex(@"^[\x21-\x7E]{32,256}\z", RegexOptions.CultureInvariant)]
    private static partial Regex AdminKeyPattern();
}

/// <summary>某门店生效的三个相似度阈值（0–100）。</summary>
internal readonly record struct StoreThresholds(double Staff, double Visitor, double Unwelcome);
