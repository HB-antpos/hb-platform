using BlazorApp.Api.Interfaces.React;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React
{
    /// <summary>贺卡填报任务，和填报接口同一个路由前缀。店长填数量仍走 SeasonalCardRemainingController 的整组提交。</summary>
    [ApiController]
    [Route("api/react/v1/seasonal-card-remaining")]
    [Authorize]
    public class SeasonalCardTaskController(ISeasonalCardTaskReactService service) : ControllerBase
    {
        // 后台：发送、修改、催办、结束用单独的权限码；看列表和进度沿用统计页的「查看全部分店」。
        [HttpGet("admin/tasks/options")]
        [Authorize(Policy = Permissions.SeasonalCards.Tasks.Manage)]
        public async Task<IActionResult> GetOptions() => Ok(await service.GetOptionsAsync());

        [HttpPost("admin/tasks")]
        [Authorize(Policy = Permissions.SeasonalCards.Tasks.Manage)]
        public async Task<IActionResult> Create([FromBody] SaveSeasonalCardTaskDto request) =>
            Ok(await service.CreateAsync(request));

        [HttpPut("admin/tasks/{taskGuid}")]
        [Authorize(Policy = Permissions.SeasonalCards.Tasks.Manage)]
        public async Task<IActionResult> Update(string taskGuid, [FromBody] SaveSeasonalCardTaskDto request) =>
            Ok(await service.UpdateAsync(taskGuid, request));

        [HttpPost("admin/tasks/{taskGuid}/remind")]
        [Authorize(Policy = Permissions.SeasonalCards.Tasks.Manage)]
        public async Task<IActionResult> Remind(string taskGuid, [FromBody] RemindSeasonalCardTaskDto request) =>
            Ok(await service.RemindAsync(taskGuid, request));

        [HttpPost("admin/tasks/{taskGuid}/close")]
        [Authorize(Policy = Permissions.SeasonalCards.Tasks.Manage)]
        public async Task<IActionResult> Close(string taskGuid) => Ok(await service.CloseAsync(taskGuid));

        [HttpGet("admin/tasks")]
        [Authorize(Policy = Permissions.SeasonalCards.Remaining.ViewAllStores)]
        public async Task<IActionResult> GetTasks() => Ok(await service.GetTasksAsync());

        [HttpGet("admin/tasks/{taskGuid}")]
        [Authorize(Policy = Permissions.SeasonalCards.Remaining.ViewAllStores)]
        public async Task<IActionResult> GetTask(string taskGuid) => Ok(await service.GetTaskAsync(taskGuid));

        // 店长 App：只返回当前账号可管理分店的任务；管理员、仓库经理拿到空列表，不弹窗。
        [HttpGet("tasks/mine")]
        [Authorize(Policy = Permissions.SeasonalCards.Remaining.ViewManagedStore)]
        public async Task<IActionResult> GetMyTasks() => Ok(await service.GetMyTasksAsync());

        [HttpPost("tasks/{taskGuid}/seen")]
        [Authorize(Policy = Permissions.SeasonalCards.Remaining.ViewManagedStore)]
        public async Task<IActionResult> MarkSeen(string taskGuid) => Ok(await service.MarkSeenAsync(taskGuid));
    }
}
