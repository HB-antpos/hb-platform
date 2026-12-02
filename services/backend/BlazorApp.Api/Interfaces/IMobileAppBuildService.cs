using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Interfaces
{
    public interface IMobileAppBuildService
    {
        Task<ApiResponse<MobileAppBuildWebhookResultDto>> HandleEasWebhookAsync(string json);

        Task<ApiResponse<MobileAppBuildDto?>> GetLatestAsync(string profile);

        Task<ApiResponse<MobileAppBuildDto?>> GetLatestAsync(string appKey, string profile);

        Task<ApiResponse<MobileAppBuildDto?>> GetLatestPublicMobileAndroidAsync(string profile);

        /// <summary>
        /// 指定 AppKey 的最新「严格公开」安卓包：COS 镜像成功、64 位十六进制 sha256、大小在上限内。
        /// </summary>
        Task<ApiResponse<MobileAppBuildDto?>> GetLatestPublicAndroidAsync(string appKey, string profile);

        Task<ApiResponse<MobileAppBuildDto?>> GetByBuildIdAsync(string easBuildId, string profile);

        Task<ApiResponse<MobileAppBuildDto?>> GetByBuildIdAsync(
            string appKey,
            string easBuildId,
            string profile
        );

        Task<ApiResponse<MobileAppBuildDto?>> GetPublicMobileAndroidByBuildIdAsync(
            string easBuildId,
            string profile
        );

        Task<ApiResponse<PagedResult<MobileAppBuildDto>>> GetHistoryAsync(
            MobileAppBuildQueryDto query
        );

        Task<ApiResponse<MobileAppOtaUpdateDto>> UpsertOtaUpdateAsync(
            MobileAppOtaUpdateUpsertDto dto
        );

        Task<ApiResponse<PagedResult<MobileAppOtaUpdateDto>>> GetOtaUpdatesAsync(
            MobileAppOtaUpdateQueryDto query
        );

        Task<ApiResponse<MobileAppOtaRollbackCommandDto>> CreateOtaRollbackCommandAsync(
            string updateGroupId,
            MobileAppOtaRollbackCommandDto dto
        );
    }
}
