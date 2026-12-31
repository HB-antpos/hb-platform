using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Services
{
    public interface IProductStoreSyncService
    {
        Task<ApiResponse<SyncProductsToStoresResult>> SyncProductsToStoresAsync(SyncProductsToStoresRequest request);

        /// <summary>同步预览（只读）：逐店列出「现值 → 新值」和提交后会生成的任务。</summary>
        Task<ApiResponse<SyncProductsToStoresPreviewDto>> PreviewSyncProductsToStoresAsync(
            SyncProductsToStoresRequest request,
            CancellationToken cancellationToken = default
        );
    }
}
