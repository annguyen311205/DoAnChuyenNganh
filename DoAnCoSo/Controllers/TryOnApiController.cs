using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using DoAnCoSo.Data;
using DoAnCoSo.Models;
using DoAnCoSo.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace DoAnCoSo.Controllers
{
    /// <summary>
    /// API phụ trợ cho Phòng thử đồ 3D:
    ///  - POST /api/tryon3d/add-outfit : thêm cả bộ đang mặc vào giỏ hàng (nút "Mua cả bộ").
    ///  - POST /api/tryon3d/ai-photo   : nhờ Gemini vẽ ảnh người mẫu thật mặc đúng bộ đồ đang phối.
    /// </summary>
    [ApiController]
    public class TryOnApiController : ControllerBase
    {
        private const int MaxItemsPerOutfit = 5;
        private const int MaxAiPhotosPerSessionPerDay = 10;
        private const int MaxAiPhotosPerIpPerDay = 30;
        private const string PromptVersion = "v1";

        private static readonly string[] DefaultImageModels =
        {
            "gemini-2.5-flash-image",
            "gemini-3.1-flash-image-preview"
        };

        private static readonly JsonSerializerOptions JsonOptions = new()
        {
            DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull
        };

        private readonly ApplicationDbContext _context;
        private readonly GeminiService _gemini;
        private readonly IHttpClientFactory _httpFactory;
        private readonly IWebHostEnvironment _env;
        private readonly IMemoryCache _memory;
        private readonly ILogger<TryOnApiController> _logger;

        public TryOnApiController(
            ApplicationDbContext context,
            GeminiService gemini,
            IHttpClientFactory httpFactory,
            IWebHostEnvironment env,
            IMemoryCache memory,
            ILogger<TryOnApiController> logger)
        {
            _context = context;
            _gemini = gemini;
            _httpFactory = httpFactory;
            _env = env;
            _memory = memory;
            _logger = logger;
        }

        // =====================================================================
        // 1) MUA CẢ BỘ
        // =====================================================================

        public class OutfitCartItem
        {
            public int MaBienThe { get; set; }
            public int SoLuong { get; set; } = 1;
        }

        [HttpPost("/api/tryon3d/add-outfit")]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> AddOutfitToCart([FromBody] List<OutfitCartItem>? items)
        {
            var cart = await GetOrCreateCartAsync();
            if (cart == null)
            {
                return Ok(new
                {
                    success = false,
                    message = "Vui lòng đăng nhập để thêm bộ đồ vào giỏ hàng.",
                    redirectUrl = Url.Action("Login", "Auth")
                });
            }

            var wanted = (items ?? new List<OutfitCartItem>())
                .Where(i => i != null && i.MaBienThe > 0)
                .GroupBy(i => i.MaBienThe)
                .Select(g => new { MaBienThe = g.Key, SoLuong = Math.Clamp(g.Sum(x => x.SoLuong), 1, 10) })
                .Take(MaxItemsPerOutfit)
                .ToList();

            if (wanted.Count == 0)
            {
                return Ok(new { success = false, message = "Chưa có món nào để thêm vào giỏ." });
            }

            var ids = wanted.Select(w => w.MaBienThe).ToList();
            var variants = await _context.BienTheSanPhams
                .AsNoTracking()
                .Include(b => b.SanPham)
                .Where(b => ids.Contains(b.MaBienThe))
                .ToListAsync();

            var stock = await _context.KhoHangs
                .AsNoTracking()
                .Where(k => ids.Contains(k.MaBienThe))
                .GroupBy(k => k.MaBienThe)
                .Select(g => new { MaBienThe = g.Key, Ton = g.Sum(x => x.SoLuongTon) })
                .ToDictionaryAsync(x => x.MaBienThe, x => x.Ton);

            var added = 0;
            var skipped = new List<string>();

            foreach (var w in wanted)
            {
                var v = variants.FirstOrDefault(x => x.MaBienThe == w.MaBienThe);
                var p = v?.SanPham;
                if (v == null || p == null || !(p.TrangThai == "Đang bán" || p.TrangThai == "DangBan"))
                {
                    skipped.Add("1 món không còn bán");
                    continue;
                }

                var inCart = cart.ChiTietGioHangs.FirstOrDefault(c => c.MaBienThe == w.MaBienThe);
                var ton = stock.TryGetValue(w.MaBienThe, out var t) ? t : 0;
                if (stock.Count > 0 && ton < (inCart?.SoLuong ?? 0) + w.SoLuong)
                {
                    skipped.Add($"{p.TenSanPham} ({v.KichCo}) hết hàng");
                    continue;
                }

                if (inCart != null)
                {
                    inCart.SoLuong += w.SoLuong;
                }
                else
                {
                    var line = new ChiTietGioHang { MaGioHang = cart.MaGioHang, MaBienThe = w.MaBienThe, SoLuong = w.SoLuong };
                    _context.ChiTietGioHangs.Add(line);
                    cart.ChiTietGioHangs.Add(line);
                }
                added++;
            }

            if (added == 0)
            {
                return Ok(new { success = false, message = "Không thêm được món nào: " + string.Join(", ", skipped) + "." });
            }

            cart.NgayCapNhat = DateTime.Now;
            cart.DaGuiNhacNho = false;
            await _context.SaveChangesAsync();

            var cartCount = await _context.ChiTietGioHangs
                .Where(c => c.MaGioHang == cart.MaGioHang)
                .SumAsync(c => c.SoLuong);

            var msg = $"Đã thêm {added} món vào giỏ hàng.";
            if (skipped.Count > 0) msg += " Bỏ qua: " + string.Join(", ", skipped) + ".";
            return Ok(new { success = true, message = msg, cartCount });
        }

        private async Task<GioHang?> GetOrCreateCartAsync()
        {
            var username = HttpContext.Session.GetString("AdminUser");
            if (string.IsNullOrEmpty(username)) return null;

            var user = await _context.TaiKhoans
                .Include(t => t.NguoiDung)
                .FirstOrDefaultAsync(t => t.TenDangNhap == username);
            if (user?.NguoiDung == null) return null;

            var cart = await _context.GioHangs
                .Include(g => g.ChiTietGioHangs)
                .FirstOrDefaultAsync(g => g.MaNguoiDung == user.NguoiDung.MaNguoiDung);

            if (cart == null)
            {
                cart = new GioHang { MaNguoiDung = user.NguoiDung.MaNguoiDung, NgayTao = DateTime.Now, TrangThai = "HoatDong" };
                _context.GioHangs.Add(cart);
                await _context.SaveChangesAsync();
            }
            return cart;
        }

        // =====================================================================
        // 2) ẢNH NGƯỜI MẪU THẬT BẰNG AI (Gemini image)
        // =====================================================================

        public class AiPhotoRequest
        {
            public string? Gender { get; set; }
            public List<int>? VariantIds { get; set; }
            public int HeightCm { get; set; } = 170;
            public int WeightKg { get; set; } = 60;
            /// <summary>Ảnh chụp màn hình người mẫu 3D (data URL JPEG/PNG) - chỉ dùng làm gợi ý dáng đứng.</summary>
            public string? Snapshot { get; set; }
        }

        /// <summary>Danh sách ảnh cho "Chế độ ảnh thật" (người mẫu mặc từng cặp áo + quần).</summary>
        [HttpGet("/api/tryon3d/photos")]
        [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
        public async Task<IActionResult> GetPhotoLooks()
        {
            var photos = await TryOnPhotoService.GetAllAsync(_context);
            return Ok(new
            {
                success = true,
                photos = photos
                    .Where(p => !string.IsNullOrWhiteSpace(p.Image))
                    .Select(p => PhotoDto(p))
            });
        }

        /// <summary>Phòng thử đồ hỏi xem có hiện nút "Ảnh thật bằng AI" hay không.</summary>
        [HttpGet("/api/tryon3d/ai-photo/status")]
        [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
        public async Task<IActionResult> AiPhotoStatus(CancellationToken ct)
        {
            var hf = await GetHfSettingsAsync(ct);
            return Ok(new
            {
                enabled = !hf.Enabled && await IsAiPhotoEnabledAsync(ct),
                autoPhoto = hf.Enabled,
                autoGenders = hf.BaseImages.Where(kv => !string.IsNullOrEmpty(kv.Value)).Select(kv => kv.Key).ToArray(),
                autoBases = hf.Enabled ? hf.BaseImages : new Dictionary<string, string>(),
                autoExclude = hf.Enabled ? (await TryOnPhotoService.GetAiExcludedIdsAsync(_context)).ToArray() : Array.Empty<int>()
            });
        }

        // =====================================================================
        // 3) TỰ TẠO ẢNH PHỐI THẬT BẰNG AI MIỄN PHÍ (Hugging Face OOTDiffusion)
        // =====================================================================

        private static readonly SemaphoreSlim HfGate = new(1, 1);

        public class HfSettings
        {
            public bool Enabled { get; set; }
            public string? Token { get; set; }
            public string? Space { get; set; }
            public Dictionary<string, string> BaseImages { get; set; } = new();
        }

        private async Task<HfSettings> GetHfSettingsAsync(CancellationToken ct)
        {
            var keys = new[] { "TryOn_Hf_Enabled", "TryOn_Hf_Token", "TryOn_Hf_Space", "TryOn_BaseModel_male", "TryOn_BaseModel_female" };
            var rows = await _context.CauHinhHeThongs.AsNoTracking()
                .Where(x => keys.Contains(x.Key))
                .ToListAsync(ct);
            string? Get(string k) => rows.FirstOrDefault(r => r.Key == k)?.Value?.Trim();
            return new HfSettings
            {
                Enabled = string.Equals(Get("TryOn_Hf_Enabled"), "true", StringComparison.OrdinalIgnoreCase),
                Token = Get("TryOn_Hf_Token"),
                Space = Get("TryOn_Hf_Space"),
                BaseImages = new Dictionary<string, string>
                {
                    ["male"] = Get("TryOn_BaseModel_male") ?? "",
                    ["female"] = Get("TryOn_BaseModel_female") ?? ""
                }
            };
        }

        public class AutoPhotoRequest
        {
            public string? Gender { get; set; }
            public List<int>? VariantIds { get; set; }
            /// <summary>true = ảnh cũ bị lỗi, tạo lại bằng hạt giống ngẫu nhiên</summary>
            public bool Regenerate { get; set; }
        }

        [HttpPost("/api/tryon3d/auto-photo")]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> AutoPhoto([FromBody] AutoPhotoRequest? req, CancellationToken ct)
        {
            var hf = await GetHfSettingsAsync(ct);
            if (!hf.Enabled)
                return Ok(new { success = false, code = "disabled", message = "Tính năng tự tạo ảnh AI đang tắt." });

            var gender = string.Equals(req?.Gender, "male", StringComparison.OrdinalIgnoreCase) ? "male" : "female";
            var baseImage = await ReadLocalImageAsync(hf.BaseImages.GetValueOrDefault(gender), ct);
            if (baseImage == null)
            {
                var gName = gender == "male" ? "nam" : "nữ";
                return Ok(new
                {
                    success = false,
                    code = "no_base",
                    message = string.IsNullOrWhiteSpace(hf.BaseImages.GetValueOrDefault(gender))
                        ? $"Cửa hàng chưa tải ảnh người mẫu gốc ({gName})."
                        : $"Không đọc được ảnh người mẫu gốc ({gName}). Hãy tải lại ảnh JPG/PNG dưới 15 MB."
                });
            }

            var ids = (req?.VariantIds ?? new List<int>()).Where(i => i > 0).Distinct().Take(3).ToList();
            var variants = await _context.BienTheSanPhams.AsNoTracking()
                .Include(b => b.SanPham).ThenInclude(p => p!.LoaiSanPham)
                .Where(b => ids.Contains(b.MaBienThe))
                .ToListAsync(ct);

            BienTheSanPham? top = null, bottom = null, full = null;
            foreach (var v in variants.Where(v => v.SanPham != null && v.SanPham.ChoPhepThu3D))
            {
                var p = v.SanPham!;
                var (_, defSlot, _, _, _, _) = TryOn3DSeedHelper.Classify(p.TenSanPham, p.LoaiSanPham?.TenLoaiSanPham, p.MoTa);
                var slot = string.IsNullOrWhiteSpace(p.ViTriMac3D) ? (defSlot ?? "top") : p.ViTriMac3D;
                if (slot == "full_body") full = v;
                else if (slot == "bottom") bottom = v;
                else top = v;
            }
            if (full != null) { top = null; bottom = null; }
            if (top == null && bottom == null && full == null)
                return Ok(new { success = false, message = "Hãy chọn áo, quần hoặc đầm trước." });

            int? topId = top?.MaSanPham, bottomId = bottom?.MaSanPham, fullId = full?.MaSanPham;

            var excluded = await TryOnPhotoService.GetAiExcludedIdsAsync(_context);
            var blocked = new[] { top, bottom, full }.FirstOrDefault(v => v != null && excluded.Contains(v.MaSanPham));
            if (blocked != null)
                return Ok(new { success = false, code = "excluded", message = $"\"{blocked.SanPham?.TenSanPham}\" hiển thị đẹp hơn ở chế độ 3D." });

            // Bộ này đã có ảnh (do admin tải hoặc AI tạo trước đó) thì trả về luôn
            var photos = await TryOnPhotoService.GetAllAsync(_context);
            var existing = photos.FirstOrDefault(p => p.Gender == gender && p.TopId == topId && p.BottomId == bottomId && p.FullId == fullId);
            var regenerate = req?.Regenerate == true && existing != null && existing.Ai;
            if (existing != null && !regenerate && System.IO.File.Exists(WebFile(existing.Image)))
                return Ok(new { success = true, cached = true, photo = PhotoDto(existing) });
            var seed = regenerate ? Random.Shared.Next(1, 1_000_000) : 42;

            // Giới hạn lượt
            var today = DateTime.Now.ToString("yyyyMMdd");
            var sessionKey = $"AutoPhoto_{today}";
            var sessionCount = HttpContext.Session.GetInt32(sessionKey) ?? 0;
            var ip = HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
            var ipKey = $"autophoto:{today}:{ip}";
            var ipCount = _memory.TryGetValue(ipKey, out int ic) ? ic : 0;
            if (sessionCount >= MaxAiPhotosPerSessionPerDay || ipCount >= MaxAiPhotosPerIpPerDay)
                return Ok(new { success = false, code = "limit", message = "Bạn đã dùng hết lượt tạo ảnh AI hôm nay. Các bộ đã có ảnh vẫn xem được bình thường." });

            async Task<(byte[] Bytes, string Mime)?> GarmentImage(BienTheSanPham v) =>
                await ReadLocalImageAsync(string.IsNullOrWhiteSpace(v.HinhAnh) ? v.SanPham!.HinhAnh : v.HinhAnh, ct)
                ?? await ReadLocalImageAsync(v.SanPham!.HinhAnh, ct);

            var service = new HfTryOnService(_httpFactory, _logger);
            var cacheFolder = Path.Combine(_env.WebRootPath, "images", "ai-tryon");
            Directory.CreateDirectory(cacheFolder);

            if (!await HfGate.WaitAsync(TimeSpan.FromSeconds(60), ct))
                return Ok(new { success = false, code = "busy", message = "Đang có người khác tạo ảnh AI. Vui lòng thử lại sau ít giây." });
            try
            {
                (byte[] Bytes, string Mime) current = (baseImage.Value.Bytes, baseImage.Value.Mime);

                if (full != null)
                {
                    var g = await GarmentImage(full) ?? throw new HfTryOnException(NoImageMsg(full));
                    current = await service.TryOnAsync(hf.Space, hf.Token, current.Bytes, current.Mime, g.Bytes, g.Mime, "Dress", ct, seed);
                }
                else
                {
                    if (top != null)
                    {
                        // Bước 1: người mẫu gốc mặc áo (lưu tạm để các bộ khác cùng áo dùng lại, đỡ tốn lượt)
                        var stepKey = Sha256Hex($"hf1|{gender}|{hf.BaseImages[gender]}|top|{top.MaBienThe}")[..20];
                        var stepFile = Path.Combine(cacheFolder, $"hf_{stepKey}.png");
                        if (!regenerate && System.IO.File.Exists(stepFile))
                        {
                            current = (await System.IO.File.ReadAllBytesAsync(stepFile, ct), "image/png");
                        }
                        else
                        {
                            var g = await GarmentImage(top) ?? throw new HfTryOnException(NoImageMsg(top));
                            current = await service.TryOnAsync(hf.Space, hf.Token, current.Bytes, current.Mime, g.Bytes, g.Mime, "Upper-body", ct, seed);
                            await System.IO.File.WriteAllBytesAsync(stepFile, current.Bytes, ct);
                        }
                    }
                    if (bottom != null)
                    {
                        // Bước 2: mặc quần lên ảnh vừa có
                        var g = await GarmentImage(bottom) ?? throw new HfTryOnException(NoImageMsg(bottom));
                        current = await service.TryOnAsync(hf.Space, hf.Token, current.Bytes, current.Mime, g.Bytes, g.Mime, "Lower-body", ct, seed);
                    }
                }

                var photoFolder = Path.Combine(_env.WebRootPath, "images", "tryon-photos");
                Directory.CreateDirectory(photoFolder);
                var ext = current.Mime switch { "image/jpeg" => ".jpg", "image/webp" => ".webp", _ => ".png" };
                var name = $"photo_ai_{Guid.NewGuid():N}{ext}";
                await System.IO.File.WriteAllBytesAsync(Path.Combine(photoFolder, name), current.Bytes, ct);

                photos = await TryOnPhotoService.GetAllAsync(_context);
                var record = new TryOnPhoto
                {
                    Gender = gender,
                    TopId = topId,
                    BottomId = bottomId,
                    FullId = fullId,
                    Image = $"/images/tryon-photos/{name}",
                    Ai = true
                };
                foreach (var old in photos.Where(p => p.Gender == gender && p.TopId == topId && p.BottomId == bottomId && p.FullId == fullId && p.Ai))
                {
                    try { var f = WebFile(old.Image); if (System.IO.File.Exists(f)) System.IO.File.Delete(f); } catch (IOException) { }
                }
                photos.RemoveAll(p => p.Gender == gender && p.TopId == topId && p.BottomId == bottomId && p.FullId == fullId);
                photos.Add(record);
                await TryOnPhotoService.SaveAllAsync(_context, photos);

                HttpContext.Session.SetInt32(sessionKey, sessionCount + 1);
                _memory.Set(ipKey, ipCount + 1, TimeSpan.FromHours(24));

                return Ok(new { success = true, cached = false, photo = PhotoDto(record), remaining = Math.Max(0, MaxAiPhotosPerSessionPerDay - sessionCount - 1) });
            }
            catch (HfTryOnException ex)
            {
                return Ok(new { success = false, code = "hf", message = ex.Message });
            }
            finally
            {
                HfGate.Release();
            }
        }

        private static string NoImageMsg(BienTheSanPham v) =>
            $"Không lấy được ảnh của \"{v.SanPham?.TenSanPham}\" để AI mặc thử (ảnh: {(string.IsNullOrWhiteSpace(v.HinhAnh) ? v.SanPham?.HinhAnh : v.HinhAnh) ?? "trống"}).";

        private static object PhotoDto(TryOnPhoto p) => new { id = p.Id, gender = p.Gender, topId = p.TopId, bottomId = p.BottomId, fullId = p.FullId, image = p.Image, ai = p.Ai };

        private string WebFile(string webPath) =>
            Path.Combine(_env.WebRootPath, webPath.TrimStart('/').Replace('/', Path.DirectorySeparatorChar));

        private async Task<bool> IsAiPhotoEnabledAsync(CancellationToken ct)
        {
            var flag = await _context.CauHinhHeThongs.AsNoTracking()
                .Where(x => x.Key == "TryOn_AiPhoto_Enabled")
                .Select(x => x.Value)
                .FirstOrDefaultAsync(ct);
            if (!string.Equals(flag?.Trim(), "true", StringComparison.OrdinalIgnoreCase)) return false;
            return !string.IsNullOrWhiteSpace(await _gemini.GetGeminiApiKeyAsync());
        }

        [HttpPost("/api/tryon3d/ai-photo")]
        [ValidateAntiForgeryToken]
        [RequestSizeLimit(6_000_000)]
        public async Task<IActionResult> GenerateAiPhoto([FromBody] AiPhotoRequest? req, CancellationToken ct)
        {
            if (!await IsAiPhotoEnabledAsync(ct))
                return Ok(new { success = false, code = "disabled", message = "Tính năng ảnh AI đang tắt." });

            if (req?.VariantIds == null || req.VariantIds.Count == 0)
                return Ok(new { success = false, message = "Hãy phối ít nhất một món đồ trước." });

            var gender = string.Equals(req.Gender, "female", StringComparison.OrdinalIgnoreCase) ? "female" : "male";
            var heightCm = Math.Clamp(req.HeightCm, 140, 205);
            var weightKg = Math.Clamp(req.WeightKg, 35, 140);
            var ids = req.VariantIds.Where(i => i > 0).Distinct().OrderBy(i => i).Take(3).ToList();

            var variants = await _context.BienTheSanPhams
                .AsNoTracking()
                .Include(b => b.SanPham)
                .Where(b => ids.Contains(b.MaBienThe))
                .ToListAsync(ct);
            variants = variants.Where(v => v.SanPham != null && v.SanPham.ChoPhepThu3D).ToList();
            if (variants.Count == 0)
                return Ok(new { success = false, message = "Không tìm thấy sản phẩm hợp lệ để tạo ảnh." });

            // ---- Ảnh đã tạo trước đó cho đúng bộ này thì trả lại luôn (không tốn lượt) ----
            var bodyBucket = $"{heightCm / 5 * 5}-{weightKg / 5 * 5}";
            var cacheKey = Sha256Hex($"{PromptVersion}|{gender}|{bodyBucket}|{string.Join(',', variants.Select(v => v.MaBienThe).OrderBy(x => x))}")[..24];
            var folder = Path.Combine(_env.WebRootPath, "images", "ai-tryon");
            foreach (var ext in new[] { ".png", ".jpg", ".webp" })
            {
                var existing = Path.Combine(folder, cacheKey + ext);
                if (System.IO.File.Exists(existing))
                    return Ok(new { success = true, cached = true, imageUrl = $"/images/ai-tryon/{cacheKey}{ext}" });
            }

            // ---- Giới hạn lượt để không bị dùng hết hạn mức của khóa Gemini ----
            var today = DateTime.Now.ToString("yyyyMMdd");
            var sessionKey = $"AiPhoto_{today}";
            var sessionCount = HttpContext.Session.GetInt32(sessionKey) ?? 0;
            var ip = HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
            var ipKey = $"aiphoto:{today}:{ip}";
            var ipCount = _memory.TryGetValue(ipKey, out int c) ? c : 0;
            if (sessionCount >= MaxAiPhotosPerSessionPerDay || ipCount >= MaxAiPhotosPerIpPerDay)
                return Ok(new { success = false, code = "limit", message = "Bạn đã dùng hết lượt tạo ảnh AI hôm nay. Vui lòng quay lại vào ngày mai." });

            var apiKey = await _gemini.GetGeminiApiKeyAsync();
            if (string.IsNullOrWhiteSpace(apiKey))
                return Ok(new { success = false, code = "no_key", message = "Cửa hàng chưa cấu hình khóa Gemini nên chưa tạo được ảnh AI." });

            // ---- Chuẩn bị ảnh sản phẩm làm mẫu cho AI ----
            var parts = new List<object>();
            var itemLines = new List<string>();
            var idx = 1;
            foreach (var v in variants)
            {
                var p = v.SanPham!;
                var img = await ReadLocalImageAsync(string.IsNullOrWhiteSpace(v.HinhAnh) ? p.HinhAnh : v.HinhAnh, ct)
                          ?? await ReadLocalImageAsync(p.HinhAnh, ct);
                var slot = (p.ViTriMac3D ?? "top") switch { "bottom" => "bottom", "full_body" => "full outfit / dress", _ => "top" };
                var colour = string.IsNullOrWhiteSpace(v.MauSac) ? "" : $", colour: {v.MauSac}";
                if (img != null)
                {
                    parts.Add(new { inlineData = new { mimeType = img.Value.Mime, data = Convert.ToBase64String(img.Value.Bytes) } });
                    itemLines.Add($"- Reference image {idx}: {slot} — \"{p.TenSanPham}\"{colour}.");
                    idx++;
                }
                else
                {
                    itemLines.Add($"- {slot} — \"{p.TenSanPham}\"{colour} (no photo available, follow the name).");
                }
            }

            var snapshot = DecodeDataUrlImage(req.Snapshot);
            if (snapshot != null)
            {
                parts.Add(new { inlineData = new { mimeType = snapshot.Value.Mime, data = Convert.ToBase64String(snapshot.Value.Bytes) } });
            }

            var person = gender == "female" ? "a young East Asian woman" : "a young East Asian man";
            var prompt = new StringBuilder()
                .AppendLine($"Create a photorealistic full-body fashion e-commerce photograph of {person}, about {heightCm} cm tall and {weightKg} kg.")
                .AppendLine("The model wears EXACTLY these garments, copying their colours, fabric, pattern, cut and details from the product reference images:")
                .AppendLine(string.Join("\n", itemLines))
                .AppendLine("Add simple shoes that match the outfit if no shoes are given.")
                .AppendLine(snapshot != null
                    ? "The last image is a rough 3D mannequin preview. Use it only as a guide for the pose and how the pieces are combined; the result must look like a real camera photo, not a 3D render."
                    : "Relaxed, natural standing pose, facing the camera.")
                .AppendLine("Setting: standing on a low round cream pedestal in a bright, minimalist room with large windows, warm soft daylight and a light oak floor.")
                .AppendLine("Vertical 3:4 framing, whole body visible from head to shoes, high-end lookbook style, sharp focus.")
                .AppendLine("No text, no watermark, no logos that are not on the garments.")
                .ToString();
            parts.Insert(0, new { text = prompt });

            var payload = new
            {
                contents = new[] { new { role = "user", parts } },
                generationConfig = new
                {
                    responseModalities = new[] { "IMAGE" },
                    imageConfig = new { aspectRatio = "3:4" }
                }
            };
            var json = JsonSerializer.Serialize(payload, JsonOptions);

            var models = await GetImageModelsAsync(ct);
            var http = _httpFactory.CreateClient();
            http.Timeout = TimeSpan.FromSeconds(110);
            string lastMessage = "Không tạo được ảnh AI lúc này. Vui lòng thử lại sau.";

            foreach (var model in models)
            {
                try
                {
                    using var msg = new HttpRequestMessage(HttpMethod.Post,
                        $"https://generativelanguage.googleapis.com/v1beta/models/{Uri.EscapeDataString(model)}:generateContent");
                    msg.Headers.Add("x-goog-api-key", apiKey);
                    msg.Content = new StringContent(json, Encoding.UTF8, "application/json");

                    using var res = await http.SendAsync(msg, ct);
                    var body = await res.Content.ReadAsStringAsync(ct);

                    if (!res.IsSuccessStatusCode)
                    {
                        _logger.LogWarning("Gemini image {Model} lỗi {Status}: {Body}", model, (int)res.StatusCode, Truncate(body, 400));
                        var noFreeQuota = res.StatusCode == HttpStatusCode.TooManyRequests
                            && (body.Contains("limit: 0", StringComparison.OrdinalIgnoreCase) || body.Contains("free_tier", StringComparison.OrdinalIgnoreCase));
                        lastMessage = res.StatusCode switch
                        {
                            HttpStatusCode.TooManyRequests when noFreeQuota => "Khóa Gemini này không có lượt tạo ảnh miễn phí: Google yêu cầu bật thanh toán (Billing) cho mô hình tạo ảnh.",
                            HttpStatusCode.TooManyRequests => "Khóa Gemini đã hết lượt tạo ảnh miễn phí (hoặc đang quá tải). Vui lòng thử lại sau.",
                            HttpStatusCode.Forbidden or HttpStatusCode.Unauthorized => "Khóa Gemini không hợp lệ hoặc chưa được phép tạo ảnh.",
                            _ when body.Contains("billing", StringComparison.OrdinalIgnoreCase) => "Mô hình tạo ảnh này yêu cầu bật thanh toán cho khóa Gemini.",
                            _ => lastMessage
                        };
                        // 404 = model không tồn tại, 429/5xx = thử model kế tiếp
                        continue;
                    }

                    var image = ExtractImage(body, out var blockReason);
                    if (image == null)
                    {
                        lastMessage = blockReason ?? "AI không trả về ảnh cho bộ đồ này. Hãy thử đổi món hoặc thử lại.";
                        continue;
                    }

                    Directory.CreateDirectory(folder);
                    var ext = image.Value.Mime switch { "image/jpeg" => ".jpg", "image/webp" => ".webp", _ => ".png" };
                    var path = Path.Combine(folder, cacheKey + ext);
                    await System.IO.File.WriteAllBytesAsync(path, image.Value.Bytes, ct);

                    HttpContext.Session.SetInt32(sessionKey, sessionCount + 1);
                    _memory.Set(ipKey, ipCount + 1, TimeSpan.FromHours(24));

                    return Ok(new
                    {
                        success = true,
                        cached = false,
                        imageUrl = $"/images/ai-tryon/{cacheKey}{ext}",
                        remaining = Math.Max(0, MaxAiPhotosPerSessionPerDay - sessionCount - 1)
                    });
                }
                catch (TaskCanceledException) when (!ct.IsCancellationRequested)
                {
                    lastMessage = "AI phản hồi quá lâu. Vui lòng thử lại.";
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Lỗi gọi Gemini image model {Model}", model);
                }
            }

            return Ok(new { success = false, message = lastMessage });
        }

        private async Task<List<string>> GetImageModelsAsync(CancellationToken ct)
        {
            var configured = await _context.CauHinhHeThongs.AsNoTracking()
                .Where(x => x.Key == "Gemini_Image_Model")
                .Select(x => x.Value)
                .FirstOrDefaultAsync(ct);
            var list = new List<string>();
            if (!string.IsNullOrWhiteSpace(configured))
            {
                list.AddRange(configured.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries));
            }
            foreach (var m in DefaultImageModels)
                if (!list.Contains(m, StringComparer.OrdinalIgnoreCase)) list.Add(m);
            return list;
        }

        /// <summary>Chỉ đọc ảnh nằm trong wwwroot (không tải URL bên ngoài).</summary>
        private async Task<(byte[] Bytes, string Mime)?> ReadLocalImageAsync(string? webPath, CancellationToken ct)
        {
            if (string.IsNullOrWhiteSpace(webPath)) return null;
            var raw = webPath.Trim();

            // Ảnh sản phẩm lưu dạng đường link trên mạng
            if (raw.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || raw.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                return await DownloadImageAsync(raw, ct);
            if (raw.StartsWith("//"))
                return await DownloadImageAsync("https:" + raw, ct);

            // Ảnh nằm trong wwwroot: chấp nhận "/images/a.jpg", "images/a.jpg", "~/images/a.jpg", "\\images\\a.jpg"
            var clean = raw.Split('?', '#')[0].Replace('\\', '/');
            if (clean.StartsWith("~")) clean = clean[1..];
            if (!clean.StartsWith('/')) clean = "/" + clean;
            try { clean = Uri.UnescapeDataString(clean); } catch (UriFormatException) { }

            var root = Path.GetFullPath(_env.WebRootPath);
            var full = Path.GetFullPath(Path.Combine(root, clean.TrimStart('/').Replace('/', Path.DirectorySeparatorChar)));
            if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase) || !System.IO.File.Exists(full)) return null;

            var mime = Path.GetExtension(full).ToLowerInvariant() switch
            {
                ".jpg" or ".jpeg" or ".jfif" => "image/jpeg",
                ".png" => "image/png",
                ".webp" => "image/webp",
                _ => null
            };
            if (mime == null) return null;

            var info = new FileInfo(full);
            if (info.Length == 0 || info.Length > 15_000_000) return null;
            return (await System.IO.File.ReadAllBytesAsync(full, ct), mime);
        }

        /// <summary>Tải ảnh sản phẩm từ đường link (chỉ http/https, không cho địa chỉ nội bộ, tối đa 15 MB).</summary>
        private async Task<(byte[] Bytes, string Mime)?> DownloadImageAsync(string url, CancellationToken ct)
        {
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
                return null;
            if (uri.IsLoopback || uri.Host.EndsWith(".local", StringComparison.OrdinalIgnoreCase)) return null;
            try
            {
                var http = _httpFactory.CreateClient();
                http.Timeout = TimeSpan.FromSeconds(20);
                http.DefaultRequestHeaders.UserAgent.ParseAdd("Mozilla/5.0 (FashionStore TryOn)");
                using var res = await http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, ct);
                if (!res.IsSuccessStatusCode) return null;
                var mime = res.Content.Headers.ContentType?.MediaType?.ToLowerInvariant();
                if (mime == "image/jpg") mime = "image/jpeg";
                if (mime is not ("image/jpeg" or "image/png" or "image/webp")) return null;
                if (res.Content.Headers.ContentLength > 15_000_000) return null;
                var bytes = await res.Content.ReadAsByteArrayAsync(ct);
                return bytes.Length is > 0 and <= 15_000_000 ? (bytes, mime) : null;
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
            {
                _logger.LogWarning(ex, "Không tải được ảnh sản phẩm {Url}", url);
                return null;
            }
        }

        private static (byte[] Bytes, string Mime)? DecodeDataUrlImage(string? dataUrl)
        {
            if (string.IsNullOrWhiteSpace(dataUrl)) return null;
            var m = System.Text.RegularExpressions.Regex.Match(dataUrl, @"^data:(image/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$");
            if (!m.Success) return null;
            try
            {
                var bytes = Convert.FromBase64String(m.Groups[2].Value);
                return bytes.Length is > 0 and <= 3_000_000 ? (bytes, m.Groups[1].Value) : null;
            }
            catch (FormatException)
            {
                return null;
            }
        }

        private static (byte[] Bytes, string Mime)? ExtractImage(string json, out string? reason)
        {
            reason = null;
            try
            {
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;
                if (root.TryGetProperty("promptFeedback", out var fb) && fb.TryGetProperty("blockReason", out _))
                {
                    reason = "AI từ chối tạo ảnh cho yêu cầu này. Hãy thử bộ đồ khác.";
                    return null;
                }
                if (!root.TryGetProperty("candidates", out var cands) || cands.GetArrayLength() == 0) return null;
                foreach (var cand in cands.EnumerateArray())
                {
                    if (!cand.TryGetProperty("content", out var content) || !content.TryGetProperty("parts", out var parts)) continue;
                    foreach (var part in parts.EnumerateArray())
                    {
                        if ((part.TryGetProperty("inlineData", out var inline) || part.TryGetProperty("inline_data", out inline))
                            && inline.TryGetProperty("data", out var data))
                        {
                            var mime = inline.TryGetProperty("mimeType", out var mt) ? mt.GetString()
                                     : inline.TryGetProperty("mime_type", out var mt2) ? mt2.GetString() : "image/png";
                            return (Convert.FromBase64String(data.GetString() ?? string.Empty), mime ?? "image/png");
                        }
                    }
                }
            }
            catch (Exception)
            {
                reason = "Phản hồi từ AI không đọc được.";
            }
            return null;
        }

        private static string Sha256Hex(string input)
        {
            var hash = SHA256.HashData(Encoding.UTF8.GetBytes(input));
            return Convert.ToHexString(hash).ToLowerInvariant();
        }

        private static string Truncate(string s, int max) => s.Length <= max ? s : s[..max] + "…";
    }
}
