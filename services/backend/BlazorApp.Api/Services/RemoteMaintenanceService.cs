using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using BlazorApp.Api.Data;
using BlazorApp.Api.Security;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models.HBweb;
using BlazorApp.Shared.Models.POSM;
using Microsoft.Extensions.Options;
using SqlSugar;

namespace BlazorApp.Api.Services;

public sealed record RemoteMaintenancePrepareInternalRequest(
    Guid OperationId,
    string HardwareId,
    string ComputerName);

public sealed record RemoteMaintenanceCommitInternalRequest(
    Guid OperationId,
    string HardwareId,
    string RustdeskId,
    string ClientVersion,
    string Password);

public sealed record RemoteMaintenanceAndroidRegisterInternalRequest(
    Guid OperationId,
    string HardwareId,
    string RustdeskId,
    string ClientVersion,
    string Password,
    string DeviceModel);

public sealed class RemoteMaintenanceService
{
    private const int EnabledDeviceStatus = 1;
    private const string PosDeviceType = "POS";
    private const string WindowsDeviceSystem = "Windows";
    private const string AndroidTabletDeviceSystem = "AndroidTablet";
    /// <summary>定制版 RustDesk 安卓包名；配置的 PackageName 不等于它时安卓包视为未就绪。</summary>
    public const string AndroidRustdeskPackageName = "com.hbweb.rustdesk";
    public const string AndroidRustdeskArtifactKind = "rustdesk-android";
    private const string AndroidNotReadyCode = "REMOTE_MAINTENANCE_ANDROID_NOT_READY";
    public const string AndroidRegistrationDisabledCode = "REMOTE_MAINTENANCE_ANDROID_REGISTRATION_DISABLED";
    /// <summary>收银 App 生成的固定密码最短长度；RustDesk 登记接口同样要求至少 8 位。</summary>
    private const int MinAndroidPasswordLength = 8;
    // 安卓包按 4MB 分段下载，每段都会过就绪校验；文件路径、大小、修改时间与期望哈希都没变时复用上次的哈希结果，
    // 避免每段都把整个 APK 重新算一遍 SHA-256。任一项变化（换包、改配置）都会重新计算。
    private static readonly object AndroidHashCacheLock = new();
    // 正式包与试点包各占一格，交替校验两个包时不会互相把对方的缓存挤掉。
    private static readonly Dictionary<string, string> AndroidVerifiedHashKeys = new(StringComparer.Ordinal);
    private const int MaxComputerNameLength = 120;
    private const int MaxRustdeskIdLength = 120;
    private const int MaxVersionLength = 80;
    private readonly SqlSugarContext _dbContext;
    private readonly POSMSqlSugarContext _posmContext;
    private readonly RemoteMaintenanceSecretProtector _secretProtector;
    private readonly IOptions<RemoteMaintenanceOptions> _options;
    private readonly ILogger<RemoteMaintenanceService> _logger;
    private readonly RemoteMaintenanceSchemaReadiness _schemaReadiness;
    private readonly Func<DateTime> _utcNow;

    public RemoteMaintenanceService(
        SqlSugarContext dbContext,
        POSMSqlSugarContext posmContext,
        RemoteMaintenanceSecretProtector secretProtector,
        IOptions<RemoteMaintenanceOptions> options,
        ILogger<RemoteMaintenanceService> logger,
        RemoteMaintenanceSchemaReadiness schemaReadiness,
        Func<DateTime>? utcNowProvider = null)
    {
        _dbContext = dbContext;
        _posmContext = posmContext;
        _secretProtector = secretProtector;
        _options = options;
        _logger = logger;
        _schemaReadiness = schemaReadiness;
        _utcNow = utcNowProvider ?? (() => DateTime.UtcNow);
    }

    public async Task<RemoteMaintenanceResult<RemoteMaintenanceDeviceListResponseDto>> ListAsync(
        RemoteMaintenanceDeviceQueryDto query,
        CancellationToken cancellationToken = default)
    {
        if (!IsFeatureEnabled())
            return RemoteMaintenanceResult<RemoteMaintenanceDeviceListResponseDto>.Fail(
                "REMOTE_MAINTENANCE_DISABLED", "远程维护功能未启用");
        if (!await _schemaReadiness.IsReadyAsync(cancellationToken))
            return RemoteMaintenanceResult<RemoteMaintenanceDeviceListResponseDto>.Fail("REMOTE_MAINTENANCE_NOT_READY", "远程维护数据库迁移尚未完成");

        var now = EnsureUtc(_utcNow());
        var page = Math.Max(1, query.Page);
        var pageSize = Math.Clamp(query.PageSize, 1, Math.Max(1, _options.Value.MaxPageSize));
        var threshold = now.AddSeconds(-Math.Max(1, _options.Value.OnlineThresholdSeconds));
        var dbQuery = _dbContext.Db.Queryable<RemoteMaintenanceDevice>()
            .Where(x => !x.IsDeleted);

        // 服务状态和在线状态是快照自己的字段，继续在数据库里过滤；分店和关键字要按当前登记比对，放到下面解析之后。
        var serviceStatus = Normalize(query.ServiceStatus, 20);
        if (!string.IsNullOrWhiteSpace(serviceStatus)) dbQuery = dbQuery.Where(x => x.ServiceStatus == serviceStatus);
        var onlineStatus = Normalize(query.OnlineStatus, 20)?.ToLowerInvariant();
        if (onlineStatus == RemoteMaintenanceOnlineStatuses.Never) dbQuery = dbQuery.Where(x => x.LastSeenAtUtc == null);
        if (onlineStatus == RemoteMaintenanceOnlineStatuses.Online) dbQuery = dbQuery.Where(x => x.LastSeenAtUtc >= threshold);
        if (onlineStatus == RemoteMaintenanceOnlineStatuses.Offline) dbQuery = dbQuery.Where(x => x.LastSeenAtUtc != null && x.LastSeenAtUtc < threshold);

        cancellationToken.ThrowIfCancellationRequested();
        // 一台收银设备一行，总量是百级：全部取出后在内存里筛选和分页。只取列表要用的列，不读凭据和 token。
        var rows = await dbQuery.OrderByDescending(x => x.LastSeenAtUtc)
            .OrderByDescending(x => x.RegisteredAtUtc)
            .Select(x => new RemoteMaintenanceDevice
            {
                Id = x.Id, DeviceRegistrationId = x.DeviceRegistrationId, HardwareId = x.HardwareId,
                StoreCode = x.StoreCode, DeviceCode = x.DeviceCode, ComputerName = x.ComputerName,
                RustdeskId = x.RustdeskId, ClientVersion = x.ClientVersion, AgentVersion = x.AgentVersion,
                ObservedRustDeskVersion = x.ObservedRustDeskVersion, ServiceStatus = x.ServiceStatus,
                LastSeenAtUtc = x.LastSeenAtUtc, RegisteredAtUtc = x.RegisteredAtUtc
            })
            .ToListAsync();
        var visible = await ApplyCurrentRegistrationAsync(rows, cancellationToken);

        IEnumerable<RemoteMaintenanceDevice> matched = visible;
        var keyword = Normalize(query.Keyword, 120);
        if (!string.IsNullOrWhiteSpace(keyword))
        {
            matched = matched.Where(x => ContainsIgnoreCase(x.StoreCode, keyword)
                || ContainsIgnoreCase(x.DeviceCode, keyword)
                || ContainsIgnoreCase(x.ComputerName, keyword)
                || ContainsIgnoreCase(x.RustdeskId, keyword));
        }
        var storeCode = Normalize(query.StoreCode, 50);
        if (!string.IsNullOrWhiteSpace(storeCode))
            matched = matched.Where(x => string.Equals(x.StoreCode, storeCode, StringComparison.OrdinalIgnoreCase));
        var filtered = matched.ToList();
        var skip = (int)Math.Min(int.MaxValue, ((long)page - 1) * pageSize);
        var response = new RemoteMaintenanceDeviceListResponseDto
        {
            Items = filtered.Skip(skip).Take(pageSize).Select(x => MapListItem(x, threshold, GetConfiguredRustdeskVersion())).ToList(),
            Total = filtered.Count,
            Page = page,
            PageSize = pageSize,
            ServerTimeUtc = now
        };
        return RemoteMaintenanceResult<RemoteMaintenanceDeviceListResponseDto>.Ok(response);
    }

    /// <summary>
    /// 把列表行的登记 ID、分店和设备号换成这台设备当前的登记（与公司通讯录同一套解析），并去掉已经失效的行。
    /// 快照里的值只在收银端对账成功时才更新，设备换店后没人登录就一直是旧分店；这里每次读取都现算，不写回快照。
    /// 失效的行 = 解析不到当前登记，且快照记下的那条登记已停用或已不存在（设备停用，或安卓平板换店后留下的旧行）。
    /// 这种行通讯录不收、密码也读不了，列表里不再显示；只是不显示，不改数据，登记重新启用后会自动回来。
    /// 解析不出但登记仍启用的行保留快照里的值；POSM 查询失败时全部照常返回，不隐藏任何行。
    /// </summary>
    private async Task<IReadOnlyList<RemoteMaintenanceDevice>> ApplyCurrentRegistrationAsync(
        IReadOnlyList<RemoteMaintenanceDevice> rows, CancellationToken cancellationToken)
    {
        if (rows.Count == 0) return rows;
        Dictionary<Guid, POSM_设备注册信息表> registrations;
        HashSet<int> enabledSnapshotRegistrationIds;
        try
        {
            registrations = await RemoteMaintenanceRegistrationResolver.ResolveAsync(_posmContext, rows, cancellationToken);
            // 只对解析不出的行补查一次：快照记下的登记是否还启用。正常情况下这批很少（个位数）。
            var unresolvedRegistrationIds = rows
                .Where(row => !registrations.ContainsKey(row.Id))
                .Select(row => row.DeviceRegistrationId)
                .Distinct()
                .ToArray();
            enabledSnapshotRegistrationIds = unresolvedRegistrationIds.Length == 0
                ? []
                : (await _posmContext.Db.Queryable<POSM_设备注册信息表>()
                    .Where(x => unresolvedRegistrationIds.Contains(x.ID) && x.设备状态 == EnabledDeviceStatus)
                    .Select(x => x.ID)
                    .ToListAsync()).ToHashSet();
        }
        catch (OperationCanceledException) { throw; }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "读取设备当前登记失败，远程维护列表沿用快照里的分店和设备号");
            return rows;
        }

        var visible = new List<RemoteMaintenanceDevice>(rows.Count);
        foreach (var row in rows)
        {
            if (registrations.TryGetValue(row.Id, out var registration))
            {
                row.DeviceRegistrationId = registration.ID;
                row.StoreCode = Normalize(registration.分店代码, 50) ?? row.StoreCode;
                row.DeviceCode = Normalize(registration.系统设备编号, 100) ?? row.DeviceCode;
                visible.Add(row);
            }
            else if (enabledSnapshotRegistrationIds.Contains(row.DeviceRegistrationId))
            {
                visible.Add(row);
            }
        }
        return visible;
    }

    private static bool ContainsIgnoreCase(string? value, string keyword) =>
        value is not null && value.Contains(keyword, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// 设备管理列表用：按设备注册 ID 批量取 RustDesk 客户端版本（只读，只带版本号，不碰 ID/密码/令牌）。
    /// 先按 DeviceRegistrationId 精确对应；对不上的（设备重新登记换了注册 ID）再按硬件识别码取最近一次上报。
    /// 表未迁移或查询失败时返回空字典，不影响设备列表本身。
    /// </summary>
    public async Task<Dictionary<int, string>> GetClientVersionsAsync(
        IReadOnlyCollection<(int RegistrationId, string? HardwareId)> devices,
        CancellationToken cancellationToken = default)
    {
        var result = new Dictionary<int, string>();
        if (devices.Count == 0) return result;
        var registrationIds = devices.Select(x => x.RegistrationId).Distinct().ToList();
        var hardwareIds = devices
            .Select(x => Normalize(x.HardwareId, 100))
            .Where(x => !string.IsNullOrWhiteSpace(x))
            .Select(x => x!)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        List<RemoteMaintenanceDevice> rows;
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            rows = await _dbContext.Db.Queryable<RemoteMaintenanceDevice>()
                .Where(x => !x.IsDeleted && x.ClientVersion != null
                    && (registrationIds.Contains(x.DeviceRegistrationId) || hardwareIds.Contains(x.HardwareId)))
                .Select(x => new RemoteMaintenanceDevice
                {
                    Id = x.Id, DeviceRegistrationId = x.DeviceRegistrationId, HardwareId = x.HardwareId,
                    ClientVersion = x.ClientVersion, ObservedRustDeskVersion = x.ObservedRustDeskVersion,
                    LastSeenAtUtc = x.LastSeenAtUtc, RegisteredAtUtc = x.RegisteredAtUtc
                })
                .ToListAsync();
        }
        catch (OperationCanceledException) { throw; }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "读取 RustDesk 客户端版本失败，设备列表不显示远程版本");
            return result;
        }

        // 设备上实际的版本优先（有人在 RustDesk 界面点过“更新”时与登记版本不同）；还没收到心跳上报时退回 commit 登记的版本。
        foreach (var row in rows)
            if (!string.IsNullOrWhiteSpace(row.ObservedRustDeskVersion)) row.ClientVersion = row.ObservedRustDeskVersion;

        var withVersion = rows.Where(x => !string.IsNullOrWhiteSpace(x.ClientVersion)).ToList();
        // 同一注册 ID / 硬件号若有多条，取最近上报（LastSeen 优先，其次登记时间）的那条。
        static IEnumerable<RemoteMaintenanceDevice> Latest(IEnumerable<RemoteMaintenanceDevice> source) =>
            source.OrderByDescending(x => x.LastSeenAtUtc ?? DateTime.MinValue).ThenByDescending(x => x.RegisteredAtUtc);
        var byRegistration = withVersion.GroupBy(x => x.DeviceRegistrationId)
            .ToDictionary(g => g.Key, g => Latest(g).First().ClientVersion!.Trim());
        var byHardware = withVersion.Where(x => !string.IsNullOrWhiteSpace(x.HardwareId))
            .GroupBy(x => x.HardwareId.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => Latest(g).First().ClientVersion!.Trim(), StringComparer.OrdinalIgnoreCase);
        foreach (var (registrationId, hardwareId) in devices)
        {
            if (byRegistration.TryGetValue(registrationId, out var version))
                result[registrationId] = version;
            else if (Normalize(hardwareId, 100) is { } hw && byHardware.TryGetValue(hw, out var hwVersion))
                result[registrationId] = hwVersion;
        }
        return result;
    }

    /// <summary>远程维护下发的 RustDesk 安装包版本（配置项 RustdeskArtifact.Version）；功能未启用或未配置时为 null。</summary>
    public string? GetConfiguredRustdeskVersion()
    {
        if (!IsFeatureEnabled()) return null;
        var version = _options.Value.RustdeskArtifact?.Version?.Trim();
        return string.IsNullOrWhiteSpace(version) ? null : version;
    }

    public async Task<RemoteMaintenanceResult<RemoteMaintenanceCredentialResponseDto>> GetCredentialAsync(
        Guid id, string actor, CancellationToken cancellationToken = default)
    {
        if (!IsFeatureEnabled()) return RemoteMaintenanceResult<RemoteMaintenanceCredentialResponseDto>.Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未启用");
        if (!await _schemaReadiness.IsReadyAsync(cancellationToken)) return RemoteMaintenanceResult<RemoteMaintenanceCredentialResponseDto>.Fail("REMOTE_MAINTENANCE_NOT_READY", "远程维护数据库迁移尚未完成");
        cancellationToken.ThrowIfCancellationRequested();
        var row = await _dbContext.Db.Queryable<RemoteMaintenanceDevice>().FirstAsync(x => x.Id == id && !x.IsDeleted);
        if (row is null) return RemoteMaintenanceResult<RemoteMaintenanceCredentialResponseDto>.Fail("REMOTE_MAINTENANCE_DEVICE_NOT_FOUND", "远程维护设备不存在");
        var registrations = await RemoteMaintenanceRegistrationResolver.ResolveAsync(_posmContext, [row], cancellationToken);
        if (!registrations.ContainsKey(row.Id))
            return RemoteMaintenanceResult<RemoteMaintenanceCredentialResponseDto>.Fail("REMOTE_MAINTENANCE_DEVICE_DISABLED", "设备已停用或重新登记");
        if (string.IsNullOrWhiteSpace(row.CredentialCiphertext)) return RemoteMaintenanceResult<RemoteMaintenanceCredentialResponseDto>.Fail("REMOTE_MAINTENANCE_CREDENTIAL_NOT_READY", "设备尚未提交远程维护密码");
        try
        {
            var password = _secretProtector.UnprotectPassword(row.CredentialCiphertext);
            // 审计只写设备标识与动作，永不写入密码、token 或密文。
            _logger.LogInformation("Remote maintenance credential viewed. DeviceId={DeviceId}, Actor={Actor}", id, Normalize(actor, 120));
            return RemoteMaintenanceResult<RemoteMaintenanceCredentialResponseDto>.Ok(new() { Password = password });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "远程维护凭据解密失败。DeviceId={DeviceId}", id);
            return RemoteMaintenanceResult<RemoteMaintenanceCredentialResponseDto>.Fail("REMOTE_MAINTENANCE_CREDENTIAL_UNAVAILABLE", "远程维护密码暂不可用");
        }
    }

    public RemoteMaintenanceResult<RemoteMaintenanceManifestDto> GetManifest()
    {
        var readiness = ValidateArtifactReadiness();
        if (!readiness.Success)
            return RemoteMaintenanceResult<RemoteMaintenanceManifestDto>.Fail(readiness.Code!, readiness.Message!);
        // 管理端额外带出安卓包；安卓包未就绪只是不带这一项，Windows 清单照常返回。
        var android = ValidateAndroidArtifactReadiness();
        return RemoteMaintenanceResult<RemoteMaintenanceManifestDto>.Ok(BuildManifest(
            android.Success ? BuildAndroidArtifact(android.Data!, "/api/remote-maintenance/admin/artifacts/" + AndroidRustdeskArtifactKind) : null));
    }

    public RemoteMaintenanceResult<RemoteMaintenanceArtifactFile> GetArtifactFile(string kind)
    {
        // 安卓包单独校验，不受 Windows 两个包是否就绪影响，也不改变 Windows 包的校验流程。
        if (string.Equals(kind.Trim(), AndroidRustdeskArtifactKind, StringComparison.OrdinalIgnoreCase))
            return GetAndroidArtifactFile();
        var readiness = ValidateArtifactReadiness();
        if (!readiness.Success)
            return RemoteMaintenanceResult<RemoteMaintenanceArtifactFile>.Fail(readiness.Code!, readiness.Message!);
        var normalized = kind.Trim().ToLowerInvariant();
        var artifact = normalized switch
        {
            "rustdesk" => _options.Value.RustdeskArtifact,
            "status-agent" => _options.Value.StatusAgentArtifact,
            _ => null
        };
        if (artifact is null) return RemoteMaintenanceResult<RemoteMaintenanceArtifactFile>.Fail("REMOTE_MAINTENANCE_ARTIFACT_KIND_INVALID", "不支持的远程维护 artifact 类型");
        return RemoteMaintenanceResult<RemoteMaintenanceArtifactFile>.Ok(new(
            normalized, artifact.FileName, ResolveArtifactPath(artifact), artifact.SizeBytes, artifact.Sha256));
    }

    public async Task<RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>> PrepareAsync(
        RemoteMaintenancePrepareInternalRequest request, CancellationToken cancellationToken = default)
    {
        var readiness = ValidateArtifactReadiness();
        if (!readiness.Success) return RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>.Fail(readiness.Code!, readiness.Message!);
        if (!await _schemaReadiness.IsReadyAsync(cancellationToken)) return RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>.Fail("REMOTE_MAINTENANCE_NOT_READY", "远程维护数据库迁移尚未完成");
        if (request.OperationId == Guid.Empty) return RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>.Fail("OPERATION_ID_REQUIRED", "operationId 必须提供");
        if (request.HardwareId?.Length > 100 || request.ComputerName?.Length > MaxComputerNameLength)
            return RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>.Fail("REMOTE_MAINTENANCE_INVALID_REQUEST", "硬件号或计算机名过长");
        var hardwareId = Normalize(request.HardwareId, 100);
        var computerName = Normalize(request.ComputerName, MaxComputerNameLength);
        if (string.IsNullOrWhiteSpace(hardwareId) || string.IsNullOrWhiteSpace(computerName)) return RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>.Fail("REMOTE_MAINTENANCE_INVALID_REQUEST", "硬件号和计算机名必须提供");
        var registration = await ResolveEnabledWindowsPosAsync(hardwareId, cancellationToken);
        if (registration is null) return RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>.Fail("REMOTE_MAINTENANCE_DEVICE_NOT_ELIGIBLE", "当前设备不是有效的 Windows POS 设备");
        var now = EnsureUtc(_utcNow());
        var row = await _dbContext.Db.Queryable<RemoteMaintenanceDevice>().FirstAsync(x => x.DeviceRegistrationId == registration.ID && !x.IsDeleted);
        // 设备改绑后本机还拿着旧操作号：先把已提交的旧记录接过来，否则这里会新建空记录，
        // 返回新 DeviceId，WPF 对账永远停在 prepare-mismatch。空记录只在操作号相同时才让位。
        if (row is null || (row.LastOperationId == request.OperationId && !IsCommitted(row)))
            row = await AdoptReboundRowAsync(registration.ID, hardwareId, request.OperationId, cancellationToken) ?? row;
        if (row is null)
        {
            row = new RemoteMaintenanceDevice
            {
                Id = Guid.NewGuid(), DeviceRegistrationId = registration.ID, HardwareId = hardwareId,
                RegisteredAtUtc = now, LastAcceptedSequence = 0, IsDeleted = false
            };
            try { await _dbContext.Db.Insertable(row).ExecuteCommandAsync(); }
            catch (Exception ex) when (ex.Message.Contains("UX_HBweb_RemoteMaintenanceDevice_DeviceRegistrationId", StringComparison.OrdinalIgnoreCase))
            {
                row = await _dbContext.Db.Queryable<RemoteMaintenanceDevice>().FirstAsync(x => x.DeviceRegistrationId == registration.ID && !x.IsDeleted);
                if (row is null) return RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_CONFLICT", "设备登记正在被其他操作处理");
            }
        }
        if (row.LastOperationId.HasValue && row.LastOperationId != request.OperationId && !string.IsNullOrWhiteSpace(row.CommitResponseCiphertext))
            return RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_CONFLICT", "设备已有已提交的远程维护操作");
        if (row.LastOperationId.HasValue && row.LastOperationId != request.OperationId)
            return RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_CONFLICT", "设备已有其他远程维护操作正在处理");
        // 只更新 prepare 所有的列，避免把并发 heartbeat 的 sequence/lastSeen 用旧对象覆盖。
        var prepared = await _dbContext.Db.Updateable<RemoteMaintenanceDevice>()
            .SetColumns(x => new RemoteMaintenanceDevice { HardwareId = hardwareId, StoreCode = Normalize(registration.分店代码, 50) ?? string.Empty, DeviceCode = Normalize(registration.系统设备编号, 100) ?? string.Empty, ComputerName = computerName, LastOperationId = request.OperationId })
            // 显式判空避免 SqlSugar 翻译 !HasValue 时丢失 OR；保留同一操作重试的并发保护。
            .Where(x => x.Id == row.Id && !x.IsDeleted && (x.LastOperationId == null || x.LastOperationId == request.OperationId))
            .ExecuteCommandAsync();
        if (prepared != 1) return RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_CONFLICT", "设备登记正在被其他操作处理");
        var response = new RemoteMaintenancePrepareResponseDto
        {
            OperationId = request.OperationId, DeviceId = row.Id,
            Config = new() { IdServer = _options.Value.IdServer, RelayServer = _options.Value.RelayServer, PublicKey = _options.Value.PublicKey },
            ArtifactManifest = BuildManifest()
        };
        _logger.LogInformation("Remote maintenance prepare completed. DeviceId={DeviceId}, RegistrationId={RegistrationId}", row.Id, registration.ID);
        return RemoteMaintenanceResult<RemoteMaintenancePrepareResponseDto>.Ok(response);
    }

    public async Task<RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>> CommitAsync(
        RemoteMaintenanceCommitInternalRequest request, CancellationToken cancellationToken = default)
    {
        if (!IsFeatureEnabled()) return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未启用");
        if (!await _schemaReadiness.IsReadyAsync(cancellationToken)) return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_NOT_READY", "远程维护数据库迁移尚未完成");
        var registration = await ResolveEnabledWindowsPosAsync(request.HardwareId, cancellationToken);
        if (registration is null) return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_DEVICE_NOT_ELIGIBLE", "当前设备不是有效的 Windows POS 设备");
        var row = await _dbContext.Db.Queryable<RemoteMaintenanceDevice>().FirstAsync(x => x.DeviceRegistrationId == registration.ID && !x.IsDeleted);
        if (row is null || row.LastOperationId != request.OperationId) return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_INVALID", "远程维护操作不存在或已过期");
        if (request.RustdeskId?.Length > MaxRustdeskIdLength || request.ClientVersion?.Length > MaxVersionLength || request.Password?.Length > 256)
            return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_INVALID_REQUEST", "RustDesk ID、版本或密码过长");
        if (string.IsNullOrWhiteSpace(request.RustdeskId) || string.IsNullOrWhiteSpace(request.ClientVersion) || string.IsNullOrWhiteSpace(request.Password)) return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_INVALID_REQUEST", "RustDesk ID、版本和密码必须提供");
        string expectedPassword;
        try { expectedPassword = string.IsNullOrWhiteSpace(row.CredentialCiphertext) ? string.Empty : _secretProtector.UnprotectPassword(row.CredentialCiphertext); }
        catch { return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_CREDENTIAL_UNAVAILABLE", "远程维护密码暂不可用"); }
        if (!string.IsNullOrWhiteSpace(expectedPassword) && !CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(expectedPassword), Encoding.UTF8.GetBytes(request.Password)))
            return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_PASSWORD_MISMATCH", "远程维护密码不匹配");
        if (string.IsNullOrWhiteSpace(row.CredentialCiphertext)) row.CredentialCiphertext = _secretProtector.ProtectPassword(request.Password);
        if (!string.IsNullOrWhiteSpace(row.CommitResponseCiphertext))
        {
            var requestedRustdeskId = Normalize(request.RustdeskId, MaxRustdeskIdLength);
            var requestedClientVersion = Normalize(request.ClientVersion, MaxVersionLength);
            if (!string.Equals(row.RustdeskId, requestedRustdeskId, StringComparison.Ordinal)
                || !string.Equals(row.ClientVersion, requestedClientVersion, StringComparison.Ordinal))
            {
                // RustDesk 被卸载后 WPF 沿用原操作号和密码完整重装，新装的 RustDesk 可能换了 ID（或版本）。
                // 上面已用登记密码核验过身份，这里只刷新登记的 ID/版本；监控 token 和提交响应保持不变，
                // 状态服务与地址簿无需重新登记。条件限定同一已提交操作，防止与并发 prepare/删除交错。
                // 没有登记密码可核验时（理论上不应出现）保持原冲突，不允许凭操作号改 ID。
                if (string.IsNullOrWhiteSpace(expectedPassword))
                    return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_CONFLICT", "同一操作的 RustDesk 客户端信息不匹配");
                var refreshed = await _dbContext.Db.Updateable<RemoteMaintenanceDevice>()
                    .SetColumns(x => new RemoteMaintenanceDevice { RustdeskId = requestedRustdeskId, ClientVersion = requestedClientVersion })
                    .Where(x => x.Id == row.Id && !x.IsDeleted && x.LastOperationId == request.OperationId && x.CommitResponseCiphertext != null)
                    .ExecuteCommandAsync();
                if (refreshed != 1) return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_CONFLICT", "设备登记正在被其他操作处理");
                _logger.LogInformation(
                    "Remote maintenance re-registered after reinstall. DeviceId={DeviceId}, OldRustdeskId={OldRustdeskId}, NewRustdeskId={NewRustdeskId}, OldVersion={OldVersion}, NewVersion={NewVersion}",
                    row.Id, row.RustdeskId, requestedRustdeskId, row.ClientVersion, requestedClientVersion);
            }
            try { return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Ok(JsonSerializer.Deserialize<RemoteMaintenanceCommitResponseDto>(_secretProtector.UnprotectOperationResponse(row.CommitResponseCiphertext))!); }
            catch { return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_UNAVAILABLE", "操作响应无法恢复"); }
        }
        var token = GenerateToken();
        var response = new RemoteMaintenanceCommitResponseDto { DeviceId = row.Id, MonitorToken = token, HeartbeatUrl = BuildHeartbeatUrl(row.Id) };
        var commitCiphertext = _secretProtector.ProtectOperationResponse(JsonSerializer.Serialize(response));
        var affected = await _dbContext.Db.Updateable<RemoteMaintenanceDevice>()
            .SetColumns(x => new RemoteMaintenanceDevice { RustdeskId = Normalize(request.RustdeskId, MaxRustdeskIdLength), ClientVersion = Normalize(request.ClientVersion, MaxVersionLength), MonitorTokenHash = Hash(token), CredentialCiphertext = string.IsNullOrWhiteSpace(row.CredentialCiphertext) ? _secretProtector.ProtectPassword(request.Password) : row.CredentialCiphertext, CommitResponseCiphertext = commitCiphertext })
            .Where(x => x.Id == row.Id && !x.IsDeleted && x.LastOperationId == request.OperationId && x.CommitResponseCiphertext == null)
            .ExecuteCommandAsync();
        if (affected != 1)
        {
            var committed = await _dbContext.Db.Queryable<RemoteMaintenanceDevice>().FirstAsync(x => x.Id == row.Id && !x.IsDeleted);
            if (committed is null || string.IsNullOrWhiteSpace(committed.CommitResponseCiphertext)) return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_CONFLICT", "操作正在被其他请求提交");
            try
            {
                var committedPassword = _secretProtector.UnprotectPassword(committed.CredentialCiphertext ?? string.Empty);
                if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(committedPassword), Encoding.UTF8.GetBytes(request.Password)))
                    return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_PASSWORD_MISMATCH", "远程维护密码不匹配");
                if (!string.Equals(committed.RustdeskId, Normalize(request.RustdeskId, MaxRustdeskIdLength), StringComparison.Ordinal)
                    || !string.Equals(committed.ClientVersion, Normalize(request.ClientVersion, MaxVersionLength), StringComparison.Ordinal))
                    return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_CONFLICT", "同一操作的 RustDesk 客户端信息不匹配");
            }
            catch { return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_CREDENTIAL_UNAVAILABLE", "远程维护密码暂不可用"); }
            try { return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Ok(JsonSerializer.Deserialize<RemoteMaintenanceCommitResponseDto>(_secretProtector.UnprotectOperationResponse(committed.CommitResponseCiphertext))!); }
            catch { return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_UNAVAILABLE", "操作响应无法恢复"); }
        }
        _logger.LogInformation("Remote maintenance commit completed. DeviceId={DeviceId}", row.Id);
        return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Ok(response);
    }

    public async Task<RemoteMaintenanceResult<RemoteMaintenanceArtifactFile>> GetArtifactFileForHardwareAsync(
        string kind, string hardwareId, CancellationToken cancellationToken = default)
    {
        // 安卓包只给安卓平板 POS；Windows 设备拿不到 APK，安卓平板也拿不到 Windows 的 rustdesk / status-agent。
        if (string.Equals(kind.Trim(), AndroidRustdeskArtifactKind, StringComparison.OrdinalIgnoreCase))
        {
            if (!IsFeatureEnabled()) return RemoteMaintenanceResult<RemoteMaintenanceArtifactFile>.Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未启用");
            var androidRegistration = await ResolveEnabledPosAsync(hardwareId, AndroidTabletDeviceSystem, cancellationToken);
            if (androidRegistration is null)
                return RemoteMaintenanceResult<RemoteMaintenanceArtifactFile>.Fail("REMOTE_MAINTENANCE_DEVICE_DISABLED", "当前设备不是有效的安卓平板 POS 设备");
            return GetAndroidArtifactFile();
        }
        var registration = await ResolveEnabledWindowsPosAsync(hardwareId, cancellationToken);
        if (registration is null)
            return RemoteMaintenanceResult<RemoteMaintenanceArtifactFile>.Fail("REMOTE_MAINTENANCE_DEVICE_DISABLED", "设备已失效");
        return GetArtifactFile(kind);
    }

    /// <summary>
    /// 安卓平板 POS 拉取 RustDesk 服务器配置与 APK 信息。只认最新一条注册为 启用 + POS + AndroidTablet 的设备；
    /// 下载地址指向设备接口 artifacts/rustdesk-android（POS API 转发时再改写成本地相对路径）。
    /// </summary>
    public async Task<RemoteMaintenanceResult<RemoteMaintenanceAndroidClientDto>> GetAndroidClientAsync(
        string hardwareId, CancellationToken cancellationToken = default)
    {
        if (!IsFeatureEnabled()) return RemoteMaintenanceResult<RemoteMaintenanceAndroidClientDto>.Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未启用");
        // 先核设备再校验文件：不符合的设备不触发整包哈希。
        var registration = await ResolveEnabledPosAsync(hardwareId, AndroidTabletDeviceSystem, cancellationToken);
        if (registration is null)
            return RemoteMaintenanceResult<RemoteMaintenanceAndroidClientDto>.Fail("REMOTE_MAINTENANCE_DEVICE_DISABLED", "当前设备不是有效的安卓平板 POS 设备");
        var readiness = ValidateAndroidArtifactReadiness();
        if (!readiness.Success) return RemoteMaintenanceResult<RemoteMaintenanceAndroidClientDto>.Fail(readiness.Code!, readiness.Message!);
        return RemoteMaintenanceResult<RemoteMaintenanceAndroidClientDto>.Ok(new()
        {
            IdServer = _options.Value.IdServer,
            RelayServer = _options.Value.RelayServer,
            PublicKey = _options.Value.PublicKey,
            Artifact = BuildAndroidArtifact(readiness.Data!, "/api/remote-maintenance/artifacts/" + AndroidRustdeskArtifactKind)
        });
    }

    /// <summary>
    /// 安卓平板 POS 登记公司版 RustDesk 的 ID 与固定密码，登记后进公司地址簿、可用 monitor token 发心跳。
    /// 安卓 RustDesk 装好后才登记，所以一步完成（WPF 是先 prepare、装完再 commit）。按 DeviceRegistrationId 一台一行。
    /// 同一 operationId 重放：密码必须一致，RustDesk ID/版本变了就刷新（重装）。
    /// 换了 operationId（收银 App 数据被清后重新登记）：覆盖密码、换 monitor token、心跳序号清零（2026-12-01 定：
    /// 设备凭据 + 收银员票据已证明是这台平板，不像 WPF 那样报冲突）。
    /// </summary>
    public async Task<RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>> RegisterAndroidAsync(
        RemoteMaintenanceAndroidRegisterInternalRequest request, CancellationToken cancellationToken = default)
    {
        static RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto> Fail(string code, string message) =>
            RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail(code, message);

        if (!IsFeatureEnabled()) return Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未启用");
        if (!_options.Value.AndroidRegistrationEnabled) return Fail(AndroidRegistrationDisabledCode, "安卓平板远程协助登记未开放");
        if (!await _schemaReadiness.IsReadyAsync(cancellationToken)) return Fail("REMOTE_MAINTENANCE_NOT_READY", "远程维护数据库迁移尚未完成");
        if (request.OperationId == Guid.Empty) return Fail("OPERATION_ID_REQUIRED", "operationId 必须提供");
        var rustdeskId = Normalize(request.RustdeskId, MaxRustdeskIdLength + 1);
        var clientVersion = Normalize(request.ClientVersion, MaxVersionLength + 1);
        var password = request.Password ?? string.Empty;
        if (rustdeskId is null || rustdeskId.Length > MaxRustdeskIdLength || !rustdeskId.All(char.IsAsciiLetterOrDigit)
            || clientVersion is null || clientVersion.Length > MaxVersionLength
            || password.Length < MinAndroidPasswordLength || password.Length > 256)
            return Fail("REMOTE_MAINTENANCE_INVALID_REQUEST", "RustDesk ID、版本或密码无效");
        var computerName = Normalize(request.DeviceModel, MaxComputerNameLength) ?? "Android";

        var registration = await ResolveEnabledPosAsync(request.HardwareId, AndroidTabletDeviceSystem, cancellationToken);
        if (registration is null) return Fail("REMOTE_MAINTENANCE_DEVICE_NOT_ELIGIBLE", "当前设备不是有效的安卓平板 POS 设备");
        var hardwareId = Normalize(request.HardwareId, 100)!;
        var storeCode = Normalize(registration.分店代码, 50) ?? string.Empty;
        var deviceCode = Normalize(registration.系统设备编号, 100) ?? string.Empty;
        var row = await _dbContext.Db.Queryable<RemoteMaintenanceDevice>()
            .FirstAsync(x => x.DeviceRegistrationId == registration.ID && !x.IsDeleted);

        if (row is not null && row.LastOperationId == request.OperationId && IsCommitted(row))
            return await ReplayAndroidRegistrationAsync(row, request.OperationId, rustdeskId, clientVersion, password, computerName);

        var token = GenerateToken();
        var deviceId = row?.Id ?? Guid.NewGuid();
        var response = new RemoteMaintenanceCommitResponseDto { DeviceId = deviceId, MonitorToken = token, HeartbeatUrl = BuildHeartbeatUrl(deviceId) };
        var commitCiphertext = _secretProtector.ProtectOperationResponse(JsonSerializer.Serialize(response));
        var credentialCiphertext = _secretProtector.ProtectPassword(password);
        var tokenHash = Hash(token);
        if (row is null)
        {
            var inserted = new RemoteMaintenanceDevice
            {
                Id = deviceId, DeviceRegistrationId = registration.ID, HardwareId = hardwareId, StoreCode = storeCode,
                DeviceCode = deviceCode, ComputerName = computerName, RustdeskId = rustdeskId, ClientVersion = clientVersion,
                RegisteredAtUtc = EnsureUtc(_utcNow()), LastAcceptedSequence = 0, LastOperationId = request.OperationId,
                MonitorTokenHash = tokenHash, CredentialCiphertext = credentialCiphertext, CommitResponseCiphertext = commitCiphertext,
                IsDeleted = false
            };
            try { await _dbContext.Db.Insertable(inserted).ExecuteCommandAsync(); }
            catch (Exception ex) when (ex.Message.Contains("UX_HBweb_RemoteMaintenanceDevice_DeviceRegistrationId", StringComparison.OrdinalIgnoreCase))
            {
                return Fail("REMOTE_MAINTENANCE_OPERATION_CONFLICT", "设备登记正在被其他操作处理");
            }
            _logger.LogInformation("Android remote assist registered. DeviceId={DeviceId}, RegistrationId={RegistrationId}", deviceId, registration.ID);
            return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Ok(response);
        }

        // 覆盖旧登记：条件带上旧操作号，和并发的另一次登记交错时只有一方成功。
        var previousOperationId = row.LastOperationId;
        var update = _dbContext.Db.Updateable<RemoteMaintenanceDevice>()
            .SetColumns(x => new RemoteMaintenanceDevice
            {
                HardwareId = hardwareId, StoreCode = storeCode, DeviceCode = deviceCode, ComputerName = computerName,
                RustdeskId = rustdeskId, ClientVersion = clientVersion, LastOperationId = request.OperationId,
                MonitorTokenHash = tokenHash, CredentialCiphertext = credentialCiphertext, CommitResponseCiphertext = commitCiphertext,
                LastAcceptedSequence = 0, LastAcceptedAtUtc = null
            });
        // 显式判空：SqlSugar 对可空 Guid 与变量比较时不会生成 IS NULL。
        var affected = previousOperationId.HasValue
            ? await update.Where(x => x.Id == row.Id && !x.IsDeleted && x.LastOperationId == previousOperationId.Value).ExecuteCommandAsync()
            : await update.Where(x => x.Id == row.Id && !x.IsDeleted && x.LastOperationId == null).ExecuteCommandAsync();
        if (affected != 1) return Fail("REMOTE_MAINTENANCE_OPERATION_CONFLICT", "设备登记正在被其他操作处理");
        _logger.LogWarning(
            "Android remote assist re-registered; credential and monitor token replaced. DeviceId={DeviceId}, RegistrationId={RegistrationId}, OldRustdeskId={OldRustdeskId}, NewRustdeskId={NewRustdeskId}",
            row.Id, registration.ID, row.RustdeskId, rustdeskId);
        return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Ok(response);
    }

    /// <summary>同一 operationId 重放：核对密码，ID/版本/型号有变化就刷新，返回首次登记的响应（token 不变）。</summary>
    private async Task<RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>> ReplayAndroidRegistrationAsync(
        RemoteMaintenanceDevice row, Guid operationId, string rustdeskId, string clientVersion, string password, string computerName)
    {
        try
        {
            var expected = _secretProtector.UnprotectPassword(row.CredentialCiphertext ?? string.Empty);
            if (!FixedTimeEquals(expected, password))
                return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_PASSWORD_MISMATCH", "远程维护密码不匹配");
        }
        catch
        {
            return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_CREDENTIAL_UNAVAILABLE", "远程维护密码暂不可用");
        }
        if (!string.Equals(row.RustdeskId, rustdeskId, StringComparison.Ordinal)
            || !string.Equals(row.ClientVersion, clientVersion, StringComparison.Ordinal)
            || !string.Equals(row.ComputerName, computerName, StringComparison.Ordinal))
        {
            var refreshed = await _dbContext.Db.Updateable<RemoteMaintenanceDevice>()
                .SetColumns(x => new RemoteMaintenanceDevice { RustdeskId = rustdeskId, ClientVersion = clientVersion, ComputerName = computerName })
                .Where(x => x.Id == row.Id && !x.IsDeleted && x.LastOperationId == operationId && x.CommitResponseCiphertext != null)
                .ExecuteCommandAsync();
            if (refreshed != 1)
                return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_CONFLICT", "设备登记正在被其他操作处理");
            _logger.LogInformation(
                "Android remote assist registration refreshed. DeviceId={DeviceId}, OldRustdeskId={OldRustdeskId}, NewRustdeskId={NewRustdeskId}",
                row.Id, row.RustdeskId, rustdeskId);
        }
        try
        {
            return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Ok(
                JsonSerializer.Deserialize<RemoteMaintenanceCommitResponseDto>(_secretProtector.UnprotectOperationResponse(row.CommitResponseCiphertext!))!);
        }
        catch
        {
            return RemoteMaintenanceResult<RemoteMaintenanceCommitResponseDto>.Fail("REMOTE_MAINTENANCE_OPERATION_UNAVAILABLE", "操作响应无法恢复");
        }
    }

    public async Task<RemoteMaintenanceResult<object>> HeartbeatAsync(
        Guid deviceId, string monitorToken, RemoteMaintenanceHeartbeatRequestDto request, CancellationToken cancellationToken = default)
    {
        if (!IsFeatureEnabled()) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未启用");
        if (!await _schemaReadiness.IsReadyAsync(cancellationToken)) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_NOT_READY", "远程维护数据库迁移尚未完成");
        if (deviceId == Guid.Empty || string.IsNullOrWhiteSpace(monitorToken) || monitorToken.Length > 512 || request.Sequence <= 0
            || request.AgentVersion?.Length > MaxVersionLength || request.RustdeskId?.Length > MaxRustdeskIdLength
            || request.ClientVersion?.Length > MaxVersionLength || !RemoteMaintenanceServiceStatuses.IsValid(request.ServiceStatus)) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_INVALID_REQUEST", "心跳参数无效");
        var tokenHash = Hash(monitorToken);
        var row = await _dbContext.Db.Queryable<RemoteMaintenanceDevice>().FirstAsync(x => x.Id == deviceId && !x.IsDeleted);
        if (row is null || string.IsNullOrWhiteSpace(row.MonitorTokenHash) || !FixedTimeEquals(row.MonitorTokenHash, tokenHash)) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_TOKEN_INVALID", "monitor token 无效");
        var registrations = await RemoteMaintenanceRegistrationResolver.ResolveAsync(_posmContext, [row], cancellationToken);
        if (!registrations.ContainsKey(row.Id)) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_DEVICE_DISABLED", "设备已失效");
        var now = EnsureUtc(_utcNow());
        if (request.Sequence <= row.LastAcceptedSequence) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_SEQUENCE_REJECTED", "心跳 sequence 必须严格递增");
        if (row.LastAcceptedAtUtc.HasValue && now - EnsureUtc(row.LastAcceptedAtUtc.Value) < TimeSpan.FromSeconds(Math.Max(1, _options.Value.HeartbeatMinIntervalSeconds))) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_RATE_LIMITED", "心跳过于频繁");
        var rateThreshold = now.AddSeconds(-Math.Max(1, _options.Value.HeartbeatMinIntervalSeconds));
        // 实际观察到的版本单独存：空串表示 RustDesk 服务在但程序文件读不到（被删或被隔离），要和“没上报”（NULL）区分开。
        var observedRustDeskVersion = Normalize(request.ClientVersion, MaxVersionLength) ?? string.Empty;
        var affected = await _dbContext.Db.Updateable<RemoteMaintenanceDevice>()
            // heartbeat 只维护状态快照；commit 登记的 RustDesk ID/版本不能被空值或旧 agent 覆盖。
            .SetColumns(x => new RemoteMaintenanceDevice { LastAcceptedSequence = request.Sequence, LastAcceptedAtUtc = now, LastSeenAtUtc = now, AgentVersion = Normalize(request.AgentVersion, MaxVersionLength), ServiceStatus = request.ServiceStatus, ObservedRustDeskVersion = observedRustDeskVersion })
            .Where(x => x.Id == deviceId && !x.IsDeleted && x.MonitorTokenHash == tokenHash && x.LastAcceptedSequence < request.Sequence && (x.LastAcceptedAtUtc == null || x.LastAcceptedAtUtc <= rateThreshold))
            .ExecuteCommandAsync();
        if (affected == 1) return RemoteMaintenanceResult<object>.Ok(new { });
        // CAS 失败时重新读取仅用于区分稳定错误码；不会再次写入，且并发请求仍以数据库条件为准。
        var current = await _dbContext.Db.Queryable<RemoteMaintenanceDevice>()
            .FirstAsync(x => x.Id == deviceId && !x.IsDeleted);
        if (current?.LastAcceptedAtUtc is { } acceptedAt
            && EnsureUtc(acceptedAt) > rateThreshold)
            return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_RATE_LIMITED", "心跳过于频繁");
        return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_SEQUENCE_REJECTED", "心跳 sequence 必须严格递增");
    }

    private static bool IsCommitted(RemoteMaintenanceDevice row) =>
        !string.IsNullOrWhiteSpace(row.MonitorTokenHash) && !string.IsNullOrWhiteSpace(row.CommitResponseCiphertext);

    /// <summary>
    /// 把改绑前已提交的远程维护记录迁到当前注册，保留原 Id、RustDesk ID、token 和凭据。
    /// 同一本机操作号和完整改绑证明链缺一不可，否则返回 null，不让旧凭据流向新注册。
    /// </summary>
    private async Task<RemoteMaintenanceDevice?> AdoptReboundRowAsync(
        int registrationId, string hardwareId, Guid operationId, CancellationToken cancellationToken)
    {
        var candidates = await _dbContext.Db.Queryable<RemoteMaintenanceDevice>()
            .Where(x => x.HardwareId == hardwareId && x.LastOperationId == operationId && x.DeviceRegistrationId != registrationId && !x.IsDeleted)
            .ToListAsync();
        var committed = candidates.Where(IsCommitted).ToList();
        if (committed.Count != 1) return null;
        var source = committed[0];
        var resolved = await RemoteMaintenanceRegistrationResolver.ResolveAsync(_posmContext, [source], cancellationToken);
        if (!resolved.TryGetValue(source.Id, out var target) || target.ID != registrationId) return null;

        // 过滤唯一索引要求先让出注册号。不用事务：中途失败时下次 prepare 走 row 为空的分支，仍能接上。
        var sourceId = source.Id;
        var sourceRegistrationId = source.DeviceRegistrationId;
        await _dbContext.Db.Updateable<RemoteMaintenanceDevice>()
            .SetColumns(x => new RemoteMaintenanceDevice { IsDeleted = true })
            .Where(x => x.HardwareId == hardwareId && x.LastOperationId == operationId && x.Id != sourceId && !x.IsDeleted && x.MonitorTokenHash == null && x.CommitResponseCiphertext == null)
            .ExecuteCommandAsync();
        var moved = await _dbContext.Db.Updateable<RemoteMaintenanceDevice>()
            .SetColumns(x => new RemoteMaintenanceDevice { DeviceRegistrationId = registrationId })
            .Where(x => x.Id == sourceId && x.DeviceRegistrationId == sourceRegistrationId && x.LastOperationId == operationId && !x.IsDeleted)
            .ExecuteCommandAsync();
        if (moved != 1)
            return await _dbContext.Db.Queryable<RemoteMaintenanceDevice>().FirstAsync(x => x.DeviceRegistrationId == registrationId && !x.IsDeleted);
        source.DeviceRegistrationId = registrationId;
        _logger.LogInformation(
            "Remote maintenance row moved after rebind. DeviceId={DeviceId}, OldRegistrationId={OldRegistrationId}, NewRegistrationId={NewRegistrationId}",
            sourceId, sourceRegistrationId, registrationId);
        return source;
    }

    private Task<POSM_设备注册信息表?> ResolveEnabledWindowsPosAsync(string hardwareId, CancellationToken cancellationToken) =>
        ResolveEnabledPosAsync(hardwareId, WindowsDeviceSystem, cancellationToken);

    /// <summary>该硬件码最新一条注册必须是 启用 + POS + 指定设备系统，否则返回 null。</summary>
    private async Task<POSM_设备注册信息表?> ResolveEnabledPosAsync(string hardwareId, string deviceSystem, CancellationToken cancellationToken)
    {
        var normalized = Normalize(hardwareId, 100);
        if (string.IsNullOrWhiteSpace(normalized)) return null;
        cancellationToken.ThrowIfCancellationRequested();
        var latest = await _posmContext.Db.Queryable<POSM_设备注册信息表>()
            .Where(x => x.设备硬件识别码 == normalized)
            .OrderByDescending(x => x.ID).FirstAsync();
        return latest is not null && latest.设备状态 == EnabledDeviceStatus && string.Equals(latest.设备类型, PosDeviceType, StringComparison.OrdinalIgnoreCase) && string.Equals(latest.设备系统, deviceSystem, StringComparison.OrdinalIgnoreCase)
            ? latest : null;
    }

    private RemoteMaintenanceResult<object> ValidateArtifactReadiness()
    {
        if (!IsFeatureEnabled()) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未启用");
        if (string.IsNullOrWhiteSpace(_options.Value.IdServer) || string.IsNullOrWhiteSpace(_options.Value.RelayServer) || string.IsNullOrWhiteSpace(_options.Value.PublicKey)) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_NOT_READY", "远程维护服务器配置不完整");
        foreach (var artifact in new[] { _options.Value.RustdeskArtifact, _options.Value.StatusAgentArtifact })
        {
            if (string.IsNullOrWhiteSpace(artifact.Version) || string.IsNullOrWhiteSpace(artifact.FileName) || string.IsNullOrWhiteSpace(artifact.Sha256) || artifact.SizeBytes <= 0) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_NOT_READY", "artifact 清单不完整");
            var path = ResolveArtifactPath(artifact);
            if (!File.Exists(path)) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_NOT_READY", "artifact 文件不存在");
            var info = new FileInfo(path);
            if (info.Length != artifact.SizeBytes) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_NOT_READY", "artifact 大小校验失败");
            using var stream = File.OpenRead(path);
            var actual = Convert.ToHexString(SHA256.HashData(stream));
            if (!string.Equals(actual, artifact.Sha256, StringComparison.OrdinalIgnoreCase)) return RemoteMaintenanceResult<object>.Fail("REMOTE_MAINTENANCE_NOT_READY", "artifact SHA-256 校验失败");
        }
        return RemoteMaintenanceResult<object>.Ok(new { });
    }

    private RemoteMaintenanceManifestDto BuildManifest(RemoteMaintenanceAndroidArtifactDto? rustdeskAndroid = null) => new()
    {
        IdServer = _options.Value.IdServer,
        RelayServer = _options.Value.RelayServer,
        PublicKey = _options.Value.PublicKey,
        Rustdesk = BuildArtifact(_options.Value.RustdeskArtifact, "rustdesk"),
        StatusAgent = BuildArtifact(_options.Value.StatusAgentArtifact, "status-agent"),
        RustdeskAndroid = rustdeskAndroid
    };

    private RemoteMaintenanceResult<RemoteMaintenanceArtifactFile> GetAndroidArtifactFile()
    {
        var readiness = ValidateAndroidArtifactReadiness();
        if (!readiness.Success) return RemoteMaintenanceResult<RemoteMaintenanceArtifactFile>.Fail(readiness.Code!, readiness.Message!);
        var artifact = readiness.Data!;
        return RemoteMaintenanceResult<RemoteMaintenanceArtifactFile>.Ok(new(
            AndroidRustdeskArtifactKind, artifact.FileName.Trim(), ResolveArtifactPath(artifact.Path), artifact.SizeBytes, artifact.Sha256));
    }

    /// <summary>
    /// 公司版 RustDesk 试点安装包（配置项 AndroidRustdeskPilotArtifact），只给设备管家按门店试点用；
    /// 校验规则与正式包完全相同。收银 App 引导安装、远程维护清单都不读它。
    /// </summary>
    public RemoteMaintenanceResult<RemoteMaintenanceArtifactFile> GetAndroidPilotArtifactFile()
    {
        var readiness = ValidateAndroidArtifactReadiness(pilot: true);
        if (!readiness.Success) return RemoteMaintenanceResult<RemoteMaintenanceArtifactFile>.Fail(readiness.Code!, readiness.Message!);
        var artifact = readiness.Data!;
        return RemoteMaintenanceResult<RemoteMaintenanceArtifactFile>.Ok(new(
            AndroidRustdeskArtifactKind, artifact.FileName.Trim(), ResolveArtifactPath(artifact.Path), artifact.SizeBytes, artifact.Sha256));
    }

    /// <summary>
    /// 安卓 APK 就绪校验，独立于 Windows 的 <see cref="ValidateArtifactReadiness"/>：
    /// 功能开关、服务器配置、清单字段完整、包名必须是 com.hbweb.rustdesk、签名证书指纹格式、文件存在且大小与 SHA-256 一致。
    /// </summary>
    private RemoteMaintenanceResult<RemoteMaintenanceAndroidArtifactOptions> ValidateAndroidArtifactReadiness(bool pilot = false)
    {
        var label = pilot ? "安卓 RustDesk 试点安装包" : "安卓 RustDesk 安装包";
        var cacheSlot = pilot ? "pilot" : "stable";
        static RemoteMaintenanceResult<RemoteMaintenanceAndroidArtifactOptions> NotReady(string message) =>
            RemoteMaintenanceResult<RemoteMaintenanceAndroidArtifactOptions>.Fail(AndroidNotReadyCode, message);
        if (!IsFeatureEnabled()) return RemoteMaintenanceResult<RemoteMaintenanceAndroidArtifactOptions>.Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未启用");
        if (string.IsNullOrWhiteSpace(_options.Value.IdServer) || string.IsNullOrWhiteSpace(_options.Value.RelayServer) || string.IsNullOrWhiteSpace(_options.Value.PublicKey))
            return NotReady("远程维护服务器配置不完整");
        var artifact = pilot ? _options.Value.AndroidRustdeskPilotArtifact : _options.Value.AndroidRustdeskArtifact;
        if (artifact is null) return NotReady(label + "未配置");
        if (string.IsNullOrWhiteSpace(artifact.Version) || artifact.VersionCode <= 0 || string.IsNullOrWhiteSpace(artifact.VersionName)
            || string.IsNullOrWhiteSpace(artifact.FileName) || string.IsNullOrWhiteSpace(artifact.Path) || artifact.SizeBytes <= 0
            || !IsSha256Hex(artifact.Sha256?.Trim()))
            return NotReady(label + "清单不完整");
        if (!string.Equals(artifact.PackageName?.Trim(), AndroidRustdeskPackageName, StringComparison.Ordinal))
            return NotReady(label + "包名不是 " + AndroidRustdeskPackageName);
        if (!IsSha256Hex(NormalizeCertificateSha256(artifact.SigningCertificateSha256)))
            return NotReady(label + "签名证书指纹无效");
        var path = ResolveArtifactPath(artifact.Path);
        if (!File.Exists(path)) return NotReady(label + "文件不存在");
        var info = new FileInfo(path);
        if (info.Length != artifact.SizeBytes) return NotReady(label + "大小校验失败");
        var expectedSha = artifact.Sha256!.Trim();
        var cacheKey = string.Join('|', info.FullName, info.Length, info.LastWriteTimeUtc.Ticks, expectedSha.ToUpperInvariant());
        lock (AndroidHashCacheLock)
        {
            if (AndroidVerifiedHashKeys.TryGetValue(cacheSlot, out var verified) && string.Equals(verified, cacheKey, StringComparison.Ordinal))
                return RemoteMaintenanceResult<RemoteMaintenanceAndroidArtifactOptions>.Ok(artifact);
        }
        string actual;
        using (var stream = File.OpenRead(path)) actual = Convert.ToHexString(SHA256.HashData(stream));
        if (!string.Equals(actual, expectedSha, StringComparison.OrdinalIgnoreCase)) return NotReady(label + " SHA-256 校验失败");
        lock (AndroidHashCacheLock) AndroidVerifiedHashKeys[cacheSlot] = cacheKey;
        return RemoteMaintenanceResult<RemoteMaintenanceAndroidArtifactOptions>.Ok(artifact);
    }

    private static RemoteMaintenanceAndroidArtifactDto BuildAndroidArtifact(RemoteMaintenanceAndroidArtifactOptions artifact, string downloadUrl) => new()
    {
        Version = artifact.Version.Trim(),
        VersionCode = artifact.VersionCode,
        VersionName = artifact.VersionName.Trim(),
        FileName = artifact.FileName.Trim(),
        Sha256 = artifact.Sha256.Trim().ToLowerInvariant(),
        SizeBytes = artifact.SizeBytes,
        PackageName = artifact.PackageName.Trim(),
        SigningCertificateSha256 = NormalizeCertificateSha256(artifact.SigningCertificateSha256),
        DownloadUrl = downloadUrl
    };

    /// <summary>证书指纹统一成大写、去掉冒号与空白（keytool / apksigner 输出常带冒号）。</summary>
    internal static string NormalizeCertificateSha256(string? value) =>
        new string((value ?? string.Empty).Where(ch => ch != ':' && !char.IsWhiteSpace(ch)).ToArray()).ToUpperInvariant();

    private static bool IsSha256Hex(string? value) =>
        value is { Length: 64 } && value.All(Uri.IsHexDigit);

    private RemoteMaintenanceArtifactDto BuildArtifact(RemoteMaintenanceArtifactOptions artifact, string kind) => new()
    {
        Version = artifact.Version, FileName = artifact.FileName,
        DownloadUrl = $"/api/remote-maintenance/admin/artifacts/{kind}",
        Sha256 = artifact.Sha256.ToLowerInvariant(), SizeBytes = artifact.SizeBytes
    };

    private string BuildHeartbeatUrl(Guid id) => $"{(_options.Value.HeartbeatBaseUrl ?? "https://hotbargain.vip").TrimEnd('/')}/api/remote-maintenance/devices/{id:D}/heartbeat";
    private string ResolveArtifactPath(RemoteMaintenanceArtifactOptions artifact) => ResolveArtifactPath(artifact.Path);
    private string ResolveArtifactPath(string path) => Path.IsPathRooted(path) ? path : Path.Combine(_options.Value.ArtifactRootPath ?? string.Empty, path);
    private bool IsFeatureEnabled() => _options.Value.Enabled;
    internal static RemoteMaintenanceDeviceListItemDto MapListItem(RemoteMaintenanceDevice x, DateTime threshold, string? expectedRustDeskVersion = null) => new() { Id = x.Id, DeviceRegistrationId = x.DeviceRegistrationId, StoreCode = x.StoreCode, DeviceCode = x.DeviceCode, ComputerName = x.ComputerName, RustdeskId = x.RustdeskId, ClientVersion = x.ClientVersion, ObservedRustDeskVersion = x.ObservedRustDeskVersion, RustDeskVersionStatus = ResolveRustDeskVersionStatus(x.ObservedRustDeskVersion, x.ServiceStatus, expectedRustDeskVersion), AgentVersion = x.AgentVersion, OnlineStatus = x.LastSeenAtUtc is null ? RemoteMaintenanceOnlineStatuses.Never : x.LastSeenAtUtc >= threshold ? RemoteMaintenanceOnlineStatuses.Online : RemoteMaintenanceOnlineStatuses.Offline, ServiceStatus = x.ServiceStatus, LastSeenAtUtc = x.LastSeenAtUtc.HasValue ? EnsureUtc(x.LastSeenAtUtc.Value) : null, RegisteredAtUtc = EnsureUtc(x.RegisteredAtUtc), IsStale = x.LastSeenAtUtc.HasValue && x.LastSeenAtUtc < threshold };
    /// <summary>
    /// 比对心跳观察到的 RustDesk 版本与中心下发版本。下发版本可以带公司构建后缀（如 1.4.9-hb1），
    /// 而 rustdesk.exe 的文件版本只有上游版本号（1.4.9），所以只比较“-”之前的部分；数字版本按 主.次.修订 比较，忽略多出的 .0。
    /// 实际 rustdesk.exe 的产品版本形如 1.4.9+67（“+”后是 Flutter 的构建号，生产 42 台设备都是这样上报的），
    /// 构建号不代表版本不同，所以“+”之后的部分同样忽略；否则 Version.TryParse 解析失败，退回字符串比较，全部被误判为偏离。
    /// </summary>
    internal static string ResolveRustDeskVersionStatus(string? observed, string? serviceStatus, string? expected)
    {
        if (observed is null || serviceStatus is RemoteMaintenanceServiceStatuses.NotInstalled or RemoteMaintenanceServiceStatuses.CheckFailed)
            return RemoteMaintenanceRustDeskVersionStatuses.Unknown;
        if (observed.Length == 0) return RemoteMaintenanceRustDeskVersionStatuses.Missing;
        if (string.IsNullOrWhiteSpace(expected)) return RemoteMaintenanceRustDeskVersionStatuses.Unknown;

        static string BaseVersion(string value) => value.Split(['-', '+'], 2)[0].Trim();
        var actualBase = BaseVersion(observed);
        var expectedBase = BaseVersion(expected);
        var same = Version.TryParse(actualBase, out var actualVersion) && Version.TryParse(expectedBase, out var expectedVersion)
            ? actualVersion.Major == expectedVersion.Major && actualVersion.Minor == expectedVersion.Minor &&
              Math.Max(actualVersion.Build, 0) == Math.Max(expectedVersion.Build, 0)
            : string.Equals(actualBase, expectedBase, StringComparison.OrdinalIgnoreCase);
        return same ? RemoteMaintenanceRustDeskVersionStatuses.Match : RemoteMaintenanceRustDeskVersionStatuses.Drift;
    }

    private static string GeneratePassword() => GenerateToken(24);
    private static string GenerateToken(int bytes = 32) => Convert.ToBase64String(RandomNumberGenerator.GetBytes(bytes)).Replace('+', '-').Replace('/', '_').TrimEnd('=');
    private static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
    private static bool FixedTimeEquals(string left, string right) => CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(left), Encoding.UTF8.GetBytes(right));
    private static string? Normalize(string? value, int max) { var normalized = value?.Trim(); return string.IsNullOrWhiteSpace(normalized) ? null : normalized.Length <= max ? normalized : normalized[..max]; }
    internal static DateTime EnsureUtc(DateTime value) => value.Kind switch
    {
        DateTimeKind.Utc => value,
        DateTimeKind.Unspecified => DateTime.SpecifyKind(value, DateTimeKind.Utc),
        _ => value.ToUniversalTime()
    };
}
