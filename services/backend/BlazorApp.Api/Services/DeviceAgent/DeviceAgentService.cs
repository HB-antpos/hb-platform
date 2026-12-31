using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Models;
using BlazorApp.Api.Security;
using BlazorApp.Api.Services.MobileDeviceActivation;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using SqlSugar;

namespace BlazorApp.Api.Services.DeviceAgent;

public interface IDeviceAgentService
{
    // 管家用
    Task<ApiResponse<DeviceAgentEnrollResponse>> EnrollAsync(DeviceAgentEnrollRequest? request);
    Task<DeviceAgentDevice?> AuthenticateAsync(string? deviceId, string? deviceKey);
    Task<ApiResponse<DeviceAgentWirePolicy>> GetDevicePolicyAsync(DeviceAgentDevice device, string? clientIp = null);
    Task<ApiResponse<DeviceAgentHeartbeatResponse>> RecordHeartbeatAsync(
        DeviceAgentDevice device,
        JsonElement heartbeat,
        string? clientIp = null);
    ApiResponse<DeviceAgentArtifactFile> GetArtifact(string? packageName);

    /// <summary>已登记平板下载安装包：RustDesk 按这台平板所在门店决定给正式包还是试点包，与下发的策略一致。</summary>
    Task<ApiResponse<DeviceAgentArtifactFile>> GetDeviceArtifactAsync(DeviceAgentDevice device, string? packageName);

    /// <summary>
    /// 唤醒通道：有比 after 大的待执行指令，或 lostRev（平板手里的丢失案件与版本）和主后台不一致，就立即回答，否则最多挂 25 秒。
    /// </summary>
    Task<ApiResponse<DeviceAgentWaitResponse>> WaitForCommandsAsync(
        DeviceAgentDevice device,
        long after,
        string? lostRev,
        string? clientIp,
        CancellationToken cancellationToken);

    /// <summary>丢失模式：平板批量上传丢失期间的位置（含断网时攒下的），按序号确认。</summary>
    Task<ApiResponse<DeviceAgentLostLocationsResponse>> RecordLostLocationsAsync(
        DeviceAgentDevice device,
        JsonElement body,
        string? clientIp = null);

    // 管理端用
    Task<ApiResponse<List<DeviceAgentDeviceDto>>> ListDevicesAsync();
    Task<ApiResponse<DeviceAgentEnrollmentTokenCreatedDto>> CreateEnrollmentTokenAsync(
        DeviceAgentCreateEnrollmentTokenRequest? request,
        string operatorName);
    Task<ApiResponse<DeviceAgentPolicyDto>> GetPolicyAsync();
    Task<ApiResponse<DeviceAgentPolicyDto>> SavePolicyAsync(DeviceAgentSavePolicyRequest? request, string operatorName);
    Task<ApiResponse<DeviceAgentDeviceDto>> RevokeDeviceAsync(string? deviceId, string operatorName);
    Task<ApiResponse<DeviceAgentDeviceDto>> RequestLockPasswordResetAsync(string? deviceId, string operatorName);
    Task<ApiResponse<DeviceAgentDeviceDto>> ChangeDeviceStoreAsync(
        string? deviceId,
        DeviceAgentChangeStoreRequest? request,
        string operatorName);
    Task<ApiResponse<DeviceAgentKioskUnlockCodeDto>> CreateKioskUnlockCodeAsync(
        string? deviceId,
        DeviceAgentKioskUnlockCodeRequest? request,
        string operatorName);

    /// <summary>单台平板的锁机设置：跟随策略 / 强制锁机 / 强制不锁。每次修改记一行 DeviceAgentKioskOverrideChange。</summary>
    Task<ApiResponse<DeviceAgentDeviceDto>> SetKioskOverrideAsync(
        string? deviceId,
        DeviceAgentSetKioskOverrideRequest? request,
        string operatorName);

    /// <summary>这台平板锁机设置的修改记录，新的在前，最多 50 条。</summary>
    Task<ApiResponse<List<DeviceAgentKioskOverrideChangeDto>>> GetKioskOverrideHistoryAsync(string? deviceId);

    // 查找设备
    Task<ApiResponse<DeviceAgentLocationHistoryDto>> GetLocationHistoryAsync(string? deviceId, int? days);
    Task<ApiResponse<DeviceAgentDeviceDto>> RequestFindDeviceCommandAsync(
        string? deviceId,
        string commandType,
        string operatorName);

    // 电池监控
    Task<ApiResponse<DeviceAgentBatteryHistoryDto>> GetBatteryHistoryAsync(string? deviceId, int? days);

    /// <summary>每日任务：汇总、长期规则、清理（由 DeviceAgentBatteryDailyWorker 每天悉尼 04:10 后调一次）。</summary>
    Task<DeviceAgentBatteryDailyResult> RunBatteryDailyAsync(CancellationToken cancellationToken);

    /// <summary>电池每日汇总通知（由 DeviceAgentBatteryDailyWorker 每天悉尼 08:00 后调一次；提醒开关关着或没有告警时不发）。</summary>
    Task<DeviceAgentBatterySummaryResult> SendBatteryDailySummaryAsync(CancellationToken cancellationToken);

    // 查找设备 · 远程拍照（第 1 期）
    Task<ApiResponse<DeviceAgentPhotoPrecheckDto>> GetPhotoPrecheckAsync(string? deviceId);
    Task<ApiResponse<DeviceAgentDeviceDto>> RequestPhotoCommandAsync(
        string? deviceId,
        DeviceAgentPhotoRequest? request,
        string operatorName,
        string? clientIp = null);
    Task<ApiResponse<DeviceAgentPhotoUploadResult>> RecordPhotoUploadAsync(
        DeviceAgentDevice device,
        long commandId,
        string? lens,
        byte[] bytes,
        string? capturedAtHeader,
        string? darkHeader,
        CancellationToken cancellationToken = default);
    Task<ApiResponse<DeviceAgentPhotoListDto>> GetPhotoListAsync(string? deviceId, int? days);
    Task<ApiResponse<DeviceAgentPhotoContent>> GetPhotoContentAsync(
        string? photoId,
        bool download,
        string operatorName,
        string? clientIp = null,
        CancellationToken cancellationToken = default);
    Task<ApiResponse<DeviceAgentPhotoDto>> SetPhotoHoldAsync(
        string? photoId,
        bool hold,
        DeviceAgentPhotoActionRequest? request,
        string operatorName,
        string? clientIp = null);
    Task<ApiResponse<DeviceAgentPhotoDto>> DeletePhotoAsync(
        string? photoId,
        DeviceAgentPhotoActionRequest? request,
        string operatorName,
        string? clientIp = null,
        CancellationToken cancellationToken = default);

    /// <summary>每日任务：删到期（30 天）且没保全的照片（由 DeviceAgentBatteryDailyWorker 在电池每日任务之后调）。</summary>
    Task<DeviceAgentPhotoPurgeResult> PurgeExpiredPhotosAsync(CancellationToken cancellationToken);

    // 查找设备 · 远程拍照（第 2 期）
    /// <summary>拍照审计明细：按天数 / 门店 / 平板 / 事件类型 / 操作人 / 指令号筛，服务端分页，新的在前。</summary>
    Task<ApiResponse<DeviceAgentPhotoEventPageDto>> GetPhotoEventsAsync(DeviceAgentPhotoEventQuery? query);

    // 查找设备 · 丢失模式
    Task<ApiResponse<DeviceAgentLostPrecheckDto>> GetLostPrecheckAsync(string? deviceId);
    Task<ApiResponse<DeviceAgentLostCaseDto>> MarkLostAsync(
        string? deviceId,
        DeviceAgentMarkLostRequest? request,
        string operatorName,
        string? clientIp = null);
    Task<ApiResponse<List<DeviceAgentLostCaseDto>>> GetLostCasesAsync(string? status, int? days);
    Task<ApiResponse<DeviceAgentLostCaseDetailDto>> GetLostCaseAsync(long caseId);
    Task<ApiResponse<DeviceAgentLostLocationsDto>> GetLostCaseLocationsAsync(long caseId);
    Task<ApiResponse<DeviceAgentLostPinDto>> GetLostCasePinAsync(long caseId, string operatorName, string? clientIp = null);
    Task<ApiResponse<DeviceAgentLostCaseDto>> EditLostCaseAsync(
        long caseId,
        DeviceAgentEditLostCaseRequest? request,
        string operatorName,
        string? clientIp = null);
    Task<ApiResponse<DeviceAgentLostCaseDto>> AcknowledgeLostCaseAsync(long caseId, string operatorName, string? clientIp = null);
    Task<ApiResponse<DeviceAgentLostCaseDto>> SetLostAutoPhotoAsync(
        long caseId,
        DeviceAgentLostAutoPhotoRequest? request,
        string operatorName,
        string? clientIp = null);
    Task<ApiResponse<DeviceAgentLostCaseDto>> MarkLostCaseFoundAsync(
        long caseId,
        DeviceAgentLostFoundRequest? request,
        string operatorName,
        string? clientIp = null);
    Task<ApiResponse<DeviceAgentLostCaseDto>> ForceCloseLostCaseAsync(
        long caseId,
        DeviceAgentLostForceCloseRequest? request,
        string operatorName,
        string? clientIp = null);
}

/// <summary>
/// 安卓平板「设备管家」第 1 期的服务端：登记、认证、下发策略、收心跳，以及管理端的开通码、策略与吊销。
/// </summary>
public sealed partial class DeviceAgentService(
    ISqlSugarClient db,
    IDeviceAgentRustdeskArtifactProvider rustdeskArtifacts,
    IDeviceAgentSelfArtifactProvider agentArtifacts,
    ILogger<DeviceAgentService> logger,
    TimeProvider? timeProvider = null,
    DeviceAgentCommandSignal? commandSignal = null,
    IDeviceAgentPhotoStore? photoStore = null,
    INotificationPublisher? notificationPublisher = null,
    DeviceAgentLostPinProtector? lostPinProtector = null,
    INotificationRecipientResolver? notificationRecipients = null,
    IDeviceAgentCashierRegisterSource? cashierRegisters = null) : IDeviceAgentService
{
    /// <summary>
    /// 唤醒通道一次最多挂多久。要短于各层代理的回源 / 读超时（常见是 30 秒），否则请求会被中间层掐断、管家进退避。
    /// 测试里改短。
    /// </summary>
    internal TimeSpan CommandWaitTimeout { get; init; } = TimeSpan.FromSeconds(25);

    /// <summary>查找类指令的有效期：响铃过了 10 分钟就没意义了（找的人早走了）；定位放宽到 30 分钟。</summary>
    public static readonly TimeSpan LocateCommandValidFor = TimeSpan.FromMinutes(30);
    public static readonly TimeSpan RingCommandValidFor = TimeSpan.FromMinutes(10);

    /// <summary>没注入时用一个只属于本服务实例的信号：等待照样到点查库，只是收不到别处的通知。</summary>
    private readonly DeviceAgentCommandSignal _commandSignal = commandSignal ?? new DeviceAgentCommandSignal();

    public const int DefaultEnrollmentTokenValidMinutes = 24 * 60;
    public const int MinEnrollmentTokenValidMinutes = 5;
    public const int MaxEnrollmentTokenValidMinutes = 7 * 24 * 60;
    public const int MaxPilotStores = 200;
    public const int MaxRuntimePermissions = 30;

    /// <summary>策略页版本号下拉最多列多少个收银正式包。</summary>
    public const int MaxCashierBuildOptions = 30;

    /// <summary>收银正式包在版本中心里的档位，与安卓平板原生更新策略取包用的是同一个。</summary>
    private const string CashierBuildProfile = "production";
    private const string PolicyMutationLockResource = "device-agent-policy";
    private const int MinutesPerDay = 24 * 60;

    /// <summary>
    /// 升级时间段最短多长。管家约 15 分钟同步一轮，安装包会提前下好，时间段里只剩提交安装；
    /// 留一小时是为了平板刚开机、网络抖动时还有几轮机会，不至于天天错过。
    /// </summary>
    public const int MinUpgradeWindowMinutes = 60;

    /// <summary>
    /// 「重置锁屏密码」指令的有效期。平板在线时 15 分钟内就会取走；一直离线的平板过了这个时间就不再下发，
    /// 免得几天后连上网时，在没人记得的情况下把密码清掉。
    /// </summary>
    public const int LockResetCommandValidHours = 24;

    /// <summary>一次取策略最多带多少条指令、一次心跳最多认多少条结果。与管家的上限一致。</summary>
    private const int MaxCommandsPerExchange = 20;

    // 与管家 PolicyParser 接受的集合保持一致。no_debugging_features 仍然拒收：没锁机的门店照旧保留 adb，
    // 锁机门店禁调试走专门的 kiosk.blockDebugging（只在锁着时由管家加上）。
    internal static readonly string[] SupportedRestrictions =
    [
        "no_factory_reset",
        "no_safe_boot",
        "no_add_user",
        "no_control_apps",
        "no_modify_accounts",
        "no_install_unknown_sources",
        "no_config_date_time",
        "no_network_reset",
        "no_airplane_mode",
        "no_usb_file_transfer",
        "no_config_locale",
        "no_config_vpn",
        "no_config_tethering",
        "no_config_screen_timeout",
    ];

    private static readonly string[] SystemUpdateTypes = ["none", "automatic", "postpone", "windowed"];
    private static readonly JsonSerializerOptions DocumentJsonOptions = new(JsonSerializerDefaults.Web);

    // ---- 锁机的保存校验上限（与方案「策略字段」的校验 1–13 条一致）
    public const int MaxKioskEnrollGraceMinutes = 1440;
    public const int MaxKioskExtraPackages = 16;
    public const int MaxKioskMaintenancePackages = 8;
    public const int MaxKioskAllowedUrls = 100;
    public const int MaxKioskAllowedUrlLength = 255;
    public const int MaxKioskStartUrlLength = 2048;
    private const int MaxPackageNameLength = 255;

    /// <summary>等回到主屏（PENDING_HOME）超过这么久算需处理。</summary>
    public static readonly TimeSpan KioskPendingHomeAttentionAfter = TimeSpan.FromHours(24);

    [GeneratedRegex(@"^android\.permission\.[A-Z0-9_]+$")]
    private static partial Regex RuntimePermissionPattern();

    // 安卓包名：至少两段，每段字母开头，后面是字母、数字、下划线。
    [GeneratedRegex(@"^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$")]
    private static partial Regex PackageNamePattern();

    private DateTime UtcNow => (timeProvider ?? TimeProvider.System).GetUtcNow().UtcDateTime;

    // ---------------------------------------------------------------- 管家用

    public async Task<ApiResponse<DeviceAgentEnrollResponse>> EnrollAsync(DeviceAgentEnrollRequest? request)
    {
        var token = DeviceAgentCredentials.NormalizeEnrollmentToken(request?.Token);
        if (token is null)
        {
            return Fail<DeviceAgentEnrollResponse>("开通码无效", DeviceAgentErrorCodes.EnrollTokenInvalid);
        }

        var tokenHash = MobileDeviceCredentialCodec.HashCredentialToHex(token);
        var row = await db.Queryable<DeviceAgentEnrollmentToken>()
            .FirstAsync(item => !item.IsDeleted && item.TokenHash == tokenHash);
        if (row is null)
        {
            return Fail<DeviceAgentEnrollResponse>("开通码无效", DeviceAgentErrorCodes.EnrollTokenInvalid);
        }

        if (row.UsedAtUtc is not null)
        {
            return Fail<DeviceAgentEnrollResponse>("开通码已经用过，请重新生成", DeviceAgentErrorCodes.EnrollTokenUsed);
        }

        var now = UtcNow;
        if (row.ExpiresAtUtc <= now)
        {
            return Fail<DeviceAgentEnrollResponse>("开通码已过期，请重新生成", DeviceAgentErrorCodes.EnrollTokenExpired);
        }

        var requestedStore = request!.StoreCode?.Trim();
        if (!string.IsNullOrEmpty(requestedStore)
            && !string.Equals(requestedStore, row.StoreCode, StringComparison.OrdinalIgnoreCase))
        {
            return Fail<DeviceAgentEnrollResponse>("开通码不属于这家门店", DeviceAgentErrorCodes.EnrollStoreMismatch);
        }

        var deviceId = DeviceAgentCredentials.NewDeviceId();
        var deviceKey = DeviceAgentCredentials.NewDeviceKey();
        var device = new DeviceAgentDevice
        {
            DeviceId = deviceId,
            KeyHash = MobileDeviceCredentialCodec.HashCredentialToHex(deviceKey),
            StoreCode = row.StoreCode,
            EnrolledAtUtc = now,
            EnrollmentTokenId = row.Id,
            CreatedAt = now,
            CreatedBy = "device-agent",
        };
        if (request.Device is { } snapshot)
        {
            ApplySnapshot(device, snapshot);
        }

        var claimed = false;
        var transaction = await db.Ado.UseTranAsync(async () =>
        {
            // 关键位置：用「WHERE UsedAtUtc IS NULL」原子占用开通码。两台平板同时拿同一个码来登记时，
            // 只有一台能改到这一行，另一台拿到 0 行、不会建出第二台设备。
            var affected = await db.Updateable<DeviceAgentEnrollmentToken>()
                .SetColumns(item => new DeviceAgentEnrollmentToken
                {
                    UsedAtUtc = now,
                    UsedByDeviceId = deviceId,
                    UpdatedAt = now,
                    UpdatedBy = "device-agent",
                })
                .Where(item => item.Id == row.Id && item.UsedAtUtc == null && !item.IsDeleted)
                .ExecuteCommandAsync();
            if (affected != 1)
            {
                return;
            }

            await db.Insertable(device).ExecuteCommandAsync();
            claimed = true;
        });
        if (!transaction.IsSuccess)
        {
            logger.LogError(transaction.ErrorException, "设备管家登记写库失败，门店 {StoreCode}", row.StoreCode);
            throw transaction.ErrorException ?? new InvalidOperationException("设备管家登记写库失败");
        }

        if (!claimed)
        {
            return Fail<DeviceAgentEnrollResponse>("开通码已经用过，请重新生成", DeviceAgentErrorCodes.EnrollTokenUsed);
        }

        logger.LogInformation("设备管家登记成功：门店 {StoreCode}，设备 {DeviceId}", row.StoreCode, deviceId);
        return ApiResponse<DeviceAgentEnrollResponse>.OK(new DeviceAgentEnrollResponse(deviceId, deviceKey, row.StoreCode));
    }

    public async Task<DeviceAgentDevice?> AuthenticateAsync(string? deviceId, string? deviceKey)
    {
        var normalizedId = deviceId?.Trim().ToLowerInvariant();
        if (!DeviceAgentCredentials.IsDeviceIdShapeValid(normalizedId)
            || !MobileDeviceCredentialCodec.IsCredentialShapeValid(deviceKey))
        {
            return null;
        }

        var device = await db.Queryable<DeviceAgentDevice>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceId == normalizedId);
        // 已吊销的设备与凭据不对的设备对外表现一致，都是认证失败。
        if (device is null
            || device.RevokedAtUtc is not null
            || !MobileDeviceCredentialCodec.TryParseVerifier(device.KeyHash, out var expected)
            || !MobileDeviceCredentialCodec.MatchesCredential(expected, deviceKey))
        {
            return null;
        }

        return device;
    }

    public async Task<ApiResponse<DeviceAgentWirePolicy>> GetDevicePolicyAsync(DeviceAgentDevice device, string? clientIp = null)
    {
        // 关键位置：丢失案件读不出来就让整次取策略失败（管家沿用上一份），绝不能当成「不在丢失中」发下去——那等于解除锁屏。
        var lostCase = await LoadOpenLostCaseAsync(device.Id);
        if (lostCase is not null)
        {
            await RecordLostContactAsync(
                device,
                lostCase,
                device.LastHeartbeatJson,
                userUnlocked: null,
                clientIp,
                wifiBssid: null,
                UtcNow);
        }

        var row = await LoadPolicyRowAsync();
        if (row is null)
        {
            // 总部还没保存过策略：明确告诉管家「没有」，它什么都不做。管家的解析器不认 0 版策略，所以不发空策略。
            return Fail<DeviceAgentWirePolicy>("总部还没有配置设备策略", DeviceAgentErrorCodes.PolicyNotConfigured);
        }

        var document = ParseDocument(row.DocumentJson);
        if (document is null)
        {
            logger.LogError("设备管家策略正文无法解析，策略版本 {PolicyVersion}", row.PolicyVersion);
            return Fail<DeviceAgentWirePolicy>("设备策略正文无法解析", DeviceAgentErrorCodes.PolicyUnresolved);
        }

        // 关键位置：任何一个应用解析不出安装包时整份策略都不下发（管家对失败的处理是沿用上一份），
        // 而不是把那个应用从策略里去掉——残缺的策略会让管家以为总部不再管那个应用。
        var apps = new List<DeviceAgentWireApp>();
        if (ResolveCashierVersion(document.Cashier, device.StoreCode) is { } cashierVersion)
        {
            var build = await FindCashierBuildAsync(cashierVersion);
            if (build is null)
            {
                logger.LogWarning(
                    "设备管家策略钉住的收银包 versionCode {VersionCode} 在版本中心里找不到，门店 {StoreCode}",
                    cashierVersion,
                    device.StoreCode);
                return Fail<DeviceAgentWirePolicy>(
                    $"版本中心里没有 versionCode {cashierVersion} 的收银正式包",
                    DeviceAgentErrorCodes.PolicyUnresolved);
            }

            apps.Add(new DeviceAgentWireApp
            {
                Package = DeviceAgentPackages.Cashier,
                VersionCode = cashierVersion,
                Sha256 = build.Sha256,
                Url = build.Url,
                BlockUninstall = document.Cashier.BlockUninstall,
                RuntimePermissions = document.Cashier.RuntimePermissions,
                // 收银 App 有本地数据，任何情况下都只覆盖安装。
                ReinstallIfForeignInstaller = false,
                UpgradeWindow = ToWireUpgradeWindow(document.Cashier.UpgradeWindow),
            });
        }

        if (document.Rustdesk.Enabled)
        {
            var artifact = ResolveRustdeskArtifact(document.Rustdesk, device.StoreCode);
            if (artifact is null)
            {
                logger.LogWarning("设备管家策略启用了公司版 RustDesk，但服务器上的安装包未就绪");
                return Fail<DeviceAgentWirePolicy>("公司版 RustDesk 安装包未就绪", DeviceAgentErrorCodes.PolicyUnresolved);
            }

            apps.Add(new DeviceAgentWireApp
            {
                Package = DeviceAgentPackages.Rustdesk,
                VersionCode = artifact.VersionCode,
                Sha256 = artifact.Sha256,
                // 不给地址：这个包不公开，管家凭本机凭据走 artifacts 接口下载。
                Url = null,
                BlockUninstall = document.Rustdesk.BlockUninstall,
                ReinstallIfForeignInstaller = document.Rustdesk.ReinstallIfForeignInstaller,
                UpgradeWindow = ToWireUpgradeWindow(document.Rustdesk.UpgradeWindow),
            });
        }

        if (IsAgentUpdateInScope(document.Agent, device.StoreCode))
        {
            var artifact = agentArtifacts.Get();
            if (artifact is null)
            {
                logger.LogWarning("设备管家策略启用了管家自升级，但服务器上的管家安装包未就绪");
                return Fail<DeviceAgentWirePolicy>("设备管家安装包未就绪", DeviceAgentErrorCodes.PolicyUnresolved);
            }

            apps.Add(new DeviceAgentWireApp
            {
                Package = DeviceAgentPackages.Agent,
                VersionCode = artifact.VersionCode,
                Sha256 = artifact.Sha256,
                // 不给地址：管家凭本机凭据走 artifacts 接口下载。
                Url = null,
                // 设备所有者本来就卸不掉；管家自己任何情况下都只覆盖安装。
                BlockUninstall = false,
                ReinstallIfForeignInstaller = false,
            });
        }

        return ApiResponse<DeviceAgentWirePolicy>.OK(new DeviceAgentWirePolicy
        {
            PolicyVersion = row.PolicyVersion,
            // 「改门店」只改总部这一行、不升策略版本，所以每份策略都带，平板下一次同步就显示新门店。
            StoreCode = device.StoreCode,
            // 每次现查：门店改名后，平板下一次同步就显示新名称。
            StoreName = await LoadStoreNameAsync(device.StoreCode),
            Apps = apps,
            SystemUpdate = document.SystemUpdate,
            Restrictions = document.Restrictions,
            // 正文里写成 null（手改过的旧正文）时按两项都不管下发。
            Screen = document.Screen ?? new DeviceAgentScreenPolicy(),
            // 单台平板的锁机设置（强制锁机 / 强制不锁）在这里叠上去；管家只看结果，不知道是哪一层定的。
            Kiosk = ToWireKiosk(document.Kiosk, device.StoreCode, device.EnrolledAtUtc, UtcNow, device.KioskOverride),
            FindDevice = new DeviceAgentWireFindDevicePolicy
            {
                // 丢失中要高频定位的平板一律打开（标记之后策略范围可能改过）；拍照不跟着强开，仍按策略范围。
                Enabled = IsFindDeviceInScope(document.FindDevice, device.StoreCode) || IsTrackingLostDevice(lostCase),
                // 拍照的 enabled 已按「查找设备范围 ∧ 拍照范围」算好；正文里没有 photo 一节按关。
                Photo = new DeviceAgentWireFindDevicePhotoPolicy
                {
                    Enabled = DeviceAgentPhotoRules.IsPhotoInScope(document.FindDevice, device.StoreCode),
                    NoticeAfterCapture = document.FindDevice?.Photo?.NoticeAfterCapture ?? true,
                },
            },
            // 电池监控对所有受管平板常开，不分门店；正文里没有或写成 null 时按默认 5 分钟。
            // 只下发采样间隔：阈值与提醒开关只在主后台用（第 2 期），管家收到的 JSON 与第 1 期相同。
            Battery = new DeviceAgentWireBatteryPolicy
            {
                SampleIntervalMinutes = document.Battery?.SampleIntervalMinutes ?? DeviceAgentBatteryPolicy.DefaultSampleIntervalMinutes,
            },
            LostMode = ToWireLostMode(lostCase, document.FindDevice?.LostNotice),
            // 放在最后：策略解析不出来时上面已经返回，指令不会夹在一份残缺的策略里发出去。
            Commands = await TakePendingCommandsAsync(device),
        });
    }

    /// <summary>门店档案里的名称；门店已删或名称是空白时为 null。</summary>
    private async Task<string?> LoadStoreNameAsync(string storeCode)
    {
        var name = await db.Queryable<Store>()
            .Where(item => !item.IsDeleted && item.StoreCode == storeCode)
            .Select(item => item.StoreName)
            .FirstAsync();
        return string.IsNullOrWhiteSpace(name) ? null : name.Trim();
    }

    /// <summary>
    /// 锁机对这台平板生效吗。写法与 <see cref="IsAgentUpdateInScope"/> 相同：打开了「全部门店」，或门店在名单里；
    /// 名单留空不代表全部。
    /// </summary>
    internal static bool IsKioskInScope(DeviceAgentKioskPolicy? kiosk, string storeCode) =>
        kiosk is { Enabled: true }
        && (kiosk.AllStores
            || (kiosk.StoreCodes ?? []).Any(code => string.Equals(code, storeCode, StringComparison.OrdinalIgnoreCase)));

    /// <summary>查找设备对这台平板生效吗。写法与锁机、管家自升级相同：打开了「全部门店」，或门店在名单里。</summary>
    internal static bool IsFindDeviceInScope(DeviceAgentFindDevicePolicy? findDevice, string storeCode) =>
        findDevice is { Enabled: true }
        && (findDevice.AllStores
            || (findDevice.StoreCodes ?? []).Any(code => string.Equals(code, storeCode, StringComparison.OrdinalIgnoreCase)));

    /// <summary>
    /// 总部对这台平板的锁机要求：先看策略总开关，再看本机设置，最后才按门店范围。
    /// <list type="number">
    /// <item>总开关关着（或没有 kiosk 一节）→ 不锁，来源 policyOff。本机设成强制锁机也不锁：总开关是「一键全解」的退路，不能被单台设置越过。</item>
    /// <item>本机强制锁机 → 锁；强制不锁 → 不锁。来源 device。</item>
    /// <item>跟随策略（含库里为空、写了不认识的值）→ 按 <see cref="IsKioskInScope"/>，来源 store。</item>
    /// </list>
    /// </summary>
    internal static DeviceAgentKioskDecision ResolveKiosk(
        DeviceAgentKioskPolicy? kiosk,
        string storeCode,
        string? kioskOverride)
    {
        if (kiosk is not { Enabled: true })
        {
            return new DeviceAgentKioskDecision(false, DeviceAgentKioskEffectiveSources.PolicyOff);
        }

        return DeviceAgentKioskOverrideModes.Normalize(kioskOverride) switch
        {
            DeviceAgentKioskOverrideModes.Lock => new DeviceAgentKioskDecision(true, DeviceAgentKioskEffectiveSources.Device),
            DeviceAgentKioskOverrideModes.Unlock => new DeviceAgentKioskDecision(false, DeviceAgentKioskEffectiveSources.Device),
            _ => new DeviceAgentKioskDecision(IsKioskInScope(kiosk, storeCode), DeviceAgentKioskEffectiveSources.Store),
        };
    }

    /// <summary>
    /// 把总部保存的锁机要求算成「这台平板该怎样」。不锁的只发 {"enabled": false}；
    /// 要锁的（按门店在范围内，或本机强制锁机）发同一份锁机内容，名单、最近任务等都沿用策略里 kiosk 那一节。
    /// 三个受管包由管家自己加，从名单里剔掉（保存时已经拒收，这里防的是手改过的正文）。
    /// </summary>
    internal static DeviceAgentWireKioskPolicy ToWireKiosk(
        DeviceAgentKioskPolicy? kiosk,
        string storeCode,
        DateTime enrolledAtUtc,
        DateTime now,
        string? kioskOverride = null)
    {
        if (!ResolveKiosk(kiosk, storeCode, kioskOverride).Locked)
        {
            return DeviceAgentWireKioskPolicy.Disabled;
        }

        // 登记宽限期：登记时间 + 宽限分钟数之前管家不锁。已过（或宽限为 0）下发 0。
        var notBefore = AsUtc(enrolledAtUtc).AddMinutes(Math.Max(0, kiosk!.EnrollGraceMinutes));
        var notBeforeMs = notBefore > AsUtc(now) ? new DateTimeOffset(notBefore).ToUnixTimeMilliseconds() : 0;
        var browser = kiosk.Browser ?? new DeviceAgentKioskBrowserPolicy();
        return new DeviceAgentWireKioskPolicy
        {
            Enabled = true,
            NotBeforeMs = notBeforeMs,
            SettingsAccess = kiosk.SettingsAccess,
            SystemUi = [.. kiosk.SystemUi ?? []],
            AutoLaunchCashier = kiosk.AutoLaunchCashier,
            BlockDebugging = kiosk.BlockDebugging,
            Browser = browser.Enabled
                ? new DeviceAgentWireKioskBrowser
                {
                    Enabled = true,
                    PackageName = browser.PackageName,
                    StartUrl = browser.StartUrl ?? string.Empty,
                    AllowedUrls = [.. browser.AllowedUrls ?? []],
                }
                : new DeviceAgentWireKioskBrowser { Enabled = false },
            ExtraPackages = WithoutManagedPackages(kiosk.ExtraPackages),
            MaintenancePackages = WithoutManagedPackages(kiosk.MaintenancePackages),
        };
    }

    private static List<string> WithoutManagedPackages(List<string>? packages) =>
        (packages ?? [])
            .Where(name => !DeviceAgentKioskValues.ManagedPackages.Contains(name, StringComparer.Ordinal))
            .ToList();

    /// <summary>这台平板还没执行、也没过期的指令。第一次发出去时记下时间，管理端据此显示「平板已取走」。</summary>
    private async Task<List<DeviceAgentWireCommand>> TakePendingCommandsAsync(DeviceAgentDevice device)
    {
        var now = UtcNow;
        var rows = await db.Queryable<DeviceAgentCommand>()
            .Where(item => !item.IsDeleted
                && item.DeviceRowId == device.Id
                && item.Status == DeviceAgentCommandStatuses.Pending
                && item.ExpiresAtUtc > now)
            .OrderBy(item => item.CommandId)
            .Take(MaxCommandsPerExchange)
            .ToListAsync();
        var firstDelivery = rows.Where(item => item.DeliveredAtUtc is null).Select(item => item.CommandId).ToList();
        if (firstDelivery.Count > 0)
        {
            await db.Updateable<DeviceAgentCommand>()
                .SetColumns(item => new DeviceAgentCommand
                {
                    DeliveredAtUtc = now,
                    UpdatedAt = now,
                    UpdatedBy = "device-agent",
                })
                .Where(item => firstDelivery.Contains(item.CommandId) && item.DeliveredAtUtc == null)
                .ExecuteCommandAsync();
        }

        return rows.Select(item => new DeviceAgentWireCommand { Id = item.CommandId, Type = item.CommandType }).ToList();
    }

    /// <summary>
    /// 把心跳里的指令结果记到指令表上。只动「属于这台平板、还在等结果」的行：
    /// 平板报别的平板的编号、报已经有结果的编号，都不会改到任何东西。
    /// </summary>
    private async Task ApplyCommandResultsAsync(DeviceAgentDevice device, JsonElement heartbeat, DateTime now)
    {
        var reported = new Dictionary<long, (string Status, string? Detail)>();
        if (heartbeat.TryGetProperty("commandResults", out var results) && results.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in results.EnumerateArray().Take(MaxCommandsPerExchange))
            {
                if (item.ValueKind != JsonValueKind.Object || ReadLong(item, "id") is not (long id and > 0))
                {
                    continue;
                }

                var status = ReadString(item, "outcome", 20) switch
                {
                    "DONE" => DeviceAgentCommandStatuses.Done,
                    "FAILED" => DeviceAgentCommandStatuses.Failed,
                    "UNSUPPORTED" => DeviceAgentCommandStatuses.Unsupported,
                    _ => null,
                };
                if (status is not null)
                {
                    reported[id] = (status, ReadString(item, "detail", 200));
                }
            }
        }

        var handledUpTo = ReadLong(heartbeat, "lastCommandId") ?? 0;
        if (reported.Count == 0 && handledUpTo <= 0)
        {
            return;
        }

        var waiting = await db.Queryable<DeviceAgentCommand>()
            .Where(item => !item.IsDeleted
                && item.DeviceRowId == device.Id
                && item.Status == DeviceAgentCommandStatuses.Pending)
            .ToListAsync();
        foreach (var row in waiting)
        {
            string status;
            string? detail;
            if (reported.TryGetValue(row.CommandId, out var result))
            {
                (status, detail) = result;
            }
            else if (handledUpTo >= row.CommandId)
            {
                // 管家只保留最近几条结果；它说已经处理过这个编号却没带结果，如实记成「不知道」。
                (status, detail) = (DeviceAgentCommandStatuses.Unknown, "RESULT_NOT_REPORTED");
            }
            else
            {
                continue;
            }

            await db.Updateable<DeviceAgentCommand>()
                .SetColumns(item => new DeviceAgentCommand
                {
                    Status = status,
                    ResultDetail = detail,
                    FinishedAtUtc = now,
                    UpdatedAt = now,
                    UpdatedBy = "device-agent",
                })
                .Where(item => item.CommandId == row.CommandId && item.Status == DeviceAgentCommandStatuses.Pending)
                .ExecuteCommandAsync();
            logger.LogInformation(
                "设备管家设备 {DeviceId} 回报指令 {CommandId}（{CommandType}）：{Status} {Detail}",
                device.DeviceId,
                row.CommandId,
                row.CommandType,
                status,
                detail);
        }
    }

    public async Task<ApiResponse<DeviceAgentHeartbeatResponse>> RecordHeartbeatAsync(
        DeviceAgentDevice device,
        JsonElement heartbeat,
        string? clientIp = null)
    {
        if (heartbeat.ValueKind != JsonValueKind.Object)
        {
            return Fail<DeviceAgentHeartbeatResponse>("心跳必须是 JSON 对象", DeviceAgentErrorCodes.InvalidRequest);
        }

        var now = UtcNow;
        // 判「重新联网」要看上一次心跳说平板解锁过没有，所以在覆盖之前先留一份。
        var previousHeartbeatJson = device.LastHeartbeatJson;
        ApplySnapshot(device, heartbeat);
        device.LastHeartbeatAtUtc = now;
        // 电池样本进样本表，设备行只留当前状态（battery.current / unavailable），不把几十条样本反复写进设备行。
        device.LastHeartbeatJson = DeviceAgentBatteryRules.WithoutSamples(heartbeat);
        device.UpdatedAt = now;
        device.UpdatedBy = "device-agent";

        // 只更新心跳带来的列。整行回写会把认证之后才发生的吊销（RevokedAtUtc）盖掉。
        await db.Updateable(device)
            .UpdateColumns(item => new
            {
                item.SerialNumber,
                item.Manufacturer,
                item.Model,
                item.AndroidRelease,
                item.SdkInt,
                item.SecurityPatch,
                item.AgentVersionCode,
                item.AgentVersionName,
                item.IsDeviceOwner,
                item.AppliedPolicyVersion,
                item.LastHeartbeatAtUtc,
                item.LastHeartbeatJson,
                item.UpdatedAt,
                item.UpdatedBy,
            })
            .ExecuteCommandAsync();
        await ApplyCommandResultsAsync(device, heartbeat, now);
        var lostCase = await LoadOpenLostCaseAsync(device.Id);
        await RecordLocationAsync(device, heartbeat, clientIp, lostCase, now);
        await RecordBatteryAsync(device, heartbeat, now);
        await RecordLostHeartbeatAsync(device, heartbeat, lostCase, previousHeartbeatJson, clientIp, now);
        return ApiResponse<DeviceAgentHeartbeatResponse>.OK(new DeviceAgentHeartbeatResponse(now));
    }

    /// <summary>
    /// 心跳里带了位置一节时，按 DeviceAgentLocationRules 决定要不要写一行，写的话顺带删掉这台平板过期的记录。
    /// 丢失中的平板每次都写（不去重），并记上案件号：这些行不受 90 天清理，结案后再留 90 天。
    /// 位置记录是附带的：写失败只记日志，不让整次心跳失败（心跳失败会让管家以为没连上总部）。
    /// </summary>
    private async Task RecordLocationAsync(
        DeviceAgentDevice device,
        JsonElement heartbeat,
        string? clientIp,
        DeviceAgentLostCase? lostCase,
        DateTime now)
    {
        if (DeviceAgentLocationRules.Parse(heartbeat) is not { } location)
        {
            return;
        }

        try
        {
            var lostCaseId = IsTrackingLostDevice(lostCase) ? lostCase!.Id : (long?)null;
            if (lostCaseId is null)
            {
                var previous = await db.Queryable<DeviceAgentLocation>()
                    .Where(item => !item.IsDeleted && item.DeviceRowId == device.Id)
                    .OrderBy(item => item.ReceivedAtUtc, OrderByType.Desc)
                    .OrderBy(item => item.Id, OrderByType.Desc)
                    .FirstAsync();
                if (!DeviceAgentLocationRules.ShouldRecord(location, clientIp, previous, now))
                {
                    return;
                }
            }

            var row = DeviceAgentLocationRules.ToRow(device, location, clientIp, now);
            row.LostCaseId = lostCaseId;
            await db.Insertable(row).ExecuteCommandAsync();
            // 只删这一台、只删保留期之前的：每次写入都顺带清，所以每次要删的只有一天量级的几十行。
            var cutoff = now.AddDays(-DeviceAgentLocationRules.RetentionDays);
            await db.Deleteable<DeviceAgentLocation>()
                .Where(item => item.DeviceRowId == device.Id && item.ReceivedAtUtc < cutoff && item.LostCaseId == null)
                .ExecuteCommandAsync();
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            logger.LogError(error, "设备管家设备 {DeviceId} 的位置记录写入失败", device.DeviceId);
        }
    }

    public Task<ApiResponse<DeviceAgentWaitResponse>> WaitForCommandsAsync(
        DeviceAgentDevice device,
        long after,
        string? lostRev,
        string? clientIp,
        CancellationToken cancellationToken) =>
        WaitForCommandsAsync(device, after, CommandWaitTimeout, cancellationToken, lostRev, clientIp);

    /// <summary>
    /// 唤醒通道（长轮询）：先登记信号再查库，有比 after 大的待执行指令、或丢失案件和平板手里的不一致就立刻回答；
    /// 都没有就等信号或等到超时，到点再查一次库（信号没送到时靠这一次兜底）。
    /// 不在查找设备范围内的平板立即回答 Enabled=false，管家据此停掉唤醒通道。
    /// </summary>
    internal async Task<ApiResponse<DeviceAgentWaitResponse>> WaitForCommandsAsync(
        DeviceAgentDevice device,
        long after,
        TimeSpan timeout,
        CancellationToken cancellationToken,
        string? lostRev = null,
        string? clientIp = null)
    {
        var contactAt = UtcNow;
        // 记在内存里：标记丢失时要知道「刚刚还在线」，而心跳可能是十几分钟前的。
        _commandSignal.RecordContact(device.Id, contactAt);
        var signal = _commandSignal.Register(device.Id);
        var lostCase = await LoadOpenLostCaseAsync(device.Id);
        if (lostCase is not null)
        {
            // 唤醒通道只在平板开机解锁过之后才跑，能连上来就说明解锁过。
            await RecordLostContactAsync(
                device,
                lostCase,
                device.LastHeartbeatJson,
                userUnlocked: true,
                clientIp,
                wifiBssid: null,
                contactAt);
        }

        var row = await LoadPolicyRowAsync();
        var document = row is null ? null : ParseDocument(row.DocumentJson);
        var syncNow = DeviceAgentLostRules.NeedsSync(lostRev, lostCase);
        if (!IsFindDeviceInScope(document?.FindDevice, device.StoreCode) && !IsTrackingLostDevice(lostCase))
        {
            return ApiResponse<DeviceAgentWaitResponse>.OK(new DeviceAgentWaitResponse(HasCommands: false, Enabled: false, syncNow));
        }

        var handledUpTo = Math.Max(0, after);
        var pending = await HasPendingCommandsAfterAsync(device, handledUpTo);
        if (pending || syncNow)
        {
            return ApiResponse<DeviceAgentWaitResponse>.OK(new DeviceAgentWaitResponse(pending, Enabled: true, syncNow));
        }

        // 信号先到时把计时器一并取消，免得每次唤醒都留下一个要跑满 25 秒的计时器。
        using (var delayCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken))
        {
            await Task.WhenAny(signal, Task.Delay(timeout, timeProvider ?? TimeProvider.System, delayCancellation.Token));
            await delayCancellation.CancelAsync();
        }

        if (cancellationToken.IsCancellationRequested)
        {
            return ApiResponse<DeviceAgentWaitResponse>.OK(new DeviceAgentWaitResponse(HasCommands: false, Enabled: true));
        }

        var hasCommands = await HasPendingCommandsAfterAsync(device, handledUpTo);
        syncNow = DeviceAgentLostRules.NeedsSync(lostRev, await LoadOpenLostCaseAsync(device.Id));
        return ApiResponse<DeviceAgentWaitResponse>.OK(new DeviceAgentWaitResponse(hasCommands, Enabled: true, syncNow));
    }

    /// <summary>这台平板有没有编号大于 after、还在等执行、没过期的指令（与随策略下发的口径一致）。</summary>
    private Task<bool> HasPendingCommandsAfterAsync(DeviceAgentDevice device, long after)
    {
        var now = UtcNow;
        return db.Queryable<DeviceAgentCommand>()
            .AnyAsync(item => !item.IsDeleted
                && item.DeviceRowId == device.Id
                && item.CommandId > after
                && item.Status == DeviceAgentCommandStatuses.Pending
                && item.ExpiresAtUtc > now);
    }

    public async Task<ApiResponse<DeviceAgentArtifactFile>> GetDeviceArtifactAsync(DeviceAgentDevice device, string? packageName)
    {
        if (!string.Equals(packageName?.Trim(), DeviceAgentPackages.Rustdesk, StringComparison.Ordinal))
        {
            return GetArtifact(packageName);
        }

        // 关键位置：与 GetDevicePolicyAsync 用同一个规则挑包，否则试点门店拿到策略里的试点哈希、却下到正式包，校验必失败。
        var row = await LoadPolicyRowAsync();
        var rustdesk = row is null ? null : ParseDocument(row.DocumentJson)?.Rustdesk;
        var artifact = rustdesk is null ? rustdeskArtifacts.Get() : ResolveRustdeskArtifact(rustdesk, device.StoreCode);
        return artifact is null
            ? Fail<DeviceAgentArtifactFile>("公司版 RustDesk 安装包未就绪", DeviceAgentErrorCodes.ArtifactNotFound)
            : ApiResponse<DeviceAgentArtifactFile>.OK(
                new DeviceAgentArtifactFile(artifact.Path, artifact.FileName, artifact.SizeBytes, artifact.Sha256));
    }

    public ApiResponse<DeviceAgentArtifactFile> GetArtifact(string? packageName)
    {
        // 这个接口只发公司版 RustDesk 和管家自己：收银包在公开的对象存储桶里，管家按策略里的地址直接下。
        var requested = packageName?.Trim();
        if (string.Equals(requested, DeviceAgentPackages.Agent, StringComparison.Ordinal))
        {
            var agentArtifact = agentArtifacts.Get();
            return agentArtifact is null
                ? Fail<DeviceAgentArtifactFile>("设备管家安装包未就绪", DeviceAgentErrorCodes.ArtifactNotFound)
                : ApiResponse<DeviceAgentArtifactFile>.OK(
                    new DeviceAgentArtifactFile(
                        agentArtifact.Path,
                        agentArtifact.FileName,
                        agentArtifact.SizeBytes,
                        agentArtifact.Sha256));
        }

        if (!string.Equals(requested, DeviceAgentPackages.Rustdesk, StringComparison.Ordinal))
        {
            return Fail<DeviceAgentArtifactFile>("没有这个安装包", DeviceAgentErrorCodes.ArtifactNotFound);
        }

        var artifact = rustdeskArtifacts.Get();
        return artifact is null
            ? Fail<DeviceAgentArtifactFile>("公司版 RustDesk 安装包未就绪", DeviceAgentErrorCodes.ArtifactNotFound)
            : ApiResponse<DeviceAgentArtifactFile>.OK(
                new DeviceAgentArtifactFile(artifact.Path, artifact.FileName, artifact.SizeBytes, artifact.Sha256));
    }

    // ---------------------------------------------------------------- 管理端用

    public async Task<ApiResponse<List<DeviceAgentDeviceDto>>> ListDevicesAsync()
    {
        var devices = await db.Queryable<DeviceAgentDevice>()
            .Where(item => !item.IsDeleted)
            .OrderBy(item => item.StoreCode)
            .OrderBy(item => item.EnrolledAtUtc)
            .ToListAsync();
        var rowIds = devices.Select(item => item.Id).ToList();
        var latestLockReset = await LoadLatestCommandsAsync(rowIds, [DeviceAgentCommandTypes.ResetLockPassword]);
        var latestFind = await LoadLatestCommandsAsync(rowIds, DeviceAgentCommandTypes.FindDevice);
        var latestPhoto = await LoadLatestCommandsAsync(rowIds, [DeviceAgentCommandTypes.Photo]);
        var photoCounts = await LoadUploadedPhotoCountsAsync(latestPhoto.Values.Select(item => item.CommandId).ToList());
        var findDevice = await LoadFindDevicePolicyAsync();
        var batteryAlerts = await LoadOpenBatteryAlertsAsync();
        var kiosk = await LoadKioskPolicyAsync();
        var lostCases = (await db.Queryable<DeviceAgentLostCase>().Where(item => !item.IsDeleted && item.IsOpen).ToListAsync())
            .ToDictionary(item => item.DeviceRowId);
        var now = UtcNow;
        var batteryHealth = await LoadBatteryHealthAsync(devices, now);
        var registers = await LoadCashierRegistersAsync(devices);
        return ApiResponse<List<DeviceAgentDeviceDto>>.OK(
            devices.Select(item =>
                {
                    var photo = latestPhoto.GetValueOrDefault(item.Id);
                    var dto = WithKioskOverride(
                        ToDto(
                            item,
                            latestLockReset.GetValueOrDefault(item.Id),
                            latestFind.GetValueOrDefault(item.Id),
                            findDevice,
                            now,
                            batteryAlerts.GetValueOrDefault(item.Id),
                            photo,
                            photo is null ? 0 : photoCounts.GetValueOrDefault(photo.CommandId),
                            batteryHealth.GetValueOrDefault(item.Id)),
                        item,
                        kiosk);
                    return WithCashierRegister(
                        WithLostCase(dto, item, findDevice, lostCases.GetValueOrDefault(item.Id)),
                        item,
                        registers,
                        now);
                })
                .ToList());
    }

    public async Task<ApiResponse<DeviceAgentEnrollmentTokenCreatedDto>> CreateEnrollmentTokenAsync(
        DeviceAgentCreateEnrollmentTokenRequest? request,
        string operatorName)
    {
        var storeCode = request?.StoreCode?.Trim();
        if (string.IsNullOrEmpty(storeCode))
        {
            return Fail<DeviceAgentEnrollmentTokenCreatedDto>("请选择门店", DeviceAgentErrorCodes.InvalidRequest);
        }

        var validMinutes = request!.ValidMinutes ?? DefaultEnrollmentTokenValidMinutes;
        if (validMinutes is < MinEnrollmentTokenValidMinutes or > MaxEnrollmentTokenValidMinutes)
        {
            return Fail<DeviceAgentEnrollmentTokenCreatedDto>(
                $"有效时间必须在 {MinEnrollmentTokenValidMinutes} 分钟到 7 天之间",
                DeviceAgentErrorCodes.InvalidRequest);
        }

        var note = request.Note?.Trim();
        if (note is { Length: > 200 })
        {
            return Fail<DeviceAgentEnrollmentTokenCreatedDto>("备注最多 200 个字", DeviceAgentErrorCodes.InvalidRequest);
        }

        var store = await db.Queryable<Store>().FirstAsync(item => !item.IsDeleted && item.StoreCode == storeCode);
        if (store is null)
        {
            return Fail<DeviceAgentEnrollmentTokenCreatedDto>($"没有门店 {storeCode}", DeviceAgentErrorCodes.StoreNotFound);
        }

        var now = UtcNow;
        var token = DeviceAgentCredentials.NewEnrollmentToken();
        var expiresAtUtc = now.AddMinutes(validMinutes);
        await db.Insertable(new DeviceAgentEnrollmentToken
        {
            TokenHash = MobileDeviceCredentialCodec.HashCredentialToHex(token),
            // 用门店档案里的写法，避免大小写不同造成同一家门店两种写法。
            StoreCode = store.StoreCode,
            ExpiresAtUtc = expiresAtUtc,
            Note = string.IsNullOrEmpty(note) ? null : note,
            CreatedAt = now,
            CreatedBy = operatorName,
        }).ExecuteCommandAsync();
        logger.LogInformation("{Operator} 为门店 {StoreCode} 生成了设备管家开通码", operatorName, store.StoreCode);
        // 二维码里的下载地址发的就是配置里这个管家安装包：没放包（或配置与文件对不上）就不给二维码。
        var qrPayload = agentArtifacts.Get() is null
            ? null
            : DeviceAgentProvisioning.BuildQrPayload(token, store.StoreCode);
        return ApiResponse<DeviceAgentEnrollmentTokenCreatedDto>.OK(
            new DeviceAgentEnrollmentTokenCreatedDto(
                DeviceAgentCredentials.FormatEnrollmentToken(token),
                store.StoreCode,
                AsUtc(expiresAtUtc),
                qrPayload));
    }

    public async Task<ApiResponse<DeviceAgentPolicyDto>> GetPolicyAsync() =>
        ApiResponse<DeviceAgentPolicyDto>.OK(await BuildPolicyDtoAsync(await LoadPolicyRowAsync()));

    public async Task<ApiResponse<DeviceAgentPolicyDto>> SavePolicyAsync(
        DeviceAgentSavePolicyRequest? request,
        string operatorName)
    {
        if (request?.Document is null)
        {
            return Fail<DeviceAgentPolicyDto>("缺少策略正文", DeviceAgentErrorCodes.InvalidRequest);
        }

        if (request.ExpectedPolicyVersion is not { } expectedVersion)
        {
            return Fail<DeviceAgentPolicyDto>(
                "缺少 expectedPolicyVersion，请刷新后重试",
                DeviceAgentErrorCodes.PolicyVersionRequired);
        }

        var (document, problem) = await NormalizeDocumentAsync(request.Document);
        if (document is null)
        {
            return Fail<DeviceAgentPolicyDto>(problem ?? "策略无效", DeviceAgentErrorCodes.PolicyInvalid);
        }

        var json = JsonSerializer.Serialize(document, DocumentJsonOptions);
        DeviceAgentPolicy? saved = null;
        ApiResponse<DeviceAgentPolicyDto>? mutationError = null;
        var transaction = await db.Ado.UseTranAsync(async () =>
        {
            // 与各 App 更新策略同一套写锁：跨实例的并发保存在重读和升版期间保持串行。
            await AppUpdatePolicyMutationLock.AcquireAsync(db, PolicyMutationLockResource);
            var existing = await LoadPolicyRowAsync();
            var actualVersion = existing?.PolicyVersion ?? 0;
            if (actualVersion != expectedVersion)
            {
                mutationError = Fail<DeviceAgentPolicyDto>(
                    "策略已被其他人修改，请刷新后重试",
                    DeviceAgentErrorCodes.PolicyVersionConflict);
                return;
            }

            var now = UtcNow;
            if (existing is null)
            {
                saved = new DeviceAgentPolicy
                {
                    PolicyVersion = 1,
                    DocumentJson = json,
                    CreatedAt = now,
                    CreatedBy = operatorName,
                    UpdatedAt = now,
                    UpdatedBy = operatorName,
                };
                await db.Insertable(saved).ExecuteCommandAsync();
                return;
            }

            if (string.Equals(existing.DocumentJson, json, StringComparison.Ordinal))
            {
                // 内容没变就不升版，免得所有平板白白重套一遍策略。
                saved = existing;
                return;
            }

            existing.PolicyVersion = actualVersion + 1;
            existing.DocumentJson = json;
            existing.UpdatedAt = now;
            existing.UpdatedBy = operatorName;
            await db.Updateable(existing)
                .UpdateColumns(item => new { item.PolicyVersion, item.DocumentJson, item.UpdatedAt, item.UpdatedBy })
                .ExecuteCommandAsync();
            saved = existing;
        });
        if (!transaction.IsSuccess)
        {
            logger.LogError(transaction.ErrorException, "设备管家策略保存失败");
            return Fail<DeviceAgentPolicyDto>("设备策略保存失败", DeviceAgentErrorCodes.PolicySaveFailed);
        }

        if (mutationError is not null)
        {
            return mutationError;
        }

        logger.LogInformation("{Operator} 保存了设备管家策略，版本 {PolicyVersion}", operatorName, saved!.PolicyVersion);
        return ApiResponse<DeviceAgentPolicyDto>.OK(await BuildPolicyDtoAsync(saved));
    }

    public async Task<ApiResponse<DeviceAgentDeviceDto>> RevokeDeviceAsync(string? deviceId, string operatorName)
    {
        var normalizedId = deviceId?.Trim().ToLowerInvariant();
        if (!DeviceAgentCredentials.IsDeviceIdShapeValid(normalizedId))
        {
            return Fail<DeviceAgentDeviceDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var device = await db.Queryable<DeviceAgentDevice>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceId == normalizedId);
        if (device is null)
        {
            return Fail<DeviceAgentDeviceDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        if (device.RevokedAtUtc is null)
        {
            var now = UtcNow;
            await db.Updateable<DeviceAgentDevice>()
                .SetColumns(item => new DeviceAgentDevice
                {
                    RevokedAtUtc = now,
                    RevokedBy = operatorName,
                    UpdatedAt = now,
                    UpdatedBy = operatorName,
                })
                .Where(item => item.Id == device.Id && item.RevokedAtUtc == null)
                .ExecuteCommandAsync();
            device = await db.Queryable<DeviceAgentDevice>().FirstAsync(item => item.Id == device.Id);
            logger.LogInformation("{Operator} 吊销了设备管家设备 {DeviceId}", operatorName, normalizedId);
        }

        return ApiResponse<DeviceAgentDeviceDto>.OK(await ToDtoAsync(device));
    }

    public async Task<ApiResponse<DeviceAgentDeviceDto>> RequestLockPasswordResetAsync(string? deviceId, string operatorName)
    {
        var normalizedId = deviceId?.Trim().ToLowerInvariant();
        if (!DeviceAgentCredentials.IsDeviceIdShapeValid(normalizedId))
        {
            return Fail<DeviceAgentDeviceDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var device = await db.Queryable<DeviceAgentDevice>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceId == normalizedId);
        if (device is null)
        {
            return Fail<DeviceAgentDeviceDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        if (device.RevokedAtUtc is not null)
        {
            // 吊销的平板取不到策略，指令永远到不了它手上。
            return Fail<DeviceAgentDeviceDto>("这台设备已被吊销，无法下达指令", DeviceAgentErrorCodes.DeviceRevoked);
        }

        if (await LoadOpenLostCaseAsync(device.Id) is not null)
        {
            // 重置会把丢失模式设的 PIN 清掉，等于把丢失的平板解了锁；要解除请走「已找回」，那条路会连案件一起结掉。
            return Fail<DeviceAgentDeviceDto>(
                "这台平板在丢失模式中，重置会清掉丢失 PIN；要解除请用「已找回」",
                DeviceAgentErrorCodes.LostModeActive);
        }

        if (!IsLockResetTokenActive(device.LastHeartbeatJson))
        {
            // 平板上没有生效的重置令牌时下了也白下：管家会直接回失败。在这里拦住，不留一条注定失败的记录。
            return Fail<DeviceAgentDeviceDto>(
                "这台平板现在不能远程重置：管家版本不支持，或重置令牌还没生效（要有人用现有密码解锁一次）",
                DeviceAgentErrorCodes.LockResetUnavailable);
        }

        var now = UtcNow;
        var alreadyWaiting = await db.Queryable<DeviceAgentCommand>()
            .AnyAsync(item => !item.IsDeleted
                && item.DeviceRowId == device.Id
                && item.CommandType == DeviceAgentCommandTypes.ResetLockPassword
                && item.Status == DeviceAgentCommandStatuses.Pending
                && item.ExpiresAtUtc > now);
        if (alreadyWaiting)
        {
            return Fail<DeviceAgentDeviceDto>("已经有一条重置指令在等这台平板执行", DeviceAgentErrorCodes.CommandPending);
        }

        var commandId = await db.Insertable(new DeviceAgentCommand
        {
            DeviceRowId = device.Id,
            DeviceId = device.DeviceId,
            StoreCode = device.StoreCode,
            CommandType = DeviceAgentCommandTypes.ResetLockPassword,
            Status = DeviceAgentCommandStatuses.Pending,
            RequestedBy = operatorName.Length <= 100 ? operatorName : operatorName[..100],
            RequestedAtUtc = now,
            ExpiresAtUtc = now.AddHours(LockResetCommandValidHours),
            CreatedAt = now,
            CreatedBy = operatorName,
        }).ExecuteReturnBigIdentityAsync();
        // 这条日志就是审计记录的一部分：谁、什么时候、对哪家店哪台平板下了清空密码的指令。
        logger.LogWarning(
            "{Operator} 对门店 {StoreCode} 的设备管家设备 {DeviceId} 下达了重置锁屏密码指令 {CommandId}",
            operatorName,
            device.StoreCode,
            device.DeviceId,
            commandId);
        return ApiResponse<DeviceAgentDeviceDto>.OK(await ToDtoAsync(device));
    }

    /// <summary>每台设备在给定类型里最近的一条指令。</summary>
    private async Task<Dictionary<Guid, DeviceAgentCommand>> LoadLatestCommandsAsync(List<Guid> deviceRowIds, string[] types)
    {
        if (deviceRowIds.Count == 0)
        {
            return new Dictionary<Guid, DeviceAgentCommand>();
        }

        var rows = await db.Queryable<DeviceAgentCommand>()
            .Where(item => !item.IsDeleted
                && types.Contains(item.CommandType)
                && deviceRowIds.Contains(item.DeviceRowId))
            .OrderBy(item => item.CommandId, OrderByType.Desc)
            .ToListAsync();
        return rows.GroupBy(item => item.DeviceRowId).ToDictionary(group => group.Key, group => group.First());
    }

    private async Task<DeviceAgentDeviceDto> ToDtoAsync(DeviceAgentDevice device)
    {
        var latestLockReset = await LoadLatestCommandsAsync([device.Id], [DeviceAgentCommandTypes.ResetLockPassword]);
        var latestFind = await LoadLatestCommandsAsync([device.Id], DeviceAgentCommandTypes.FindDevice);
        var latestPhoto = (await LoadLatestCommandsAsync([device.Id], [DeviceAgentCommandTypes.Photo])).GetValueOrDefault(device.Id);
        var photoCounts = latestPhoto is null
            ? new Dictionary<long, int>()
            : await LoadUploadedPhotoCountsAsync([latestPhoto.CommandId]);
        var batteryAlerts = await LoadOpenBatteryAlertsAsync(device.Id);
        var now = UtcNow;
        var batteryHealth = await LoadBatteryHealthAsync([device], now);
        var findDevice = await LoadFindDevicePolicyAsync();
        var dto = WithKioskOverride(
            ToDto(
                device,
                latestLockReset.GetValueOrDefault(device.Id),
                latestFind.GetValueOrDefault(device.Id),
                findDevice,
                now,
                batteryAlerts.GetValueOrDefault(device.Id),
                latestPhoto,
                latestPhoto is null ? 0 : photoCounts.GetValueOrDefault(latestPhoto.CommandId),
                batteryHealth.GetValueOrDefault(device.Id)),
            device,
            await LoadKioskPolicyAsync());
        return WithCashierRegister(
            WithLostCase(dto, device, findDevice, await LoadOpenLostCaseAsync(device.Id)),
            device,
            await LoadCashierRegisterAsync(device),
            now);
    }

    /// <summary>每条 photo 指令已经传上来几张（含后来删掉 / 过期的）。</summary>
    private async Task<Dictionary<long, int>> LoadUploadedPhotoCountsAsync(List<long> commandIds)
    {
        if (commandIds.Count == 0)
        {
            return new Dictionary<long, int>();
        }

        var rows = await db.Queryable<DeviceAgentPhoto>()
            .Where(item => !item.IsDeleted && commandIds.Contains(item.CommandId))
            .Select(item => item.CommandId)
            .ToListAsync();
        return rows.GroupBy(id => id).ToDictionary(group => group.Key, group => group.Count());
    }

    /// <summary>当前策略里的「查找设备」一节；还没存过策略、正文读不出来都按不启用。</summary>
    private async Task<DeviceAgentFindDevicePolicy?> LoadFindDevicePolicyAsync()
    {
        var row = await LoadPolicyRowAsync();
        return row is null ? null : ParseDocument(row.DocumentJson)?.FindDevice;
    }

    /// <summary>管家在最近一次心跳里带了位置一节：管家支持查找设备，并且在平板上已经打开。</summary>
    internal static bool IsFindDeviceReporting(JsonElement? heartbeat) =>
        heartbeat is { ValueKind: JsonValueKind.Object } root
        && root.TryGetProperty("location", out var location)
        && location.ValueKind == JsonValueKind.Object;

    // ---------------------------------------------------------------- 查找设备

    /// <summary>
    /// 下一条查找类指令（locate / ring / stop_ring）。要求：设备存在且没吊销、策略覆盖它、管家已开始上报位置。
    /// 同类指令还在等就不重复下（stop_ring 也一样）；下「停止响铃」时，还没送到平板的响铃指令直接撤回。
    /// 下完立即触发唤醒信号，挂着长轮询的平板几秒内就会来取。
    /// </summary>
    public async Task<ApiResponse<DeviceAgentDeviceDto>> RequestFindDeviceCommandAsync(
        string? deviceId,
        string commandType,
        string operatorName)
    {
        if (!DeviceAgentCommandTypes.FindDevice.Contains(commandType, StringComparer.Ordinal))
        {
            return Fail<DeviceAgentDeviceDto>("不支持的指令", DeviceAgentErrorCodes.InvalidRequest);
        }

        var normalizedId = deviceId?.Trim().ToLowerInvariant();
        if (!DeviceAgentCredentials.IsDeviceIdShapeValid(normalizedId))
        {
            return Fail<DeviceAgentDeviceDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var device = await db.Queryable<DeviceAgentDevice>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceId == normalizedId);
        if (device is null)
        {
            return Fail<DeviceAgentDeviceDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        if (device.RevokedAtUtc is not null)
        {
            return Fail<DeviceAgentDeviceDto>("这台设备已被吊销，无法下达指令", DeviceAgentErrorCodes.DeviceRevoked);
        }

        if (!IsFindDeviceInScope(await LoadFindDevicePolicyAsync(), device.StoreCode)
            || !IsFindDeviceReporting(ParseHeartbeat(device.LastHeartbeatJson)))
        {
            // 下了也白下：管家要么收不到（不在范围内），要么不认识（旧版）。在这里拦住，不留一条注定失败的记录。
            return Fail<DeviceAgentDeviceDto>(
                "这台平板现在不能查找：策略的「查找设备」没覆盖它，或者平板还没开始上报位置（管家版本太旧，或还没同步到新策略）",
                DeviceAgentErrorCodes.FindDeviceUnavailable);
        }

        var now = UtcNow;
        var alreadyWaiting = await db.Queryable<DeviceAgentCommand>()
            .AnyAsync(item => !item.IsDeleted
                && item.DeviceRowId == device.Id
                && item.CommandType == commandType
                && item.Status == DeviceAgentCommandStatuses.Pending
                && item.ExpiresAtUtc > now);
        if (alreadyWaiting)
        {
            return Fail<DeviceAgentDeviceDto>("已经有一条同样的指令在等这台平板执行", DeviceAgentErrorCodes.CommandPending);
        }

        if (commandType == DeviceAgentCommandTypes.StopRing)
        {
            // 还没被平板取走的响铃直接撤回；已经取走的只能靠 stop_ring 让平板停。
            await db.Updateable<DeviceAgentCommand>()
                .SetColumns(item => new DeviceAgentCommand
                {
                    Status = DeviceAgentCommandStatuses.Cancelled,
                    ResultDetail = "CANCELLED_BY_STOP_RING",
                    FinishedAtUtc = now,
                    UpdatedAt = now,
                    UpdatedBy = operatorName,
                })
                .Where(item => !item.IsDeleted
                    && item.DeviceRowId == device.Id
                    && item.CommandType == DeviceAgentCommandTypes.Ring
                    && item.Status == DeviceAgentCommandStatuses.Pending
                    && item.DeliveredAtUtc == null)
                .ExecuteCommandAsync();
        }

        var validFor = commandType == DeviceAgentCommandTypes.Locate ? LocateCommandValidFor : RingCommandValidFor;
        var commandId = await db.Insertable(new DeviceAgentCommand
        {
            DeviceRowId = device.Id,
            DeviceId = device.DeviceId,
            StoreCode = device.StoreCode,
            CommandType = commandType,
            Status = DeviceAgentCommandStatuses.Pending,
            RequestedBy = operatorName.Length <= 100 ? operatorName : operatorName[..100],
            RequestedAtUtc = now,
            ExpiresAtUtc = now.Add(validFor),
            CreatedAt = now,
            CreatedBy = operatorName,
        }).ExecuteReturnBigIdentityAsync();
        _commandSignal.Notify(device.Id);
        // 审计：谁、什么时候、对哪家店哪台平板下了定位 / 响铃。
        logger.LogWarning(
            "{Operator} 对门店 {StoreCode} 的设备管家设备 {DeviceId} 下达了查找指令 {CommandType}（{CommandId}）",
            operatorName,
            device.StoreCode,
            device.DeviceId,
            commandType,
            commandId);
        return ApiResponse<DeviceAgentDeviceDto>.OK(await ToDtoAsync(device));
    }

    /// <summary>一台平板最近几天的位置记录（新的在前）。吊销过的平板也能看（找丢失的平板时正需要）。</summary>
    public async Task<ApiResponse<DeviceAgentLocationHistoryDto>> GetLocationHistoryAsync(string? deviceId, int? days)
    {
        var range = days ?? DeviceAgentLocationRules.DefaultHistoryDays;
        if (range is < 1 or > DeviceAgentLocationRules.MaxHistoryDays)
        {
            return Fail<DeviceAgentLocationHistoryDto>(
                $"天数要在 1 到 {DeviceAgentLocationRules.MaxHistoryDays} 之间",
                DeviceAgentErrorCodes.InvalidRequest);
        }

        var normalizedId = deviceId?.Trim().ToLowerInvariant();
        if (!DeviceAgentCredentials.IsDeviceIdShapeValid(normalizedId))
        {
            return Fail<DeviceAgentLocationHistoryDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var device = await db.Queryable<DeviceAgentDevice>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceId == normalizedId);
        if (device is null)
        {
            return Fail<DeviceAgentLocationHistoryDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var since = UtcNow.AddDays(-range);
        var rows = await db.Queryable<DeviceAgentLocation>()
            .Where(item => !item.IsDeleted && item.DeviceRowId == device.Id && item.ReceivedAtUtc >= since)
            .OrderBy(item => item.ReceivedAtUtc, OrderByType.Desc)
            .OrderBy(item => item.Id, OrderByType.Desc)
            .Take(DeviceAgentLocationRules.MaxHistoryItems)
            .ToListAsync();
        return ApiResponse<DeviceAgentLocationHistoryDto>.OK(new DeviceAgentLocationHistoryDto
        {
            DeviceId = device.DeviceId,
            StoreCode = device.StoreCode,
            LastHeartbeatAtUtc = device.LastHeartbeatAtUtc is { } heartbeatAt ? AsUtc(heartbeatAt) : null,
            Items = rows.Select(ToLocationDto).ToList(),
        });
    }

    private static DeviceAgentLocationDto ToLocationDto(DeviceAgentLocation item) => new()
    {
        Id = item.Id,
        Reason = item.Reason,
        CapturedAtUtc = item.CapturedAtUtc is { } capturedAt ? AsUtc(capturedAt) : null,
        ReceivedAtUtc = AsUtc(item.ReceivedAtUtc),
        Latitude = item.Latitude,
        Longitude = item.Longitude,
        AccuracyMeters = item.AccuracyMeters,
        Provider = item.Provider,
        IsStale = item.IsStale,
        WifiSsid = item.WifiSsid,
        WifiBssid = item.WifiBssid,
        ClientIp = item.ClientIp,
        BatteryPercent = item.BatteryPercent,
        Charging = item.Charging,
        ErrorCode = item.ErrorCode,
    };

    /// <summary>管家在最近一次心跳里报告重置令牌已生效。旧版管家不报这一项，按不能重置处理。</summary>
    internal static bool IsLockResetTokenActive(string? heartbeatJson) =>
        ParseHeartbeat(heartbeatJson) is { ValueKind: JsonValueKind.Object } heartbeat
        && heartbeat.TryGetProperty("lockReset", out var lockReset)
        && lockReset.ValueKind == JsonValueKind.Object
        && lockReset.TryGetProperty("tokenActive", out var active)
        && active.ValueKind == JsonValueKind.True;

    /// <summary>
    /// 平板搬到别的门店时用：只改总部记录里的门店，凭据不变，平板不用恢复出厂、也不用重新登记。
    /// 按门店生效的策略（收银 App 试点版本、管家自升级的门店范围）从平板下一次同步起按新门店算。
    /// 管家本机存的门店号只用来在状态页上显示，不参与任何判断，所以不必通知平板。
    /// 收银 App 自己的门店绑定是另一回事，要在收银 App 里换绑。
    /// </summary>
    public async Task<ApiResponse<DeviceAgentDeviceDto>> ChangeDeviceStoreAsync(
        string? deviceId,
        DeviceAgentChangeStoreRequest? request,
        string operatorName)
    {
        var normalizedId = deviceId?.Trim().ToLowerInvariant();
        if (!DeviceAgentCredentials.IsDeviceIdShapeValid(normalizedId))
        {
            return Fail<DeviceAgentDeviceDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var requestedStore = request?.StoreCode?.Trim();
        if (string.IsNullOrEmpty(requestedStore))
        {
            return Fail<DeviceAgentDeviceDto>("请选择门店", DeviceAgentErrorCodes.InvalidRequest);
        }

        var device = await db.Queryable<DeviceAgentDevice>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceId == normalizedId);
        if (device is null)
        {
            return Fail<DeviceAgentDeviceDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        // 吊销后的平板已经连不上总部，改门店没有意义；要再用它就重新开通。
        if (device.RevokedAtUtc is not null)
        {
            return Fail<DeviceAgentDeviceDto>("这台平板已被吊销，不能改门店", DeviceAgentErrorCodes.DeviceRevoked);
        }

        // 门店号以门店表为准（大小写等写法统一成表里的），与生成开通码时一致。
        var store = await db.Queryable<Store>()
            .FirstAsync(item => !item.IsDeleted && item.StoreCode == requestedStore);
        if (store is null)
        {
            return Fail<DeviceAgentDeviceDto>("找不到这家门店", DeviceAgentErrorCodes.StoreNotFound);
        }

        if (string.Equals(device.StoreCode, store.StoreCode, StringComparison.Ordinal))
        {
            return ApiResponse<DeviceAgentDeviceDto>.OK(await ToDtoAsync(device));
        }

        var now = UtcNow;
        var previousStore = device.StoreCode;
        // 只写门店这一列（加上更新时间），并且要求这一刻仍未被吊销：同时有人点了吊销，以吊销为准。
        var affected = await db.Updateable<DeviceAgentDevice>()
            .SetColumns(item => new DeviceAgentDevice
            {
                StoreCode = store.StoreCode,
                UpdatedAt = now,
                UpdatedBy = operatorName,
            })
            .Where(item => item.Id == device.Id && item.RevokedAtUtc == null)
            .ExecuteCommandAsync();
        device = await db.Queryable<DeviceAgentDevice>().FirstAsync(item => item.Id == device.Id);
        if (affected == 0 && device.RevokedAtUtc is not null)
        {
            return Fail<DeviceAgentDeviceDto>("这台平板已被吊销，不能改门店", DeviceAgentErrorCodes.DeviceRevoked);
        }

        // 库里没有改门店的历史表：谁在什么时候从哪家改到哪家，只记在这条日志里。
        logger.LogInformation(
            "{Operator} 把设备管家设备 {DeviceId}（序列号 {SerialNumber}）从门店 {FromStore} 改到 {ToStore}",
            operatorName,
            normalizedId,
            device.SerialNumber,
            previousStore,
            device.StoreCode);
        return ApiResponse<DeviceAgentDeviceDto>.OK(await ToDtoAsync(device));
    }

    /// <summary>
    /// 锁机应答码：店员报平板上显示的口令，总部选动作后生成。不落库、不需要平板在线。
    /// 已吊销的平板照样能生成——吊销后那一行和 KeyHash 都还在，而吊销正是平板可能锁着又连不上总部的时候。
    /// </summary>
    public async Task<ApiResponse<DeviceAgentKioskUnlockCodeDto>> CreateKioskUnlockCodeAsync(
        string? deviceId,
        DeviceAgentKioskUnlockCodeRequest? request,
        string operatorName)
    {
        var normalizedId = deviceId?.Trim().ToLowerInvariant();
        if (!DeviceAgentCredentials.IsDeviceIdShapeValid(normalizedId))
        {
            return Fail<DeviceAgentKioskUnlockCodeDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var challenge = DeviceAgentKioskUnlock.NormalizeChallenge(request?.Challenge);
        if (challenge is null)
        {
            return Fail<DeviceAgentKioskUnlockCodeDto>(
                "口令应为平板上显示的 8 位字母和数字",
                DeviceAgentErrorCodes.InvalidRequest);
        }

        var action = request!.Action?.Trim();
        if (!DeviceAgentKioskUnlock.IsKnownAction(action))
        {
            return Fail<DeviceAgentKioskUnlockCodeDto>("不认识的解锁动作", DeviceAgentErrorCodes.InvalidRequest);
        }

        var device = await db.Queryable<DeviceAgentDevice>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceId == normalizedId);
        if (device is null)
        {
            return Fail<DeviceAgentKioskUnlockCodeDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        // KeyHash 由登记时写入，正常一定是 64 位小写十六进制；读不出来就生成不了，按这台设备不存在处理。
        if (!MobileDeviceCredentialCodec.TryParseVerifier(device.KeyHash, out var key))
        {
            logger.LogError("设备管家设备 {DeviceId} 的凭据哈希无法解析，生成不了锁机应答码", device.DeviceId);
            return Fail<DeviceAgentKioskUnlockCodeDto>("这台设备的凭据记录有问题，生成不了应答码", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var code = DeviceAgentKioskUnlock.ComputeCode(key, challenge, action!);
        // 这条日志就是审计记录：谁、什么时候、给哪家店哪台平板开了什么动作。关键：不记口令和应答码。
        logger.LogWarning(
            "{Operator} 为门店 {StoreCode} 的设备管家设备 {DeviceId} 生成了锁机应答码，动作 {Action}",
            operatorName,
            device.StoreCode,
            device.DeviceId,
            action);
        return ApiResponse<DeviceAgentKioskUnlockCodeDto>.OK(new DeviceAgentKioskUnlockCodeDto(code));
    }

    // ---------------------------------------------------------------- 内部

    private Task<DeviceAgentPolicy> LoadPolicyRowAsync() =>
        db.Queryable<DeviceAgentPolicy>()
            .FirstAsync(item => !item.IsDeleted && item.PolicyKey == DeviceAgentPolicy.DefaultPolicyKey);

    private static DeviceAgentPolicyDocument? ParseDocument(string json)
    {
        try
        {
            return JsonSerializer.Deserialize<DeviceAgentPolicyDocument>(json, DocumentJsonOptions);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>
    /// 这台平板该装哪一版收银 App。试点门店取试点版本与全局版本里较大的那个，
    /// 这样全局版本后来超过试点版本时，试点门店不会被忘在旧版上。
    /// </summary>
    internal DeviceAgentRustdeskArtifact? ResolveRustdeskArtifact(DeviceAgentRustdeskPolicy rustdesk, string storeCode) =>
        PickRustdeskArtifact(
            rustdesk,
            storeCode,
            rustdeskArtifacts.Get(),
            rustdesk.PilotStoreCodes.Count > 0 ? rustdeskArtifacts.GetPilot() : null);

    /// <summary>
    /// 这台平板该装哪个 RustDesk 包。试点门店只在试点包 versionCode 更高时才拿试点包：
    /// 正式包追上或超过试点包后，试点门店自动回到正式包，不会被忘在旧版上。
    /// 试点包未就绪时试点门店也退回正式包（策略仍完整；已装试点版的平板因不降级而保持原样）。
    /// </summary>
    internal static DeviceAgentRustdeskArtifact? PickRustdeskArtifact(
        DeviceAgentRustdeskPolicy rustdesk,
        string storeCode,
        DeviceAgentRustdeskArtifact? stable,
        DeviceAgentRustdeskArtifact? pilot)
    {
        var isPilotStore = rustdesk.PilotStoreCodes.Any(code => string.Equals(code, storeCode, StringComparison.OrdinalIgnoreCase));
        if (isPilotStore && pilot is not null && (stable is null || pilot.VersionCode > stable.VersionCode))
        {
            return pilot;
        }

        return stable;
    }

    internal static long? ResolveCashierVersion(DeviceAgentCashierPolicy cashier, string storeCode)
    {
        if (!cashier.Enabled)
        {
            return null;
        }

        var isPilotStore = cashier.PilotVersionCode is not null
            && cashier.PilotStoreCodes.Any(code => string.Equals(code, storeCode, StringComparison.OrdinalIgnoreCase));
        if (!isPilotStore)
        {
            return cashier.TargetVersionCode;
        }

        return Math.Max(cashier.PilotVersionCode!.Value, cashier.TargetVersionCode ?? 0);
    }

    /// <summary>
    /// 这台平板要不要升级管家自己。范围必须是明确选出来的：打开了「全部门店」，或门店在名单里；
    /// 名单留空不代表全部（管家不能降级，误清空名单不应该变成全量推送）。
    /// </summary>
    internal static bool IsAgentUpdateInScope(DeviceAgentSelfUpdatePolicy agent, string storeCode) =>
        agent.Enabled
        && (agent.AllStores
            || agent.StoreCodes.Any(code => string.Equals(code, storeCode, StringComparison.OrdinalIgnoreCase)));

    private sealed record CashierBuild(string Sha256, string Url);

    /// <summary>
    /// 按版本号在版本中心里找收银正式包。口径与 MobileAppBuildService 的公开安卓包筛选一致：
    /// 只认已完成、对象存储镜像成功、带合法 SHA-256 且大小在上限内的构建。
    /// </summary>
    private async Task<CashierBuild?> FindCashierBuildAsync(long versionCode)
    {
        var buildVersion = versionCode.ToString(CultureInfo.InvariantCulture);
        var candidates = await InstallableCashierBuilds()
            .Where(item => item.AppBuildVersion == buildVersion)
            .OrderByDescending(item => item.CompletedAt)
            .OrderByDescending(item => item.ReceivedAt)
            .Take(8)
            .ToListAsync();
        var build = candidates.FirstOrDefault(HasValidSha256);
        return build is null ? null : new CashierBuild(build.ArtifactSha256!.ToLowerInvariant(), build.CosArtifactUrl!);
    }

    /// <summary>能下发给平板的收银正式包。按版本号找包和给管理端列可选版本共用这一份筛选，两边口径不会走样。</summary>
    private ISugarQueryable<MobileAppBuild> InstallableCashierBuilds() =>
        db.Queryable<MobileAppBuild>()
            .Where(item =>
                !item.IsDeleted
                && item.AppKey == MobileAppKeys.PosIpad
                && item.Platform == "android"
                && item.Status == "finished"
                && item.BuildProfile == CashierBuildProfile
                && item.CosMirrorStatus == MobileAppBuildService.CosMirrorStatusSucceeded
                && !string.IsNullOrEmpty(item.CosArtifactUrl)
                && item.ArtifactSize != null
                && item.ArtifactSize > 0
                && item.ArtifactSize <= MobileAppBuildService.PublicAndroidArtifactMaxBytes
                && !string.IsNullOrEmpty(item.ArtifactSha256));

    private static bool HasValidSha256(MobileAppBuild build) =>
        build.ArtifactSha256 is { Length: 64 } sha && sha.All(Uri.IsHexDigit);

    /// <summary>
    /// 管理端策略页版本号下拉的选项：现在保存策略能通过校验的收银正式包，版本号从新到旧。
    /// 同一个版本号出过多次包时只列一条（取最新完成的那次）。只看最近的一批构建，够选即可。
    /// </summary>
    private async Task<List<DeviceAgentCashierBuildOption>> ListCashierBuildOptionsAsync()
    {
        var recent = await InstallableCashierBuilds()
            .OrderByDescending(item => item.CompletedAt)
            .OrderByDescending(item => item.ReceivedAt)
            .Take(MaxCashierBuildOptions * 4)
            .ToListAsync();
        return recent
            .Where(HasValidSha256)
            .Select(build => (
                Build: build,
                Code: long.TryParse(build.AppBuildVersion, NumberStyles.None, CultureInfo.InvariantCulture, out var code) ? code : 0))
            .Where(item => item.Code > 0)
            .GroupBy(item => item.Code)
            .Select(group => group.First())
            .OrderByDescending(item => item.Code)
            .Take(MaxCashierBuildOptions)
            .Select(item => new DeviceAgentCashierBuildOption
            {
                VersionCode = item.Code,
                AppVersion = string.IsNullOrWhiteSpace(item.Build.AppVersion) ? null : item.Build.AppVersion,
                CompletedAtUtc = item.Build.CompletedAt is { } completed ? AsUtc(completed) : null,
            })
            .ToList();
    }

    /// <summary>校验并规范化管理端提交的策略。返回 (null, 原因) 表示不接受。</summary>
    private async Task<(DeviceAgentPolicyDocument? Document, string? Problem)> NormalizeDocumentAsync(
        DeviceAgentPolicyDocument input)
    {
        var cashier = input.Cashier ?? new DeviceAgentCashierPolicy();
        var rustdesk = input.Rustdesk ?? new DeviceAgentRustdeskPolicy();
        var systemUpdate = input.SystemUpdate ?? new DeviceAgentSystemUpdatePolicy();
        var screen = input.Screen ?? new DeviceAgentScreenPolicy();

        var agent = input.Agent ?? new DeviceAgentSelfUpdatePolicy();
        var pilotStores = CleanStoreCodes(cashier.PilotStoreCodes);
        var rustdeskPilotStores = CleanStoreCodes(rustdesk.PilotStoreCodes);
        var agentStores = CleanStoreCodes(agent.StoreCodes);
        var permissions = (cashier.RuntimePermissions ?? [])
            .Select(name => name?.Trim() ?? string.Empty)
            .Where(name => name.Length > 0)
            .Distinct(StringComparer.Ordinal)
            .ToList();
        if (cashier.TargetVersionCode is < 1 || cashier.PilotVersionCode is < 1)
        {
            return (null, "收银 App 的版本号必须是正整数");
        }

        if ((cashier.PilotVersionCode is null) != (pilotStores.Count == 0))
        {
            return (null, "试点版本号和试点门店要么都填，要么都不填");
        }

        if (cashier.Enabled && cashier.TargetVersionCode is null && cashier.PilotVersionCode is null)
        {
            return (null, "启用收银 App 管理时必须指定目标版本号或试点版本号");
        }

        if (pilotStores.Count > MaxPilotStores)
        {
            return (null, $"试点门店最多 {MaxPilotStores} 家");
        }

        if (rustdeskPilotStores.Count > MaxPilotStores)
        {
            return (null, $"RustDesk 试点门店最多 {MaxPilotStores} 家");
        }

        if (agentStores.Count > MaxPilotStores)
        {
            return (null, $"设备管家升级范围最多 {MaxPilotStores} 家门店");
        }

        if (agent.Enabled && !agent.AllStores && agentStores.Count == 0)
        {
            return (null, "启用设备管家自升级时要选门店，或明确选择全部门店");
        }

        if (permissions.Count > MaxRuntimePermissions)
        {
            return (null, $"运行时权限最多 {MaxRuntimePermissions} 条");
        }

        var badPermission = permissions.FirstOrDefault(name => !RuntimePermissionPattern().IsMatch(name));
        if (badPermission is not null)
        {
            return (null, $"权限名 {badPermission} 无效");
        }

        string? missingStore;
        (pilotStores, missingStore) = await CanonicalizeStoreCodesAsync(pilotStores);
        if (missingStore is null)
        {
            (agentStores, missingStore) = await CanonicalizeStoreCodesAsync(agentStores);
        }

        if (missingStore is null)
        {
            (rustdeskPilotStores, missingStore) = await CanonicalizeStoreCodesAsync(rustdeskPilotStores);
        }

        if (missingStore is not null)
        {
            return (null, $"没有门店 {missingStore}");
        }

        // 钉的版本必须真的在版本中心里，否则保存下去所有平板都取不到策略。
        foreach (var versionCode in new[] { cashier.TargetVersionCode, cashier.PilotVersionCode })
        {
            if (versionCode is { } code && await FindCashierBuildAsync(code) is null)
            {
                return (null, $"版本中心里没有 versionCode {code} 的收银正式包");
            }
        }

        if (rustdesk.Enabled && rustdeskArtifacts.Get() is null)
        {
            return (null, "服务器上的公司版 RustDesk 安装包未就绪，不能启用");
        }

        if (rustdesk.Enabled && rustdeskPilotStores.Count > 0 && rustdeskArtifacts.GetPilot() is null)
        {
            return (null, "服务器上的公司版 RustDesk 试点安装包未就绪，不能设置试点门店");
        }

        if (agent.Enabled && agentArtifacts.Get() is null)
        {
            return (null, "服务器上的设备管家安装包未就绪，不能启用管家自升级");
        }

        var type = (systemUpdate.Type ?? string.Empty).Trim().ToLowerInvariant();
        if (type.Length == 0)
        {
            type = "none";
        }

        if (!SystemUpdateTypes.Contains(type))
        {
            return (null, $"不认识的系统更新方式 {systemUpdate.Type}");
        }

        int? startMinutes = null;
        int? endMinutes = null;
        if (type == "windowed")
        {
            if (systemUpdate.StartMinutes is not (>= 0 and < MinutesPerDay)
                || systemUpdate.EndMinutes is not (>= 0 and < MinutesPerDay)
                || systemUpdate.StartMinutes == systemUpdate.EndMinutes)
            {
                return (null, "系统更新时间窗无效");
            }

            startMinutes = systemUpdate.StartMinutes;
            endMinutes = systemUpdate.EndMinutes;
        }

        // 收银 App 与 RustDesk 的升级时间段：关着就不保留起止时间，开着就必须是管家认得的有效时间段。
        var (upgradeWindow, windowProblem) = NormalizeUpgradeWindow(cashier.UpgradeWindow, "收银 App");
        if (upgradeWindow is null)
        {
            return (null, windowProblem);
        }

        var (rustdeskWindow, rustdeskWindowProblem) = NormalizeUpgradeWindow(rustdesk.UpgradeWindow, "RustDesk");
        if (rustdeskWindow is null)
        {
            return (null, rustdeskWindowProblem);
        }

        var restrictions = (input.Restrictions ?? [])
            .Select(name => name?.Trim() ?? string.Empty)
            .Where(name => name.Length > 0)
            .Distinct(StringComparer.Ordinal)
            .ToList();
        var badRestriction = restrictions.FirstOrDefault(name => !SupportedRestrictions.Contains(name));
        if (badRestriction is not null)
        {
            return (null, $"不支持的限制 {badRestriction}");
        }

        var (kiosk, kioskProblem) = await NormalizeKioskAsync(input.Kiosk, cashier.Enabled, restrictions);
        if (kiosk is null)
        {
            return (null, kioskProblem);
        }

        // 查找设备：范围规则与管家自升级一致——启用时必须选门店，或明确勾「全部门店」，防止一保存就全网开始上报位置。
        var findDevice = input.FindDevice ?? new DeviceAgentFindDevicePolicy();
        var findDeviceStores = CleanStoreCodes(findDevice.StoreCodes);
        if (findDeviceStores.Count > MaxPilotStores)
        {
            return (null, $"查找设备范围最多 {MaxPilotStores} 家门店");
        }

        if (findDevice.Enabled && !findDevice.AllStores && findDeviceStores.Count == 0)
        {
            return (null, "启用查找设备时要选门店，或明确选择全部门店");
        }

        (findDeviceStores, missingStore) = await CanonicalizeStoreCodesAsync(findDeviceStores);
        if (missingStore is not null)
        {
            return (null, $"没有门店 {missingStore}");
        }

        // 远程拍照（查找设备的子开关）：范围写法同上；启用拍照要求查找设备也启用，否则平板根本不会收到 photo 指令。
        var photo = findDevice.Photo ?? new DeviceAgentFindDevicePhotoPolicy();
        var photoStores = CleanStoreCodes(photo.StoreCodes);
        if (photoStores.Count > MaxPilotStores)
        {
            return (null, $"远程拍照范围最多 {MaxPilotStores} 家门店");
        }

        if (photo.Enabled && !findDevice.Enabled)
        {
            return (null, "启用远程拍照前要先启用查找设备");
        }

        if (photo.Enabled && !photo.AllStores && photoStores.Count == 0)
        {
            return (null, "启用远程拍照时要选门店，或明确选择全部门店");
        }

        (photoStores, missingStore) = await CanonicalizeStoreCodesAsync(photoStores);
        if (missingStore is not null)
        {
            return (null, $"没有门店 {missingStore}");
        }

        // 丢失提示：提交里没有这一节的是还不认识它的旧网页、旧员工 App，沿用库里的，不能把总部填好的电话和文字清掉。
        // 保存时会核对版本号，这里读到的和马上要覆盖的是同一版。
        var (lostNotice, lostNoticeError) = DeviceAgentLostNoticeRules.Normalize(
            findDevice.LostNotice ?? (await LoadFindDevicePolicyAsync())?.LostNotice);
        if (lostNotice is null)
        {
            return (null, lostNoticeError);
        }

        // 电池监控：整段写成 null 按默认值（与旧正文没有这一节一致）；0 表示只在同步时采。
        // 第 2 期起还校验提醒开关与判定阈值（见 DeviceAgentBatteryPolicyRules）。
        var (battery, batteryError) = DeviceAgentBatteryPolicyRules.Normalize(input.Battery);
        if (battery is null)
        {
            return (null, batteryError);
        }

        return (
            new DeviceAgentPolicyDocument
            {
                Cashier = new DeviceAgentCashierPolicy
                {
                    Enabled = cashier.Enabled,
                    TargetVersionCode = cashier.TargetVersionCode,
                    PilotVersionCode = cashier.PilotVersionCode,
                    PilotStoreCodes = pilotStores,
                    BlockUninstall = cashier.BlockUninstall,
                    RuntimePermissions = permissions,
                    UpgradeWindow = upgradeWindow,
                },
                Rustdesk = new DeviceAgentRustdeskPolicy
                {
                    Enabled = rustdesk.Enabled,
                    BlockUninstall = rustdesk.BlockUninstall,
                    ReinstallIfForeignInstaller = rustdesk.ReinstallIfForeignInstaller,
                    PilotStoreCodes = rustdeskPilotStores,
                    UpgradeWindow = rustdeskWindow,
                },
                Agent = new DeviceAgentSelfUpdatePolicy
                {
                    Enabled = agent.Enabled,
                    AllStores = agent.AllStores,
                    StoreCodes = agentStores,
                },
                SystemUpdate = new DeviceAgentSystemUpdatePolicy
                {
                    Type = type,
                    StartMinutes = startMinutes,
                    EndMinutes = endMinutes,
                },
                Restrictions = restrictions,
                Screen = new DeviceAgentScreenPolicy
                {
                    KeyguardDisabled = screen.KeyguardDisabled,
                    StayOnWhilePluggedIn = screen.StayOnWhilePluggedIn,
                },
                Kiosk = kiosk,
                FindDevice = new DeviceAgentFindDevicePolicy
                {
                    Enabled = findDevice.Enabled,
                    AllStores = findDevice.AllStores,
                    StoreCodes = findDeviceStores,
                    Photo = new DeviceAgentFindDevicePhotoPolicy
                    {
                        Enabled = photo.Enabled,
                        AllStores = photo.AllStores,
                        StoreCodes = photoStores,
                        NoticeAfterCapture = photo.NoticeAfterCapture,
                    },
                    LostNotice = lostNotice,
                },
                Battery = battery,
            },
            null);
    }

    /// <summary>
    /// 锁机的保存校验（方案「策略字段」第 1–13 条）。不启用时各字段照样校验、原样保留，只是不下发；
    /// 「启用」才有的要求（选范围、收银 App 管理已启用、必选的限制项）只在启用时检查。
    /// 提交时整段写成 null 按默认值（不启用）处理，与旧策略正文没有这一节一致。
    /// </summary>
    private async Task<(DeviceAgentKioskPolicy? Kiosk, string? Problem)> NormalizeKioskAsync(
        DeviceAgentKioskPolicy? input,
        bool cashierEnabled,
        List<string> restrictions)
    {
        var kiosk = input ?? new DeviceAgentKioskPolicy();
        var browser = kiosk.Browser ?? new DeviceAgentKioskBrowserPolicy();
        var storeCodes = CleanStoreCodes(kiosk.StoreCodes);

        // 2：门店数上限与其它范围一致。
        // 1（12-06 设备级锁机起放开）：打开总开关时门店名单可以留空——留空仍然不代表全部门店，
        // 而是「没有门店按门店锁，只锁设成强制锁机的平板」，用来单独锁一两台测试机。
        if (storeCodes.Count > MaxPilotStores)
        {
            return (null, $"锁机范围最多 {MaxPilotStores} 家门店");
        }

        // 3：锁机之后只有管家能装收银 App。
        if (kiosk.Enabled && !cashierEnabled)
        {
            return (null, "启用锁机前要先启用收银 App 管理（锁机后只有管家能装收银 App）");
        }

        // 5：只认 full / none。没选的 shortcuts（只给 Wi-Fi、蓝牙入口）第一版管家不认识，保存了也不生效，直接拒收。
        var settingsAccess = (kiosk.SettingsAccess ?? string.Empty).Trim().ToLowerInvariant();
        if (settingsAccess.Length == 0)
        {
            settingsAccess = DeviceAgentKioskValues.SettingsFull;
        }

        if (!DeviceAgentKioskValues.SettingsAccessValues.Contains(settingsAccess))
        {
            return (null, $"不支持的系统设置放行方式 {kiosk.SettingsAccess}（只能是 full 或 none）");
        }

        // 4：安全模式下第三方应用（包括管家）都不运行，等于后门；整包放行设置时设置里能恢复出厂。
        if (kiosk.Enabled && !restrictions.Contains("no_safe_boot"))
        {
            return (null, "启用锁机时必须勾选「禁止进入安全模式」");
        }

        if (kiosk.Enabled
            && settingsAccess == DeviceAgentKioskValues.SettingsFull
            && !restrictions.Contains("no_factory_reset"))
        {
            return (null, "锁机整包放行系统设置时必须勾选「禁止在设置里恢复出厂」");
        }

        // 6：系统界面只认固定取值；最近任务、通知要配主屏键（系统接口的要求），放行设置也要主屏键（否则回不到桌面页）。
        var systemUi = (kiosk.SystemUi ?? [])
            .Select(name => name?.Trim() ?? string.Empty)
            .Where(name => name.Length > 0)
            .Distinct(StringComparer.Ordinal)
            .ToList();
        var badSystemUi = systemUi.FirstOrDefault(name => !DeviceAgentKioskValues.SystemUiValues.Contains(name, StringComparer.Ordinal));
        if (badSystemUi is not null)
        {
            return (null, $"不认识的系统界面 {badSystemUi}");
        }

        var hasHome = systemUi.Contains("home");
        if (!hasHome && (systemUi.Contains("overview") || systemUi.Contains("notifications")))
        {
            return (null, "保留「最近任务」或「通知」时必须同时保留主屏键");
        }

        if (!hasHome && settingsAccess != DeviceAgentKioskValues.SettingsNone)
        {
            return (null, "放行系统设置时必须保留主屏键，否则店员回不到桌面页");
        }

        // 7
        if (kiosk.EnrollGraceMinutes is < 0 or > MaxKioskEnrollGraceMinutes)
        {
            return (null, $"新登记后开始锁机的宽限时间要在 0 到 {MaxKioskEnrollGraceMinutes} 分钟之间");
        }

        // 8：额外放行只进名单。系统设置走 settingsAccess；应用商店、系统安装器不能常驻放行。
        var extraPackages = CleanList(kiosk.ExtraPackages);
        if (extraPackages.Count > MaxKioskExtraPackages)
        {
            return (null, $"额外放行的包最多 {MaxKioskExtraPackages} 个");
        }

        foreach (var name in extraPackages)
        {
            if (DescribeForbiddenPackage(name, allowSettingsAndDenied: false) is { } problem)
            {
                return (null, $"额外放行的包 {name} {problem}");
            }
        }

        // 9：维护名单可以放应用商店、系统安装器（Play 保护机制的弹框预计归它们）。
        var maintenancePackages = CleanList(kiosk.MaintenancePackages);
        if (maintenancePackages.Count > MaxKioskMaintenancePackages)
        {
            return (null, $"维护模式放行的包最多 {MaxKioskMaintenancePackages} 个");
        }

        foreach (var name in maintenancePackages)
        {
            if (DescribeForbiddenPackage(name, allowSettingsAndDenied: true) is { } problem)
            {
                return (null, $"维护模式放行的包 {name} {problem}");
            }
        }

        // 11
        var browserPackage = (browser.PackageName ?? string.Empty).Trim();
        if (DescribeForbiddenPackage(browserPackage, allowSettingsAndDenied: false) is { } browserProblem)
        {
            return (null, $"浏览器包名 {browserPackage} {browserProblem}");
        }

        // 12
        var startUrl = (browser.StartUrl ?? string.Empty).Trim();
        if (startUrl.Length > 0 && !IsValidStartUrl(startUrl))
        {
            return (null, $"浏览器起始网址要么空着，要么是 https:// 或 http:// 开头的完整网址（最长 {MaxKioskStartUrlLength} 个字符）");
        }

        // 13：网站名单只有 Chrome 自己执行；别的浏览器填了也限制不住，直接拒绝，免得总部以为限制住了。
        var allowedUrls = CleanList(browser.AllowedUrls);
        if (allowedUrls.Count > MaxKioskAllowedUrls)
        {
            return (null, $"只允许访问的网站最多 {MaxKioskAllowedUrls} 条");
        }

        if (allowedUrls.FirstOrDefault(url => url.Length > MaxKioskAllowedUrlLength) is { } tooLong)
        {
            return (null, $"网站 {tooLong[..40]}… 太长（每条最多 {MaxKioskAllowedUrlLength} 个字符）");
        }

        if (allowedUrls.Count > 0
            && !string.Equals(browserPackage, DeviceAgentKioskValues.ChromePackage, StringComparison.Ordinal))
        {
            return (null, $"填了只允许访问的网站时浏览器必须是 Chrome（{DeviceAgentKioskValues.ChromePackage}），别的浏览器不认这份限制");
        }

        (storeCodes, var missingStore) = await CanonicalizeStoreCodesAsync(storeCodes);
        if (missingStore is not null)
        {
            return (null, $"没有门店 {missingStore}");
        }

        return (
            new DeviceAgentKioskPolicy
            {
                Enabled = kiosk.Enabled,
                AllStores = kiosk.AllStores,
                StoreCodes = storeCodes,
                SettingsAccess = settingsAccess,
                // 按固定顺序保存，同样的勾选不会因为顺序不同而升版。
                SystemUi = DeviceAgentKioskValues.SystemUiValues.Where(systemUi.Contains).ToList(),
                AutoLaunchCashier = kiosk.AutoLaunchCashier,
                EnrollGraceMinutes = kiosk.EnrollGraceMinutes,
                BlockDebugging = kiosk.BlockDebugging,
                Browser = new DeviceAgentKioskBrowserPolicy
                {
                    Enabled = browser.Enabled,
                    PackageName = browserPackage,
                    StartUrl = startUrl,
                    AllowedUrls = allowedUrls,
                },
                ExtraPackages = extraPackages,
                MaintenancePackages = maintenancePackages,
            },
            null);
    }

    private static List<string> CleanList(List<string>? values) =>
        (values ?? [])
            .Select(value => value?.Trim() ?? string.Empty)
            .Where(value => value.Length > 0)
            .Distinct(StringComparer.Ordinal)
            .ToList();

    /// <summary>
    /// 包名哪里不行；可以返回 null。形状按安卓规则；三个受管包由管家自己加，任何名单都不许出现。
    /// allowSettingsAndDenied 为假时（常驻放行、浏览器）另外不许系统设置和拒绝名单里的应用商店、系统安装器。
    /// </summary>
    internal static string? DescribeForbiddenPackage(string name, bool allowSettingsAndDenied)
    {
        if (name.Length is 0 or > MaxPackageNameLength || !PackageNamePattern().IsMatch(name))
        {
            return "不是合法的安卓包名";
        }

        if (DeviceAgentKioskValues.ManagedPackages.Contains(name, StringComparer.Ordinal))
        {
            return "是管家自己管的包，不用也不能写在这里";
        }

        if (allowSettingsAndDenied)
        {
            return null;
        }

        if (string.Equals(name, DeviceAgentKioskValues.SettingsPackage, StringComparison.Ordinal))
        {
            return "是系统设置，要放行请把「系统设置」选成完整的系统设置";
        }

        return DeviceAgentKioskValues.DeniedPackages.Contains(name, StringComparer.Ordinal)
            ? "是应用商店或系统安装器，不能常驻放行（需要时放进维护模式名单）"
            : null;
    }

    /// <summary>https:// 或 http:// 开头、带主机名的完整网址，不含空白，最长 2048 个字符。</summary>
    internal static bool IsValidStartUrl(string url) =>
        url.Length <= MaxKioskStartUrlLength
        && (url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
            || url.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
        && !url.Any(char.IsWhiteSpace)
        && !url.Any(char.IsControl)
        && Uri.TryCreate(url, UriKind.Absolute, out var uri)
        && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp)
        && uri.Host.Length > 0;

    /// <summary>校验并整理一个升级时间段；返回 null 时第二项是给总部看的原因。</summary>
    private static (DeviceAgentUpgradeWindowPolicy? Window, string? Problem) NormalizeUpgradeWindow(
        DeviceAgentUpgradeWindowPolicy? input,
        string appLabel)
    {
        var window = input ?? new DeviceAgentUpgradeWindowPolicy();
        if (!window.Enabled)
        {
            return (new DeviceAgentUpgradeWindowPolicy(), null);
        }

        if (window.StartMinutes is not (>= 0 and < MinutesPerDay)
            || window.EndMinutes is not (>= 0 and < MinutesPerDay)
            || window.StartMinutes == window.EndMinutes)
        {
            return (null, $"{appLabel} 升级时间段无效");
        }

        if (UpgradeWindowLength(window.StartMinutes.Value, window.EndMinutes.Value) < MinUpgradeWindowMinutes)
        {
            return (null, $"{appLabel} 升级时间段至少 {MinUpgradeWindowMinutes} 分钟");
        }

        return (new DeviceAgentUpgradeWindowPolicy { Enabled = true, StartMinutes = window.StartMinutes, EndMinutes = window.EndMinutes }, null);
    }

    /// <summary>时间段有多少分钟；结束早于开始表示跨午夜。</summary>
    internal static int UpgradeWindowLength(int startMinutes, int endMinutes) =>
        (endMinutes - startMinutes + MinutesPerDay) % MinutesPerDay;

    /// <summary>
    /// 库里的时间段转成下发给管家的形状。没启用、或正文里的值不完整（旧正文、手改过的正文）时不下发，
    /// 即不限制；保存时已经校验过，正常不会走到「不完整」这一支。
    /// </summary>
    internal static DeviceAgentWireUpgradeWindow? ToWireUpgradeWindow(DeviceAgentUpgradeWindowPolicy? window) =>
        window is { Enabled: true, StartMinutes: { } start, EndMinutes: { } end }
            ? new DeviceAgentWireUpgradeWindow(start, end)
            : null;

    private static List<string> CleanStoreCodes(List<string>? codes) =>
        (codes ?? [])
            .Select(code => code?.Trim() ?? string.Empty)
            .Where(code => code.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

    /// <summary>核对门店都存在，并换成门店档案里的写法。有不存在的门店时第二项是它的门店号。</summary>
    private async Task<(List<string> Codes, string? Missing)> CanonicalizeStoreCodesAsync(List<string> codes)
    {
        if (codes.Count == 0)
        {
            return (codes, null);
        }

        var known = await db.Queryable<Store>()
            .Where(item => !item.IsDeleted && codes.Contains(item.StoreCode))
            .Select(item => item.StoreCode)
            .ToListAsync();
        var missing = codes.FirstOrDefault(code => !known.Contains(code, StringComparer.OrdinalIgnoreCase));
        if (missing is not null)
        {
            return (codes, missing);
        }

        return (
            codes
                .Select(code => known.First(item => string.Equals(item, code, StringComparison.OrdinalIgnoreCase)))
                .ToList(),
            null);
    }

    private async Task<DeviceAgentPolicyDto> BuildPolicyDtoAsync(DeviceAgentPolicy? row)
    {
        var availableAgentVersionCode = agentArtifacts.Get()?.VersionCode;
        var availableRustdeskVersionCode = rustdeskArtifacts.Get()?.VersionCode;
        var availableRustdeskPilotVersionCode = rustdeskArtifacts.GetPilot()?.VersionCode;
        var availableCashierBuilds = await ListCashierBuildOptionsAsync();
        if (row is null)
        {
            return new DeviceAgentPolicyDto
            {
                AvailableAgentVersionCode = availableAgentVersionCode,
                AvailableRustdeskVersionCode = availableRustdeskVersionCode,
                AvailableRustdeskPilotVersionCode = availableRustdeskPilotVersionCode,
                AvailableCashierBuilds = availableCashierBuilds,
            };
        }

        var document = ParseDocument(row.DocumentJson);
        var problems = new List<string>();
        if (document is null)
        {
            problems.Add("策略正文无法解析，请重新保存");
        }
        else
        {
            if (document.Cashier.Enabled)
            {
                foreach (var versionCode in new[] { document.Cashier.TargetVersionCode, document.Cashier.PilotVersionCode })
                {
                    if (versionCode is { } code && await FindCashierBuildAsync(code) is null)
                    {
                        problems.Add($"版本中心里没有 versionCode {code} 的收银正式包");
                    }
                }
            }

            if (document.Rustdesk.Enabled && availableRustdeskVersionCode is null)
            {
                problems.Add("服务器上的公司版 RustDesk 安装包未就绪");
            }

            if (document.Rustdesk.Enabled && document.Rustdesk.PilotStoreCodes.Count > 0)
            {
                if (availableRustdeskPilotVersionCode is null)
                {
                    problems.Add("服务器上的公司版 RustDesk 试点安装包未就绪，试点门店暂时装正式包");
                }
                else if (availableRustdeskVersionCode is { } stableCode && availableRustdeskPilotVersionCode <= stableCode)
                {
                    problems.Add("RustDesk 试点安装包不比正式包新，试点门店装的是正式包");
                }
            }

            if (document.Agent.Enabled && availableAgentVersionCode is null)
            {
                problems.Add("服务器上的设备管家安装包未就绪");
            }

            // 旧正文里电池一节（或其中的提醒开关、阈值）没有或写成 null：按默认值补齐后返回，网页总能拿到完整的一节。
            document.Battery = DeviceAgentBatteryPolicyRules.OrDefault(document.Battery);

            // 丢失提示同理：旧正文没有这一节时补成默认文字。
            document.FindDevice ??= new DeviceAgentFindDevicePolicy();
            document.FindDevice.LostNotice = DeviceAgentLostNoticeRules.OrDefault(document.FindDevice.LostNotice);
        }

        return new DeviceAgentPolicyDto
        {
            PolicyVersion = row.PolicyVersion,
            Document = document ?? new DeviceAgentPolicyDocument(),
            UpdatedAtUtc = AsUtc(row.UpdatedAt ?? row.CreatedAt),
            UpdatedBy = row.UpdatedBy ?? row.CreatedBy,
            Problems = problems,
            AvailableAgentVersionCode = availableAgentVersionCode,
            AvailableRustdeskVersionCode = availableRustdeskVersionCode,
            AvailableRustdeskPilotVersionCode = availableRustdeskPilotVersionCode,
            AvailableCashierBuilds = availableCashierBuilds,
        };
    }

    /// <summary>
    /// 把管家上报的现状抄到设备行上（登记请求里的 device 与心跳同形）。
    /// 上报内容来自平板，一律按不可信输入处理：类型不对就跳过、字符串截断到列宽；没带的字段保留原值。
    /// </summary>
    internal static void ApplySnapshot(DeviceAgentDevice device, JsonElement snapshot)
    {
        if (snapshot.ValueKind != JsonValueKind.Object)
        {
            return;
        }

        device.SerialNumber = ReadString(snapshot, "serialNumber", 80) ?? device.SerialNumber;
        device.Manufacturer = ReadString(snapshot, "manufacturer", 80) ?? device.Manufacturer;
        device.Model = ReadString(snapshot, "model", 80) ?? device.Model;
        device.AndroidRelease = ReadString(snapshot, "androidRelease", 40) ?? device.AndroidRelease;
        device.SecurityPatch = ReadString(snapshot, "securityPatch", 40) ?? device.SecurityPatch;
        device.AgentVersionName = ReadString(snapshot, "agentVersionName", 40) ?? device.AgentVersionName;
        device.AgentVersionCode = ReadLong(snapshot, "agentVersionCode") ?? device.AgentVersionCode;
        device.AppliedPolicyVersion = ReadLong(snapshot, "appliedPolicyVersion") ?? device.AppliedPolicyVersion;
        if (ReadLong(snapshot, "sdkInt") is long sdkInt and >= 0 and <= int.MaxValue)
        {
            device.SdkInt = (int)sdkInt;
        }

        if (snapshot.TryGetProperty("isDeviceOwner", out var owner)
            && owner.ValueKind is JsonValueKind.True or JsonValueKind.False)
        {
            device.IsDeviceOwner = owner.GetBoolean();
        }
    }

    private static string? ReadString(JsonElement source, string name, int maxLength)
    {
        if (!source.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.String)
        {
            return null;
        }

        var text = value.GetString()?.Trim();
        if (string.IsNullOrEmpty(text))
        {
            return null;
        }

        return text.Length <= maxLength ? text : text[..maxLength];
    }

    private static long? ReadLong(JsonElement source, string name) =>
        source.TryGetProperty(name, out var value)
        && value.ValueKind == JsonValueKind.Number
        && value.TryGetInt64(out var number)
            ? number
            : null;

    internal sealed record KioskStatus(string State, string? AttentionReason);

    /// <summary>
    /// 从最近一次心跳读锁机状态。心跳来自平板，宽松解析：没有 kiosk、不是对象、state 不认识，都当没有（返回 null）。
    /// 「需处理」按方案的 state 表：SUSPENDED / SELF_RELEASED / BLOCKED / FAILED 本身就要处理；
    /// PENDING_HOME 从 lastChange.atMs 起超过 24 小时才算；MAINTENANCE 过了 maintenanceUntilMs 还是这个状态才算；
    /// 锁着（LOCKED / MAINTENANCE）时 rustdeskAccessibilityOn 明确为 false 也算（远程协助只能看、不能点）。
    /// 时间拿不到（没报或类型不对）就不判超时，等下一次心跳。
    /// </summary>
    internal static KioskStatus? ReadKioskStatus(JsonElement? heartbeat, DateTime now)
    {
        if (heartbeat is not { ValueKind: JsonValueKind.Object } root
            || !root.TryGetProperty("kiosk", out var kiosk)
            || kiosk.ValueKind != JsonValueKind.Object
            || ReadString(kiosk, "state", 20) is not { } state
            || !DeviceAgentKioskValues.States.Contains(state, StringComparer.Ordinal))
        {
            return null;
        }

        var nowMs = new DateTimeOffset(AsUtc(now)).ToUnixTimeMilliseconds();
        string? reason = state switch
        {
            "SUSPENDED" or "SELF_RELEASED" or "BLOCKED" or "FAILED" => "STATE",
            "PENDING_HOME" when kiosk.TryGetProperty("lastChange", out var lastChange)
                && lastChange.ValueKind == JsonValueKind.Object
                && ReadLong(lastChange, "atMs") is long changedAtMs and > 0
                && nowMs - changedAtMs > (long)KioskPendingHomeAttentionAfter.TotalMilliseconds => "PENDING_TOO_LONG",
            "MAINTENANCE" when ReadLong(kiosk, "maintenanceUntilMs") is long untilMs and > 0
                && untilMs < nowMs => "MAINTENANCE_EXPIRED",
            _ => null,
        };
        if (reason is null
            && state is ("LOCKED" or "MAINTENANCE")
            && kiosk.TryGetProperty("rustdeskAccessibilityOn", out var accessibility)
            && accessibility.ValueKind == JsonValueKind.False)
        {
            reason = "RUSTDESK_ACCESSIBILITY_OFF";
        }

        return new KioskStatus(state, reason);
    }

    private static DeviceAgentDeviceDto ToDto(
        DeviceAgentDevice device,
        DeviceAgentCommand? latestLockReset,
        DeviceAgentCommand? latestFind,
        DeviceAgentFindDevicePolicy? findDevice,
        DateTime now,
        List<DeviceAgentBatteryAlertDto>? batteryAlerts = null,
        DeviceAgentCommand? latestPhoto = null,
        int latestPhotoUploadedCount = 0,
        DeviceAgentBatteryHealthDto? batteryHealth = null)
    {
        var heartbeat = ParseHeartbeat(device.LastHeartbeatJson);
        var kiosk = ReadKioskStatus(heartbeat, now);
        var findDeviceInScope = IsFindDeviceInScope(findDevice, device.StoreCode);
        var findDeviceReporting = IsFindDeviceReporting(heartbeat);
        var photoUnavailable = DeviceAgentPhotoRules.UnavailableReason(device, findDevice, heartbeat);
        return new()
        {
            PhotoInScope = DeviceAgentPhotoRules.IsPhotoInScope(findDevice, device.StoreCode),
            PhotoReporting = DeviceAgentPhotoRules.ParseCamera(heartbeat) is not null,
            CanTakePhoto = photoUnavailable is null,
            PhotoUnavailableReason = photoUnavailable,
            LatestPhotoCommand = latestPhoto is null ? null : ToCommandDto(latestPhoto, now),
            LatestPhotoUploadedCount = latestPhotoUploadedCount,
            KioskState = kiosk?.State,
            KioskNeedsAttention = kiosk?.AttentionReason is not null,
            KioskAttentionReason = kiosk?.AttentionReason,
            CanResetLockPassword = device.RevokedAtUtc is null && IsLockResetTokenActive(device.LastHeartbeatJson),
            LatestLockResetCommand = latestLockReset is null ? null : ToCommandDto(latestLockReset, now),
            FindDeviceInScope = findDeviceInScope,
            FindDeviceReporting = findDeviceReporting,
            CanFindDevice = device.RevokedAtUtc is null && findDeviceInScope && findDeviceReporting,
            LatestFindCommand = latestFind is null ? null : ToCommandDto(latestFind, now),
            BatteryReporting = DeviceAgentBatteryRules.HasBatterySection(heartbeat),
            BatteryAlerts = batteryAlerts ?? new(),
            BatteryHealth = batteryHealth,
            DeviceId = device.DeviceId,
            StoreCode = device.StoreCode,
            SerialNumber = device.SerialNumber,
            Manufacturer = device.Manufacturer,
            Model = device.Model,
            AndroidRelease = device.AndroidRelease,
            SdkInt = device.SdkInt,
            SecurityPatch = device.SecurityPatch,
            AgentVersionCode = device.AgentVersionCode,
            AgentVersionName = device.AgentVersionName,
            IsDeviceOwner = device.IsDeviceOwner,
            AppliedPolicyVersion = device.AppliedPolicyVersion,
            EnrolledAtUtc = AsUtc(device.EnrolledAtUtc),
            LastHeartbeatAtUtc = device.LastHeartbeatAtUtc is { } heartbeatAt ? AsUtc(heartbeatAt) : null,
            // 位置与拍照记录各有单独的权限，设备列表里两样都删掉。
            LastHeartbeat = DeviceAgentPhotoRules.WithoutLastCapture(WithoutLocation(heartbeat)),
            RevokedAtUtc = device.RevokedAtUtc is { } revokedAt ? AsUtc(revokedAt) : null,
            RevokedBy = device.RevokedBy,
        };
    }

    private static DeviceAgentCommandDto ToCommandDto(DeviceAgentCommand command, DateTime now) => new()
    {
        CommandId = command.CommandId,
        Type = command.CommandType,
        Status = command.Status == DeviceAgentCommandStatuses.Pending && command.ExpiresAtUtc <= now
            ? DeviceAgentCommandStatuses.Expired
            : command.Status,
        RequestedBy = command.RequestedBy,
        RequestedAtUtc = AsUtc(command.RequestedAtUtc),
        ExpiresAtUtc = AsUtc(command.ExpiresAtUtc),
        DeliveredAtUtc = command.DeliveredAtUtc is { } deliveredAt ? AsUtc(deliveredAt) : null,
        FinishedAtUtc = command.FinishedAtUtc is { } finishedAt ? AsUtc(finishedAt) : null,
        ResultDetail = command.ResultDetail,
    };

    /// <summary>
    /// 设备列表只要「设备注册 · 看」就能看，位置却要单独的「查看受管平板位置」权限，
    /// 所以给管理端的心跳原文里一律删掉 location 一节；坐标只走位置历史接口。
    /// </summary>
    internal static JsonElement? WithoutLocation(JsonElement? heartbeat)
    {
        if (heartbeat is not { ValueKind: JsonValueKind.Object } root || !root.TryGetProperty("location", out _))
        {
            return heartbeat;
        }

        var node = System.Text.Json.Nodes.JsonNode.Parse(root.GetRawText())!.AsObject();
        node.Remove("location");
        using var document = JsonDocument.Parse(node.ToJsonString());
        return document.RootElement.Clone();
    }

    private static JsonElement? ParseHeartbeat(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return null;
        }

        try
        {
            using var document = JsonDocument.Parse(json);
            return document.RootElement.Clone();
        }
        catch (JsonException)
        {
            return null;
        }
    }

    // 库里读出来的时间不带时区标记，这里统一标成 UTC，序列化后带 Z，前端不会当成本地时间。
    private static DateTime AsUtc(DateTime value) => DateTime.SpecifyKind(value, DateTimeKind.Utc);

    private static ApiResponse<T> Fail<T>(string message, string errorCode) => ApiResponse<T>.Error(message, errorCode);
}
