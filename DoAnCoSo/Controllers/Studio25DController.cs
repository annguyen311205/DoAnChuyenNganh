using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using DoAnCoSo.Data;
using DoAnCoSo.Models;
using DoAnCoSo.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace DoAnCoSo.Controllers;

[JsonNumberHandling(JsonNumberHandling.AllowReadingFromString)]
public class Studio25DSaveBodyRequest
{
    public string? GioiTinh { get; set; }
    public string? Gender { get; set; }
    public decimal? ChieuCaoCm { get; set; }
    public decimal? HeightCm { get; set; }
    public decimal? CanNangKg { get; set; }
    public decimal? WeightKg { get; set; }
    public decimal? VongNgucCm { get; set; }
    public decimal? ChestCm { get; set; }
    public decimal? VongEoCm { get; set; }
    public decimal? WaistCm { get; set; }
    public decimal? VongHongCm { get; set; }
    public decimal? HipCm { get; set; }
    public string? TongDa { get; set; }
    public string? SkinTone { get; set; }
    public string? MaMauDaHex { get; set; }
}

public class Studio25DBodyProfileDto
{
    public bool IsAuthenticated { get; set; }
    public string GioiTinh { get; set; } = "Nữ";
    public string Gender { get; set; } = "female";
    public decimal ChieuCaoCm { get; set; } = 164m;
    public decimal CanNangKg { get; set; } = 52m;
    public decimal VongNgucCm { get; set; } = 84m;
    public decimal VongEoCm { get; set; } = 64m;
    public decimal VongHongCm { get; set; } = 90m;
    public string TongDa { get; set; } = "#E5B89B";
}

/// <summary>
/// API Controller phục vụ Phòng Thử Đồ Ảo 2.5D Đa Góc (360° Photorealistic Turntable) &amp; Tổng hợp ảnh Google Gemini AI.
/// </summary>
[ApiController]
[Route("api/studio25d")]
public class Studio25DController : ControllerBase
{
    private const string GuestSessionBodyKey = "Studio25D_GuestBody";
    private const string AuxStockSizeCacheKey = "studio25d:aux_stock_sizes";

    private readonly ApplicationDbContext _context;
    private readonly StorefrontCacheService _cache;
    private readonly GeminiService _geminiService;
    private readonly GeminiTryOnService _geminiTryOnService;
    private readonly IMemoryCache _memoryCache;

    private static readonly JsonSerializerOptions SessionJsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    public Studio25DController(
        ApplicationDbContext context,
        StorefrontCacheService cache,
        GeminiService geminiService,
        GeminiTryOnService geminiTryOnService,
        IMemoryCache memoryCache)
    {
        _context = context;
        _cache = cache;
        _geminiService = geminiService;
        _geminiTryOnService = geminiTryOnService;
        _memoryCache = memoryCache;
    }

    /// <summary>
    /// GET /api/studio25d/catalog
    /// Trả về toàn bộ danh mục sản phẩm đang bán được phân loại chuẩn 4 slot ("top", "bottom", "shoes", "accessory"),
    /// bộ 4 góc ảnh { front, quarter, side, back }, biến thể màu/size/tồn kho, trạng thái Gemini API và hồ sơ số đo cơ thể.
    /// </summary>
    [HttpGet("catalog")]
    public async Task<IActionResult> GetCatalog(CancellationToken ct)
    {
        var (allActiveProducts, _) = await _cache.GetRecommendationCatalogAsync();
        var aux = await GetCatalogAuxDataAsync(ct);

        var orderedActive = allActiveProducts
            .Where(s => s.TrangThai == "Đang bán" || s.TrangThai == "DangBan")
            .OrderByDescending(s => s.IsNoiBat)
            .ThenByDescending(s => s.IsBanChay)
            .ThenByDescending(s => s.MaSanPham)
            .ToList();

        var productDtos = new List<object>(orderedActive.Count);
        foreach (var sp in orderedActive)
        {
            var (include, slot, subType) = ClassifyStudio25DProduct(sp);
            if (!include) continue;

            productDtos.Add(BuildStudio25DProductDto(
                sp,
                slot,
                subType,
                aux.StockByVariant,
                aux.SizesByProduct.GetValueOrDefault(sp.MaSanPham)));
        }

        var apiKey = await _geminiService.GetGeminiApiKeyAsync();
        bool geminiConfigured = !string.IsNullOrWhiteSpace(apiKey);
        var profile = await LoadCurrentBodyProfileAsync(ct);

        return Ok(new
        {
            success = true,
            geminiConfigured,
            profile,
            products = productDtos
        });
    }

    /// <summary>
    /// POST /api/studio25d/save-body
    /// Lưu hồ sơ số đo cơ thể vào bảng HoSoVocDangs cho khách đã đăng nhập VÀ lưu JSON vào Session cho khách vãng lai.
    /// </summary>
    [HttpPost("save-body")]
    public async Task<IActionResult> SaveBody([FromBody] Studio25DSaveBodyRequest? request, CancellationToken ct)
    {
        if (request == null)
        {
            return BadRequest(new { success = false, message = "Dữ liệu số đo cơ thể không hợp lệ." });
        }

        string? rawGender = !string.IsNullOrWhiteSpace(request.GioiTinh) ? request.GioiTinh : request.Gender;
        bool isFemale = GeminiTryOnService.IsFemaleGender(rawGender);
        string viGender = isFemale ? "Nữ" : "Nam";
        string enGender = isFemale ? "female" : "male";

        decimal defaultHeight = isFemale ? 164m : 175m;
        decimal defaultWeight = isFemale ? 52m : 68m;

        decimal chieuCaoCm = Math.Clamp(request.ChieuCaoCm ?? request.HeightCm ?? defaultHeight, 120m, 230m);
        decimal canNangKg = Math.Clamp(request.CanNangKg ?? request.WeightKg ?? defaultWeight, 30m, 200m);

        var estRings = GeminiTryOnService.EstimateBodyMeasurements(chieuCaoCm, canNangKg, isFemale);
        decimal rawChest = request.VongNgucCm ?? request.ChestCm ?? 0m;
        decimal rawWaist = request.VongEoCm ?? request.WaistCm ?? 0m;
        decimal rawHip = request.VongHongCm ?? request.HipCm ?? 0m;

        decimal vongNgucCm = rawChest > 0m ? Math.Clamp(rawChest, 55m, 160m) : estRings.Chest;
        decimal vongEoCm = rawWaist > 0m ? Math.Clamp(rawWaist, 45m, 160m) : estRings.Waist;
        decimal vongHongCm = rawHip > 0m ? Math.Clamp(rawHip, 60m, 170m) : estRings.Hip;
        decimal rongVaiCm = Math.Clamp(Math.Round((isFemale ? 37.5m : 43.5m) + (chieuCaoCm - defaultHeight) * 0.14m + (canNangKg - defaultWeight) * 0.10m, 1), 28m, 65m);

        string tongDa = !string.IsNullOrWhiteSpace(request.TongDa)
            ? request.TongDa.Trim()
            : (!string.IsNullOrWhiteSpace(request.SkinTone)
                ? request.SkinTone.Trim()
                : (!string.IsNullOrWhiteSpace(request.MaMauDaHex) ? request.MaMauDaHex.Trim() : "#E5B89B"));

        if (tongDa.Length > 15)
        {
            tongDa = tongDa[..15];
        }

        var (user, sessionKey) = await ResolveCustomerOwnerAsync(ensureGuestCookie: true, ct);

        var profileDto = new Studio25DBodyProfileDto
        {
            IsAuthenticated = user != null,
            GioiTinh = viGender,
            Gender = enGender,
            ChieuCaoCm = chieuCaoCm,
            CanNangKg = canNangKg,
            VongNgucCm = vongNgucCm,
            VongEoCm = vongEoCm,
            VongHongCm = vongHongCm,
            TongDa = tongDa
        };

        // Lưu JSON vào Session cho cả khách vãng lai lẫn phiên hiện tại
        HttpContext.Session.SetString(GuestSessionBodyKey, JsonSerializer.Serialize(profileDto, SessionJsonOptions));

        if (user != null)
        {
            var dbProfile = await _context.HoSoVocDangs
                .OrderByDescending(h => h.NgayCapNhat)
                .FirstOrDefaultAsync(h => h.MaNguoiDung == user.MaNguoiDung, ct);

            if (dbProfile == null)
            {
                dbProfile = new HoSoVocDang
                {
                    MaNguoiDung = user.MaNguoiDung,
                    SessionKey = null
                };
                _context.HoSoVocDangs.Add(dbProfile);
            }

            dbProfile.GioiTinh = viGender;
            dbProfile.ChieuCaoCm = chieuCaoCm;
            dbProfile.CanNangKg = canNangKg;
            dbProfile.RongVaiCm = rongVaiCm;
            dbProfile.VongNgucCm = vongNgucCm;
            dbProfile.VongEoCm = vongEoCm;
            dbProfile.VongHongCm = vongHongCm;
            dbProfile.MaMauDaHex = tongDa;
            dbProfile.NguonDuLieu = "studio25d";
            dbProfile.NgayCapNhat = DateTime.Now;

            user.ChieuCao = (double)chieuCaoCm;
            user.CanNang = (double)canNangKg;
            _context.NguoiDungs.Update(user);

            await _context.SaveChangesAsync(ct);
        }
        else if (!string.IsNullOrWhiteSpace(sessionKey))
        {
            // Đồng bộ thêm bản ghi khách theo TryOn3DSessionKey để AI Suitability Advisor đọc được ngay số đo đã lưu
            var guestDbProfile = await _context.HoSoVocDangs
                .OrderByDescending(h => h.NgayCapNhat)
                .FirstOrDefaultAsync(h => h.SessionKey == sessionKey, ct);

            if (guestDbProfile == null)
            {
                guestDbProfile = new HoSoVocDang
                {
                    MaNguoiDung = null,
                    SessionKey = sessionKey
                };
                _context.HoSoVocDangs.Add(guestDbProfile);
            }

            guestDbProfile.GioiTinh = viGender;
            guestDbProfile.ChieuCaoCm = chieuCaoCm;
            guestDbProfile.CanNangKg = canNangKg;
            guestDbProfile.RongVaiCm = rongVaiCm;
            guestDbProfile.VongNgucCm = vongNgucCm;
            guestDbProfile.VongEoCm = vongEoCm;
            guestDbProfile.VongHongCm = vongHongCm;
            guestDbProfile.MaMauDaHex = tongDa;
            guestDbProfile.NguonDuLieu = "studio25d_guest";
            guestDbProfile.NgayCapNhat = DateTime.Now;

            await _context.SaveChangesAsync(ct);
        }

        return Ok(new
        {
            success = true,
            message = user != null
                ? "Đã lưu số đo cơ thể vào hồ sơ tài khoản của bạn."
                : "Đã lưu số đo cơ thể cho phiên thử đồ hiện tại.",
            profile = profileDto
        });
    }

    /// <summary>
    /// POST /api/studio25d/try-on
    /// Tổng hợp ảnh mặc thử trang phục bằng Google Gemini Multimodal AI (hoặc trả về fallback 2.5D an toàn, không bao giờ lỗi 500).
    /// </summary>
    [HttpPost("try-on")]
    [RequestSizeLimit(25 * 1024 * 1024)]
    public async Task<IActionResult> TryOn([FromBody] Studio25DTryOnRequest? request, CancellationToken ct)
    {
        var response = await _geminiTryOnService.TryOnWithGeminiAsync(request, ct);
        return Ok(response);
    }

    // =========================================================================
    // HELPER PHÂN LOẠI 4 SLOT & 21 SUBTYPE VÀ DỰNG DTO
    // =========================================================================

    public static (bool Include, string Slot, string SubType) ClassifyStudio25DProduct(SanPham p)
    {
        string rawCat = (p.LoaiSanPham?.TenLoaiSanPham ?? string.Empty).Trim().ToLowerInvariant();
        string rawParent = (p.LoaiSanPham?.LoaiCha?.TenLoaiSanPham ?? string.Empty).Trim().ToLowerInvariant();
        string rawName = (p.TenSanPham ?? string.Empty).Trim().ToLowerInvariant();
        string rawFull = $"{rawParent} {rawCat} {rawName}";

        string parentNorm = TryOn3DSeedHelper.NormalizeVi(p.LoaiSanPham?.LoaiCha?.TenLoaiSanPham);
        string catNorm = TryOn3DSeedHelper.NormalizeVi(p.LoaiSanPham?.TenLoaiSanPham);
        string nameNorm = TryOn3DSeedHelper.NormalizeVi(p.TenSanPham);
        string text = $"{parentNorm} {catNorm} {nameNorm}".Trim();
        string padded = PadTokens(text);
        string paddedCat = PadTokens($"{parentNorm} {catNorm}");
        string paddedName = PadTokens(nameNorm);

        // 1. Loại bỏ đồ lót / boxer / tất (vớ) / nước hoa không phù hợp thử đồ mặc ngoài
        bool isUnderwear = text.Contains("do lot")
            || text.Contains("quan lot")
            || text.Contains("ao lot")
            || text.Contains("ao nguc")
            || text.Contains("quan sip")
            || text.Contains("boxer")
            || HasPhrase(padded, "bra")
            || HasPhrase(padded, "brief")
            || HasPhrase(padded, "briefs")
            || HasPhrase(padded, "underwear")
            || HasPhrase(padded, "lingerie")
            || catNorm == "lot";

        if (isUnderwear)
        {
            return (false, string.Empty, string.Empty);
        }

        bool isSocksOrNonWearable = catNorm is "tat" or "vo"
            || text.Contains("bit tat")
            || text.Contains("tat co ")
            || text.Contains("tat chan")
            || text.Contains("doi tat")
            || text.Contains("combo tat")
            || text.Contains("set tat")
            || text.Contains("doi vo")
            || text.Contains("vo co ")
            || text.Contains("vo chan")
            || text.Contains("combo vo")
            || text.Contains("set vo")
            || HasPhrase(paddedCat, "tat")
            || HasPhrase(paddedCat, "vo")
            || HasPhrase(paddedName, "tat")
            || (catNorm.Contains("phu kien") && HasPhrase(paddedName, "vo"))
            || HasPhrase(padded, "socks")
            || HasPhrase(padded, "sock")
            || text.Contains("nuoc hoa")
            || HasPhrase(padded, "perfume");

        if (isSocksOrNonWearable)
        {
            return (false, string.Empty, string.Empty);
        }

        // 2. Nhận diện nhóm Giày dép ("shoes")
        bool isFootwear = HasPhrase(paddedCat, "giay")
            || HasPhrase(paddedCat, "dep")
            || catNorm.Contains("sneaker")
            || catNorm.Contains("boots")
            || catNorm.Contains("sandal")
            || catNorm.Contains("loafer")
            || HasPhrase(paddedName, "giay")
            || text.Contains("sneaker")
            || text.Contains("boots")
            || text.Contains("bootie")
            || HasPhrase(padded, "boot")
            || text.Contains("loafer")
            || text.Contains("moccasin")
            || text.Contains("sandal")
            || text.Contains("xang dan")
            || text.Contains("cao got")
            || HasPhrase(paddedName, "guoc")
            || HasPhrase(paddedName, "dep")
            || text.Contains("slip on")
            || text.Contains("derby");

        if (isFootwear)
        {
            if (text.Contains("boots") || text.Contains("bootie") || HasPhrase(padded, "boot") || text.Contains("chelsea"))
                return (true, "shoes", "boots");

            if (text.Contains("cao got") || text.Contains("got nhon") || text.Contains("got vuong") || HasPhrase(padded, "guoc")
                || text.Contains("stiletto") || HasPhrase(padded, "heels") || HasPhrase(padded, "heel") || HasPhrase(padded, "pump"))
                return (true, "shoes", "heels");

            if (text.Contains("sandal") || text.Contains("xang dan") || HasPhrase(padded, "dep")
                || HasPhrase(padded, "slide") || HasPhrase(padded, "slides") || HasPhrase(padded, "mule"))
                return (true, "shoes", "sandal");

            if (text.Contains("loafer") || text.Contains("moccasin") || text.Contains("giay luoi") || text.Contains("giay tay")
                || text.Contains("oxford") || text.Contains("derby") || text.Contains("brogue"))
                return (true, "shoes", "loafer");

            return (true, "shoes", "sneaker");
        }

        // Kiểm tra xem sản phẩm có phải là quần áo mặc thân trên/thân dưới không (tránh nhầm "Quần túi hộp" hoặc "Áo khoác có mũ" thành phụ kiện)
        bool isExplicitClothing = HasPhrase(paddedCat, "ao")
            || HasPhrase(paddedCat, "quan")
            || HasPhrase(paddedCat, "vay")
            || HasPhrase(paddedCat, "dam")
            || catNorm.Contains("blazer")
            || catNorm.Contains("jacket")
            || catNorm.Contains("hoodie")
            || catNorm.Contains("sweater")
            || catNorm.Contains("cardigan")
            || catNorm.Contains("polo")
            || catNorm.Contains("jean")
            || catNorm.Contains("short")
            || catNorm.Contains("khaki")
            || catNorm.Contains("kaki")
            || nameNorm.StartsWith("ao ")
            || nameNorm.StartsWith("quan ")
            || nameNorm.StartsWith("chan vay")
            || nameNorm.StartsWith("vay ")
            || nameNorm.StartsWith("dam ")
            || nameNorm.StartsWith("set ao")
            || nameNorm.StartsWith("set bo")
            || nameNorm.StartsWith("bo do");

        // 3. Nhận diện nhóm Phụ kiện ("accessory")
        bool isAccessoryCategory = catNorm.Contains("phu kien")
            || parentNorm.Contains("phu kien")
            || HasPhrase(paddedCat, "tui")
            || catNorm.Contains("balo")
            || HasPhrase(paddedCat, "vi")
            || catNorm.Contains("that lung")
            || HasPhrase(paddedCat, "mu")
            || HasPhrase(paddedCat, "non")
            || HasPhrase(paddedCat, "kinh")
            || HasPhrase(paddedCat, "khan")
            || catNorm.Contains("dong ho")
            || catNorm.Contains("trang suc");

        bool isAccessoryName = !isExplicitClothing && (
            text.Contains("tui xach")
            || text.Contains("tui deo")
            || text.Contains("tui tote")
            || text.Contains("tui cam tay")
            || HasPhrase(paddedName, "tui")
            || text.Contains("balo")
            || text.Contains("ba lo")
            || text.Contains("clutch")
            || text.Contains("crossbody")
            || text.Contains("handbag")
            || HasPhrase(paddedName, "bag")
            || text.Contains("vi da")
            || text.Contains("vi cam tay")
            || HasPhrase(paddedName, "vi")
            || HasPhrase(paddedName, "wallet")
            || text.Contains("that lung")
            || text.Contains("day lung")
            || text.Contains("day nit")
            || HasPhrase(paddedName, "belt")
            || text.Contains("mu luoi trai")
            || text.Contains("mu bucket")
            || text.Contains("mu len")
            || text.Contains("non ket")
            || text.Contains("non bucket")
            || HasPhrase(paddedName, "mu")
            || HasPhrase(paddedName, "non")
            || HasPhrase(paddedName, "beanie")
            || HasPhrase(paddedName, "beret")
            || HasPhrase(paddedName, "hat")
            || HasPhrase(paddedName, "cap")
            || text.Contains("mat kinh")
            || text.Contains("kinh mat")
            || text.Contains("kinh ram")
            || text.Contains("gong kinh")
            || HasPhrase(paddedName, "kinh")
            || text.Contains("sunglasses")
            || text.Contains("khan choang")
            || text.Contains("khan quang")
            || text.Contains("khan lua")
            || HasPhrase(paddedName, "khan")
            || text.Contains("dong ho")
            || text.Contains("trang suc")
            || text.Contains("day chuyen")
            || text.Contains("vong tay")
            || text.Contains("bong tai")
            || text.Contains("ca vat")
            || text.Contains("caravat"));

        if (isAccessoryCategory || isAccessoryName)
        {
            if (text.Contains("that lung") || text.Contains("day lung") || text.Contains("day nit") || HasPhrase(padded, "belt"))
                return (true, "accessory", "belt");

            if (text.Contains("mat kinh") || text.Contains("kinh mat") || text.Contains("kinh ram") || text.Contains("gong kinh")
                || HasPhrase(padded, "kinh") || text.Contains("sunglasses") || text.Contains("eyewear") || HasPhrase(padded, "glasses"))
                return (true, "accessory", "glasses");

            if (text.Contains("mu luoi trai") || text.Contains("non ket") || text.Contains("bucket")
                || HasPhrase(padded, "beanie") || HasPhrase(padded, "beret")
                || HasPhrase(padded, "mu") || HasPhrase(padded, "non") || HasPhrase(padded, "hat") || HasPhrase(padded, "cap"))
                return (true, "accessory", "hat");

            if (HasPhrase(padded, "tui") || text.Contains("balo") || text.Contains("ba lo") || text.Contains("clutch")
                || text.Contains("tote") || text.Contains("crossbody") || text.Contains("handbag") || HasPhrase(padded, "bag")
                || text.Contains("vi da") || text.Contains("vi cam tay") || HasPhrase(padded, "vi") || HasPhrase(padded, "wallet"))
                return (true, "accessory", "bag");

            return (true, "accessory", "accessory");
        }

        // 4. Nhận diện nhóm Quần & Chân váy ("bottom")
        bool isSkirt = text.Contains("chan vay") || text.Contains("quan gia vay") || text.Contains("skirt");
        if (isSkirt)
        {
            return (true, "bottom", "skirt");
        }

        bool isTopKeyword = HasPhrase(paddedCat, "ao")
            || nameNorm.StartsWith("ao ")
            || catNorm.Contains("blazer")
            || catNorm.Contains("jacket")
            || catNorm.Contains("hoodie")
            || catNorm.Contains("sweater")
            || catNorm.Contains("cardigan")
            || catNorm.Contains("polo")
            || catNorm.Contains("so mi");

        bool isBottom = !isTopKeyword && (
            HasPhrase(paddedCat, "quan")
            || nameNorm.StartsWith("quan ")
            || text.Contains("quan tay")
            || text.Contains("quan au")
            || text.Contains("quan jean")
            || text.Contains("quan bo")
            || text.Contains("quan kaki")
            || text.Contains("quan khaki")
            || text.Contains("quan short")
            || text.Contains("quan dui")
            || text.Contains("quan ngo")
            || text.Contains("quan sooc")
            || text.Contains("quan ni")
            || text.Contains("quan ong")
            || text.Contains("jogger")
            || text.Contains("trousers")
            || text.Contains("culottes")
            || text.Contains("chino")
            || catNorm.Contains("jean")
            || catNorm.Contains("short")
            || catNorm.Contains("khaki")
            || catNorm.Contains("kaki"));

        if (isBottom)
        {
            if (text.Contains("short") || text.Contains("quan dui") || text.Contains("quan ngo") || text.Contains("sooc") || text.Contains("bermuda"))
                return (true, "bottom", "shorts");

            if (text.Contains("jean") || text.Contains("quan bo") || text.Contains("denim"))
                return (true, "bottom", "jeans");

            return (true, "bottom", "pants");
        }

        // 5. Nhóm Áo & Trang phục thân trên ("top")
        if (text.Contains("blazer") || text.Contains("ao vest") || HasPhrase(padded, "vest")
            || text.Contains("com le") || text.Contains("suit") || text.Contains("trench") || text.Contains("mang to")
            || rawFull.Contains("khoác dạ") || rawFull.Contains("áo dạ"))
        {
            return (true, "top", "blazer");
        }

        if (text.Contains("hoodie") || ((text.Contains("ao ni") || text.Contains("ni bong")) && (text.Contains("co mu") || text.Contains("mu trum"))))
        {
            return (true, "top", "hoodie");
        }

        if (text.Contains("cardigan") || text.Contains("sweater") || text.Contains("sweatshirt")
            || text.Contains("pullover") || text.Contains("ao len") || text.Contains("gile len")
            || text.Contains("ao ni") || text.Contains("det kim"))
        {
            return (true, "top", "sweater");
        }

        if (text.Contains("jacket") || text.Contains("ao khoac") || text.Contains("khoac")
            || text.Contains("bomber") || text.Contains("varsity") || text.Contains("windbreaker") || text.Contains("parka"))
        {
            return (true, "top", "jacket");
        }

        if (text.Contains("so mi") || text.Contains("blouse")
            || (HasPhrase(padded, "shirt") && !text.Contains("t-shirt") && !text.Contains("tshirt") && !text.Contains("sweatshirt")))
        {
            return (true, "top", "shirt");
        }

        if (text.Contains("polo"))
        {
            return (true, "top", "polo");
        }

        return (true, "top", "tshirt");
    }

    private static object BuildStudio25DProductDto(
        SanPham p,
        string slot,
        string subType,
        Dictionary<int, int> stockMap,
        List<GoiYKichCo>? sizeRows)
    {
        var angles = GeminiTryOnService.BuildProductAngles(p);
        string normalizedGender = NormalizeProductGenderDisplay(p.GioiTinh);
        string fitKey = string.IsNullOrWhiteSpace(p.FormDang3D) ? "regular" : p.FormDang3D;

        var distinctSizes = (sizeRows ?? [])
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
            List<string> fallbackSizes;
            if (p.BienTheSanPhams.Count > 0)
            {
                fallbackSizes = p.BienTheSanPhams
                    .Select(b => b.KichCo?.Trim() ?? string.Empty)
                    .Where(k => !string.IsNullOrWhiteSpace(k))
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();
            }
            else
            {
                fallbackSizes = slot switch
                {
                    "shoes" => ["37", "38", "39", "40", "41", "42"],
                    "accessory" => ["Freesize"],
                    _ => ["S", "M", "L", "XL"]
                };
            }

            foreach (var sz in fallbackSizes)
            {
                if (slot is "shoes" or "accessory")
                {
                    distinctSizes.Add(new
                    {
                        kichCo = sz,
                        rongVaiCm = 0m,
                        vongNgucCm = 0m,
                        vongEoCm = 0m,
                        vongHongCm = 0m,
                        chieuDaiCm = 0m
                    });
                }
                else
                {
                    var m = TryOn3DSeedHelper.GetSizeMeasurements(sz, slot, fitKey);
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
        }

        return new
        {
            maSanPham = p.MaSanPham,
            tenSanPham = p.TenSanPham,
            gia = p.Gia,
            hinhAnh = angles.Front,
            loaiSanPham = p.LoaiSanPham?.TenLoaiSanPham ?? "Thời trang",
            gioiTinh = normalizedGender,
            slot,
            subType,
            chatLieu = p.ChatLieu ?? string.Empty,
            formDang = p.FormDang ?? string.Empty,
            isNoiBat = p.IsNoiBat,
            isBanChay = p.IsBanChay,
            angles = new
            {
                front = angles.Front,
                quarter = angles.Quarter,
                side = angles.Side,
                back = angles.Back
            },
            bienThes = p.BienTheSanPhams.Select(b => new
            {
                maBienThe = b.MaBienThe,
                mauSac = b.MauSac,
                kichThuoc = b.KichCo,
                kichCo = b.KichCo,
                maMauHex = (string.IsNullOrWhiteSpace(b.MaMauHex) || b.MaMauHex == "#CBD5E1")
                    ? TryOn3DSeedHelper.ResolveHex(b.MauSac, p.TenSanPham)
                    : b.MaMauHex,
                hinhAnh = string.IsNullOrWhiteSpace(b.HinhAnh) ? null : b.HinhAnh.Trim(),
                gia = b.Gia > 0 ? b.Gia : p.Gia,
                tonKho = stockMap.TryGetValue(b.MaBienThe, out var qty)
                    ? qty
                    : (string.Equals(b.TrangThai, "Hết hàng", StringComparison.OrdinalIgnoreCase) ? 0 : 25)
            }).ToList(),
            bangKichCos = distinctSizes
        };
    }

    private async Task<Studio25DBodyProfileDto> LoadCurrentBodyProfileAsync(CancellationToken ct)
    {
        var (user, sessionKey) = await ResolveCustomerOwnerAsync(ensureGuestCookie: false, ct);

        if (user != null)
        {
            var dbProfile = await _context.HoSoVocDangs
                .AsNoTracking()
                .Where(h => h.MaNguoiDung == user.MaNguoiDung)
                .OrderByDescending(h => h.NgayCapNhat)
                .FirstOrDefaultAsync(ct);

            if (dbProfile != null)
            {
                bool isFemale = GeminiTryOnService.IsFemaleGender(!string.IsNullOrWhiteSpace(dbProfile.GioiTinh) ? dbProfile.GioiTinh : user.GioiTinh);
                return new Studio25DBodyProfileDto
                {
                    IsAuthenticated = true,
                    GioiTinh = isFemale ? "Nữ" : "Nam",
                    Gender = isFemale ? "female" : "male",
                    ChieuCaoCm = dbProfile.ChieuCaoCm > 0 ? dbProfile.ChieuCaoCm : (isFemale ? 164m : 175m),
                    CanNangKg = dbProfile.CanNangKg > 0 ? dbProfile.CanNangKg : (isFemale ? 52m : 68m),
                    VongNgucCm = dbProfile.VongNgucCm > 0 ? dbProfile.VongNgucCm : (isFemale ? 84m : 96m),
                    VongEoCm = dbProfile.VongEoCm > 0 ? dbProfile.VongEoCm : (isFemale ? 64m : 78m),
                    VongHongCm = dbProfile.VongHongCm > 0 ? dbProfile.VongHongCm : (isFemale ? 90m : 94m),
                    TongDa = string.IsNullOrWhiteSpace(dbProfile.MaMauDaHex) ? "#E5B89B" : dbProfile.MaMauDaHex.Trim()
                };
            }

            bool userFemale = GeminiTryOnService.IsFemaleGender(user.GioiTinh);
            decimal userH = user.ChieuCao is > 0 ? Math.Clamp((decimal)user.ChieuCao.Value, 120m, 230m) : (userFemale ? 164m : 175m);
            decimal userW = user.CanNang is > 0 ? Math.Clamp((decimal)user.CanNang.Value, 30m, 200m) : (userFemale ? 52m : 68m);
            var est = GeminiTryOnService.EstimateBodyMeasurements(userH, userW, userFemale);

            return new Studio25DBodyProfileDto
            {
                IsAuthenticated = true,
                GioiTinh = userFemale ? "Nữ" : "Nam",
                Gender = userFemale ? "female" : "male",
                ChieuCaoCm = userH,
                CanNangKg = userW,
                VongNgucCm = est.Chest,
                VongEoCm = est.Waist,
                VongHongCm = est.Hip,
                TongDa = "#E5B89B"
            };
        }

        // Khách vãng lai: ưu tiên Session "Studio25D_GuestBody"
        var guestJson = HttpContext.Session.GetString(GuestSessionBodyKey);
        if (!string.IsNullOrWhiteSpace(guestJson))
        {
            try
            {
                var parsed = JsonSerializer.Deserialize<Studio25DBodyProfileDto>(guestJson, SessionJsonOptions);
                if (parsed != null)
                {
                    bool isFem = GeminiTryOnService.IsFemaleGender(parsed.GioiTinh);
                    parsed.IsAuthenticated = false;
                    parsed.GioiTinh = isFem ? "Nữ" : "Nam";
                    parsed.Gender = isFem ? "female" : "male";
                    return parsed;
                }
            }
            catch
            {
                // Ignore corrupted session payload and fallback to DB/default
            }
        }

        if (!string.IsNullOrWhiteSpace(sessionKey))
        {
            var guestDb = await _context.HoSoVocDangs
                .AsNoTracking()
                .Where(h => h.SessionKey == sessionKey)
                .OrderByDescending(h => h.NgayCapNhat)
                .FirstOrDefaultAsync(ct);

            if (guestDb != null)
            {
                bool isFemale = GeminiTryOnService.IsFemaleGender(guestDb.GioiTinh);
                return new Studio25DBodyProfileDto
                {
                    IsAuthenticated = false,
                    GioiTinh = isFemale ? "Nữ" : "Nam",
                    Gender = isFemale ? "female" : "male",
                    ChieuCaoCm = guestDb.ChieuCaoCm > 0 ? guestDb.ChieuCaoCm : (isFemale ? 164m : 175m),
                    CanNangKg = guestDb.CanNangKg > 0 ? guestDb.CanNangKg : (isFemale ? 52m : 68m),
                    VongNgucCm = guestDb.VongNgucCm > 0 ? guestDb.VongNgucCm : (isFemale ? 84m : 96m),
                    VongEoCm = guestDb.VongEoCm > 0 ? guestDb.VongEoCm : (isFemale ? 64m : 78m),
                    VongHongCm = guestDb.VongHongCm > 0 ? guestDb.VongHongCm : (isFemale ? 90m : 94m),
                    TongDa = string.IsNullOrWhiteSpace(guestDb.MaMauDaHex) ? "#E5B89B" : guestDb.MaMauDaHex.Trim()
                };
            }
        }

        return new Studio25DBodyProfileDto
        {
            IsAuthenticated = false,
            GioiTinh = "Nữ",
            Gender = "female",
            ChieuCaoCm = 164m,
            CanNangKg = 52m,
            VongNgucCm = 84m,
            VongEoCm = 64m,
            VongHongCm = 90m,
            TongDa = "#E5B89B"
        };
    }

    private async Task<(NguoiDung? User, string? SessionKey)> ResolveCustomerOwnerAsync(
        bool ensureGuestCookie,
        CancellationToken ct)
    {
        NguoiDung? user = null;
        var username = HttpContext.Session.GetString("AdminUser");
        if (!string.IsNullOrWhiteSpace(username))
        {
            user = await _context.NguoiDungs
                .Include(u => u.TaiKhoan)
                .FirstOrDefaultAsync(u => u.TaiKhoan != null && u.TaiKhoan.TenDangNhap == username, ct);
        }

        var sessionKey = HttpContext.Session.GetString("TryOn3DSessionKey")
                         ?? Request.Cookies["TryOn3DSessionKey"];

        if (user == null && string.IsNullOrWhiteSpace(sessionKey) && ensureGuestCookie)
        {
            sessionKey = Guid.NewGuid().ToString("N");
            HttpContext.Session.SetString("TryOn3DSessionKey", sessionKey);
            Response.Cookies.Append("TryOn3DSessionKey", sessionKey, new CookieOptions
            {
                HttpOnly = true,
                IsEssential = true,
                SameSite = SameSiteMode.Lax,
                Secure = Request.IsHttps,
                Expires = DateTimeOffset.UtcNow.AddDays(30)
            });
        }

        return (user, sessionKey);
    }

    private async Task<CatalogAuxCacheEntry> GetCatalogAuxDataAsync(CancellationToken ct)
    {
        var cached = await _memoryCache.GetOrCreateAsync(AuxStockSizeCacheKey, async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(2);

            var stockByVariant = await _context.KhoHangs
                .AsNoTracking()
                .GroupBy(k => k.MaBienThe)
                .Select(g => new { MaBienThe = g.Key, Total = g.Sum(x => x.SoLuongTon) })
                .ToDictionaryAsync(x => x.MaBienThe, x => x.Total, ct);

            var sizeRows = await _context.GoiYKichCos
                .AsNoTracking()
                .Where(g => g.MaSanPham.HasValue)
                .ToListAsync(ct);

            var sizesByProduct = sizeRows
                .Where(g => g.MaSanPham.HasValue)
                .GroupBy(g => g.MaSanPham!.Value)
                .ToDictionary(g => g.Key, g => g.ToList());

            return new CatalogAuxCacheEntry(stockByVariant, sizesByProduct);
        });

        return cached ?? new CatalogAuxCacheEntry([], []);
    }

    private static string NormalizeProductGenderDisplay(string? rawGender)
    {
        if (string.IsNullOrWhiteSpace(rawGender)) return "Unisex";
        var norm = TryOn3DSeedHelper.NormalizeVi(rawGender);
        return norm switch
        {
            "nam" or "male" => "Nam",
            "nu" or "female" => "Nữ",
            _ => "Unisex"
        };
    }

    private static string PadTokens(string norm)
    {
        if (string.IsNullOrWhiteSpace(norm)) return string.Empty;
        var sb = new StringBuilder(norm.Length + 4);
        sb.Append(' ');
        foreach (var ch in norm)
        {
            sb.Append(char.IsLetterOrDigit(ch) ? ch : ' ');
        }
        sb.Append(' ');
        return sb.ToString();
    }

    private static bool HasPhrase(string paddedTokens, string phrase)
    {
        return paddedTokens.Contains($" {phrase} ", StringComparison.Ordinal);
    }

    private sealed record CatalogAuxCacheEntry(
        Dictionary<int, int> StockByVariant,
        Dictionary<int, List<GoiYKichCo>> SizesByProduct);
}
