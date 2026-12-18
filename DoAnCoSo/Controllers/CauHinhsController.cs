using DoAnCoSo.Data;
using DoAnCoSo.Filters;
using DoAnCoSo.Models;
using DoAnCoSo.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

namespace DoAnCoSo.Controllers
{
    public class DecartKeyTestRequest
    {
        public string? DecartApiKey { get; set; }
    }

    /// <summary>
    /// Controller quản lý các cấu hình hệ thống & trang Giới thiệu dành cho Admin.
    /// Yêu cầu quyền truy cập Admin (AdminAuthorize).
    /// </summary>
    [AdminAuthorize]
    public class CauHinhsController : Controller
    {
        private readonly ApplicationDbContext _context;
        private readonly IWebHostEnvironment _env;
        private readonly IConfiguration _configuration;
        private readonly VtonService _vtonService;
        private readonly StorefrontCacheService _cache;

        public CauHinhsController(
            ApplicationDbContext context,
            IWebHostEnvironment env,
            IConfiguration configuration,
            VtonService vtonService,
            StorefrontCacheService cache)
        {
            _context = context;
            _env = env;
            _configuration = configuration;
            _vtonService = vtonService;
            _cache = cache;
        }

        /// <summary>
        /// GET: CauHinhs
        /// Hiển thị trang cấu hình hệ thống chung (API Key, Zalo, Phí ship).
        /// </summary>
        [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
        public async Task<IActionResult> Index()
        {
            var configs = await _context.CauHinhHeThongs
                .AsNoTracking()
                .OrderBy(x => x.Id)
                .ToListAsync();

            string? GetVal(string key) => configs.FirstOrDefault(x => x.Key == key)?.Value;

            ViewBag.GeminiApiKey = GetVal("Gemini_API_Key") ?? string.Empty;
            ViewBag.AiPhotoEnabled = string.Equals(GetVal("TryOn_AiPhoto_Enabled"), "true", StringComparison.OrdinalIgnoreCase);
            ViewBag.DecartApiKey = GetVal("Decart_API_Key") ?? string.Empty;
            ViewBag.ZaloLink = GetVal("Zalo_Link") ?? string.Empty;
            ViewBag.Hotline = GetVal("Hotline") ?? "1900 8079";
            ViewBag.Email = GetVal("Email") ?? "cskh@fashionstore.vn";
            ViewBag.Address = GetVal("Address") ?? "Hà Nội, Việt Nam";

            ViewBag.GoogleClientId = GetVal("Google_ClientId") ?? _configuration["Authentication:Google:ClientId"] ?? string.Empty;
            ViewBag.GoogleClientSecret = GetVal("Google_ClientSecret") ?? _configuration["Authentication:Google:ClientSecret"] ?? string.Empty;
            ViewBag.FacebookAppId = GetVal("Facebook_AppId") ?? _configuration["Authentication:Facebook:AppId"] ?? string.Empty;
            ViewBag.FacebookAppSecret = GetVal("Facebook_AppSecret") ?? _configuration["Authentication:Facebook:AppSecret"] ?? string.Empty;

            var scheme = Request.Scheme;
            var host = Request.Host.Value;
            ViewBag.GoogleRedirectUri = $"{scheme}://{host}/Auth/GoogleCallback";
            ViewBag.FacebookRedirectUri = $"{scheme}://{host}/Auth/FacebookCallback";

            return View();
        }

        /// <summary>
        /// POST: CauHinhs/Save
        /// </summary>
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> Save(
            string? geminiApiKey, string? decartApiKey, string? zaloLink, string? hotline, string? email, string? address,
            string? googleClientId, string? googleClientSecret, string? facebookAppId, string? facebookAppSecret,
            string? aiPhotoEnabled = null)
        {
            await SetConfigValuesBatchAsync(new (string Key, string Value, string Description)[]
            {
                ("Gemini_API_Key", geminiApiKey?.Trim() ?? string.Empty, "Khóa API Google Gemini"),
                ("TryOn_AiPhoto_Enabled", aiPhotoEnabled == "true" ? "true" : "false", "Bật nút 'Ảnh thật bằng AI' trong phòng thử đồ (cần khóa Gemini có bật thanh toán)"),
                ("Decart_API_Key", decartApiKey?.Trim() ?? string.Empty, "Khóa API Decart AI (Phòng thử đồ Anywear Live VTON)"),
                ("Zalo_Link", zaloLink?.Trim() ?? string.Empty, "Liên kết Zalo hỗ trợ"),
                ("Hotline", hotline?.Trim() ?? string.Empty, "Số điện thoại CSKH"),
                ("Email", email?.Trim() ?? string.Empty, "Email CSKH"),
                ("Address", address?.Trim() ?? string.Empty, "Địa chỉ văn phòng"),
                ("Google_ClientId", googleClientId?.Trim() ?? string.Empty, "Google OAuth 2.0 Client ID"),
                ("Google_ClientSecret", googleClientSecret?.Trim() ?? string.Empty, "Google OAuth 2.0 Client Secret"),
                ("Facebook_AppId", facebookAppId?.Trim() ?? string.Empty, "Facebook OAuth App ID"),
                ("Facebook_AppSecret", facebookAppSecret?.Trim() ?? string.Empty, "Facebook OAuth App Secret")
            });

            try
            {
                await _context.SaveChangesAsync();
                _cache.InvalidateConfigs();
                TempData["SettingsSuccess"] = "Cập nhật cấu hình hệ thống & OAuth Google/Facebook thành công!";
            }
            catch (Exception ex)
            {
                var detail = ex.InnerException?.Message ?? ex.Message;
                TempData["SettingsError"] = "Có lỗi xảy ra khi lưu cấu hình: " + detail;
            }

            return RedirectToAction(nameof(Index));
        }

        /// <summary>
        /// POST: CauHinhs/TestDecartKey
        /// Kiểm tra trực tiếp Decart API Key với máy chủ Decart trước hoặc sau khi lưu.
        /// </summary>
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> TestDecartKey([FromBody] DecartKeyTestRequest? request)
        {
            var key = request?.DecartApiKey?.Trim();
            if (string.IsNullOrWhiteSpace(key))
            {
                key = await _vtonService.GetStoredDecartApiKeyAsync();
            }

            if (string.IsNullOrWhiteSpace(key))
            {
                return Json(new { success = false, message = "Vui lòng nhập Decart API Key trước khi kiểm tra." });
            }

            var result = await _vtonService.MintDecartClientTokenAsync(key);
            if (result.Success)
            {
                return Json(new { success = true, message = "Key Decart hợp lệ và kết nối thành công!" });
            }

            return Json(new { success = false, message = result.ErrorMessage });
        }

        /// <summary>
        /// GET: CauHinhs/GioiThieu
        /// Trang chỉnh sửa nội dung trang Giới Thiệu (About Us)
        /// </summary>
        public async Task<IActionResult> GioiThieu()
        {
            var configs = await _cache.GetConfigsAsync();
            string GetOrDef(string key, string defVal) =>
                configs.TryGetValue(key, out var val) && !string.IsNullOrEmpty(val) ? val : defVal;

            var model = new CauHinhGioiThieuViewModel
            {
                HeroEyebrow = GetOrDef("About_Hero_Eyebrow", "Fashion Store — Câu chuyện của chúng tôi"),
                HeroTitle = GetOrDef("About_Hero_Title", "Về Chúng Tôi"),
                HeroImage = GetOrDef("About_Hero_Image", "/images/store-interior.jpg.jpg"),

                StatProducts = GetOrDef("About_Stat_Products", "50+"),
                StatCustomers = GetOrDef("About_Stat_Customers", "10.000+"),
                StatYears = GetOrDef("About_Stat_Years", "5+"),
                StatProvinces = GetOrDef("About_Stat_Provinces", "63+"),

                MissionTitle = GetOrDef("About_Mission_Title", "Thời trang Không giới hạn"),
                MissionP1 = GetOrDef("About_Mission_P1", "Chúng tôi tin rằng thời trang không chỉ là quần áo — đó là ngôn ngữ của bản sắc. Mỗi sản phẩm được thiết kế với tư duy tối giản nhưng đậm chất cá tính, mang đến sự tự tin cho người mặc trong từng khoảnh khắc."),
                MissionP2 = GetOrDef("About_Mission_P2", "Từ những bước chạy bộ buổi sáng đến những buổi tối đô thị sôi động — Fashion Store đồng hành cùng bạn với chất lượng vượt trội và phong cách không bao giờ lỗi thời."),

                StoryTitle = GetOrDef("About_Story_Title", "Sinh ra từ đam mê thời trang"),
                StoryP1 = GetOrDef("About_Story_P1", "Khởi đầu từ một cửa hàng nhỏ với ước mơ lớn vào năm 2020, Fashion Store đã vươn mình trở thành một trong những thương hiệu thời trang được yêu thích nhất tại Việt Nam."),
                StoryP2 = GetOrDef("About_Story_P2", "Chúng tôi không ngừng tìm kiếm những chất liệu tốt nhất, những thiết kế tinh tế nhất — tất cả vì một mục tiêu duy nhất: mang lại giá trị thực sự cho khách hàng."),
                StoryImage = GetOrDef("About_Story_Image", "/images/store-interior.jpg.jpg"),

                Value1Title = GetOrDef("About_Value1_Title", "Chất lượng tuyệt đối"),
                Value1Desc = GetOrDef("About_Value1_Desc", "Mỗi sản phẩm đều trải qua quy trình kiểm định nghiêm ngặt trước khi đến tay khách hàng. Không có chỗ cho sự thỏa hiệp."),

                Value2Title = GetOrDef("About_Value2_Title", "Thiết kế hiện đại"),
                Value2Desc = GetOrDef("About_Value2_Desc", "Cập nhật liên tục các xu hướng thời trang quốc tế, dung hòa hoàn hảo với phom dáng và khí hậu Việt Nam."),

                Value3Title = GetOrDef("About_Value3_Title", "Tận tâm phục vụ"),
                Value3Desc = GetOrDef("About_Value3_Desc", "Khách hàng là trung tâm của mọi quyết định. Chính sách đổi trả linh hoạt và hỗ trợ tư vấn 24/7.")
            };

            return View(model);
        }

        /// <summary>
        /// POST: CauHinhs/SaveGioiThieu
        /// Lưu chỉnh sửa trang Giới Thiệu
        /// </summary>
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> SaveGioiThieu(CauHinhGioiThieuViewModel model, IFormFile? heroImageFile, IFormFile? storyImageFile)
        {
            if (ModelState.IsValid)
            {
                var uploadsFolder = Path.Combine(_env.WebRootPath, "images", "about");
                if (!Directory.Exists(uploadsFolder)) Directory.CreateDirectory(uploadsFolder);

                if (heroImageFile != null && heroImageFile.Length > 0)
                {
                    var fileName = "hero_" + Guid.NewGuid().ToString().Substring(0, 8) + Path.GetExtension(heroImageFile.FileName);
                    var filePath = Path.Combine(uploadsFolder, fileName);
                    using (var stream = new FileStream(filePath, FileMode.Create))
                    {
                        await heroImageFile.CopyToAsync(stream);
                    }
                    model.HeroImage = "/images/about/" + fileName;
                }

                if (storyImageFile != null && storyImageFile.Length > 0)
                {
                    var fileName = "story_" + Guid.NewGuid().ToString().Substring(0, 8) + Path.GetExtension(storyImageFile.FileName);
                    var filePath = Path.Combine(uploadsFolder, fileName);
                    using (var stream = new FileStream(filePath, FileMode.Create))
                    {
                        await storyImageFile.CopyToAsync(stream);
                    }
                    model.StoryImage = "/images/about/" + fileName;
                }

                await SetConfigValuesBatchAsync(new (string Key, string Value, string Description)[]
                {
                    ("About_Hero_Eyebrow", model.HeroEyebrow ?? "", "Tiêu đề phụ banner giới thiệu"),
                    ("About_Hero_Title", model.HeroTitle ?? "", "Tiêu đề chính banner giới thiệu"),
                    ("About_Hero_Image", model.HeroImage ?? "", "Ảnh nền banner giới thiệu"),
                    ("About_Stat_Products", model.StatProducts ?? "", "Số liệu: Sản phẩm"),
                    ("About_Stat_Customers", model.StatCustomers ?? "", "Số liệu: Khách hàng"),
                    ("About_Stat_Years", model.StatYears ?? "", "Số liệu: Năm kinh nghiệm"),
                    ("About_Stat_Provinces", model.StatProvinces ?? "", "Số liệu: Tỉnh thành"),
                    ("About_Mission_Title", model.MissionTitle ?? "", "Tiêu đề sứ mệnh"),
                    ("About_Mission_P1", model.MissionP1 ?? "", "Đoạn 1 sứ mệnh"),
                    ("About_Mission_P2", model.MissionP2 ?? "", "Đoạn 2 sứ mệnh"),
                    ("About_Story_Title", model.StoryTitle ?? "", "Tiêu đề câu chuyện"),
                    ("About_Story_P1", model.StoryP1 ?? "", "Đoạn 1 câu chuyện"),
                    ("About_Story_P2", model.StoryP2 ?? "", "Đoạn 2 câu chuyện"),
                    ("About_Story_Image", model.StoryImage ?? "", "Ảnh câu chuyện"),
                    ("About_Value1_Title", model.Value1Title ?? "", "Giá trị 1: Tiêu đề"),
                    ("About_Value1_Desc", model.Value1Desc ?? "", "Giá trị 1: Mô tả"),
                    ("About_Value2_Title", model.Value2Title ?? "", "Giá trị 2: Tiêu đề"),
                    ("About_Value2_Desc", model.Value2Desc ?? "", "Giá trị 2: Mô tả"),
                    ("About_Value3_Title", model.Value3Title ?? "", "Giá trị 3: Tiêu đề"),
                    ("About_Value3_Desc", model.Value3Desc ?? "", "Giá trị 3: Mô tả")
                });

                await _context.SaveChangesAsync();
                _cache.InvalidateConfigs();
                TempData["SuccessMessage"] = "Đã cập nhật toàn bộ nội dung trang Giới thiệu thành công!";
            }

            return RedirectToAction(nameof(GioiThieu));
        }

        private async Task SetConfigValuesBatchAsync(IEnumerable<(string Key, string Value, string Description)> entries)
        {
            var entryList = entries.ToList();
            if (entryList.Count == 0) return;

            var keys = entryList.Select(e => e.Key).Distinct().ToList();
            var existingRows = await _context.CauHinhHeThongs
                .Where(c => keys.Contains(c.Key))
                .OrderBy(c => c.Id)
                .ToListAsync();

            var grouped = existingRows
                .GroupBy(c => c.Key, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(g => g.Key, g => g.ToList(), StringComparer.OrdinalIgnoreCase);

            foreach (var (key, value, description) in entryList)
            {
                if (!grouped.TryGetValue(key, out var matches) || matches.Count == 0)
                {
                    _context.CauHinhHeThongs.Add(new CauHinhHeThong
                    {
                        Key = key,
                        Value = value,
                        Description = description
                    });
                    continue;
                }

                var primary = matches[0];
                primary.Value = value;
                if (!string.IsNullOrEmpty(description)) primary.Description = description;

                if (matches.Count > 1)
                {
                    _context.CauHinhHeThongs.RemoveRange(matches.Skip(1));
                }
            }
        }
    }
}
