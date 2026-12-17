using System.IO;
using DoAnCoSo.Data;
using DoAnCoSo.Models;
using DoAnCoSo.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DoAnCoSo.Controllers
{
    /// <summary>
    /// SanPhamController: Quản lý hiển thị danh sách sản phẩm phía khách hàng.
    /// Cung cấp các bộ lọc tìm kiếm nâng cao (theo từ khóa, loại sản phẩm, khoảng giá, giới tính)
    /// và các tiêu chí sắp xếp linh hoạt (theo giá, bán chạy, mới nhất).
    /// </summary>
    public class SanPhamController : Controller
    {
        private readonly ApplicationDbContext _context;
        private readonly StorefrontCacheService _cache;

        // DI thông qua Constructor để dùng ApplicationDbContext và StorefrontCacheService
        public SanPhamController(ApplicationDbContext context, StorefrontCacheService cache)
        {
            _context = context;
            _cache = cache;
        }

        /// <summary>
        /// GET: /SanPham
        /// Hiển thị danh sách sản phẩm kèm theo bộ lọc tìm kiếm, sắp xếp và phân trang.
        /// </summary>
        /// <param name="tuKhoa">Từ khóa tìm kiếm theo tên sản phẩm</param>
        /// <param name="maLoai">Mã danh mục loại sản phẩm</param>
        /// <param name="giaMin">Giá tối thiểu</param>
        /// <param name="giaMax">Giá tối đa</param>
        /// <param name="sapXep">Tiêu chí sắp xếp (gia_tang, gia_giam, ten_az, ban_chay, moi_nhat)</param>
        /// <param name="gioiTinh">Bộ lọc giới tính (Nam, Nữ, Unisex)</param>
        public async Task<IActionResult> Index(
            string? tuKhoa, int? maLoai, decimal? giaMin, decimal? giaMax, string? sapXep, string? gioiTinh,
            List<string>? kichCo, List<string>? mauSac, List<string>? kieuCoAo, List<string>? chatLieu, List<string>? formDang,
            int page = 1, int pageSize = 24)
        {
            // 1. Tải danh sách Loại sản phẩm kèm phân cấp cha - con từ cache dùng chung
            var loaiSanPhams = await _cache.GetCategoryTreeAsync();
            ViewBag.LoaiSanPhams = loaiSanPhams;

            // 2. Lưu lại các giá trị lọc vào ViewBag để giữ nguyên trạng thái hiển thị trên Form khi tải lại trang
            ViewBag.TuKhoa = tuKhoa;
            ViewBag.MaLoai = maLoai;
            ViewBag.GiaMin = giaMin;
            ViewBag.GiaMax = giaMax;
            ViewBag.SapXep = sapXep;
            ViewBag.GioiTinh = gioiTinh;

            if (maLoai.HasValue)
            {
                ViewBag.CurrentCategory = loaiSanPhams.FirstOrDefault(x => x.MaLoaiSanPham == maLoai.Value);
            }

            // ViewBag arrays for new functional filters
            ViewBag.KichCo = kichCo ?? new List<string>();
            ViewBag.MauSac = mauSac ?? new List<string>();
            ViewBag.KieuCoAo = kieuCoAo ?? new List<string>();
            ViewBag.ChatLieu = chatLieu ?? new List<string>();
            ViewBag.FormDang = formDang ?? new List<string>();

            // 3. Khởi tạo truy vấn gốc: Chỉ lấy các sản phẩm có trạng thái "Đang bán" (DangBan)
            var query = _context.SanPhams
                .AsNoTracking()
                .Where(s => s.TrangThai == "Đang bán")
                .Include(s => s.LoaiSanPham)       // Nạp kèm thông tin Loại sản phẩm
                .Include(s => s.BienTheSanPhams)   // Nạp kèm danh sách biến thể (size, màu)
                .AsSplitQuery()
                .AsQueryable();                    // Chuyển về dạng truy vấn động để ghép thêm bộ lọc

            // 4. Lọc theo giới tính
            if (!string.IsNullOrWhiteSpace(gioiTinh))
            {
                if (gioiTinh == "Nam")
                    query = query.Where(s => s.GioiTinh == "Nam" || s.GioiTinh == "Unisex");
                else if (gioiTinh == "Nữ" || gioiTinh == "Nu")
                    query = query.Where(s => s.GioiTinh == "Nữ" || s.GioiTinh == "Nu" || s.GioiTinh == "Unisex");
                else
                    query = query.Where(s => s.GioiTinh == gioiTinh);
            }

            // 5. Lọc theo từ khóa tên sản phẩm
            if (!string.IsNullOrWhiteSpace(tuKhoa))
            {
                query = query.Where(s => s.TenSanPham.Contains(tuKhoa));
            }

            // 6. Lọc theo loại sản phẩm cụ thể (Tự động gom tất cả danh mục con và cháu của danh mục được chọn)
            if (maLoai.HasValue && maLoai > 0)
            {
                var targetCat = loaiSanPhams.FirstOrDefault(l => l.MaLoaiSanPham == maLoai.Value);
                if (targetCat != null)
                {
                    var allCatIds = new List<int> { targetCat.MaLoaiSanPham };
                    void CollectChildren(int parentId)
                    {
                        var directChildren = loaiSanPhams.Where(l => l.MaLoaiCha == parentId).Select(l => l.MaLoaiSanPham).ToList();
                        foreach (var cId in directChildren)
                        {
                            if (!allCatIds.Contains(cId))
                            {
                                allCatIds.Add(cId);
                                CollectChildren(cId);
                            }
                        }
                    }
                    CollectChildren(targetCat.MaLoaiSanPham);
                    query = query.Where(s => allCatIds.Contains(s.MaLoaiSanPham));
                }
                else
                {
                    query = query.Where(s => s.MaLoaiSanPham == maLoai.Value);
                }
            }

            // 7. Lọc theo khoảng giá
            if (giaMin.HasValue && giaMin > 0)
                query = query.Where(s => s.Gia >= giaMin.Value);
            if (giaMax.HasValue && giaMax > 0)
                query = query.Where(s => s.Gia <= giaMax.Value);

            // ==========================================
            // LỌC CHỨC NĂNG MỚI (NEW FUNCTIONAL FILTERS)
            // ==========================================
            
            // Lọc theo màu sắc (qua BienTheSanPham)
            if (mauSac != null && mauSac.Any())
            {
                query = query.Where(s => s.BienTheSanPhams!.Any(b => mauSac.Contains(b.MauSac)));
            }

            // Lọc theo kích cỡ (qua BienTheSanPham)
            if (kichCo != null && kichCo.Any())
            {
                query = query.Where(s => s.BienTheSanPhams!.Any(b => kichCo.Contains(b.KichCo)));
            }

            // Lọc theo Kiểu cổ áo (DB Column)
            if (kieuCoAo != null && kieuCoAo.Any())
            {
                query = query.Where(s => s.KieuCoAo != null && kieuCoAo.Contains(s.KieuCoAo));
            }

            // Lọc theo Chất liệu (DB Column)
            if (chatLieu != null && chatLieu.Any())
            {
                query = query.Where(s => s.ChatLieu != null && chatLieu.Contains(s.ChatLieu));
            }

            // Lọc theo Form dáng (DB Column)
            if (formDang != null && formDang.Any())
            {
                query = query.Where(s => s.FormDang != null && formDang.Contains(s.FormDang));
            }

            // 8. Áp dụng sắp xếp sản phẩm dựa trên tiêu chí người dùng chọn
            if (sapXep == "ban_chay")
                query = query.Where(s => s.IsBanChay);
            else if (sapXep == "online")
            {
                var hasOnlineHighlight = await query.AnyAsync(s => s.IsNoiBat || s.IsBanChay);
                if (hasOnlineHighlight)
                    query = query.Where(s => s.IsNoiBat || s.IsBanChay);
            }

            // Đếm tổng số sản phẩm thỏa bộ lọc để phân trang chuẩn trên DB
            pageSize = Math.Clamp(pageSize, 12, 60);
            int totalItems = await query.CountAsync();
            int totalPages = Math.Max(1, (int)Math.Ceiling(totalItems / (double)pageSize));
            page = Math.Clamp(page, 1, totalPages);

            query = sapXep switch
            {
                "gia_tang" => query.OrderBy(s => s.Gia), // Sắp xếp giá tăng dần
                "gia_giam" => query.OrderByDescending(s => s.Gia), // Sắp xếp giá giảm dần
                "ten_az" => query.OrderBy(s => s.TenSanPham), // Sắp xếp tên từ A đến Z
                "ban_chay" => query.OrderByDescending(s => s.BienTheSanPhams!
                    .SelectMany(bt => _context.ChiTietDonHangs.Where(ct => ct.MaBienThe == bt.MaBienThe))
                    .Sum(ct => ct.SoLuong)), // Sắp xếp theo tổng số lượng bán ra
                "online" => query.OrderByDescending(s => s.IsNoiBat).ThenByDescending(s => s.MaSanPham), // Sản phẩm độc quyền online nổi bật
                "moi_nhat" => query.OrderByDescending(s => s.MaSanPham), // Sản phẩm mới nhập lên đầu (ID lớn nhất)
                _ => query.OrderByDescending(s => s.MaSanPham) // Mặc định sắp xếp theo mã sản phẩm mới nhất
            };

            ViewBag.CurrentPage = page;
            ViewBag.TotalPages = totalPages;
            ViewBag.TotalItems = totalItems;
            ViewBag.PageSize = pageSize;

            // 9. Thực thi truy vấn CSDL theo trang và lấy danh sách kết quả bất đồng bộ
            var sanPhams = await query
                .Skip((page - 1) * pageSize)
                .Take(pageSize)
                .ToListAsync();
            ViewBag.ProductMetrics = await _cache.GetProductCardMetricsAsync(sanPhams);
            return View(sanPhams);
        }

        /// <summary>
        /// GET: /SanPham/Details/5 hoặc /SanPham/ChiTiet/5
        /// Hiển thị thông tin chi tiết của một sản phẩm cụ thể cùng các biến thể đi kèm (size, màu).
        /// </summary>
        /// <param name="id">Mã sản phẩm</param>
        [HttpGet]
        [Route("SanPham/Details/{id:int}")]
        [Route("SanPham/ChiTiet/{id:int}")]
        [Route("SanPhams/ChiTiet/{id:int}")]
        [Route("SanPhams/Details/{id:int}")]
        public async Task<IActionResult> Details(int? id)
        {
            if (id == null) return NotFound();

            // Truy vấn CSDL tìm sản phẩm theo ID, đồng thời nạp kèm các dữ liệu liên quan
            var sanPham = await _context.SanPhams
                .AsNoTracking()
                .Include(s => s.LoaiSanPham)
                    .ThenInclude(l => l!.LoaiCha)
                .Include(s => s.BienTheSanPhams)
                .AsSplitQuery()
                .FirstOrDefaultAsync(m => m.MaSanPham == id && m.TrangThai == "Đang bán");

            // Nếu không tìm thấy hoặc sản phẩm đã bị ngừng kinh doanh (không còn ở trạng thái Đang bán)
            if (sanPham == null) return NotFound();

            // Tải danh sách đánh giá của sản phẩm này kèm thông tin người dùng
            var danhGias = await _context.DanhGias
                .AsNoTracking()
                .Include(dg => dg.NguoiDung)
                .Where(dg => dg.MaSanPham == id.Value)
                .OrderByDescending(dg => dg.NgayTao)
                .ToListAsync();

            ViewBag.DanhGias = danhGias;
            ViewBag.TongSoDanhGia = danhGias.Count;
            ViewBag.DiemTrungBinh = danhGias.Any() ? Math.Round(danhGias.Average(dg => dg.DiemDanhGia), 1) : 0.0;

            // Lấy tên đăng nhập từ Session để tính toán size gợi ý dựa vào số đo trong profile
            var username = HttpContext.Session.GetString("AdminUser");
            string recommendedSize = "";
            double userHeight = 170;
            double userWeight = 60;
            string userGender = "Nam";

            if (!string.IsNullOrEmpty(username))
            {
                var user = await _context.NguoiDungs
                    .AsNoTracking()
                    .Include(u => u.TaiKhoan)
                    .FirstOrDefaultAsync(u => u.TaiKhoan != null && u.TaiKhoan.TenDangNhap == username);
                if (user != null)
                {
                    if (user.ChieuCao.HasValue && user.CanNang.HasValue)
                    {
                        recommendedSize = CalculateRecommendedSize(
                            user.ChieuCao.Value, 
                            user.CanNang.Value, 
                            user.GioiTinh ?? "Unisex",
                            sanPham.TenSanPham,
                            sanPham.LoaiSanPham?.TenLoaiSanPham ?? "",
                            sanPham.BienTheSanPhams?.Select(b => b.KichCo).ToList()
                        );
                    }
                    userHeight = user.ChieuCao ?? 170;
                    userWeight = user.CanNang ?? 60;
                    userGender = user.GioiTinh ?? "Nam";
                }
            }
            ViewBag.RecommendedSize = recommendedSize;
            ViewBag.UserHeight = userHeight;
            ViewBag.UserWeight = userWeight;
            ViewBag.UserGender = userGender;

            // 4. Gợi ý phối Combo theo đúng danh mục con, phong cách & tồn kho (loại trừ đồ lót/tất/cà vạt lệch tông)
            var candidatePool = await _context.SanPhams
                .AsNoTracking()
                .Include(s => s.BienTheSanPhams)
                .Include(s => s.LoaiSanPham)
                    .ThenInclude(l => l!.LoaiCha)
                .AsSplitQuery()
                .Where(s => s.MaSanPham != id.Value && (s.TrangThai == "Đang bán" || s.TrangThai == "DangBan"))
                .ToListAsync();

            var inStockProductIds = (await _context.KhoHangs
                .AsNoTracking()
                .Where(k => k.SoLuongTon > 0)
                .Select(k => k.BienTheSanPham!.MaSanPham)
                .Distinct()
                .ToListAsync())
                .ToHashSet();

            var currentCategory = ClassifyOutfitCategory(
                sanPham.TenSanPham,
                sanPham.LoaiSanPham?.TenLoaiSanPham,
                sanPham.LoaiSanPham?.LoaiCha?.TenLoaiSanPham);
            var currentSlot = MapCategoryToSlot(currentCategory);
            var currentStyle = DetectStyleProfile(
                sanPham.TenSanPham,
                sanPham.LoaiSanPham?.TenLoaiSanPham,
                sanPham.FormDang);
            bool isCurrentUnderwear = currentCategory == "underwear";
            bool isCurrentSocks = currentCategory == "socks";
            bool isCurrentFormalFriendly = currentCategory is "shirt" or "blazer" or "dress_pants" or "dress_shoe" or "loafer" or "tie" or "belt";

            int GenderRank(string? candidateGender)
            {
                if (string.IsNullOrWhiteSpace(sanPham.GioiTinh) ||
                    sanPham.GioiTinh.Equals("Unisex", StringComparison.OrdinalIgnoreCase))
                {
                    return 0;
                }
                if (string.Equals(candidateGender, sanPham.GioiTinh, StringComparison.OrdinalIgnoreCase)) return 0;
                if (string.Equals(candidateGender, "Unisex", StringComparison.OrdinalIgnoreCase)) return 1;
                return 2;
            }

            var comboPlan = GetComboPairingPlan(currentCategory);

            var slottedCandidates = candidatePool
                .Select(p =>
                {
                    var cat = ClassifyOutfitCategory(p.TenSanPham, p.LoaiSanPham?.TenLoaiSanPham, p.LoaiSanPham?.LoaiCha?.TenLoaiSanPham);
                    var hasVariants = p.BienTheSanPhams != null && p.BienTheSanPhams.Any();
                    return new
                    {
                        Product = p,
                        Category = cat,
                        Slot = MapCategoryToSlot(cat),
                        Style = DetectStyleProfile(p.TenSanPham, p.LoaiSanPham?.TenLoaiSanPham, p.FormDang),
                        GenderScore = GenderRank(p.GioiTinh),
                        HasVariants = hasVariants,
                        InStock = hasVariants && inStockProductIds.Contains(p.MaSanPham),
                        HasNeutralTone = HasNeutralColorHint(p.TenSanPham, p.BienTheSanPhams)
                    };
                })
                .ToList();

            var crossSellProducts = new List<SanPham>();
            var comboSlotLabels = new Dictionary<int, string>();
            var pickedComboIds = new HashSet<int>();
            var pickedCategories = new HashSet<string> { currentCategory };

            for (int slotIdx = 0; slotIdx < comboPlan.Length; slotIdx++)
            {
                var (slotLabel, preferredCategories) = comboPlan[slotIdx];
                var best = slottedCandidates
                    .Where(c => !pickedComboIds.Contains(c.Product.MaSanPham))
                    .Select(c => new
                    {
                        Item = c,
                        CatPriority = Array.IndexOf(preferredCategories, c.Category)
                    })
                    .Where(x => x.CatPriority >= 0)
                    .OrderBy(x => x.Item.InStock ? 0 : (x.Item.HasVariants ? 1 : 2))
                    .ThenBy(x => x.Item.GenderScore)
                    .ThenBy(x => x.CatPriority)
                    .ThenBy(x => ComputeStyleDistance(currentStyle, x.Item.Style))
                    .ThenBy(x => x.Item.HasNeutralTone ? 0 : 1)
                    .ThenBy(x => ComputeStableShuffleKey(sanPham.MaSanPham, x.Item.Product.MaSanPham, slotIdx))
                    .Select(x => x.Item)
                    .FirstOrDefault();

                if (best != null)
                {
                    crossSellProducts.Add(best.Product);
                    comboSlotLabels[best.Product.MaSanPham] = slotLabel ?? GetCategoryDisplayLabel(best.Category);
                    pickedComboIds.Add(best.Product.MaSanPham);
                    pickedCategories.Add(best.Category);
                }
            }

            if (crossSellProducts.Count < 3)
            {
                var fillers = slottedCandidates
                    .Where(c => !pickedComboIds.Contains(c.Product.MaSanPham)
                                && !pickedCategories.Contains(c.Category)
                                && c.Product.MaLoaiSanPham != sanPham.MaLoaiSanPham
                                && (isCurrentUnderwear || c.Category != "underwear")
                                && (isCurrentUnderwear || isCurrentSocks || c.Category != "socks")
                                && (isCurrentFormalFriendly || c.Category != "tie"))
                    .OrderBy(c => c.InStock ? 0 : (c.HasVariants ? 1 : 2))
                    .ThenBy(c => c.GenderScore)
                    .ThenBy(c => c.Slot == currentSlot ? 1 : 0)
                    .ThenBy(c => ComputeStyleDistance(currentStyle, c.Style))
                    .ThenBy(c => ComputeStableShuffleKey(sanPham.MaSanPham, c.Product.MaSanPham, 9))
                    .Take(3 - crossSellProducts.Count);

                foreach (var filler in fillers)
                {
                    crossSellProducts.Add(filler.Product);
                    comboSlotLabels[filler.Product.MaSanPham] = GetCategoryDisplayLabel(filler.Category);
                    pickedComboIds.Add(filler.Product.MaSanPham);
                    pickedCategories.Add(filler.Category);
                }
            }

            var currentParentCatId = sanPham.LoaiSanPham?.MaLoaiCha;
            var similarProducts = slottedCandidates
                .Where(c => !pickedComboIds.Contains(c.Product.MaSanPham)
                            && (isCurrentUnderwear || c.Category != "underwear"))
                .Select(c => new
                {
                    c.Product,
                    c.GenderScore,
                    Tier = c.Product.MaLoaiSanPham == sanPham.MaLoaiSanPham ? 0
                         : c.Category == currentCategory ? 1
                         : (currentParentCatId.HasValue && (c.Product.LoaiSanPham?.MaLoaiCha == currentParentCatId || c.Product.MaLoaiSanPham == currentParentCatId)) ? 2
                         : c.Slot == currentSlot ? 3
                         : 4
                })
                .OrderBy(x => x.Tier)
                .ThenBy(x => x.GenderScore)
                .ThenBy(x => x.Product.IsNoiBat ? 0 : 1)
                .ThenBy(x => Math.Abs(x.Product.Gia - sanPham.Gia))
                .ThenByDescending(x => x.Product.MaSanPham)
                .Take(8)
                .Select(x => x.Product)
                .ToList();

            // 5. Thống kê độ vừa vặn thực tế (Fit Feedback)
            int fitReviewsCount = danhGias.Count(dg => !string.IsNullOrEmpty(dg.DoVuaVan));
            int tightCount = danhGias.Count(dg => dg.DoVuaVan != null && (dg.DoVuaVan.ToLower().Contains("chật")));
            int trueCount = danhGias.Count(dg => dg.DoVuaVan != null && (dg.DoVuaVan.ToLower().Contains("vừa")));
            int looseCount = danhGias.Count(dg => dg.DoVuaVan != null && (dg.DoVuaVan.ToLower().Contains("rộng")));

            ViewBag.FitReviewsCount = fitReviewsCount;
            ViewBag.FitTightPercent = fitReviewsCount > 0 ? (int)Math.Round((double)tightCount / fitReviewsCount * 100) : 10;
            ViewBag.FitTruePercent = fitReviewsCount > 0 ? (int)Math.Round((double)trueCount / fitReviewsCount * 100) : 80;
            ViewBag.FitLoosePercent = fitReviewsCount > 0 ? (int)Math.Round((double)looseCount / fitReviewsCount * 100) : 10;

            // 6. Tải số lượng tồn kho của từng biến thể (bao gồm cả biến thể gợi ý combo)
            var variantIds = (sanPham.BienTheSanPhams?.Select(b => b.MaBienThe) ?? Enumerable.Empty<int>())
                .Concat(crossSellProducts.SelectMany(p => p.BienTheSanPhams?.Select(b => b.MaBienThe) ?? Enumerable.Empty<int>()))
                .Distinct()
                .ToList();
            var stockMap = variantIds.Count > 0
                ? await _context.KhoHangs
                    .AsNoTracking()
                    .Where(k => variantIds.Contains(k.MaBienThe))
                    .GroupBy(k => k.MaBienThe)
                    .Select(g => new { MaBienThe = g.Key, Total = g.Sum(x => x.SoLuongTon) })
                    .ToDictionaryAsync(x => x.MaBienThe, x => x.Total)
                : new Dictionary<int, int>();
            ViewBag.StockMap = stockMap;

            ViewBag.CrossSellProducts = crossSellProducts;
            ViewBag.ComboSlotLabels = comboSlotLabels;
            ViewBag.CurrentSlotLabel = GetOutfitSlotLabel(currentSlot);
            ViewBag.SimilarProducts = similarProducts;
            ViewBag.RecommendationMetrics = await _cache.GetProductCardMetricsAsync(
                crossSellProducts.Concat(similarProducts));

            return View(sanPham);
        }

        private static string ClassifyOutfitCategory(string? productName, string? categoryName, string? parentCategoryName)
        {
            var cat = (categoryName ?? string.Empty).Trim().ToLowerInvariant();
            var parent = (parentCategoryName ?? string.Empty).Trim().ToLowerInvariant();
            var name = (productName ?? string.Empty).Trim().ToLowerInvariant();
            var catScope = $"{cat} {parent}";
            var paddedName = $" {name} ";
            var paddedCat = $" {cat} ";

            // 1. Ưu tiên nhận diện đồ lót & tất/vớ trước để không bao giờ bị xếp nhầm vào quần mặc ngoài
            if (catScope.Contains("đồ lót") || catScope.Contains("nội y") ||
                name.Contains("quần lót") || name.Contains("áo lót") || name.Contains("đồ lót") ||
                name.Contains("boxer") || name.Contains("brief") || name.Contains("trunk") ||
                name.Contains("sịp") || name.Contains("underwear"))
            {
                return "underwear";
            }

            bool isApparelCategory = catScope.Contains("áo") || catScope.Contains("quần") || catScope.Contains("đầm") || catScope.Contains("váy");

            if (cat is "tất" or "vớ" or "tất / vớ" or "vớ / tất" ||
                paddedCat.Contains(" tất ") || paddedCat.Contains(" vớ ") ||
                (!isApparelCategory && (paddedName.Contains(" vớ ") || paddedName.Contains(" tất ") ||
                name.StartsWith("combo 3 vớ") || name.StartsWith("combo 3 tất") || name.Contains("sock"))))
            {
                return "socks";
            }

            // 2. Giày dép theo dòng cụ thể
            bool isFootwear = catScope.Contains("giày") || catScope.Contains("dép") || catScope.Contains("sandal") ||
                              (!isApparelCategory && (name.Contains("giày") || name.Contains("dép") || name.Contains("sandal") ||
                              name.Contains("sneaker") || name.Contains("loafer") || name.Contains("boot") ||
                              name.Contains("oxford") || name.Contains("derby") || name.Contains("slipper") ||
                              name.Contains("slide")));
            if (isFootwear)
            {
                if (cat.Contains("sandal") || cat.Contains("dép") || name.Contains("dép") || name.Contains("sandal") || name.Contains("slide") || name.Contains("slipper") || name.Contains("guốc"))
                    return "sandal";
                if (cat.Contains("giày tây") || name.Contains("giày tây") || name.Contains("derby") || name.Contains("oxford") || name.Contains("brogue") || name.Contains("monk strap"))
                    return "dress_shoe";
                if (cat.Contains("lười") || name.Contains("loafer") || name.Contains("giày lười") || name.Contains("moccasin"))
                    return "loafer";
                if (cat.Contains("boot") || name.Contains("boot") || name.Contains("chelsea"))
                    return "boots";
                return "sneaker";
            }

            // 3. Phụ kiện thời trang cụ thể (tránh bắt nhầm "túi ngực", "túi hộp", "có mũ", "kèm thắt lưng" trên áo/quần)
            if (cat.Contains("cà vạt") || (!isApparelCategory && (name.Contains("cà vạt") || name.Contains("caravat") || name.Contains("necktie"))))
                return "tie";
            if (cat.Contains("dây lưng") || cat.Contains("thắt lưng") || (!isApparelCategory && (name.Contains("dây lưng") || name.Contains("thắt lưng") || name.Contains("dây nịt") || name.Contains("belt"))))
                return "belt";
            if (cat.Contains("ví") || (!isApparelCategory && (name.Contains("ví da") || name.Contains("ví nam") || name.Contains("ví nữ") || name.Contains("ví đứng") || name.Contains("ví ngang") || name.Contains("wallet"))))
                return "wallet";
            if (catScope.Contains("phụ kiện") || (!isApparelCategory && (paddedName.Contains(" túi ") || name.Contains("balo") || name.Contains("kính mát") || name.Contains("đồng hồ") || paddedName.Contains(" nón ") || paddedName.Contains(" mũ "))))
                return "accessory";

            // 4. Đầm / váy
            if (cat.Contains("đầm") || cat.Contains("váy") || name.Contains("váy đầm") || name.Contains("váy liền") || name.Contains("chân váy") || name.Contains("jumpsuit") || name.Contains("dress") || name.Contains("skirt"))
                return "dress";

            // 5. Quần mặc ngoài (kiểm tra danh mục Quần trước)
            bool isBottom = catScope.Contains("quần") || name.StartsWith("quần ") ||
                            cat.Contains("jean") || cat.Contains("khaki") || cat.Contains("kaki") || cat.Contains("short");
            if (isBottom && !catScope.Contains("áo"))
            {
                if (cat.Contains("short") || name.Contains("short") || name.Contains("bermuda") || name.Contains("quần đùi") || name.Contains("quần ngố"))
                    return "shorts";
                if (cat.Contains("quần nỉ") || name.Contains("quần nỉ") || name.Contains("jogger") || name.Contains("lưng thun"))
                    return "sweatpants";
                if (cat.Contains("quần tây") || name.Contains("quần tây") || name.Contains("quần âu") || name.Contains("trouser"))
                    return "dress_pants";
                if (cat.Contains("khaki") || cat.Contains("kaki") || name.Contains("khaki") || name.Contains("kaki") || name.Contains("chino"))
                    return "khaki";
                return "jeans";
            }

            // 6. Áo theo phom/dòng
            if (cat.Contains("blazer") || cat.Contains("vest") || name.Contains("blazer") || name.Contains("vest") || name.Contains("suit"))
                return "blazer";
            if (cat.Contains("jacket") || cat.Contains("khoác") || name.Contains("jacket") || name.Contains("áo khoác") || name.Contains("bomber") || name.Contains("cardigan") || name.Contains("parka") || name.Contains("coat"))
                return "jacket";
            if (cat.Contains("sơ mi") || name.Contains("sơ mi") || (name.Contains("shirt") && !name.Contains("t-shirt") && !name.Contains("tshirt") && !name.Contains("sweatshirt")))
                return "shirt";
            if (cat.Contains("polo") || name.Contains("polo"))
                return "polo";
            if (cat.Contains("áo nỉ") || cat.Contains("len") || name.Contains("hoodie") || name.Contains("sweater") || name.Contains("áo nỉ") || name.Contains("áo len") || name.Contains("sweatshirt") || name.Contains("fleece"))
                return "sweater";
            if (catScope.Contains("áo") || name.Contains("áo thun") || name.Contains("t-shirt") || name.Contains("tshirt") || paddedName.Contains(" tee "))
                return "tshirt";

            return "accessory";
        }

        private static string MapCategoryToSlot(string category) => category switch
        {
            "tshirt" or "polo" or "shirt" or "jacket" or "blazer" or "sweater" => "top",
            "jeans" or "dress_pants" or "khaki" or "shorts" or "sweatpants" or "dress" => "bottom",
            "sneaker" or "dress_shoe" or "loafer" or "boots" or "sandal" => "footwear",
            "underwear" => "underwear",
            _ => "accessory"
        };

        private static (string? Label, string[] Categories)[] GetComboPairingPlan(string currentCategory) => currentCategory switch
        {
            "tshirt" => new (string?, string[])[]
            {
                ("Quần", new[] { "jeans", "shorts", "khaki", "sweatpants" }),
                ("Giày dép", new[] { "sneaker", "sandal", "loafer" }),
                (null, new[] { "belt", "wallet", "accessory" })
            },
            "polo" => new (string?, string[])[]
            {
                ("Quần", new[] { "khaki", "jeans", "dress_pants", "shorts" }),
                ("Giày dép", new[] { "loafer", "sneaker", "dress_shoe" }),
                (null, new[] { "belt", "wallet", "accessory" })
            },
            "shirt" => new (string?, string[])[]
            {
                ("Quần", new[] { "dress_pants", "khaki", "jeans" }),
                ("Giày dép", new[] { "dress_shoe", "loafer", "sneaker" }),
                (null, new[] { "belt", "tie", "wallet" })
            },
            "blazer" => new (string?, string[])[]
            {
                ("Áo trong", new[] { "shirt", "polo", "tshirt" }),
                ("Quần", new[] { "dress_pants", "khaki" }),
                ("Giày dép", new[] { "dress_shoe", "loafer" })
            },
            "jacket" => new (string?, string[])[]
            {
                ("Áo trong", new[] { "tshirt", "sweater", "polo", "shirt" }),
                ("Quần", new[] { "jeans", "khaki", "sweatpants" }),
                ("Giày dép", new[] { "sneaker", "boots", "loafer" })
            },
            "sweater" => new (string?, string[])[]
            {
                ("Quần", new[] { "sweatpants", "jeans", "shorts", "khaki" }),
                ("Giày dép", new[] { "sneaker", "boots" }),
                (null, new[] { "wallet", "belt", "accessory" })
            },
            "jeans" => new (string?, string[])[]
            {
                ("Áo", new[] { "tshirt", "polo", "jacket", "sweater", "shirt" }),
                ("Giày dép", new[] { "sneaker", "boots", "loafer" }),
                (null, new[] { "belt", "wallet", "accessory" })
            },
            "dress_pants" => new (string?, string[])[]
            {
                ("Áo", new[] { "shirt", "blazer", "polo" }),
                ("Giày dép", new[] { "dress_shoe", "loafer" }),
                (null, new[] { "belt", "tie", "wallet" })
            },
            "khaki" => new (string?, string[])[]
            {
                ("Áo", new[] { "polo", "shirt", "tshirt", "jacket" }),
                ("Giày dép", new[] { "loafer", "sneaker", "dress_shoe" }),
                (null, new[] { "belt", "wallet", "accessory" })
            },
            "shorts" => new (string?, string[])[]
            {
                ("Áo", new[] { "tshirt", "polo", "sweater" }),
                ("Giày dép", new[] { "sneaker", "sandal", "loafer" }),
                (null, new[] { "wallet", "accessory", "belt" })
            },
            "sweatpants" => new (string?, string[])[]
            {
                ("Áo", new[] { "sweater", "tshirt", "jacket" }),
                ("Giày dép", new[] { "sneaker", "sandal" }),
                (null, new[] { "wallet", "accessory" })
            },
            "dress" => new (string?, string[])[]
            {
                ("Áo khoác", new[] { "blazer", "jacket" }),
                ("Giày dép", new[] { "sandal", "loafer", "sneaker" }),
                (null, new[] { "wallet", "belt", "accessory" })
            },
            "sneaker" => new (string?, string[])[]
            {
                ("Áo", new[] { "tshirt", "sweater", "jacket", "polo" }),
                ("Quần", new[] { "jeans", "shorts", "sweatpants", "khaki" }),
                (null, new[] { "jacket", "sweater", "belt", "wallet" })
            },
            "dress_shoe" => new (string?, string[])[]
            {
                ("Áo", new[] { "shirt", "blazer", "polo" }),
                ("Quần", new[] { "dress_pants", "khaki" }),
                (null, new[] { "belt", "tie", "wallet" })
            },
            "loafer" => new (string?, string[])[]
            {
                ("Áo", new[] { "polo", "shirt", "blazer" }),
                ("Quần", new[] { "khaki", "dress_pants", "jeans" }),
                (null, new[] { "belt", "wallet", "tie" })
            },
            "boots" => new (string?, string[])[]
            {
                ("Áo", new[] { "jacket", "sweater", "shirt", "tshirt" }),
                ("Quần", new[] { "jeans", "khaki" }),
                (null, new[] { "belt", "wallet", "accessory" })
            },
            "sandal" => new (string?, string[])[]
            {
                ("Áo", new[] { "tshirt", "polo" }),
                ("Quần", new[] { "shorts", "jeans", "khaki" }),
                (null, new[] { "wallet", "accessory" })
            },
            "belt" => new (string?, string[])[]
            {
                ("Quần", new[] { "khaki", "dress_pants", "jeans" }),
                ("Áo", new[] { "shirt", "polo", "blazer" }),
                ("Giày dép", new[] { "dress_shoe", "loafer", "sneaker" })
            },
            "tie" => new (string?, string[])[]
            {
                ("Áo", new[] { "shirt", "blazer" }),
                ("Quần", new[] { "dress_pants" }),
                ("Giày dép", new[] { "dress_shoe", "loafer" })
            },
            "underwear" => new (string?, string[])[]
            {
                ("Tất / vớ", new[] { "socks" }),
                ("Áo mặc nhà", new[] { "tshirt", "sweater" }),
                ("Quần mặc nhà", new[] { "shorts", "sweatpants" })
            },
            "socks" => new (string?, string[])[]
            {
                ("Giày dép", new[] { "sneaker", "dress_shoe", "boots" }),
                ("Quần", new[] { "shorts", "jeans", "sweatpants" }),
                ("Áo", new[] { "tshirt", "sweater", "polo" })
            },
            _ => new (string?, string[])[]
            {
                ("Áo", new[] { "polo", "shirt", "tshirt" }),
                ("Quần", new[] { "khaki", "jeans", "dress_pants" }),
                (null, new[] { "belt", "loafer", "sneaker" })
            }
        };

        // 0 = streetwear / rộng thoải mái, 1 = casual hằng ngày, 2 = smart-casual, 3 = formal / công sở
        private static int DetectStyleProfile(string? productName, string? categoryName, string? formDang)
        {
            var text = $"{categoryName} {productName} {formDang}".ToLowerInvariant();
            if (text.Contains("blazer") || text.Contains("vest") || text.Contains("cà vạt") ||
                text.Contains("giày tây") || text.Contains("derby") || text.Contains("oxford") ||
                text.Contains("quần tây") || text.Contains("công sở"))
            {
                return 3;
            }
            if (text.Contains("oversize") || text.Contains("siêu rộng") || text.Contains("baggy") ||
                text.Contains("boxy") || text.Contains("hoodie") || text.Contains("teelab") ||
                text.Contains("streetwear") || text.Contains("jordan") || text.Contains("jogger") ||
                text.Contains("quần nỉ"))
            {
                return 0;
            }
            if (text.Contains("sơ mi") || text.Contains("polo") || text.Contains("khaki") ||
                text.Contains("kaki") || text.Contains("loafer") || text.Contains("giày lười") ||
                text.Contains("slim") || text.Contains("form ôm"))
            {
                return 2;
            }
            return 1;
        }

        private static int ComputeStyleDistance(int sourceStyle, int candidateStyle) => Math.Abs(sourceStyle - candidateStyle);

        private static bool HasNeutralColorHint(string? productName, ICollection<BienTheSanPham>? variants)
        {
            var raw = productName ?? string.Empty;
            if (variants != null && variants.Count > 0)
            {
                raw += " " + string.Join(' ', variants.Select(v => v.MauSac));
            }
            var text = raw.ToLowerInvariant();
            return text.Contains("đen") || text.Contains("black") ||
                   text.Contains("trắng") || text.Contains("white") ||
                   text.Contains("xám") || text.Contains("ghi") || text.Contains("grey") || text.Contains("gray") ||
                   text.Contains("be") || text.Contains("kem") || text.Contains("nâu") || text.Contains("brown") ||
                   text.Contains("navy") || text.Contains("xanh jean") || text.Contains("denim");
        }

        private static uint ComputeStableShuffleKey(int sourceId, int candidateId, int slotIdx)
        {
            unchecked
            {
                uint h = (uint)(sourceId * 73856093 ^ candidateId * 19349663 ^ (slotIdx + 1) * 83492791);
                h ^= h >> 13;
                h *= 1274126177u;
                return h ^ (h >> 16);
            }
        }

        private static string GetCategoryDisplayLabel(string category) => category switch
        {
            "tshirt" or "polo" or "shirt" or "sweater" => "Áo",
            "jacket" or "blazer" => "Áo khoác",
            "jeans" or "dress_pants" or "khaki" or "shorts" or "sweatpants" => "Quần",
            "dress" => "Váy / đầm",
            "sneaker" or "dress_shoe" or "loafer" or "boots" or "sandal" => "Giày dép",
            "belt" => "Dây lưng",
            "tie" => "Cà vạt",
            "wallet" => "Ví da",
            "socks" => "Tất / vớ",
            "underwear" => "Đồ lót",
            _ => "Phụ kiện"
        };

        private static string GetOutfitSlotLabel(string slot) => slot switch
        {
            "top" => "Áo",
            "bottom" => "Quần",
            "footwear" => "Giày dép",
            "underwear" => "Đồ lót",
            _ => "Phụ kiện"
        };

        /// <summary>
        /// POST: /SanPham/DangKyBaoCoHang
        /// Đăng ký nhận tin khi biến thể hết hàng được nhập thêm hàng lại (Back-in-Stock Alert)
        /// </summary>
        [HttpPost]
        public async Task<IActionResult> DangKyBaoCoHang(int maSanPham, int? maBienThe, string lienHe, string? size, string? mauSac)
        {
            if (string.IsNullOrWhiteSpace(lienHe))
            {
                return Json(new { success = false, message = "Vui lòng nhập Email hoặc Số điện thoại để nhận thông báo." });
            }

            try
            {
                var subscription = new ThongBaoHetHang
                {
                    MaSanPham = maSanPham,
                    MaBienThe = maBienThe,
                    LienHe = lienHe.Trim(),
                    Size = size?.Trim(),
                    MauSac = mauSac?.Trim(),
                    NgayDangKy = DateTime.Now,
                    DaThongBao = false
                };

                _context.ThongBaoHetHangs.Add(subscription);
                await _context.SaveChangesAsync();

                return Json(new
                {
                    success = true,
                    message = "Đăng ký thành công! Hệ thống sẽ tự động gửi thông báo đến bạn ngay khi sản phẩm này có hàng lại."
                });
            }
            catch (Exception ex)
            {
                return Json(new { success = false, message = "Có lỗi xảy ra: " + ex.Message });
            }
        }

        /// <summary>
        /// POST: /SanPham/GuiDanhGia
        /// Khách hàng gửi đánh giá kèm ảnh thực tế & chỉ số form dáng (Fit Feedback)
        /// </summary>
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> GuiDanhGia(
            int maSanPham,
            int diemDanhGia,
            string? noiDung,
            double? chieuCao,
            double? canNang,
            string? sizeDaMua,
            string? doVuaVan,
            IFormFile? hinhAnhFile)
        {
            var username = HttpContext.Session.GetString("AdminUser");
            if (string.IsNullOrEmpty(username))
            {
                TempData["ReviewError"] = "Vui lòng đăng nhập để gửi đánh giá sản phẩm.";
                return RedirectToAction(nameof(Details), new { id = maSanPham });
            }

            var user = await _context.TaiKhoans
                .Include(t => t.NguoiDung)
                .FirstOrDefaultAsync(t => t.TenDangNhap == username);

            if (user?.NguoiDung == null)
            {
                TempData["ReviewError"] = "Không tìm thấy thông tin tài khoản người dùng.";
                return RedirectToAction(nameof(Details), new { id = maSanPham });
            }

            if (diemDanhGia < 1 || diemDanhGia > 5)
            {
                diemDanhGia = 5;
            }

            string? uploadedImagePath = null;
            if (hinhAnhFile != null && hinhAnhFile.Length > 0)
            {
                try
                {
                    var uploadsDir = Path.Combine(Directory.GetCurrentDirectory(), "wwwroot", "images", "reviews");
                    if (!Directory.Exists(uploadsDir)) Directory.CreateDirectory(uploadsDir);

                    var ext = Path.GetExtension(hinhAnhFile.FileName);
                    var fileName = $"review_{Guid.NewGuid():N}{ext}";
                    var fullPath = Path.Combine(uploadsDir, fileName);

                    using (var stream = new FileStream(fullPath, FileMode.Create))
                    {
                        await hinhAnhFile.CopyToAsync(stream);
                    }

                    uploadedImagePath = $"/images/reviews/{fileName}";
                }
                catch (Exception ex)
                {
                    Console.WriteLine("Upload review image error: " + ex.Message);
                }
            }

            var danhGia = new DanhGia
            {
                MaSanPham = maSanPham,
                MaNguoiDung = user.NguoiDung.MaNguoiDung,
                DiemDanhGia = diemDanhGia,
                NoiDung = !string.IsNullOrWhiteSpace(noiDung) ? noiDung.Trim() : "Sản phẩm đẹp, chất lượng tốt!",
                NgayTao = DateTime.Now,
                ChieuCao = chieuCao,
                CanNang = canNang,
                SizeDaMua = sizeDaMua,
                DoVuaVan = doVuaVan ?? "Vừa vặn hoàn hảo",
                HinhAnh = uploadedImagePath
            };

            _context.DanhGias.Add(danhGia);
            await _context.SaveChangesAsync();

            TempData["ReviewSuccess"] = "Cảm ơn bạn đã gửi đánh giá và chia sẻ thông số mặc thực tế giúp cộng đồng!";
            return RedirectToAction(nameof(Details), new { id = maSanPham });
        }

        private static string CalculateRecommendedSize(
            double height, 
            double weight, 
            string gender, 
            string productName, 
            string categoryName,
            List<string>? availableSizes)
        {
            string cleanProdName = productName.ToLower();
            string cleanCatName = categoryName.ToLower();

            // 1. Kiểm tra xem có phải là Giày dép hay không
            bool isShoe = cleanCatName.Contains("giày") || cleanCatName.Contains("dép") || cleanCatName.Contains("shoe") || cleanCatName.Contains("footwear") ||
                          cleanProdName.Contains("giày") || cleanProdName.Contains("dép") || cleanProdName.Contains("shoe");

            if (isShoe)
            {
                if (gender == "Nữ" || gender == "Nu")
                {
                    if (height < 150) return "35";
                    if (height >= 150 && height < 155) return "36";
                    if (height >= 155 && height < 160) return "37";
                    if (height >= 160 && height < 165) return "38";
                    if (height >= 165 && height < 170) return "39";
                    return "40";
                }
                else // Nam or Unisex
                {
                    if (height < 160) return "39";
                    if (height >= 160 && height < 165) return "40";
                    if (height >= 165 && height < 170) return "41";
                    if (height >= 170 && height < 175) return "42";
                    if (height >= 175 && height < 180) return "43";
                    if (height >= 180 && height < 185) return "44";
                    return "45";
                }
            }

            // 2. Kiểm tra xem các size hiện có có phải là số hay không (ví dụ: quần jean size 29, 30, 31, 32...)
            bool hasNumericSizes = false;
            if (availableSizes != null && availableSizes.Any())
            {
                string firstSize = availableSizes.First().Trim();
                if (firstSize.Length > 0 && char.IsDigit(firstSize[0]))
                {
                    hasNumericSizes = true;
                }
            }

            if (hasNumericSizes)
            {
                // Quy đổi size quần (28 - 36)
                if (gender == "Nữ" || gender == "Nu")
                {
                    if (weight < 43) return "26";
                    if (weight >= 43 && weight < 47) return "27";
                    if (weight >= 47 && weight < 52) return "28";
                    if (weight >= 52 && weight < 57) return "29";
                    if (weight >= 57 && weight < 62) return "30";
                    return "31";
                }
                else // Nam or Unisex
                {
                    if (weight < 52) return "28";
                    if (weight >= 52 && weight < 57) return "29";
                    if (weight >= 57 && weight < 62) return "30";
                    if (weight >= 62 && weight < 67) return "31";
                    if (weight >= 67 && weight < 72) return "32";
                    if (weight >= 72 && weight < 77) return "33";
                    if (weight >= 77 && weight < 82) return "34";
                    return "36";
                }
            }

            // 3. Quy đổi mặc định theo size chữ (S, M, L, XL, XXL) cho Áo/Quần size chữ
            if (gender == "Nữ" || gender == "Nu")
            {
                if (weight < 45) return "S";
                if (weight >= 45 && weight < 53) return "M";
                if (weight >= 53 && weight < 60) return "L";
                if (weight >= 60 && weight < 68) return "XL";
                return "XXL";
            }
            else // Nam or Unisex
            {
                if (weight < 55) return "S";
                if (weight >= 55 && weight < 65) return "M";
                if (weight >= 65 && weight < 75) return "L";
                if (weight >= 75 && weight < 85) return "XL";
                return "XXL";
            }
        }
    }
}

