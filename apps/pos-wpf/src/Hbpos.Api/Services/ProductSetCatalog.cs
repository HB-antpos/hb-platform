using System.Collections.Concurrent;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using Hbpos.Api.Data;
using SqlSugar;

namespace Hbpos.Api.Services;

/// <summary>
/// 一家店现在的全部套装（2 个及以上子项的商品），价格是这家店的卖价，放在内存里。
/// 目录给售卖码标子项货号、收单后补记卖的是哪个子项、历史回填都用这一份，不用每单查库。
/// </summary>
public interface IProductSetCatalog
{
    /// <summary>
    /// 主商品编码 → 套装。过了有效期先给旧的、后台重读，所以一家店只有第一次用时才会等查库。
    /// 从来没读成功过、这次又读失败时才抛异常。
    /// </summary>
    Task<IReadOnlyDictionary<string, ProductSetDefinition>> GetAsync(
        string storeCode,
        CancellationToken cancellationToken);

    /// <summary>
    /// 立刻重读。整店目录构建用：一份目录要用上好一阵子，标记得是构建那一刻的。读失败时退回上一份。
    /// </summary>
    Task<IReadOnlyDictionary<string, ProductSetDefinition>> ReloadAsync(
        string storeCode,
        CancellationToken cancellationToken);
}

internal static class ProductSetCatalogExtensions
{
    // 收银端查价、查小票只等 2 秒。
    private static readonly TimeSpan MaxWait = TimeSpan.FromMilliseconds(500);

    /// <summary>
    /// 给只拿套装信息多显示一点东西的地方用（查价、特殊商品、查小票），不能耽误它们：
    /// 内存里有就马上给，这家店还没读过的最多等半秒；等不到或读失败返回空，读取在后台继续，下一次就有了。
    /// </summary>
    public static async Task<IReadOnlyDictionary<string, ProductSetDefinition>?> TryGetAsync(
        this IProductSetCatalog? catalog,
        string storeCode,
        Action<Exception> onUnavailable,
        CancellationToken cancellationToken)
    {
        if (catalog is null)
        {
            return null;
        }

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(MaxWait);
        try
        {
            return await catalog.GetAsync(storeCode, timeout.Token);
        }
        catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
        {
            onUnavailable(exception);
            return null;
        }
    }
}

public sealed class ProductSetCatalog : IProductSetCatalog
{
    internal static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(15);
    internal static readonly TimeSpan RetryDelay = TimeSpan.FromMinutes(1);

    private readonly Func<string, Task<IReadOnlyDictionary<string, ProductSetDefinition>>> readAsync;
    private readonly ILogger<ProductSetCatalog>? logger;
    private readonly TimeProvider timeProvider;
    private readonly ConcurrentDictionary<string, StoreEntry> stores = new(StringComparer.OrdinalIgnoreCase);

    public ProductSetCatalog(
        IServiceScopeFactory scopeFactory,
        ILogger<ProductSetCatalog>? logger = null,
        TimeProvider? timeProvider = null)
        : this(CreateDatabaseRead(scopeFactory, timeProvider ?? TimeProvider.System), logger, timeProvider)
    {
    }

    // 测试入口：直接给「按店读套装」的函数，方便构造读成功和读失败交错的时序。
    internal ProductSetCatalog(
        Func<string, Task<IReadOnlyDictionary<string, ProductSetDefinition>>> readAsync,
        ILogger<ProductSetCatalog>? logger = null,
        TimeProvider? timeProvider = null)
    {
        this.readAsync = readAsync;
        this.logger = logger;
        this.timeProvider = timeProvider ?? TimeProvider.System;
    }

    public async Task<IReadOnlyDictionary<string, ProductSetDefinition>> GetAsync(
        string storeCode,
        CancellationToken cancellationToken)
    {
        var entry = EntryOf(storeCode);
        var current = Volatile.Read(ref entry.Current);
        if (current is null)
        {
            return await LoadAsync(storeCode, entry).WaitAsync(cancellationToken);
        }

        if (current.ExpiresAt <= timeProvider.GetUtcNow())
        {
            // 有旧的可用时，重读失败在里面就处理掉了，不会留下没人看的异常。
            _ = LoadAsync(storeCode, entry);
        }

        return current.Sets;
    }

    public Task<IReadOnlyDictionary<string, ProductSetDefinition>> ReloadAsync(
        string storeCode,
        CancellationToken cancellationToken) =>
        LoadAsync(storeCode, EntryOf(storeCode)).WaitAsync(cancellationToken);

    private StoreEntry EntryOf(string storeCode) => stores.GetOrAdd(storeCode.Trim(), static _ => new StoreEntry());

    /// <summary>同一家店同时只读一次；并发来的都等同一次。某个调用方取消不影响这次读取。</summary>
    private Task<IReadOnlyDictionary<string, ProductSetDefinition>> LoadAsync(string storeCode, StoreEntry entry)
    {
        lock (entry)
        {
            return entry.Loading ??= LoadCoreAsync(storeCode.Trim(), entry);
        }
    }

    private async Task<IReadOnlyDictionary<string, ProductSetDefinition>> LoadCoreAsync(
        string storeCode,
        StoreEntry entry)
    {
        // 先让出：锁里只负责登记这次读取，查询不在锁里跑。
        await Task.Yield();
        try
        {
            var sets = await readAsync(storeCode);
            Volatile.Write(ref entry.Current, new Snapshot(sets, timeProvider.GetUtcNow().Add(Lifetime)));
            return sets;
        }
        catch (Exception exception) when (Volatile.Read(ref entry.Current) is { } previous)
        {
            // 套装档案很少变，读不到就沿用上一份，过一会儿再试。
            logger?.LogWarning(
                exception,
                "Product set catalog reload failed storeCode={StoreCode}, keeping the previous copy",
                storeCode);
            Volatile.Write(ref entry.Current, previous with { ExpiresAt = timeProvider.GetUtcNow().Add(RetryDelay) });
            return previous.Sets;
        }
        finally
        {
            lock (entry)
            {
                entry.Loading = null;
            }
        }
    }

    private static Func<string, Task<IReadOnlyDictionary<string, ProductSetDefinition>>> CreateDatabaseRead(
        IServiceScopeFactory scopeFactory,
        TimeProvider timeProvider)
    {
        var reader = new ProductSetReader(timeProvider);
        return async storeCode =>
        {
            using var scope = scopeFactory.CreateScope();
            var dbContext = scope.ServiceProvider.GetRequiredService<HbposSqlSugarContext>();
            return await reader.ReadAsync(dbContext.MainDb, storeCode);
        };
    }

    private sealed class StoreEntry
    {
        public Snapshot? Current;
        public Task<IReadOnlyDictionary<string, ProductSetDefinition>>? Loading;
    }

    private sealed record Snapshot(
        IReadOnlyDictionary<string, ProductSetDefinition> Sets,
        DateTimeOffset ExpiresAt);
}

/// <summary>
/// 从主库读套装档案，配上一家店的卖价。
/// 取法必须和主后台 StoreInventorySetSales.LoadDefinitionsAsync 一致：同一行小票，两边不能认成两样。
/// </summary>
internal sealed class ProductSetReader(TimeProvider timeProvider)
{
    // 一条 IN 里放几个商品编码，离 SQL Server 一条命令 2,100 个参数的上限留足余量。
    private const int CodesPerQuery = 500;

    // 套装档案各店共用一份：编号、货号、条码这些文字只存一份，每家店只多存自己的价格。
    private static readonly TimeSpan SetsLifetime = TimeSpan.FromMinutes(5);

    private readonly SemaphoreSlim setsGate = new(1, 1);
    private (IReadOnlyList<SetProduct> Items, DateTimeOffset ExpiresAt)? sets;

    public async Task<IReadOnlyDictionary<string, ProductSetDefinition>> ReadAsync(ISqlSugarClient db, string storeCode)
    {
        var products = await GetSetsAsync(db);
        var storePrices = new Dictionary<string, decimal?>(StringComparer.OrdinalIgnoreCase);
        var childPrices = new List<StoreMultiCodeProduct>();
        foreach (var chunk in products.Select(product => product.ProductCode).Chunk(CodesPerQuery))
        {
            var codes = chunk.ToList();
            var prices = await db.Queryable<StoreRetailPrice>()
                .Where(price => price.StoreCode == storeCode && !price.IsDeleted && price.IsActive
                    && price.ProductCode != null && codes.Contains(price.ProductCode))
                .Select(price => new { price.ProductCode, price.StoreRetailPriceValue, price.UpdatedAt })
                .ToListAsync();
            foreach (var group in prices.GroupBy(price => price.ProductCode!, StringComparer.OrdinalIgnoreCase))
            {
                storePrices[group.Key] = group.OrderByDescending(price => price.UpdatedAt).First().StoreRetailPriceValue;
            }

            childPrices.AddRange(await db.Queryable<StoreMultiCodeProduct>()
                .Where(price => price.StoreCode == storeCode && !price.IsDeleted && price.IsActive
                    && price.MultiCodeProductCode != null
                    && price.ProductCode != null && codes.Contains(price.ProductCode))
                .Select(price => new StoreMultiCodeProduct
                {
                    UUID = price.UUID,
                    MultiCodeProductCode = price.MultiCodeProductCode,
                    MultiCodeRetailPrice = price.MultiCodeRetailPrice,
                    UpdatedAt = price.UpdatedAt,
                })
                .ToListAsync());
        }

        var pricesByChild = childPrices.ToLookup(price => price.MultiCodeProductCode!, StringComparer.OrdinalIgnoreCase);
        return products.ToDictionary(
            product => product.ProductCode,
            product =>
            {
                // 整套价：本店零售价 → 主档零售价。子项价：本店多码价 → 套装档案上的子项价 → 整套价，和目录取价一样。
                var mainPrice = storePrices.GetValueOrDefault(product.ProductCode) ?? product.RetailPrice ?? 0m;
                return new ProductSetDefinition(
                    product.ProductCode,
                    product.ItemNumber,
                    product.Barcode,
                    mainPrice,
                    product.Children
                        .Select(child =>
                        {
                            var rows = pricesByChild[child.SetProductCode].ToList();
                            var storePrice = rows
                                .Where(price => price.MultiCodeRetailPrice.HasValue)
                                .OrderByDescending(price => price.UpdatedAt)
                                .FirstOrDefault()?.MultiCodeRetailPrice;
                            return new ProductSetChild(
                                child.SetCodeId,
                                child.ItemNumber,
                                child.Barcode,
                                storePrice ?? (child.RetailPrice > 0m ? child.RetailPrice.Value : mainPrice),
                                // 目录行和小票行的引用号可能是套装档案行，也可能是本店的多码价行。
                                [child.SetProductCode, .. rows.Select(price => price.UUID)]);
                        })
                        .ToArray());
            },
            StringComparer.OrdinalIgnoreCase);
    }

    private async Task<IReadOnlyList<SetProduct>> GetSetsAsync(ISqlSugarClient db)
    {
        await setsGate.WaitAsync();
        try
        {
            if (sets is { } cached && cached.ExpiresAt > timeProvider.GetUtcNow())
            {
                return cached.Items;
            }

            var items = await ReadSetsAsync(db);
            sets = (items, timeProvider.GetUtcNow().Add(SetsLifetime));
            return items;
        }
        finally
        {
            setsGate.Release();
        }
    }

    private static async Task<IReadOnlyList<SetProduct>> ReadSetsAsync(ISqlSugarClient db)
    {
        // 只有 1 个码的商品不可能是套装，先按码数筛掉，商品主档就只要读一千多行。
        var codesByProduct = (await db.Queryable<ProductSetCode>()
            .Where(code => code.IsActive && !code.IsDeleted)
            .Select(code => new ProductSetCode
            {
                SetCodeId = code.SetCodeId,
                ProductCode = code.ProductCode,
                SetProductCode = code.SetProductCode,
                SetItemNumber = code.SetItemNumber,
                SetBarcode = code.SetBarcode,
                SetRetailPrice = code.SetRetailPrice,
                SetType = code.SetType,
            })
            .ToListAsync())
            .GroupBy(code => code.ProductCode.Trim(), StringComparer.OrdinalIgnoreCase)
            .Where(codes => codes.Count() >= ProductSetStructure.MinChildren)
            .ToDictionary(codes => codes.Key, codes => codes.ToList(), StringComparer.OrdinalIgnoreCase);

        var result = new Dictionary<string, SetProduct>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in codesByProduct.Keys.Chunk(CodesPerQuery))
        {
            var codes = chunk.ToList();
            var products = await db.Queryable<Product>()
                .Where(product => !product.IsDeleted && product.ProductCode != null && codes.Contains(product.ProductCode))
                .Select(product => new
                {
                    product.ProductCode,
                    product.ItemNumber,
                    product.Barcode,
                    product.ProductType,
                    product.RetailPrice,
                })
                .ToListAsync();
            foreach (var product in products)
            {
                // SQL Server 比编码时不看尾部空格，字典看：对不上的跳过，不能让一行脏数据毁掉整份。
                var productCode = product.ProductCode!.Trim();
                if (!codesByProduct.TryGetValue(productCode, out var productCodes))
                {
                    continue;
                }

                var children = ProductSetStructure.ResolveChildren(
                    product.ProductType,
                    productCodes,
                    code => code.SetType,
                    code => code.SetItemNumber,
                    code => code.SetCodeId);
                if (children.Count == 0)
                {
                    continue;
                }

                result[productCode] = new SetProduct(
                    productCode,
                    product.ItemNumber,
                    product.Barcode,
                    product.RetailPrice,
                    children
                        .Select(child => new SetChild(
                            child.SetCodeId,
                            child.SetProductCode,
                            child.SetItemNumber,
                            child.SetBarcode,
                            child.SetRetailPrice))
                        .ToArray());
            }
        }

        return result.Values.ToArray();
    }

    private sealed record SetProduct(
        string ProductCode,
        string? ItemNumber,
        string? Barcode,
        decimal? RetailPrice,
        IReadOnlyList<SetChild> Children);

    private sealed record SetChild(
        string SetCodeId,
        string SetProductCode,
        string? ItemNumber,
        string? Barcode,
        decimal? RetailPrice);
}
