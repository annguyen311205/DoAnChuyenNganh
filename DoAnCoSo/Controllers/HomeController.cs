using System.Diagnostics;
using System.IO;
using System.Net.Http;
using DoAnCoSo.Data;
using DoAnCoSo.Models;
using DoAnCoSo.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DoAnCoSo.Controllers
{
    /// <summary>
    /// HomeController: Điều hướng trang chủ phía khách hàng (Index), trang Giới thiệu,
    /// và cung cấp trang Dashboard Thống kê tổng quan dành riêng cho Quản trị viên (Admin).
    /// </summary>
    public class HomeController : Controller
    {
        private readonly ApplicationDbContext _context;
        private readonly GeminiService _geminiService;
        private readonly StorefrontCacheService _cache;
        private static bool _assetsChecked = false;

        // DI thông qua Constructor để dùng ApplicationDbContext
        public HomeController(ApplicationDbContext context, GeminiService geminiService, StorefrontCacheService cache)
        {
            _context = context;
            _geminiService = geminiService;
            _cache = cache;
        }

        private async Task EnsureLocalAssetsAsync()
        {
            if (_assetsChecked) return;
            _assetsChecked = true;

            var urls = new Dictionary<string, string>
            {
                { "https://images.unsplash.com/photo-1441986300917-64674bd600d8?w=1200&q=80", "wwwroot/images/online_exclusive_banner.jpg" },
                { "https://assets.braintreegateway.com/payment_method_logo/visa.png", "wwwroot/images/visa_logo.png" },
                { "https://assets.braintreegateway.com/payment_method_logo/mastercard.png", "wwwroot/images/mastercard_logo.png" },
                { "https://assets.braintreegateway.com/payment_method_logo/jcb.png", "wwwroot/images/jcb_logo.png" }
            };

            var rootDir = Directory.GetCurrentDirectory();
            var missingUrls = urls
                .Where(pair => !System.IO.File.Exists(Path.Combine(rootDir, pair.Value)))
                .ToList();

            if (missingUrls.Count == 0)
            {
                return;
            }

            using (var client = new HttpClient { Timeout = TimeSpan.FromSeconds(3) })
            {
                client.DefaultRequestHeaders.UserAgent.ParseAdd("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
                foreach (var pair in missingUrls)
                {
                    try
                    {
                        var filePath = Path.Combine(rootDir, pair.Value);
                        var bytes = await client.GetByteArrayAsync(pair.Key);
                        await System.IO.File.WriteAllBytesAsync(filePath, bytes);
                    }
                    catch (Exception ex)
                    {
                        Console.WriteLine($"Error downloading {pair.Key}: {ex.Message}");
                    }
                }
            }
        }

        /// <summary>
        /// GET: / (Trang chủ)
        /// Luồng xử lý chính khi người dùng truy cập trang chủ:
        /// 1. Nếu người đăng nhập là Admin -> Tự động chuyển hướng sang trang Dashboard quản trị.
        /// 2. Nếu là Khách hàng -> Tải danh mục sản phẩm, Lookbook nổi bật, sản phẩm nổi bật/mới nhất để hiển thị.
        /// </summary>
        public async Task<IActionResult> Index()
        {
            // Download assets locally if missing
            await EnsureLocalAssetsAsync();

            // 1. Cho phép cả Quản trị viên và Khách hàng truy cập trực tiếp Trang chủ bán hàng khi bấm Xem Cửa Hàng

            // 2. Tải danh mục sản phẩm từ cache dùng chung để hiển thị lên Menu danh mục
            ViewBag.Categories = await _cache.GetCategoriesAsync();

            // 3. Tải các bộ sưu tập thời trang nổi bật kèm các điểm ghim sản phẩm thực tế
            ViewBag.Lookbooks = await _cache.GetHomeLookbooksAsync();

            // 4. Tải sản phẩm Nổi bật (hoặc 8 sản phẩm mới nhất mặc định) từ cache dùng chung
            var sanPhams = await _cache.GetFeaturedProductsAsync();

            // 5. Tải bài viết mới nhất cho phần tin tức trang chủ
            ViewBag.LatestArticles = await _cache.GetLatestArticlesAsync(3);
            ViewBag.HomePromotions = await _cache.GetHomePromotionsAsync();
            ViewBag.ProductMetrics = await _cache.GetProductCardMetricsAsync(sanPhams);
            ViewBag.ShopByStyle = await BuildShopByStyleAsync();

            var currentUsername = HttpContext.Session.GetString("AdminUser");
            if (!string.IsNullOrWhiteSpace(currentUsername))
            {
                var vaiTro = HttpContext.Session.GetString("VaiTro");
                var member = await _context.NguoiDungs
                    .AsNoTracking()
                    .Where(n => n.TaiKhoan != null && n.TaiKhoan.TenDangNhap == currentUsername)
                    .Select(n => new
                    {
                        n.HoTen,
                        n.AnhDaiDien,
                        n.HangVip,
                        n.DiemTichLuy
                    })
                    .FirstOrDefaultAsync();

                ViewBag.MemberName = !string.IsNullOrWhiteSpace(member?.HoTen) ? member.HoTen : currentUsername;
                ViewBag.MemberAvatar = member?.AnhDaiDien;
                ViewBag.MemberVipTier = !string.IsNullOrWhiteSpace(member?.HangVip)
                    ? member.HangVip
                    : (vaiTro == "Quản trị viên" ? "Quản trị viên" : "VIP Khởi Đầu");
                ViewBag.MemberPoints = member?.DiemTichLuy ?? 0;
                ViewBag.MemberIsAdmin = vaiTro == "Quản trị viên";
            }

            return View(sanPhams);
        }

        /// <summary>
        /// Dựng 3 ô "Mua sắm theo phong cách" (Nữ / Nam / Unisex) cho trang chủ.
        /// Ảnh mỗi ô lấy từ Cấu hình hệ thống (key TrangChu_PhongCach_Nu_Anh, ..._Nam_Anh, ..._Unisex_Anh);
        /// nếu admin chưa cấu hình thì dùng ảnh mặc định, ô Nữ lấy ảnh một sản phẩm nữ đang bán.
        /// </summary>
        private async Task<List<ShopStyleTile>> BuildShopByStyleAsync()
        {
            var configs = await _cache.GetConfigsAsync();
            string Cfg(string key, string fallback) =>
                configs.TryGetValue(key, out var v) && !string.IsNullOrWhiteSpace(v) ? v.Trim() : fallback;

            var genderStats = await _context.SanPhams
                .AsNoTracking()
                .Where(s => s.TrangThai == "Đang bán")
                .GroupBy(s => s.GioiTinh)
                .Select(g => new { GioiTinh = g.Key, SoLuong = g.Count() })
                .ToListAsync();

            int Count(params string[] values) => genderStats
                .Where(x => values.Contains(x.GioiTinh ?? string.Empty, StringComparer.OrdinalIgnoreCase))
                .Sum(x => x.SoLuong);

            var unisexCount = Count("Unisex");
            var nuImage = Cfg("TrangChu_PhongCach_Nu_Anh", "/images/looks/style_nu.jpg");
            if (string.IsNullOrEmpty(nuImage))
            {
                nuImage = await _context.SanPhams
                    .AsNoTracking()
                    .Where(s => s.TrangThai == "Đang bán" && (s.GioiTinh == "Nữ" || s.GioiTinh == "Nu") && s.HinhAnh != null && s.HinhAnh != "")
                    .OrderByDescending(s => s.MaSanPham)
                    .Select(s => s.HinhAnh)
                    .FirstOrDefaultAsync() ?? "/images/categories/39407605-7778-4edd-9e06-ed8448256ae5.jpg";
            }

            return new List<ShopStyleTile>
            {
                new ShopStyleTile
                {
                    Code = "nu",
                    Label = Cfg("TrangChu_PhongCach_Nu_Ten", "NỮ"),
                    Tagline = Cfg("TrangChu_PhongCach_Nu_MoTa", "Thanh lịch & tinh tế"),
                    Image = nuImage,
                    Url = "/SanPham?gioiTinh=" + Uri.EscapeDataString("Nữ"),
                    SoSanPham = Count("Nữ", "Nu") + unisexCount
                },
                new ShopStyleTile
                {
                    Code = "nam",
                    Label = Cfg("TrangChu_PhongCach_Nam_Ten", "NAM"),
                    Tagline = Cfg("TrangChu_PhongCach_Nam_MoTa", "Lịch lãm & bản lĩnh"),
                    Image = Cfg("TrangChu_PhongCach_Nam_Anh", "/images/looks/look_model_4.jpg"),
                    Url = "/SanPham?gioiTinh=Nam",
                    SoSanPham = Count("Nam") + unisexCount
                },
                new ShopStyleTile
                {
                    Code = "unisex",
                    Label = Cfg("TrangChu_PhongCach_Unisex_Ten", "UNISEX"),
                    Tagline = Cfg("TrangChu_PhongCach_Unisex_MoTa", "Mặc chung, chất riêng"),
                    Image = Cfg("TrangChu_PhongCach_Unisex_Anh", "/images/looks/look_model_5.jpg"),
                    Url = "/SanPham?gioiTinh=Unisex",
                    SoSanPham = unisexCount
                }
            };
        }

        /// <summary>
        /// GET: /Home/Privacy
        /// Chính sách bảo mật, vận chuyển, đổi trả và điều khoản dịch vụ
        /// </summary>
        public IActionResult Privacy()
        {
            return View();
        }

        /// <summary>
        /// GET: /Home/Error
        /// Trang thông báo lỗi chuẩn Production (không lộ stack trace ra môi trường web)
        /// </summary>
        [ResponseCache(Duration = 0, Location = ResponseCacheLocation.None, NoStore = true)]
        public IActionResult Error()
        {
            return View(new ErrorViewModel
            {
                RequestId = Activity.Current?.Id ?? HttpContext.TraceIdentifier
            });
        }

        /// <summary>
        /// GET: /Home/HttpStatus?code=404
        /// Xử lý các mã lỗi HTTP thân thiện cho trình duyệt, giữ nguyên phản hồi JSON cho API
        /// </summary>
        [ResponseCache(Duration = 0, Location = ResponseCacheLocation.None, NoStore = true)]
        public IActionResult HttpStatus(int code)
        {
            var feature = HttpContext.Features.Get<Microsoft.AspNetCore.Diagnostics.IStatusCodeReExecuteFeature>();
            var originalPath = feature?.OriginalPath ?? string.Empty;

            if (originalPath.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
            {
                return StatusCode(code, new { success = false, statusCode = code });
            }

            ViewBag.StatusCode = code;
            return View("Error", new ErrorViewModel
            {
                RequestId = Activity.Current?.Id ?? HttpContext.TraceIdentifier
            });
        }

        /// <summary>
        /// GET: /sitemap.xml
        /// Tự động sinh XML Sitemap chuẩn SEO HTTPS cho công cụ tìm kiếm
        /// </summary>
        [HttpGet("/sitemap.xml")]
        [ResponseCache(Duration = 3600)]
        public async Task<IActionResult> SitemapXml()
        {
            var baseUrl = $"{Request.Scheme}://{Request.Host.Value}";
            var sb = new System.Text.StringBuilder();
            sb.AppendLine("<?xml version=\"1.0\" encoding=\"utf-8\"?>");
            sb.AppendLine("<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">");

            void AddUrl(string path, string priority = "0.8", string changefreq = "weekly")
            {
                sb.AppendLine("  <url>");
                sb.AppendLine($"    <loc>{System.Security.SecurityElement.Escape(baseUrl + path)}</loc>");
                sb.AppendLine($"    <changefreq>{changefreq}</changefreq>");
                sb.AppendLine($"    <priority>{priority}</priority>");
                sb.AppendLine("  </url>");
            }

            AddUrl("/", "1.0", "daily");
            AddUrl("/SanPham", "0.9", "daily");
            AddUrl("/Home/GioiThieu", "0.7", "monthly");
            AddUrl("/Home/Privacy", "0.5", "monthly");
            AddUrl("/BaiViet", "0.7", "weekly");

            var productIds = await _context.SanPhams
                .AsNoTracking()
                .Where(s => s.TrangThai == "DangBan" || s.TrangThai == "Đang bán")
                .Select(s => s.MaSanPham)
                .ToListAsync();

            foreach (var id in productIds)
            {
                AddUrl($"/SanPham/Details/{id}", "0.8", "weekly");
            }

            sb.AppendLine("</urlset>");
            return Content(sb.ToString(), "application/xml", System.Text.Encoding.UTF8);
        }

        /// <summary>
        /// GET: /Home/DatHang/5
        /// Action giả định khi người dùng nhấn nút Mua ngay trên một sản phẩm nhanh
        /// </summary>
        public IActionResult DatHang(int id)
        {
            // KIỂM TRA ĐĂNG NHẬP: Bắt buộc người dùng phải đăng nhập trước khi mua hàng
            if (HttpContext.Session.GetString("AdminUser") == null)
            {
                return RedirectToAction("Login", "Auth");
            }

            // Nếu đã đăng nhập, chuyển hướng sang trang chủ (hoặc trang giỏ hàng/thanh toán tương ứng)
            return RedirectToAction("Index");
        }

        /// <summary>
        /// GET: /Home/GioiThieu
        /// Hiển thị trang Giới thiệu về cửa hàng thời trang với nội dung động được cấu hình bởi Admin
        /// </summary>
        public async Task<IActionResult> GioiThieu()
        {
            var configs = await _cache.GetConfigsAsync();
            string GetVal(string key, string fallback) =>
                configs.TryGetValue(key, out var val) && !string.IsNullOrEmpty(val) ? val : fallback;

            var model = new CauHinhGioiThieuViewModel
            {
                HeroEyebrow = GetVal("About_Hero_Eyebrow", "Fashion Store — Câu chuyện của chúng tôi"),
                HeroTitle = GetVal("About_Hero_Title", "Về Chúng Tôi"),
                HeroImage = GetVal("About_Hero_Image", "/images/store-interior.jpg.jpg"),

                StatProducts = GetVal("About_Stat_Products", "50+"),
                StatCustomers = GetVal("About_Stat_Customers", "10.000+"),
                StatYears = GetVal("About_Stat_Years", "5+"),
                StatProvinces = GetVal("About_Stat_Provinces", "63+"),

                MissionTitle = GetVal("About_Mission_Title", "Thời trang Không giới hạn"),
                MissionP1 = GetVal("About_Mission_P1", "Chúng tôi tin rằng thời trang không chỉ là quần áo — đó là ngôn ngữ của bản sắc. Mỗi sản phẩm được thiết kế với tư duy tối giản nhưng đậm chất cá tính, mang đến sự tự tin cho người mặc trong từng khoảnh khắc của cuộc sống."),
                MissionP2 = GetVal("About_Mission_P2", "Từ những bước chạy bộ buổi sáng đến những buổi tối đô thị sôi động — Fashion Store đồng hành cùng bạn với chất lượng vượt trội và phong cách không bao giờ lỗi thời."),

                StoryTitle = GetVal("About_Story_Title", "Sinh ra từ đam mê thời trang"),
                StoryP1 = GetVal("About_Story_P1", "Khởi đầu từ một cửa hàng nhỏ với ước mơ lớn vào năm 2020, Fashion Store đã vươn mình trở thành một trong những thương hiệu thời trang thể thao được yêu thích nhất tại Việt Nam."),
                StoryP2 = GetVal("About_Story_P2", "Chúng tôi không ngừng tìm kiếm những chất liệu tốt nhất, những thiết kế tinh tế nhất — tất cả vì một mục tiêu duy nhất: mang lại giá trị thực sự cho khách hàng."),
                StoryImage = GetVal("About_Story_Image", "/images/store-interior.jpg.jpg"),

                Value1Title = GetVal("About_Value1_Title", "Chất lượng tuyệt đối"),
                Value1Desc = GetVal("About_Value1_Desc", "Mỗi sản phẩm đều trải qua quy trình kiểm định nghiêm ngặt trước khi đến tay khách hàng. Không có chỗ cho sự thỏa hiệp."),

                Value2Title = GetVal("About_Value2_Title", "Thiết kế hiện đại"),
                Value2Desc = GetVal("About_Value2_Desc", "Cập nhật liên tục các xu hướng thời trang quốc tế, dung hòa hoàn hảo với phom dáng và khí hậu Việt Nam."),

                Value3Title = GetVal("About_Value3_Title", "Tận tâm phục vụ"),
                Value3Desc = GetVal("About_Value3_Desc", "Khách hàng là trung tâm của mọi quyết định. Chính sách đổi trả linh hoạt và hỗ trợ tư vấn 24/7.")
            };

            return View(model);
        }

        /// <summary>
        /// GET: /Home/Dashboard (Dành riêng cho Admin)
        /// Tính toán các số liệu thống kê: Doanh thu, số lượng đã bán, tồn kho, đơn hàng chờ,
        /// chuẩn bị dữ liệu mảng vẽ biểu đồ doanh thu theo tháng và sản phẩm bán chạy nhất.
        /// </summary>
        [HttpGet]
        public async Task<IActionResult> Dashboard()

        {

            // Bảo mật: Chỉ cho phép người dùng có Vai trò "Quản trị viên" trong Session truy cập trang này

            var vaiTro = HttpContext.Session.GetString("VaiTro");

            if (vaiTro != "Quản trị viên")

            {

                return RedirectToAction("Login", "Auth"); // Chuyển về trang đăng nhập nếu không phải Admin

            }



            // 1. Thống kê doanh thu: Tính tổng tiền của tất cả các đơn hàng có trạng thái "Hoàn thành" hoặc đã thanh toán
            var completedOrdersQuery = _context.DonHangs
                .AsNoTracking()
                .Where(o => o.TrangThaiDonHang == "Hoàn thành" || o.TrangThaiThanhToan == "Đã thanh toán");

            decimal totalRevenue = await completedOrdersQuery.SumAsync(o => (decimal?)o.TongTien) ?? 0m;

            // 2. Tổng số lượng sản phẩm đã bán ra thực tế: Tổng số lượng trong các Chi tiết đơn hàng của các đơn hoàn thành
            int totalProductsSold = await _context.ChiTietDonHangs
                .AsNoTracking()
                .Where(d => d.DonHang != null && (d.DonHang.TrangThaiDonHang == "Hoàn thành" || d.DonHang.TrangThaiThanhToan == "Đã thanh toán"))
                .SumAsync(d => (int?)d.SoLuong) ?? 0;

            // 3. Tổng số lượng đơn hàng trong hệ thống và số đơn hàng ở trạng thái Chờ xác nhận/Đang xử lý
            int totalOrdersCount = await _context.DonHangs.AsNoTracking().CountAsync();
            int pendingOrdersCount = await _context.DonHangs.AsNoTracking().CountAsync(o => o.TrangThaiDonHang == "Chờ xác nhận" || o.TrangThaiDonHang == "Đang giao");

            // 4. Tổng số lượng sản phẩm, loại sản phẩm và số lượng sản phẩm còn tồn trong kho
            int totalProductsCount = await _context.SanPhams.AsNoTracking().CountAsync();
            int totalCategoriesCount = await _context.LoaiSanPhams.AsNoTracking().CountAsync();

            int totalStockCount = await _context.KhoHangs.AsNoTracking().SumAsync(k => (int?)k.SoLuongTon) ?? 0;

            // 5. Thống kê doanh thu theo 12 tháng trong năm hiện tại (Dùng làm dữ liệu vẽ Biểu đồ đường/cột)
            var currentYear = DateTime.Now.Year;
            var monthlyRevenueData = await _context.DonHangs
                .AsNoTracking()
                .Where(o => o.NgayDat.Year == currentYear && (o.TrangThaiDonHang == "Hoàn thành" || o.TrangThaiThanhToan == "Đã thanh toán"))
                .GroupBy(o => o.NgayDat.Month)
                .Select(g => new { Month = g.Key, Revenue = g.Sum(o => o.TongTien) })
                .ToListAsync();

            // Khởi tạo mảng 12 phần tử tương ứng 12 tháng với giá trị doanh thu mặc định bằng 0
            decimal[] monthlyRevenues = new decimal[12];
            foreach (var item in monthlyRevenueData)
            {
                if (item.Month >= 1 && item.Month <= 12)
                {
                    monthlyRevenues[item.Month - 1] = item.Revenue; // Gán doanh thu thực tế vào đúng tháng (1-indexed về 0-indexed)
                }
            }
            ViewBag.MonthlyRevenues = monthlyRevenues; // Truyền mảng doanh thu sang View cho thư viện đồ họa vẽ biểu đồ

            // 6. Thống kê Top 5 sản phẩm bán chạy nhất (Dùng làm dữ liệu vẽ Biểu đồ tròn)
            var topSellingData = await _context.ChiTietDonHangs
                .AsNoTracking()
                .Where(d => d.DonHang != null
                         && (d.DonHang.TrangThaiDonHang == "Hoàn thành" || d.DonHang.TrangThaiThanhToan == "Đã thanh toán")
                         && d.BienTheSanPham != null
                         && d.BienTheSanPham.SanPham != null)
                .GroupBy(d => d.BienTheSanPham!.SanPham!.TenSanPham)
                .Select(g => new { ProductName = g.Key, Quantity = g.Sum(d => d.SoLuong) })
                .OrderByDescending(x => x.Quantity)
                .Take(5) // Chỉ lấy 5 sản phẩm bán nhiều nhất
                .ToListAsync();

            // Phân tách Tên sản phẩm và Số lượng tương ứng thành 2 mảng để dễ cấu hình biểu đồ
            ViewBag.TopSellingNames = topSellingData.Select(x => x.ProductName).ToArray();
            ViewBag.TopSellingQuantities = topSellingData.Select(x => x.Quantity).ToArray();

            // Gửi dữ liệu các số liệu thống kê thô ra View
            ViewBag.TotalRevenue = totalRevenue;
            ViewBag.TotalProductsSold = totalProductsSold;
            ViewBag.TotalOrdersCount = totalOrdersCount;
            ViewBag.PendingOrdersCount = pendingOrdersCount;
            ViewBag.TotalProductsCount = totalProductsCount;
            ViewBag.TotalCategoriesCount = totalCategoriesCount;
            ViewBag.TotalStockCount = totalStockCount;

            // 7. Lấy danh sách 5 đơn hàng mới đặt gần đây nhất để hiển thị nhanh trên bảng tin Dashboard
            var recentOrders = await _context.DonHangs
                .AsNoTracking()
                .Include(o => o.NguoiDung)
                .OrderByDescending(o => o.NgayDat)
                .Take(5)
                .ToListAsync();



            return View(recentOrders);

        }


        /// <summary>
        /// API Lấy dự báo kinh doanh từ AI (Tồn kho & Bán hàng).
        /// Chạy ngầm bằng AJAX trên Dashboard để không làm chậm trang.
        /// </summary>
        [HttpGet]
        public async Task<IActionResult> GetAiForecast()
        {
            var vaiTro = HttpContext.Session.GetString("VaiTro");
            if (vaiTro != "Quản trị viên") return Unauthorized();

            try
            {
                var startDate = DateTime.Now.AddDays(-30);

                // Tổng hợp tồn kho
                var inventoryData = await _context.KhoHangs
                    .Include(k => k.BienTheSanPham!)
                        .ThenInclude(b => b.SanPham)
                    .Where(k => k.BienTheSanPham != null && k.BienTheSanPham.SanPham != null)
                    .GroupBy(k => new { k.BienTheSanPham!.SanPham!.MaSanPham, k.BienTheSanPham.SanPham.TenSanPham })
                    .Select(g => new
                    {
                        MaSanPham = g.Key.MaSanPham,
                        TenSanPham = g.Key.TenSanPham,
                        TongTonKho = g.Sum(k => k.SoLuongTon)
                    })
                    .ToListAsync();

                // Tổng hợp doanh số 30 ngày qua
                var salesData = await _context.ChiTietDonHangs
                    .Include(c => c.DonHang)
                    .Include(c => c.BienTheSanPham!)
                        .ThenInclude(b => b.SanPham)
                    .Where(c => c.DonHang != null && c.DonHang.NgayDat >= startDate && (c.DonHang.TrangThaiDonHang == "Hoàn thành" || c.DonHang.TrangThaiThanhToan == "Đã thanh toán"))
                    .GroupBy(c => c.BienTheSanPham!.SanPham!.MaSanPham)
                    .Select(g => new
                    {
                        MaSanPham = g.Key,
                        TongDaBan = g.Sum(c => c.SoLuong)
                    })
                    .ToListAsync();

                // Build report data for AI
                var sb = new System.Text.StringBuilder();
                sb.AppendLine("ID | Tên SP | Tồn kho | Đã bán 30 ngày qua");
                
                foreach(var item in inventoryData)
                {
                    var sold = salesData.FirstOrDefault(s => s.MaSanPham == item.MaSanPham)?.TongDaBan ?? 0;
                    sb.AppendLine($"{item.MaSanPham} | {item.TenSanPham} | {item.TongTonKho} | {sold}");
                }

                var forecast = await _geminiService.AnalyzeInventoryAndDemandAsync(sb.ToString());
                return Ok(new { success = true, data = forecast });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { success = false, message = "Lỗi xử lý báo cáo AI: " + ex.Message });
            }
        }

        /// <summary>
        /// GET: /Home/ExportDoanhThuExcel
        /// Xuất báo cáo doanh thu kế toán theo 12 tháng ra Excel (.xlsx)
        /// </summary>
        [HttpGet]
        public async Task<IActionResult> ExportDoanhThuExcel()
        {
            var vaiTro = HttpContext.Session.GetString("VaiTro");
            if (vaiTro != "Quản trị viên") return RedirectToAction("Login", "Auth");

            OfficeOpenXml.ExcelPackage.License.SetNonCommercialPersonal("FASHION STORE Admin");

            var currentYear = DateTime.Now.Year;
            var completedOrders = await _context.DonHangs
                .Include(o => o.NguoiDung)
                .Where(o => o.TrangThaiDonHang == "Hoàn thành" || o.TrangThaiThanhToan == "Đã thanh toán")
                .OrderByDescending(o => o.NgayDat)
                .ToListAsync();

            using var package = new OfficeOpenXml.ExcelPackage();

            // Sheet 1: Doanh thu theo tháng
            var wsMonth = package.Workbook.Worksheets.Add("DoanhThuThang");
            wsMonth.Cells[1, 1].Value = "Tháng";
            wsMonth.Cells[1, 2].Value = "Số Đơn Hoàn Tất";
            wsMonth.Cells[1, 3].Value = "Tổng Doanh Thu (₫)";
            wsMonth.Cells[1, 4].Value = "Giá Trị Đơn Trung Bình (₫)";

            using (var range = wsMonth.Cells[1, 1, 1, 4])
            {
                range.Style.Font.Bold = true;
                range.Style.Fill.PatternType = OfficeOpenXml.Style.ExcelFillStyle.Solid;
                range.Style.Fill.BackgroundColor.SetColor(System.Drawing.Color.FromArgb(30, 41, 59));
                range.Style.Font.Color.SetColor(System.Drawing.Color.White);
                range.Style.HorizontalAlignment = OfficeOpenXml.Style.ExcelHorizontalAlignment.Center;
            }

            int mRow = 2;
            for (int m = 1; m <= 12; m++)
            {
                var ordersInMonth = completedOrders.Where(o => o.NgayDat.Year == currentYear && o.NgayDat.Month == m).ToList();
                decimal rev = ordersInMonth.Sum(o => o.TongTien);
                int count = ordersInMonth.Count;
                decimal aov = count > 0 ? rev / count : 0;

                wsMonth.Cells[mRow, 1].Value = $"Tháng {m:D2}/{currentYear}";
                wsMonth.Cells[mRow, 2].Value = count;
                wsMonth.Cells[mRow, 3].Value = rev;
                wsMonth.Cells[mRow, 3].Style.Numberformat.Format = "#,##0";
                wsMonth.Cells[mRow, 4].Value = aov;
                wsMonth.Cells[mRow, 4].Style.Numberformat.Format = "#,##0";
                mRow++;
            }
            wsMonth.Cells[wsMonth.Dimension.Address].AutoFitColumns();

            var fileContents = package.GetAsByteArray();
            return File(fileContents, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", $"BaoCao_DoanhThu_{currentYear}_{DateTime.Now:yyyyMMdd_HHmmss}.xlsx");
        }
    }

    /// <summary>Một ô trong khu "Mua sắm theo phong cách" ở trang chủ.</summary>
    public class ShopStyleTile
    {
        public string Code { get; set; } = string.Empty;
        public string Label { get; set; } = string.Empty;
        public string Tagline { get; set; } = string.Empty;
        public string Image { get; set; } = string.Empty;
        public string Url { get; set; } = "/SanPham";
        public int SoSanPham { get; set; }
    }
}