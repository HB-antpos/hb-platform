using System.Security.Cryptography;
using System.Text;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.Packing;

/// <summary>
/// 复制箱：照一只已封箱的箱，建出若干只商品和数量完全一样的新箱，直接是已封箱状态。
/// 门店常见「同一款货一口气装几十箱」，每只都重新扫一遍既慢又容易数错。
/// 只建箱记录，不改库存；新箱各有自己的箱号，之后和普通箱没有区别。
/// </summary>
internal sealed partial class PackingService
{
    /// <summary>一次最多复制几只：再多多半是手误，真要更多再点一次。</summary>
    internal const int MaxCopyCartons = 20;

    public async Task<PackingResult<PackingCopyCartonsDto>> CopyCartonAsync(
        PackingOperator op,
        string cartonGuid,
        PackingCopyCartonRequestDto request
    )
    {
        if (request.ClientRequestId == Guid.Empty)
        {
            return CopyFail(400, PackingErrorCodes.InvalidRequest, "缺少请求编号");
        }

        if (request.Count < 1 || request.Count > MaxCopyCartons)
        {
            return CopyFail(400, PackingErrorCodes.QuantityOutOfRange, $"一次最多复制 {MaxCopyCartons} 只");
        }

        var ownerCode = await _db.Queryable<PackCarton>()
            .Where(item => item.CartonGUID == cartonGuid)
            .Select(item => item.OwnerCode)
            .FirstAsync();
        if (string.IsNullOrEmpty(ownerCode) || !op.Has(ownerCode))
        {
            return CopyFail(404, PackingErrorCodes.CartonNotFound, "找不到该箱");
        }

        var destination = await ResolveDestinationAsync(ownerCode, request);
        if (destination.Error != null)
        {
            return CopyFail(400, PackingErrorCodes.DestinationInvalid, destination.Error);
        }

        var originName = await OwnerNameAsync(ownerCode);
        return await ExecuteInTransactionAsync(async () =>
        {
            // 锁住原箱：复制期间别人不能开箱改数量；同一个请求并发重放也在这里排队，后到的能看到先到的结果。
            var source = await LockCartonAsync(cartonGuid);

            // 新箱的 GUID 由「原箱 + 请求编号 + 第几只」算出，不用另建表就能认出重放：
            // 网络超时后重试，算出来的是同一批 GUID，直接把已建好的箱还回去，不会多建。
            // 按上限而不是按本次只数去查：同一个编号就算改了只数，也只认第一次的结果。
            var copyGuids = Enumerable.Range(1, MaxCopyCartons)
                .Select(index => CopyCartonGuid(cartonGuid, request.ClientRequestId, index))
                .ToList();
            var existing = await _db.Queryable<PackCarton>().Where(item => copyGuids.Contains(item.CartonGUID)).ToListAsync();
            if (existing.Count > 0)
            {
                return PackingResult<PackingCopyCartonsDto>.Ok(await BuildCopyResultAsync(source!, existing, duplicate: true));
            }

            var denied = CheckEditable(op, source, requirePacking: false, null);
            if (denied != null)
            {
                return CopyFail(denied.StatusCode, denied.ErrorCode!, denied.Message!);
            }

            if (source!.Status != PackCartonStatuses.Sealed)
            {
                return CopyFail(409, PackingErrorCodes.CartonNotSealed, "只有已封箱的箱可以复制");
            }

            var items = await _db.Queryable<PackCartonItem>().Where(item => item.CartonGUID == cartonGuid).ToListAsync();
            if (items.Count == 0)
            {
                return CopyFail(409, PackingErrorCodes.CartonEmpty, "空箱不能复制");
            }

            var numbers = await NextNumberRangeAsync(CartonPrefix, 4, ownerCode, request.Count);
            var now = UtcNow();
            // 商品、数量、备注、重量照抄；订货单、存放位置、托盘、空箱标批次都不带：
            // 那些说的是「原来那只箱在哪、为谁装」，不是箱里装了什么。
            var cartons = numbers.Select((number, index) => new PackCarton
            {
                CartonGUID = copyGuids[index],
                CartonNo = number,
                Status = PackCartonStatuses.Sealed,
                OwnerCode = ownerCode,
                OriginCode = ownerCode,
                OriginName = originName,
                DestinationType = destination.Type,
                DestinationCode = destination.Code,
                CarrierGUID = destination.CarrierGuid,
                WeightKg = source.WeightKg,
                Remark = source.Remark,
                CreatedAtUtc = now,
                CreatedByUserGuid = op.UserGuid,
                CreatedByName = op.Name,
                SealedAtUtc = now,
                SealedByUserGuid = op.UserGuid,
                SealedByName = op.Name,
                UpdatedAtUtc = now,
            }).ToList();
            var copiedItems = cartons
                .SelectMany(carton => items.Select(item => new PackCartonItem
                {
                    CartonGUID = carton.CartonGUID,
                    ProductCode = item.ProductCode,
                    Quantity = item.Quantity,
                    // 套装分到各子项的件数也照抄：复制出来的箱装的是一样的货。
                    ChildQuantities = item.ChildQuantities,
                    UpdatedAtUtc = now,
                    UpdatedByName = op.Name,
                }))
                .ToList();
            var events = cartons
                .Select(carton => new PackEvent
                {
                    EventGUID = NewGuid(),
                    TargetType = PackTargetTypes.Carton,
                    TargetGUID = carton.CartonGUID,
                    Action = PackEventActions.Created,
                    Detail = $"复制自 {source.CartonNo}，直接封箱",
                    OperatorUserGuid = op.UserGuid,
                    OperatorName = op.Name,
                    CreatedAtUtc = now,
                })
                .ToList();

            await _db.Insertable(cartons).ExecuteCommandAsync();
            foreach (var chunk in copiedItems.Chunk(InsertChunkSize))
            {
                await _db.Insertable(chunk.ToList()).ExecuteCommandAsync();
            }

            await _db.Insertable(events).ExecuteCommandAsync();
            return PackingResult<PackingCopyCartonsDto>.Ok(await BuildCopyResultAsync(source, cartons, duplicate: false));
        });
    }

    private async Task<PackingCopyCartonsDto> BuildCopyResultAsync(PackCarton source, List<PackCarton> cartons, bool duplicate) =>
        new()
        {
            SourceCartonNo = source.CartonNo,
            Duplicate = duplicate,
            Cartons = await BuildCartonSummariesAsync(cartons.OrderBy(carton => carton.CartonNo, StringComparer.Ordinal).ToList()),
        };

    /// <summary>同一只原箱、同一个请求编号、同一个序号永远算出同一个 GUID（32 位十六进制，和其他箱的格式一致）。</summary>
    internal static string CopyCartonGuid(string sourceCartonGuid, Guid clientRequestId, int index)
    {
        var seed = $"pack-carton-copy|{sourceCartonGuid.ToLowerInvariant()}|{clientRequestId:N}|{index}";
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(seed)).AsSpan(0, 16)).ToLowerInvariant();
    }

    private static PackingResult<PackingCopyCartonsDto> CopyFail(int statusCode, string errorCode, string message) =>
        PackingResult<PackingCopyCartonsDto>.Fail(statusCode, errorCode, message);
}
