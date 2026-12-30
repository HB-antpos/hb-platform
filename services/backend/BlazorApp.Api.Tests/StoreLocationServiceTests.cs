using System.Reflection;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Services.StoreLocations;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>分店位置维护：保存、覆盖、清除、填错拦截与权限。</summary>
public sealed class StoreLocationServiceTests : IDisposable
{
    private readonly SqliteConnection _connection = new("Data Source=:memory:");
    private readonly SqlSugarClient _db;
    private readonly StoreLocationService _service;

    public StoreLocationServiceTests()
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
        _db.CodeFirst.InitTables(typeof(Store), typeof(StoreLocation));
        _db.Insertable(new Store { StoreGUID = "s-1", StoreCode = "1001", StoreName = "One" }).ExecuteCommand();
        _db.Insertable(new Store { StoreGUID = "s-gone", StoreCode = "1002", StoreName = "Gone", IsDeleted = true }).ExecuteCommand();
        _service = new StoreLocationService(_db, TimeProvider.System);
    }

    [Fact]
    public async Task 保存后可读出_再次保存覆盖同一行并记下修改人_清除后回到未设置()
    {
        Assert.True((await _service.SetAsync("s-1", Location(-27.47, 153.02), "alice")).Success);
        Assert.True((await _service.SetAsync("s-1", Location(-27.48, 153.03), " bob ")).Success);

        var row = Assert.Single((await _service.GetAllAsync()).Data!);
        Assert.Equal(("s-1", -27.48, 153.03, "bob"), (row.StoreGuid, row.Latitude, row.Longitude, row.UpdatedBy));

        Assert.True((await _service.ClearAsync("s-1")).Success);
        Assert.Empty((await _service.GetAllAsync()).Data!);
    }

    [Theory]
    [InlineData(null, 153.02, "STORE_LOCATION_REQUIRED")]
    [InlineData(-27.47, null, "STORE_LOCATION_REQUIRED")]
    [InlineData(153.02, -27.47, "STORE_LOCATION_OUT_OF_RANGE")] // 经纬度填反
    [InlineData(27.47, 153.02, "STORE_LOCATION_OUT_OF_RANGE")] // 漏了负号
    [InlineData(0.0, 0.0, "STORE_LOCATION_OUT_OF_RANGE")]
    [InlineData(double.NaN, 153.02, "STORE_LOCATION_OUT_OF_RANGE")]
    public async Task 填错的坐标不保存(double? latitude, double? longitude, string errorCode)
    {
        var result = await _service.SetAsync("s-1", Location(latitude, longitude), "alice");

        Assert.Equal(errorCode, result.ErrorCode);
        Assert.Empty((await _service.GetAllAsync()).Data!);
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("s-gone")]
    public async Task 分店不存在或已删除时不保存(string storeGuid) =>
        Assert.Equal("STORE_NOT_FOUND", (await _service.SetAsync(storeGuid, Location(-27.47, 153.02), "alice")).ErrorCode);

    [Theory]
    [InlineData(nameof(StoreLocationsController.GetAll), Permissions.Stores.View)]
    [InlineData(nameof(StoreLocationsController.Set), Permissions.Stores.Edit)]
    [InlineData(nameof(StoreLocationsController.Clear), Permissions.Stores.Edit)]
    public void 接口权限_查看认StoresView_修改认StoresEdit(string action, string policy)
    {
        Assert.Equal("api/stores/locations", typeof(StoreLocationsController).GetCustomAttribute<RouteAttribute>()!.Template);
        Assert.Equal(policy, typeof(StoreLocationsController).GetMethod(action)!.GetCustomAttribute<AuthorizeAttribute>()!.Policy);
    }

    private static SetStoreLocationDto Location(double? latitude, double? longitude) =>
        new() { Latitude = latitude, Longitude = longitude };

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
    }
}
