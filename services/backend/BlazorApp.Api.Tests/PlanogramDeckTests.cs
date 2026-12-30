using System.Text.Json;
using System.Text.Json.Nodes;
using BlazorApp.Api.Models.Planogram;
using BlazorApp.Api.Services.Planogram;
using BlazorApp.Shared.Models;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 商品陈列图二期：层板摆放（docs/plans/2026-12-28-planogram-deck-items.md）。
/// 几何规则本身由前后端共用的夹具 layout-cases.json 覆盖（见 <see cref="PlanogramPlanTests"/>），
/// 这里测的是服务层：层板清单和层板商品的保存 / 读取 / 字段校验、旧版页面不带层板时的沿用、
/// 复制、发布快照、导出导入。SQLite 临时库；商品与金额都是虚构的。
///
/// 货架：板面 870 × 1050，第 r 行孔 y = 25r；P100 = 120 × 180，P200 = 100 × 180；间距 10 / 10。
/// </summary>
public sealed class PlanogramDeckTests : IDisposable
{
    private static readonly DateTime Now = new(2026, 12, 28, 3, 0, 0, DateTimeKind.Utc);
    private const string Actor = "alice";

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"hb-planogram-deck-{Guid.NewGuid():N}.db");
    private readonly SqlSugarClient _db;
    private readonly PlanogramModelService _models;
    private readonly ProductDisplaySpecService _specs;
    private readonly PlanogramPlanService _plans;

    public PlanogramDeckTests()
    {
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = $"Data Source={_dbPath}",
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = true,
            InitKeyType = InitKeyType.Attribute,
        });
        _db.CodeFirst.InitTables(
            typeof(PlanogramShelfModel), typeof(PlanogramHookModel), typeof(ProductDisplaySpec),
            typeof(PlanogramHeader), typeof(PlanogramItem), typeof(PlanogramVersion),
            // 方案详情里的商品行带上下架状态，要查仓库商品表（和 PlanogramPlanTests 的夹具同一组表）
            typeof(Product), typeof(ProductCategory), typeof(ProductGrade), typeof(WarehouseProduct));
        _db.Ado.ExecuteCommand("CREATE UNIQUE INDEX UX_PlanogramVersion_Plan_Version ON PlanogramVersion (PlanogramGuid, Version)");
        var time = new FixedTime(Now);
        _models = new PlanogramModelService(_db, time);
        _specs = new ProductDisplaySpecService(_db, time);
        _plans = new PlanogramPlanService(_db, time);
        _db.Insertable(new Product { ProductCode = "P100", ItemNumber = "IT-100", ProductName = "收纳盒", RetailPrice = 4.5m }).ExecuteCommand();
        _db.Insertable(new Product { ProductCode = "P200", ItemNumber = "IT-200", ProductName = "文件夹", RetailPrice = 2.99m }).ExecuteCommand();
    }

    public void Dispose()
    {
        _db.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    private sealed class FixedTime(DateTime utcNow) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(utcNow, TimeSpan.Zero);
    }

    // ================================================================ 夹具数据

    private sealed record Seed(ShelfModelDto Shelf, HookModelDto Hook);

    private async Task<Seed> SeedModelsAsync()
    {
        var shelf = await _models.CreateShelfModelAsync(PlanogramPublishTests.Shelf(), Actor, default);
        Assert.True(shelf.Success, shelf.Message);
        var hook = await _models.CreateHookModelAsync(PlanogramPublishTests.Hook(), Actor, default);
        Assert.True(hook.Success, hook.Message);
        Assert.True((await _specs.SaveAsync("P100", PlanogramPublishTests.Spec(), Actor, default)).Success);
        Assert.True((await _specs.SaveAsync("P200", PlanogramPublishTests.Spec(100), Actor, default)).Success);
        return new Seed(shelf.Data!, hook.Data!);
    }

    private async Task<PlanogramDetailDto> NewPlanAsync(Seed seed, string name = "层板方案", int bayCount = 1)
    {
        var created = await _plans.CreateAsync(
            new PlanogramCreateRequest { Name = name, ShelfModelGuid = seed.Shelf.Guid, BayCount = bayCount }, Actor, default);
        Assert.True(created.Success, created.Message);
        return created.Data!;
    }

    private static PlanogramDeckDto Deck(int bay, int row, int thickness = 30) =>
        new() { BayIndex = bay, HoleRow = row, ThicknessMm = thickness };

    /// <summary>层板商品：row = 所在层板的行（0 = 底板），col = 这一层上左起第几个。</summary>
    private static PlanogramItemDto DeckItem(string guid, string product, int row, int col, int bay = 1, int? qty = null, int sort = 0) => new()
    {
        Guid = guid, BayIndex = bay, ItemType = PlanogramItemTypes.Deck, ProductCode = product, HookModelGuid = string.Empty,
        HoleCol = col, HoleRow = row, PerHookQty = qty, SortOrder = sort,
    };

    private static PlanogramSaveRequest SaveRequest(PlanogramDetailDto detail, List<PlanogramDeckDto>? decks, params PlanogramItemDto[] items)
    {
        var request = PlanogramPublishTests.SaveRequest(detail, items);
        request.Decks = decks;
        return request;
    }

    private async Task<PlanogramDetailDto> SaveOkAsync(PlanogramDetailDto detail, List<PlanogramDeckDto>? decks, params PlanogramItemDto[] items)
    {
        var saved = await _plans.SaveAsync(detail.Header.Guid, SaveRequest(detail, decks, items), Actor, default);
        Assert.True(saved.Success, saved.Message + " " + JsonSerializer.Serialize(saved.Details));
        return saved.Data!;
    }

    private static string[] Fields(object? details) =>
        Assert.IsType<List<PlanogramFieldError>>(details).Select(error => error.Field).OrderBy(field => field, StringComparer.Ordinal).ToArray();

    private static (string Code, string ItemGuid)[] Codes(IEnumerable<ConflictDto> conflicts) =>
        conflicts.Select(conflict => (conflict.Code, conflict.ItemGuid)).OrderBy(pair => pair).ToArray();

    private Task<PlanogramHeader> HeaderAsync(string planGuid) =>
        _db.Queryable<PlanogramHeader>().FirstAsync(header => header.Guid == planGuid);

    /// <summary>一块层板（第 1 节第 20 行）+ 层板上两个面位 + 底板上一个面位 + 一个挂钩商品，互不冲突。</summary>
    private static PlanogramItemDto[] MixedItems(string hookGuid, string prefix = "") => new[]
    {
        DeckItem(prefix + "d1", "P100", row: 20, col: 1),
        DeckItem(prefix + "d2", "P200", row: 20, col: 2, qty: 3, sort: 1),
        DeckItem(prefix + "d3", "P100", row: 0, col: 1, qty: 2, sort: 2),
        PlanogramPublishTests.Item(prefix + "h1", "P100", hookGuid, 20, 2, sort: 3),
    };

    [Fact]
    public async Task 列表_缩略图_层板商品按摆放的位置画()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        await SaveOkAsync(plan, new List<PlanogramDeckDto> { Deck(1, 20) }, DeckItem("d1", "P100", row: 20, col: 1), DeckItem("d2", "P200", row: 20, col: 2, sort: 1));

        var cover = (await _plans.ListAsync(null, null, null, 1, 50, default)).Data!.Items!.Single(row => row.Guid == plan.Header.Guid).Cover!;

        // 挨着摆：P100 宽 120，隔一个左右间距 10 是 P200；底边都落在层板上
        Assert.Equal(new[] { (120d, 180d), (100d, 180d) }, cover.Items.Select(item => (item.Width, item.Height)));
        Assert.Equal(130, cover.Items[1].X - cover.Items[0].X, 6);
        Assert.Equal(cover.Items[0].Y, cover.Items[1].Y);
    }

    // ================================================================ 保存与读取

    [Fact]
    public async Task 保存_层板和层板商品_读回来一致_件数按每面位件数_库里层板商品没有挂钩型号()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        Assert.Empty(plan.Decks);

        var saved = await SaveOkAsync(plan, new List<PlanogramDeckDto> { Deck(1, 20) }, MixedItems(seed.Hook.Guid));

        Assert.Empty(saved.Conflicts);
        var deck = Assert.Single(saved.Decks);
        Assert.Equal((1, 20, 30), (deck.BayIndex, deck.HoleRow, deck.ThicknessMm));
        var byGuid = saved.Items.ToDictionary(item => item.Guid);
        Assert.Equal(PlanogramItemTypes.Deck, byGuid["d1"].ItemType);
        Assert.Equal(PlanogramItemTypes.Deck, byGuid["d3"].ItemType);
        Assert.Equal(PlanogramItemTypes.Hook, byGuid["h1"].ItemType);
        Assert.Equal(string.Empty, byGuid["d2"].HookModelGuid);
        Assert.Equal((20, 2, (int?)3), (byGuid["d2"].HoleRow, byGuid["d2"].HoleCol, byGuid["d2"].PerHookQty));
        Assert.Equal((0, 1, (int?)2), (byGuid["d3"].HoleRow, byGuid["d3"].HoleCol, byGuid["d3"].PerHookQty));
        // 件数：d1 没填按 1、d2 = 3、d3 = 2、挂钩商品 ⌊(200 − 20) ÷ 30⌋ = 6；金额 1×4.5 + 3×2.99 + 2×4.5 + 6×4.5 = 49.47。
        Assert.Equal(4, saved.Stats.ItemCount);
        Assert.Equal(2, saved.Stats.SkuCount);
        Assert.Equal(12, saved.Stats.UnitCount);
        Assert.Equal(49.47m, saved.Stats.RetailValue);
        Assert.Equal(0, saved.Stats.ConflictCount);

        var rows = await _db.Queryable<PlanogramItem>().Where(item => item.PlanogramGuid == plan.Header.Guid).ToListAsync();
        Assert.Equal(3, rows.Count(row => row.ItemType == PlanogramItemTypes.Deck));
        Assert.All(rows.Where(row => row.ItemType == PlanogramItemTypes.Deck), row => Assert.Equal(string.Empty, row.HookModelGuid));
        Assert.Equal(seed.Hook.Guid, rows.Single(row => row.ItemType == PlanogramItemTypes.Hook).HookModelGuid);
        Assert.Equal("[{\"bayIndex\":1,\"holeRow\":20,\"thicknessMm\":30}]", (await HeaderAsync(plan.Header.Guid)).DecksJson);

        // 重新读取与保存返回的一致；列表里的统计也跟着走。
        var loaded = (await _plans.GetAsync(plan.Header.Guid, default)).Data!;
        Assert.Single(loaded.Decks);
        Assert.Equal(12, loaded.Stats.UnitCount);
        Assert.Empty(loaded.Conflicts);
        var listed = (await _plans.ListAsync(null, null, null, 1, 50, default)).Data!.Items!.Single(row => row.Guid == plan.Header.Guid);
        Assert.Equal((4, 2, 12, 0), (listed.ItemCount, listed.SkuCount, listed.UnitCount, listed.ConflictCount));
    }

    [Fact]
    public async Task 保存_层板按节和行排序_厚度原样保存()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed, bayCount: 2);

        var saved = await SaveOkAsync(plan, new List<PlanogramDeckDto> { Deck(2, 8, 45), Deck(1, 30), Deck(1, 12, 1), Deck(2, 3, 200) });

        Assert.Equal(
            new[] { (1, 12, 1), (1, 30, 30), (2, 3, 200), (2, 8, 45) },
            saved.Decks.Select(deck => (deck.BayIndex, deck.HoleRow, deck.ThicknessMm)).ToArray());
    }

    [Fact]
    public async Task 保存_请求里没带层板_沿用原有层板_传空数组才清空_清空后层板商品报没有层板()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        var withDeck = await SaveOkAsync(plan, new List<PlanogramDeckDto> { Deck(1, 20) }, DeckItem("d1", "P100", row: 20, col: 1));

        // 不认识层板的旧版页面：请求里根本没有 decks。层板要原样留着，不能被一次保存清掉。
        var keptByOldPage = await SaveOkAsync(withDeck, decks: null, DeckItem("d1", "P100", row: 20, col: 1));
        Assert.Single(keptByOldPage.Decks);
        Assert.Empty(keptByOldPage.Conflicts);
        Assert.NotNull((await HeaderAsync(plan.Header.Guid)).DecksJson);

        // 新版页面删光层板：传空数组。层板上的商品还在，按冲突标红，不拦保存。
        var cleared = await SaveOkAsync(keptByOldPage, new List<PlanogramDeckDto>(), DeckItem("d1", "P100", row: 20, col: 1));
        Assert.Empty(cleared.Decks);
        Assert.Equal(new[] { (PlanogramConflictCodes.DeckMissing, "d1") }, Codes(cleared.Conflicts));
        var header = await HeaderAsync(plan.Header.Guid);
        Assert.Null(header.DecksJson);
        Assert.Equal(1, header.ConflictCount);
    }

    [Fact]
    public async Task 详情_库里的层板清单是脏数据_方案照样打得开_脏的那几块被跳过()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        async Task<List<PlanogramDeckDto>> ReadWithAsync(string? decksJson)
        {
            await _db.Updateable<PlanogramHeader>().SetColumns(header => header.DecksJson == decksJson)
                .Where(header => header.Guid == plan.Header.Guid).ExecuteCommandAsync();
            var loaded = await _plans.GetAsync(plan.Header.Guid, default);
            Assert.True(loaded.Success, loaded.Message);
            return loaded.Data!.Decks;
        }

        Assert.Empty(await ReadWithAsync("不是 JSON"));
        Assert.Empty(await ReadWithAsync("{\"bayIndex\":1}"));
        Assert.Empty(await ReadWithAsync("null"));
        Assert.Empty(await ReadWithAsync("   "));
        // 节号 / 行号小于 1、同节同行重复、null 都跳过；厚度收回到 1～200；字段名大小写不敏感；结果按节、行排序。
        var decks = await ReadWithAsync(
            "[{\"bayIndex\":2,\"holeRow\":5,\"thicknessMm\":999},null,{\"bayIndex\":0,\"holeRow\":5,\"thicknessMm\":30}," +
            "{\"bayIndex\":1,\"holeRow\":0,\"thicknessMm\":30},{\"BayIndex\":1,\"HoleRow\":9,\"ThicknessMm\":0}," +
            "{\"bayIndex\":1,\"holeRow\":9,\"thicknessMm\":60}]");
        Assert.Equal(
            new[] { (1, 9, 1), (2, 5, 200) },
            decks.Select(deck => (deck.BayIndex, deck.HoleRow, deck.ThicknessMm)).ToArray());
    }

    // ================================================================ 字段校验

    [Fact]
    public async Task 保存_层板字段校验_节号_行号_厚度_重复_空_一次返回全部_库里不动()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        var request = SaveRequest(plan, new List<PlanogramDeckDto>
        {
            Deck(0, 5),      // [0] 节号 < 1
            Deck(13, 5),     // [1] 节号 > 12
            Deck(1, 0),      // [2] 第 0 行是底板，不能放层板
            Deck(1, 5, 0),   // [3] 厚度 < 1
            Deck(1, 6, 201), // [4] 厚度 > 200
            Deck(1, 7),      // [5] 合法
            Deck(1, 7, 60),  // [6] 同节同行重复
            null!,           // [7] 空
        });

        var result = await _plans.SaveAsync(plan.Header.Guid, request, Actor, default);

        Assert.False(result.Success);
        Assert.Equal(PlanogramErrorCodes.Validation, result.ErrorCode);
        Assert.Equal(
            new[] { "decks[0].bayIndex", "decks[1].bayIndex", "decks[2].holeRow", "decks[3].thicknessMm", "decks[4].thicknessMm", "decks[6].holeRow", "decks[7]" },
            Fields(result.Details));
        Assert.Null((await HeaderAsync(plan.Header.Guid)).DecksJson);

        // 块数上限 240：超出只报一条，不逐块展开。
        var tooMany = SaveRequest(plan, Enumerable.Range(0, PlanogramDeckDefaults.MaxDecks + 1).Select(i => Deck(i % 12 + 1, i / 12 + 1)).ToList());
        var rejected = await _plans.SaveAsync(plan.Header.Guid, tooMany, Actor, default);
        Assert.Equal(new[] { "decks" }, Fields(rejected.Details));

        // 正好 240 块可以保存；行号超出货架孔阵（41 行）不拦，那是几何校验的事。
        var atLimit = SaveRequest(plan, Enumerable.Range(0, PlanogramDeckDefaults.MaxDecks).Select(i => Deck(i % 12 + 1, i / 12 + 30)).ToList());
        var accepted = await _plans.SaveAsync(plan.Header.Guid, atLimit, Actor, default);
        Assert.True(accepted.Success, accepted.Message + " " + JsonSerializer.Serialize(accepted.Details));
        Assert.Equal(PlanogramDeckDefaults.MaxDecks, accepted.Data!.Decks.Count);
    }

    [Fact]
    public async Task 保存_层板商品字段校验_不能带挂钩型号_行不能小于0_左起顺序从1起_每面位件数至少1()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        var request = SaveRequest(plan, new List<PlanogramDeckDto> { Deck(1, 20) },
            DeckItem("a", "P100", row: 20, col: 1),
            DeckItem("b", "P100", row: -1, col: 1),
            DeckItem("c", "P100", row: 20, col: 0),
            DeckItem("d", "P100", row: 20, col: 2, qty: 0),
            DeckItem("e", "P100", row: 0, col: 1));
        request.Items![0].HookModelGuid = seed.Hook.Guid;
        request.Items![4].ItemType = 9;

        var result = await _plans.SaveAsync(plan.Header.Guid, request, Actor, default);

        Assert.False(result.Success);
        Assert.Equal(PlanogramErrorCodes.Validation, result.ErrorCode);
        // 最后一条 itemType = 9 不认识：按挂钩商品往下查，所以还会报「挂钩型号不能为空」。
        Assert.Equal(
            new[] { "items[0].hookModelGuid", "items[1].holeRow", "items[2].holeCol", "items[3].perHookQty", "items[4].hookModelGuid", "items[4].itemType" },
            Fields(result.Details));
        var message = Assert.IsType<List<PlanogramFieldError>>(result.Details).Single(error => error.Field == "items[3].perHookQty").Message;
        Assert.Contains("每面位件数", message);
        Assert.Empty(await _db.Queryable<PlanogramItem>().Where(item => item.PlanogramGuid == plan.Header.Guid).ToListAsync());
    }

    [Fact]
    public async Task 保存_层板商品的货号必须存在_缺陈列参数按冲突返回()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        _db.Insertable(new Product { ProductCode = "P300", ItemNumber = "IT-300", ProductName = "没设参数的商品", RetailPrice = 6m }).ExecuteCommand();

        var unknown = await _plans.SaveAsync(
            plan.Header.Guid, SaveRequest(plan, new List<PlanogramDeckDto>(), DeckItem("x", "NOPE", row: 0, col: 1)), Actor, default);
        Assert.Equal(new[] { "items[0].productCode" }, Fields(unknown.Details));

        var saved = await SaveOkAsync(plan, new List<PlanogramDeckDto>(), DeckItem("x", "P300", row: 0, col: 1), DeckItem("y", "P100", row: 0, col: 2, sort: 1));
        Assert.Equal(new[] { (PlanogramConflictCodes.ProductSpecMissing, "x") }, Codes(saved.Conflicts));
        // 缺参数的不占位也不计件数：只算 y 的 1 件。
        Assert.Equal(1, saved.Stats.UnitCount);
    }

    // ================================================================ 校验接口

    [Fact]
    public async Task 校验_四种层板冲突都按条目返回_没带层板时用已保存的层板()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        var saved = await SaveOkAsync(plan, new List<PlanogramDeckDto> { Deck(1, 20) });
        var items = new List<PlanogramItemDto>
        {
            DeckItem("ok", "P100", row: 20, col: 1),
            DeckItem("missing", "P100", row: 9, col: 1),
            DeckItem("tall", "P100", row: 5, col: 1),
            // 挂在第 14 行：商品 390–570，压到 500–530 的层板。
            PlanogramPublishTests.Item("blocked", "P100", seed.Hook.Guid, 20, 14),
        };
        // 底板上摆 7 个 P100：每个占 120 + 间距 10，第 7 个右边缘 910 > 860。
        items.AddRange(Enumerable.Range(1, 7).Select(col => DeckItem($"b{col}", "P100", row: 0, col: col)));

        // 带上第 5 行的层板（上表面 125）：tall 高 180，顶到板外 → DECK_HEADROOM。
        var request = SaveRequest(saved, new List<PlanogramDeckDto> { Deck(1, 20), Deck(1, 5) }, items.ToArray());
        var result = await _plans.ValidateAsync(plan.Header.Guid, request, default);

        Assert.True(result.Success, result.Message);
        Assert.Equal(
            new[]
            {
                (PlanogramConflictCodes.DeckBlocked, "blocked"),
                (PlanogramConflictCodes.DeckHeadroom, "tall"),
                (PlanogramConflictCodes.DeckMissing, "missing"),
                (PlanogramConflictCodes.DeckOverflow, "b7"),
            },
            Codes(result.Data!.Conflicts));
        Assert.All(result.Data.Conflicts, conflict => Assert.Equal(PlanogramSeverity.Error, conflict.Severity));
        Assert.All(result.Data.Conflicts, conflict => Assert.False(string.IsNullOrWhiteSpace(conflict.Message)));
        Assert.Equal(4, result.Data.Stats.ConflictCount);

        // 请求里没带 decks：用方案已保存的那一块（第 20 行）。第 5 行没有层板了，tall 变成 DECK_MISSING。
        request.Decks = null;
        var withSavedDecks = await _plans.ValidateAsync(plan.Header.Guid, request, default);
        Assert.Contains((PlanogramConflictCodes.DeckMissing, "tall"), Codes(withSavedDecks.Data!.Conflicts));
        Assert.DoesNotContain(withSavedDecks.Data.Conflicts, conflict => conflict.Code == PlanogramConflictCodes.DeckHeadroom);
        // 校验不落库。
        Assert.Empty(await _db.Queryable<PlanogramItem>().Where(item => item.PlanogramGuid == plan.Header.Guid).ToListAsync());
    }

    // ================================================================ 复制 / 发布

    [Fact]
    public async Task 复制_带上层板和层板商品()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        await SaveOkAsync(plan, new List<PlanogramDeckDto> { Deck(1, 20, 45) }, MixedItems(seed.Hook.Guid));

        var copied = await _plans.DuplicateAsync(plan.Header.Guid, new PlanogramDuplicateRequest { Name = "层板方案 副本" }, Actor, default);

        Assert.True(copied.Success, copied.Message);
        var copy = copied.Data!;
        Assert.NotEqual(plan.Header.Guid, copy.Header.Guid);
        var deck = Assert.Single(copy.Decks);
        Assert.Equal((1, 20, 45), (deck.BayIndex, deck.HoleRow, deck.ThicknessMm));
        Assert.Equal(3, copy.Items.Count(item => item.ItemType == PlanogramItemTypes.Deck));
        Assert.Equal(1, copy.Items.Count(item => item.ItemType == PlanogramItemTypes.Hook));
        Assert.Empty(copy.Conflicts);
        Assert.Equal(12, copy.Stats.UnitCount);
        Assert.Equal(0, copy.Header.ConflictCount);
    }

    [Fact]
    public async Task 发布_快照带层板和层板商品_一期的旧快照没有层板字段读成空数组()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        var saved = await SaveOkAsync(plan, new List<PlanogramDeckDto> { Deck(1, 20) }, MixedItems(seed.Hook.Guid));

        var published = await _plans.PublishAsync(plan.Header.Guid, PlanogramPublishTests.PublishRequest(saved), "boss", default);
        Assert.True(published.Success, published.Message + " " + JsonSerializer.Serialize(published.Details));

        var snapshot = (await _plans.GetVersionAsync(plan.Header.Guid, 1, default)).Data!;
        var deck = Assert.Single(snapshot.Decks);
        Assert.Equal((1, 20, 30), (deck.BayIndex, deck.HoleRow, deck.ThicknessMm));
        Assert.Equal(3, snapshot.Items.Count(item => item.ItemType == PlanogramItemTypes.Deck));
        Assert.Equal(12, snapshot.Stats.UnitCount);
        // 快照里的挂钩型号只留用到的：层板商品不占一个「空型号」。
        Assert.Equal(seed.Hook.Guid, Assert.Single(snapshot.HookModels).Guid);

        // 发布之后再改层板（加厚到 45），历史版本不受影响。
        var afterPublish = (await _plans.GetAsync(plan.Header.Guid, default)).Data!;
        var edited = await SaveOkAsync(afterPublish, new List<PlanogramDeckDto> { Deck(1, 20, 45) }, MixedItems(seed.Hook.Guid));
        Assert.Equal(45, Assert.Single(edited.Decks).ThicknessMm);
        Assert.Equal(30, Assert.Single((await _plans.GetVersionAsync(plan.Header.Guid, 1, default)).Data!.Decks).ThicknessMm);

        // 一期发布的快照里没有 decks、明细也没有层板商品：读出来层板是空数组，不是 null。
        var row = await _db.Queryable<PlanogramVersion>().FirstAsync(version => version.PlanogramGuid == plan.Header.Guid && version.Version == 1);
        var legacy = JsonNode.Parse(row.LayoutJson!)!.AsObject();
        Assert.True(legacy.Remove("decks"));
        row.LayoutJson = legacy.ToJsonString();
        await _db.Updateable(row).UpdateColumns(version => new { version.LayoutJson }).ExecuteCommandAsync();
        var legacySnapshot = (await _plans.GetVersionAsync(plan.Header.Guid, 1, default)).Data!;
        Assert.NotNull(legacySnapshot.Decks);
        Assert.Empty(legacySnapshot.Decks);
    }

    [Fact]
    public async Task 发布_有层板冲突时拦下来()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        var saved = await SaveOkAsync(plan, new List<PlanogramDeckDto>(), DeckItem("d1", "P100", row: 20, col: 1));

        var result = await _plans.PublishAsync(plan.Header.Guid, PlanogramPublishTests.PublishRequest(saved), "boss", default);

        Assert.Equal(PlanogramErrorCodes.HasConflicts, result.ErrorCode);
        var blocking = Assert.IsType<List<ConflictDto>>(result.Details);
        Assert.Equal(PlanogramConflictCodes.DeckMissing, Assert.Single(blocking).Code);
    }

    // ================================================================ 导出 / 导入

    [Fact]
    public async Task 导出_带层板的方案是版本2_层板商品没有挂钩型号编码_只有挂钩商品的方案仍是版本1()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        await SaveOkAsync(plan, new List<PlanogramDeckDto> { Deck(1, 20, 45) }, MixedItems(seed.Hook.Guid));

        var file = (await _plans.ExportAsync(plan.Header.Guid, default)).Data!;

        Assert.Equal(PlanogramExportFormat.CurrentVersion, file.FormatVersion);
        Assert.Equal(2, file.FormatVersion);
        var deck = Assert.Single(file.Decks!);
        Assert.Equal((1, 20, 45), (deck.BayIndex, deck.HoleRow, deck.ThicknessMm));
        var onDeck = file.Items!.Where(item => item.ItemType == PlanogramItemTypes.Deck).ToList();
        Assert.Equal(3, onDeck.Count);
        Assert.All(onDeck, item => Assert.Equal(string.Empty, item.HookModelCode));
        var hung = file.Items!.Single(item => item.ItemType == PlanogramItemTypes.Hook);
        Assert.Equal(seed.Hook.Code, hung.HookModelCode);
        var facing = onDeck.Single(item => item.ProductCode == "P200");
        Assert.Equal((20, 2, (int?)3), (facing.HoleRow, facing.HoleCol, facing.PerHookQty));

        // 只有层板、还没摆商品也算带层板内容。
        var decksOnly = await NewPlanAsync(seed, "只有层板");
        await SaveOkAsync(decksOnly, new List<PlanogramDeckDto> { Deck(1, 20) });
        Assert.Equal(2, (await _plans.ExportAsync(decksOnly.Header.Guid, default)).Data!.FormatVersion);

        // 只有挂钩商品：仍是版本 1、没有 decks，旧环境照样能导入。
        var hookOnly = await NewPlanAsync(seed, "只有挂钩");
        await SaveOkAsync(hookOnly, new List<PlanogramDeckDto>(), PlanogramPublishTests.TwoCleanItems(seed.Hook.Guid, "k"));
        var hookFile = (await _plans.ExportAsync(hookOnly.Header.Guid, default)).Data!;
        Assert.Equal(PlanogramExportFormat.HookOnlyVersion, hookFile.FormatVersion);
        Assert.Null(hookFile.Decks);
        Assert.All(hookFile.Items!, item => Assert.Equal(PlanogramItemTypes.Hook, item.ItemType));
    }

    [Fact]
    public async Task 导入_版本2的文件_层板和层板商品原样建出来_导出再导入结果一致()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        await SaveOkAsync(plan, new List<PlanogramDeckDto> { Deck(1, 20, 45) }, MixedItems(seed.Hook.Guid));
        var file = (await _plans.ExportAsync(plan.Header.Guid, default)).Data!;
        // 走一遍真实的 JSON 往返：文件是用户下载后再上传的。
        var uploaded = JsonSerializer.Deserialize<PlanogramImportRequest>(
            JsonSerializer.Serialize(file, PlanogramPublishTests.WebJson), PlanogramPublishTests.WebJson)!;
        uploaded.Name = "导入的层板方案";

        var imported = await _plans.ImportAsync(uploaded, Actor, default);

        Assert.True(imported.Success, imported.Message + " " + JsonSerializer.Serialize(imported.Details));
        var detail = imported.Data!;
        Assert.NotEqual(plan.Header.Guid, detail.Header.Guid);
        Assert.Equal(PlanogramStatus.Draft, detail.Header.Status);
        var deck = Assert.Single(detail.Decks);
        Assert.Equal((1, 20, 45), (deck.BayIndex, deck.HoleRow, deck.ThicknessMm));
        Assert.Equal(3, detail.Items.Count(item => item.ItemType == PlanogramItemTypes.Deck));
        Assert.All(detail.Items.Where(item => item.ItemType == PlanogramItemTypes.Deck), item => Assert.Equal(string.Empty, item.HookModelGuid));
        Assert.Equal(seed.Hook.Guid, detail.Items.Single(item => item.ItemType == PlanogramItemTypes.Hook).HookModelGuid);
        Assert.Empty(detail.Conflicts);
        Assert.Equal(12, detail.Stats.UnitCount);
        Assert.Equal(49.47m, detail.Stats.RetailValue);
    }

    [Fact]
    public async Task 导入_版本1的旧文件没有层板字段_按没有层板处理_层板商品写了挂钩编码指回文件里的位置()
    {
        var seed = await SeedModelsAsync();

        // 一期导出的文件：没有 decks、明细没有 itemType。
        var legacyJson =
            "{\"formatVersion\":1,\"plan\":{\"name\":\"旧文件\",\"bayCount\":1,\"gapXMm\":10,\"gapYMm\":10}," +
            $"\"shelfModelCode\":\"{seed.Shelf.Code}\"," +
            $"\"items\":[{{\"bayIndex\":1,\"productCode\":\"P100\",\"hookModelCode\":\"{seed.Hook.Code}\",\"holeCol\":5,\"holeRow\":3}}]}}";
        var legacy = JsonSerializer.Deserialize<PlanogramImportRequest>(legacyJson, PlanogramPublishTests.WebJson)!;
        Assert.Null(legacy.Decks);
        var imported = await _plans.ImportAsync(legacy, Actor, default);
        Assert.True(imported.Success, imported.Message + " " + JsonSerializer.Serialize(imported.Details));
        Assert.Empty(imported.Data!.Decks);
        Assert.Equal(PlanogramItemTypes.Hook, Assert.Single(imported.Data.Items).ItemType);
        Assert.Null((await HeaderAsync(imported.Data.Header.Guid)).DecksJson);

        // 层板商品不认挂钩型号编码：写了已有的编码、没有的编码都一样，报在文件里的 hookModelCode 上（而不是「找不到挂钩型号」）。
        var bad = new PlanogramImportRequest
        {
            FormatVersion = 2,
            ShelfModelCode = seed.Shelf.Code,
            Plan = new PlanogramExportPlanDto { Name = "写错的文件", BayCount = 1 },
            Decks = new List<PlanogramDeckDto> { Deck(1, 20), Deck(1, 20) },
            Items = new List<PlanogramExportItemDto>
            {
                new() { ItemType = PlanogramItemTypes.Deck, BayIndex = 1, ProductCode = "P100", HookModelCode = "NO-SUCH-HOOK", HoleCol = 1, HoleRow = 20 },
                new() { ItemType = PlanogramItemTypes.Deck, BayIndex = 1, ProductCode = "P100", HookModelCode = seed.Hook.Code, HoleCol = 2, HoleRow = 20 },
            },
        };
        var rejected = await _plans.ImportAsync(bad, Actor, default);
        Assert.Equal(PlanogramErrorCodes.Validation, rejected.ErrorCode);
        Assert.Equal(new[] { "decks[1].holeRow", "items[0].hookModelCode", "items[1].hookModelCode" }, Fields(rejected.Details));
        Assert.Equal(1, await _db.Queryable<PlanogramHeader>().CountAsync());
    }

    // ================================================================ 平放（itemType = 3）

    /// <summary>平放的层板商品：字段和层板商品一样，只是 itemType = 3，perHookQty = 叠几件。</summary>
    private static PlanogramItemDto FlatItem(string guid, string product, int row, int col, int bay = 1, int? qty = null, int sort = 0)
    {
        var item = DeckItem(guid, product, row, col, bay, qty, sort);
        item.ItemType = PlanogramItemTypes.DeckFlat;
        return item;
    }

    [Fact]
    public async Task 平放_矮层里立着放不下的平放放得下_叠多了才报净高不够_件数按叠的件数()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        // 第 5 行的层板占 125–155，第 8 行的上表面在 200：这一层净高 45，再留上下间距 10，只放得下 35 高。
        var decks = new List<PlanogramDeckDto> { Deck(1, 5), Deck(1, 8) };
        var request = SaveRequest(plan, decks,
            FlatItem("flat1", "P100", row: 8, col: 1),           // 厚 30 × 1 件 = 30，放得下
            FlatItem("flat2", "P100", row: 8, col: 2, qty: 2),   // 厚 30 × 2 件 = 60，放不下
            DeckItem("stand", "P100", row: 8, col: 3),           // 立着放高 180，放不下
            FlatItem("flat3", "P200", row: 0, col: 1, qty: 3));  // 底板上叠 3 件

        var result = await _plans.ValidateAsync(plan.Header.Guid, request, default);

        Assert.True(result.Success, result.Message);
        Assert.Equal(
            new[] { (PlanogramConflictCodes.DeckHeadroom, "flat2"), (PlanogramConflictCodes.DeckHeadroom, "stand") },
            Codes(result.Data!.Conflicts));
        // 提示里说的是平放之后占的高，不是包装高。
        var flatMessage = result.Data.Conflicts.Single(conflict => conflict.ItemGuid == "flat2").Message;
        Assert.Contains("平放后高 60 mm", flatMessage);
        Assert.Contains("35 mm", flatMessage);
        Assert.Contains("商品高 180 mm", result.Data.Conflicts.Single(conflict => conflict.ItemGuid == "stand").Message);
        Assert.Equal(1 + 2 + 1 + 3, result.Data.Stats.UnitCount);
    }

    [Fact]
    public async Task 平放_列表缩略图只画叠起来的那一条_并标出是平放()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        await SaveOkAsync(plan, new List<PlanogramDeckDto> { Deck(1, 20) }, FlatItem("f1", "P100", row: 20, col: 1, qty: 3), DeckItem("d2", "P200", row: 20, col: 2, sort: 1));

        var cover = (await _plans.ListAsync(null, null, null, 1, 50, default)).Data!.Items!.Single(row => row.Guid == plan.Header.Guid).Cover!;

        // P100 是 120 × 180 × 30：平放叠 3 件 = 120 宽、90 高的一条，不是立起来的 180；旁边立着的不变，底边都落在层板上
        var flat = Assert.Single(cover.Items, item => item.Flat);
        var standing = Assert.Single(cover.Items, item => !item.Flat);
        Assert.Equal((120d, 90d), (flat.Width, flat.Height));
        Assert.Equal((100d, 180d), (standing.Width, standing.Height));
        Assert.Equal(standing.Y + standing.Height, flat.Y + flat.Height, 6);
        Assert.Equal(130, standing.X - flat.X, 6);
    }

    [Fact]
    public async Task 平放_保存后读回来仍是平放_库里没有挂钩型号_复制和发布快照都带着()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        var decks = new List<PlanogramDeckDto> { Deck(1, 5), Deck(1, 8) };

        var saved = await SaveOkAsync(plan, decks,
            FlatItem("flat1", "P100", row: 8, col: 1),
            FlatItem("flat2", "P200", row: 8, col: 2, sort: 1),
            FlatItem("flat3", "P200", row: 0, col: 1, qty: 3, sort: 2),
            DeckItem("stand", "P100", row: 0, col: 2, sort: 3));

        Assert.Empty(saved.Conflicts);
        Assert.Equal(3, saved.Items.Count(item => item.ItemType == PlanogramItemTypes.DeckFlat));
        Assert.Equal(PlanogramItemTypes.Deck, saved.Items.Single(item => item.Guid == "stand").ItemType);
        Assert.Equal(1 + 1 + 3 + 1, saved.Stats.UnitCount);
        Assert.Equal(4.5m + 2.99m + 3 * 2.99m + 4.5m, saved.Stats.RetailValue);

        var rows = await _db.Queryable<PlanogramItem>().Where(item => item.PlanogramGuid == plan.Header.Guid).ToListAsync();
        Assert.Equal(3, rows.Count(row => row.ItemType == PlanogramItemTypes.DeckFlat));
        Assert.All(rows, row => Assert.Equal(string.Empty, row.HookModelGuid));

        var copy = (await _plans.DuplicateAsync(plan.Header.Guid, new PlanogramDuplicateRequest { Name = "平放副本" }, Actor, default)).Data!;
        Assert.Equal(3, copy.Items.Count(item => item.ItemType == PlanogramItemTypes.DeckFlat));
        Assert.Empty(copy.Conflicts);

        var published = await _plans.PublishAsync(plan.Header.Guid, PlanogramPublishTests.PublishRequest(saved), "boss", default);
        Assert.True(published.Success, published.Message + " " + JsonSerializer.Serialize(published.Details));
        var snapshot = (await _plans.GetVersionAsync(plan.Header.Guid, 1, default)).Data!;
        Assert.Equal(3, snapshot.Items.Count(item => item.ItemType == PlanogramItemTypes.DeckFlat));
        Assert.Equal(1 + 1 + 3 + 1, snapshot.Stats.UnitCount);
    }

    [Fact]
    public async Task 平放_字段规则和层板商品一样_不认识的类型仍然拦下()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        var request = SaveRequest(plan, new List<PlanogramDeckDto> { Deck(1, 20) },
            FlatItem("a", "P100", row: 20, col: 1),
            FlatItem("b", "P100", row: -1, col: 1),
            FlatItem("c", "P100", row: 20, col: 0),
            FlatItem("d", "P100", row: 20, col: 2, qty: 0),
            FlatItem("e", "P100", row: 0, col: 1));
        request.Items![0].HookModelGuid = seed.Hook.Guid;
        request.Items![4].ItemType = 4;

        var result = await _plans.SaveAsync(plan.Header.Guid, request, Actor, default);

        Assert.Equal(PlanogramErrorCodes.Validation, result.ErrorCode);
        Assert.Equal(
            new[] { "items[0].hookModelGuid", "items[1].holeRow", "items[2].holeCol", "items[3].perHookQty", "items[4].hookModelGuid", "items[4].itemType" },
            Fields(result.Details));
        Assert.Empty(await _db.Queryable<PlanogramItem>().Where(item => item.PlanogramGuid == plan.Header.Guid).ToListAsync());
    }

    [Fact]
    public async Task 平放_导出带着类型3_导出再导入仍是平放()
    {
        var seed = await SeedModelsAsync();
        var plan = await NewPlanAsync(seed);
        await SaveOkAsync(plan, new List<PlanogramDeckDto> { Deck(1, 5), Deck(1, 8) },
            FlatItem("flat1", "P100", row: 8, col: 1),
            FlatItem("flat2", "P200", row: 0, col: 1, qty: 3, sort: 1),
            DeckItem("stand", "P100", row: 0, col: 2, sort: 2));

        var file = (await _plans.ExportAsync(plan.Header.Guid, default)).Data!;

        // 版本号不升：#1848 的旧环境导入时会被保存校验明确拦下（itemType 不认识），不会悄悄当成立放。
        Assert.Equal(2, file.FormatVersion);
        Assert.Equal(
            new[] { PlanogramItemTypes.DeckFlat, PlanogramItemTypes.DeckFlat, PlanogramItemTypes.Deck },
            file.Items!.Select(item => item.ItemType).ToArray());
        Assert.All(file.Items!, item => Assert.Equal(string.Empty, item.HookModelCode));

        var uploaded = JsonSerializer.Deserialize<PlanogramImportRequest>(
            JsonSerializer.Serialize(file, PlanogramPublishTests.WebJson), PlanogramPublishTests.WebJson)!;
        uploaded.Name = "导入的平放方案";
        var imported = await _plans.ImportAsync(uploaded, Actor, default);

        Assert.True(imported.Success, imported.Message + " " + JsonSerializer.Serialize(imported.Details));
        Assert.Equal(2, imported.Data!.Items.Count(item => item.ItemType == PlanogramItemTypes.DeckFlat));
        Assert.Equal(1, imported.Data.Items.Count(item => item.ItemType == PlanogramItemTypes.Deck));
        Assert.Empty(imported.Data.Conflicts);
        Assert.Equal(1 + 3 + 1, imported.Data.Stats.UnitCount);
    }
}
