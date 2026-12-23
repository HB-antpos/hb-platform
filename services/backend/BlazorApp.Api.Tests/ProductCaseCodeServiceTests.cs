using BlazorApp.Api.Services.ProductCaseCodes;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.Data.Sqlite;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>外箱箱码的件数：没记过返回空、记住后可改、错码和离谱件数不收。</summary>
public sealed class ProductCaseCodeServiceTests : IDisposable
{
    private const string CaseCode = "19333527854091";
    private readonly SqliteConnection _connection = new("Data Source=:memory:");
    private readonly SqlSugarClient _db;
    private readonly ProductCaseCodeService _service;

    public ProductCaseCodeServiceTests()
    {
        _connection.Open();
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _connection.ConnectionString,
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = false,
            InitKeyType = InitKeyType.Attribute,
        });
        _db.Ado.Connection = _connection;
        _db.CodeFirst.InitTables(typeof(ProductCaseCode));
        _service = new ProductCaseCodeService(_db, TimeProvider.System);
    }

    [Fact]
    public async Task 没记过返回空件数_记住后读得到_再记覆盖同一行并换修改人()
    {
        var empty = await _service.GetAsync(CaseCode);
        Assert.True(empty.Success);
        Assert.Null(empty.Data!.PiecesPerCase);

        Assert.True((await _service.SetAsync(CaseCode, Pieces(24), "alice")).Success);
        Assert.Equal(24, (await _service.GetAsync($" {CaseCode} ")).Data!.PiecesPerCase);

        Assert.True((await _service.SetAsync(CaseCode, Pieces(48), " bob ")).Success);
        var row = Assert.Single(_db.Queryable<ProductCaseCode>().ToList());
        Assert.Equal((CaseCode, 48, "bob"), (row.CaseCode, row.PiecesPerCase, row.UpdatedBy));
    }

    [Theory]
    [InlineData("19333527854092")] // 校验位不对
    [InlineData("9333527854094")] // 单件条码
    [InlineData("BX2612230004")]
    [InlineData("")]
    [InlineData(null)]
    public async Task 不是箱码的不读也不记(string? code)
    {
        Assert.Equal("CASE_CODE_INVALID", (await _service.GetAsync(code)).ErrorCode);
        Assert.Equal("CASE_CODE_INVALID", (await _service.SetAsync(code, Pieces(24), "alice")).ErrorCode);
        Assert.Empty(_db.Queryable<ProductCaseCode>().ToList());
    }

    [Theory]
    [InlineData(null)]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(100001)]
    public async Task 件数没填或超范围不记(int? pieces)
    {
        Assert.Equal("CASE_CODE_PIECES_OUT_OF_RANGE", (await _service.SetAsync(CaseCode, Pieces(pieces), "alice")).ErrorCode);
        Assert.Empty(_db.Queryable<ProductCaseCode>().ToList());
    }

    private static SetProductCaseCodeDto Pieces(int? value) => new() { PiecesPerCase = value };

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
    }
}
