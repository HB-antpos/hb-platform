using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Interfaces.React
{
    /// <summary>贺卡填报任务：后台发送、修改、催办、结束和看进度；店长 App 取自己管的店还差什么。权限由控制器把关。</summary>
    public interface ISeasonalCardTaskReactService
    {
        Task<ApiResponse<SeasonalCardTaskOptionsDto>> GetOptionsAsync();
        Task<ApiResponse<List<SeasonalCardTaskSummaryDto>>> GetTasksAsync();
        Task<ApiResponse<SeasonalCardTaskDetailDto>> GetTaskAsync(string taskGuid);
        Task<ApiResponse<SeasonalCardTaskSaveResultDto>> CreateAsync(SaveSeasonalCardTaskDto request);
        Task<ApiResponse<SeasonalCardTaskSaveResultDto>> UpdateAsync(string taskGuid, SaveSeasonalCardTaskDto request);
        Task<ApiResponse<SeasonalCardTaskNotifyResultDto>> RemindAsync(string taskGuid, RemindSeasonalCardTaskDto request);
        Task<ApiResponse<SeasonalCardTaskDetailDto>> CloseAsync(string taskGuid);
        Task<ApiResponse<SeasonalCardMyTasksDto>> GetMyTasksAsync();
        Task<ApiResponse<bool>> MarkSeenAsync(string taskGuid);
    }
}
