using BlazorApp.Api.Services;
using BlazorApp.Api.Services.ProductCaseCodes;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React
{
    /// <summary>
    /// 外箱箱码的件数。装箱、拣货、订货扫到箱码时都要用，这几处的权限各不相同，所以登录即可读写；
    /// 记住的只是「下次自动填」的默认值，每次仍要人确认，不会自己改任何数量。
    /// </summary>
    [ApiController]
    [Route("api/react/v1/product-case-codes")]
    [Authorize]
    public class ProductCaseCodesController : ControllerBase
    {
        private readonly IProductCaseCodeService _service;
        private readonly ICurrentUserService _currentUserService;

        public ProductCaseCodesController(IProductCaseCodeService service, ICurrentUserService currentUserService)
        {
            _service = service;
            _currentUserService = currentUserService;
        }

        [HttpGet("{caseCode}")]
        public async Task<IActionResult> Get(string caseCode) => ToActionResult(await _service.GetAsync(caseCode));

        [HttpPut("{caseCode}")]
        public async Task<IActionResult> Set(string caseCode, [FromBody] SetProductCaseCodeDto request) =>
            ToActionResult(await _service.SetAsync(caseCode, request, _currentUserService.GetCurrentUsername()));

        private IActionResult ToActionResult<T>(ApiResponse<T> result) => result.Success ? Ok(result) : BadRequest(result);
    }
}
