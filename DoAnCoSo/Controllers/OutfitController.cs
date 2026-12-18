using DoAnCoSo.Data;
using DoAnCoSo.Models;
using DoAnCoSo.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;

namespace DoAnCoSo.Controllers
{
    /// <summary>
    /// OutfitController: Quản lý tính năng Phối đồ Mix & Match (Outfit Builder / Mua theo Combo) và API Phòng thử đồ 3D.
    /// </summary>
    public class OutfitController : Controller
    {
        private readonly ApplicationDbContext _context;
        private readonly StorefrontCacheService _cache;
        private readonly TryOnAdvisorService _advisorService;

        public OutfitController(
            ApplicationDbContext context,
            StorefrontCacheService cache,
            TryOnAdvisorService advisorService)
        {
            _context = context;
            _cache = cache;
            _advisorService = advisorService;
        }

        /// <summary>
        /// GET: /Outfit hoặc /BoSuuTaps/OutfitBuilder
        /// Giao diện phòng thử đồ tương tác (Outfit Builder Canvas)
        /// </summary>
        [HttpGet]
        [Route("Outfit")]
        [Route("Outfit/Index")]
        [Route("BoSuuTaps/OutfitBuilder")]
        public async Task<IActionResult> Index(int? topId, int? bottomId, int? accessoryId, int? productId = null, string? gender = "Nam")
        {
            var (allActive, _) = await _cache.GetRecommendationCatalogAsync();

            // 1. Tải danh sách Áo (Tops) từ bộ đệm danh mục dùng chung
            var tops = allActive
                .Where(s => s.LoaiSanPham != null
                         && (s.LoaiSanPham.TenLoaiSanPham.Contains("Áo", StringComparison.OrdinalIgnoreCase)
                             || (s.LoaiSanPham.LoaiCha != null && s.LoaiSanPham.LoaiCha.TenLoaiSanPham == "Áo")))
                .OrderByDescending(s => s.IsNoiBat)
                .ThenByDescending(s => s.MaSanPham)
                .Take(24)
                .ToList();

            // 2. Tải danh sách Quần mặc ngoài (loại trừ Đồ lót / Boxer)
            var bottoms = allActive
                .Where(s => s.LoaiSanPham != null
                         && !s.LoaiSanPham.TenLoaiSanPham.Contains("Lót", StringComparison.OrdinalIgnoreCase)
                         && !s.TenSanPham.Contains("Quần Lót", StringComparison.OrdinalIgnoreCase)
                         && !s.TenSanPham.Contains("Boxer", StringComparison.OrdinalIgnoreCase)
                         && (s.LoaiSanPham.TenLoaiSanPham.Contains("Quần", StringComparison.OrdinalIgnoreCase)
                             || (s.LoaiSanPham.LoaiCha != null && s.LoaiSanPham.LoaiCha.TenLoaiSanPham == "Quần")))
                .OrderByDescending(s => s.IsNoiBat)
                .ThenByDescending(s => s.MaSanPham)
                .Take(24)
                .ToList();

            // 3. Tải danh sách Giày & Phụ kiện phối ngoài (loại trừ Đồ lót / Tất / Vớ)
            var accessories = allActive
                .Where(s => s.LoaiSanPham != null
                         && !s.LoaiSanPham.TenLoaiSanPham.Contains("Lót", StringComparison.OrdinalIgnoreCase)
                         && s.LoaiSanPham.TenLoaiSanPham != "Tất"
                         && (s.LoaiSanPham.TenLoaiSanPham.Contains("Phụ Kiện", StringComparison.OrdinalIgnoreCase)
                             || s.LoaiSanPham.TenLoaiSanPham.Contains("Giày", StringComparison.OrdinalIgnoreCase)
                             || (s.LoaiSanPham.LoaiCha != null
                                 && (s.LoaiSanPham.LoaiCha.TenLoaiSanPham == "Phụ Kiện"
                                     || s.LoaiSanPham.LoaiCha.TenLoaiSanPham == "Giày"))))
                .OrderByDescending(s => s.MaSanPham)
                .Take(24)
                .ToList();

            if (accessories.Count < 3)
            {
                var usedIds = tops.Select(t => t.MaSanPham).Concat(bottoms.Select(b => b.MaSanPham)).ToHashSet();
                accessories.AddRange(allActive.Where(s => !usedIds.Contains(s.MaSanPham)).Take(6));
            }

            // Chuẩn hóa giới tính mục tiêu ("Nam" hoặc "Nữ") để chọn trang phục mặc định đúng giới tính mẫu 3D
            var targetGender = NormalizeTargetAvatarGender(gender);

            // Chọn sản phẩm mặc định ưu tiên khớp giới tính người mẫu (Nam -> Nam/Unisex, Nữ -> Nữ/Unisex)
            var defaultTop = tops.FirstOrDefault(t => t.MaSanPham == topId)
                ?? tops.FirstOrDefault(t => IsProductCompatibleWithAvatarGender(t, targetGender))
                ?? tops.FirstOrDefault();
            var defaultBottom = bottoms.FirstOrDefault(b => b.MaSanPham == bottomId)
                ?? bottoms.FirstOrDefault(b => IsProductCompatibleWithAvatarGender(b, targetGender))
                ?? bottoms.FirstOrDefault();
            var defaultAcc = accessories.FirstOrDefault(a => a.MaSanPham == accessoryId)
                ?? accessories.FirstOrDefault(a => IsProductCompatibleWithAvatarGender(a, targetGender))
                ?? accessories.FirstOrDefault();

            // 4. Bộ phối người mẫu (Lookbook) — admin quản lý tại /BoPhoiNguoiMau, mặc định 5 bộ có sẵn
            var looks = (await LookbookLookService.GetAllAsync(_context))
                .Where(l => l.HienThi && !string.IsNullOrWhiteSpace(l.Image))
                .ToList();
            var lookProductIds = looks.SelectMany(l => new[] { l.TopId, l.BottomId, l.AccId })
                .Where(i => i.HasValue).Select(i => i!.Value).Distinct().ToList();

            var curatedProducts = allActive
                .Where(s => lookProductIds.Contains(s.MaSanPham))
                .ToDictionary(s => s.MaSanPham);

            var missingLookIds = lookProductIds.Where(id => !curatedProducts.ContainsKey(id)).ToList();
            if (missingLookIds.Count > 0)
            {
                var extraLookProducts = await _context.SanPhams
                    .AsNoTracking()
                    .Include(s => s.LoaiSanPham)
                    .Include(s => s.BienTheSanPhams)
                    .AsSplitQuery()
                    .Where(s => missingLookIds.Contains(s.MaSanPham))
                    .ToListAsync();
                foreach (var sp in extraLookProducts)
                {
                    curatedProducts[sp.MaSanPham] = sp;
                }
            }

            SanPham? Pick(int? id) => id.HasValue && curatedProducts.TryGetValue(id.Value, out var sp) ? sp : null;
            var lookViews = looks.Select((l, i) => new LookbookLookView
            {
                Index = i,
                Code = (i + 1).ToString("00"),
                Look = l,
                Top = Pick(l.TopId) ?? (l.Id.StartsWith("def") ? tops.ElementAtOrDefault(i) : null),
                Bottom = Pick(l.BottomId) ?? (l.Id.StartsWith("def") ? bottoms.ElementAtOrDefault(i) : null),
                Acc = Pick(l.AccId) ?? (l.Id.StartsWith("def") ? accessories.ElementAtOrDefault(i) : null)
            }).ToList();

            ViewBag.Tops = tops;
            ViewBag.Bottoms = bottoms;
            ViewBag.Accessories = accessories;
            ViewBag.LookbookLooks = lookViews;

            ViewBag.SelectedTop = defaultTop;
            ViewBag.SelectedBottom = defaultBottom;
            ViewBag.SelectedAcc = defaultAcc;
            ViewBag.Gender = gender;

            return View();
        }

        /// <summary>
        /// POST: /Outfit/AddComboToCart
        /// Thêm trọn bộ các món đã chọn vào giỏ hàng
        /// </summary>
        [HttpPost]
        public async Task<IActionResult> AddComboToCart([FromBody] ComboAddToCartRequest request)
        {
            var isAjax = HttpContext.Request.Headers["X-Requested-With"] == "XMLHttpRequest" || Request.ContentType?.Contains("application/json") == true;

            var username = HttpContext.Session.GetString("AdminUser");
            if (string.IsNullOrEmpty(username))
            {
                return Json(new { success = false, message = "Vui lòng đăng nhập để lưu trọn bộ combo vào giỏ hàng.", redirectUrl = Url.Action("Login", "Auth") });
            }

            var user = await _context.TaiKhoans
                .Include(t => t.NguoiDung)
                .FirstOrDefaultAsync(t => t.TenDangNhap == username);

            if (user?.NguoiDung == null)
            {
                return Json(new { success = false, message = "Không tìm thấy thông tin tài khoản." });
            }

            if (request == null || request.VariantIds == null || !request.VariantIds.Any())
            {
                return Json(new { success = false, message = "Vui lòng chọn ít nhất 1 món trong bộ trang phục." });
            }

            var cart = await _context.GioHangs
                .Include(g => g.ChiTietGioHangs)
                .FirstOrDefaultAsync(g => g.MaNguoiDung == user.NguoiDung.MaNguoiDung);

            if (cart == null)
            {
                cart = new GioHang
                {
                    MaNguoiDung = user.NguoiDung.MaNguoiDung,
                    NgayTao = DateTime.Now,
                    TrangThai = "HoatDong"
                };
                _context.GioHangs.Add(cart);
                await _context.SaveChangesAsync();
                cart.ChiTietGioHangs = new List<ChiTietGioHang>();
            }

            int addedCount = 0;
            foreach (var variantId in request.VariantIds.Distinct())
            {
                if (variantId <= 0) continue;

                var existingItem = cart.ChiTietGioHangs?.FirstOrDefault(c => c.MaBienThe == variantId);
                if (existingItem != null)
                {
                    existingItem.SoLuong += 1;
                }
                else
                {
                    var newItem = new ChiTietGioHang
                    {
                        MaGioHang = cart.MaGioHang,
                        MaBienThe = variantId,
                        SoLuong = 1
                    };
                    _context.ChiTietGioHangs.Add(newItem);
                }
                addedCount++;
            }

            await _context.SaveChangesAsync();

            var totalItemsInCart = await _context.ChiTietGioHangs
                .Where(c => c.MaGioHang == cart.MaGioHang)
                .SumAsync(c => c.SoLuong);

            int discountPercent = request.VariantIds.Count >= 3 ? 10 : (request.VariantIds.Count == 2 ? 5 : 0);

            return Json(new
            {
                success = true,
                message = $"Đã thêm thành công {addedCount} món trong bộ trang phục vào giỏ hàng! (Ưu đãi Combo: Giảm {discountPercent}%)",
                cartCount = totalItemsInCart,
                discountPercent = discountPercent
            });
        }

        /// <summary>
        /// POST: /api/tryon3d/add-outfit
        /// Thêm 1 hoặc nhiều biến thể trang phục đang mặc trên Ma-nơ-canh 3D vào giỏ hàng
        /// </summary>
        [HttpPost("/api/tryon3d/add-outfit")]
        public async Task<IActionResult> AddTryOn3DOutfit([FromBody] List<TryOn3DCartItemRequest>? items)
        {
            var username = HttpContext.Session.GetString("AdminUser");
            if (string.IsNullOrEmpty(username))
            {
                return Json(new
                {
                    success = false,
                    message = "Vui lòng đăng nhập để thêm trang phục 3D vào giỏ hàng.",
                    redirectUrl = Url.Action("Login", "Auth")
                });
            }

            var requested = (items ?? new List<TryOn3DCartItemRequest>())
                .Where(x => x != null && x.MaBienThe > 0)
                .GroupBy(x => x.MaBienThe)
                .ToDictionary(g => g.Key, g => g.Sum(x => Math.Max(1, x.SoLuong)));

            if (requested.Count == 0)
            {
                return Json(new { success = false, message = "Vui lòng chọn ít nhất 1 trang phục hợp lệ để thêm vào giỏ." });
            }

            var user = await _context.TaiKhoans
                .AsNoTracking()
                .Include(t => t.NguoiDung)
                .FirstOrDefaultAsync(t => t.TenDangNhap == username);

            if (user?.NguoiDung == null)
            {
                return Json(new { success = false, message = "Không tìm thấy thông tin tài khoản khách hàng." });
            }

            var variantIds = requested.Keys.ToList();
            var validVariantIds = (await _context.BienTheSanPhams
                .AsNoTracking()
                .Where(b => variantIds.Contains(b.MaBienThe))
                .Select(b => b.MaBienThe)
                .ToListAsync())
                .ToHashSet();

            if (validVariantIds.Count == 0)
            {
                return Json(new { success = false, message = "Không tìm thấy biến thể sản phẩm hợp lệ." });
            }

            var stockMap = await _context.KhoHangs
                .AsNoTracking()
                .Where(k => validVariantIds.Contains(k.MaBienThe))
                .GroupBy(k => k.MaBienThe)
                .Select(g => new { MaBienThe = g.Key, Total = g.Sum(x => x.SoLuongTon) })
                .ToDictionaryAsync(x => x.MaBienThe, x => x.Total);

            var cart = await _context.GioHangs
                .Include(g => g.ChiTietGioHangs)
                .FirstOrDefaultAsync(g => g.MaNguoiDung == user.NguoiDung.MaNguoiDung);

            if (cart == null)
            {
                cart = new GioHang
                {
                    MaNguoiDung = user.NguoiDung.MaNguoiDung,
                    NgayTao = DateTime.Now,
                    NgayCapNhat = DateTime.Now,
                    TrangThai = "Hoạt động",
                    ChiTietGioHangs = new List<ChiTietGioHang>()
                };
                _context.GioHangs.Add(cart);
                await _context.SaveChangesAsync();
            }

            int addedCount = 0;
            foreach (var (variantId, qty) in requested)
            {
                if (!validVariantIds.Contains(variantId)) continue;
                if (stockMap.TryGetValue(variantId, out var stock) && stock <= 0) continue;

                var existingItem = cart.ChiTietGioHangs?.FirstOrDefault(c => c.MaBienThe == variantId);
                if (existingItem != null)
                {
                    existingItem.SoLuong += qty;
                }
                else
                {
                    _context.ChiTietGioHangs.Add(new ChiTietGioHang
                    {
                        MaGioHang = cart.MaGioHang,
                        MaBienThe = variantId,
                        SoLuong = qty
                    });
                }
                addedCount++;
            }

            if (addedCount == 0)
            {
                return Json(new { success = false, message = "Các biến thể đã chọn hiện tạm hết hàng." });
            }

            cart.NgayCapNhat = DateTime.Now;
            cart.DaGuiNhacNho = false;
            await _context.SaveChangesAsync();

            var totalItemsInCart = await _context.ChiTietGioHangs
                .AsNoTracking()
                .Where(c => c.MaGioHang == cart.MaGioHang)
                .SumAsync(c => (int?)c.SoLuong) ?? 0;

            return Json(new
            {
                success = true,
                message = $"Đã thêm {addedCount} món từ Phòng thử đồ 3D vào giỏ hàng!",
                cartCount = totalItemsInCart
            });
        }

        [HttpGet("/api/tryon3d/catalog")]
        public async Task<IActionResult> GetTryOn3DCatalog()
        {
            var items = await _cache.GetOrCreateTryOn3DCatalogAsync(async () =>
            {
                var rawProducts = await _context.SanPhams
                    .AsNoTracking()
                    .Include(s => s.LoaiSanPham)
                    .Include(s => s.BienTheSanPhams)
                    .AsSplitQuery()
                    .Where(s => s.ChoPhepThu3D && (s.TrangThai == "Đang bán" || s.TrangThai == "DangBan"))
                    .OrderByDescending(s => s.IsNoiBat)
                    .ThenByDescending(s => s.MaSanPham)
                    .ToListAsync();

                // Chỉ giữ lại trang phục mặc được lên Ma-nơ-canh 3D (loại bỏ phụ kiện giày/ví/tất/đồ lót không có CustomGlbUrl)
                var products = rawProducts
                    .Where(p =>
                    {
                        if (!string.IsNullOrWhiteSpace(p.CustomGlbUrl)) return true;
                        var (allow, _, _, _, _, _) = TryOn3DSeedHelper.Classify(p.TenSanPham, p.LoaiSanPham?.TenLoaiSanPham, p.MoTa);
                        return allow;
                    })
                    .ToList();

                var productIds = products.Select(p => p.MaSanPham).ToList();
                var variantIds = products.SelectMany(p => p.BienTheSanPhams.Select(b => b.MaBienThe)).ToList();

                var stockMap = variantIds.Count > 0
                    ? await _context.KhoHangs
                        .AsNoTracking()
                        .Where(k => variantIds.Contains(k.MaBienThe))
                        .GroupBy(k => k.MaBienThe)
                        .Select(g => new { MaBienThe = g.Key, Total = g.Sum(x => x.SoLuongTon) })
                        .ToDictionaryAsync(x => x.MaBienThe, x => x.Total)
                    : new Dictionary<int, int>();

                var sizeCharts = productIds.Count > 0
                    ? await _context.GoiYKichCos
                        .AsNoTracking()
                        .Where(g => g.MaSanPham.HasValue && productIds.Contains(g.MaSanPham.Value))
                        .ToListAsync()
                    : new List<GoiYKichCo>();

                var sizeLookup = sizeCharts
                    .Where(g => g.MaSanPham.HasValue)
                    .GroupBy(g => g.MaSanPham!.Value)
                    .ToDictionary(g => g.Key, g => g.ToList());

                return products
                    .Select(p => BuildTryOn3DProductDto(p, stockMap, sizeLookup.GetValueOrDefault(p.MaSanPham)))
                    .ToList();
            });

            return Json(new { success = true, products = items });
        }

        [HttpGet("/api/tryon3d/product/{id:int}")]
        public async Task<IActionResult> GetTryOn3DProduct(int id)
        {
            var product = await _context.SanPhams
                .AsNoTracking()
                .Include(s => s.LoaiSanPham)
                .Include(s => s.BienTheSanPhams)
                .AsSplitQuery()
                .FirstOrDefaultAsync(s => s.MaSanPham == id);

            if (product == null)
            {
                return NotFound(new { success = false, message = "Không tìm thấy sản phẩm." });
            }

            var variantIds = product.BienTheSanPhams.Select(b => b.MaBienThe).ToList();
            var stockMap = variantIds.Count > 0
                ? await _context.KhoHangs
                    .AsNoTracking()
                    .Where(k => variantIds.Contains(k.MaBienThe))
                    .GroupBy(k => k.MaBienThe)
                    .Select(g => new { MaBienThe = g.Key, Total = g.Sum(x => x.SoLuongTon) })
                    .ToDictionaryAsync(x => x.MaBienThe, x => x.Total)
                : new Dictionary<int, int>();

            var sizeRows = await _context.GoiYKichCos
                .AsNoTracking()
                .Where(g => g.MaSanPham == id || (g.MaBienThe.HasValue && variantIds.Contains(g.MaBienThe.Value)))
                .ToListAsync();

            return Json(new { success = true, product = BuildTryOn3DProductDto(product, stockMap, sizeRows) });
        }

        /// <summary>
        /// POST: /api/tryon3d/ai-advisor
        /// Đánh giá mức độ phù hợp của sản phẩm đang thử 3D &amp; gợi ý sản phẩm thay thế tối ưu hơn dựa trên Hồ sơ CSDL của khách hàng.
        /// </summary>
        [HttpPost("/api/tryon3d/ai-advisor")]
        public async Task<IActionResult> EvaluateTryOn3DAdvisor([FromBody] TryOnAdvisorRequest? request)
        {
            if (request == null || request.MaSanPham <= 0)
            {
                return BadRequest(new { success = false, message = "Thiếu mã sản phẩm cần đánh giá." });
            }

            var username = HttpContext.Session.GetString("AdminUser");
            var sessionKey = HttpContext.Session.GetString("TryOn3DSessionKey")
                             ?? Request.Cookies["TryOn3DSessionKey"];

            var evaluation = await _advisorService.EvaluateAsync(
                request,
                username,
                sessionKey,
                HttpContext.RequestAborted);

            if (evaluation == null)
            {
                return NotFound(new { success = false, message = "Không tìm thấy sản phẩm để đánh giá." });
            }

            return Json(new
            {
                success = true,
                evaluation
            });
        }

        private static object BuildTryOn3DProductDto(SanPham p, Dictionary<int, int> stockMap, List<GoiYKichCo>? sizeRows)
        {
            var (allow, defSlot, defMesh, defFab, defFit, defStretch) = TryOn3DSeedHelper.Classify(p.TenSanPham, p.LoaiSanPham?.TenLoaiSanPham, p.MoTa);
            var slot = string.IsNullOrWhiteSpace(p.ViTriMac3D) ? (defSlot ?? "top") : p.ViTriMac3D;
            var mesh = string.IsNullOrWhiteSpace(p.MaPhoi3D) ? (defMesh ?? "Top_TShirt") : p.MaPhoi3D;
            var fabric = string.IsNullOrWhiteSpace(p.ChatLieuVai3D) ? defFab : p.ChatLieuVai3D;
            var fit = string.IsNullOrWhiteSpace(p.FormDang3D) ? defFit : p.FormDang3D;
            var stretch = p.DoCoGianVai > 0 ? p.DoCoGianVai : defStretch;

            var distinctSizes = (sizeRows ?? new List<GoiYKichCo>())
                .Where(g => !string.IsNullOrWhiteSpace(g.KichCoGoiY))
                .GroupBy(g => g.KichCoGoiY.Trim().ToUpperInvariant())
                .Select(g => g.First())
                .Select(g => new
                {
                    kichCo = g.KichCoGoiY,
                    rongVaiCm = g.RongVaiTrangPhucCm ?? 0m,
                    vongNgucCm = g.VongNgucTrangPhucCm ?? 0m,
                    vongEoCm = g.VongEoTrangPhucCm ?? 0m,
                    vongHongCm = g.VongHongTrangPhucCm ?? 0m,
                    chieuDaiCm = g.ChieuDaiTrangPhucCm ?? 0m
                })
                .Cast<object>()
                .ToList();

            if (distinctSizes.Count == 0)
            {
                var fallbackSizes = p.BienTheSanPhams.Any()
                    ? p.BienTheSanPhams.Select(b => b.KichCo).Where(k => !string.IsNullOrWhiteSpace(k)).Distinct().ToList()
                    : new List<string> { "S", "M", "L", "XL" };
                foreach (var sz in fallbackSizes)
                {
                    var m = TryOn3DSeedHelper.GetSizeMeasurements(sz, slot, fit);
                    distinctSizes.Add(new
                    {
                        kichCo = sz,
                        rongVaiCm = m.Shoulder,
                        vongNgucCm = m.Chest,
                        vongEoCm = m.Waist,
                        vongHongCm = m.Hip,
                        chieuDaiCm = m.Length
                    });
                }
            }

            return new
            {
                maSanPham = p.MaSanPham,
                tenSanPham = p.TenSanPham,
                gia = p.Gia,
                hinhAnh = string.IsNullOrWhiteSpace(p.HinhAnh) ? "/images/no-image.png" : p.HinhAnh.Trim(),
                loaiSanPham = p.LoaiSanPham?.TenLoaiSanPham ?? "Thời trang",
                gioiTinh = ResolveEffectiveProductGender(p, slot, mesh),
                chatLieu = p.ChatLieu ?? "",
                formDang = p.FormDang ?? "",
                kieuCoAo = p.KieuCoAo ?? "",
                choPhepThu3D = p.ChoPhepThu3D && allow,
                viTriMac3D = slot,
                maPhoi3D = mesh,
                chatLieuVai3D = fabric,
                formDang3D = fit,
                doCoGianVai = stretch,
                customGlbUrl = p.CustomGlbUrl,
                bienThes = p.BienTheSanPhams.Select(b => new
                {
                    maBienThe = b.MaBienThe,
                    mauSac = b.MauSac,
                    kichThuoc = b.KichCo,
                    hinhAnh = string.IsNullOrWhiteSpace(b.HinhAnh) ? null : b.HinhAnh.Trim(),
                    maMauHex = (string.IsNullOrWhiteSpace(b.MaMauHex) || b.MaMauHex == "#CBD5E1")
                        ? TryOn3DSeedHelper.ResolveHex(b.MauSac, p.TenSanPham)
                        : b.MaMauHex,
                    anhTextureVaiUrl = string.IsNullOrWhiteSpace(b.AnhTextureVaiUrl)
                        ? TryOn3DSeedHelper.ResolveDefaultFabricTexture(fabric, mesh, p.TenSanPham)
                        : b.AnhTextureVaiUrl,
                    gia = b.Gia > 0 ? b.Gia : p.Gia,
                    tonKho = stockMap.GetValueOrDefault(b.MaBienThe, 50)
                }).ToList(),
                bangKichCos = distinctSizes
            };
        }

        private static string NormalizeTargetAvatarGender(string? rawGender)
        {
            var norm = TryOn3DSeedHelper.NormalizeVi(rawGender);
            return norm is "nu" or "female" or "women" or "f" ? "Nữ" : "Nam";
        }

        private static string ResolveEffectiveProductGender(SanPham p, string? slot = null, string? mesh = null)
        {
            var effectiveSlot = (slot ?? p.ViTriMac3D ?? string.Empty).Trim().ToLowerInvariant();
            var effectiveMesh = (mesh ?? p.MaPhoi3D ?? string.Empty).Trim();
            var rawLower = $" {(p.TenSanPham ?? string.Empty).ToLowerInvariant()} {(p.LoaiSanPham?.TenLoaiSanPham ?? string.Empty).ToLowerInvariant()} ";
            var paddedRaw = $" {System.Text.RegularExpressions.Regex.Replace(rawLower, @"[^\p{L}\p{N}]+", " ").Trim()} ";

            if (effectiveSlot == "full_body"
                || effectiveMesh is "Full_Dress" or "Bottom_Skirt"
                || paddedRaw.Contains(" đầm ", StringComparison.Ordinal)
                || paddedRaw.Contains(" váy ", StringComparison.Ordinal)
                || paddedRaw.Contains(" chân váy ", StringComparison.Ordinal)
                || paddedRaw.Contains(" áo dài ", StringComparison.Ordinal)
                || paddedRaw.Contains(" dress ", StringComparison.Ordinal)
                || paddedRaw.Contains(" skirt ", StringComparison.Ordinal)
                || paddedRaw.Contains(" jumpsuit ", StringComparison.Ordinal))
            {
                return "Nữ";
            }

            bool hasUnisex = paddedRaw.Contains(" unisex ", StringComparison.Ordinal);
            bool hasMaleWord = paddedRaw.Contains(" nam ", StringComparison.Ordinal)
                || paddedRaw.Contains(" quý ông ", StringComparison.Ordinal)
                || paddedRaw.Contains(" men ", StringComparison.Ordinal)
                || paddedRaw.Contains(" male ", StringComparison.Ordinal);
            bool hasFemaleWord = paddedRaw.Contains(" nữ ", StringComparison.Ordinal)
                || paddedRaw.Contains(" phái đẹp ", StringComparison.Ordinal)
                || paddedRaw.Contains(" women ", StringComparison.Ordinal)
                || paddedRaw.Contains(" female ", StringComparison.Ordinal)
                || paddedRaw.Contains(" croptop ", StringComparison.Ordinal)
                || paddedRaw.Contains(" crop top ", StringComparison.Ordinal)
                || paddedRaw.Contains(" baby tee ", StringComparison.Ordinal)
                || paddedRaw.Contains(" hai dây ", StringComparison.Ordinal);

            if (hasUnisex || (hasMaleWord && hasFemaleWord)) return "Unisex";
            if (hasFemaleWord) return "Nữ";
            if (hasMaleWord) return "Nam";

            var rawField = TryOn3DSeedHelper.NormalizeVi(p.GioiTinh);
            if (rawField is "nam" or "male" or "men" or "m") return "Nam";
            if (rawField is "nu" or "female" or "women" or "f") return "Nữ";

            return "Unisex";
        }

        private static bool IsProductCompatibleWithAvatarGender(SanPham p, string targetAvatarGender)
        {
            var prodGender = ResolveEffectiveProductGender(p);
            if (targetAvatarGender == "Nam" && string.Equals(p.ViTriMac3D, "full_body", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            return prodGender == "Unisex" || string.Equals(prodGender, targetAvatarGender, StringComparison.OrdinalIgnoreCase);
        }
    }

    public class ComboAddToCartRequest
    {
        public List<int> VariantIds { get; set; } = new List<int>();
    }

    public class TryOn3DCartItemRequest
    {
        public int MaBienThe { get; set; }
        public int SoLuong { get; set; } = 1;
    }
}
