using System.Globalization;
using System.Text.RegularExpressions;
using BlazorApp.Api.Data;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Models;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using BlazorApp.Shared.Models.POSM;
using Microsoft.Extensions.Options;
using SqlSugar;

namespace BlazorApp.Api.Services.React
{
    public class AdvertisementReactService : IAdvertisementReactService
    {
        private static readonly HashSet<string> AllowedContentTypes = new(
            new[]
            {
                "image/jpeg",
                "image/png",
                "image/webp",
                "image/gif",
                "video/mp4",
                "video/webm",
                "video/quicktime",
            },
            StringComparer.OrdinalIgnoreCase
        );

        private const long MaxImageFileSize = 20L * 1024 * 1024;
        private const long MaxVideoFileSize = 200L * 1024 * 1024;
        // 素材像素宽高的合法范围（Web 上传时读取，两者必须同时提供）。
        private const int MinMediaDimension = 1;
        private const int MaxMediaDimension = 20000;
        private static readonly Regex AdvertisementObjectKeyPattern = new(
            @"^ads/\d{4}/(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(jpg|png|webp|gif|mp4|webm|mov)$",
            RegexOptions.IgnoreCase | RegexOptions.Compiled
        );

        private static readonly Dictionary<string, string> ContentTypeExtensions = new(
            StringComparer.OrdinalIgnoreCase
        )
        {
            ["image/jpeg"] = ".jpg",
            ["image/png"] = ".png",
            ["image/webp"] = ".webp",
            ["image/gif"] = ".gif",
            ["video/mp4"] = ".mp4",
            ["video/webm"] = ".webm",
            ["video/quicktime"] = ".mov",
        };

        // 指定单台的上限：再多就该按设备类型投放。总长度上限对应 TargetDeviceCodes 列宽。
        private const int MaxTargetDeviceCount = 100;
        private const int MaxTargetDeviceCodesLength = 4000;
        private const string PosDeviceType = "POS";

        private readonly SqlSugarContext _context;
        private readonly POSMSqlSugarContext _posmContext;
        private readonly TencentCloudUploadService _uploadService;
        private readonly TencentCloudSettings _tencentSettings;

        public AdvertisementReactService(
            SqlSugarContext context,
            POSMSqlSugarContext posmContext,
            TencentCloudUploadService uploadService,
            IOptions<TencentCloudSettings> tencentSettings
        )
        {
            _context = context;
            _posmContext = posmContext;
            _uploadService = uploadService;
            _tencentSettings = tencentSettings.Value;
        }

        public async Task<GridResponseDto<AdvertisementListDto>> GetGridAsync(
            AdvertisementGridRequestDto request
        )
        {
            var query = _context
                .AdvertisementDb.AsQueryable()
                .Where(item => !item.IsDeleted);

            var globalSearch = !string.IsNullOrWhiteSpace(request.GlobalSearch)
                ? request.GlobalSearch
                : request.Title;
            if (!string.IsNullOrWhiteSpace(globalSearch))
            {
                var keyword = globalSearch.Trim();
                query = query.Where(item =>
                    item.Title.Contains(keyword)
                    || (item.Description != null && item.Description.Contains(keyword))
                    || item.OriginalFileName.Contains(keyword)
                    || item.ObjectKey.Contains(keyword)
                );
            }

            ApplySimpleFilters(ref query, request);
            if (!string.IsNullOrWhiteSpace(request.DeviceSystem))
            {
                query = await ApplyDeviceSystemFilterAsync(query, request.DeviceSystem);
            }

            ApplyFilterModel(ref query, request.FilterModel);
            ApplySorting(ref query, request.SortModel);

            var total = await query.CountAsync();
            var take = request.PageSize > 0 ? request.PageSize : Math.Max(20, request.EndRow - request.StartRow);
            var pageNumber = request.PageNumber.GetValueOrDefault();
            var startRow = pageNumber > 1
                ? (pageNumber - 1) * take
                : request.StartRow;
            var items = await query.Skip(Math.Max(0, startRow)).Take(take).ToListAsync();
            var itemIds = items.Select(item => item.Id).ToList();
            var storesByAdvertisementId = await GetStoresByAdvertisementIdsAsync(itemIds);
            var targetsByAdvertisementId = await GetDeviceTargetsAsync(itemIds);

            return GridResponseDto<AdvertisementListDto>.OK(
                items.Select(item => MapToListDto(item, storesByAdvertisementId, targetsByAdvertisementId)).ToList(),
                total
            );
        }

        /// <summary>
        /// 广告分店选择器的数据源：返回全部启用分店。
        /// 广告的投放范围本就不按操作者的分店关联限制（保存时只校验分店存在且启用），
        /// 因此这里不能依赖需要 Stores.View 的通用分店接口，否则只有广告权限的角色（如 Marketing Manager）选不到任何分店。
        /// </summary>
        public async Task<ApiResponse<List<AdvertisementStoreOptionDto>>> GetStoreOptionsAsync()
        {
            var stores = await _context
                .StoreDb.AsQueryable()
                .Where(store => store.IsActive && !store.IsDeleted)
                .OrderBy(store => store.StoreCode)
                .ToListAsync();

            return ApiResponse<List<AdvertisementStoreOptionDto>>.OK(
                stores
                    .Where(store => !string.IsNullOrWhiteSpace(store.StoreCode))
                    .Select(store => new AdvertisementStoreOptionDto
                    {
                        StoreCode = store.StoreCode,
                        StoreName = store.StoreName,
                        BrandName = store.BrandName,
                    })
                    .ToList()
            );
        }

        /// <summary>
        /// 「指定单台」选择器的数据源：全部启用中、有客显的 POS 设备（Windows 收银机 / 安卓平板 / iPad）。
        /// 与分店选项一样只要求广告查看权限，且只返回展示字段。
        /// </summary>
        public async Task<ApiResponse<List<AdvertisementDeviceOptionDto>>> GetDeviceOptionsAsync()
        {
            var devices = (await LoadPosDevicesAsync(null))
                .Where(device => device.设备状态 == (int)DeviceStatus.启用 && !string.IsNullOrWhiteSpace(device.分店代码))
                .ToList();
            var storeNames = (await _context
                .StoreDb.AsQueryable()
                .Where(store => store.IsActive && !store.IsDeleted)
                .Select(store => new { store.StoreCode, store.StoreName })
                .ToListAsync())
                .Where(store => !string.IsNullOrWhiteSpace(store.StoreCode))
                .GroupBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => group.First().StoreName, StringComparer.OrdinalIgnoreCase);

            return ApiResponse<List<AdvertisementDeviceOptionDto>>.OK(
                devices
                    // 停用分店不能投放（保存时同样拒绝），它的设备也不列出来。
                    .Where(device => storeNames.ContainsKey(device.分店代码!.Trim()))
                    .Select(device => new AdvertisementDeviceOptionDto
                    {
                        DeviceCode = device.系统设备编号.Trim(),
                        DeviceSystem = ResolveDeviceSystem(device)!,
                        StoreCode = device.分店代码!.Trim(),
                        StoreName = storeNames[device.分店代码!.Trim()],
                        Remarks = device.备注,
                        // 库里是 UTC 但读出来不带时区标记，不标成 UTC 网页会差 10–11 小时。
                        LastHeartbeatAt = DeviceRuntimeTime.AsUtc(device.最后心跳时间),
                    })
                    .OrderBy(device => device.StoreCode, StringComparer.Ordinal)
                    .ThenBy(device => device.DeviceCode, StringComparer.Ordinal)
                    .ToList()
            );
        }

        public async Task<ApiResponse<AdvertisementDetailDto>> GetByIdAsync(string id)
        {
            var entity = await _context
                .AdvertisementDb.AsQueryable()
                .FirstAsync(item => item.Id == id && !item.IsDeleted);
            if (entity == null)
            {
                return ApiResponse<AdvertisementDetailDto>.Error("广告不存在", "NOT_FOUND");
            }

            var storesByAdvertisementId = await GetStoresByAdvertisementIdsAsync(new List<string> { id });
            var targetsByAdvertisementId = await GetDeviceTargetsAsync([id]);
            return ApiResponse<AdvertisementDetailDto>.OK(
                MapToDetailDto(entity, storesByAdvertisementId, targetsByAdvertisementId)
            );
        }

        public async Task<ApiResponse<AdvertisementDetailDto>> CreateAsync(CreateAdvertisementDto dto)
        {
            if (dto == null)
            {
                return ApiResponse<AdvertisementDetailDto>.Error("请求不能为空", "INVALID_REQUEST");
            }

            var targets = await ResolveDeviceTargetsAsync(dto, null);
            if (targets.Error != null)
            {
                return ApiResponse<AdvertisementDetailDto>.Error(targets.Error, "INVALID_DEVICE_TARGET");
            }

            var validationError = await ValidatePayloadAsync(dto, targets.Stores);
            if (validationError != null)
            {
                return validationError;
            }

            var entity = new Advertisement
            {
                Id = UuidHelper.GenerateUuid7(),
                Title = dto.Title.Trim(),
                Description = dto.Description?.Trim(),
                MediaType = NormalizeMediaType(dto.MediaType),
                MediaUrl = BuildMediaUrl(dto.ObjectKey.Trim()),
                ThumbnailUrl = dto.ThumbnailUrl?.Trim(),
                ObjectKey = dto.ObjectKey.Trim(),
                OriginalFileName = dto.OriginalFileName.Trim(),
                ContentType = dto.ContentType.Trim(),
                FileSize = dto.FileSize,
                EffectiveStart = dto.EffectiveStart,
                EffectiveEnd = dto.EffectiveEnd,
                IsEnabled = dto.IsEnabled,
                SortOrder = dto.SortOrder,
                // 已通过校验：空值规范成 Any，其余规范成 PascalCase。
                Orientation = AdvertisementOrientations.Normalize(dto.Orientation)!,
                MediaWidth = dto.MediaWidth,
                MediaHeight = dto.MediaHeight,
            };

            var stores = BuildStoreRelations(entity.Id, targets.Stores);
            var result = await _context.Db.Ado.UseTranAsync(async () =>
            {
                await _context.AdvertisementDb.InsertAsync(entity);
                await SaveDeviceTargetAsync(entity.Id, targets);
                if (stores.Count > 0)
                {
                    await _context.AdvertisementStoreDb.InsertRangeAsync(stores);
                }
            });

            if (!result.IsSuccess)
            {
                return ApiResponse<AdvertisementDetailDto>.Error(
                    "创建广告失败",
                    "CREATE_FAILED",
                    result.ErrorException?.Message
                );
            }

            return await GetByIdAsync(entity.Id);
        }

        public async Task<ApiResponse<AdvertisementDetailDto>> UpdateAsync(
            string id,
            UpdateAdvertisementDto dto
        )
        {
            if (dto == null)
            {
                return ApiResponse<AdvertisementDetailDto>.Error("请求不能为空", "INVALID_REQUEST");
            }

            var entity = await _context
                .AdvertisementDb.AsQueryable()
                .FirstAsync(item => item.Id == id && !item.IsDeleted);
            if (entity == null)
            {
                return ApiResponse<AdvertisementDetailDto>.Error("广告不存在", "NOT_FOUND");
            }

            var storedTarget = (await GetDeviceTargetsAsync([id])).GetValueOrDefault(id);
            var targets = await ResolveDeviceTargetsAsync(dto, storedTarget);
            if (targets.Error != null)
            {
                return ApiResponse<AdvertisementDetailDto>.Error(targets.Error, "INVALID_DEVICE_TARGET");
            }

            var validationError = await ValidatePayloadAsync(dto, targets.Stores);
            if (validationError != null)
            {
                return validationError;
            }

            // 员工 App 不认识版式、保存时不传：没换素材就保持原版式与宽高，避免在 App 里改个标题就把横版 / 竖版冲成通用。
            var keepMediaLayout = dto.Orientation is null
                && string.Equals(entity.ObjectKey, dto.ObjectKey.Trim(), StringComparison.OrdinalIgnoreCase);

            entity.Title = dto.Title.Trim();
            entity.Description = dto.Description?.Trim();
            entity.MediaType = NormalizeMediaType(dto.MediaType);
            entity.MediaUrl = BuildMediaUrl(dto.ObjectKey.Trim());
            entity.ThumbnailUrl = dto.ThumbnailUrl?.Trim();
            entity.ObjectKey = dto.ObjectKey.Trim();
            entity.OriginalFileName = dto.OriginalFileName.Trim();
            entity.ContentType = dto.ContentType.Trim();
            entity.FileSize = dto.FileSize;
            entity.EffectiveStart = dto.EffectiveStart;
            entity.EffectiveEnd = dto.EffectiveEnd;
            entity.IsEnabled = dto.IsEnabled;
            entity.SortOrder = dto.SortOrder;
            if (!keepMediaLayout)
            {
                entity.Orientation = AdvertisementOrientations.Normalize(dto.Orientation)!;
                entity.MediaWidth = dto.MediaWidth;
                entity.MediaHeight = dto.MediaHeight;
            }

            var stores = BuildStoreRelations(id, targets.Stores);
            var result = await _context.Db.Ado.UseTranAsync(async () =>
            {
                await _context.AdvertisementDb.UpdateAsync(entity);
                await SaveDeviceTargetAsync(id, targets);
                await _context.AdvertisementStoreDb.DeleteAsync(item => item.AdvertisementId == id);
                if (stores.Count > 0)
                {
                    await _context.AdvertisementStoreDb.InsertRangeAsync(stores);
                }
            });

            if (!result.IsSuccess)
            {
                return ApiResponse<AdvertisementDetailDto>.Error(
                    "更新广告失败",
                    "UPDATE_FAILED",
                    result.ErrorException?.Message
                );
            }

            return await GetByIdAsync(id);
        }

        public async Task<ApiResponse<bool>> DeleteAsync(string id)
        {
            var result = await _context.Db.Ado.UseTranAsync(async () =>
            {
                await _context.AdvertisementStoreDb.DeleteAsync(item => item.AdvertisementId == id);
                await _context.Db.Deleteable<AdvertisementDeviceTarget>()
                    .Where(item => item.AdvertisementId == id)
                    .ExecuteCommandAsync();
                await _context.AdvertisementDb.DeleteAsync(item => item.Id == id);
            });

            if (!result.IsSuccess)
            {
                return ApiResponse<bool>.Error("删除广告失败", "DELETE_FAILED", result.ErrorException?.Message);
            }

            return ApiResponse<bool>.OK(true, "删除广告成功");
        }

        public async Task<ApiResponse<bool>> EnableAsync(string id, bool isEnabled)
        {
            var entity = await _context
                .AdvertisementDb.AsQueryable()
                .FirstAsync(item => item.Id == id && !item.IsDeleted);
            if (entity == null)
            {
                return ApiResponse<bool>.Error("广告不存在", "NOT_FOUND");
            }

            entity.IsEnabled = isEnabled;
            var ok = await _context.AdvertisementDb.UpdateAsync(entity);
            return ok
                ? ApiResponse<bool>.OK(true, "状态更新成功")
                : ApiResponse<bool>.Error("状态更新失败", "UPDATE_FAILED");
        }

        public Task<ApiResponse<AdvertisementUploadSignatureResponseDto>> GetUploadSignatureAsync(
            AdvertisementUploadSignatureRequestDto request
        )
        {
            if (request == null || string.IsNullOrWhiteSpace(request.FileName))
            {
                return Task.FromResult(
                    ApiResponse<AdvertisementUploadSignatureResponseDto>.Error(
                        "文件名不能为空",
                        "INVALID_REQUEST"
                    )
                );
            }

            if (string.IsNullOrWhiteSpace(request.ContentType))
            {
                return Task.FromResult(
                    ApiResponse<AdvertisementUploadSignatureResponseDto>.Error(
                        "ContentType 不能为空",
                        "INVALID_REQUEST"
                    )
                );
            }

            if (!AllowedContentTypes.Contains(request.ContentType))
            {
                return Task.FromResult(
                    ApiResponse<AdvertisementUploadSignatureResponseDto>.Error(
                        "仅支持 jpg/png/webp/gif/mp4/webm/mov 文件",
                        "INVALID_CONTENT_TYPE"
                    )
                );
            }

            var fileSizeError = ValidateFileSize(request.ContentType, request.FileSize);
            if (fileSizeError != null)
            {
                return Task.FromResult(
                    ApiResponse<AdvertisementUploadSignatureResponseDto>.Error(
                        fileSizeError,
                        "INVALID_FILE_SIZE"
                    )
                );
            }

            if (
                string.IsNullOrWhiteSpace(_tencentSettings.SecretId)
                || string.IsNullOrWhiteSpace(_tencentSettings.SecretKey)
                || string.IsNullOrWhiteSpace(_tencentSettings.BucketName)
                || string.IsNullOrWhiteSpace(_tencentSettings.Region)
            )
            {
                return Task.FromResult(
                    ApiResponse<AdvertisementUploadSignatureResponseDto>.Error(
                        "腾讯云主桶配置不完整",
                        "COS_NOT_CONFIGURED"
                    )
                );
            }

            var extension = ResolveExtension(request.FileName, request.ContentType);
            var objectKey = $"ads/{DateTime.UtcNow:yyyy}/{UuidHelper.GenerateUuid7()}{extension}";
            var signature = _uploadService.GetDirectUploadSignature(objectKey, request.ContentType);
            var mediaUrl =
                $"https://{_tencentSettings.BucketName}.cos.{_tencentSettings.Region}.myqcloud.com/{objectKey}";

            return Task.FromResult(
                ApiResponse<AdvertisementUploadSignatureResponseDto>.OK(
                    new AdvertisementUploadSignatureResponseDto
                    {
                        ObjectKey = objectKey,
                        Url = signature.Url,
                        UploadUrl = signature.Url,
                        MediaUrl = mediaUrl,
                        Headers = signature.Headers,
                    },
                    "签名生成成功"
                )
            );
        }

        private static string ResolveExtension(string fileName, string contentType)
        {
            var extension = Path.GetExtension(fileName)?.Trim();
            var normalizedExtension = string.IsNullOrWhiteSpace(extension)
                ? null
                : (extension.StartsWith('.') ? extension.ToLowerInvariant() : $".{extension.ToLowerInvariant()}");

            if (
                !string.IsNullOrWhiteSpace(normalizedExtension)
                && string.Equals(normalizedExtension, ContentTypeExtensions[contentType], StringComparison.OrdinalIgnoreCase)
            )
            {
                return normalizedExtension;
            }

            return ContentTypeExtensions[contentType];
        }

        private static string? ValidateFileSize(string contentType, long fileSize)
        {
            if (fileSize <= 0)
            {
                return "文件大小无效";
            }

            var maxSize = contentType.StartsWith("video/", StringComparison.OrdinalIgnoreCase)
                ? MaxVideoFileSize
                : MaxImageFileSize;

            return fileSize > maxSize
                ? $"文件大小超过限制，图片最大 {MaxImageFileSize / 1024 / 1024}MB，视频最大 {MaxVideoFileSize / 1024 / 1024}MB"
                : null;
        }

        private static string NormalizeMediaType(string mediaType)
        {
            return string.Equals(mediaType?.Trim(), "video", StringComparison.OrdinalIgnoreCase)
                ? "Video"
                : "Image";
        }

        /// <summary>
        /// 算出要保存的投放设备与投放分店。existing 是这条广告现有的投放设备，null 表示新建或原来不限设备。
        /// 指定单台时，分店由设备所在分店决定：员工 App 与旧版 POS API 只认分店，范围也不会比设备更宽。
        /// </summary>
        private async Task<DeviceTargetResolution> ResolveDeviceTargetsAsync(
            CreateAdvertisementDto dto,
            AdvertisementDeviceTarget? existing
        )
        {
            var storedCodes = AdvertisementDeviceTargets.Parse(existing?.TargetDeviceCodes);
            if (dto.TargetDeviceSystems is null && dto.TargetDeviceCodes is null)
            {
                // 旧客户端不认识投放设备：保持原值。已指定单台的广告，分店跟着设备走，不能在这些客户端里单独改。
                if (storedCodes.Count > 0)
                {
                    var currentStores = await _context
                        .AdvertisementStoreDb.AsQueryable()
                        .Where(item => item.AdvertisementId == existing!.AdvertisementId && !item.IsDeleted)
                        .Select(item => item.StoreCode)
                        .ToListAsync();
                    if (!currentStores.ToHashSet(StringComparer.OrdinalIgnoreCase)
                        .SetEquals(NormalizeStoreCodes(dto.Stores)))
                    {
                        return DeviceTargetResolution.Fail("这条广告指定了单台设备，投放分店由设备决定；请在网页后台修改投放设备");
                    }
                }

                return new(existing?.TargetDeviceSystems, existing?.TargetDeviceCodes, dto.Stores, null);
            }

            var requestedSystems = NormalizeValues(dto.TargetDeviceSystems);
            var requestedCodes = NormalizeValues(dto.TargetDeviceCodes);
            if (requestedSystems.Count > 0 && requestedCodes.Count > 0)
            {
                return DeviceTargetResolution.Fail("设备类型和指定单台只能选一种");
            }

            if (requestedCodes.Count == 0)
            {
                var invalidSystems = requestedSystems
                    .Where(system => AdvertisementDeviceTargets.NormalizeSystem(system) == null)
                    .ToList();
                if (invalidSystems.Count > 0)
                {
                    return DeviceTargetResolution.Fail($"设备类型无效: {string.Join(", ", invalidSystems)}");
                }

                // 按固定顺序存；三种都选等于不限，统一按「全部设备」处理，列表与筛选就只有一种写法。
                var systems = AdvertisementDeviceTargets.SupportedSystems
                    .Where(system => requestedSystems.Contains(system, StringComparer.OrdinalIgnoreCase))
                    .ToList();
                return new(
                    systems.Count == AdvertisementDeviceTargets.SupportedSystems.Count
                        ? null
                        : AdvertisementDeviceTargets.Serialize(systems),
                    null,
                    dto.Stores,
                    null
                );
            }

            if (requestedCodes.Count > MaxTargetDeviceCount)
            {
                return DeviceTargetResolution.Fail($"最多指定 {MaxTargetDeviceCount} 台设备，更多请按设备类型投放");
            }

            var devicesByCode = (await LoadPosDevicesAsync(requestedCodes))
                .ToDictionary(device => device.系统设备编号.Trim(), StringComparer.OrdinalIgnoreCase);
            // 已经选进这条广告的设备后来停用了，允许原样保留，不然改个标题都存不了；新选的必须是启用中的设备。
            var invalidCodes = requestedCodes
                .Where(code => !devicesByCode.TryGetValue(code, out var device)
                    || string.IsNullOrWhiteSpace(device.分店代码)
                    || (device.设备状态 != (int)DeviceStatus.启用
                        && !storedCodes.Contains(code, StringComparer.OrdinalIgnoreCase)))
                .ToList();
            if (invalidCodes.Count > 0)
            {
                return DeviceTargetResolution.Fail($"设备不存在或未启用: {string.Join(", ", invalidCodes)}");
            }

            var devices = requestedCodes.Select(code => devicesByCode[code]).ToList();
            var codes = AdvertisementDeviceTargets.Serialize(devices.Select(device => device.系统设备编号.Trim()));
            if (codes!.Length > MaxTargetDeviceCodesLength)
            {
                return DeviceTargetResolution.Fail("指定的设备过多，请按设备类型投放");
            }

            return new(
                null,
                codes,
                devices
                    .Select(device => device.分店代码!.Trim())
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .Select(storeCode => new AdvertisementStoreItemDto { StoreCode = storeCode })
                    .ToList(),
                null
            );
        }

        /// <summary>整行替换一条广告的投放设备；不限设备时只删不插（没有行 = 全部设备）。须在保存广告的事务里调用。</summary>
        private async Task SaveDeviceTargetAsync(string advertisementId, DeviceTargetResolution targets)
        {
            await _context.Db.Deleteable<AdvertisementDeviceTarget>()
                .Where(item => item.AdvertisementId == advertisementId)
                .ExecuteCommandAsync();
            if (targets.Systems == null && targets.Codes == null)
            {
                return;
            }

            await _context.Db.Insertable(new AdvertisementDeviceTarget
            {
                AdvertisementId = advertisementId,
                TargetDeviceSystems = targets.Systems,
                TargetDeviceCodes = targets.Codes,
            }).ExecuteCommandAsync();
        }

        private async Task<Dictionary<string, AdvertisementDeviceTarget>> GetDeviceTargetsAsync(
            List<string> advertisementIds
        )
        {
            return advertisementIds.Count == 0
                ? []
                : (await _context
                    .Db.Queryable<AdvertisementDeviceTarget>()
                    .Where(item => advertisementIds.Contains(item.AdvertisementId))
                    .ToListAsync())
                    .ToDictionary(item => item.AdvertisementId);
        }

        /// <summary>
        /// 读取有客显的 POS 设备；codes 为 null 表示全部。
        /// 同一编号有多条注册记录时取启用的、其次取最新的一条。
        /// </summary>
        private async Task<List<POSM_设备注册信息表>> LoadPosDevicesAsync(IReadOnlyCollection<string>? codes)
        {
            var query = _posmContext
                .Db.Queryable<POSM_设备注册信息表>()
                .Where(device => device.设备类型 == PosDeviceType && device.系统设备编号 != string.Empty);
            if (codes != null)
            {
                query = query.Where(device => codes.Contains(device.系统设备编号));
            }

            return (await query.ToListAsync())
                .Where(device => ResolveDeviceSystem(device) != null)
                .GroupBy(device => device.系统设备编号.Trim(), StringComparer.OrdinalIgnoreCase)
                .Select(group => group
                    .OrderByDescending(device => device.设备状态 == (int)DeviceStatus.启用)
                    .ThenByDescending(device => device.ID)
                    .First())
                .ToList();
        }

        /// <summary>登记表里没写系统的旧设备按 Windows 处理，与 POS API 的设备认证一致；手持端返回 null。</summary>
        private static string? ResolveDeviceSystem(POSM_设备注册信息表 device) =>
            AdvertisementDeviceTargets.NormalizeSystem(
                DeviceRegistrationDeviceSystems.NormalizeForDisplay(device.设备系统));

        private static List<string> NormalizeValues(IEnumerable<string>? values) =>
            (values ?? Array.Empty<string>())
                .Where(value => !string.IsNullOrWhiteSpace(value))
                .Select(value => value.Trim())
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();

        private sealed record DeviceTargetResolution(
            string? Systems,
            string? Codes,
            List<AdvertisementStoreItemDto>? Stores,
            string? Error
        )
        {
            public static DeviceTargetResolution Fail(string message) => new(null, null, null, message);
        }

        private async Task<ApiResponse<AdvertisementDetailDto>?> ValidatePayloadAsync(
            CreateAdvertisementDto dto,
            IEnumerable<AdvertisementStoreItemDto>? stores
        )
        {
            if (string.IsNullOrWhiteSpace(dto.Title))
            {
                return ApiResponse<AdvertisementDetailDto>.Error("标题不能为空", "INVALID_REQUEST");
            }

            var storeCodes = NormalizeStoreCodes(stores);

            var activeStoreCodes = await _context
                .StoreDb.AsQueryable()
                .Where(store => store.IsActive && !store.IsDeleted)
                .Select(store => store.StoreCode)
                .ToListAsync();
            var activeStoreCodeSet = new HashSet<string>(
                activeStoreCodes.Where(code => !string.IsNullOrWhiteSpace(code)),
                StringComparer.OrdinalIgnoreCase
            );
            var invalidStoreCodes = storeCodes
                .Where(storeCode => !activeStoreCodeSet.Contains(storeCode))
                .ToList();
            if (invalidStoreCodes.Count > 0)
            {
                return ApiResponse<AdvertisementDetailDto>.Error(
                    $"分店不存在或未启用: {string.Join(", ", invalidStoreCodes)}",
                    "INVALID_STORE_SCOPE"
                );
            }

            if (string.IsNullOrWhiteSpace(dto.OriginalFileName))
            {
                return ApiResponse<AdvertisementDetailDto>.Error("原始文件名不能为空", "INVALID_REQUEST");
            }

            if (string.IsNullOrWhiteSpace(dto.ContentType))
            {
                return ApiResponse<AdvertisementDetailDto>.Error("ContentType 不能为空", "INVALID_REQUEST");
            }

            if (!HasTencentMainBucketSettings())
            {
                return ApiResponse<AdvertisementDetailDto>.Error("腾讯云主桶配置不完整", "COS_NOT_CONFIGURED");
            }

            var objectKey = dto.ObjectKey?.Trim() ?? string.Empty;
            if (!AdvertisementObjectKeyPattern.IsMatch(objectKey))
            {
                return ApiResponse<AdvertisementDetailDto>.Error(
                    "ObjectKey 必须使用 ads/{yyyy}/{uuid}{ext} 格式",
                    "INVALID_OBJECT_KEY"
                );
            }

            if (!AllowedContentTypes.Contains(dto.ContentType))
            {
                return ApiResponse<AdvertisementDetailDto>.Error("文件类型不支持", "INVALID_CONTENT_TYPE");
            }

            var expectedExtension = ContentTypeExtensions[dto.ContentType];
            if (!string.Equals(Path.GetExtension(objectKey), expectedExtension, StringComparison.OrdinalIgnoreCase))
            {
                return ApiResponse<AdvertisementDetailDto>.Error(
                    "ObjectKey 后缀与 ContentType 不匹配",
                    "INVALID_OBJECT_KEY"
                );
            }

            var fileSizeError = ValidateFileSize(dto.ContentType, dto.FileSize);
            if (fileSizeError != null)
            {
                return ApiResponse<AdvertisementDetailDto>.Error(fileSizeError, "INVALID_FILE_SIZE");
            }

            if (dto.EffectiveEnd < dto.EffectiveStart)
            {
                return ApiResponse<AdvertisementDetailDto>.Error("结束时间不能早于开始时间", "INVALID_DATE_RANGE");
            }

            var mediaType = NormalizeMediaType(dto.MediaType);
            if (
                (mediaType == "Image" && !dto.ContentType.StartsWith("image/", StringComparison.OrdinalIgnoreCase))
                || (mediaType == "Video" && !dto.ContentType.StartsWith("video/", StringComparison.OrdinalIgnoreCase))
            )
            {
                return ApiResponse<AdvertisementDetailDto>.Error(
                    "MediaType 与 ContentType 不匹配",
                    "INVALID_MEDIA_TYPE"
                );
            }

            // 版式只允许 Landscape / Portrait / Any（大小写不敏感），空值视为 Any。
            if (AdvertisementOrientations.Normalize(dto.Orientation) == null)
            {
                return ApiResponse<AdvertisementDetailDto>.Error("广告版式无效", "INVALID_ORIENTATION");
            }

            var mediaSizeError = ValidateMediaSize(dto.MediaWidth, dto.MediaHeight);
            if (mediaSizeError != null)
            {
                return ApiResponse<AdvertisementDetailDto>.Error(mediaSizeError, "INVALID_MEDIA_SIZE");
            }

            return null;
        }

        private static string? ValidateMediaSize(int? width, int? height)
        {
            // 宽高要么都不传（历史素材或读取失败），要么都传；只给一个无法判断横竖，视为错误。
            if (!width.HasValue && !height.HasValue)
            {
                return null;
            }

            if (!width.HasValue || !height.HasValue)
            {
                return "素材宽高必须同时提供";
            }

            return width.Value is < MinMediaDimension or > MaxMediaDimension
                || height.Value is < MinMediaDimension or > MaxMediaDimension
                ? $"素材宽高必须是 {MinMediaDimension}–{MaxMediaDimension} 的正整数"
                : null;
        }

        private bool HasTencentMainBucketSettings()
        {
            return !string.IsNullOrWhiteSpace(_tencentSettings.SecretId)
                && !string.IsNullOrWhiteSpace(_tencentSettings.SecretKey)
                && !string.IsNullOrWhiteSpace(_tencentSettings.BucketName)
                && !string.IsNullOrWhiteSpace(_tencentSettings.Region);
        }

        private string BuildMediaUrl(string objectKey)
        {
            return $"https://{_tencentSettings.BucketName}.cos.{_tencentSettings.Region}.myqcloud.com/{objectKey}";
        }

        private static void ApplySimpleFilters(
            ref ISugarQueryable<Advertisement> query,
            AdvertisementGridRequestDto request
        )
        {
            if (!string.IsNullOrWhiteSpace(request.StoreCode))
            {
                var storeCode = request.StoreCode.Trim();
                ApplyStoreScopeFilter(ref query, new[] { storeCode });
            }

            if (!string.IsNullOrWhiteSpace(request.MediaType))
            {
                var mediaType = NormalizeMediaType(request.MediaType);
                query = query.Where(item => item.MediaType == mediaType);
            }

            if (request.IsEnabled.HasValue)
            {
                query = query.Where(item => item.IsEnabled == request.IsEnabled.Value);
            }

            if (!string.IsNullOrWhiteSpace(request.Orientation))
            {
                ApplyOrientationFilter(ref query, new[] { request.Orientation });
            }

            if (request.EffectiveStart.HasValue)
            {
                var start = request.EffectiveStart.Value.Date;
                query = query.Where(item => item.EffectiveStart >= start);
            }

            if (request.EffectiveEnd.HasValue)
            {
                var endExclusive = request.EffectiveEnd.Value.Date.AddDays(1);
                query = query.Where(item => item.EffectiveEnd < endExclusive);
            }
        }

        private static void ApplyFilterModel(
            ref ISugarQueryable<Advertisement> query,
            Dictionary<string, FilterModelDto>? filterModel
        )
        {
            if (filterModel == null || filterModel.Count == 0)
            {
                return;
            }

            foreach (var (field, filter) in filterModel)
            {
                if (filter == null)
                {
                    continue;
                }

                switch (field)
                {
                    case "storeCode":
                        ApplyStoreCodeFilter(ref query, filter);
                        break;
                    case "mediaType":
                        ApplyMediaTypeFilter(ref query, filter);
                        break;
                    case "isEnabled":
                        ApplyBoolFilter(ref query, filter);
                        break;
                    case "orientation":
                        ApplyOrientationFilter(ref query, ExtractValues(filter));
                        break;
                    case "effectiveStart":
                        ApplyDateFilter(ref query, filter, true);
                        break;
                    case "effectiveEnd":
                        ApplyDateFilter(ref query, filter, false);
                        break;
                }
            }
        }

        private static void ApplyStoreCodeFilter(
            ref ISugarQueryable<Advertisement> query,
            FilterModelDto filter
        )
        {
            var values = ExtractValues(filter);
            if (values.Count == 0)
            {
                return;
            }

            ApplyStoreScopeFilter(ref query, values);
        }

        private static void ApplyStoreScopeFilter(
            ref ISugarQueryable<Advertisement> query,
            IReadOnlyCollection<string> storeCodes
        )
        {
            query = query.Where(item =>
                !SqlFunc
                    .Subqueryable<AdvertisementStore>()
                    .Where(store =>
                        store.AdvertisementId == item.Id
                    )
                    .Any()
                ||
                SqlFunc
                    .Subqueryable<AdvertisementStore>()
                    .Where(store =>
                        store.AdvertisementId == item.Id
                        && !store.IsDeleted
                        && storeCodes.Contains(store.StoreCode)
                    )
                    .Any()
            );
        }

        private static void ApplyMediaTypeFilter(
            ref ISugarQueryable<Advertisement> query,
            FilterModelDto filter
        )
        {
            var values = ExtractValues(filter)
                .Select(NormalizeMediaType)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            if (values.Count == 0)
            {
                return;
            }

            if (values.Count > 1)
            {
                query = query.Where(item => values.Contains(item.MediaType));
                return;
            }

            var value = values[0];
            switch (filter.Type?.Trim().ToLowerInvariant())
            {
                case "equals":
                    query = query.Where(item => item.MediaType == value);
                    return;
                default:
                    query = query.Where(item => item.MediaType.Contains(value));
                    return;
            }
        }

        private static void ApplyOrientationFilter(
            ref ISugarQueryable<Advertisement> query,
            IEnumerable<string> rawValues
        )
        {
            // 大小写不敏感精确匹配：先规范成库里存的 PascalCase；无法识别的取值原样保留，查询结果为空而不是放宽过滤。
            var values = rawValues
                .Where(value => !string.IsNullOrWhiteSpace(value))
                .Select(value => AdvertisementOrientations.Normalize(value) ?? value.Trim())
                .Distinct(StringComparer.Ordinal)
                .ToList();
            if (values.Count == 0)
            {
                return;
            }

            if (values.Count == 1)
            {
                var value = values[0];
                query = query.Where(item => item.Orientation == value);
                return;
            }

            query = query.Where(item => values.Contains(item.Orientation));
        }

        /// <summary>
        /// 按「这类设备会播」筛选：不限设备的广告、按类型投放且包含该类型的广告，以及指定单台里有该类型设备的广告。
        /// </summary>
        private async Task<ISugarQueryable<Advertisement>> ApplyDeviceSystemFilterAsync(
            ISugarQueryable<Advertisement> query,
            string rawSystem
        )
        {
            var system = AdvertisementDeviceTargets.NormalizeSystem(rawSystem);
            if (system == null)
            {
                // 无法识别的取值返回空结果，而不是放宽过滤。
                return query.Where(item => false);
            }

            // 指定单台的广告很少，设备类型又在另一个库里，所以先取出来在内存里对设备编号。
            var deviceAds = await _context
                .Db.Queryable<AdvertisementDeviceTarget>()
                .Where(item => item.TargetDeviceCodes != null)
                .ToListAsync();
            var matchedIds = new List<string>();
            if (deviceAds.Count > 0)
            {
                var systemDeviceCodes = (await LoadPosDevicesAsync(null))
                    .Where(device => ResolveDeviceSystem(device) == system)
                    .Select(device => device.系统设备编号.Trim())
                    .ToHashSet(StringComparer.OrdinalIgnoreCase);
                matchedIds = deviceAds
                    .Where(item => AdvertisementDeviceTargets.Parse(item.TargetDeviceCodes).Any(systemDeviceCodes.Contains))
                    .Select(item => item.AdvertisementId)
                    .ToList();
            }

            var token = AdvertisementDeviceTargets.Serialize([system])!;
            return query.Where(item =>
                !SqlFunc
                    .Subqueryable<AdvertisementDeviceTarget>()
                    .Where(target => target.AdvertisementId == item.Id)
                    .Any()
                || SqlFunc
                    .Subqueryable<AdvertisementDeviceTarget>()
                    .Where(target =>
                        target.AdvertisementId == item.Id
                        && target.TargetDeviceSystems != null
                        && target.TargetDeviceSystems.Contains(token)
                    )
                    .Any()
                || matchedIds.Contains(item.Id)
            );
        }

        private static void ApplyBoolFilter(
            ref ISugarQueryable<Advertisement> query,
            FilterModelDto filter
        )
        {
            var raw = filter.Filter ?? filter.Values?.FirstOrDefault();
            if (!bool.TryParse(raw, out var enabled))
            {
                return;
            }

            query = query.Where(item => item.IsEnabled == enabled);
        }

        private static void ApplyDateFilter(
            ref ISugarQueryable<Advertisement> query,
            FilterModelDto filter,
            bool useEffectiveStart
        )
        {
            if (!TryParseDate(filter.Filter, out var fromDate))
            {
                return;
            }

            var type = filter.Type?.Trim().ToLowerInvariant();
            switch (type)
            {
                case "equals":
                    ApplyDateEquals(ref query, useEffectiveStart, fromDate);
                    break;
                case "lessthan":
                    query = useEffectiveStart
                        ? query.Where(item => item.EffectiveStart < fromDate)
                        : query.Where(item => item.EffectiveEnd < fromDate);
                    break;
                case "greaterthan":
                    query = useEffectiveStart
                        ? query.Where(item => item.EffectiveStart >= fromDate)
                        : query.Where(item => item.EffectiveEnd >= fromDate);
                    break;
                case "inrange":
                    if (!TryParseDate(filter.FilterTo, out var toDate))
                    {
                        return;
                    }

                    ApplyDateRange(ref query, useEffectiveStart, fromDate, toDate.AddDays(1));
                    break;
                default:
                    ApplyDateEquals(ref query, useEffectiveStart, fromDate);
                    break;
            }
        }

        private static void ApplyDateEquals(
            ref ISugarQueryable<Advertisement> query,
            bool useEffectiveStart,
            DateTime date
        )
        {
            var endExclusive = date.AddDays(1);
            query = useEffectiveStart
                ? query.Where(item => item.EffectiveStart >= date && item.EffectiveStart < endExclusive)
                : query.Where(item => item.EffectiveEnd >= date && item.EffectiveEnd < endExclusive);
        }

        private static void ApplyDateRange(
            ref ISugarQueryable<Advertisement> query,
            bool useEffectiveStart,
            DateTime fromDate,
            DateTime toDateExclusive
        )
        {
            query = useEffectiveStart
                ? query.Where(item => item.EffectiveStart >= fromDate && item.EffectiveStart < toDateExclusive)
                : query.Where(item => item.EffectiveEnd >= fromDate && item.EffectiveEnd < toDateExclusive);
        }

        private static bool TryParseDate(string? raw, out DateTime value)
        {
            return DateTime.TryParse(
                raw,
                CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeLocal,
                out value
            );
        }

        private static List<string> ExtractValues(FilterModelDto filter)
        {
            var values = new List<string>();
            if (!string.IsNullOrWhiteSpace(filter.Filter))
            {
                values.Add(filter.Filter.Trim());
            }

            if (filter.Values != null)
            {
                values.AddRange(
                    filter.Values
                        .Where(value => !string.IsNullOrWhiteSpace(value))
                        .Select(value => value.Trim())
                );
            }

            return values.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        }

        private static void ApplySorting(
            ref ISugarQueryable<Advertisement> query,
            List<SortModelDto>? sortModel
        )
        {
            var sortableColumns = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            {
                ["title"] = nameof(Advertisement.Title),
                ["mediaType"] = nameof(Advertisement.MediaType),
                ["effectiveStart"] = nameof(Advertisement.EffectiveStart),
                ["effectiveEnd"] = nameof(Advertisement.EffectiveEnd),
                ["isEnabled"] = nameof(Advertisement.IsEnabled),
                ["sortOrder"] = nameof(Advertisement.SortOrder),
                ["orientation"] = nameof(Advertisement.Orientation),
                ["createdAt"] = nameof(Advertisement.CreatedAt),
                ["updatedAt"] = nameof(Advertisement.UpdatedAt),
            };

            if (sortModel == null || sortModel.Count == 0)
            {
                query = query.OrderBy($"{nameof(Advertisement.SortOrder)} asc,{nameof(Advertisement.CreatedAt)} desc");
                return;
            }

            var clauses = new List<string>();
            foreach (var sort in sortModel)
            {
                if (!sortableColumns.TryGetValue(sort.ColId, out var column))
                {
                    continue;
                }

                clauses.Add($"{column} {(string.Equals(sort.Sort, "desc", StringComparison.OrdinalIgnoreCase) ? "desc" : "asc")}");
            }

            if (clauses.Count == 0)
            {
                clauses.Add($"{nameof(Advertisement.SortOrder)} asc");
                clauses.Add($"{nameof(Advertisement.CreatedAt)} desc");
            }

            query = query.OrderBy(string.Join(",", clauses));
        }

        private async Task<Dictionary<string, List<AdvertisementStoreItemDto>>> GetStoresByAdvertisementIdsAsync(
            List<string> advertisementIds
        )
        {
            if (advertisementIds.Count == 0)
            {
                return new Dictionary<string, List<AdvertisementStoreItemDto>>();
            }

            var stores = await _context
                .AdvertisementStoreDb.AsQueryable()
                .Where(item => advertisementIds.Contains(item.AdvertisementId) && !item.IsDeleted)
                .OrderBy(item => item.StoreCode)
                .ToListAsync();

            var storeCodeKeys = stores
                .Select(item => item.StoreCode?.Trim())
                .Where(storeCode => !string.IsNullOrWhiteSpace(storeCode))
                .Select(storeCode => storeCode!.ToUpperInvariant())
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            var storeNamesByCode = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
            if (storeCodeKeys.Count > 0)
            {
                // 一次性回填未软删除分店名称；历史停用分店仍应在广告范围中可读。
                var storeNames = await _context
                    .StoreDb.AsQueryable()
                    .Where(store =>
                        !store.IsDeleted
                        && storeCodeKeys.Contains(SqlFunc.ToUpper(store.StoreCode))
                    )
                    .Select(store => new { store.StoreCode, store.StoreName })
                    .ToListAsync();

                foreach (var store in storeNames)
                {
                    storeNamesByCode.TryAdd(store.StoreCode, store.StoreName);
                }
            }

            return stores
                .GroupBy(item => item.AdvertisementId)
                .ToDictionary(
                    group => group.Key,
                    group => group.Select(item => new AdvertisementStoreItemDto
                    {
                        StoreCode = item.StoreCode,
                        StoreName = storeNamesByCode.TryGetValue(item.StoreCode, out var storeName)
                            ? storeName
                            : null,
                    }).ToList()
                );
        }

        private static AdvertisementListDto MapToListDto(
            Advertisement entity,
            IReadOnlyDictionary<string, List<AdvertisementStoreItemDto>> storesByAdvertisementId,
            IReadOnlyDictionary<string, AdvertisementDeviceTarget> targetsByAdvertisementId
        )
        {
            var target = targetsByAdvertisementId.GetValueOrDefault(entity.Id);
            return new AdvertisementListDto
            {
                Id = entity.Id,
                Title = entity.Title,
                Description = entity.Description,
                MediaType = entity.MediaType,
                MediaUrl = entity.MediaUrl,
                ThumbnailUrl = entity.ThumbnailUrl,
                ObjectKey = entity.ObjectKey,
                OriginalFileName = entity.OriginalFileName,
                ContentType = entity.ContentType,
                FileSize = entity.FileSize,
                EffectiveStart = entity.EffectiveStart,
                EffectiveEnd = entity.EffectiveEnd,
                IsEnabled = entity.IsEnabled,
                SortOrder = entity.SortOrder,
                // 库里有 CHECK 约束兜底；这里仍按 Any 兜底，避免异常数据让列表整页失败。
                Orientation = AdvertisementOrientations.Normalize(entity.Orientation)
                    ?? AdvertisementOrientations.Any,
                MediaWidth = entity.MediaWidth,
                MediaHeight = entity.MediaHeight,
                TargetDeviceSystems = AdvertisementDeviceTargets.Parse(target?.TargetDeviceSystems).ToList(),
                TargetDeviceCodes = AdvertisementDeviceTargets.Parse(target?.TargetDeviceCodes).ToList(),
                CreatedAt = entity.CreatedAt,
                CreatedBy = entity.CreatedBy,
                UpdatedAt = entity.UpdatedAt,
                UpdatedBy = entity.UpdatedBy,
                Stores = storesByAdvertisementId.TryGetValue(entity.Id, out var stores)
                    ? stores
                    : new List<AdvertisementStoreItemDto>(),
            };
        }

        private static AdvertisementDetailDto MapToDetailDto(
            Advertisement entity,
            IReadOnlyDictionary<string, List<AdvertisementStoreItemDto>> storesByAdvertisementId,
            IReadOnlyDictionary<string, AdvertisementDeviceTarget> targetsByAdvertisementId
        )
        {
            var listDto = MapToListDto(entity, storesByAdvertisementId, targetsByAdvertisementId);
            return new AdvertisementDetailDto
            {
                Id = listDto.Id,
                Title = listDto.Title,
                Description = listDto.Description,
                MediaType = listDto.MediaType,
                MediaUrl = listDto.MediaUrl,
                ThumbnailUrl = listDto.ThumbnailUrl,
                ObjectKey = listDto.ObjectKey,
                OriginalFileName = listDto.OriginalFileName,
                ContentType = listDto.ContentType,
                FileSize = listDto.FileSize,
                EffectiveStart = listDto.EffectiveStart,
                EffectiveEnd = listDto.EffectiveEnd,
                IsEnabled = listDto.IsEnabled,
                SortOrder = listDto.SortOrder,
                Orientation = listDto.Orientation,
                MediaWidth = listDto.MediaWidth,
                MediaHeight = listDto.MediaHeight,
                TargetDeviceSystems = listDto.TargetDeviceSystems,
                TargetDeviceCodes = listDto.TargetDeviceCodes,
                CreatedAt = listDto.CreatedAt,
                CreatedBy = listDto.CreatedBy,
                UpdatedAt = listDto.UpdatedAt,
                UpdatedBy = listDto.UpdatedBy,
                Stores = listDto.Stores,
            };
        }

        private static List<AdvertisementStore> BuildStoreRelations(
            string advertisementId,
            IEnumerable<AdvertisementStoreItemDto>? stores
        )
        {
            return NormalizeStoreCodes(stores)
                .Select(storeCode => new AdvertisementStore
                {
                    Id = UuidHelper.GenerateUuid7(),
                    AdvertisementId = advertisementId,
                    StoreCode = storeCode,
                })
                .ToList();
        }

        private static List<string> NormalizeStoreCodes(IEnumerable<AdvertisementStoreItemDto>? stores)
        {
            return (stores ?? Array.Empty<AdvertisementStoreItemDto>())
                .Where(item => !string.IsNullOrWhiteSpace(item.StoreCode))
                .Select(item => item.StoreCode.Trim())
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
        }
    }
}
