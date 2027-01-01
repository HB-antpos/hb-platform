using BlazorApp.Api.Utils;
using System.Data.Common;
using System.Diagnostics;
using System.Linq;
using AutoMapper;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.PosmSalesOrders;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using SqlSugar;

namespace BlazorApp.Api.Services.React
{
    public class PosmSalesOrderReactService : IPosmSalesOrderReactService
    {
        private readonly POSMSqlSugarContext _posmContext;
        private readonly SqlSugarContext _context;
        private readonly IMapper _mapper;
        private readonly ILogger<PosmSalesOrderReactService> _logger;

        /// <summary>列表总耗时达到该值时记 Warning，进入中心日志表，便于盯住 3 秒目标。</summary>
        private const long SlowListWarningMilliseconds = 2000;

        /// <summary>导出一次要取几千单的明细，按这么多单、这么多个商品一批分开查。</summary>
        private const int OrdersPerQuery = 500;
        private const int CodesPerQuery = 1000;

        public PosmSalesOrderReactService(
            POSMSqlSugarContext posmContext,
            SqlSugarContext context,
            IMapper mapper,
            ILogger<PosmSalesOrderReactService> logger
        )
        {
            _posmContext = posmContext;
            _context = context;
            _mapper = mapper;
            _logger = logger;
        }

        public async Task<PosmSalesOrderListResultDto> GetSalesOrderListAsync(
            PosmSalesOrderQueryParams queryParams
        )
        {
            var stopwatch = Stopwatch.StartNew();
            var pageNumber = Math.Max(1, queryParams.PageNumber);
            // 限制单页上限，避免异常请求生成过大的 SQL Take 和响应体。
            var pageSize = queryParams.PageSize > 0 ? Math.Min(queryParams.PageSize, 1000) : 20;
            // 先用 long 计算再限制到 int 上限，避免极大页码乘法溢出为负数。
            var requestedSkip = ((long)pageNumber - 1L) * pageSize;
            var safeSkip = (int)Math.Min(requestedSkip, int.MaxValue);

            var (page, match, path) = await QueryPageAsync(queryParams, safeSkip, pageSize);
            var queryMilliseconds = stopwatch.ElapsedMilliseconds;

            var items = page.Rows;
            await EnrichPageAsync(items, match);
            await FillStoreInfoAsync(items);
            var total = CountOrders(page, queryParams);

            stopwatch.Stop();
            if (stopwatch.ElapsedMilliseconds >= SlowListWarningMilliseconds)
            {
                _logger.LogWarning(
                    "[posm-sales-order-list-perf] path={Path} days={Days} branch={Branch} keyword={HasKeyword} codes={CodeCount} total={Total} queryMs={QueryMs} totalMs={TotalMs}",
                    path,
                    queryParams.StartDate.HasValue && queryParams.EndDate.HasValue
                        ? PosmSalesOrderListRules.CountDays(queryParams.StartDate.Value, queryParams.EndDate.Value)
                        : 0,
                    PosmSalesOrderListRules.IsSingleBranch(queryParams),
                    match != null,
                    match?.ProductCodes.Count ?? 0,
                    total,
                    queryMilliseconds,
                    stopwatch.ElapsedMilliseconds
                );
            }

            return new PosmSalesOrderListResultDto
            {
                Items = items,
                Total = total,
                PageNumber = pageNumber,
                PageSize = pageSize,
                Summary = page.Summary.OrderBy(row => row.Status).ToList(),
            };
        }

        public async Task<List<PosmSalesOrderDetailResponse>> GetSalesOrderExportAsync(PosmSalesOrderQueryParams queryParams)
        {
            var (page, _, _) = await QueryPageAsync(queryParams, 0, PosmSalesOrderListRules.MaxExportOrders);
            var total = CountOrders(page, queryParams);
            if (total > PosmSalesOrderListRules.MaxExportOrders)
            {
                throw new PosmSalesOrderQueryRejectedException(
                    PosmSalesOrderListRules.ErrorExportTooManyOrders,
                    $"当前条件有 {total} 单，一次最多导出 {PosmSalesOrderListRules.MaxExportOrders} 单；请缩短日期或选择分店。"
                );
            }

            var orders = page.Rows.Where(order => !string.IsNullOrWhiteSpace(order.OrderGuid)).ToList();
            await FillStoreInfoAsync(orders);
            var saleLines = await LoadSaleLinesAsync(orders.Select(order => order.OrderGuid!));
            var salesByOrder = saleLines.ToLookup(line => line.OrderGuid, _mapper.Map<PosmSalesOrderDetailDto>, StringComparer.OrdinalIgnoreCase);
            var returnsByOrder = await LoadReturnLinesAsync(orders, saleLines);
            await FillProductInfoAsync(
                salesByOrder.SelectMany(lines => lines).Concat(returnsByOrder.SelectMany(lines => lines)).ToList()
            );
            return orders
                .Select(order =>
                {
                    var sales = salesByOrder[order.OrderGuid!].ToList();
                    var returns = returnsByOrder[order.OrderGuid!].ToList();
                    order.HasRefundItems = order.Status == PosmSalesOrderListRules.RefundOrderStatus
                        || returns.Count > 0
                        || sales.Any(line => line.Quantity < 0);
                    return new PosmSalesOrderDetailResponse
                    {
                        Order = order,
                        OrderDetails = sales,
                        ReturnDetails = returns,
                    };
                })
                .ToList();
        }

        /// <summary>按筛选条件取一页订单和按状态汇总，列表和导出共用。没有关键词时 Match 为空。</summary>
        private async Task<(PosmSalesOrderListPage Page, KeywordMatch? Match, string Path)> QueryPageAsync(
            PosmSalesOrderQueryParams queryParams,
            int skip,
            int take
        )
        {
            var keyword = queryParams.Keyword?.Trim();
            if (string.IsNullOrEmpty(keyword))
            {
                keyword = null;
            }
            // 关键词先在商品主档解析成商品编码；过宽时抛出拒绝异常，由控制器提示用户收窄。
            var match = keyword == null ? null : await ResolveKeywordAsync(keyword);

            // POS 写入的 OrderTime 是门店本地墙钟时间（非 UTC），日期与时段边界一律按墙钟直接比较。
            if (_posmContext.Db.CurrentConnectionConfig.DbType == DbType.SqlServer)
            {
                var command = PosmSalesOrderSqlServerListQuery.Build(
                    queryParams,
                    keyword,
                    match?.ProductCodes,
                    skip,
                    take,
                    match?.SetChildren,
                    HasSetMarks(match)
                );
                var page = await PosmSalesOrderSqlServerListQuery.ExecuteAsync(
                    (DbConnection)_posmContext.Db.Ado.Connection,
                    command
                );
                return (page, match, command.Path);
            }

            // 非 SQL Server（测试用 SQLite）走 SqlSugar 表达式，筛选与关键词口径与上面一致。
            return (await QueryWithSugarAsync(queryParams, keyword, match, skip, take), match, "sugar");
        }

        /// <summary>关键词对上了套装子项、收银库又记着每行卖的是哪个子项时，才需要去读那几列。</summary>
        private bool HasSetMarks(KeywordMatch? match) =>
            match is { SetChildren.Count: > 0 } && PosmSetSaleColumns.Exist(_posmContext.Db);

        /// <summary>汇总不受状态筛选影响；总数只算当前状态。</summary>
        private static int CountOrders(PosmSalesOrderListPage page, PosmSalesOrderQueryParams queryParams)
        {
            int? statusFilter = queryParams.OrderType.HasValue && queryParams.OrderType.Value != OrderType.All
                ? (int)queryParams.OrderType.Value
                : null;
            return page.Summary
                .Where(row => statusFilter == null || row.Status == statusFilter)
                .Sum(row => row.OrderCount);
        }

        /// <summary>
        /// SqlSugar 表达式版本（测试用 SQLite）：订单级条件 → 关键词 → 明细聚合 → 汇总与分页。
        /// 状态筛选只作用于分页，汇总保留全部状态，与 SQL Server 批处理一致。
        /// </summary>
        private async Task<PosmSalesOrderListPage> QueryWithSugarAsync(
            PosmSalesOrderQueryParams queryParams,
            string? keyword,
            KeywordMatch? match,
            int skip,
            int pageSize
        )
        {
            var baseQuery = _posmContext
                .Db.Queryable<SalesOrder>()
                .LeftJoin<SalesOrderDetail>((o, d) => o.OrderGuid == d.OrderGuid);

            if (queryParams.StartDate.HasValue)
            {
                var start = queryParams.StartDate.Value.Date;
                baseQuery = baseQuery.Where(o => o.OrderTime >= start);
            }
            if (queryParams.EndDate.HasValue)
            {
                var endExclusive = queryParams.EndDate.Value.Date.AddDays(1);
                baseQuery = baseQuery.Where(o => o.OrderTime < endExclusive);
            }
            if (queryParams.TimeStart.HasValue)
            {
                var startSeconds = (int)queryParams.TimeStart.Value.TotalSeconds;
                baseQuery = baseQuery.Where(o =>
                    o.OrderTime.HasValue
                    && o.OrderTime.Value.Hour * 3600
                        + o.OrderTime.Value.Minute * 60
                        + o.OrderTime.Value.Second
                        >= startSeconds
                );
            }
            if (queryParams.TimeEnd.HasValue)
            {
                var endSeconds = (int)queryParams.TimeEnd.Value.TotalSeconds;
                baseQuery = baseQuery.Where(o =>
                    o.OrderTime.HasValue
                    && o.OrderTime.Value.Hour * 3600
                        + o.OrderTime.Value.Minute * 60
                        + o.OrderTime.Value.Second
                        <= endSeconds
                );
            }
            if (!string.IsNullOrWhiteSpace(queryParams.BranchCode))
            {
                baseQuery = baseQuery.Where(o => o.BranchCode == queryParams.BranchCode);
            }
            if (queryParams.BranchCodes != null && queryParams.BranchCodes.Any())
            {
                baseQuery = baseQuery.Where(o =>
                    o.BranchCode != null && queryParams.BranchCodes.Contains(o.BranchCode)
                );
            }
            if (!string.IsNullOrWhiteSpace(queryParams.DeviceCode))
            {
                baseQuery = baseQuery.Where(o => o.DeviceCode == queryParams.DeviceCode);
            }
            var refundFilter = PosmSalesOrderListRules.NormalizeRefundFilter(queryParams.RefundFilter);
            if (refundFilter != null)
            {
                // 与 SQL Server 路径同口径：退款单（Status=3）或订单里夹带了退货记录；退货记录表很小，先取出订单号集合。
                var returnOrderGuids = await LoadReturnOrderGuidsAsync(null);
                baseQuery = baseQuery.Where(o =>
                    o.Status == PosmSalesOrderListRules.RefundOrderStatus
                    || (o.OrderGuid != null && returnOrderGuids.Contains(o.OrderGuid))
                );
                if (refundFilter == PosmSalesOrderListRules.RefundFilterPartial)
                {
                    baseQuery = baseQuery.Where(o =>
                        SqlFunc.IsNull(SqlFunc.IIF(o.ActualAmount != null && o.ActualAmount != 0, o.ActualAmount, o.TotalAmount), 0) >= 0
                    );
                }
                else if (refundFilter == PosmSalesOrderListRules.RefundFilterFull)
                {
                    baseQuery = baseQuery.Where(o =>
                        SqlFunc.IIF(o.ActualAmount != null && o.ActualAmount != 0, o.ActualAmount, o.TotalAmount) < 0
                    );
                }
            }
            if (!string.IsNullOrWhiteSpace(queryParams.OrderGuidKeyword))
            {
                var orderGuidKeyword = queryParams.OrderGuidKeyword.Trim();
                baseQuery = baseQuery.Where(o =>
                    o.OrderGuid != null && o.OrderGuid.Contains(orderGuidKeyword)
                );
            }
            if (!string.IsNullOrWhiteSpace(queryParams.DeviceCodeKeyword))
            {
                var deviceCodeKeyword = queryParams.DeviceCodeKeyword.Trim();
                baseQuery = baseQuery.Where(o =>
                    o.DeviceCode != null && o.DeviceCode.Contains(deviceCodeKeyword)
                );
            }
            if (queryParams.ItemCountMin.HasValue)
                baseQuery = baseQuery.Where(o => o.ItemCount >= queryParams.ItemCountMin.Value);
            if (queryParams.ItemCountMax.HasValue)
                baseQuery = baseQuery.Where(o => o.ItemCount <= queryParams.ItemCountMax.Value);
            if (queryParams.TotalAmountMin.HasValue)
                baseQuery = baseQuery.Where(o => o.TotalAmount >= queryParams.TotalAmountMin.Value);
            if (queryParams.TotalAmountMax.HasValue)
                baseQuery = baseQuery.Where(o => o.TotalAmount <= queryParams.TotalAmountMax.Value);
            if (queryParams.DiscountAmountMin.HasValue)
                baseQuery = baseQuery.Where(o => o.DiscountAmount >= queryParams.DiscountAmountMin.Value);
            if (queryParams.DiscountAmountMax.HasValue)
                baseQuery = baseQuery.Where(o => o.DiscountAmount <= queryParams.DiscountAmountMax.Value);
            if (queryParams.ActualPayMin.HasValue)
            {
                // SQLite 的 decimal 表达式参数会按文本绑定，这里转 double 比较；SQL Server 路径保持 decimal 精度。
                var actualPayMin = (double)queryParams.ActualPayMin.Value;
                baseQuery = baseQuery.Where(o =>
                    SqlFunc.ToDouble(o.TotalAmount) - SqlFunc.ToDouble(o.DiscountAmount) >= actualPayMin
                );
            }
            if (queryParams.ActualPayMax.HasValue)
            {
                var actualPayMax = (double)queryParams.ActualPayMax.Value;
                baseQuery = baseQuery.Where(o =>
                    SqlFunc.ToDouble(o.TotalAmount) - SqlFunc.ToDouble(o.DiscountAmount) <= actualPayMax
                );
            }

            if (keyword != null)
            {
                // 口径与 SQL Server 批处理一致：关键词像订单号片段时匹配订单号；商品按主档解析出的编码（含关键词本身）匹配明细。
                var codes = match?.ProductCodes ?? new List<string> { keyword };
                var setChildOrderGuids = await LoadSetChildOrderGuidsAsync(match);
                if (PosmSalesOrderListRules.IsOrderNumberFragment(keyword))
                {
                    baseQuery = baseQuery.Where((o, d) =>
                        (o.OrderGuid != null && o.OrderGuid.Contains(keyword))
                        || (o.OrderGuid != null && setChildOrderGuids.Contains(o.OrderGuid))
                        || SqlFunc
                            .Subqueryable<SalesOrderDetail>()
                            .Where(detail => detail.OrderGuid == o.OrderGuid && codes.Contains(detail.ProductCode))
                            .Any()
                    );
                }
                else
                {
                    baseQuery = baseQuery.Where((o, d) =>
                        (o.OrderGuid != null && setChildOrderGuids.Contains(o.OrderGuid))
                        || SqlFunc
                            .Subqueryable<SalesOrderDetail>()
                            .Where(detail => detail.OrderGuid == o.OrderGuid && codes.Contains(detail.ProductCode))
                            .Any()
                    );
                }
            }

            var grouped = baseQuery
                .GroupBy(
                    (o, d) =>
                        new
                        {
                            o.OrderGuid,
                            o.OrderTime,
                            o.BranchCode,
                            o.DeviceCode,
                            o.TotalAmount,
                            o.DiscountAmount,
                            o.ActualAmount,
                            o.ItemCount,
                            o.Status,
                        }
                )
                .Select(
                    (o, d) =>
                        new PosmSalesOrderDto
                        {
                            OrderGuid = o.OrderGuid,
                            OrderTime = o.OrderTime,
                            BranchCode = o.BranchCode,
                            DeviceCode = o.DeviceCode,
                            TotalAmount = o.TotalAmount,
                            DiscountAmount = o.DiscountAmount,
                            ActualAmount = o.ActualAmount,
                            ItemCount = o.ItemCount,
                            Status = o.Status,
                            SkuCount = SqlFunc.AggregateDistinctCount(d.ProductCode),
                            QuantityTotal = SqlFunc.AggregateSum(d.Quantity),
                        }
                )
                .MergeTable();

            // 种数、件数是明细聚合值，必须在 GroupBy/Select 之后过滤。
            if (queryParams.SkuCountMin.HasValue)
                grouped = grouped.Where(o => o.SkuCount >= queryParams.SkuCountMin.Value);
            if (queryParams.SkuCountMax.HasValue)
                grouped = grouped.Where(o => o.SkuCount <= queryParams.SkuCountMax.Value);
            if (queryParams.QuantityMin.HasValue)
                grouped = grouped.Where(o => o.QuantityTotal >= queryParams.QuantityMin.Value);
            if (queryParams.QuantityMax.HasValue)
                grouped = grouped.Where(o => o.QuantityTotal <= queryParams.QuantityMax.Value);

            var summaryRows = await grouped
                .Clone()
                .GroupBy(o => o.Status)
                .Select(o => new SugarSummaryRow
                {
                    Status = o.Status,
                    OrderCount = SqlFunc.AggregateCount(o.OrderGuid),
                    TotalAmount = SqlFunc.AggregateSum(o.TotalAmount),
                    DiscountAmount = SqlFunc.AggregateSum(o.DiscountAmount),
                })
                .ToListAsync();
            var summary = summaryRows
                .Select(row => new PosmSalesOrderStatusSummaryDto
                {
                    Status = row.Status,
                    OrderCount = row.OrderCount,
                    TotalAmount = row.TotalAmount ?? 0m,
                    DiscountAmount = row.DiscountAmount ?? 0m,
                })
                .ToList();

            var pageQuery = grouped.Clone();
            if (queryParams.OrderType.HasValue && queryParams.OrderType.Value != OrderType.All)
            {
                var status = (int)queryParams.OrderType.Value;
                pageQuery = pageQuery.Where(o => o.Status == status);
            }

            var (sortField, descending) = PosmSalesOrderSqlServerListQuery.NormalizeSort(
                queryParams.SortField,
                queryParams.SortDirection
            );
            var orderByType = descending ? OrderByType.Desc : OrderByType.Asc;
            // 排序字段仅允许白名单，非法字段统一回退到下单时间升序，避免动态 SQL 注入。
            pageQuery = sortField switch
            {
                "orderguid" => pageQuery.OrderBy(o => o.OrderGuid, orderByType),
                "branchcode" => pageQuery.OrderBy(o => o.BranchCode, orderByType),
                "devicecode" => pageQuery.OrderBy(o => o.DeviceCode, orderByType),
                "skucount" => pageQuery.OrderBy(o => o.SkuCount, orderByType),
                "quantity" => pageQuery.OrderBy(o => o.QuantityTotal, orderByType),
                "itemcount" => pageQuery.OrderBy(o => o.ItemCount, orderByType),
                "totalamount" => pageQuery.OrderBy(o => o.TotalAmount, orderByType),
                "discountamount" => pageQuery.OrderBy(o => o.DiscountAmount, orderByType),
                "actualpay" => pageQuery.OrderBy(o => o.TotalAmount - o.DiscountAmount, orderByType),
                _ => pageQuery.OrderBy(o => o.OrderTime, orderByType),
            };
            pageQuery = pageQuery.OrderBy(o => o.OrderGuid, OrderByType.Asc);

            var rows = await pageQuery.Skip(skip).Take(pageSize).ToListAsync();
            return new PosmSalesOrderListPage(summary, rows);
        }

        private sealed class SugarSummaryRow
        {
            public int? Status { get; set; }
            public int OrderCount { get; set; }
            public decimal? TotalAmount { get; set; }
            public decimal? DiscountAmount { get; set; }
        }

        /// <summary>
        /// 只为当前页补齐种数、件数、命中商品与支付方式：两次按订单号的小查询，
        /// 替代原先对整个日期范围 JOIN 明细后 GROUP BY。
        /// </summary>
        private async Task EnrichPageAsync(List<PosmSalesOrderDto> items, KeywordMatch? match)
        {
            var guids = items
                .Select(item => item.OrderGuid)
                .Where(guid => !string.IsNullOrWhiteSpace(guid))
                .Cast<string>()
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            if (guids.Count == 0)
            {
                return;
            }

            var detailRows = await LoadDetailRowsAsync(guids);
            var detailsByOrder = detailRows
                .GroupBy(row => row.OrderGuid ?? string.Empty, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => group.ToList(), StringComparer.OrdinalIgnoreCase);

            Dictionary<string, List<PosmSalesOrderMatchedProductDto>>? matchedByOrder = null;
            if (match != null)
            {
                matchedByOrder = await BuildMatchedProductsAsync(detailRows, match);
            }

            foreach (var item in items)
            {
                var rows = item.OrderGuid != null && detailsByOrder.TryGetValue(item.OrderGuid, out var found)
                    ? found
                    : new List<DetailRow>();
                // 种数按商品编码去重（与 SQL Server 不区分大小写的 COUNT(DISTINCT) 一致）；件数是数量之和，不是明细行数。
                item.SkuCount = rows
                    .Select(row => row.ProductCode)
                    .Where(code => code != null)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .Count();
                item.QuantityTotal = rows.Sum(row => row.Quantity ?? 0);
                if (matchedByOrder != null)
                {
                    item.MatchedProducts = item.OrderGuid != null && matchedByOrder.TryGetValue(item.OrderGuid, out var matched)
                        ? matched
                        : new List<PosmSalesOrderMatchedProductDto>();
                }
            }

            try
            {
                // 含退货商品：退款单本身，或订单里夹带了退货记录；只按当前页订单号查小表。
                var returnOrderGuids = await LoadReturnOrderGuidsAsync(guids);
                foreach (var item in items)
                {
                    item.HasRefundItems = item.Status == PosmSalesOrderListRules.RefundOrderStatus
                        || (item.OrderGuid != null && returnOrderGuids.Contains(item.OrderGuid));
                }
            }
            catch (Exception ex)
            {
                // 退货标记只是展示增强：查询失败时退款单仍按状态标出，其余订单不标，不能让列表失败。
                _logger.LogError(ex, "查询收银记录退货标记失败，列表仅按退款状态标记");
                foreach (var item in items)
                {
                    item.HasRefundItems = item.Status == PosmSalesOrderListRules.RefundOrderStatus;
                }
            }

            try
            {
                var payments = await _posmContext
                    .Db.Queryable<PaymentDetail>()
                    .Where(payment => payment.OrderGuid != null && guids.Contains(payment.OrderGuid))
                    .Select(payment => new { payment.OrderGuid, payment.PaymentMethod })
                    .ToListAsync();
                var methodsByOrder = payments
                    .GroupBy(payment => payment.OrderGuid ?? string.Empty, StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(
                        group => group.Key,
                        group => group.Select(payment => payment.PaymentMethod).Distinct().OrderBy(method => method).ToList(),
                        StringComparer.OrdinalIgnoreCase
                    );
                foreach (var item in items)
                {
                    item.PaymentMethods = item.OrderGuid != null && methodsByOrder.TryGetValue(item.OrderGuid, out var methods)
                        ? methods
                        : new List<int>();
                }
            }
            catch (Exception ex)
            {
                // 支付方式只是展示增强，查询失败不能让整个列表失败。
                _logger.LogError(ex, "查询收银记录支付方式失败，列表将不显示支付方式");
            }
        }

        /// <summary>
        /// 取有退货记录的订单号集合（sales_return_record.ReturnOrderGuid，不区分大小写）。
        /// orderGuids 为 null 时取全表（表只有约 1.3 万行，仅测试用的 SQLite 路径使用）；否则只查给定订单。
        /// </summary>
        private async Task<HashSet<string>> LoadReturnOrderGuidsAsync(List<string>? orderGuids)
        {
            var query = _posmContext.Db.Queryable<SalesReturnRecord>()
                .Where(record => record.ReturnOrderGuid != null && record.ReturnOrderGuid != string.Empty);
            if (orderGuids != null)
            {
                query = query.Where(record => orderGuids.Contains(record.ReturnOrderGuid));
            }
            var found = await query.Select(record => record.ReturnOrderGuid).Distinct().ToListAsync();
            return new HashSet<string>(found, StringComparer.OrdinalIgnoreCase);
        }

        private sealed class DetailRow
        {
            public string? OrderDetailGuid { get; set; }
            public string? OrderGuid { get; set; }
            public string? ProductCode { get; set; }
            public int? Quantity { get; set; }
        }

        private sealed class DetailTextRow
        {
            public string? OrderDetailGuid { get; set; }
            public string? OrderGuid { get; set; }
            public string? ProductCode { get; set; }
            public string? ProductName { get; set; }
            public string? Barcode { get; set; }
            public byte? SetSaleKind { get; set; }
            public string? SetCodeId { get; set; }
            public string? SetItemNumber { get; set; }
        }

        /// <summary>关键词对上的商品：ProductCodes 是整个商品都算命中的编码；SetChildren 是只有某个子项对上的套装。</summary>
        private sealed record KeywordMatch(List<string> ProductCodes, List<PosmSalesOrderSetChild> SetChildren)
        {
            private readonly ILookup<string, PosmSalesOrderSetChild> _childrenByProduct =
                SetChildren.ToLookup(child => child.ProductCode, StringComparer.OrdinalIgnoreCase);

            public bool HasChildOf(string productCode) => _childrenByProduct.Contains(productCode);

            /// <summary>这一行明细卖的是不是对上的那几个子项之一。</summary>
            public bool IsChildSale(DetailTextRow? line) =>
                line?.ProductCode != null
                && _childrenByProduct[line.ProductCode].Any(child => child.IsSoldBy(line.SetSaleKind, line.SetCodeId, line.Barcode));
        }

        /// <summary>
        /// 只取订单号索引已覆盖的列（编码、数量、明细主键），不回聚簇索引：
        /// 生产冷缓存下带商品名、条码的同一查询要 1.8 秒（157 次物理读），覆盖列只读索引页。
        /// </summary>
        private Task<List<DetailRow>> LoadDetailRowsAsync(List<string> guids) =>
            _posmContext
                .Db.Queryable<SalesOrderDetail>()
                .Where(detail => guids.Contains(detail.OrderGuid))
                .Select(detail => new DetailRow
                {
                    OrderDetailGuid = detail.OrderDetailGuid,
                    OrderGuid = detail.OrderGuid,
                    ProductCode = detail.ProductCode,
                    Quantity = detail.Quantity,
                })
                .ToListAsync();

        /// <param name="withSetMarks">连收单时记的套装子项一起取；收银库还没加那几列时不能取。</param>
        private static Task<List<DetailTextRow>> SelectTextRowsAsync(ISugarQueryable<SalesOrderDetail> lines, bool withSetMarks)
        {
            var (kind, setCodeId, setItemNumber) = PosmSetSaleColumns.Select(withSetMarks);
            return lines
                .Select(detail => new DetailTextRow
                {
                    OrderDetailGuid = detail.OrderDetailGuid,
                    OrderGuid = detail.OrderGuid,
                    ProductCode = detail.ProductCode,
                    ProductName = detail.ProductName,
                    Barcode = detail.Barcode,
                    SetSaleKind = SqlFunc.MappingColumn<byte?>(kind),
                    SetCodeId = SqlFunc.MappingColumn<string>(setCodeId),
                    SetItemNumber = SqlFunc.MappingColumn<string>(setItemNumber),
                })
                .ToListAsync();
        }

        /// <summary>卖过命中子项的订单号。只有测试用的 SQLite 路径用它，生产在 SQL 批处理里按同一个判断算。</summary>
        private async Task<List<string>> LoadSetChildOrderGuidsAsync(KeywordMatch? match)
        {
            if (match is not { SetChildren.Count: > 0 })
            {
                return [];
            }
            var productCodes = match.SetChildren.Select(child => child.ProductCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var lines = await SelectTextRowsAsync(
                _posmContext.Db.Queryable<SalesOrderDetail>().Where(detail => productCodes.Contains(detail.ProductCode)),
                HasSetMarks(match)
            );
            return lines
                .Where(line => line.OrderGuid != null && match.IsChildSale(line))
                .Select(line => line.OrderGuid!)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        /// <summary>
        /// 明细行中编码属于关键词解析结果的即为命中商品；同一订单同一商品多行（不同折扣）合并并累计数量。
        /// 关键词只对上套装里某个子项的，只算卖的是这个子项的行，并带上小票行上记的子项货号。
        /// </summary>
        private async Task<Dictionary<string, List<PosmSalesOrderMatchedProductDto>>> BuildMatchedProductsAsync(
            List<DetailRow> detailRows,
            KeywordMatch match
        )
        {
            var codeSet = new HashSet<string>(match.ProductCodes, StringComparer.OrdinalIgnoreCase);
            var hits = detailRows
                .Where(row => row.OrderGuid != null && row.ProductCode != null
                    && (codeSet.Contains(row.ProductCode) || match.HasChildOf(row.ProductCode)))
                .ToList();
            var result = new Dictionary<string, List<PosmSalesOrderMatchedProductDto>>(StringComparer.OrdinalIgnoreCase);
            if (hits.Count == 0)
            {
                return result;
            }

            var masters = await LookupProductMastersAsync(hits.Select(row => row.ProductCode!));
            // 商品名、条码只为命中的明细行按主键取，行数通常只有几十。
            var hitIds = hits
                .Select(row => row.OrderDetailGuid)
                .Where(id => !string.IsNullOrEmpty(id))
                .Cast<string>()
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            var texts = hitIds.Count == 0
                ? new Dictionary<string, DetailTextRow>(StringComparer.OrdinalIgnoreCase)
                : (await SelectTextRowsAsync(
                    _posmContext.Db.Queryable<SalesOrderDetail>().Where(detail => hitIds.Contains(detail.OrderDetailGuid)),
                    HasSetMarks(match)
                ))
                    .Where(row => row.OrderDetailGuid != null)
                    .GroupBy(row => row.OrderDetailGuid!, StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(group => group.Key, group => group.First(), StringComparer.OrdinalIgnoreCase);
            DetailTextRow? TextOf(DetailRow row) =>
                row.OrderDetailGuid != null && texts.TryGetValue(row.OrderDetailGuid, out var text) ? text : null;
            if (match.SetChildren.Count > 0)
            {
                hits = hits.Where(row => codeSet.Contains(row.ProductCode!) || match.IsChildSale(TextOf(row))).ToList();
            }

            foreach (var orderGroup in hits.GroupBy(row => row.OrderGuid!, StringComparer.OrdinalIgnoreCase))
            {
                result[orderGroup.Key] = orderGroup
                    .GroupBy(row => row.ProductCode!, StringComparer.OrdinalIgnoreCase)
                    .SelectMany(productGroup => productGroup
                        .GroupBy(row => match.HasChildOf(productGroup.Key) ? TextOf(row)?.SetItemNumber ?? string.Empty : string.Empty)
                        .Select(rows => new PosmSalesOrderMatchedProductDto
                        {
                            ProductCode = productGroup.Key,
                            ItemNumber = masters.TryGetValue(productGroup.Key, out var master) ? master.ItemNumber : null,
                            SetItemNumber = rows.Key.Length == 0 ? null : rows.Key,
                            ProductName = rows
                                .Select(row => TextOf(row)?.ProductName)
                                .FirstOrDefault(name => !string.IsNullOrWhiteSpace(name)),
                            Barcode = rows
                                .Select(row => TextOf(row)?.Barcode)
                                .FirstOrDefault(barcode => !string.IsNullOrWhiteSpace(barcode)),
                            Quantity = rows.Sum(row => row.Quantity ?? 0),
                        }))
                    .ToList();
            }
            return result;
        }

        private async Task FillStoreInfoAsync(List<PosmSalesOrderDto> items)
        {
            try
            {
                var storeCodes = items
                    .Where(i => !string.IsNullOrEmpty(i.BranchCode))
                    .Select(i => i.BranchCode)
                    .Distinct()
                    .ToList();
                if (!storeCodes.Any())
                {
                    return;
                }

                var stores = await _context
                    .Db.Queryable<Store>()
                    .Where(s => storeCodes.Contains(s.StoreCode) && !s.IsDeleted)
                    .ToListAsync();
                var storeDict = stores.ToDictionary(
                    s => s.StoreCode,
                    s => new
                    {
                        s.StoreName,
                        s.ABN,
                        s.BrandName,
                    }
                );
                foreach (var item in items)
                {
                    if (
                        !string.IsNullOrEmpty(item.BranchCode)
                        && storeDict.TryGetValue(item.BranchCode, out var store)
                    )
                    {
                        item.BranchName = store.StoreName;
                        item.ABN = store.ABN;
                        item.BrandName = store.BrandName;
                    }
                }
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "查询分店信息失败，将只显示分店代码");
            }
        }

        public async Task<Dictionary<string, List<PosmSalesOrderMatchedProductDto>>> GetMatchedProductsAsync(
            IReadOnlyCollection<string> orderGuids,
            string keyword
        )
        {
            var normalizedKeyword = keyword?.Trim();
            var guids = orderGuids
                .Where(guid => !string.IsNullOrWhiteSpace(guid))
                .Distinct(StringComparer.Ordinal)
                .ToList();
            if (string.IsNullOrEmpty(normalizedKeyword) || guids.Count == 0)
            {
                return new Dictionary<string, List<PosmSalesOrderMatchedProductDto>>(StringComparer.Ordinal);
            }

            // 命中条件必须与列表关键词过滤保持一致（同一套编码解析），否则会出现"被搜出来却没有命中商品"的订单。
            KeywordMatch match;
            try
            {
                match = await ResolveKeywordAsync(normalizedKeyword);
            }
            catch (PosmSalesOrderQueryRejectedException)
            {
                return new Dictionary<string, List<PosmSalesOrderMatchedProductDto>>(StringComparer.Ordinal);
            }

            var detailRows = await LoadDetailRowsAsync(guids);
            var matched = await BuildMatchedProductsAsync(detailRows, match);
            return new Dictionary<string, List<PosmSalesOrderMatchedProductDto>>(matched, StringComparer.Ordinal);
        }

        /// <summary>
        /// 把关键词解析成 POSM 商品编码：在商品主档按编码、货号、条码、中英文名称包含匹配，再加上关键词本身
        /// （按完整编码匹配主档里没有的 POS 临时商品）。含已删除商品，历史订单里仍可能卖过。
        /// POSM 明细不做名称/条码模糊匹配：那需要逐条回表读取，全部分店长区间无法在 3 秒内完成；
        /// 2026-09-19 核对近两周 30,765 个明细商品编码，主档覆盖 99.96%。
        /// 主档不可用时退回只按关键词本身匹配，列表不能整体失败。
        /// 套装子项的货号、条码不在主档里，另外从多码表找。
        /// </summary>
        private async Task<KeywordMatch> ResolveKeywordAsync(string keyword)
        {
            var limit = PosmSalesOrderListRules.MaxKeywordProductCodes + 1;
            List<string?> codes;
            var setChildren = new List<PosmSalesOrderSetChild>();
            try
            {
                if (_context.Db.CurrentConnectionConfig.DbType == DbType.SqlServer)
                {
                    // 商品主档约 17 万行，CI 排序规则下多列前导通配 LIKE 约 1.4 秒；UPPER + BIN2 逐字节比较约 0.2 秒。
                    codes = await _context
                        .Db.Queryable<Product>()
                        .Where(
                            LocalSupplierProductSalesAnalysisService.SqlServerKeywordPredicate,
                            new
                            {
                                lspaKeywordPattern = LocalSupplierProductSalesAnalysisService.BuildSqlServerLikePattern(
                                    keyword.ToUpperInvariant()
                                ),
                            }
                        )
                        .Where(p => p.ProductCode != null)
                        .Select(p => p.ProductCode)
                        .Take(limit)
                        .ToListAsync();
                }
                else
                {
                    var upper = keyword.ToUpper();
                    codes = await _context
                        .Db.Queryable<Product>()
                        .Where(p =>
                            p.ProductCode != null
                            && (
                                p.ProductCode.ToUpper().Contains(upper)
                                || (p.ItemNumber != null && p.ItemNumber.ToUpper().Contains(upper))
                                || (p.Barcode != null && p.Barcode.ToUpper().Contains(upper))
                                || (p.ProductName != null && p.ProductName.ToUpper().Contains(upper))
                                || (p.EnglishName != null && p.EnglishName.ToUpper().Contains(upper))
                            )
                        )
                        .Select(p => p.ProductCode)
                        .Take(limit)
                        .ToListAsync();
                }

                setChildren = await FindSetChildrenAsync(keyword, exactBarcode: false);
                if (codes.Count == 0 && setChildren.Count == 0)
                {
                    // 都没有才换写法再找：iOS 相机去掉的前导 0，或外箱箱码换算出的单件条码。
                    foreach (var barcode in BarcodeVariants.GetLookupFallbacks(keyword))
                    {
                        codes = await _context
                            .Db.Queryable<Product>()
                            .Where(p => p.ProductCode != null && p.Barcode == barcode)
                            .Select(p => p.ProductCode)
                            .Take(limit)
                            .ToListAsync();
                        if (codes.Count == 0)
                        {
                            setChildren = await FindSetChildrenAsync(barcode, exactBarcode: true);
                        }
                        if (codes.Count > 0 || setChildren.Count > 0)
                        {
                            break;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "按商品主档解析关键词失败，关键词将只按完整商品编码、订单号和收银机号匹配");
                codes = new List<string?>();
            }

            if (codes.Count >= limit)
            {
                throw new PosmSalesOrderQueryRejectedException(
                    PosmSalesOrderListRules.ErrorKeywordTooBroad,
                    "关键词匹配到的商品过多，请输入更完整的货号、条码或商品名。"
                );
            }

            var productCodes = codes
                .Where(code => !string.IsNullOrWhiteSpace(code))
                .Select(code => code!.Trim())
                .Append(keyword)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            // 整个商品都对上了的套装，不用再分子项。
            var wholeProducts = new HashSet<string>(productCodes, StringComparer.OrdinalIgnoreCase);
            return new KeywordMatch(productCodes, setChildren.Where(child => !wholeProducts.Contains(child.ProductCode)).ToList());
        }

        /// <summary>
        /// 货号或条码里有这个关键词的套装子项。含停用、已删除的：以前的小票里还有。一品多码的副码不算子项，照旧只能按主商品搜。
        /// 没录货号的子项，货号一栏是一长串系统编号，几位数的关键词很容易碰上，不参加比对。
        /// 查不到只影响按子项搜索，不能连累列表。
        /// </summary>
        /// <param name="exactBarcode">只认条码完全相同的，给换了写法的条码用。</param>
        private async Task<List<PosmSalesOrderSetChild>> FindSetChildrenAsync(string keyword, bool exactBarcode)
        {
            try
            {
                var upper = keyword.ToUpperInvariant();
                var query = _context
                    .Db.Queryable<ProductSetCode>()
                    .InnerJoin<Product>((code, product) => code.ProductCode == product.ProductCode)
                    .Where((code, product) =>
                        product.ProductType == ProductSetStructure.SetProductType
                        || (code.SetType == ProductSetStructure.ChildSetType
                            && (product.ProductType == null || product.ProductType != ProductSetStructure.MultiCodeProductType))
                    );
                query = exactBarcode
                    ? query.Where((code, product) => code.SetBarcode == keyword)
                    : query.Where((code, product) =>
                        (SqlFunc.CharIndexNew(SqlFunc.ToUpper(code.SetItemNumber), upper) > 0
                            && SqlFunc.Length(code.SetItemNumber) != ProductSetStructure.SystemItemNumberLength)
                        || SqlFunc.CharIndexNew(SqlFunc.ToUpper(code.SetBarcode), upper) > 0
                    );
                var rows = await query
                    .Select((code, product) => new { code.ProductCode, code.SetCodeId, code.SetBarcode })
                    .ToListAsync();
                return rows
                    .Select(row => new PosmSalesOrderSetChild(row.ProductCode.Trim(), row.SetCodeId, NullIfBlank(row.SetBarcode)))
                    .Distinct()
                    .ToList();
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "按套装子项解析关键词失败，关键词将只按主商品匹配");
                return [];
            }
        }

        private static string? NullIfBlank(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

        /// <summary>按商品编码回查主档货号、图片和名称，供命中提示与明细行展示。</summary>
        private async Task<Dictionary<string, (string? ItemNumber, string? Image, string? Name)>> LookupProductMastersAsync(
            IEnumerable<string> productCodes
        )
        {
            var codes = productCodes
                .Select(code => code.Trim())
                .Where(code => code.Length > 0)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            var result = new Dictionary<string, (string? ItemNumber, string? Image, string? Name)>(StringComparer.OrdinalIgnoreCase);
            if (codes.Count == 0)
            {
                return result;
            }

            try
            {
                foreach (var chunk in codes.Chunk(CodesPerQuery))
                {
                    var chunkCodes = chunk.ToList();
                    var products = await _context
                        .Db.Queryable<Product>()
                        .Where(p => p.ProductCode != null && chunkCodes.Contains(p.ProductCode))
                        .Select(p => new { p.ProductCode, p.ItemNumber, p.ProductImage, p.ProductName })
                        .ToListAsync();
                    foreach (var product in products)
                    {
                        if (string.IsNullOrWhiteSpace(product.ProductCode))
                        {
                            continue;
                        }
                        result[product.ProductCode] = (
                            NullIfBlank(product.ItemNumber),
                            NullIfBlank(product.ProductImage),
                            NullIfBlank(product.ProductName)
                        );
                    }
                }
            }
            catch (Exception ex)
            {
                // 货号与图片只是展示增强，主档查询失败不能让列表或详情失败。
                _logger.LogError(ex, "查询商品主档货号失败，将只显示商品编码");
            }
            return result;
        }

        public async Task<ApiResponse<PosmSalesOrderDetailResponse>> GetSalesOrderDetailAsync(
            string orderGuid
        )
        {
            try
            {
                var order = await _posmContext.SalesOrderDb.GetFirstAsync(o =>
                    o.OrderGuid == orderGuid
                );

                if (order == null)
                {
                    return new ApiResponse<PosmSalesOrderDetailResponse>
                    {
                        Success = false,
                        Message = "Order not found",
                    };
                }

                var orderDetails = await LoadSaleLinesAsync(new[] { orderGuid });

                var paymentDetails = await _posmContext.PaymentDetailDb.GetListAsync(p =>
                    p.OrderGuid == orderGuid
                );

                var orderDto = _mapper.Map<PosmSalesOrderDto>(order);
                orderDto.HasRefundItems = order.Status == PosmSalesOrderListRules.RefundOrderStatus;
                if (!orderDto.HasRefundItems)
                {
                    try
                    {
                        orderDto.HasRefundItems = (await LoadReturnOrderGuidsAsync(new List<string> { orderGuid })).Count > 0;
                    }
                    catch (Exception ex)
                    {
                        // 退货标记只是展示增强，查询失败不影响详情。
                        _logger.LogError(ex, "查询订单退货标记失败");
                    }
                }

                try
                {
                    if (!string.IsNullOrEmpty(order.BranchCode))
                    {
                        var store = await _context.StoreDb.GetFirstAsync(s =>
                            s.StoreCode == order.BranchCode && !s.IsDeleted
                        );
                        if (store != null)
                        {
                            orderDto.BranchName = store.StoreName;
                            orderDto.ABN = store.ABN;
                            orderDto.BrandName = store.BrandName;
                        }
                    }
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "查询分店信息失败");
                }

                var detailDtos = _mapper.Map<List<PosmSalesOrderDetailDto>>(orderDetails);
                List<PosmSalesOrderReturnDetailDto>? returnDtos = null;
                try
                {
                    returnDtos = (await LoadReturnLinesAsync(new[] { orderDto }, orderDetails))[orderGuid].ToList();
                }
                catch (Exception ex)
                {
                    // 退货行查不到时销售行照常显示。
                    _logger.LogError(ex, "查询订单里的退货行失败，详情将不显示退货行");
                }
                await FillProductInfoAsync(detailDtos.Concat(returnDtos ?? []).ToList());

                var response = new PosmSalesOrderDetailResponse
                {
                    Order = orderDto,
                    OrderDetails = detailDtos,
                    ReturnDetails = returnDtos,
                    PaymentDetails = _mapper.Map<List<PosmPaymentDetailDto>>(paymentDetails),
                };

                return new ApiResponse<PosmSalesOrderDetailResponse>
                {
                    Success = true,
                    Data = response,
                };
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "GetSalesOrderDetailAsync failed");
                return new ApiResponse<PosmSalesOrderDetailResponse>
                {
                    Success = false,
                    Message = ex.Message,
                };
            }
        }

        /// <summary>一批订单的销售明细；收银库记着每行卖的是哪个子项时，连那几列一起取（<see cref="SalesOrderDetailSetSale"/>）。</summary>
        private async Task<List<SalesOrderDetail>> LoadSaleLinesAsync(IEnumerable<string> orderGuids)
        {
            var recorded = PosmSetSaleColumns.Exist(_posmContext.Db);
            var lines = new List<SalesOrderDetail>();
            foreach (var chunk in orderGuids.Chunk(OrdersPerQuery))
            {
                var guids = chunk.ToList();
                lines.AddRange(recorded
                    ? await _posmContext.Db.Queryable<SalesOrderDetailSetSale>().Where(line => guids.Contains(line.OrderGuid)).ToListAsync()
                    : await _posmContext.Db.Queryable<SalesOrderDetail>().Where(line => guids.Contains(line.OrderGuid)).ToListAsync());
            }
            return lines;
        }

        /// <summary>
        /// 一批订单里夹带的退货行，按订单号分组。
        /// 旧 POS 会把同一件退货记两遍：销售明细里一行负数，退货表里又一行，行号还不一样。都列出来就重复了，
        /// 所以退款单（Status=3）不看；又卖又退的单，同一个商品在销售明细里已经有负数行的也不列。
        /// </summary>
        /// <param name="saleLines">这批订单的销售明细。</param>
        private async Task<ILookup<string, PosmSalesOrderReturnDetailDto>> LoadReturnLinesAsync(
            IEnumerable<PosmSalesOrderDto> orders,
            IEnumerable<SalesOrderDetail> saleLines
        )
        {
            var db = _posmContext.Db;
            var recorded = PosmSetSaleColumns.Exist(db);
            var records = new List<SalesReturnRecord>();
            foreach (var chunk in orders
                .Where(order => order.OrderGuid != null && order.Status != PosmSalesOrderListRules.RefundOrderStatus)
                .Select(order => order.OrderGuid!)
                .Chunk(OrdersPerQuery))
            {
                var guids = chunk.ToList();
                records.AddRange(recorded
                    ? await db.Queryable<SalesReturnRecordSetSale>().Where(record => guids.Contains(record.ReturnOrderGuid)).ToListAsync()
                    : await db.Queryable<SalesReturnRecord>().Where(record => guids.Contains(record.ReturnOrderGuid)).ToListAsync());
            }
            var negativeSales = saleLines
                .Where(line => line.Quantity < 0)
                .Select(line => OrderProductKey(line.OrderGuid, line.ProductCode))
                .ToHashSet();
            records.RemoveAll(record => negativeSales.Contains(OrderProductKey(record.ReturnOrderGuid, record.ProductCode)));

            // 退货表里只有商品和金额，卖的时候扫的码、单价、商品名在原小票那一行。
            var originals = new Dictionary<string, SalesOrderDetail>(StringComparer.OrdinalIgnoreCase);
            var soldAt = new Dictionary<string, DateTime?>(StringComparer.OrdinalIgnoreCase);
            foreach (var chunk in records.Chunk(OrdersPerQuery))
            {
                var lineGuids = chunk.Select(record => record.OriginalOrderDetailGuid).Where(guid => !string.IsNullOrWhiteSpace(guid)).Distinct().ToList();
                var lines = lineGuids.Count == 0
                    ? []
                    : recorded
                        ? (await db.Queryable<SalesOrderDetailSetSale>().Where(line => lineGuids.Contains(line.OrderDetailGuid)).ToListAsync()).ToList<SalesOrderDetail>()
                        : await db.Queryable<SalesOrderDetail>().Where(line => lineGuids.Contains(line.OrderDetailGuid)).ToListAsync();
                foreach (var line in lines)
                {
                    originals[line.OrderDetailGuid] = line;
                }
                var orderGuids = chunk.Select(record => record.OriginalOrderGuid).Where(guid => !string.IsNullOrWhiteSpace(guid)).Distinct().ToList();
                foreach (var order in orderGuids.Count == 0
                    ? []
                    : await db.Queryable<SalesOrder>()
                        .Where(order => orderGuids.Contains(order.OrderGuid))
                        .Select(order => new PosmSalesOrderDto { OrderGuid = order.OrderGuid, OrderTime = order.OrderTime })
                        .ToListAsync())
                {
                    soldAt[order.OrderGuid!] = order.OrderTime;
                }
            }
            return records.ToLookup(
                record => record.ReturnOrderGuid,
                record => ToReturnLine(
                    record,
                    originals.GetValueOrDefault(record.OriginalOrderDetailGuid ?? string.Empty),
                    soldAt.GetValueOrDefault(record.OriginalOrderGuid ?? string.Empty)),
                StringComparer.OrdinalIgnoreCase);
        }

        private static (string, string) OrderProductKey(string? orderGuid, string? productCode) =>
            ((orderGuid ?? string.Empty).ToUpperInvariant(), (productCode ?? string.Empty).Trim().ToUpperInvariant());

        private static PosmSalesOrderReturnDetailDto ToReturnLine(SalesReturnRecord record, SalesOrderDetail? original, DateTime? soldAt)
        {
            var productCode = NullIfBlank(record.ProductCode) ?? NullIfBlank(original?.ProductCode);
            if (!string.Equals(original?.ProductCode?.Trim(), productCode, StringComparison.OrdinalIgnoreCase))
            {
                original = null;
            }
            // 退货行自己没记过子项的，跟着原小票那一行。
            var mark = record as SalesReturnRecordSetSale;
            var originalMark = original as SalesOrderDetailSetSale;
            var useOriginal = mark?.SetSaleKind == null;
            var quantity = Math.Abs(record.ReturnQuantity ?? 0m);
            var amount = Math.Abs(record.ReturnAmount ?? 0m);
            return new PosmSalesOrderReturnDetailDto
            {
                ProductCode = productCode,
                ProductName = NullIfBlank(original?.ProductName),
                Barcode = NullIfBlank(original?.Barcode),
                SetSaleKind = useOriginal ? originalMark?.SetSaleKind : mark?.SetSaleKind,
                SetItemNumber = useOriginal ? originalMark?.SetItemNumber : mark?.SetItemNumber,
                Quantity = -(int)quantity,
                UnitPrice = original?.Price ?? (quantity == 0m ? amount : Math.Round(amount / quantity, 2)),
                ActualAmount = -amount,
                OriginalOrderGuid = NullIfBlank(record.OriginalOrderGuid),
                OriginalOrderTime = soldAt,
            };
        }

        /// <summary>
        /// 明细行上补主档的货号、图片（主档没有的商品只显示编码），没有名称的补名称；整套卖的、没分出子项的补上这个套装有几个子项。
        /// </summary>
        private async Task FillProductInfoAsync(IReadOnlyCollection<PosmSalesOrderDetailDto> lines)
        {
            var masters = await LookupProductMastersAsync(lines.Select(line => line.ProductCode).Where(code => !string.IsNullOrWhiteSpace(code))!);
            var setLines = lines.Where(line =>
                line.ProductCode != null && line.SetSaleKind is ProductSetSaleKinds.WholeSet or ProductSetSaleKinds.Unresolved).ToList();
            var childCounts = await CountSetChildrenAsync(setLines.Select(line => line.ProductCode!.Trim()));
            foreach (var line in lines)
            {
                if (line.ProductCode != null && masters.TryGetValue(line.ProductCode, out var master))
                {
                    line.ItemNumber = master.ItemNumber;
                    line.ProductImage = master.Image;
                    line.ProductName ??= master.Name;
                }
            }
            foreach (var line in setLines)
            {
                line.SetChildCount = childCounts.TryGetValue(line.ProductCode!.Trim(), out var count) ? count : null;
            }
        }

        /// <summary>套装现在有几个子项；已经不是套装的不在结果里。只是展示用，查不到就不显示。</summary>
        private async Task<Dictionary<string, int>> CountSetChildrenAsync(IEnumerable<string> productCodes)
        {
            var result = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            try
            {
                foreach (var chunk in productCodes.Distinct(StringComparer.OrdinalIgnoreCase).Chunk(CodesPerQuery))
                {
                    var codes = chunk.ToList();
                    var rows = await _context
                        .Db.Queryable<ProductSetCode>()
                        .InnerJoin<Product>((code, product) => code.ProductCode == product.ProductCode)
                        .Where((code, product) => codes.Contains(code.ProductCode) && code.IsActive && !code.IsDeleted)
                        .Select((code, product) => new { code.ProductCode, code.SetCodeId, code.SetItemNumber, code.SetType, product.ProductType })
                        .ToListAsync();
                    foreach (var product in rows.GroupBy(row => row.ProductCode.Trim(), StringComparer.OrdinalIgnoreCase))
                    {
                        var children = ProductSetStructure.ResolveChildren(
                            product.First().ProductType, product, row => row.SetType, row => row.SetItemNumber, row => row.SetCodeId);
                        if (children.Count > 0)
                        {
                            result[product.Key] = children.Count;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "查询套装子项数失败，明细行将不显示子项数");
            }
            return result;
        }
    }
}
