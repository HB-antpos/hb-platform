using System.Security.Cryptography;
using System.Text;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Hosting;

namespace BlazorApp.Api.Controllers
{
    [ApiController]
    [Route("api/wpf-app-releases")]
    [Authorize]
    public class WpfAppReleasesController : ControllerBase
    {
        private const string CheckApiKeyHeaderName = "X-HBPOS-App-Update-Key";
        private const string DeviceIdHeaderName = "X-Device-Id";
        private const string AuthCodeHeaderName = "X-Auth-Code";

        private readonly IWpfAppReleaseService _service;
        private readonly IWpfAppReleaseTargetingService _targetingService;
        private readonly IConfiguration _configuration;
        private readonly IHostEnvironment _environment;

        public WpfAppReleasesController(
            IWpfAppReleaseService service,
            IConfiguration configuration,
            IHostEnvironment environment,
            IWpfAppReleaseTargetingService targetingService
        )
        {
            _service = service;
            _configuration = configuration;
            _environment = environment;
            _targetingService = targetingService;
        }

        [HttpGet]
        [Authorize(Policy = Permissions.System.ViewAppDownloads)]
        public async Task<IActionResult> GetReleases([FromQuery] WpfAppReleaseQuery query)
        {
            var result = await _service.GetReleasesAsync(query);
            return Ok(result);
        }

        [HttpPost("upload/init")]
        [Authorize(Policy = Permissions.System.ManageAppDownloads)]
        public async Task<IActionResult> InitUpload(
            [FromBody] WpfAppReleaseUploadInitRequest request,
            CancellationToken cancellationToken
        )
        {
            var result = await _service.CreateUploadInitAsync(request, cancellationToken);
            return Ok(result);
        }

        [HttpPost]
        [Authorize(Policy = Permissions.System.ManageAppDownloads)]
        public async Task<IActionResult> CreateRelease([FromBody] WpfAppReleaseCreateRequest request)
        {
            var currentUser = User.Identity?.Name ?? "System";
            var result = await _service.CreateReleaseAsync(request, currentUser);
            return Ok(result);
        }

        [HttpPut("{id:guid}")]
        [Authorize(Policy = Permissions.System.ManageAppDownloads)]
        public async Task<IActionResult> UpdateRelease(
            Guid id,
            [FromBody] WpfAppReleaseUpdateRequest request
        )
        {
            var currentUser = User.Identity?.Name ?? "System";
            var result = await _service.UpdateReleaseAsync(id, request, currentUser);
            return Ok(result);
        }

        [HttpPost("policy/{channel}")]
        [Authorize(Policy = Permissions.System.ManageAppDownloads)]
        public async Task<IActionResult> SetPolicy(
            [FromRoute] string channel,
            [FromBody] WpfUpdatePolicyRequest request
        )
        {
            if (!TryNormalizeManagedChannel(channel, out var managedChannel))
            {
                return BadRequest(
                    ApiResponse<WpfUpdatePolicyDto>.Error(
                        "Only production and preview policy channels are supported.",
                        "WPF_POLICY_CHANNEL_INVALID"
                    )
                );
            }

            // 策略渠道只由路由决定，拒绝请求体伪造其他渠道后绕过后台当前页面的策略范围。
            request.Channel = managedChannel;
            var currentUser = User.Identity?.Name ?? "System";
            var result = await _targetingService.SetPolicyAsync(request, currentUser);
            return Ok(result);
        }

        // ---- 额外推送规则：默认策略之外，指定分店 / 指定机器各走各的版本 ----
        // 渠道一律只由路由决定，和默认策略接口同一口径。

        [HttpGet("rules")]
        [Authorize(Policy = Permissions.System.ViewAppDownloads)]
        public async Task<IActionResult> GetRules([FromQuery] string channel = "production")
        {
            if (!TryNormalizeManagedChannel(channel, out var managedChannel))
            {
                return BadRequest(InvalidRuleChannel<WpfUpdateRuleListResponse>());
            }

            return Ok(await _targetingService.GetRulesAsync(managedChannel));
        }

        [HttpPost("rules/{channel}")]
        [Authorize(Policy = Permissions.System.ManageAppDownloads)]
        public async Task<IActionResult> CreateRule(
            [FromRoute] string channel,
            [FromBody] WpfUpdateRuleRequest request
        )
        {
            if (!TryNormalizeManagedChannel(channel, out var managedChannel))
            {
                return BadRequest(InvalidRuleChannel<WpfUpdateRuleDto>());
            }

            var currentUser = User.Identity?.Name ?? "System";
            return Ok(await _targetingService.SaveRuleAsync(managedChannel, null, request, currentUser));
        }

        [HttpPut("rules/{channel}/{id:guid}")]
        [Authorize(Policy = Permissions.System.ManageAppDownloads)]
        public async Task<IActionResult> UpdateRule(
            [FromRoute] string channel,
            [FromRoute] Guid id,
            [FromBody] WpfUpdateRuleRequest request
        )
        {
            if (!TryNormalizeManagedChannel(channel, out var managedChannel))
            {
                return BadRequest(InvalidRuleChannel<WpfUpdateRuleDto>());
            }

            var currentUser = User.Identity?.Name ?? "System";
            return Ok(await _targetingService.SaveRuleAsync(managedChannel, id, request, currentUser));
        }

        [HttpDelete("rules/{channel}/{id:guid}")]
        [Authorize(Policy = Permissions.System.ManageAppDownloads)]
        public async Task<IActionResult> DeleteRule(
            [FromRoute] string channel,
            [FromRoute] Guid id,
            [FromQuery] bool downgradeConfirmed = false
        )
        {
            if (!TryNormalizeManagedChannel(channel, out var managedChannel))
            {
                return BadRequest(InvalidRuleChannel<bool>());
            }

            var currentUser = User.Identity?.Name ?? "System";
            return Ok(await _targetingService.DeleteRuleAsync(managedChannel, id, downgradeConfirmed, currentUser));
        }

        // 只读预览，但会带出各机器的版本和分店，按管理权限放行。
        [HttpPost("rules/{channel}/preview")]
        [Authorize(Policy = Permissions.System.ManageAppDownloads)]
        public async Task<IActionResult> PreviewRuleImpact(
            [FromRoute] string channel,
            [FromBody] WpfUpdateRuleImpactRequest request
        )
        {
            if (!TryNormalizeManagedChannel(channel, out var managedChannel))
            {
                return BadRequest(InvalidRuleChannel<WpfUpdateRuleImpactDto>());
            }

            return Ok(await _targetingService.PreviewRuleImpactAsync(managedChannel, request));
        }

        private static ApiResponse<T> InvalidRuleChannel<T>()
        {
            return ApiResponse<T>.Error(
                "Only production and preview policy channels are supported.",
                "WPF_POLICY_CHANNEL_INVALID"
            );
        }

        [HttpGet("target-options/stores")]
        [Authorize(Policy = Permissions.System.ManageAppDownloads)]
        public async Task<IActionResult> GetTargetStoreOptions()
        {
            return Ok(await _targetingService.GetStoreOptionsAsync());
        }

        [HttpGet("target-options/devices")]
        [Authorize(Policy = Permissions.System.ManageAppDownloads)]
        public async Task<IActionResult> GetTargetDeviceOptions(
            [FromQuery] int page = 1,
            [FromQuery] int pageSize = 20,
            [FromQuery] string? keyword = null
        )
        {
            return Ok(await _targetingService.GetDeviceOptionsAsync(page, pageSize, keyword));
        }

        // ---- 新装机匿名下载入口 ----
        // 门店电脑浏览器直接打开（移动端「App 安装」页展示的短地址 /wpf 会跳到这里）。
        // 只开放 production 渠道；每次请求都按当前生产策略重新解析安装程序地址，发新版后旧链接不会失效。
        [HttpGet("latest/download")]
        [AllowAnonymous]
        public async Task<IActionResult> LatestDownload()
        {
            var result = await _service.GetPolicyTargetReleaseAsync("production");
            if (!result.Success)
            {
                return BadRequest(
                    ApiResponse<object>.Error(result.Message, result.ErrorCode, result.Details)
                );
            }

            // 只跳转到绝对 http(s) 地址，异常数据不生成重定向。
            var downloadUrl = result.Data?.DownloadUrl?.Trim();
            return Uri.TryCreate(downloadUrl, UriKind.Absolute, out var uri)
                && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp)
                ? Redirect(uri.AbsoluteUri)
                : NotFound(
                    ApiResponse<object>.Error("未找到可下载的安装程序", "WPF_INSTALLER_NOT_FOUND")
                );
        }

        [HttpGet("check")]
        [AllowAnonymous]
        public async Task<IActionResult> Check(
            [FromQuery] string channel = "production",
            [FromQuery] string? currentVersion = null
        )
        {
            if (!IsCheckAuthorized())
            {
                return Unauthorized(
                    ApiResponse<WpfUpdateCheckResponse>.Error(
                        "WPF update check is not authorized.",
                        "APP_UPDATE_CHECK_UNAUTHORIZED"
                    )
                );
            }

            var result = await _targetingService.CheckUpdateAsync(
                channel,
                currentVersion,
                Request.Headers[DeviceIdHeaderName].FirstOrDefault(),
                Request.Headers[AuthCodeHeaderName].FirstOrDefault()
            );
            return Ok(result);
        }

        private bool IsCheckAuthorized()
        {
            var expectedApiKey = GetFirstNonBlankValue(
                _configuration["WpfAppUpdate:CheckApiKey"],
                _configuration["AppUpdate:CheckApiKey"],
                Environment.GetEnvironmentVariable("HBPOS_APP_UPDATE_CHECK_KEY")
            );
            if (expectedApiKey is null)
            {
                // 只有显式 Development 环境才允许无 key 放行，其他环境默认拒绝。
                return _environment.IsDevelopment();
            }

            if (!Request.Headers.TryGetValue(CheckApiKeyHeaderName, out var providedValues))
            {
                return false;
            }

            var providedApiKey = NormalizeOptional(providedValues.FirstOrDefault());
            return providedApiKey is not null && FixedTimeEquals(providedApiKey, expectedApiKey);
        }

        private static string? NormalizeOptional(string? value)
        {
            return string.IsNullOrWhiteSpace(value) ? null : value.Trim();
        }

        private static bool TryNormalizeManagedChannel(string? channel, out string normalizedChannel)
        {
            normalizedChannel = NormalizeOptional(channel)?.ToLowerInvariant() ?? string.Empty;
            return normalizedChannel is "production" or "preview";
        }

        private static string? GetFirstNonBlankValue(params string?[] values)
        {
            foreach (var value in values)
            {
                // 空白配置不能短路后备 key，必须继续向下取第一个有效值。
                var normalized = NormalizeOptional(value);
                if (normalized is not null)
                {
                    return normalized;
                }
            }

            return null;
        }

        private static bool FixedTimeEquals(string left, string right)
        {
            var leftBytes = Encoding.UTF8.GetBytes(left);
            var rightBytes = Encoding.UTF8.GetBytes(right);
            return CryptographicOperations.FixedTimeEquals(leftBytes, rightBytes);
        }
    }
}
