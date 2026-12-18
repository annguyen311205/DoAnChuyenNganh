using System.Text.RegularExpressions;
using DoAnCoSo.Data;
using DoAnCoSo.Models;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace DoAnCoSo.Services
{
    public record AdminSidebarCounts(int PendingOrders, int TotalProds, int TotalAccounts, int TotalUsers);

    public record ProductCardMetric(
        int MaSanPham,
        double AvgRating,
        int ReviewCount,
        int SoldCount,
        decimal OriginalPrice,
        decimal FinalPrice,
        int DiscountPercent,
        string? PromoCode)
    {
        public bool HasDiscount => DiscountPercent > 0 && FinalPrice < OriginalPrice;
    }

    /// <summary>
    /// Dịch vụ cache & truy vấn dùng chung cho toàn bộ Storefront và Admin Layout,
    /// giúp tái sử dụng truy vấn chuẩn hóa (AsNoTracking / AsSplitQuery) và giảm tải lặp lại lên CSDL.
    /// </summary>
    public class StorefrontCacheService
    {
        private readonly ApplicationDbContext _context;
        private readonly IMemoryCache _cache;
        private readonly IHttpContextAccessor _httpContextAccessor;

        private const string CategoriesKey = "storefront:categories";
        private const string CategoryTreeKey = "storefront:category_tree";
        private const string ConfigsKey = "storefront:configs";
        private const string HomeLookbooksKey = "storefront:home_lookbooks";
        private const string FeaturedProductsKey = "storefront:featured_products";
        private const string LatestArticlesPrefix = "storefront:latest_articles:";
        private const string HomePromotionsKey = "storefront:home_promotions";
        private const string AdminSidebarCountsKey = "admin:sidebar_counts";
        private const string RecommendationCatalogKey = "storefront:recommendation_catalog";
        public const string TryOn3DCatalogKey = "storefront:tryon3d_catalog";

        public StorefrontCacheService(
            ApplicationDbContext context,
            IMemoryCache cache,
            IHttpContextAccessor httpContextAccessor)
        {
            _context = context;
            _cache = cache;
            _httpContextAccessor = httpContextAccessor;
        }

        public async Task<List<LoaiSanPham>> GetCategoriesAsync()
        {
            var result = await _cache.GetOrCreateAsync(CategoriesKey, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(10);
                return await _context.LoaiSanPhams
                    .AsNoTracking()
                    .OrderBy(x => x.MaLoaiSanPham)
                    .ToListAsync();
            });
            return result ?? new List<LoaiSanPham>();
        }

        public async Task<List<LoaiSanPham>> GetCategoryTreeAsync()
        {
            var result = await _cache.GetOrCreateAsync(CategoryTreeKey, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(10);
                return await _context.LoaiSanPhams
                    .AsNoTracking()
                    .Include(l => l.LoaiCha)
                    .Include(l => l.LoaiCons)
                    .AsSplitQuery()
                    .OrderBy(l => l.MaLoaiCha.HasValue ? 1 : 0)
                    .ThenBy(l => l.TenLoaiSanPham)
                    .ToListAsync();
            });
            return result ?? new List<LoaiSanPham>();
        }

        public async Task<Dictionary<string, string>> GetConfigsAsync()
        {
            var result = await _cache.GetOrCreateAsync(ConfigsKey, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(10);
                var items = await _context.CauHinhHeThongs
                    .AsNoTracking()
                    .ToListAsync();

                var dict = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                foreach (var item in items)
                {
                    if (!string.IsNullOrEmpty(item.Key))
                    {
                        dict[item.Key] = item.Value ?? string.Empty;
                    }
                }
                return dict;
            });
            return result ?? new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        }

        public async Task<string> GetZaloLinkAsync()
        {
            var configs = await GetConfigsAsync();
            var zaloLink = configs.TryGetValue("Zalo_Link", out var val) && !string.IsNullOrWhiteSpace(val)
                ? val.Trim()
                : "https://zalo.me/0901234567";

            if (!zaloLink.StartsWith("http", StringComparison.OrdinalIgnoreCase) && Regex.IsMatch(zaloLink, @"^[0-9]+$"))
            {
                zaloLink = "https://zalo.me/" + zaloLink;
            }

            return zaloLink;
        }

        public async Task<List<BoSuuTap>> GetHomeLookbooksAsync()
        {
            var result = await _cache.GetOrCreateAsync(HomeLookbooksKey, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5);
                return await _context.BoSuuTaps
                    .AsNoTracking()
                    .Include(s => s.DiemGhimBoSuuTaps!)
                        .ThenInclude(h => h.SanPham)
                    .AsSplitQuery()
                    .OrderBy(s => s.MaBoSuuTap)
                    .ToListAsync();
            });
            return result ?? new List<BoSuuTap>();
        }

        public async Task<List<SanPham>> GetFeaturedProductsAsync()
        {
            var result = await _cache.GetOrCreateAsync(FeaturedProductsKey, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(3);
                var featured = await _context.SanPhams
                    .AsNoTracking()
                    .Where(s => s.IsNoiBat && (s.TrangThai == "DangBan" || s.TrangThai == "Đang bán"))
                    .Include(s => s.LoaiSanPham)
                    .Include(s => s.BienTheSanPhams)
                    .AsSplitQuery()
                    .OrderByDescending(s => s.MaSanPham)
                    .Take(8)
                    .ToListAsync();

                if (featured.Count == 0)
                {
                    featured = await _context.SanPhams
                        .AsNoTracking()
                        .Where(s => s.TrangThai == "DangBan" || s.TrangThai == "Đang bán")
                        .Include(s => s.LoaiSanPham)
                        .Include(s => s.BienTheSanPhams)
                        .AsSplitQuery()
                        .OrderByDescending(s => s.MaSanPham)
                        .Take(8)
                        .ToListAsync();
                }

                return featured;
            });
            return result ?? new List<SanPham>();
        }

        public async Task<List<BaiViet>> GetLatestArticlesAsync(int take = 3)
        {
            var key = $"{LatestArticlesPrefix}{take}";
            var result = await _cache.GetOrCreateAsync(key, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5);
                return await _context.BaiViets
                    .AsNoTracking()
                    .Where(b => b.TrangThai)
                    .OrderByDescending(b => b.NgayTao)
                    .Take(take)
                    .ToListAsync();
            });
            return result ?? new List<BaiViet>();
        }

        public async Task<List<KhuyenMai>> GetHomePromotionsAsync()
        {
            var result = await _cache.GetOrCreateAsync(HomePromotionsKey, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(3);
                var now = DateTime.Now;
                return await _context.KhuyenMais
                    .AsNoTracking()
                    .Include(k => k.LoaiSanPhamApDung)
                    .Where(k => k.TrangThai
                             && k.HienThiTrangChu
                             && k.SoLuong > 0
                             && k.NgayBatDau <= now
                             && k.NgayKetThuc >= now)
                    .OrderBy(k => k.LoaiKhuyenMai == "GiamGia" ? 0 : 1)
                    .ThenByDescending(k => k.PhanTramGiam)
                    .ThenByDescending(k => k.NgayBatDau)
                    .ThenBy(k => k.GiaTriDonToiThieu)
                    .ThenBy(k => k.NgayKetThuc)
                    .ToListAsync();
            });
            return result ?? new List<KhuyenMai>();
        }

        public async Task<Dictionary<int, ProductCardMetric>> GetProductCardMetricsAsync(IEnumerable<SanPham> products)
        {
            var productList = products?.ToList() ?? new List<SanPham>();
            var result = new Dictionary<int, ProductCardMetric>();
            if (productList.Count == 0)
            {
                return result;
            }

            var ids = productList.Select(p => p.MaSanPham).Distinct().ToList();

            var reviewStats = await _context.DanhGias
                .AsNoTracking()
                .Where(d => ids.Contains(d.MaSanPham))
                .GroupBy(d => d.MaSanPham)
                .Select(g => new
                {
                    MaSanPham = g.Key,
                    Count = g.Count(),
                    Avg = g.Average(x => (double)x.DiemDanhGia)
                })
                .ToDictionaryAsync(x => x.MaSanPham);

            var soldStats = await _context.ChiTietDonHangs
                .AsNoTracking()
                .Where(ct => ct.BienTheSanPham != null
                          && ids.Contains(ct.BienTheSanPham.MaSanPham)
                          && (ct.DonHang == null || ct.DonHang.TrangThaiDonHang != "Đã hủy"))
                .GroupBy(ct => ct.BienTheSanPham!.MaSanPham)
                .Select(g => new
                {
                    MaSanPham = g.Key,
                    Sold = g.Sum(x => x.SoLuong)
                })
                .ToDictionaryAsync(x => x.MaSanPham);

            var activePromos = (await GetHomePromotionsAsync())
                .Where(k => string.Equals(k.LoaiKhuyenMai, "GiamGia", StringComparison.OrdinalIgnoreCase)
                         && k.PhanTramGiam > 0
                         && !k.ChiDanhChoKhachMoi)
                .ToList();

            var categories = await GetCategoriesAsync();
            var parentMap = categories.ToDictionary(c => c.MaLoaiSanPham, c => c.MaLoaiCha);

            bool MatchesCategory(int productCatId, int? promoCatId)
            {
                if (!promoCatId.HasValue || promoCatId.Value <= 0) return true;
                var visited = new HashSet<int>();
                int? curr = productCatId;
                while (curr.HasValue && visited.Add(curr.Value))
                {
                    if (curr.Value == promoCatId.Value) return true;
                    curr = parentMap.TryGetValue(curr.Value, out var parentId) ? parentId : null;
                }
                return false;
            }

            foreach (var p in productList)
            {
                if (result.ContainsKey(p.MaSanPham)) continue;

                reviewStats.TryGetValue(p.MaSanPham, out var rev);
                soldStats.TryGetValue(p.MaSanPham, out var sold);

                decimal bestDiscount = 0m;
                string? bestCode = null;

                if (p.Gia > 0)
                {
                    foreach (var km in activePromos)
                    {
                        if (p.Gia < km.GiaTriDonToiThieu) continue;
                        if (!MatchesCategory(p.MaLoaiSanPham, km.MaLoaiSanPhamApDung)) continue;

                        decimal discount = Math.Round(p.Gia * km.PhanTramGiam / 100m, 0, MidpointRounding.AwayFromZero);
                        if (km.GiamToiDa.HasValue && km.GiamToiDa.Value > 0 && discount > km.GiamToiDa.Value)
                        {
                            discount = km.GiamToiDa.Value;
                        }

                        if (discount > bestDiscount)
                        {
                            bestDiscount = discount;
                            bestCode = km.Code;
                        }
                    }
                }

                decimal finalPrice = bestDiscount > 0 ? Math.Max(0m, p.Gia - bestDiscount) : p.Gia;
                int effectivePercent = (p.Gia > 0 && bestDiscount > 0 && finalPrice < p.Gia)
                    ? Math.Clamp((int)Math.Round(bestDiscount / p.Gia * 100m, MidpointRounding.AwayFromZero), 1, 99)
                    : 0;

                result[p.MaSanPham] = new ProductCardMetric(
                    MaSanPham: p.MaSanPham,
                    AvgRating: rev != null ? Math.Round(rev.Avg, 1) : 0.0,
                    ReviewCount: rev?.Count ?? 0,
                    SoldCount: sold?.Sold ?? 0,
                    OriginalPrice: p.Gia,
                    FinalPrice: finalPrice,
                    DiscountPercent: effectivePercent,
                    PromoCode: effectivePercent > 0 ? bestCode : null
                );
            }

            return result;
        }

        public async Task<int> GetCartCountAsync(string? username)
        {
            if (string.IsNullOrEmpty(username))
            {
                return 0;
            }

            var httpContext = _httpContextAccessor.HttpContext;
            var requestCacheKey = $"req:cart_count:{username}";
            if (httpContext != null && httpContext.Items.TryGetValue(requestCacheKey, out var cachedCount) && cachedCount is int countVal)
            {
                return countVal;
            }

            int total = await _context.ChiTietGioHangs
                .AsNoTracking()
                .Where(c => c.GioHang != null
                         && c.GioHang.NguoiDung != null
                         && c.GioHang.NguoiDung.TaiKhoan != null
                         && c.GioHang.NguoiDung.TaiKhoan.TenDangNhap == username)
                .SumAsync(c => (int?)c.SoLuong) ?? 0;

            if (httpContext != null)
            {
                httpContext.Items[requestCacheKey] = total;
            }

            return total;
        }

        public async Task<(List<SanPham> Products, HashSet<int> InStockProductIds)> GetRecommendationCatalogAsync()
        {
            var result = await _cache.GetOrCreateAsync(RecommendationCatalogKey, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(3);

                var products = await _context.SanPhams
                    .AsNoTracking()
                    .Include(s => s.BienTheSanPhams)
                    .Include(s => s.LoaiSanPham)
                        .ThenInclude(l => l!.LoaiCha)
                    .AsSplitQuery()
                    .Where(s => s.TrangThai == "Đang bán" || s.TrangThai == "DangBan")
                    .ToListAsync();

                var inStockIds = (await _context.KhoHangs
                    .AsNoTracking()
                    .Where(k => k.SoLuongTon > 0 && k.BienTheSanPham != null)
                    .Select(k => k.BienTheSanPham!.MaSanPham)
                    .Distinct()
                    .ToListAsync())
                    .ToHashSet();

                return (products, inStockIds);
            });

            return result;
        }

        public async Task<T> GetOrCreateTryOn3DCatalogAsync<T>(Func<Task<T>> factory)
        {
            var result = await _cache.GetOrCreateAsync(TryOn3DCatalogKey, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5);
                return await factory();
            });
            return result!;
        }

        public async Task<AdminSidebarCounts> GetAdminSidebarCountsAsync()
        {
            var result = await _cache.GetOrCreateAsync(AdminSidebarCountsKey, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromSeconds(20);
                int pendingOrders = await _context.DonHangs.AsNoTracking().CountAsync(o => o.TrangThaiDonHang == "Chờ xác nhận");
                int totalProds = await _context.SanPhams.AsNoTracking().CountAsync();
                int totalAccounts = await _context.TaiKhoans.AsNoTracking().CountAsync();
                int totalUsers = await _context.NguoiDungs.AsNoTracking().CountAsync();
                return new AdminSidebarCounts(pendingOrders, totalProds, totalAccounts, totalUsers);
            });
            return result ?? new AdminSidebarCounts(0, 0, 0, 0);
        }

        public void InvalidateCatalog()
        {
            _cache.Remove(CategoriesKey);
            _cache.Remove(CategoryTreeKey);
            _cache.Remove(FeaturedProductsKey);
            _cache.Remove(RecommendationCatalogKey);
            _cache.Remove(TryOn3DCatalogKey);
        }

        public void InvalidateConfigs()
        {
            _cache.Remove(ConfigsKey);
        }

        public void InvalidateContent()
        {
            _cache.Remove(HomeLookbooksKey);
            _cache.Remove($"{LatestArticlesPrefix}3");
            _cache.Remove($"{LatestArticlesPrefix}4");
            _cache.Remove($"{LatestArticlesPrefix}6");
        }

        public void InvalidatePromotions()
        {
            _cache.Remove(HomePromotionsKey);
        }

        public void InvalidateAdminCounts()
        {
            _cache.Remove(AdminSidebarCountsKey);
        }
    }
}
