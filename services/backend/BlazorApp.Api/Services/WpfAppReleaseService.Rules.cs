using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using SqlSugar;

namespace BlazorApp.Api.Services
{
    /// <summary>
    /// WPF 收银端推送的额外规则：默认策略（WpfUpdatePolicy）之外，指定分店或指定机器各走各的目标版本。
    /// 匹配顺序固定为：指定机器的规则 → 指定分店的规则 → 默认策略。
    /// 规则存在单独的两张表里，旧版程序看不到，回滚镜像后自动退回「只有默认策略」。
    /// </summary>
    public partial class WpfAppReleaseService
    {
        internal const string RuleScopeStores = "stores";
        internal const string RuleScopeDevices = "devices";
        private const int MaxRuleNameLength = 100;
        private const int MaxAuditUserLength = 100;

        /// <summary>
        /// 更新检查用：找出这台设备命中的额外规则。机器规则优先于分店规则；都没命中返回 null，由调用方走默认策略。
        /// 分店归属以设备本次严格认证时的当前分店代码为准，与默认策略的分店范围口径一致。
        /// 查询失败会直接抛出，让本次检查失败（收银机不更新），不能悄悄退回默认策略把钉住版本的机器推走。
        /// </summary>
        private async Task<WpfUpdateRule?> FindMatchingRuleAsync(
            string channel,
            WpfUpdateCheckDeviceIdentity deviceIdentity
        )
        {
            // 规则目标是张很小的表（一条规则几家分店 / 几台机器）：一次读出该渠道全部目标，
            // 没有任何规则时只多这一条查询就回到默认策略。
            var targets = await _db
                .Queryable<WpfUpdateRuleTarget>()
                .Where(x => x.Channel == channel)
                .ToListAsync();
            if (targets.Count == 0)
            {
                return null;
            }

            var deviceId = deviceIdentity.DeviceRegistrationId;
            Guid? ruleId = deviceId > 0
                ? targets.FirstOrDefault(target => target.DeviceRegistrationId == deviceId)?.RuleId
                : null;

            var storeCode = NormalizeOptional(deviceIdentity.StoreCode);
            if (ruleId == null && storeCode is not null && targets.Any(target => target.StoreGuid != null))
            {
                var store = await _db.Queryable<Store>().FirstAsync(x =>
                    x.StoreCode == storeCode && x.IsActive && !x.IsDeleted
                );
                var storeGuid = NormalizeOptional(store?.StoreGUID);
                if (storeGuid is not null)
                {
                    ruleId = targets
                        .FirstOrDefault(target =>
                            string.Equals(target.StoreGuid?.Trim(), storeGuid, StringComparison.OrdinalIgnoreCase)
                        )
                        ?.RuleId;
                }
            }

            if (ruleId == null)
            {
                return null;
            }

            var matchedRuleId = ruleId.Value;
            return await _db
                .Queryable<WpfUpdateRule>()
                .FirstAsync(x => x.Id == matchedRuleId && x.Channel == channel);
        }

        /// <summary>
        /// 读取渠道下全部额外规则的快照（分店范围解析成当前有效分店的分店代码），给设备列表和影响预览用。
        /// </summary>
        private async Task<List<WpfUpdateRuleSnapshot>> LoadRuleSnapshotsAsync(string channel)
        {
            var rules = await _db
                .Queryable<WpfUpdateRule>()
                .Where(x => x.Channel == channel)
                .ToListAsync();
            if (rules.Count == 0)
            {
                return new List<WpfUpdateRuleSnapshot>();
            }

            var targets = await _db
                .Queryable<WpfUpdateRuleTarget>()
                .Where(x => x.Channel == channel)
                .ToListAsync();
            var storeCodesByGuid = await LoadActiveStoreCodesByGuidAsync();
            return OrderRules(rules)
                .Select(rule => BuildRuleSnapshot(
                    rule.Id,
                    rule.Name,
                    rule.TargetVersion,
                    rule.TargetScope,
                    targets
                        .Where(target => target.RuleId == rule.Id)
                        .Select(target => target.StoreGuid),
                    targets
                        .Where(target => target.RuleId == rule.Id)
                        .Select(target => target.DeviceRegistrationId ?? 0),
                    storeCodesByGuid
                ))
                .ToList();
        }

        private static WpfUpdateRuleSnapshot BuildRuleSnapshot(
            Guid id,
            string name,
            string targetVersion,
            string scope,
            IEnumerable<string?> storeGuids,
            IEnumerable<int> deviceIds,
            IReadOnlyDictionary<string, string> storeCodesByGuid
        )
        {
            var normalizedScope = NormalizeRuleScope(scope) ?? RuleScopeStores;
            return new WpfUpdateRuleSnapshot(
                id,
                name,
                NormalizeVersionOrOriginal(targetVersion),
                normalizedScope,
                storeCodes: normalizedScope == RuleScopeStores
                    ? storeGuids
                        .Where(guid => !string.IsNullOrWhiteSpace(guid))
                        .Select(guid => storeCodesByGuid.TryGetValue(guid!.Trim(), out var code) ? code : null)
                        .Where(code => !string.IsNullOrWhiteSpace(code))
                        .Select(code => code!)
                    : null,
                deviceIds: normalizedScope == RuleScopeDevices ? deviceIds.Where(id => id > 0) : null
            );
        }

        private async Task<Dictionary<string, string>> LoadActiveStoreCodesByGuidAsync()
        {
            var stores = await _db
                .Queryable<Store>()
                .Where(store => store.IsActive && !store.IsDeleted)
                .ToListAsync();
            return stores
                .Where(store =>
                    !string.IsNullOrWhiteSpace(store.StoreGUID) && !string.IsNullOrWhiteSpace(store.StoreCode)
                )
                .GroupBy(store => store.StoreGUID.Trim(), StringComparer.OrdinalIgnoreCase)
                .ToDictionary(
                    group => group.Key,
                    group => group.First().StoreCode.Trim(),
                    StringComparer.OrdinalIgnoreCase
                );
        }

        /// <summary>规则列表：按匹配顺序排（机器规则在前、分店规则在后），带目标摘要和命中机器统计。</summary>
        public async Task<ApiResponse<WpfUpdateRuleListResponse>> GetRulesAsync(
            string? channel,
            IReadOnlyList<WpfUpdateRosterDevice>? roster
        )
        {
            var normalizedChannel = NormalizeChannel(channel);
            var rules = await _db
                .Queryable<WpfUpdateRule>()
                .Where(x => x.Channel == normalizedChannel)
                .ToListAsync();
            var targets = rules.Count == 0
                ? new List<WpfUpdateRuleTarget>()
                : await _db
                    .Queryable<WpfUpdateRuleTarget>()
                    .Where(x => x.Channel == normalizedChannel)
                    .ToListAsync();

            var response = new WpfUpdateRuleListResponse();
            foreach (var rule in OrderRules(rules))
            {
                response.Rules.Add(
                    await MapRuleAsync(rule, targets.Where(target => target.RuleId == rule.Id).ToList())
                );
            }

            if (roster is not null)
            {
                var snapshot = await GetPolicyTargetSnapshotAsync(normalizedChannel);
                ApplyRuleStats(response, snapshot, roster);
            }

            return ApiResponse<WpfUpdateRuleListResponse>.OK(response);
        }

        /// <summary>
        /// 新增（ruleId 为空）或修改一条规则。同一渠道里一家分店只能属于一条分店规则、一台机器只能属于一条机器规则；
        /// 保存后有机器会被降级时必须带 DowngradeConfirmed。规则行和目标名单在同一个事务里整体替换。
        /// </summary>
        public async Task<ApiResponse<WpfUpdateRuleDto>> SaveRuleAsync(
            string? channel,
            Guid? ruleId,
            WpfUpdateRuleRequest request,
            string currentUser,
            IReadOnlyList<WpfUpdateRosterDevice> roster
        )
        {
            var normalizedChannel = NormalizeChannel(channel);
            var draft = await ValidateRuleRequestAsync(normalizedChannel, request, verifyReleases: true);
            if (draft.Error is { } validationError)
            {
                return ApiResponse<WpfUpdateRuleDto>.Error(
                    validationError.Message, validationError.Code, validationError.Details);
            }

            var existing = ruleId is { } existingId
                ? await _db.Queryable<WpfUpdateRule>().FirstAsync(x => x.Id == existingId && x.Channel == normalizedChannel)
                : null;
            if (ruleId is not null && existing == null)
            {
                return ApiResponse<WpfUpdateRuleDto>.Error("WPF update rule does not exist.", "WPF_RULE_NOT_FOUND");
            }

            var conflicts = await FindRuleTargetConflictsAsync(normalizedChannel, existing?.Id, draft);
            if (conflicts.Count > 0)
            {
                return ApiResponse<WpfUpdateRuleDto>.Error(
                    "A target store or device already belongs to another rule.",
                    "WPF_RULE_TARGET_CONFLICT",
                    conflicts
                );
            }

            var entityId = existing?.Id ?? Guid.NewGuid();
            var impact = await ComputeRuleChangeImpactAsync(normalizedChannel, entityId, draft, roster);
            if (impact.DowngradeCount > 0 && !request.DowngradeConfirmed)
            {
                // 降级必须明确确认：名单按机器最近一次上报的版本算，和后台预览用的是同一份计算。
                return ApiResponse<WpfUpdateRuleDto>.Error(
                    "Downgrade confirmation is required.",
                    "WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED",
                    impact
                );
            }

            var now = DateTime.UtcNow;
            var user = TruncateAuditUser(currentUser);
            var entity = existing ?? new WpfUpdateRule
            {
                Id = entityId,
                Channel = normalizedChannel,
                CreatedAtUtc = now,
                CreatedBy = user,
            };
            entity.Name = draft.Name;
            entity.TargetVersion = draft.TargetVersion;
            entity.MinimumSupportedVersion = draft.MinimumSupportedVersion;
            entity.ForceUpdate = request.ForceUpdate;
            entity.TargetScope = draft.Scope;
            entity.UpdatedAtUtc = now;
            entity.UpdatedBy = user;
            var newTargets = draft.Scope == RuleScopeStores
                ? draft.StoreGuids.Select(storeGuid => new WpfUpdateRuleTarget
                {
                    Id = Guid.NewGuid(),
                    RuleId = entity.Id,
                    Channel = normalizedChannel,
                    StoreGuid = storeGuid,
                    CreatedAtUtc = now,
                }).ToList()
                : draft.DeviceIds.Select(deviceId => new WpfUpdateRuleTarget
                {
                    Id = Guid.NewGuid(),
                    RuleId = entity.Id,
                    Channel = normalizedChannel,
                    DeviceRegistrationId = deviceId,
                    CreatedAtUtc = now,
                }).ToList();

            var transaction = await _db.Ado.UseTranAsync(async () =>
            {
                if (existing == null)
                {
                    await _db.Insertable(entity).ExecuteCommandAsync();
                }
                else
                {
                    await _db.Updateable(entity).ExecuteCommandAsync();
                }

                // 目标名单整体替换：先删这条规则原来的目标，再写新的。
                await _db
                    .Deleteable<WpfUpdateRuleTarget>()
                    .Where(x => x.RuleId == entity.Id)
                    .ExecuteCommandAsync();
                await _db.Insertable(newTargets).ExecuteCommandAsync();
            });
            if (!transaction.IsSuccess)
            {
                if (IsRuleTargetUniqueViolation(transaction.ErrorException))
                {
                    // 两个人同时保存时由数据库唯一索引兜底，这里把它翻译成和业务查重一样的错误。
                    return ApiResponse<WpfUpdateRuleDto>.Error(
                        "A target store or device already belongs to another rule.",
                        "WPF_RULE_TARGET_CONFLICT"
                    );
                }

                _logger.LogError(transaction.ErrorException, "WPF 推送规则保存失败；规则 ID：{RuleId}", entity.Id);
                return ApiResponse<WpfUpdateRuleDto>.Error(
                    "WPF update rule could not be saved.",
                    "WPF_RULE_SAVE_FAILED"
                );
            }

            _logger.LogInformation(
                "WPF 推送规则已保存；渠道：{Channel}，规则：{RuleId}，目标版本：{TargetVersion}，范围：{Scope}，目标数：{TargetCount}，操作人：{User}",
                normalizedChannel, entity.Id, entity.TargetVersion, entity.TargetScope, newTargets.Count, user
            );
            return ApiResponse<WpfUpdateRuleDto>.OK(await MapRuleAsync(entity, newTargets));
        }

        /// <summary>删除一条规则；删除后有机器会降回更低的版本时必须带 downgradeConfirmed。</summary>
        public async Task<ApiResponse<bool>> DeleteRuleAsync(
            string? channel,
            Guid ruleId,
            bool downgradeConfirmed,
            string currentUser,
            IReadOnlyList<WpfUpdateRosterDevice> roster
        )
        {
            var normalizedChannel = NormalizeChannel(channel);
            var existing = await _db
                .Queryable<WpfUpdateRule>()
                .FirstAsync(x => x.Id == ruleId && x.Channel == normalizedChannel);
            if (existing == null)
            {
                return ApiResponse<bool>.Error("WPF update rule does not exist.", "WPF_RULE_NOT_FOUND");
            }

            var impact = await ComputeRuleChangeImpactAsync(normalizedChannel, ruleId, draft: null, roster);
            if (impact.DowngradeCount > 0 && !downgradeConfirmed)
            {
                return ApiResponse<bool>.Error(
                    "Downgrade confirmation is required.",
                    "WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED",
                    impact
                );
            }

            var transaction = await _db.Ado.UseTranAsync(async () =>
            {
                await _db
                    .Deleteable<WpfUpdateRuleTarget>()
                    .Where(x => x.RuleId == ruleId)
                    .ExecuteCommandAsync();
                await _db
                    .Deleteable<WpfUpdateRule>()
                    .Where(x => x.Id == ruleId)
                    .ExecuteCommandAsync();
            });
            if (!transaction.IsSuccess)
            {
                _logger.LogError(transaction.ErrorException, "WPF 推送规则删除失败；规则 ID：{RuleId}", ruleId);
                return ApiResponse<bool>.Error("WPF update rule could not be deleted.", "WPF_RULE_DELETE_FAILED");
            }

            _logger.LogInformation(
                "WPF 推送规则已删除；渠道：{Channel}，规则：{RuleId}（{RuleName}，目标版本 {TargetVersion}），操作人：{User}",
                normalizedChannel, ruleId, existing.Name, existing.TargetVersion, TruncateAuditUser(currentUser)
            );
            return ApiResponse<bool>.OK(true);
        }

        /// <summary>
        /// 只读预览：这次保存或删除之后，哪些机器会换规则、是升级还是降级。不校验安装包，不写库。
        /// </summary>
        public async Task<ApiResponse<WpfUpdateRuleImpactDto>> PreviewRuleImpactAsync(
            string? channel,
            WpfUpdateRuleImpactRequest request,
            IReadOnlyList<WpfUpdateRosterDevice> roster
        )
        {
            var normalizedChannel = NormalizeChannel(channel);
            var action = NormalizeOptional(request.Action)?.ToLowerInvariant() ?? "save";
            if (action == "delete")
            {
                if (request.RuleId is not { } deleteId)
                {
                    return ApiResponse<WpfUpdateRuleImpactDto>.Error(
                        "WPF update rule does not exist.", "WPF_RULE_NOT_FOUND");
                }

                return ApiResponse<WpfUpdateRuleImpactDto>.OK(
                    await ComputeRuleChangeImpactAsync(normalizedChannel, deleteId, draft: null, roster)
                );
            }

            if (action != "save" || request.Rule == null)
            {
                return ApiResponse<WpfUpdateRuleImpactDto>.Error(
                    "Impact preview action is invalid.", "WPF_RULE_IMPACT_ACTION_INVALID");
            }

            var draft = await ValidateRuleRequestAsync(normalizedChannel, request.Rule, verifyReleases: false);
            if (draft.Error is { } validationError)
            {
                return ApiResponse<WpfUpdateRuleImpactDto>.Error(
                    validationError.Message, validationError.Code, validationError.Details);
            }

            return ApiResponse<WpfUpdateRuleImpactDto>.OK(
                await ComputeRuleChangeImpactAsync(
                    normalizedChannel, request.RuleId ?? Guid.NewGuid(), draft, roster)
            );
        }

        /// <summary>
        /// 算一次规则改动前后的差别。draft 为 null 表示删除 ruleId 这条规则，否则表示把它新增 / 替换成 draft。
        /// </summary>
        private async Task<WpfUpdateRuleImpactDto> ComputeRuleChangeImpactAsync(
            string channel,
            Guid ruleId,
            RuleDraft? draft,
            IReadOnlyList<WpfUpdateRosterDevice> roster
        )
        {
            var before = await GetPolicyTargetSnapshotAsync(channel)
                ?? new WpfPolicyTargetSnapshot(string.Empty, "all");
            var afterRules = before.Rules.Where(rule => rule.Id != ruleId).ToList();
            if (draft is not null)
            {
                afterRules.Add(BuildRuleSnapshot(
                    ruleId,
                    draft.Name,
                    draft.TargetVersion,
                    draft.Scope,
                    draft.StoreGuids,
                    draft.DeviceIds,
                    await LoadActiveStoreCodesByGuidAsync()
                ));
            }

            var impact = ComputeRuleImpact(before, before.WithRules(afterRules), roster);
            await FillImpactStoreNamesAsync(impact);
            return impact;
        }

        /// <summary>
        /// 纯计算：逐台比较改动前后命中的规则和目标版本，只列出结果有变化的机器。
        /// 升降级按机器最近一次上报的版本和改动后的目标版本比较；没上报过版本的只计数、不进名单。
        /// </summary>
        internal static WpfUpdateRuleImpactDto ComputeRuleImpact(
            WpfPolicyTargetSnapshot before,
            WpfPolicyTargetSnapshot after,
            IReadOnlyList<WpfUpdateRosterDevice> roster
        )
        {
            var impact = new WpfUpdateRuleImpactDto();
            foreach (var device in roster)
            {
                var beforeAssignment = before.ResolveAssignment(device.DeviceRegistrationId, device.StoreCode);
                var afterAssignment = after.ResolveAssignment(device.DeviceRegistrationId, device.StoreCode);
                if (
                    beforeAssignment.Source == afterAssignment.Source
                    && beforeAssignment.RuleId == afterAssignment.RuleId
                    && SameTargetVersion(beforeAssignment.TargetVersion, afterAssignment.TargetVersion)
                )
                {
                    continue;
                }

                string change;
                if (afterAssignment.TargetVersion == null)
                {
                    change = "notTargeted";
                    impact.NotTargetedCount++;
                }
                else
                {
                    var comparison = DeviceVersionStateResolver.Compare(
                        device.AppVersion, afterAssignment.TargetVersion);
                    if (comparison == null)
                    {
                        impact.UnreportedCount++;
                        continue;
                    }

                    if (comparison < 0)
                    {
                        change = "upgrade";
                        impact.UpgradeCount++;
                    }
                    else if (comparison > 0)
                    {
                        change = "downgrade";
                        impact.DowngradeCount++;
                    }
                    else
                    {
                        change = "unchanged";
                        impact.UnchangedCount++;
                    }
                }

                impact.Items.Add(new WpfUpdateRuleImpactItemDto
                {
                    DeviceRegistrationId = device.DeviceRegistrationId,
                    SystemDeviceNumber = device.SystemDeviceNumber,
                    StoreCode = NormalizeOptional(device.StoreCode),
                    CurrentVersion = DeviceVersionStateResolver.NormalizeVersion(device.AppVersion),
                    BeforeSource = beforeAssignment.Source,
                    BeforeRuleName = beforeAssignment.RuleName,
                    BeforeTargetVersion = beforeAssignment.TargetVersion,
                    AfterSource = afterAssignment.Source,
                    AfterRuleName = afterAssignment.RuleName,
                    AfterTargetVersion = afterAssignment.TargetVersion,
                    Change = change,
                });
            }

            // 降级排最前面，后台弹窗里一眼能看到；其余按分店、机器编号排，名单稳定可对照。
            impact.Items = impact.Items
                .OrderBy(item => item.Change switch
                {
                    "downgrade" => 0,
                    "upgrade" => 1,
                    "notTargeted" => 2,
                    _ => 3,
                })
                .ThenBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                .ThenBy(item => item.SystemDeviceNumber, StringComparer.OrdinalIgnoreCase)
                .ThenBy(item => item.DeviceRegistrationId)
                .ToList();
            return impact;
        }

        private static bool SameTargetVersion(string? left, string? right)
        {
            if (left == null || right == null)
            {
                return left == right;
            }

            return DeviceVersionStateResolver.Compare(left, right) is { } comparison
                ? comparison == 0
                : string.Equals(left, right, StringComparison.OrdinalIgnoreCase);
        }

        private static void ApplyRuleStats(
            WpfUpdateRuleListResponse response,
            WpfPolicyTargetSnapshot? snapshot,
            IReadOnlyList<WpfUpdateRosterDevice> roster
        )
        {
            var statsByRule = response.Rules.ToDictionary(rule => rule.Id, _ => new WpfUpdateRuleStatsDto());
            var defaultStats = new WpfUpdateRuleStatsDto();
            if (snapshot is not null)
            {
                foreach (var device in roster)
                {
                    var assignment = snapshot.ResolveAssignment(device.DeviceRegistrationId, device.StoreCode);
                    WpfUpdateRuleStatsDto? stats = assignment.Source switch
                    {
                        WpfUpdateAssignmentSources.Rule
                            when assignment.RuleId is { } id && statsByRule.TryGetValue(id, out var ruleStats)
                            => ruleStats,
                        WpfUpdateAssignmentSources.Default => defaultStats,
                        _ => null,
                    };
                    if (stats == null)
                    {
                        response.NotTargetedCount++;
                        continue;
                    }

                    stats.Total++;
                    switch (DeviceVersionStateResolver.Compare(device.AppVersion, assignment.TargetVersion))
                    {
                        case null: stats.Unreported++; break;
                        case 0: stats.Latest++; break;
                        case < 0: stats.Behind++; break;
                        default: stats.Ahead++; break;
                    }
                }
            }

            foreach (var rule in response.Rules)
            {
                rule.Stats = statsByRule[rule.Id];
            }

            response.DefaultPolicyStats = snapshot?.HasDefaultPolicy == true ? defaultStats : null;
        }

        private async Task FillImpactStoreNamesAsync(WpfUpdateRuleImpactDto impact)
        {
            var storeCodes = impact.Items
                .Select(item => item.StoreCode)
                .Where(code => !string.IsNullOrWhiteSpace(code))
                .Select(code => code!)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            if (storeCodes.Count == 0)
            {
                return;
            }

            var stores = await _db
                .Queryable<Store>()
                .Where(store => storeCodes.Contains(store.StoreCode))
                .ToListAsync();
            var namesByCode = stores
                .Where(store => !string.IsNullOrWhiteSpace(store.StoreCode))
                .GroupBy(store => store.StoreCode.Trim(), StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => group.First().StoreName, StringComparer.OrdinalIgnoreCase);
            foreach (var item in impact.Items)
            {
                if (item.StoreCode is not null && namesByCode.TryGetValue(item.StoreCode, out var name))
                {
                    item.StoreName = name;
                }
            }
        }

        /// <summary>
        /// 规则请求的规范化与校验。版本口径与默认策略的 SetPolicyAsync 相同（那个方法保持原样不动）：
        /// 必须带最低支持版本、最低不能高于目标、两个版本都要是已启用的安装包。
        /// 预览时 verifyReleases = false，只校验格式和范围，不查安装包。
        /// </summary>
        private async Task<RuleDraft> ValidateRuleRequestAsync(
            string channel,
            WpfUpdateRuleRequest request,
            bool verifyReleases
        )
        {
            var name = NormalizeOptional(request.Name);
            if (name is null)
            {
                return RuleDraft.Failed("Rule name is required.", "WPF_RULE_NAME_REQUIRED");
            }

            if (name.Length > MaxRuleNameLength)
            {
                return RuleDraft.Failed("Rule name is too long.", "WPF_RULE_NAME_TOO_LONG");
            }

            if (!TryNormalizeVersion(request.TargetVersion, out var targetVersion))
            {
                return RuleDraft.Failed("Version must match v?major.minor.patch[.build].", "INVALID_VERSION");
            }

            if (string.IsNullOrWhiteSpace(request.MinimumSupportedVersion))
            {
                return RuleDraft.Failed(
                    "Minimum supported version is required.", "MINIMUM_SUPPORTED_VERSION_REQUIRED");
            }

            if (
                !TryNormalizeVersion(request.MinimumSupportedVersion, out var minimumVersion)
                || !TryParseVersion(targetVersion, out var parsedTarget)
                || !TryParseVersion(minimumVersion, out var parsedMinimum)
            )
            {
                return RuleDraft.Failed("Version must match v?major.minor.patch[.build].", "INVALID_VERSION");
            }

            if (parsedMinimum.CompareTo(parsedTarget) > 0)
            {
                return RuleDraft.Failed(
                    "Minimum supported version cannot be higher than target version.", "INVALID_VERSION_RANGE");
            }

            var scope = NormalizeRuleScope(request.TargetScope);
            if (scope is null)
            {
                // 「全部机器」只属于默认策略，额外规则必须指定分店或机器。
                return RuleDraft.Failed("Rule scope must be stores or devices.", "WPF_RULE_SCOPE_INVALID");
            }

            var storeGuids = (request.TargetStoreGuids ?? new List<string>())
                .Select(NormalizeOptional)
                .Where(value => value is not null)
                .Select(value => value!)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            var deviceIds = (request.TargetDeviceRegistrationIds ?? new List<int>())
                .Where(value => value > 0)
                .Distinct()
                .ToList();
            if (scope == RuleScopeStores && storeGuids.Count == 0)
            {
                return RuleDraft.Failed("Target stores are required.", "TARGET_STORES_REQUIRED");
            }

            if (scope == RuleScopeDevices && deviceIds.Count == 0)
            {
                return RuleDraft.Failed("Target devices are required.", "TARGET_DEVICES_REQUIRED");
            }

            if (verifyReleases)
            {
                var target = await FindActiveReleaseAsync(channel, targetVersion);
                if (target == null)
                {
                    return RuleDraft.Failed(
                        "Target release is not registered or is inactive.", "TARGET_RELEASE_NOT_FOUND");
                }

                if (await FindActiveReleaseAsync(channel, minimumVersion) == null)
                {
                    return RuleDraft.Failed(
                        "Minimum supported release is not registered or is inactive.",
                        "MINIMUM_SUPPORTED_RELEASE_NOT_FOUND"
                    );
                }

                // 和默认策略一样：目标安装包必须真的在对象存储里且元数据一致，才允许推给收银机。
                var targetObjectKey = NormalizeOptional(target.CosObjectKey)
                    ?? BuildCosObjectKey(target.Channel, target.Version, target.FileName);
                var artifactError = await ValidateManagedCosArtifactAsync(
                    target.DownloadUrl, targetObjectKey, target.FileSize, target.Sha256);
                if (artifactError != null)
                {
                    return RuleDraft.Failed(
                        artifactError.Value.Message, artifactError.Value.Code, artifactError.Value.Details);
                }
            }

            return new RuleDraft
            {
                Name = name,
                TargetVersion = targetVersion,
                MinimumSupportedVersion = minimumVersion,
                Scope = scope,
                StoreGuids = scope == RuleScopeStores ? storeGuids : new List<string>(),
                DeviceIds = scope == RuleScopeDevices ? deviceIds : new List<int>(),
            };
        }

        /// <summary>业务查重：这次要选的分店 / 机器是否已经在同一渠道的别的规则里。</summary>
        private async Task<List<WpfUpdateRuleTargetConflictDto>> FindRuleTargetConflictsAsync(
            string channel,
            Guid? currentRuleId,
            RuleDraft draft
        )
        {
            var otherTargets = (await _db
                    .Queryable<WpfUpdateRuleTarget>()
                    .Where(x => x.Channel == channel)
                    .ToListAsync())
                .Where(target => target.RuleId != currentRuleId)
                .ToList();
            var storeGuids = new HashSet<string>(draft.StoreGuids, StringComparer.OrdinalIgnoreCase);
            var deviceIds = new HashSet<int>(draft.DeviceIds);
            var conflicting = otherTargets
                .Where(target =>
                    (target.StoreGuid is not null && storeGuids.Contains(target.StoreGuid.Trim()))
                    || (target.DeviceRegistrationId is { } deviceId && deviceIds.Contains(deviceId))
                )
                .ToList();
            if (conflicting.Count == 0)
            {
                return new List<WpfUpdateRuleTargetConflictDto>();
            }

            var ruleIds = conflicting.Select(target => target.RuleId).Distinct().ToList();
            var ruleNames = (await _db
                    .Queryable<WpfUpdateRule>()
                    .Where(rule => ruleIds.Contains(rule.Id))
                    .ToListAsync())
                .ToDictionary(rule => rule.Id, rule => rule.Name);
            return conflicting
                .Select(target => new WpfUpdateRuleTargetConflictDto
                {
                    StoreGuid = target.StoreGuid,
                    DeviceRegistrationId = target.DeviceRegistrationId,
                    RuleId = target.RuleId,
                    RuleName = ruleNames.TryGetValue(target.RuleId, out var ruleName) ? ruleName : null,
                })
                .ToList();
        }

        private async Task<WpfUpdateRuleDto> MapRuleAsync(
            WpfUpdateRule rule,
            IReadOnlyCollection<WpfUpdateRuleTarget> targets
        )
        {
            var scope = NormalizeRuleScope(rule.TargetScope) ?? RuleScopeStores;
            // 复用默认策略的目标摘要查询：只借用它的分店 GUID / 设备注册 ID 两个字段，不落库。
            var summaryTargets = targets
                .Select(target => new WpfUpdatePolicyTarget
                {
                    StoreGuid = target.StoreGuid,
                    DeviceRegistrationId = target.DeviceRegistrationId,
                })
                .ToList();
            PolicyTargetSummaries summaries;
            try
            {
                summaries = await GetTargetSummariesAsync(scope, summaryTargets);
            }
            catch (Exception ex)
            {
                // 摘要只影响展示，读取失败不能让规则列表或已成功的保存报错。
                _logger.LogWarning(ex, "WPF 推送规则目标摘要查询失败；规则 ID：{RuleId}", rule.Id);
                summaries = new PolicyTargetSummaries();
            }

            return new WpfUpdateRuleDto
            {
                Id = rule.Id,
                Channel = rule.Channel,
                Name = rule.Name,
                TargetVersion = NormalizeVersionOrOriginal(rule.TargetVersion),
                MinimumSupportedVersion = NormalizeOptionalVersionOrOriginal(rule.MinimumSupportedVersion),
                ForceUpdate = rule.ForceUpdate,
                TargetScope = scope,
                TargetStoreGuids = GetStoreTargetGuids(scope, summaryTargets),
                TargetDeviceRegistrationIds = GetDeviceTargetIds(scope, summaryTargets),
                TargetStoreSummaries = CloneStoreSummaries(summaries.Stores),
                TargetDeviceSummaries = CloneDeviceSummaries(summaries.Devices),
                UpdatedAt = rule.UpdatedAtUtc,
                UpdatedBy = rule.UpdatedBy,
            };
        }

        /// <summary>列表顺序就是匹配顺序：机器规则在前、分店规则在后；同一级按创建时间排，顺序稳定。</summary>
        private static IEnumerable<WpfUpdateRule> OrderRules(IEnumerable<WpfUpdateRule> rules)
        {
            return rules
                .OrderBy(rule => NormalizeRuleScope(rule.TargetScope) == RuleScopeDevices ? 0 : 1)
                .ThenBy(rule => rule.CreatedAtUtc)
                .ThenBy(rule => rule.Id);
        }

        private static string? NormalizeRuleScope(string? scope)
        {
            return NormalizeOptional(scope)?.ToLowerInvariant() switch
            {
                RuleScopeStores => RuleScopeStores,
                RuleScopeDevices => RuleScopeDevices,
                _ => null,
            };
        }

        private static string TruncateAuditUser(string? user)
        {
            var normalized = NormalizeOptional(user) ?? "System";
            return normalized.Length <= MaxAuditUserLength ? normalized : normalized[..MaxAuditUserLength];
        }

        private static bool IsRuleTargetUniqueViolation(Exception? exception)
        {
            // 不引用具体数据库驱动的异常类型：只认我们自己那两个唯一索引的名字。
            for (var current = exception; current is not null; current = current.InnerException)
            {
                if (current.Message.Contains("UX_WpfUpdateRuleTarget_", StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }

            return false;
        }

        /// <summary>校验通过后的规则草稿；Error 不为空表示校验失败。</summary>
        private sealed class RuleDraft
        {
            public (string Message, string Code, object? Details)? Error { get; init; }
            public string Name { get; init; } = string.Empty;
            public string TargetVersion { get; init; } = string.Empty;
            public string MinimumSupportedVersion { get; init; } = string.Empty;
            public string Scope { get; init; } = RuleScopeStores;
            public List<string> StoreGuids { get; init; } = new();
            public List<int> DeviceIds { get; init; } = new();

            public static RuleDraft Failed(string message, string code, object? details = null)
            {
                return new RuleDraft { Error = (message, code, details) };
            }
        }
    }
}
