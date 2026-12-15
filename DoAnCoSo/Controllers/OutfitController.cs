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
    /// OutfitController: Quản lý tính năng Phối đồ Mix & Match (Outfit Builder / Mua theo Combo).
    /// Cho phép khách hàng tương tác kéo-chọn Áo + Quần + Phụ kiện trên cùng khung hiển thị trực quan,
    /// tự động tính chiết khấu combo (2 món giảm 5%, 3 món giảm 10%) và bấm "Mua trọn bộ" chỉ với 1 click.
    /// </summary>
    public class OutfitController : Controller
    {
        private readonly ApplicationDbContext _context;

        public OutfitController(ApplicationDbContext context)
        {
            _context = context;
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
            // 1. Tải danh sách Áo (Tops)
            var tops = await _context.SanPhams
                .AsNoTracking()
                .Include(s => s.LoaiSanPham).ThenInclude(l => l!.LoaiCha)
                .Include(s => s.BienTheSanPhams)
                .AsSplitQuery()
                .Where(s => (s.TrangThai == "Đang bán" || s.TrangThai == "DangBan") &&
                            (s.LoaiSanPham != null && (s.LoaiSanPham.TenLoaiSanPham.Contains("Áo") || (s.LoaiSanPham.LoaiCha != null && s.LoaiSanPham.LoaiCha.TenLoaiSanPham == "Áo"))))
                .OrderByDescending(s => s.IsNoiBat)
                .ThenByDescending(s => s.MaSanPham)
                .Take(24)
                .ToListAsync();

            // 2. Tải danh sách Quần mặc ngoài (loại trừ Đồ lót / Boxer)
            var bottoms = await _context.SanPhams
                .AsNoTracking()
                .Include(s => s.LoaiSanPham).ThenInclude(l => l!.LoaiCha)
                .Include(s => s.BienTheSanPhams)
                .AsSplitQuery()
                .Where(s => (s.TrangThai == "Đang bán" || s.TrangThai == "DangBan") &&
                            s.LoaiSanPham != null &&
                            !s.LoaiSanPham.TenLoaiSanPham.Contains("Lót") &&
                            !s.TenSanPham.Contains("Quần Lót") &&
                            !s.TenSanPham.Contains("Boxer") &&
                            (s.LoaiSanPham.TenLoaiSanPham.Contains("Quần") || (s.LoaiSanPham.LoaiCha != null && s.LoaiSanPham.LoaiCha.TenLoaiSanPham == "Quần")))
                .OrderByDescending(s => s.IsNoiBat)
                .ThenByDescending(s => s.MaSanPham)
                .Take(24)
                .ToListAsync();

            // 3. Tải danh sách Giày & Phụ kiện phối ngoài (loại trừ Đồ lót / Tất / Vớ)
            var accessories = await _context.SanPhams
                .AsNoTracking()
                .Include(s => s.LoaiSanPham).ThenInclude(l => l!.LoaiCha)
                .Include(s => s.BienTheSanPhams)
                .AsSplitQuery()
                .Where(s => (s.TrangThai == "Đang bán" || s.TrangThai == "DangBan") &&
                            s.LoaiSanPham != null &&
                            !s.LoaiSanPham.TenLoaiSanPham.Contains("Lót") &&
                            s.LoaiSanPham.TenLoaiSanPham != "Tất" &&
                            (s.LoaiSanPham.TenLoaiSanPham.Contains("Phụ Kiện") || s.LoaiSanPham.TenLoaiSanPham.Contains("Giày") || (s.LoaiSanPham.LoaiCha != null && (s.LoaiSanPham.LoaiCha.TenLoaiSanPham == "Phụ Kiện" || s.LoaiSanPham.LoaiCha.TenLoaiSanPham == "Giày"))))
                .OrderByDescending(s => s.MaSanPham)
                .Take(24)
                .ToListAsync();

            // Nếu danh mục phụ kiện chưa đủ, lấy thêm một số sản phẩm khác để dự phòng
            if (accessories.Count < 3)
            {
                var extra = await _context.SanPhams
                    .AsNoTracking()
                    .Include(s => s.LoaiSanPham)
                    .Include(s => s.BienTheSanPhams)
                    .AsSplitQuery()
                    .Where(s => (s.TrangThai == "Đang bán" || s.TrangThai == "DangBan") && !tops.Select(t => t.MaSanPham).Contains(s.MaSanPham) && !bottoms.Select(b => b.MaSanPham).Contains(s.MaSanPham))
                    .Take(6)
                    .ToListAsync();
                accessories.AddRange(extra);
            }

            // Chọn sản phẩm mặc định
            var defaultTop = tops.FirstOrDefault(t => t.MaSanPham == topId) ?? tops.FirstOrDefault();
            var defaultBottom = bottoms.FirstOrDefault(b => b.MaSanPham == bottomId) ?? bottoms.FirstOrDefault();
            var defaultAcc = accessories.FirstOrDefault(a => a.MaSanPham == accessoryId) ?? accessories.FirstOrDefault();

            // 4. Bộ phối người mẫu (Lookbook) — admin quản lý tại /BoPhoiNguoiMau, mặc định 5 bộ có sẵn
            var looks = (await LookbookLookService.GetAllAsync(_context)).Where(l => l.HienThi && !string.IsNullOrWhiteSpace(l.Image)).ToList();
            var lookProductIds = looks.SelectMany(l => new[] { l.TopId, l.BottomId, l.AccId })
                .Where(i => i.HasValue).Select(i => i!.Value).Distinct().ToList();
            var curatedProducts = await _context.SanPhams
                .AsNoTracking()
                .Include(s => s.LoaiSanPham)
                .Include(s => s.BienTheSanPhams)
                .AsSplitQuery()
                .Where(s => lookProductIds.Contains(s.MaSanPham))
                .ToDictionaryAsync(s => s.MaSanPham);

            SanPham? Pick(int? id) => id.HasValue && curatedProducts.TryGetValue(id.Value, out var sp) ? sp : null;
            var lookViews = looks.Select((l, i) => new LookbookLookView
            {
                Index = i,
                Code = (i + 1).ToString("00"),
                Look = l,
                Top = Pick(l.TopId) ?? (l.Id.StartsWith("def") ? tops.ElementAtOrDefault(i) : null),
                Bottom = Pick(l.BottomId) ?? (l.Id.StartsWith("def") ? bottoms.ElementAtOrDefault(i) : null),
                // Bộ mặc định (def..) chưa gán đủ sản phẩm: lấy tạm sản phẩm đang bán như trước đây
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

        [HttpGet("/api/tryon3d/catalog")]
        public async Task<IActionResult> GetTryOn3DCatalog()
        {
            var products = await _context.SanPhams
                .AsNoTracking()
                .Include(s => s.LoaiSanPham)
                .Include(s => s.BienTheSanPhams)
                .AsSplitQuery()
                .Where(s => s.ChoPhepThu3D && (s.TrangThai == "Đang bán" || s.TrangThai == "DangBan"))
                .OrderByDescending(s => s.IsNoiBat)
                .ThenByDescending(s => s.MaSanPham)
                .ToListAsync();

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

            var items = products.Select(p => BuildTryOn3DProductDto(p, stockMap, sizeLookup.GetValueOrDefault(p.MaSanPham))).ToList();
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
                gioiTinh = p.GioiTinh,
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
    }

    public class ComboAddToCartRequest
    {
        public List<int> VariantIds { get; set; } = new List<int>();
    }
}
