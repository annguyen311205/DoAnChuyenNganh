using DoAnCoSo.Services;
using Microsoft.AspNetCore.Mvc;
using System.Threading.Tasks;

namespace DoAnCoSo.ViewComponents
{
    /// <summary>
    /// Thành phần hiển thị (ViewComponent) dùng để tính toán và hiển thị huy hiệu (badge)
    /// chứa tổng số lượng sản phẩm đang có trong giỏ hàng của người dùng hiện tại.
    /// </summary>
    public class CartBadgeViewComponent : ViewComponent
    {
        private readonly StorefrontCacheService _cache;

        public CartBadgeViewComponent(StorefrontCacheService cache)
        {
            _cache = cache;
        }

        public async Task<IViewComponentResult> InvokeAsync()
        {
            var username = HttpContext.Session.GetString("AdminUser");
            int itemCount = await _cache.GetCartCountAsync(username);
            return View(itemCount);
        }
    }
}
