using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Threading.Tasks;
using System.Linq;
using DoAnCoSo.Data;
using DoAnCoSo.Models;
using DoAnCoSo.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;

namespace DoAnCoSo.Controllers
{
    /// <summary>
    /// AuthController: Quản lý các chức năng xác thực người dùng bao gồm:
    /// - Đăng nhập truyền thống & Đăng nhập tài khoản thật Google và Facebook OAuth 2.0
    /// - Đăng ký tài khoản mới & tích hợp mã giới thiệu, quà chào mừng
    /// - Đăng xuất và ghi vết nhật ký kiểm soát an toàn bảo mật (Audit Logs)
    /// </summary>
    public class AuthController : Controller
    {
        private readonly ApplicationDbContext _context;
        private readonly AuditLogService _auditLogService;
        private readonly IConfiguration _configuration;
        private readonly IHttpClientFactory _httpClientFactory;
        private readonly IWebHostEnvironment _environment;

        public AuthController(
            ApplicationDbContext context, 
            AuditLogService auditLogService,
            IConfiguration configuration,
            IHttpClientFactory httpClientFactory,
            IWebHostEnvironment environment)
        {
            _context = context;
            _auditLogService = auditLogService;
            _configuration = configuration;
            _httpClientFactory = httpClientFactory;
            _environment = environment;
        }

        // =========================================================================
        // NHÓM 1: ĐĂNG NHẬP TRUYỀN THỐNG (USERNAME / PASSWORD)
        // =========================================================================

        /// <summary>
        /// GET: /Auth/Login
        /// Hiển thị giao diện trang Đăng nhập
        /// </summary>
        [HttpGet]
        public async Task<IActionResult> Login(string? returnUrl = null)
        {
            await PopulateLoginViewBagsAsync(returnUrl);
            return View();
        }

        /// <summary>
        /// POST: /Auth/QuickLogin
        /// Đăng nhập nhanh 1 chạm để kiểm thử (hỗ trợ bật/tắt qua cấu hình Auth:EnableQuickLogin hoặc mặc định Development)
        /// </summary>
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> QuickLogin(string role, string? returnUrl = null)
        {
            if (!IsQuickLoginEnabled())
            {
                return NotFound();
            }

            var normalizedRole = role?.Trim().ToLowerInvariant();
            if (normalizedRole != "admin" && normalizedRole != "customer")
            {
                return BadRequest();
            }

            var user = await FindQuickLoginAccountAsync(normalizedRole);
            if (user == null)
            {
                TempData["Error"] = "Không tìm thấy tài khoản mẫu đang hoạt động cho vai trò đã chọn.";
                return RedirectToAction("Login", new { returnUrl });
            }

            HttpContext.Session.SetString("AdminUser", user.TenDangNhap.Trim());
            HttpContext.Session.SetString("VaiTro", user.VaiTro?.Trim() ?? "Khách hàng");

            await _auditLogService.LogAsync(
                "DANG_NHAP_NHANH_DEV",
                $"Đăng nhập nhanh (Development): {user.TenDangNhap} ({user.VaiTro})",
                "Bảo mật",
                null,
                user.TenDangNhap,
                "Thấp");

            if (!string.IsNullOrEmpty(returnUrl) && Url.IsLocalUrl(returnUrl))
            {
                return Redirect(returnUrl);
            }

            if (user.VaiTro?.Trim() == "Quản trị viên")
            {
                return RedirectToAction("Dashboard", "Home");
            }
            return RedirectToAction("Index", "Home");
        }

        /// <summary>
        /// POST: /Auth/Login
        /// Xử lý dữ liệu gửi lên từ Form Đăng nhập
        /// </summary>
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> Login(string tenDangNhap, string matKhau, string? returnUrl = null)
        {
            await PopulateLoginViewBagsAsync(returnUrl);

            if (string.IsNullOrWhiteSpace(tenDangNhap) || string.IsNullOrWhiteSpace(matKhau))
            {
                ViewBag.Error = "Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.";
                return View();
            }

            // 1. Tìm tài khoản trùng khớp theo tên đăng nhập và xác thực mật khẩu (hỗ trợ cả hash PBKDF2 và nâng cấp từ plaintext cũ)
            var trimmedUsername = tenDangNhap.Trim();
            var user = await _context.TaiKhoans
                .FirstOrDefaultAsync(t => t.TenDangNhap.Trim() == trimmedUsername);

            bool needsRehash = false;
            bool passwordValid = user != null && PasswordHasherService.VerifyPassword(matKhau, user.MatKhau, out needsRehash);

            // 2. Kiểm tra nếu tìm thấy tài khoản và đúng mật khẩu
            if (user != null && passwordValid)
            {
                // Kiểm tra trạng thái tài khoản
                if (user.TrangThai == "Bị khóa")
                {
                    ViewBag.Error = "Tài khoản của bạn đã bị tạm khóa. Vui lòng liên hệ bộ phận hỗ trợ.";
                    await _auditLogService.LogAsync("DANG_NHAP_BI_KHOA", $"Cố gắng đăng nhập tài khoản bị khóa: {user.TenDangNhap}", "Bảo mật", null, user.TenDangNhap, "Cao");
                    return View();
                }

                // Tự động nâng cấp mật khẩu cũ lên PBKDF2 hash khi đăng nhập thành công
                if (needsRehash)
                {
                    user.MatKhau = PasswordHasherService.HashPassword(matKhau.Trim());
                    _context.TaiKhoans.Update(user);
                    await _context.SaveChangesAsync();
                }

                // Lưu tên đăng nhập và vai trò vào Session
                HttpContext.Session.SetString("AdminUser", user.TenDangNhap.Trim());
                HttpContext.Session.SetString("VaiTro", user.VaiTro?.Trim() ?? "Khách hàng");

                // Ghi nhật ký bảo mật (Audit Log)
                await _auditLogService.LogAsync("DANG_NHAP", $"Đăng nhập thành công tài khoản: {user.TenDangNhap} ({user.VaiTro})", "Bảo mật", null, user.TenDangNhap, "Thấp");

                // Điều hướng dựa trên returnUrl hoặc Vai trò
                if (!string.IsNullOrEmpty(returnUrl) && Url.IsLocalUrl(returnUrl))
                {
                    return Redirect(returnUrl);
                }

                if (user.VaiTro?.Trim() == "Quản trị viên")
                {
                    return RedirectToAction("Dashboard", "Home");
                }
                return RedirectToAction("Index", "Home");
            }

            // 3. Nếu sai thông tin, ghi nhật ký cảnh báo và báo lỗi ra giao diện
            await _auditLogService.LogAsync("DANG_NHAP_THAT_BAI", $"Đăng nhập thất bại với tên đăng nhập: {tenDangNhap}", "Bảo mật", null, tenDangNhap, "Trung bình");
            ViewBag.Error = "Tên đăng nhập hoặc mật khẩu không đúng.";
            ViewBag.ReturnUrl = returnUrl;
            return View();
        }

        /// <summary>
        /// POST: /Auth/LogoutPost
        /// </summary>
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> LogoutPost()
        {
            var currentUser = HttpContext.Session.GetString("AdminUser");
            if (!string.IsNullOrEmpty(currentUser))
            {
                await _auditLogService.LogAsync("DANG_XUAT", $"Đăng xuất khỏi hệ thống: {currentUser}", "Bảo mật", null, currentUser, "Thấp");
            }

            HttpContext.Session.Clear();
            return RedirectToAction("Login", "Auth");
        }

        /// <summary>
        /// GET: /Auth/Logout
        /// </summary>
        [HttpGet]
        public async Task<IActionResult> Logout()
        {
            var currentUser = HttpContext.Session.GetString("AdminUser");
            if (!string.IsNullOrEmpty(currentUser))
            {
                await _auditLogService.LogAsync("DANG_XUAT", $"Đăng xuất khỏi hệ thống: {currentUser}", "Bảo mật", null, currentUser, "Thấp");
            }

            HttpContext.Session.Clear();
            return RedirectToAction("Login", "Auth");
        }

        // =========================================================================
        // NHÓM 2: ĐĂNG KÝ TÀI KHOẢN MỚI
        // =========================================================================

        [HttpGet]
        public IActionResult Register(string? @ref = null, string? refCode = null, string? returnUrl = null)
        {
            ViewBag.RefCode = !string.IsNullOrEmpty(@ref) ? @ref : refCode;
            ViewBag.ReturnUrl = returnUrl;
            return View();
        }

        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> Register(string tenDangNhap, string matKhau, string nhapLaiMatKhau, string hoTen, string? email, string? maGioiThieu = null, string? returnUrl = null)
        {
            if (string.IsNullOrWhiteSpace(tenDangNhap) || string.IsNullOrWhiteSpace(matKhau))
            {
                ViewBag.Error = "Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.";
                ViewBag.RefCode = maGioiThieu;
                ViewBag.ReturnUrl = returnUrl;
                return View();
            }

            if (matKhau.Trim().Length < 6)
            {
                ViewBag.Error = "Mật khẩu phải có ít nhất 6 ký tự.";
                ViewBag.RefCode = maGioiThieu;
                ViewBag.ReturnUrl = returnUrl;
                return View();
            }

            if (matKhau != nhapLaiMatKhau)
            {
                ViewBag.Error = "Mật khẩu và xác nhận mật khẩu không khớp.";
                ViewBag.RefCode = maGioiThieu;
                ViewBag.ReturnUrl = returnUrl;
                return View();
            }

            var existingUser = await _context.TaiKhoans.FirstOrDefaultAsync(t => t.TenDangNhap.Trim().ToLower() == tenDangNhap.Trim().ToLower());
            if (existingUser != null)
            {
                ViewBag.Error = "Tên đăng nhập đã tồn tại. Vui lòng chọn tên khác.";
                ViewBag.RefCode = maGioiThieu;
                ViewBag.ReturnUrl = returnUrl;
                return View();
            }

            string finalEmail = !string.IsNullOrWhiteSpace(email) ? email.Trim() : $"{tenDangNhap.Trim().ToLower()}@customer.local";
            if (!string.IsNullOrWhiteSpace(email))
            {
                var existingEmail = await _context.TaiKhoans.FirstOrDefaultAsync(t => t.Email.ToLower() == finalEmail.ToLower());
                if (existingEmail != null)
                {
                    ViewBag.Error = "Địa chỉ email này đã được sử dụng bởi tài khoản khác.";
                    ViewBag.RefCode = maGioiThieu;
                    ViewBag.ReturnUrl = returnUrl;
                    return View();
                }
            }

            var newTaiKhoan = new TaiKhoan
            {
                TenDangNhap = tenDangNhap.Trim(),
                MatKhau = PasswordHasherService.HashPassword(matKhau),
                Email = finalEmail,
                HoTen = !string.IsNullOrWhiteSpace(hoTen) ? hoTen.Trim() : "Khách hàng mới",
                VaiTro = "Khách hàng",
                TrangThai = "Hoạt động",
                NgayTao = DateTime.Now
            };
            _context.TaiKhoans.Add(newTaiKhoan);
            await _context.SaveChangesAsync(); 

            var newNguoiDung = new NguoiDung
            {
                MaTaiKhoan = newTaiKhoan.MaTaiKhoan,
                HoTen = newTaiKhoan.HoTen,
                TongChiTieu = 0,
                HangVip = "VIP Khởi Đầu",
                DiemTichLuy = 0
            };
            _context.NguoiDungs.Add(newNguoiDung);
            await _context.SaveChangesAsync();

            newNguoiDung.MaGioiThieu = "REF-" + newNguoiDung.MaNguoiDung.ToString("D5");

            if (!string.IsNullOrWhiteSpace(maGioiThieu))
            {
                var refCodeClean = maGioiThieu.Trim().ToUpper();
                var referrer = await _context.NguoiDungs.FirstOrDefaultAsync(n => n.MaGioiThieu == refCodeClean);
                if (referrer != null && referrer.MaNguoiDung != newNguoiDung.MaNguoiDung)
                {
                    newNguoiDung.NguoiGioiThieuId = referrer.MaNguoiDung;
                    newNguoiDung.DiemTichLuy += 10000;
                    _context.LichSuDiemThuongs.Add(new LichSuDiemThuong
                    {
                        MaNguoiDung = newNguoiDung.MaNguoiDung,
                        SoDiem = 10000,
                        LoaiGiaoDich = "ChaoMungDangKy",
                        MoTa = $"Quà tặng chào mừng thành viên mới đăng ký qua mã giới thiệu ({referrer.MaGioiThieu})",
                        NgayGiaoDich = DateTime.Now
                    });
                    TempData["SuccessMessage"] = $"Đăng ký thành công! Bạn nhận ngay 10.000 điểm thưởng chào mừng từ người giới thiệu {referrer.HoTen}.";
                }
            }

            _context.NguoiDungs.Update(newNguoiDung);
            await _context.SaveChangesAsync();

            await _auditLogService.LogAsync("DANG_KY", $"Đăng ký tài khoản thành công: {newTaiKhoan.TenDangNhap} ({newTaiKhoan.Email})", "Tài khoản", null, newTaiKhoan.Email, "Thấp");

            HttpContext.Session.SetString("AdminUser", newTaiKhoan.TenDangNhap.Trim());
            HttpContext.Session.SetString("VaiTro", "Khách hàng");
            
            if (!string.IsNullOrEmpty(returnUrl) && Url.IsLocalUrl(returnUrl))
            {
                return Redirect(returnUrl);
            }
            return RedirectToAction("Index", "Home");
        }

        // =========================================================================
        // NHÓM 3: XÁC THỰC OAUTH 2.0 THẬT SỰ VỚI GOOGLE (CHÍNH THỨC)
        // =========================================================================

        /// <summary>
        /// GET: /Auth/GoogleLogin
        /// Khởi chạy luồng đăng nhập tài khoản Google thật sự qua OAuth 2.0 Authorization Code Flow
        /// </summary>
        [HttpGet]
        public async Task<IActionResult> GoogleLogin(string? returnUrl = null)
        {
            var (clientId, clientSecret) = await GetGoogleConfigAsync();
            if (string.IsNullOrWhiteSpace(clientId) || string.IsNullOrWhiteSpace(clientSecret))
            {
                if (HttpContext.Session.GetString("VaiTro") == "Quản trị viên")
                {
                    return RedirectToAction("OAuthSetup", new { provider = "Google", returnUrl });
                }
                TempData["Error"] = "Đăng nhập bằng Google hiện chưa được cấu hình. Vui lòng sử dụng tên đăng nhập và mật khẩu.";
                return RedirectToAction("Login", new { returnUrl });
            }

            var scheme = Request.Scheme;
            var host = Request.Host.Value;
            var redirectUri = $"{scheme}://{host}/Auth/GoogleCallback";

            var state = Guid.NewGuid().ToString("N");
            HttpContext.Session.SetString("OAuth_State", state);
            HttpContext.Session.SetString("OAuth_ReturnUrl", (!string.IsNullOrEmpty(returnUrl) && Url.IsLocalUrl(returnUrl)) ? returnUrl : "/");

            var googleAuthUrl = $"https://accounts.google.com/o/oauth2/v2/auth?" +
                                $"client_id={Uri.EscapeDataString(clientId)}" +
                                $"&redirect_uri={Uri.EscapeDataString(redirectUri)}" +
                                $"&response_type=code" +
                                $"&scope={Uri.EscapeDataString("openid email profile")}" +
                                $"&state={state}" +
                                $"&access_type=offline" +
                                $"&prompt=select_account";

            return Redirect(googleAuthUrl);
        }

        /// <summary>
        /// GET: /Auth/GoogleCallback
        /// Callback nhận mã Authorization Code thật từ máy chủ Google và trích xuất hồ sơ tài khoản
        /// </summary>
        [HttpGet]
        public async Task<IActionResult> GoogleCallback(string? code, string? state, string? error)
        {
            var returnUrl = HttpContext.Session.GetString("OAuth_ReturnUrl") ?? "/";
            var expectedState = HttpContext.Session.GetString("OAuth_State");
            HttpContext.Session.Remove("OAuth_State");
            HttpContext.Session.Remove("OAuth_ReturnUrl");

            if (!Url.IsLocalUrl(returnUrl))
            {
                returnUrl = "/";
            }

            if (!string.IsNullOrEmpty(error))
            {
                TempData["Error"] = $"Hủy đăng nhập Google: {error}";
                return RedirectToAction("Login", new { returnUrl });
            }

            if (string.IsNullOrEmpty(expectedState) || string.IsNullOrEmpty(state) || !string.Equals(state, expectedState, StringComparison.Ordinal))
            {
                TempData["Error"] = "Phiên xác thực Google không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.";
                return RedirectToAction("Login", new { returnUrl });
            }

            if (string.IsNullOrWhiteSpace(code))
            {
                TempData["Error"] = "Không nhận được mã xác thực Authorization Code từ Google.";
                return RedirectToAction("Login", new { returnUrl });
            }

            var (clientId, clientSecret) = await GetGoogleConfigAsync();
            if (string.IsNullOrWhiteSpace(clientId) || string.IsNullOrWhiteSpace(clientSecret))
            {
                TempData["Error"] = "Chưa hoàn thiện Google Client Secret trong hệ thống.";
                if (HttpContext.Session.GetString("VaiTro") == "Quản trị viên")
                {
                    return RedirectToAction("OAuthSetup", new { provider = "Google", returnUrl });
                }
                return RedirectToAction("Login", new { returnUrl });
            }

            var scheme = Request.Scheme;
            var host = Request.Host.Value;
            var redirectUri = $"{scheme}://{host}/Auth/GoogleCallback";

            try
            {
                var client = _httpClientFactory.CreateClient();

                // 1. Gửi POST đổi Authorization Code lấy Access Token từ Google OAuth Token Endpoint
                var tokenParams = new Dictionary<string, string>
                {
                    { "code", code },
                    { "client_id", clientId },
                    { "client_secret", clientSecret },
                    { "redirect_uri", redirectUri },
                    { "grant_type", "authorization_code" }
                };

                var tokenResponse = await client.PostAsync("https://oauth2.googleapis.com/token", new FormUrlEncodedContent(tokenParams));
                var tokenBody = await tokenResponse.Content.ReadAsStringAsync();

                if (!tokenResponse.IsSuccessStatusCode)
                {
                    TempData["Error"] = "Google từ chối cấp token. Hãy kiểm tra Client Secret hoặc Redirect URI đã khớp chính xác chưa.";
                    if (HttpContext.Session.GetString("VaiTro") == "Quản trị viên")
                    {
                        return RedirectToAction("OAuthSetup", new { provider = "Google", returnUrl });
                    }
                    return RedirectToAction("Login", new { returnUrl });
                }

                using var tokenDoc = JsonDocument.Parse(tokenBody);
                var accessToken = tokenDoc.RootElement.GetProperty("access_token").GetString();

                // 2. Gửi Access Token đến Google UserInfo Endpoint lấy thông tin tài khoản thật
                var request = new HttpRequestMessage(HttpMethod.Get, "https://www.googleapis.com/oauth2/v3/userinfo");
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
                var userInfoResponse = await client.SendAsync(request);

                if (!userInfoResponse.IsSuccessStatusCode)
                {
                    TempData["Error"] = "Không thể đọc thông tin người dùng từ Google UserInfo API.";
                    return RedirectToAction("Login", new { returnUrl });
                }

                var userInfoBody = await userInfoResponse.Content.ReadAsStringAsync();
                using var userDoc = JsonDocument.Parse(userInfoBody);
                var root = userDoc.RootElement;

                var sub = root.TryGetProperty("sub", out var sProp) ? sProp.GetString() : string.Empty;
                var email = root.TryGetProperty("email", out var eProp) ? eProp.GetString() : string.Empty;
                var name = root.TryGetProperty("name", out var nProp) ? nProp.GetString() : string.Empty;
                string? picture = root.TryGetProperty("picture", out var pProp) ? pProp.GetString() : null;

                if (string.IsNullOrWhiteSpace(email))
                {
                    TempData["Error"] = "Tài khoản Google của bạn không cung cấp Email.";
                    return RedirectToAction("Login", new { returnUrl });
                }

                return await ProcessOAuthUserAsync("Google", sub ?? email, email, name ?? email, picture, returnUrl);
            }
            catch (Exception ex)
            {
                TempData["Error"] = "Lỗi khi trao đổi xác thực với Google: " + ex.Message;
                return RedirectToAction("Login", new { returnUrl });
            }
        }

        /// <summary>
        /// POST: /Auth/GoogleOneTapCallback
        /// Nhận và xác thực ID Token chính chủ từ Google Identity Services (One-Tap / FedCM)
        /// </summary>
        [HttpPost]
        [Route("Auth/GoogleOneTapCallback")]
        public async Task<IActionResult> GoogleOneTapCallback([FromBody] OAuthCallbackDto dto)
        {
            if (dto == null || string.IsNullOrWhiteSpace(dto.Credential))
            {
                return Json(new { success = false, message = "Không nhận được Credential Token từ Google." });
            }

            try
            {
                var client = _httpClientFactory.CreateClient();
                // Xác thực token chính chủ với máy chủ Google TokenInfo
                var verifyUrl = $"https://oauth2.googleapis.com/tokeninfo?id_token={Uri.EscapeDataString(dto.Credential)}";
                var verifyResponse = await client.GetAsync(verifyUrl);

                if (!verifyResponse.IsSuccessStatusCode)
                {
                    return Json(new { success = false, message = "Token Google không hợp lệ hoặc đã hết hạn." });
                }

                var verifyJson = await verifyResponse.Content.ReadAsStringAsync();
                using var doc = JsonDocument.Parse(verifyJson);
                var root = doc.RootElement;

                var (configuredClientId, _) = await GetGoogleConfigAsync();
                var aud = root.TryGetProperty("aud", out var audProp) ? audProp.GetString() : string.Empty;
                if (string.IsNullOrWhiteSpace(configuredClientId) || !string.Equals(aud, configuredClientId, StringComparison.Ordinal))
                {
                    return Json(new { success = false, message = "Token Google không thuộc ứng dụng này." });
                }

                var sub = root.TryGetProperty("sub", out var sProp) ? sProp.GetString() : string.Empty;
                var email = root.TryGetProperty("email", out var eProp) ? eProp.GetString() : string.Empty;
                var name = root.TryGetProperty("name", out var nProp) ? nProp.GetString() : string.Empty;
                string? picture = root.TryGetProperty("picture", out var pProp) ? pProp.GetString() : null;

                if (string.IsNullOrWhiteSpace(email))
                {
                    return Json(new { success = false, message = "Tài khoản Google không trả về email hợp lệ." });
                }

                var (user, isNew) = await ProcessOAuthUserCoreAsync("Google", sub ?? email, email, name ?? email, picture);
                var safeRedirect = (!string.IsNullOrEmpty(dto.ReturnUrl) && Url.IsLocalUrl(dto.ReturnUrl)) ? dto.ReturnUrl : "/";

                return Json(new 
                { 
                    success = true, 
                    isNew, 
                    message = isNew ? "Đăng ký tài khoản Google thành công! Tặng bạn 10.000 điểm." : $"Chào mừng {user.HoTen} đã quay lại!",
                    redirectUrl = safeRedirect 
                });
            }
            catch (Exception ex)
            {
                return Json(new { success = false, message = "Lỗi xử lý Google: " + ex.Message });
            }
        }

        // =========================================================================
        // NHÓM 4: XÁC THỰC OAUTH THẬT SỰ VỚI FACEBOOK (META GRAPH API)
        // =========================================================================

        /// <summary>
        /// GET: /Auth/FacebookLogin
        /// Khởi chạy luồng đăng nhập Facebook thật sự qua Meta OAuth Dialog
        /// </summary>
        [HttpGet]
        public async Task<IActionResult> FacebookLogin(string? returnUrl = null)
        {
            var (appId, appSecret) = await GetFacebookConfigAsync();
            if (string.IsNullOrWhiteSpace(appId) || string.IsNullOrWhiteSpace(appSecret))
            {
                if (HttpContext.Session.GetString("VaiTro") == "Quản trị viên")
                {
                    return RedirectToAction("OAuthSetup", new { provider = "Facebook", returnUrl });
                }
                TempData["Error"] = "Đăng nhập bằng Facebook hiện chưa được cấu hình. Vui lòng sử dụng tên đăng nhập và mật khẩu.";
                return RedirectToAction("Login", new { returnUrl });
            }

            var scheme = Request.Scheme;
            var host = Request.Host.Value;
            var redirectUri = $"{scheme}://{host}/Auth/FacebookCallback";

            var state = Guid.NewGuid().ToString("N");
            HttpContext.Session.SetString("OAuth_State", state);
            HttpContext.Session.SetString("OAuth_ReturnUrl", (!string.IsNullOrEmpty(returnUrl) && Url.IsLocalUrl(returnUrl)) ? returnUrl : "/");

            var fbAuthUrl = $"https://www.facebook.com/v19.0/dialog/oauth?" +
                            $"client_id={Uri.EscapeDataString(appId)}" +
                            $"&redirect_uri={Uri.EscapeDataString(redirectUri)}" +
                            $"&scope={Uri.EscapeDataString("email,public_profile")}" +
                            $"&state={state}";

            return Redirect(fbAuthUrl);
        }

        /// <summary>
        /// GET: /Auth/FacebookCallback
        /// Callback nhận Authorization Code từ Facebook và trích xuất hồ sơ tài khoản qua Graph API
        /// </summary>
        [HttpGet]
        public async Task<IActionResult> FacebookCallback(string? code, string? state, string? error)
        {
            var returnUrl = HttpContext.Session.GetString("OAuth_ReturnUrl") ?? "/";
            var expectedState = HttpContext.Session.GetString("OAuth_State");
            HttpContext.Session.Remove("OAuth_State");
            HttpContext.Session.Remove("OAuth_ReturnUrl");

            if (!Url.IsLocalUrl(returnUrl))
            {
                returnUrl = "/";
            }

            if (!string.IsNullOrEmpty(error))
            {
                TempData["Error"] = $"Hủy xác thực Facebook: {error}";
                return RedirectToAction("Login", new { returnUrl });
            }

            if (string.IsNullOrEmpty(expectedState) || string.IsNullOrEmpty(state) || !string.Equals(state, expectedState, StringComparison.Ordinal))
            {
                TempData["Error"] = "Phiên xác thực Facebook không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.";
                return RedirectToAction("Login", new { returnUrl });
            }

            if (string.IsNullOrWhiteSpace(code))
            {
                TempData["Error"] = "Không nhận được mã xác thực Authorization Code từ Facebook.";
                return RedirectToAction("Login", new { returnUrl });
            }

            var (appId, appSecret) = await GetFacebookConfigAsync();
            if (string.IsNullOrWhiteSpace(appId) || string.IsNullOrWhiteSpace(appSecret))
            {
                TempData["Error"] = "Chưa hoàn thiện Facebook App Secret trong hệ thống.";
                if (HttpContext.Session.GetString("VaiTro") == "Quản trị viên")
                {
                    return RedirectToAction("OAuthSetup", new { provider = "Facebook", returnUrl });
                }
                return RedirectToAction("Login", new { returnUrl });
            }

            var scheme = Request.Scheme;
            var host = Request.Host.Value;
            var redirectUri = $"{scheme}://{host}/Auth/FacebookCallback";

            try
            {
                var client = _httpClientFactory.CreateClient();

                // 1. Đổi code lấy User Access Token qua Meta Graph API
                var tokenUrl = $"https://graph.facebook.com/v19.0/oauth/access_token?" +
                               $"client_id={Uri.EscapeDataString(appId)}" +
                               $"&redirect_uri={Uri.EscapeDataString(redirectUri)}" +
                               $"&client_secret={Uri.EscapeDataString(appSecret)}" +
                               $"&code={Uri.EscapeDataString(code)}";

                var tokenResponse = await client.GetAsync(tokenUrl);
                var tokenBody = await tokenResponse.Content.ReadAsStringAsync();

                if (!tokenResponse.IsSuccessStatusCode)
                {
                    TempData["Error"] = "Facebook từ chối cấp Access Token. Vui lòng kiểm tra App Secret hoặc Valid OAuth Redirect URI.";
                    if (HttpContext.Session.GetString("VaiTro") == "Quản trị viên")
                    {
                        return RedirectToAction("OAuthSetup", new { provider = "Facebook", returnUrl });
                    }
                    return RedirectToAction("Login", new { returnUrl });
                }

                using var tokenDoc = JsonDocument.Parse(tokenBody);
                var accessToken = tokenDoc.RootElement.GetProperty("access_token").GetString();

                // 2. Lấy thông tin tài khoản Facebook từ Graph API /me
                var meUrl = $"https://graph.facebook.com/me?fields=id,name,email,picture.width(200).height(200)&access_token={accessToken}";
                var meResponse = await client.GetAsync(meUrl);

                if (!meResponse.IsSuccessStatusCode)
                {
                    TempData["Error"] = "Không thể lấy thông tin hồ sơ từ tài khoản Facebook.";
                    return RedirectToAction("Login", new { returnUrl });
                }

                var meBody = await meResponse.Content.ReadAsStringAsync();
                using var meDoc = JsonDocument.Parse(meBody);
                var root = meDoc.RootElement;

                var id = root.GetProperty("id").GetString() ?? string.Empty;
                var name = root.TryGetProperty("name", out var nProp) ? nProp.GetString() : "Người dùng Facebook";
                var email = root.TryGetProperty("email", out var eProp) ? eProp.GetString() : $"{id}@facebook.com";

                string? picture = null;
                if (root.TryGetProperty("picture", out var picProp) &&
                    picProp.TryGetProperty("data", out var dataProp) &&
                    dataProp.TryGetProperty("url", out var urlProp))
                {
                    picture = urlProp.GetString();
                }

                return await ProcessOAuthUserAsync("Facebook", id, email ?? $"{id}@facebook.com", name ?? "Người dùng Facebook", picture, returnUrl);
            }
            catch (Exception ex)
            {
                TempData["Error"] = "Lỗi khi trao đổi xác thực với Facebook: " + ex.Message;
                return RedirectToAction("Login", new { returnUrl });
            }
        }

        // =========================================================================
        // NHÓM 5: TRUNG TÂM CẤU HÌNH & HỖ TRỢ XÁC THỰC OAUTH THẬT SỰ
        // =========================================================================

        /// <summary>
        /// GET: /Auth/OAuthSetup
        /// Trung tâm hỗ trợ cấu hình Client ID & Secret để kích hoạt đăng nhập Google / Facebook thật
        /// </summary>
        [HttpGet]
        public async Task<IActionResult> OAuthSetup(string provider = "Google", string? returnUrl = null)
        {
            if (HttpContext.Session.GetString("VaiTro") != "Quản trị viên")
            {
                TempData["Error"] = "Chỉ quản trị viên mới có quyền truy cập cấu hình OAuth.";
                return RedirectToAction("Login", new { returnUrl });
            }

            var (googleClientId, googleClientSecret) = await GetGoogleConfigAsync();
            var (facebookAppId, facebookAppSecret) = await GetFacebookConfigAsync();

            var scheme = Request.Scheme;
            var host = Request.Host.Value;

            ViewBag.Provider = provider;
            ViewBag.ReturnUrl = returnUrl ?? "/";
            ViewBag.GoogleClientId = googleClientId;
            ViewBag.GoogleClientSecret = googleClientSecret;
            ViewBag.FacebookAppId = facebookAppId;
            ViewBag.FacebookAppSecret = facebookAppSecret;
            ViewBag.GoogleRedirectUri = $"{scheme}://{host}/Auth/GoogleCallback";
            ViewBag.FacebookRedirectUri = $"{scheme}://{host}/Auth/FacebookCallback";

            return View();
        }

        /// <summary>
        /// POST: /Auth/SaveOAuthCredentials
        /// Cho phép thiết lập nhanh Client ID & Secret ngay từ trang OAuthSetup (chỉ Admin)
        /// </summary>
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> SaveOAuthCredentials(
            string provider, 
            string? googleClientId, string? googleClientSecret,
            string? facebookAppId, string? facebookAppSecret,
            string? returnUrl = null)
        {
            if (HttpContext.Session.GetString("VaiTro") != "Quản trị viên")
            {
                return Unauthorized();
            }

            if (provider == "Google")
            {
                await SetConfigValueAsync("Google_ClientId", googleClientId?.Trim() ?? string.Empty, "Google OAuth 2.0 Client ID");
                await SetConfigValueAsync("Google_ClientSecret", googleClientSecret?.Trim() ?? string.Empty, "Google OAuth 2.0 Client Secret");
            }
            else
            {
                await SetConfigValueAsync("Facebook_AppId", facebookAppId?.Trim() ?? string.Empty, "Facebook OAuth App ID");
                await SetConfigValueAsync("Facebook_AppSecret", facebookAppSecret?.Trim() ?? string.Empty, "Facebook OAuth App Secret");
            }

            await _context.SaveChangesAsync();
            TempData["SuccessMessage"] = $"Đã lưu thông tin OAuth thật cho {provider}! Bạn có thể nhấn 'Đăng nhập ngay' bên dưới.";

            return RedirectToAction("OAuthSetup", new { provider, returnUrl });
        }

        /// <summary>
        /// GET: /Auth/OAuthDemo (Chuyển hướng an toàn về Login hoặc OAuthSetup cho Admin)
        /// </summary>
        [HttpGet]
        public IActionResult OAuthDemo(string provider = "Google", string? returnUrl = null)
        {
            if (HttpContext.Session.GetString("VaiTro") == "Quản trị viên")
            {
                return RedirectToAction("OAuthSetup", new { provider, returnUrl });
            }
            return RedirectToAction("Login", new { returnUrl });
        }

        /// <summary>
        /// POST: /Auth/FastOAuthLogin — Đã vô hiệu hóa để ngăn đăng nhập giả mạo khi đưa lên Web Public
        /// </summary>
        [HttpPost]
        [ValidateAntiForgeryToken]
        public IActionResult FastOAuthLogin()
        {
            return Forbid();
        }

        // =========================================================================
        // HELPER FUNCTIONS: XỬ LÝ ĐỒNG BỘ TÀI KHOẢN & CẤU HÌNH HỆ THỐNG
        // =========================================================================

        private async Task<IActionResult> ProcessOAuthUserAsync(string provider, string oauthId, string email, string name, string? avatar, string? returnUrl)
        {
            var (user, isNew) = await ProcessOAuthUserCoreAsync(provider, oauthId, email, name, avatar);

            if (user.TrangThai == "Bị khóa")
            {
                TempData["Error"] = "Tài khoản của bạn đã bị khóa. Vui lòng liên hệ hỗ trợ.";
                return RedirectToAction("Login");
            }

            if (isNew)
            {
                TempData["SuccessMessage"] = $"Chào mừng bạn đến với Fashion Store! Tài khoản {user.TenDangNhap} đã được tạo thành công kèm 10.000 điểm chào mừng.";
            }
            else
            {
                TempData["SuccessMessage"] = $"Đăng nhập bằng tài khoản {provider} thành công! Xin chào {user.HoTen}.";
            }

            if (!string.IsNullOrEmpty(returnUrl) && Url.IsLocalUrl(returnUrl))
            {
                return Redirect(returnUrl);
            }
            return user.VaiTro?.Trim() == "Quản trị viên" ? RedirectToAction("Dashboard", "Home") : RedirectToAction("Index", "Home");
        }

        private async Task<(TaiKhoan user, bool isNew)> ProcessOAuthUserCoreAsync(string provider, string oauthId, string email, string name, string? avatar)
        {
            provider = string.IsNullOrWhiteSpace(provider) ? "Google" : provider.Trim();
            email = email.Trim().ToLower();
            name = string.IsNullOrWhiteSpace(name) ? email.Split('@')[0] : name.Trim();

            // 1. Kiểm tra tài khoản đã tồn tại qua Email hoặc cặp Provider + OAuthId
            var user = await _context.TaiKhoans
                .Include(t => t.NguoiDung)
                .FirstOrDefaultAsync(t => (t.OAuthProvider == provider && t.OAuthId == oauthId) || t.Email.ToLower() == email);

            if (user != null)
            {
                // Cập nhật thông tin OAuth nếu chưa có
                if (string.IsNullOrEmpty(user.OAuthProvider))
                {
                    user.OAuthProvider = provider;
                    user.OAuthId = oauthId;
                }
                _context.TaiKhoans.Update(user);

                // Đảm bảo có hồ sơ NguoiDung
                if (user.NguoiDung == null)
                {
                    var nd = new NguoiDung
                    {
                        MaTaiKhoan = user.MaTaiKhoan,
                        HoTen = user.HoTen,
                        TongChiTieu = 0,
                        HangVip = "VIP Khởi Đầu",
                        DiemTichLuy = 5000,
                        MaGioiThieu = "REF-" + user.MaTaiKhoan.ToString("D5"),
                        AnhDaiDien = avatar
                    };
                    _context.NguoiDungs.Add(nd);
                }
                else if (!string.IsNullOrEmpty(avatar) && string.IsNullOrEmpty(user.NguoiDung.AnhDaiDien))
                {
                    user.NguoiDung.AnhDaiDien = avatar;
                    _context.NguoiDungs.Update(user.NguoiDung);
                }

                await _context.SaveChangesAsync();

                // Lưu Session
                HttpContext.Session.SetString("AdminUser", user.TenDangNhap.Trim());
                HttpContext.Session.SetString("VaiTro", user.VaiTro?.Trim() ?? "Khách hàng");

                await _auditLogService.LogAsync("DANG_NHAP_OAUTH_THAT", $"Đăng nhập thành công bằng tài khoản {provider} thật: {user.TenDangNhap} ({user.Email})", "Bảo mật", null, user.Email, "Thấp");

                return (user, false);
            }

            // 2. Tự động sinh tên đăng nhập duy nhất cho tài khoản mới
            string baseUsername = email.Split('@')[0].Replace(".", "").Replace("-", "").Replace("_", "");
            if (baseUsername.Length > 18) baseUsername = baseUsername[..18];
            string uniqueUsername = baseUsername;
            int counter = 1;
            while (await _context.TaiKhoans.AnyAsync(t => t.TenDangNhap.ToLower() == uniqueUsername.ToLower()))
            {
                uniqueUsername = $"{baseUsername}{counter++}";
            }

            var newTaiKhoan = new TaiKhoan
            {
                TenDangNhap = uniqueUsername,
                MatKhau = PasswordHasherService.HashPassword(Guid.NewGuid().ToString("N")),
                Email = email,
                HoTen = name,
                VaiTro = "Khách hàng",
                TrangThai = "Hoạt động",
                OAuthProvider = provider,
                OAuthId = oauthId,
                NgayTao = DateTime.Now
            };
            _context.TaiKhoans.Add(newTaiKhoan);
            await _context.SaveChangesAsync();

            // Khởi tạo Hồ sơ người dùng & Tặng ngay 10.000 điểm chào mừng
            var newNguoiDung = new NguoiDung
            {
                MaTaiKhoan = newTaiKhoan.MaTaiKhoan,
                HoTen = name,
                TongChiTieu = 0,
                HangVip = "VIP Khởi Đầu",
                DiemTichLuy = 10000,
                AnhDaiDien = avatar
            };
            _context.NguoiDungs.Add(newNguoiDung);
            await _context.SaveChangesAsync();

            newNguoiDung.MaGioiThieu = "REF-" + newNguoiDung.MaNguoiDung.ToString("D5");
            _context.NguoiDungs.Update(newNguoiDung);

            // Ghi nhận sổ cái lịch sử điểm thưởng
            _context.LichSuDiemThuongs.Add(new LichSuDiemThuong
            {
                MaNguoiDung = newNguoiDung.MaNguoiDung,
                SoDiem = 10000,
                LoaiGiaoDich = "ChaoMungOAuth",
                MoTa = $"Quà tặng chào mừng +10.000 điểm khi đăng nhập tài khoản thật qua {provider}",
                NgayGiaoDich = DateTime.Now
            });
            await _context.SaveChangesAsync();

            // Lưu Session
            HttpContext.Session.SetString("AdminUser", newTaiKhoan.TenDangNhap.Trim());
            HttpContext.Session.SetString("VaiTro", "Khách hàng");

            await _auditLogService.LogAsync("DANG_KY_OAUTH_THAT", $"Đăng ký thành công bằng tài khoản {provider} thật: {newTaiKhoan.TenDangNhap} ({newTaiKhoan.Email})", "Bảo mật", null, newTaiKhoan.Email, "Trung bình");

            return (newTaiKhoan, true);
        }

        private async Task PopulateLoginViewBagsAsync(string? returnUrl)
        {
            ViewBag.ReturnUrl = returnUrl;
            var (googleClientId, _) = await GetGoogleConfigAsync();
            var (facebookAppId, _) = await GetFacebookConfigAsync();
            ViewBag.GoogleClientId = googleClientId;
            ViewBag.FacebookAppId = facebookAppId;

            var enableQuickLogin = IsQuickLoginEnabled();
            ViewBag.EnableQuickLogin = enableQuickLogin;
            if (enableQuickLogin)
            {
                var adminAccount = await FindQuickLoginAccountAsync("admin");
                var customerAccount = await FindQuickLoginAccountAsync("customer");
                ViewBag.QuickAdminUsername = adminAccount?.TenDangNhap.Trim();
                ViewBag.QuickCustomerUsername = customerAccount?.TenDangNhap.Trim();
            }
        }

        private bool IsQuickLoginEnabled()
        {
            var configFlag = _configuration["Auth:EnableQuickLogin"];
            if (!string.IsNullOrWhiteSpace(configFlag) && bool.TryParse(configFlag, out var enabled))
            {
                return enabled;
            }
            return _environment.IsDevelopment();
        }

        private async Task<TaiKhoan?> FindQuickLoginAccountAsync(string normalizedRole)
        {
            var (targetRole, preferredUsername) = normalizedRole switch
            {
                "admin" => ("Quản trị viên", "admin"),
                "customer" => ("Khách hàng", "khachhang"),
                _ => (string.Empty, string.Empty)
            };

            if (string.IsNullOrEmpty(targetRole))
            {
                return null;
            }

            var preferred = await _context.TaiKhoans
                .FirstOrDefaultAsync(t => t.TrangThai != "Bị khóa"
                    && t.TenDangNhap.Trim() == preferredUsername
                    && t.VaiTro != null
                    && t.VaiTro.Trim() == targetRole);

            if (preferred != null)
            {
                return preferred;
            }

            return await _context.TaiKhoans
                .Where(t => t.TrangThai != "Bị khóa"
                    && t.VaiTro != null
                    && t.VaiTro.Trim() == targetRole)
                .OrderBy(t => t.MaTaiKhoan)
                .FirstOrDefaultAsync();
        }

        private async Task<(string clientId, string clientSecret)> GetGoogleConfigAsync()
        {
            var clientIdDb = await _context.CauHinhHeThongs.FirstOrDefaultAsync(x => x.Key == "Google_ClientId");
            var clientSecretDb = await _context.CauHinhHeThongs.FirstOrDefaultAsync(x => x.Key == "Google_ClientSecret");

            var clientId = !string.IsNullOrWhiteSpace(clientIdDb?.Value) 
                ? clientIdDb.Value.Trim() 
                : (_configuration["Authentication:Google:ClientId"]?.Trim() ?? string.Empty);

            var clientSecret = !string.IsNullOrWhiteSpace(clientSecretDb?.Value) 
                ? clientSecretDb.Value.Trim() 
                : (_configuration["Authentication:Google:ClientSecret"]?.Trim() ?? string.Empty);

            return (clientId, clientSecret);
        }

        private async Task<(string appId, string appSecret)> GetFacebookConfigAsync()
        {
            var appIdDb = await _context.CauHinhHeThongs.FirstOrDefaultAsync(x => x.Key == "Facebook_AppId");
            var appSecretDb = await _context.CauHinhHeThongs.FirstOrDefaultAsync(x => x.Key == "Facebook_AppSecret");

            var appId = !string.IsNullOrWhiteSpace(appIdDb?.Value) 
                ? appIdDb.Value.Trim() 
                : (_configuration["Authentication:Facebook:AppId"]?.Trim() ?? string.Empty);

            var appSecret = !string.IsNullOrWhiteSpace(appSecretDb?.Value) 
                ? appSecretDb.Value.Trim() 
                : (_configuration["Authentication:Facebook:AppSecret"]?.Trim() ?? string.Empty);

            return (appId, appSecret);
        }

        private async Task SetConfigValueAsync(string key, string value, string? description)
        {
            var existing = await _context.CauHinhHeThongs.FirstOrDefaultAsync(x => x.Key == key);
            if (existing != null)
            {
                existing.Value = value;
                if (!string.IsNullOrEmpty(description)) existing.Description = description;
                _context.CauHinhHeThongs.Update(existing);
            }
            else
            {
                _context.CauHinhHeThongs.Add(new CauHinhHeThong
                {
                    Key = key,
                    Value = value,
                    Description = description
                });
            }
        }
    }
}
