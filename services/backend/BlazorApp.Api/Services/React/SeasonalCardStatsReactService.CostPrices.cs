using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    /// <summary>贺卡估算成本价的读取与维护（读：统计权限；改：控制器限定管理员）。</summary>
    public partial class SeasonalCardStatsReactService
    {
        internal const decimal MaxUnitCost = 9999m;

        public async Task<ApiResponse<List<SeasonalCardSupplierCostDto>>> GetCostPricesAsync()
        {
            var prices = await LoadCostPricesAsync();
            // 列出所有填报过的供应商，加上已设过成本价的：前者里没设的正是需要补的。
            var submittedCodes = await _db.Queryable<SeasonalCardRemainingSubmission>()
                .Where(item => !item.IsDeleted && item.LocalSupplierCode != null && item.LocalSupplierCode != "")
                .Select(item => item.LocalSupplierCode)
                .Distinct()
                .ToListAsync();
            var codes = submittedCodes
                .Concat(prices.Select(item => item.LocalSupplierCode))
                .Select(SeasonalCardBatchResolver.SupplierKey)
                .Where(code => code.Length > 0)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            if (codes.Count == 0)
            {
                return ApiResponse<List<SeasonalCardSupplierCostDto>>.OK(new List<SeasonalCardSupplierCostDto>());
            }

            var suppliers = await _db.Queryable<HBLocalSupplier>()
                .Where(item => !item.IsDeleted && codes.Contains(item.LocalSupplierCode))
                .ToListAsync();
            var names = suppliers
                .GroupBy(item => item.LocalSupplierCode, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => group.First().Name, StringComparer.OrdinalIgnoreCase);

            return ApiResponse<List<SeasonalCardSupplierCostDto>>.OK(codes
                .Select(code =>
                {
                    var own = prices
                        .Where(item => string.Equals(
                            SeasonalCardBatchResolver.SupplierKey(item.LocalSupplierCode),
                            code,
                            StringComparison.OrdinalIgnoreCase))
                        .ToList();
                    var latest = own.OrderByDescending(item => item.UpdatedAt).FirstOrDefault();
                    return new SeasonalCardSupplierCostDto
                    {
                        LocalSupplierCode = code,
                        SupplierName = names.GetValueOrDefault(code) ?? code,
                        Prices = Enum.GetValues<SeasonalCardPriceOptionType>()
                            .Select(option => new SeasonalCardCostPriceDto
                            {
                                PriceOption = option,
                                UnitCost = own.FirstOrDefault(item => item.PriceOption == option)?.UnitCost,
                            })
                            .ToList(),
                        UpdatedAt = latest?.UpdatedAt,
                        UpdatedBy = latest?.UpdatedBy,
                    };
                })
                .OrderBy(item => item.SupplierName, StringComparer.CurrentCulture)
                .ToList());
        }

        public async Task<ApiResponse<List<SeasonalCardSupplierCostDto>>> SaveCostPricesAsync(
            SaveSeasonalCardCostPricesDto request
        )
        {
            var items = request.Items ?? new List<SaveSeasonalCardCostPriceItemDto>();
            if (items.Count == 0)
            {
                return CostError("没有需要保存的成本价", "COST_PRICE_EMPTY");
            }

            foreach (var item in items)
            {
                if (string.IsNullOrWhiteSpace(item.LocalSupplierCode) || !Enum.IsDefined(item.PriceOption))
                {
                    return CostError("供应商或价格类型无效", "COST_PRICE_INVALID_KEY");
                }

                // 0 不当作有效成本：没有成本就清空，统计里会明确显示「未设置」。
                if (item.UnitCost is { } cost
                    && (cost <= 0 || cost > MaxUnitCost || decimal.Round(cost, 4) != cost))
                {
                    return CostError("成本价必须大于 0、不超过 9999，最多 4 位小数", "COST_PRICE_INVALID_VALUE");
                }
            }

            if (items
                .GroupBy(item => (item.LocalSupplierCode.Trim().ToUpperInvariant(), item.PriceOption))
                .Any(group => group.Count() > 1))
            {
                return CostError("同一供应商的同一价格类型重复提交", "COST_PRICE_DUPLICATE");
            }

            var codes = items
                .Select(item => item.LocalSupplierCode.Trim())
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            var knownCodes = (await _db.Queryable<HBLocalSupplier>()
                    .Where(item => !item.IsDeleted && codes.Contains(item.LocalSupplierCode))
                    .Select(item => item.LocalSupplierCode)
                    .ToListAsync())
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            if (codes.Any(code => !knownCodes.Contains(code)))
            {
                return CostError("供应商不存在或已删除", "SUPPLIER_NOT_FOUND");
            }

            var now = DateTime.UtcNow;
            var username = _currentUserService.GetCurrentUsername();
            await _db.Ado.BeginTranAsync();
            try
            {
                // 含软删的行：清除过的成本价再设时改回原行，唯一索引不允许另插一行。
                var existing = await _db.Queryable<SeasonalCardCostPrice>()
                    .Where(row => codes.Contains(row.LocalSupplierCode))
                    .ToListAsync();
                foreach (var item in items)
                {
                    var code = item.LocalSupplierCode.Trim();
                    var row = existing.FirstOrDefault(candidate =>
                        candidate.PriceOption == item.PriceOption
                        && string.Equals(candidate.LocalSupplierCode, code, StringComparison.OrdinalIgnoreCase));
                    if (row == null)
                    {
                        if (item.UnitCost is { } newCost)
                        {
                            await _db.Insertable(new SeasonalCardCostPrice
                            {
                                LocalSupplierCode = code,
                                PriceOption = item.PriceOption,
                                UnitCost = newCost,
                                CreatedAt = now,
                                CreatedBy = username,
                                UpdatedAt = now,
                                UpdatedBy = username,
                            }).ExecuteCommandAsync();
                        }

                        continue;
                    }

                    row.UnitCost = item.UnitCost ?? row.UnitCost;
                    row.IsDeleted = item.UnitCost == null;
                    row.UpdatedAt = now;
                    row.UpdatedBy = username;
                    await _db.Updateable(row)
                        .UpdateColumns(target => new { target.UnitCost, target.IsDeleted, target.UpdatedAt, target.UpdatedBy })
                        .ExecuteCommandAsync();
                }

                await _db.Ado.CommitTranAsync();
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }

            return await GetCostPricesAsync();
        }

        private Task<List<SeasonalCardCostPrice>> LoadCostPricesAsync() =>
            _db.Queryable<SeasonalCardCostPrice>().Where(item => !item.IsDeleted).ToListAsync();

        private static ApiResponse<List<SeasonalCardSupplierCostDto>> CostError(string message, string code) =>
            ApiResponse<List<SeasonalCardSupplierCostDto>>.Error(message, code);
    }
}
