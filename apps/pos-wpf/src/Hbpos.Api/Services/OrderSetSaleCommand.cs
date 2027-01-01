using System.Globalization;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models.POSM;
using Hbpos.Api.Data;
using SqlSugar;

namespace Hbpos.Api.Services;

/// <summary>历史回填的范围。From、Through 都含，是分店当地的日期。</summary>
/// <param name="Apply">不带 --apply 只读、只报数，不写库。</param>
internal sealed record OrderSetSaleBackfillOptions(
    DateTime From,
    DateTime Through,
    string? StoreCode,
    int BatchDays,
    TimeSpan Pause,
    bool Apply);

internal sealed record OrderSetSaleBackfillCounts(int Children, int WholeSets, int Unresolved, int Written)
{
    public static OrderSetSaleBackfillCounts operator +(OrderSetSaleBackfillCounts left, OrderSetSaleBackfillCounts right) =>
        new(
            left.Children + right.Children,
            left.WholeSets + right.WholeSets,
            left.Unresolved + right.Unresolved,
            left.Written + right.Written);

    public override string ToString() => $"子项 {Children}，整套 {WholeSets}，没分出子项 {Unresolved}，写入 {Written}";
}

/// <summary>
/// 收银库套装三列的维护命令，用法见 docs/runbooks/pos-set-sale-columns.md。
/// 只在带了 --set-sales 参数时执行，跑完就退出，不启动网站。
/// </summary>
internal sealed record OrderSetSaleCommand(OrderSetSaleBackfillOptions? Backfill)
{
    private const string Switch = "--set-sales";

    public static bool IsRequested(IEnumerable<string> args) =>
        args.Any(arg => arg.StartsWith(Switch, StringComparison.OrdinalIgnoreCase));

    /// <summary>参数写错一律报错退出：拼错了还照跑，可能把范围跑大。</summary>
    public static OrderSetSaleCommand Parse(IReadOnlyCollection<string> args)
    {
        var values = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var arg in args)
        {
            var parts = arg.Split('=', 2);
            if (!values.TryAdd(parts[0], parts.Length == 2 ? parts[1].Trim() : string.Empty))
            {
                throw new ArgumentException($"参数重复：{parts[0]}");
            }
        }

        string? Take(string name) => values.Remove(name, out var value) ? value : null;
        DateTime TakeDate(string name) =>
            DateTime.TryParseExact(Take(name), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
                ? date
                : throw new ArgumentException($"{name} 要写成 yyyy-MM-dd");
        int TakeNumber(string name, int fallback, int min, int max) =>
            Take(name) is not { } text
                ? fallback
                : int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out var number) && number >= min && number <= max
                    ? number
                    : throw new ArgumentException($"{name} 要在 {min} 到 {max} 之间");

        OrderSetSaleBackfillOptions? backfill = null;
        switch (Take(Switch))
        {
            case "columns":
                break;
            case "backfill":
                var storeCode = Take("--store");
                if (storeCode is { Length: 0 })
                {
                    throw new ArgumentException("--store 要写分店编码；不写这个参数才是全部分店");
                }

                var apply = Take("--apply");
                if (apply is { Length: > 0 })
                {
                    throw new ArgumentException("--apply 后面不带值");
                }

                backfill = new OrderSetSaleBackfillOptions(
                    TakeDate("--from"),
                    TakeDate("--to"),
                    storeCode,
                    TakeNumber("--batch-days", 7, 1, 31),
                    TimeSpan.FromMilliseconds(TakeNumber("--pause-ms", 200, 0, 60_000)),
                    apply is not null);
                if (backfill.From > backfill.Through)
                {
                    throw new ArgumentException("--from 不能晚于 --to");
                }

                break;
            default:
                throw new ArgumentException($"{Switch} 只能是 columns 或 backfill");
        }

        return values.Count == 0
            ? new OrderSetSaleCommand(backfill)
            : throw new ArgumentException($"不认识的参数：{string.Join(' ', values.Keys)}");
    }

    /// <returns>进程退出码：0 成功，1 执行失败，2 参数写错。</returns>
    public static async Task<int> ExecuteAsync(IReadOnlyCollection<string> args)
    {
        OrderSetSaleCommand command;
        try
        {
            command = Parse(args);
        }
        catch (ArgumentException exception)
        {
            await Console.Error.WriteLineAsync(exception.Message);
            return 2;
        }

        // 只注册用得到的几个服务：不写网站的日志文件，不建表，没有后台任务。
        var builder = WebApplication.CreateBuilder();
        builder.Services.AddSingleton(TimeProvider.System);
        builder.Services.AddScoped<HbposSqlSugarContext>();
        builder.Services.AddSingleton<IProductSetCatalog, ProductSetCatalog>();
        builder.Services.AddSingleton<IOrderSetSaleColumns, OrderSetSaleColumns>();
        builder.Services.AddScoped<OrderSetSaleStore>();
        builder.Services.AddScoped<OrderSetSaleBackfill>();
        await using var app = builder.Build();
        try
        {
            if (command.Backfill is { } options)
            {
                using var scope = app.Services.CreateScope();
                await scope.ServiceProvider.GetRequiredService<OrderSetSaleBackfill>().RunAsync(options, Console.Out);
            }
            else
            {
                await app.Services.GetRequiredService<IOrderSetSaleColumns>().EnsureAsync();
                await Console.Out.WriteLineAsync("收银库的套装三列已经有了。");
            }

            return 0;
        }
        catch (Exception exception)
        {
            await Console.Error.WriteLineAsync(
                StoreReceiptProfileColumnFallback.IsInvalidColumnName(exception)
                    ? "收银库还没有套装三列，先执行 --set-sales=columns。"
                    : $"执行失败：{exception}");
            return 1;
        }
    }
}

/// <summary>
/// 给以前的小票补记套装子项。按分店、按几天一批，只填还空着的行：中途停了、重跑、和正在收的单撞上都没关系。
/// </summary>
internal sealed class OrderSetSaleBackfill(
    HbposSqlSugarContext dbContext,
    OrderSetSaleStore store,
    IProductSetCatalog productSetCatalog)
{
    public async Task<OrderSetSaleBackfillCounts> RunAsync(
        OrderSetSaleBackfillOptions options,
        TextWriter output,
        CancellationToken cancellationToken = default)
    {
        var until = options.Through.AddDays(1);
        var storeCodes = options.StoreCode is { } storeCodeOption
            ? [storeCodeOption]
            : await ReadStoreCodesAsync(options.From, until);
        await output.WriteLineAsync(
            $"{(options.Apply ? "写库" : "只预览，不写库")}：{options.From:yyyy-MM-dd} 至 {options.Through:yyyy-MM-dd}，{storeCodes.Count} 家分店");

        var total = new OrderSetSaleBackfillCounts(0, 0, 0, 0);
        foreach (var storeCode in storeCodes)
        {
            // 认子项要看价格，这里只有现在的价格：那之后改过价、又是扫主码卖的，可能认成另一种。
            var sets = await productSetCatalog.GetAsync(storeCode, cancellationToken);
            var storeTotal = new OrderSetSaleBackfillCounts(0, 0, 0, 0);
            for (var start = options.From; start < until; start = start.AddDays(options.BatchDays))
            {
                cancellationToken.ThrowIfCancellationRequested();
                var end = start.AddDays(options.BatchDays) < until ? start.AddDays(options.BatchDays) : until;
                var marks = OrderSetSaleStore.Classify(await store.ReadStoreAsync(storeCode, start, end), sets);
                var counts = new OrderSetSaleBackfillCounts(
                    marks.Count(mark => mark.Kind == ProductSetSaleKinds.Child),
                    marks.Count(mark => mark.Kind == ProductSetSaleKinds.WholeSet),
                    marks.Count(mark => mark.Kind == ProductSetSaleKinds.Unresolved),
                    options.Apply ? await store.WriteAsync(marks, cancellationToken) : 0);
                storeTotal += counts;
                await output.WriteLineAsync($"{storeCode} {start:yyyy-MM-dd} 至 {end.AddDays(-1):yyyy-MM-dd}：{counts}");
                // 每批之间歇一下，给正在收的单让路。
                await Task.Delay(options.Pause, cancellationToken);
            }

            await output.WriteLineAsync($"{storeCode} 合计：{storeTotal}");
            total += storeTotal;
        }

        await output.WriteLineAsync($"全部合计：{total}");
        return total;
    }

    private async Task<List<string>> ReadStoreCodesAsync(DateTime from, DateTime until)
    {
        var codes = await dbContext.PosmDb.Queryable<SalesOrder>()
            .Where(order => order.OrderTime >= from && order.OrderTime < until && order.BranchCode != null)
            .Select(order => order.BranchCode)
            .Distinct()
            .ToListAsync();
        return codes
            .Where(code => !string.IsNullOrWhiteSpace(code))
            .Select(code => code!.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Order(StringComparer.Ordinal)
            .ToList();
    }
}
