using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using DoAnCoSo.Data;
using DoAnCoSo.Models;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace DoAnCoSo.Services
{
    [JsonNumberHandling(JsonNumberHandling.AllowReadingFromString)]
    public class TryOnAdvisorRequest
    {
        private int _maSanPham;

        public int MaSanPham
        {
            get => _maSanPham;
            set
            {
                if (value > 0 || _maSanPham <= 0)
                {
                    _maSanPham = value;
                }
            }
        }

        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public int? ProductId
        {
            get => _maSanPham > 0 ? _maSanPham : null;
            set
            {
                if (value is > 0 && _maSanPham <= 0)
                {
                    _maSanPham = value.Value;
                }
            }
        }

        public string? MauSac { get; set; }
        public string? Color { get; set; }
        public string? KichCo { get; set; }
        public string? Size { get; set; }
        public string? Slot { get; set; }

        // Sản phẩm đang phối kèm trong Studio 2.5D (Áo / Quần / Giày / Phụ kiện)
        public int? PairedProductId { get; set; }
        public List<int>? PairedProductIds { get; set; }
        public List<int>? WornProductIds { get; set; }
        public int? TopProductId { get; set; }
        public int? BottomProductId { get; set; }
        public int? ShoesProductId { get; set; }
        public int? AccessoryProductId { get; set; }

        // Hỗ trợ cả object LiveBody lồng nhau lẫn các tham số slider trực tiếp ở cấp cao nhất
        public TryOnLiveBodyInput? LiveBody { get; set; }

        public string? Gender { get; set; }
        public string? GioiTinh { get; set; }
        public decimal? HeightCm { get; set; }
        public decimal? ChieuCaoCm { get; set; }
        public decimal? WeightKg { get; set; }
        public decimal? CanNangKg { get; set; }
        public decimal? ShoulderCm { get; set; }
        public decimal? RongVaiCm { get; set; }
        public decimal? ChestCm { get; set; }
        public decimal? VongNgucCm { get; set; }
        public decimal? WaistCm { get; set; }
        public decimal? VongEoCm { get; set; }
        public decimal? HipCm { get; set; }
        public decimal? VongHongCm { get; set; }
        public string? SkinTone { get; set; }
        public string? TongDa { get; set; }
        public string? MaMauDaHex { get; set; }
    }

    [JsonNumberHandling(JsonNumberHandling.AllowReadingFromString)]
    public class TryOnLiveBodyInput
    {
        public string? GioiTinh { get; set; }
        public string? Gender { get; set; }
        public decimal? ChieuCaoCm { get; set; }
        public decimal? HeightCm { get; set; }
        public decimal? CanNangKg { get; set; }
        public decimal? WeightKg { get; set; }
        public decimal? RongVaiCm { get; set; }
        public decimal? ShoulderCm { get; set; }
        public decimal? VongNgucCm { get; set; }
        public decimal? ChestCm { get; set; }
        public decimal? VongEoCm { get; set; }
        public decimal? WaistCm { get; set; }
        public decimal? VongHongCm { get; set; }
        public decimal? HipCm { get; set; }
        public string? MaMauDaHex { get; set; }
        public string? SkinHex { get; set; }
        public string? SkinTone { get; set; }
        public string? TongDa { get; set; }
    }

    public class TryOnAdvisorEvaluationDto
    {
        public int MaSanPham { get; set; }
        public string TenSanPham { get; set; } = string.Empty;
        public string Slot { get; set; } = "top";
        public string SubType { get; set; } = string.Empty;
        public string SelectedColor { get; set; } = string.Empty;
        public string SelectedColorLabel { get; set; } = string.Empty;
        public string SelectedSize { get; set; } = string.Empty;
        public bool IsSuitable { get; set; }
        public int Score { get; set; }
        public int FitScore { get; set; }
        public int SizeFitScore { get; set; }
        public int StyleMatchScore { get; set; }
        public int BodyHarmonyScore { get; set; }
        public string Verdict { get; set; } = "suitable";
        public string VerdictLabel { get; set; } = "Rất phù hợp";
        public string RecommendedSize { get; set; } = "M";
        public string RecommendedColor { get; set; } = string.Empty;
        public string RecommendedColorLabel { get; set; } = string.Empty;
        public string RecommendedColorHex { get; set; } = "#CBD5E1";
        public string AiNarrative { get; set; } = string.Empty;
        public bool AiPowered { get; set; }
        public AdvisorProfileSummaryDto ProfileSummary { get; set; } = new();
        public List<AdvisorReasonDto> Reasons { get; set; } = new();
        public List<AdvisorAlternativeDto> Alternatives { get; set; } = new();
    }

    public class TryOnAdvisorResultDto : TryOnAdvisorEvaluationDto
    {
    }

    public class AdvisorProfileSummaryDto
    {
        public bool IsAuthenticated { get; set; }
        public string ProfileSource { get; set; } = "live_session";
        public string ProfileSourceLabel { get; set; } = "Số đo trực tiếp trên Studio";
        public int? MaNguoiDung { get; set; }
        public string? CustomerName { get; set; }
        public string? HoTen { get; set; }
        public string? DbGender { get; set; }
        public string? LiveMannequinGender { get; set; }
        public bool HasLiveGenderDiff { get; set; }
        public string Gender { get; set; } = "Nam";
        public string GenderLabel { get; set; } = "Nam";
        public int? Age { get; set; }
        public string? VipTier { get; set; }
        public decimal HeightCm { get; set; }
        public decimal WeightKg { get; set; }
        public decimal Bmi { get; set; }
        public string BmiCategory { get; set; } = "Cân đối";
        public decimal ShoulderCm { get; set; }
        public decimal ChestCm { get; set; }
        public decimal WaistCm { get; set; }
        public decimal HipCm { get; set; }
        public string SkinToneHex { get; set; } = "#E5B89B";
        public string SkinUndertoneLabel { get; set; } = "Da sáng ấm";
        public bool HasSavedMeasurements { get; set; }
        public int OrderCount { get; set; }
        public int ReviewCount { get; set; }
        public int CartItemCount { get; set; }
        public List<string> TopCategories { get; set; } = new();
        public List<string> PreferredFits { get; set; } = new();
        public List<string> PreferredMaterials { get; set; } = new();
        public List<string> FrequentSizes { get; set; } = new();
        public decimal? AverageOrderItemPrice { get; set; }
        public string? PastFitFeedbackSummary { get; set; }
        public string? StyleTag { get; set; }
        public string? MissingProfileHint { get; set; }
    }

    public class AdvisorReasonDto
    {
        public string Type { get; set; } = "positive"; // "positive" | "warning" | "issue"
        public string Title { get; set; } = string.Empty;
        public string Detail { get; set; } = string.Empty;
    }

    public class AdvisorAlternativeDto
    {
        public int MaSanPham { get; set; }
        public string TenSanPham { get; set; } = string.Empty;
        public decimal Gia { get; set; }
        public string HinhAnh { get; set; } = "/images/no-image.png";
        public string LoaiSanPham { get; set; } = "Thời trang";
        public string GioiTinh { get; set; } = "Unisex";
        public string Slot { get; set; } = "top";
        public string SubType { get; set; } = string.Empty;
        public string ViTriMac3D { get; set; } = "top";
        public string MaPhoi3D { get; set; } = "Top_TShirt";
        public string FormDang { get; set; } = string.Empty;
        public string ChatLieu { get; set; } = string.Empty;
        public string RecommendedSize { get; set; } = "M";
        public string RecommendedColor { get; set; } = string.Empty;
        public string RecommendedColorLabel { get; set; } = string.Empty;
        public string MaMauHex { get; set; } = "#CBD5E1";
        public int MatchScore { get; set; }
        public int FitScore { get; set; }
        public string WhyBetter { get; set; } = string.Empty;
    }

    /// <summary>
    /// Dịch vụ AI Stylist &amp; Đánh giá độ phù hợp trang phục toàn diện 4 vị trí Studio 2.5D (Áo, Quần/Đầm, Giày, Phụ kiện/Túi)
    /// dựa trên Hồ sơ CSDL thực tế của từng khách hàng (NguoiDungs, HoSoVocDangs, DonHangs, DanhGias, GioHangs, GoiYKichCos, KhoHangs)
    /// kết hợp mượt mà với thông số thanh trượt trực tiếp (Chiều cao, Cân nặng, 3 vòng, Giới tính, Tông da) và món phối kèm.
    /// </summary>
    public class TryOnAdvisorService
    {
        private readonly ApplicationDbContext _context;
        private readonly StorefrontCacheService _cache;
        private readonly GeminiService _geminiService;
        private readonly IMemoryCache _memoryCache;
        private readonly IHttpClientFactory _httpClientFactory;
        private readonly IHttpContextAccessor? _httpContextAccessor;

        private const string CatalogAuxCacheKey = "tryon3d:advisor_aux_stock_sizes";
        private static readonly string[] FastGeminiModels = { "gemini-2.0-flash", "gemini-1.5-flash" };

        private static readonly JsonSerializerOptions GeminiJsonOptions = new()
        {
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        };

        private static readonly JsonSerializerOptions CaseInsensitiveJsonOptions = new()
        {
            PropertyNameCaseInsensitive = true
        };

        public TryOnAdvisorService(
            ApplicationDbContext context,
            StorefrontCacheService cache,
            GeminiService geminiService,
            IMemoryCache memoryCache,
            IHttpClientFactory httpClientFactory,
            IHttpContextAccessor? httpContextAccessor = null)
        {
            _context = context;
            _cache = cache;
            _geminiService = geminiService;
            _memoryCache = memoryCache;
            _httpClientFactory = httpClientFactory;
            _httpContextAccessor = httpContextAccessor;
        }

        public async Task<TryOnAdvisorEvaluationDto?> EvaluateAsync(
            TryOnAdvisorRequest request,
            string? username,
            string? sessionKey,
            CancellationToken ct = default)
        {
            if (request == null || request.MaSanPham <= 0)
            {
                return null;
            }

            // 1. Nạp sản phẩm đang chọn kèm Danh mục, Biến thể, Bảng size & Tồn kho thực tế
            var product = await _context.SanPhams
                .AsNoTracking()
                .Include(s => s.LoaiSanPham)
                    .ThenInclude(l => l!.LoaiCha)
                .Include(s => s.BienTheSanPhams)
                .AsSplitQuery()
                .FirstOrDefaultAsync(s => s.MaSanPham == request.MaSanPham, ct);

            if (product == null)
            {
                return null;
            }

            var auxData = await GetCatalogAuxDataAsync(ct);

            var productVariantIds = product.BienTheSanPhams.Select(b => b.MaBienThe).ToList();
            Dictionary<int, int> liveProductStock;
            if (productVariantIds.Count > 0)
            {
                liveProductStock = await _context.KhoHangs
                    .AsNoTracking()
                    .Where(k => productVariantIds.Contains(k.MaBienThe))
                    .GroupBy(k => k.MaBienThe)
                    .Select(g => new { MaBienThe = g.Key, Total = g.Sum(x => x.SoLuongTon) })
                    .ToDictionaryAsync(x => x.MaBienThe, x => x.Total, ct);
            }
            else
            {
                liveProductStock = new Dictionary<int, int>();
            }

            var liveProductSizes = await _context.GoiYKichCos
                .AsNoTracking()
                .Where(g => g.MaSanPham == product.MaSanPham
                         || (g.MaBienThe.HasValue && productVariantIds.Contains(g.MaBienThe.Value)))
                .ToListAsync(ct);

            // 2. Hợp nhất các tham số thanh trượt trực tiếp (live overrides) trên nền Hồ sơ CSDL chính thức của khách hàng
            var liveOverrides = ExtractLiveOverrides(request);
            var profile = await LoadCustomerDbProfileAsync(username, sessionKey, liveOverrides, ct);

            // 3. Nạp các món trang phục đang phối kèm trên Studio 2.5D (PairedProductId / Top / Bottom / Shoes / Accessory)
            var pairedProducts = await ResolvePairedProductsAsync(request, product.MaSanPham, ct);

            string? requestedColor = FirstNonEmpty(request.MauSac, request.Color);
            string? requestedSize = FirstNonEmpty(request.KichCo, request.Size);

            // 4. Chấm điểm toàn diện (SizeFitScore, StyleMatchScore, BodyHarmonyScore & FitScore tổng hợp)
            var scored = ScoreProductForProfile(
                product,
                liveProductStock,
                liveProductSizes,
                profile,
                pairedProducts,
                requestedColor,
                requestedSize,
                request.Slot,
                isCandidateEvaluation: false);

            // 5. Tìm danh sách sản phẩm thay thế phù hợp hơn từ CSDL (hỗ trợ đầy đủ Áo, Quần/Đầm, Giày, Phụ kiện/Túi còn hàng)
            var alternatives = await FindBetterAlternativesAsync(
                product,
                scored,
                profile,
                pairedProducts,
                auxData,
                ct);

            // 6. Sinh nhận xét AI Stylist (Gemini 5s có cache + fallback tức thì <40ms từ dữ liệu CSDL đã xác thực)
            var (narrative, aiPowered) = await GenerateStylistNarrativeAsync(
                product,
                scored,
                profile,
                pairedProducts,
                alternatives,
                username,
                sessionKey,
                ct);

            return new TryOnAdvisorEvaluationDto
            {
                MaSanPham = product.MaSanPham,
                TenSanPham = product.TenSanPham,
                Slot = ToStudio4Slot(scored.Slot),
                SubType = scored.SubType,
                SelectedColor = scored.EffectiveSelectedColor,
                SelectedColorLabel = scored.EffectiveSelectedColorLabel,
                SelectedSize = scored.EffectiveSelectedSize,
                IsSuitable = scored.IsSuitable,
                Score = scored.Score,
                FitScore = scored.Score,
                SizeFitScore = scored.SizeFitScore,
                StyleMatchScore = scored.StyleMatchScore,
                BodyHarmonyScore = scored.BodyHarmonyScore,
                Verdict = scored.Verdict,
                VerdictLabel = scored.VerdictLabel,
                RecommendedSize = scored.RecommendedSize,
                RecommendedColor = scored.RecommendedColor,
                RecommendedColorLabel = scored.RecommendedColorLabel,
                RecommendedColorHex = scored.RecommendedColorHex,
                AiNarrative = narrative,
                AiPowered = aiPowered,
                ProfileSummary = BuildProfileSummaryDto(profile),
                Reasons = scored.Reasons,
                Alternatives = alternatives
            };
        }

        // =========================================================================
        // 1. NẠP HỒ SƠ KHÁCH HÀNG TỪ CSDL + GHI ĐÈ MƯỢT MÀ SLIDER TRỰC TIẾP
        // =========================================================================

        private static LiveBodyOverrides ExtractLiveOverrides(TryOnAdvisorRequest req)
        {
            var lb = req.LiveBody;
            string? rawGender = FirstNonEmpty(req.Gender, req.GioiTinh, lb?.Gender, lb?.GioiTinh);
            decimal? height = FirstPositive(req.HeightCm, req.ChieuCaoCm, lb?.HeightCm, lb?.ChieuCaoCm);
            decimal? weight = FirstPositive(req.WeightKg, req.CanNangKg, lb?.WeightKg, lb?.CanNangKg);
            decimal? shoulder = FirstPositive(req.ShoulderCm, req.RongVaiCm, lb?.ShoulderCm, lb?.RongVaiCm);
            decimal? chest = FirstPositive(req.ChestCm, req.VongNgucCm, lb?.ChestCm, lb?.VongNgucCm);
            decimal? waist = FirstPositive(req.WaistCm, req.VongEoCm, lb?.WaistCm, lb?.VongEoCm);
            decimal? hip = FirstPositive(req.HipCm, req.VongHongCm, lb?.HipCm, lb?.VongHongCm);
            string? rawSkin = FirstNonEmpty(req.SkinTone, req.TongDa, req.MaMauDaHex, lb?.SkinTone, lb?.TongDa, lb?.SkinHex, lb?.MaMauDaHex);

            return new LiveBodyOverrides(
                NormalizeConcreteGender(rawGender),
                height,
                weight,
                shoulder,
                chest,
                waist,
                hip,
                rawSkin);
        }

        private async Task<List<SanPham>> ResolvePairedProductsAsync(
            TryOnAdvisorRequest req,
            int currentProductId,
            CancellationToken ct)
        {
            var ids = new HashSet<int>();
            if (req.PairedProductId is > 0) ids.Add(req.PairedProductId.Value);
            if (req.TopProductId is > 0) ids.Add(req.TopProductId.Value);
            if (req.BottomProductId is > 0) ids.Add(req.BottomProductId.Value);
            if (req.ShoesProductId is > 0) ids.Add(req.ShoesProductId.Value);
            if (req.AccessoryProductId is > 0) ids.Add(req.AccessoryProductId.Value);

            if (req.PairedProductIds != null)
            {
                foreach (var id in req.PairedProductIds)
                {
                    if (id > 0) ids.Add(id);
                }
            }

            if (req.WornProductIds != null)
            {
                foreach (var id in req.WornProductIds)
                {
                    if (id > 0) ids.Add(id);
                }
            }

            ids.Remove(currentProductId);
            if (ids.Count == 0)
            {
                return new List<SanPham>();
            }

            var (allActive, _) = await _cache.GetRecommendationCatalogAsync();
            var byId = allActive.ToDictionary(p => p.MaSanPham);
            var resolved = new List<SanPham>(ids.Count);
            var missingIds = new List<int>();

            foreach (var id in ids)
            {
                if (byId.TryGetValue(id, out var found))
                {
                    resolved.Add(found);
                }
                else
                {
                    missingIds.Add(id);
                }
            }

            if (missingIds.Count > 0)
            {
                var extra = await _context.SanPhams
                    .AsNoTracking()
                    .Include(s => s.LoaiSanPham)
                        .ThenInclude(l => l!.LoaiCha)
                    .Include(s => s.BienTheSanPhams)
                    .AsSplitQuery()
                    .Where(s => missingIds.Contains(s.MaSanPham))
                    .ToListAsync(ct);
                resolved.AddRange(extra);
            }

            return resolved;
        }

        private GuestSessionBodySnapshot? TryLoadGuestSessionBody()
        {
            try
            {
                var session = _httpContextAccessor?.HttpContext?.Session;
                string? rawJson = session?.GetString("Studio25D_GuestBody");
                if (string.IsNullOrWhiteSpace(rawJson))
                {
                    return null;
                }

                return JsonSerializer.Deserialize<GuestSessionBodySnapshot>(rawJson, CaseInsensitiveJsonOptions);
            }
            catch
            {
                return null;
            }
        }

        private async Task<ResolvedCustomerProfile> LoadCustomerDbProfileAsync(
            string? username,
            string? sessionKey,
            LiveBodyOverrides live,
            CancellationToken ct)
        {
            NguoiDung? user = null;
            if (!string.IsNullOrWhiteSpace(username))
            {
                user = await _context.NguoiDungs
                    .AsNoTracking()
                    .Include(u => u.TaiKhoan)
                    .FirstOrDefaultAsync(u => u.TaiKhoan != null && u.TaiKhoan.TenDangNhap == username, ct);
            }

            HoSoVocDang? bodyProfile = null;
            if (user != null)
            {
                bodyProfile = await _context.HoSoVocDangs
                    .AsNoTracking()
                    .Where(h => h.MaNguoiDung == user.MaNguoiDung)
                    .OrderByDescending(h => h.NgayCapNhat)
                    .FirstOrDefaultAsync(ct);
            }

            if (bodyProfile == null && !string.IsNullOrWhiteSpace(sessionKey))
            {
                bodyProfile = await _context.HoSoVocDangs
                    .AsNoTracking()
                    .Where(h => h.SessionKey == sessionKey)
                    .OrderByDescending(h => h.NgayCapNhat)
                    .FirstOrDefaultAsync(ct);
            }

            var guestSaved = bodyProfile == null ? TryLoadGuestSessionBody() : null;

            string? dbAccountGender = NormalizeConcreteGender(user?.GioiTinh);
            string? dbBodyGender = bodyProfile != null
                ? NormalizeConcreteGender(bodyProfile.GioiTinh)
                : NormalizeConcreteGender(guestSaved?.GioiTinh);
            string? dbGender = dbAccountGender ?? dbBodyGender;
            string? liveMannequinGender = live.Gender;

            // Khi người dùng chủ động gạt nút Giới tính trực tiếp trên Studio 2.5D, ưu tiên hiệu lực live slider ngay lập tức
            // nhưng vẫn ghi nhận DbGender để hiển thị minh bạch trên hồ sơ.
            string effectiveGender = liveMannequinGender ?? dbGender ?? "Nam";

            bool hasSavedBodyRow = (bodyProfile != null && !string.Equals(bodyProfile.NguonDuLieu, "default", StringComparison.OrdinalIgnoreCase))
                                || guestSaved != null;
            bool hasDbAccountHeightWeight = user != null && user.ChieuCao is > 0 && user.CanNang is > 0;
            bool hasAnyDbData = user != null || bodyProfile != null || guestSaved != null;

            decimal? dbSavedHeight = bodyProfile is { ChieuCaoCm: > 0 }
                ? Math.Clamp(bodyProfile.ChieuCaoCm, 120m, 230m)
                : (user?.ChieuCao is > 0
                    ? Math.Clamp((decimal)user.ChieuCao.Value, 120m, 230m)
                    : (guestSaved?.ChieuCaoCm is > 0 ? Math.Clamp(guestSaved.ChieuCaoCm.Value, 120m, 230m) : null));

            decimal? dbSavedWeight = bodyProfile is { CanNangKg: > 0 }
                ? Math.Clamp(bodyProfile.CanNangKg, 30m, 200m)
                : (user?.CanNang is > 0
                    ? Math.Clamp((decimal)user.CanNang.Value, 30m, 200m)
                    : (guestSaved?.CanNangKg is > 0 ? Math.Clamp(guestSaved.CanNangKg.Value, 30m, 200m) : null));

            decimal defaultHeight = effectiveGender == "Nữ" ? 160m : 170m;
            decimal defaultWeight = effectiveGender == "Nữ" ? 52m : 65m;

            // Cho phép thanh trượt Chiều cao & Cân nặng chưa lưu trên Studio 2.5D có hiệu lực tức thì trên nền hồ sơ CSDL
            decimal heightCm = live.HeightCm is > 0
                ? Math.Clamp(live.HeightCm.Value, 120m, 230m)
                : (dbSavedHeight ?? defaultHeight);

            decimal weightKg = live.WeightKg is > 0
                ? Math.Clamp(live.WeightKg.Value, 30m, 200m)
                : (dbSavedWeight ?? defaultWeight);

            bool hasLiveSliderDelta = (dbSavedHeight.HasValue && Math.Abs(heightCm - dbSavedHeight.Value) >= 1.5m)
                                   || (dbSavedWeight.HasValue && Math.Abs(weightKg - dbSavedWeight.Value) >= 1.5m)
                                   || (dbGender != null && liveMannequinGender != null && !string.Equals(dbGender, liveMannequinGender, StringComparison.OrdinalIgnoreCase));

            string profileSource;
            string profileSourceLabel;
            if (user != null && (bodyProfile != null || hasDbAccountHeightWeight || dbAccountGender != null))
            {
                profileSource = "database_account";
                profileSourceLabel = hasLiveSliderDelta
                    ? "Hồ sơ CSDL + số đo trực tiếp Studio"
                    : (bodyProfile != null ? "Hồ sơ tài khoản & số đo CSDL" : "Hồ sơ tài khoản CSDL");
            }
            else if (bodyProfile != null || guestSaved != null)
            {
                profileSource = "saved_body_profile";
                profileSourceLabel = hasLiveSliderDelta
                    ? "Số đo đã lưu + chỉnh trực tiếp"
                    : "Hồ sơ vóc dáng đã lưu";
            }
            else
            {
                profileSource = "live_session";
                profileSourceLabel = "Số đo trực tiếp trên Studio";
            }

            var estimatedLiveRings = EstimateBodyRings(heightCm, weightKg, effectiveGender);

            // Phát hiện giá trị vòng đo mặc định tĩnh chưa được người dùng tinh chỉnh thủ công
            bool liveRingsAreUntouchedDefault =
                (live.ShoulderCm == 42m && live.ChestCm == 92m && live.WaistCm == 76m && live.HipCm == 94m
                 && (Math.Abs(heightCm - 170m) >= 2m || Math.Abs(weightKg - 65m) >= 2m || effectiveGender == "Nữ"))
                || (live.ChestCm == 84m && live.WaistCm == 64m && live.HipCm == 90m
                 && (Math.Abs(heightCm - 164m) >= 2m || Math.Abs(weightKg - 52m) >= 2m || effectiveGender == "Nam"));

            decimal? dbShoulder = bodyProfile is { RongVaiCm: > 0 } ? Math.Clamp(bodyProfile.RongVaiCm, 25m, 70m) : null;
            decimal? dbChest = bodyProfile is { VongNgucCm: > 0 }
                ? Math.Clamp(bodyProfile.VongNgucCm, 55m, 160m)
                : (guestSaved?.VongNgucCm is > 0 ? Math.Clamp(guestSaved.VongNgucCm.Value, 55m, 160m) : null);
            decimal? dbWaist = bodyProfile is { VongEoCm: > 0 }
                ? Math.Clamp(bodyProfile.VongEoCm, 45m, 160m)
                : (guestSaved?.VongEoCm is > 0 ? Math.Clamp(guestSaved.VongEoCm.Value, 45m, 160m) : null);
            decimal? dbHip = bodyProfile is { VongHongCm: > 0 }
                ? Math.Clamp(bodyProfile.VongHongCm, 60m, 170m)
                : (guestSaved?.VongHongCm is > 0 ? Math.Clamp(guestSaved.VongHongCm.Value, 60m, 170m) : null);

            // Khi người dùng kéo thanh trượt Chiều cao/Cân nặng trên Studio mà chưa mở ngăn nhập lại 3 vòng
            // (UI gửi kèm giá trị 3 vòng cũ từ DB hoặc để trống), tự động cộng độ lệch nhân trắc học để vòng ngực/eo/hông co giãn theo thực tế!
            var dbRefRings = (dbSavedHeight.HasValue && dbSavedWeight.HasValue)
                ? EstimateBodyRings(dbSavedHeight.Value, dbSavedWeight.Value, dbGender ?? effectiveGender)
                : estimatedLiveRings;

            decimal ResolveRing(decimal? liveVal, decimal? savedVal, decimal estLive, decimal estDbRef, decimal min, decimal max)
            {
                if (!liveRingsAreUntouchedDefault && liveVal is > 0)
                {
                    decimal clampedLive = Math.Clamp(liveVal.Value, min, max);
                    bool matchesUnchangedSaved = savedVal.HasValue && Math.Abs(clampedLive - savedVal.Value) <= 0.3m;
                    if (hasLiveSliderDelta && matchesUnchangedSaved)
                    {
                        return Math.Clamp(Math.Round(savedVal!.Value + (estLive - estDbRef), 1), min, max);
                    }
                    return clampedLive;
                }

                if (savedVal is > 0)
                {
                    if (hasLiveSliderDelta)
                    {
                        return Math.Clamp(Math.Round(savedVal.Value + (estLive - estDbRef), 1), min, max);
                    }
                    return Math.Clamp(savedVal.Value, min, max);
                }

                return estLive;
            }

            decimal shoulderCm = ResolveRing(live.ShoulderCm, dbShoulder, estimatedLiveRings.Shoulder, dbRefRings.Shoulder, 25m, 70m);
            decimal chestCm = ResolveRing(live.ChestCm, dbChest, estimatedLiveRings.Chest, dbRefRings.Chest, 55m, 160m);
            decimal waistCm = ResolveRing(live.WaistCm, dbWaist, estimatedLiveRings.Waist, dbRefRings.Waist, 45m, 160m);
            decimal hipCm = ResolveRing(live.HipCm, dbHip, estimatedLiveRings.Hip, dbRefRings.Hip, 60m, 170m);

            string? savedSkinRaw = FirstNonEmpty(bodyProfile?.MaMauDaHex, guestSaved?.TongDa, guestSaved?.MaMauDaHex);
            string skinToneHex = NormalizeSkinToneToHex(live.SkinToneRaw, savedSkinRaw);

            decimal heightM = heightCm / 100m;
            decimal bmi = Math.Round(weightKg / Math.Max(0.5m, heightM * heightM), 1);

            int? age = null;
            if (user?.NgaySinh != null)
            {
                int years = DateTime.Today.Year - user.NgaySinh.Value.Year;
                if (user.NgaySinh.Value.Date > DateTime.Today.AddYears(-years)) years--;
                if (years is >= 10 and <= 100) age = years;
            }

            string? missingProfileHint = null;
            if (user == null && bodyProfile == null && guestSaved == null)
            {
                missingProfileHint = "Đăng nhập tài khoản và nhấn \"Lưu số đo\" để AI đối chiếu chính xác với hồ sơ CSDL & lịch sử mua sắm của riêng bạn.";
            }
            else if (user == null && (bodyProfile != null || guestSaved != null))
            {
                missingProfileHint = "Đang dùng số đo đã lưu trên phiên này. Đăng nhập để AI kết hợp thêm lịch sử đơn hàng & đánh giá của bạn.";
            }
            else if (user != null && bodyProfile == null && !hasDbAccountHeightWeight)
            {
                missingProfileHint = "Tài khoản của bạn chưa lưu chiều cao, cân nặng và số đo 3 vòng trong CSDL — hãy chỉnh số đo và nhấn \"Lưu số đo\".";
            }
            else if (user != null && hasLiveSliderDelta)
            {
                missingProfileHint = "Đang mô phỏng theo số đo bạn vừa kéo trên thanh trượt — nhấn \"Lưu số đo\" để cập nhật vào hồ sơ CSDL.";
            }
            else if (user != null && bodyProfile == null)
            {
                missingProfileHint = "Đã đồng bộ chiều cao & cân nặng tài khoản; nhấn \"Lưu số đo\" để lưu thêm vòng ngực, eo, hông vào CSDL.";
            }

            var resolved = new ResolvedCustomerProfile
            {
                IsAuthenticated = user != null,
                ProfileSource = profileSource,
                ProfileSourceLabel = profileSourceLabel,
                MaNguoiDung = user?.MaNguoiDung,
                CustomerName = user?.HoTen,
                DbGender = dbGender,
                LiveMannequinGender = liveMannequinGender,
                EffectiveGender = effectiveGender,
                DbSavedHeightCm = dbSavedHeight,
                DbSavedWeightKg = dbSavedWeight,
                HasLiveSliderDelta = hasLiveSliderDelta,
                Age = age,
                VipTier = user?.HangVip,
                TotalSpend = user?.TongChiTieu ?? 0m,
                HeightCm = heightCm,
                WeightKg = weightKg,
                Bmi = bmi,
                BmiCategory = ClassifyBmi(bmi),
                ShoulderCm = shoulderCm,
                ChestCm = chestCm,
                WaistCm = waistCm,
                HipCm = hipCm,
                SkinToneHex = skinToneHex,
                SkinAnalysis = AnalyzeSkinTone(skinToneHex),
                HasSavedMeasurements = bodyProfile != null || guestSaved != null || hasDbAccountHeightWeight,
                HasAnyDbRecord = hasAnyDbData || hasSavedBodyRow,
                MissingProfileHint = missingProfileHint
            };

            if (user == null)
            {
                return resolved;
            }

            // 1.3 Đánh giá sản phẩm & phản hồi độ vừa vặn (DoVuaVan) của khách hàng trong CSDL
            var reviews = await _context.DanhGias
                .AsNoTracking()
                .Where(d => d.MaNguoiDung == user.MaNguoiDung && d.SanPham != null)
                .OrderByDescending(d => d.NgayTao)
                .Select(d => new CustomerReviewFact
                {
                    MaSanPham = d.MaSanPham,
                    TenSanPham = d.SanPham!.TenSanPham,
                    CategoryName = d.SanPham.LoaiSanPham != null ? d.SanPham.LoaiSanPham.TenLoaiSanPham : "Thời trang",
                    ParentCategoryName = d.SanPham.LoaiSanPham != null && d.SanPham.LoaiSanPham.LoaiCha != null
                        ? d.SanPham.LoaiSanPham.LoaiCha.TenLoaiSanPham
                        : null,
                    ProductGender = d.SanPham.GioiTinh,
                    FormDang = d.SanPham.FormDang,
                    FormDang3D = d.SanPham.FormDang3D,
                    ViTriMac3D = d.SanPham.ViTriMac3D,
                    DiemDanhGia = d.DiemDanhGia,
                    SizeDaMua = d.SizeDaMua,
                    DoVuaVan = d.DoVuaVan,
                    NoiDung = d.NoiDung
                })
                .ToListAsync(ct);

            resolved.Reviews = reviews;
            resolved.ReviewCount = reviews.Count;
            foreach (var rev in reviews)
            {
                if (rev.DiemDanhGia <= 2)
                {
                    resolved.LowRatedProductIds.Add(rev.MaSanPham);
                }
                else if (rev.DiemDanhGia >= 4)
                {
                    resolved.HighRatedProductIds.Add(rev.MaSanPham);
                    if (!string.IsNullOrWhiteSpace(rev.CategoryName))
                    {
                        resolved.CategoryPurchaseCounts[rev.CategoryName] =
                            resolved.CategoryPurchaseCounts.GetValueOrDefault(rev.CategoryName) + 1;
                    }

                    // Ghi nhận cỡ giày khách từng đánh giá >= 4 sao & vừa vặn
                    var revClass = ClassifyStudioSlotAndSubType(rev.TenSanPham, rev.CategoryName, rev.ParentCategoryName, null, rev.ViTriMac3D);
                    if (revClass.Slot == "shoes" && TryParseShoeSizeEu(rev.SizeDaMua, out decimal revShoeEu))
                    {
                        decimal adjustedEu = AdjustShoeEuFromFitFeedback(revShoeEu, rev.DoVuaVan);
                        string shoeGender = DetectGenderFromTextAndField(rev.ProductGender, rev.TenSanPham, rev.CategoryName, "shoes");
                        RegisterVerifiedShoePurchase(resolved, shoeGender, adjustedEu, weight: 3, sourceProduct: rev.TenSanPham);
                    }
                }
            }

            // 1.4 Lịch sử đơn hàng thực tế từ CSDL (loại trừ đơn Đã hủy)
            var orderLines = await _context.ChiTietDonHangs
                .AsNoTracking()
                .Where(ctLine => ctLine.DonHang != null
                              && ctLine.DonHang.MaNguoiDung == user.MaNguoiDung
                              && ctLine.DonHang.TrangThaiDonHang != "Đã hủy"
                              && ctLine.DonHang.TrangThaiDonHang != "DaHuy"
                              && ctLine.BienTheSanPham != null
                              && ctLine.BienTheSanPham.SanPham != null)
                .Select(ctLine => new CustomerOrderLineFact
                {
                    MaDonHang = ctLine.MaDonHang,
                    MaSanPham = ctLine.BienTheSanPham!.MaSanPham,
                    TenSanPham = ctLine.BienTheSanPham.SanPham!.TenSanPham,
                    ProductGender = ctLine.BienTheSanPham.SanPham.GioiTinh,
                    CategoryName = ctLine.BienTheSanPham.SanPham.LoaiSanPham != null
                        ? ctLine.BienTheSanPham.SanPham.LoaiSanPham.TenLoaiSanPham
                        : "Thời trang",
                    ParentCategoryName = ctLine.BienTheSanPham.SanPham.LoaiSanPham != null
                                      && ctLine.BienTheSanPham.SanPham.LoaiSanPham.LoaiCha != null
                        ? ctLine.BienTheSanPham.SanPham.LoaiSanPham.LoaiCha.TenLoaiSanPham
                        : null,
                    FormDang = ctLine.BienTheSanPham.SanPham.FormDang,
                    FormDang3D = ctLine.BienTheSanPham.SanPham.FormDang3D,
                    ChatLieu = ctLine.BienTheSanPham.SanPham.ChatLieu,
                    ChatLieuVai3D = ctLine.BienTheSanPham.SanPham.ChatLieuVai3D,
                    ViTriMac3D = ctLine.BienTheSanPham.SanPham.ViTriMac3D,
                    KichCo = ctLine.BienTheSanPham.KichCo,
                    MauSac = ctLine.BienTheSanPham.MauSac,
                    SoLuong = ctLine.SoLuong,
                    DonGia = ctLine.DonGia
                })
                .ToListAsync(ct);

            resolved.OrderLines = orderLines;
            resolved.OrderCount = orderLines.Select(x => x.MaDonHang).Distinct().Count();

            if (orderLines.Count > 0)
            {
                foreach (var line in orderLines)
                {
                    int qty = Math.Max(1, line.SoLuong);
                    resolved.PurchasedProductIds.Add(line.MaSanPham);

                    if (!string.IsNullOrWhiteSpace(line.CategoryName))
                    {
                        resolved.CategoryPurchaseCounts[line.CategoryName] =
                            resolved.CategoryPurchaseCounts.GetValueOrDefault(line.CategoryName) + qty;
                    }

                    string normFit = NormalizeFitKey(line.FormDang, line.FormDang3D, line.TenSanPham);
                    if (!string.IsNullOrWhiteSpace(normFit))
                    {
                        resolved.FitPurchaseCounts[normFit] =
                            resolved.FitPurchaseCounts.GetValueOrDefault(normFit) + qty;
                    }

                    string styleKey = DetectGarmentStyle(line.TenSanPham, line.CategoryName, normFit);
                    resolved.StylePurchaseCounts[styleKey] =
                        resolved.StylePurchaseCounts.GetValueOrDefault(styleKey) + qty;

                    string matLabel = NormalizeMaterialLabel(line.ChatLieu, line.ChatLieuVai3D);
                    if (!string.IsNullOrWhiteSpace(matLabel))
                    {
                        resolved.MaterialPurchaseCounts[matLabel] =
                            resolved.MaterialPurchaseCounts.GetValueOrDefault(matLabel) + qty;
                    }

                    if (!string.IsNullOrWhiteSpace(line.KichCo))
                    {
                        string sz = line.KichCo.Trim().ToUpperInvariant();
                        resolved.SizePurchaseCounts[sz] =
                            resolved.SizePurchaseCounts.GetValueOrDefault(sz) + qty;
                    }

                    if (!string.IsNullOrWhiteSpace(line.MauSac) && !IsGenericColorName(line.MauSac))
                    {
                        string col = line.MauSac.Trim();
                        resolved.ColorPurchaseCounts[col] =
                            resolved.ColorPurchaseCounts.GetValueOrDefault(col) + qty;
                    }

                    // Trích xuất cỡ giày thực tế khách đã đặt mua (ưu tiên trọng số cao cho mẫu được đánh giá >= 4★)
                    if (!resolved.LowRatedProductIds.Contains(line.MaSanPham))
                    {
                        var lineClass = ClassifyStudioSlotAndSubType(line.TenSanPham, line.CategoryName, line.ParentCategoryName, null, line.ViTriMac3D);
                        if (lineClass.Slot == "shoes" && TryParseShoeSizeEu(line.KichCo, out decimal boughtShoeEu))
                        {
                            var matchingRev = reviews.FirstOrDefault(r => r.MaSanPham == line.MaSanPham);
                            decimal adjustedEu = AdjustShoeEuFromFitFeedback(boughtShoeEu, matchingRev?.DoVuaVan);
                            bool isHighRated = resolved.HighRatedProductIds.Contains(line.MaSanPham);
                            int weight = (isHighRated ? 4 : 2) * qty;
                            string shoeGender = DetectGenderFromTextAndField(line.ProductGender, line.TenSanPham, line.CategoryName, "shoes");
                            RegisterVerifiedShoePurchase(resolved, shoeGender, adjustedEu, weight, line.TenSanPham);
                        }
                    }
                }

                int totalQty = orderLines.Sum(x => Math.Max(1, x.SoLuong));
                decimal totalVal = orderLines.Sum(x => x.DonGia * Math.Max(1, x.SoLuong));
                if (totalQty > 0 && totalVal > 0)
                {
                    resolved.AverageOrderItemPrice = Math.Round(totalVal / totalQty, 0);
                }
            }

            // 1.5 Giỏ hàng đang hoạt động của khách hàng trong CSDL (để phối hợp trang phục ăn ý)
            var cartItems = await _context.ChiTietGioHangs
                .AsNoTracking()
                .Where(c => c.GioHang != null
                         && c.GioHang.MaNguoiDung == user.MaNguoiDung
                         && c.SoLuong > 0
                         && c.BienTheSanPham != null
                         && c.BienTheSanPham.SanPham != null)
                .Select(c => new CustomerCartItemFact
                {
                    MaSanPham = c.BienTheSanPham!.MaSanPham,
                    TenSanPham = c.BienTheSanPham.SanPham!.TenSanPham,
                    CategoryName = c.BienTheSanPham.SanPham.LoaiSanPham != null
                        ? c.BienTheSanPham.SanPham.LoaiSanPham.TenLoaiSanPham
                        : "Thời trang",
                    ParentCategoryName = c.BienTheSanPham.SanPham.LoaiSanPham != null
                                      && c.BienTheSanPham.SanPham.LoaiSanPham.LoaiCha != null
                        ? c.BienTheSanPham.SanPham.LoaiSanPham.LoaiCha.TenLoaiSanPham
                        : null,
                    ViTriMac3D = c.BienTheSanPham.SanPham.ViTriMac3D,
                    FormDang = c.BienTheSanPham.SanPham.FormDang,
                    FormDang3D = c.BienTheSanPham.SanPham.FormDang3D,
                    MauSac = c.BienTheSanPham.MauSac ?? string.Empty,
                    KichCo = c.BienTheSanPham.KichCo ?? string.Empty,
                    SoLuong = c.SoLuong
                })
                .ToListAsync(ct);

            resolved.CartItems = cartItems;
            resolved.CartItemCount = cartItems.Sum(x => x.SoLuong);

            return resolved;
        }

        private static void RegisterVerifiedShoePurchase(
            ResolvedCustomerProfile profile,
            string shoeGender,
            decimal euSize,
            int weight,
            string sourceProduct)
        {
            int roundedSize = (int)Math.Clamp(Math.Round(euSize, MidpointRounding.AwayFromZero), 34m, 46m);
            var buckets = shoeGender == "Nữ"
                ? profile.FemaleShoeSizeWeights
                : (shoeGender == "Nam" ? profile.MaleShoeSizeWeights : profile.UnisexShoeSizeWeights);

            buckets[roundedSize] = buckets.GetValueOrDefault(roundedSize) + weight;
            if (string.IsNullOrWhiteSpace(profile.LastVerifiedShoeProductName))
            {
                profile.LastVerifiedShoeProductName = sourceProduct;
            }
        }

        // =========================================================================
        // 2. CHẤM ĐIỂM TOÀN DIỆN 4 VỊ TRÍ & TÍNH 3 CHỈ SỐ SUB-SCORE (0..100%)
        // =========================================================================

        private ProductEvaluationInternal ScoreProductForProfile(
            SanPham p,
            Dictionary<int, int> stockMap,
            List<GoiYKichCo>? sizeRows,
            ResolvedCustomerProfile profile,
            List<SanPham> pairedProducts,
            string? requestedColor,
            string? requestedSize,
            string? slotHint,
            bool isCandidateEvaluation)
        {
            var slotInfo = ClassifyStudioProduct(p, slotHint);
            string slot = slotInfo.Slot;
            string subType = slotInfo.SubType;
            string mesh = slotInfo.Mesh;
            string fabric3d = slotInfo.Fabric3D;
            string fitKey = slotInfo.FitKey;
            decimal stretchPct = slotInfo.StretchPct;
            string categoryName = p.LoaiSanPham?.TenLoaiSanPham ?? "Thời trang";

            var variants = p.BienTheSanPhams?.ToList() ?? new List<BienTheSanPham>();

            var stockBySize = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var stockByColorSize = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var distinctColors = new List<VariantColorOption>();

            int totalProductStock = 0;
            if (variants.Count > 0)
            {
                foreach (var bt in variants)
                {
                    int st = stockMap.TryGetValue(bt.MaBienThe, out var sVal) ? Math.Max(0, sVal) : 0;
                    totalProductStock += st;

                    string szKey = NormalizeVariantSizeCode(bt.KichCo, slot);
                    string colKey = string.IsNullOrWhiteSpace(bt.MauSac) ? "Mặc định" : bt.MauSac.Trim();

                    if (!string.IsNullOrEmpty(szKey))
                    {
                        stockBySize[szKey] = stockBySize.GetValueOrDefault(szKey) + st;
                        stockByColorSize[$"{colKey}||{szKey}"] = stockByColorSize.GetValueOrDefault($"{colKey}||{szKey}") + st;
                    }
                }

                foreach (var grp in variants.GroupBy(b => string.IsNullOrWhiteSpace(b.MauSac) ? "Mặc định" : b.MauSac.Trim(), StringComparer.OrdinalIgnoreCase))
                {
                    var sample = grp.First();
                    string hex = (string.IsNullOrWhiteSpace(sample.MaMauHex) || sample.MaMauHex == "#CBD5E1")
                        ? TryOn3DSeedHelper.ResolveHex(sample.MauSac, p.TenSanPham)
                        : sample.MaMauHex.Trim();
                    int colStock = grp.Sum(b => stockMap.TryGetValue(b.MaBienThe, out var sv) ? Math.Max(0, sv) : 0);
                    distinctColors.Add(new VariantColorOption(grp.Key, hex, colStock));
                }
            }

            if (distinctColors.Count == 0)
            {
                distinctColors.Add(new VariantColorOption("Mặc định", TryOn3DSeedHelper.ResolveHex(null, p.TenSanPham), totalProductStock));
            }

            // Đánh giá kích cỡ chuyên biệt theo từng nhóm slot: Giày (EU 35..44) | Phụ kiện/Thắt lưng/Túi | Trang phục (Áo/Quần/Đầm)
            List<SizeFitEvaluation> evaluatedSizes;
            if (slot == "shoes")
            {
                evaluatedSizes = EvaluateShoeSizesForProfile(p, variants, stockBySize, subType, profile);
            }
            else if (slot == "accessory")
            {
                evaluatedSizes = EvaluateAccessorySizesForProfile(p, variants, stockBySize, subType, profile);
            }
            else
            {
                var sizeTable = BuildProductSizeTable(p, variants, sizeRows, slot, fitKey);
                decimal personalEaseShiftCm = ComputePersonalEaseShiftFromReviews(profile, fitKey, categoryName);
                evaluatedSizes = sizeTable
                    .Select(row => EvaluateSingleSizeFit(
                        row,
                        slot,
                        fitKey,
                        stretchPct,
                        personalEaseShiftCm,
                        profile,
                        stockBySize.GetValueOrDefault(row.SizeCode, 0)))
                    .ToList();
            }

            var bestOverallSize = evaluatedSizes
                .OrderByDescending(x => x.FitScore)
                .First();

            var orderedByAvailabilityAndFit = evaluatedSizes
                .OrderByDescending(x => x.InStock && x.FitScore >= 68 ? 1 : 0)
                .ThenByDescending(x => x.FitScore)
                .ToList();

            var bestInStockSize = orderedByAvailabilityAndFit.FirstOrDefault(x => x.InStock);
            var recommendedSizeEval = (bestInStockSize != null && bestInStockSize.FitScore >= 66)
                ? bestInStockSize
                : bestOverallSize;

            string effectiveSelectedSize = !string.IsNullOrWhiteSpace(requestedSize)
                ? NormalizeVariantSizeCode(requestedSize, slot)
                : recommendedSizeEval.SizeCode;

            var selectedSizeEval = evaluatedSizes.FirstOrDefault(x => x.SizeCode.Equals(effectiveSelectedSize, StringComparison.OrdinalIgnoreCase))
                ?? EvaluateFallbackRequestedSize(p, effectiveSelectedSize, slot, subType, fitKey, stretchPct, categoryName, profile, stockBySize.GetValueOrDefault(effectiveSelectedSize, 0));

            // Chọn màu sắc tối ưu theo tông da, món phối kèm & tồn kho ở size gợi ý
            var rankedColors = distinctColors
                .Select(c =>
                {
                    int stockInRecSize = variants.Count > 0
                        ? stockByColorSize.GetValueOrDefault($"{c.ColorName}||{recommendedSizeEval.SizeCode}", 0)
                        : c.TotalStock;
                    string displayLabel = ResolveDisplayColorLabel(c.ColorName, p.TenSanPham, c.Hex);
                    var harmony = EvaluateColorSkinHarmony(displayLabel, c.Hex, slot, subType, profile.SkinAnalysis);
                    bool boughtColorBefore = profile.ColorPurchaseCounts.ContainsKey(c.ColorName)
                                          || profile.ColorPurchaseCounts.ContainsKey(displayLabel);
                    return new
                    {
                        c.ColorName,
                        DisplayLabel = displayLabel,
                        c.Hex,
                        c.TotalStock,
                        StockInRecSize = stockInRecSize,
                        Harmony = harmony,
                        RankScore = harmony.Points + (stockInRecSize > 0 ? 20 : (c.TotalStock > 0 ? 5 : -30)) + (boughtColorBefore ? 2 : 0)
                    };
                })
                .OrderByDescending(x => x.RankScore)
                .ToList();

            var bestColor = rankedColors.First();
            string effectiveSelectedColor;
            string effectiveSelectedHex;
            if (!string.IsNullOrWhiteSpace(requestedColor))
            {
                var matchCol = distinctColors.FirstOrDefault(c => c.ColorName.Equals(requestedColor.Trim(), StringComparison.OrdinalIgnoreCase));
                if (matchCol != null)
                {
                    effectiveSelectedColor = matchCol.ColorName;
                    effectiveSelectedHex = matchCol.Hex;
                }
                else
                {
                    effectiveSelectedColor = requestedColor.Trim();
                    effectiveSelectedHex = TryOn3DSeedHelper.ResolveHex(effectiveSelectedColor, p.TenSanPham);
                }
            }
            else if (isCandidateEvaluation)
            {
                effectiveSelectedColor = bestColor.ColorName;
                effectiveSelectedHex = bestColor.Hex;
            }
            else
            {
                var fallbackCol = distinctColors.FirstOrDefault(c => c.TotalStock > 0) ?? distinctColors.First();
                effectiveSelectedColor = fallbackCol.ColorName;
                effectiveSelectedHex = fallbackCol.Hex;
            }

            string selectedColorDisplay = ResolveDisplayColorLabel(effectiveSelectedColor, p.TenSanPham, effectiveSelectedHex);
            string bestColorDisplay = bestColor.DisplayLabel;

            var reasons = new List<AdvisorReasonDto>();
            bool hasHardIssue = false;
            int hardScoreCap = 100;

            // -----------------------------------------------------------------
            // TIÊU CHÍ 1: GIỚI TÍNH HỒ SƠ / STUDIO vs GIỚI TÍNH SẢN PHẨM
            // -----------------------------------------------------------------
            string productGender = DetectEffectiveProductGender(p, slot);
            bool hasGenderMismatch = productGender != "Unisex"
                                  && !string.Equals(productGender, profile.EffectiveGender, StringComparison.OrdinalIgnoreCase);

            int genderPoints;
            if (hasGenderMismatch)
            {
                genderPoints = 0;
                hasHardIssue = true;
                hardScoreCap = Math.Min(hardScoreCap, 38);

                string sourceNote = (profile.DbGender != null && string.Equals(profile.DbGender, profile.EffectiveGender, StringComparison.OrdinalIgnoreCase))
                    ? $"Hồ sơ CSDL của {(string.IsNullOrWhiteSpace(profile.CustomerName) ? "bạn" : profile.CustomerName)} ghi nhận giới tính {profile.DbGender}"
                    : $"Chế độ người mẫu hiện tại đang thiết lập giới tính {profile.EffectiveGender}";

                reasons.Add(new AdvisorReasonDto
                {
                    Type = "issue",
                    Title = $"Không khớp giới tính ({profile.EffectiveGender} vs sản phẩm {productGender})",
                    Detail = $"{sourceNote}, trong khi \"{p.TenSanPham}\" được thiết kế theo phom cỡ {productGender}."
                });
            }
            else if (string.Equals(productGender, profile.EffectiveGender, StringComparison.OrdinalIgnoreCase))
            {
                genderPoints = 18;
            }
            else
            {
                genderPoints = 15; // Unisex
            }

            // -----------------------------------------------------------------
            // TIÊU CHÍ 2: ĐỘ VỪA SỐ ĐO / CỠ GIÀY / KÍCH THƯỚC PHỤ KIỆN & TỒN KHO
            // -----------------------------------------------------------------
            var activeSizeEval = isCandidateEvaluation ? recommendedSizeEval : selectedSizeEval;
            int sizeCmPoints = (int)Math.Round(activeSizeEval.FitScore * 0.22m, MidpointRounding.AwayFromZero);

            if (bestOverallSize.FitScore < 52)
            {
                hasHardIssue = true;
                hardScoreCap = Math.Min(hardScoreCap, 52);
                reasons.Add(new AdvisorReasonDto
                {
                    Type = "issue",
                    Title = slot == "shoes"
                        ? $"Dải cỡ giày hiện có lệch cỡ chân chuẩn ({bestOverallSize.PrimaryDeltaNote})"
                        : $"Dải size hiện có chưa đáp ứng số đo ({bestOverallSize.PrimaryDeltaNote})",
                    Detail = $"Đối chiếu thông số thực tế, ngay cả cỡ {bestOverallSize.SizeCode} vẫn {bestOverallSize.DetailExplanation}."
                });
            }
            else if (!isCandidateEvaluation
                  && !selectedSizeEval.SizeCode.Equals(recommendedSizeEval.SizeCode, StringComparison.OrdinalIgnoreCase)
                  && (recommendedSizeEval.FitScore - selectedSizeEval.FitScore >= 8 || selectedSizeEval.IsTight || selectedSizeEval.IsTooLoose))
            {
                string unitWord = slot == "shoes" ? "Cỡ giày" : "Size";
                reasons.Add(new AdvisorReasonDto
                {
                    Type = selectedSizeEval.FitScore < 55 ? "issue" : "warning",
                    Title = $"{unitWord} {selectedSizeEval.SizeCode} đang chọn {selectedSizeEval.ShortStatusLabel} — nên đổi sang {recommendedSizeEval.SizeCode}",
                    Detail = $"{selectedSizeEval.DetailExplanation}. Chuyển sang {unitWord.ToLowerInvariant()} {recommendedSizeEval.SizeCode} ({recommendedSizeEval.DimensionSummary}) sẽ vừa vặn hơn."
                });
            }
            else if (activeSizeEval.FitScore >= 80)
            {
                string unitTitle = slot == "shoes"
                    ? $"Cỡ giày {activeSizeEval.SizeCode} vừa vặn chiều dài bàn chân"
                    : (slot == "accessory"
                        ? $"Kích cỡ {activeSizeEval.SizeCode} cân đối với tỷ lệ cơ thể"
                        : $"Size {activeSizeEval.SizeCode} khớp chuẩn số đo cơ thể");

                reasons.Add(new AdvisorReasonDto
                {
                    Type = "positive",
                    Title = unitTitle,
                    Detail = string.IsNullOrWhiteSpace(activeSizeEval.DimensionSummary)
                        ? $"{activeSizeEval.DetailExplanation}."
                        : $"{activeSizeEval.DetailExplanation} ({activeSizeEval.DimensionSummary})."
                });
            }
            else if (!string.IsNullOrWhiteSpace(activeSizeEval.DetailExplanation))
            {
                reasons.Add(new AdvisorReasonDto
                {
                    Type = "warning",
                    Title = slot == "shoes"
                        ? $"Lưu ý độ ôm bàn chân ở cỡ {activeSizeEval.SizeCode}"
                        : $"Lưu ý độ vừa ở size {activeSizeEval.SizeCode}",
                    Detail = activeSizeEval.DetailExplanation
                });
            }

            // -----------------------------------------------------------------
            // TIÊU CHÍ 3: TÔN VÓC DÁNG / TỶ LỆ ĐÔI CHÂN / KHUNG NGƯỜI (0..16đ)
            // -----------------------------------------------------------------
            var silhouetteEval = slot switch
            {
                "shoes" => EvaluateShoeProportionForBody(p, subType, profile),
                "accessory" => EvaluateAccessoryProportionForBody(p, subType, profile),
                _ => EvaluateSilhouetteForBody(fitKey, slot, stretchPct, p.FormDang, profile, categoryName)
            };

            int silhouettePoints = silhouetteEval.Points;
            if (silhouetteEval.Reason != null)
            {
                reasons.Add(silhouetteEval.Reason);
            }

            int bodyAndFitPoints = Math.Clamp(sizeCmPoints + silhouettePoints, 0, 38);

            // -----------------------------------------------------------------
            // TIÊU CHÍ 4: TỒN KHO THỰC TẾ TRONG KHO HÀNG (Tối đa 16đ)
            // -----------------------------------------------------------------
            int stockPoints;
            int recSizeTotalStock = stockBySize.GetValueOrDefault(recommendedSizeEval.SizeCode, 0);
            int selectedPairStock = variants.Count > 0
                ? stockByColorSize.GetValueOrDefault($"{effectiveSelectedColor}||{activeSizeEval.SizeCode}", 0)
                : 0;

            if (totalProductStock <= 0)
            {
                stockPoints = 0;
                hasHardIssue = true;
                hardScoreCap = Math.Min(hardScoreCap, 42);
                reasons.Add(new AdvisorReasonDto
                {
                    Type = "issue",
                    Title = "Sản phẩm tạm hết hàng trong kho",
                    Detail = "Toàn bộ các biến thể kích cỡ và màu sắc của mẫu này hiện có số lượng tồn kho bằng 0."
                });
            }
            else if (bestInStockSize == null || (recSizeTotalStock <= 0 && bestOverallSize.FitScore - bestInStockSize.FitScore > 15))
            {
                stockPoints = 3;
                hardScoreCap = Math.Min(hardScoreCap, 60);
                string remainingSizes = string.Join(", ", stockBySize.Where(kv => kv.Value > 0).Select(kv => $"{kv.Key} (còn {kv.Value})"));
                reasons.Add(new AdvisorReasonDto
                {
                    Type = "issue",
                    Title = $"Cỡ phù hợp nhất ({bestOverallSize.SizeCode}) hiện đã hết hàng",
                    Detail = string.IsNullOrWhiteSpace(remainingSizes)
                        ? $"Kho hiện không còn cỡ {bestOverallSize.SizeCode} phù hợp với số đo của bạn."
                        : $"Cỡ chuẩn {bestOverallSize.SizeCode} cho vóc dáng của bạn hiện tồn kho = 0 (chỉ còn {remainingSizes}, dễ lệch độ vừa vặn)."
                });
            }
            else if (!isCandidateEvaluation && selectedPairStock <= 0)
            {
                int altColorStock = stockByColorSize.GetValueOrDefault($"{bestColor.ColorName}||{recommendedSizeEval.SizeCode}", 0);
                if (altColorStock > 0)
                {
                    stockPoints = 9;
                    reasons.Add(new AdvisorReasonDto
                    {
                        Type = "warning",
                        Title = $"Màu {selectedColorDisplay} cỡ {activeSizeEval.SizeCode} tạm hết kho",
                        Detail = $"Biến thể {selectedColorDisplay} - {activeSizeEval.SizeCode} hiện hết hàng, nhưng kho còn sẵn màu {bestColorDisplay} cỡ {recommendedSizeEval.SizeCode} ({altColorStock} sản phẩm)."
                    });
                }
                else
                {
                    stockPoints = 6;
                    reasons.Add(new AdvisorReasonDto
                    {
                        Type = "warning",
                        Title = $"Cỡ {activeSizeEval.SizeCode} đang chọn hiện hết hàng",
                        Detail = $"Vui lòng chuyển sang cỡ {recommendedSizeEval.SizeCode} còn sẵn kho ({recSizeTotalStock} sản phẩm)."
                    });
                }
            }
            else
            {
                stockPoints = 16;
                int confirmedStock = isCandidateEvaluation
                    ? Math.Max(1, bestColor.StockInRecSize > 0 ? bestColor.StockInRecSize : recSizeTotalStock)
                    : selectedPairStock;
                if (confirmedStock <= 4)
                {
                    reasons.Add(new AdvisorReasonDto
                    {
                        Type = "warning",
                        Title = $"Sắp hết hàng cỡ {activeSizeEval.SizeCode} (chỉ còn {confirmedStock} sản phẩm)",
                        Detail = $"Kho thực tế hiện còn đúng {confirmedStock} sản phẩm cho màu {selectedColorDisplay} cỡ {activeSizeEval.SizeCode}."
                    });
                }
            }

            // -----------------------------------------------------------------
            // TIÊU CHÍ 5: TÔNG DA (TongDa / MaMauDaHex) & MÀU SẮC BIẾN THỂ (0..14đ)
            // -----------------------------------------------------------------
            var selectedColorHarmony = EvaluateColorSkinHarmony(
                selectedColorDisplay,
                effectiveSelectedHex,
                slot,
                subType,
                profile.SkinAnalysis);
            int colorPoints = selectedColorHarmony.Points;

            if (!selectedColorHarmony.IsHarmonious)
            {
                string betterColorSuggestion = (!bestColor.ColorName.Equals(effectiveSelectedColor, StringComparison.OrdinalIgnoreCase)
                                             && bestColor.Harmony.Points >= selectedColorHarmony.Points + 3
                                             && bestColor.StockInRecSize > 0)
                    ? $" Bạn có thể đổi sang màu {bestColorDisplay} còn sẵn kho để tôn da rõ nét hơn."
                    : string.Empty;

                reasons.Add(new AdvisorReasonDto
                {
                    Type = "warning",
                    Title = $"Màu {selectedColorDisplay} tương phản thấp với {profile.SkinAnalysis.Label.ToLowerInvariant()}",
                    Detail = $"{selectedColorHarmony.ReasonDetail}{betterColorSuggestion}"
                });
            }
            else if (selectedColorHarmony.Points >= 13)
            {
                reasons.Add(new AdvisorReasonDto
                {
                    Type = "positive",
                    Title = slot == "shoes" && selectedColorHarmony.ElongatesLegs
                        ? $"Sắc {selectedColorDisplay} hài hòa tông da và kéo dài đôi chân"
                        : $"Sắc {selectedColorDisplay} tôn {profile.SkinAnalysis.Label.ToLowerInvariant()}",
                    Detail = selectedColorHarmony.ReasonDetail
                });
            }

            // -----------------------------------------------------------------
            // TIÊU CHÍ 6: PHỐI HỢP TRANG PHỤC VỚI MÓN ĐANG MẶC (PairedProductId)
            // -----------------------------------------------------------------
            var pairingEval = EvaluatePairedOutfitHarmony(
                p,
                slot,
                subType,
                fitKey,
                categoryName,
                selectedColorDisplay,
                effectiveSelectedHex,
                pairedProducts,
                profile);

            if (pairingEval.Reason != null)
            {
                reasons.Add(pairingEval.Reason);
            }

            // -----------------------------------------------------------------
            // TIÊU CHÍ 7: LỊCH SỬ ĐƠN HÀNG, ĐÁNH GIÁ & GIỎ HÀNG CSDL (0..14đ)
            // -----------------------------------------------------------------
            decimal effectiveUnitPrice = variants
                .Where(b => b.Gia > 0)
                .Select(b => b.Gia)
                .DefaultIfEmpty(p.Gia)
                .First();

            var historyEval = EvaluateHistoryAndCartAffinity(
                p,
                categoryName,
                slot,
                subType,
                fitKey,
                NormalizeMaterialLabel(p.ChatLieu, fabric3d),
                effectiveUnitPrice,
                pairedProducts.Count > 0,
                profile);

            int historyPoints = historyEval.Points;
            if (historyEval.HasHardNegativeReview)
            {
                hasHardIssue = true;
                hardScoreCap = Math.Min(hardScoreCap, 48);
            }
            foreach (var r in historyEval.Reasons)
            {
                reasons.Add(r);
            }

            // -----------------------------------------------------------------
            // TÍNH 3 CHỈ SỐ SUB-SCORE CHÍNH XÁC CHO PANEL STYLE & FIT (0..100%)
            // -----------------------------------------------------------------

            // 1) SizeFitScore ("Vừa số đo" — 0..100): kết hợp độ khớp số đo/cỡ chân + tình trạng sẵn hàng thực tế ở size đó
            int rawSizeFitScore = activeSizeEval.FitScore;
            if (totalProductStock <= 0)
            {
                rawSizeFitScore = Math.Min(rawSizeFitScore, 34);
            }
            else if (bestInStockSize == null || (recSizeTotalStock <= 0 && bestOverallSize.FitScore - bestInStockSize.FitScore > 15))
            {
                rawSizeFitScore = Math.Min(rawSizeFitScore, 52);
            }
            else if (!isCandidateEvaluation && selectedPairStock <= 0)
            {
                rawSizeFitScore = Math.Max(36, rawSizeFitScore - 16);
            }
            int sizeFitScore = Math.Clamp(rawSizeFitScore, 12, 99);

            // 2) StyleMatchScore ("Hợp phong cách" — 0..100): giới tính + lịch sử DonHangs/DanhGias/GioHangs + tầm giá + phong cách phối kèm
            int genderSubPts = hasGenderMismatch ? 8 : (string.Equals(productGender, profile.EffectiveGender, StringComparison.OrdinalIgnoreCase) ? 35 : 31);
            int historySubPts = historyEval.HasHardNegativeReview
                ? 0
                : (int)Math.Round(historyPoints / 14.0m * 47.0m, MidpointRounding.AwayFromZero);
            int pairingStyleSubPts = pairingEval.StylePoints; // 0..18
            int rawStyleMatchScore = genderSubPts + historySubPts + pairingStyleSubPts;
            if (hasGenderMismatch)
            {
                rawStyleMatchScore = Math.Min(rawStyleMatchScore, 34);
            }
            if (historyEval.HasHardNegativeReview)
            {
                rawStyleMatchScore = Math.Min(rawStyleMatchScore, 28);
            }
            int styleMatchScore = Math.Clamp(rawStyleMatchScore, 12, 99);

            // 3) BodyHarmonyScore ("Tôn vóc dáng & Tông da" — 0..100): tỷ lệ chiều cao/BMI/eo-hông + hòa sắc tông da + tỷ lệ món phối kèm
            int silhouetteSubPts = (int)Math.Round(silhouettePoints / 16.0m * 48.0m, MidpointRounding.AwayFromZero);
            int skinSubPts = (int)Math.Round(colorPoints / 14.0m * 32.0m, MidpointRounding.AwayFromZero);
            int pairingProportionSubPts = pairingEval.ProportionPoints; // 0..20
            int rawBodyHarmonyScore = silhouetteSubPts + skinSubPts + pairingProportionSubPts;
            if (hasGenderMismatch)
            {
                rawBodyHarmonyScore = Math.Min(rawBodyHarmonyScore, 42);
            }
            int bodyHarmonyScore = Math.Clamp(rawBodyHarmonyScore, 15, 99);

            // Điểm tổng hợp FitScore / Score (0..100) đồng nhất với 3 trụ cột và các ràng buộc lỗi cứng
            int weightedComposite = (int)Math.Round(
                sizeFitScore * 0.40m + bodyHarmonyScore * 0.33m + styleMatchScore * 0.27m,
                MidpointRounding.AwayFromZero);
            int legacyFiveCriteria = genderPoints + bodyAndFitPoints + stockPoints + colorPoints + historyPoints + pairingEval.NetBonusDelta;
            int blendedRaw = (int)Math.Round((weightedComposite + legacyFiveCriteria) / 2.0m, MidpointRounding.AwayFromZero);
            int finalScore = Math.Clamp(Math.Min(blendedRaw, hardScoreCap), 12, 99);

            var orderedReasons = reasons
                .OrderBy(r => r.Type switch
                {
                    "issue" => 0,
                    "warning" => 1,
                    _ => 2
                })
                .Take(5)
                .ToList();

            if (orderedReasons.Count == 0)
            {
                orderedReasons.Add(new AdvisorReasonDto
                {
                    Type = "positive",
                    Title = $"Phù hợp với hồ sơ {profile.EffectiveGender} ({profile.HeightCm:0.#}cm / {profile.WeightKg:0.#}kg)",
                    Detail = $"Thiết kế và kích cỡ {recommendedSizeEval.SizeCode} tương thích hài hòa với tỷ lệ cơ thể hiện tại."
                });
            }

            bool isSuitable = finalScore >= 70 && !hasHardIssue;
            string verdict;
            string verdictLabel;
            if (hasHardIssue || finalScore < 50)
            {
                verdict = "not_suitable";
                verdictLabel = "Chưa phù hợp";
                isSuitable = false;
            }
            else if (finalScore < 78)
            {
                verdict = "caution";
                verdictLabel = "Khá phù hợp (lưu ý)";
            }
            else
            {
                verdict = "suitable";
                verdictLabel = "Rất phù hợp";
            }

            return new ProductEvaluationInternal
            {
                Score = finalScore,
                SizeFitScore = sizeFitScore,
                StyleMatchScore = styleMatchScore,
                BodyHarmonyScore = bodyHarmonyScore,
                HasHardIssue = hasHardIssue,
                HasGenderMismatch = hasGenderMismatch,
                IsSuitable = isSuitable,
                Verdict = verdict,
                VerdictLabel = verdictLabel,
                Slot = slot,
                SubType = subType,
                Mesh = mesh,
                FitKey = fitKey,
                FitLabel = FormatSlotStyleOrFitLabel(p.FormDang, slot, subType, fitKey),
                MaterialLabel = NormalizeMaterialLabel(p.ChatLieu, fabric3d),
                StretchPct = stretchPct,
                CategoryName = categoryName,
                ProductGender = productGender,
                EffectiveSelectedColor = effectiveSelectedColor,
                EffectiveSelectedColorLabel = selectedColorDisplay,
                EffectiveSelectedSize = effectiveSelectedSize,
                RecommendedSize = recommendedSizeEval.SizeCode,
                RecommendedSizeStock = recSizeTotalStock,
                RecommendedSizeFitScore = recommendedSizeEval.FitScore,
                RecommendedColor = bestColor.ColorName,
                RecommendedColorLabel = bestColorDisplay,
                RecommendedColorHex = bestColor.Hex,
                RecommendedColorInRecSizeStock = bestColor.StockInRecSize,
                EstimatedShoeEu = activeSizeEval.EstimatedShoeEu,
                EstimatedFootCm = activeSizeEval.EstimatedFootCm,
                UsedVerifiedDbShoeSize = activeSizeEval.UsedVerifiedDbShoeSize,
                MatchedPurchasedCategory = historyEval.MatchedPurchasedCategory,
                MatchedCartItemName = FirstNonEmpty(pairingEval.MatchedPairedProductName, historyEval.MatchedCartItemName),
                Reasons = orderedReasons
            };
        }

        // =========================================================================
        // 3. PHÂN LOẠI 4 VỊ TRÍ STUDIO 2.5D & CHẤM ĐIỂM GIÀY / PHỤ KIỆN / PHỐI BỘ
        // =========================================================================

        private static StudioProductClassification ClassifyStudioProduct(SanPham p, string? slotHint = null)
        {
            string? catName = p.LoaiSanPham?.TenLoaiSanPham;
            string? parentCatName = p.LoaiSanPham?.LoaiCha?.TenLoaiSanPham;
            var (slot, subType, isIntimateOrSock) = ClassifyStudioSlotAndSubType(
                p.TenSanPham,
                catName,
                parentCatName,
                p.MoTa,
                FirstNonEmpty(slotHint, p.ViTriMac3D));

            var (_, _, defMesh, defFab, defFit, defStretch) = TryOn3DSeedHelper.Classify(
                p.TenSanPham,
                catName,
                p.MoTa,
                p.ChatLieu,
                p.FormDang);

            string mesh = !string.IsNullOrWhiteSpace(p.MaPhoi3D)
                ? p.MaPhoi3D.Trim()
                : slot switch
                {
                    "shoes" => $"Shoes_{CultureInfo.InvariantCulture.TextInfo.ToTitleCase(subType)}",
                    "accessory" => $"Acc_{CultureInfo.InvariantCulture.TextInfo.ToTitleCase(subType)}",
                    _ => defMesh ?? "Top_TShirt"
                };

            string fabric3d = !string.IsNullOrWhiteSpace(p.ChatLieuVai3D) && p.ChatLieuVai3D != "cotton"
                ? p.ChatLieuVai3D.Trim().ToLowerInvariant()
                : (slot is "shoes" or "accessory" ? InferAccessoryOrShoeMaterial(p.TenSanPham, p.ChatLieu, subType) : defFab);

            string fitKey = NormalizeFitKey(p.FormDang, string.IsNullOrWhiteSpace(p.FormDang3D) ? defFit : p.FormDang3D, p.TenSanPham);
            decimal stretchPct = p.DoCoGianVai > 0 ? p.DoCoGianVai : defStretch;

            return new StudioProductClassification(slot, subType, mesh, fabric3d, fitKey, stretchPct, isIntimateOrSock);
        }

        private static (string Slot, string SubType, bool IsIntimateOrSock) ClassifyStudioSlotAndSubType(
            string? productName,
            string? categoryName,
            string? parentCategoryName,
            string? description,
            string? storedOrHintSlot)
        {
            string normName = NormalizeText(productName);
            string normCat = NormalizeText(categoryName);
            string normParent = NormalizeText(parentCategoryName);
            string normDesc = NormalizeText(description);

            string paddedName = PadWords(normName);
            string paddedCat = PadWords($"{normCat} {normParent}");
            string paddedAll = PadWords($"{normName} {normCat} {normParent}");

            // Phát hiện đồ lót / tất vớ để không bao giờ gợi ý nhầm vào danh sách thay thế Studio
            bool isSock = HasAnyWord(paddedCat, "tat", "vo")
                       || StartsWithAnyWord(normName, "tat ", "vo ", "combo tat", "set tat", "doi tat");
            bool isUnderwear = paddedCat.Contains(" do lot ", StringComparison.Ordinal)
                            || paddedCat.Contains(" noi y ", StringComparison.Ordinal)
                            || paddedName.Contains(" quan lot ", StringComparison.Ordinal)
                            || paddedName.Contains(" ao lot ", StringComparison.Ordinal)
                            || paddedName.Contains(" boxer ", StringComparison.Ordinal)
                            || paddedName.Contains(" do lot ", StringComparison.Ordinal);

            if (isSock)
            {
                return ("accessory", "socks", true);
            }

            if (isUnderwear)
            {
                return ("bottom", "underwear", true);
            }

            string cleanHint = (storedOrHintSlot ?? string.Empty).Trim().ToLowerInvariant();
            if (cleanHint == "shoes")
            {
                return ("shoes", DetectShoeSubType(paddedName, paddedCat, normDesc), false);
            }
            if (cleanHint == "accessory")
            {
                return ("accessory", DetectAccessorySubType(paddedName, paddedCat, normDesc), false);
            }

            // Kiểm tra danh từ chính ở đầu tên sản phẩm hoặc danh mục Áo / Quần / Váy để tránh nhầm "Áo có mũ" hay "Quần túi hộp" sang Phụ kiện
            bool isExplicitClothingCategory =
                (HasAnyWord(paddedCat, "ao", "quan", "dam", "vay", "vest", "veston", "blazer", "jean", "jeans", "khaki", "kaki", "short", "jogger", "polo", "hoodie")
                 && !HasAnyWord(paddedCat, "giay", "dep", "sandal", "phu kien", "tui", "balo", "vi", "that lung", "day lung"));

            bool startsWithClothingNoun = StartsWithAnyWord(
                normName,
                "ao ", "quan ", "dam ", "vay ", "chan vay ", "bo ", "set ", "blazer ", "hoodie ", "cardigan ", "sweater ", "jacket ", "polo ", "so mi ", "jumpsuit ");

            // 1. Nhận diện GIÀY (Bắt buộc kiểm tra TRƯỚC Phụ kiện vì trong CSDL 'Giày' có LoaiCha là 'Phụ Kiện')
            bool isShoeCategory = HasAnyWord(paddedCat, "giay", "sneaker", "boots", "boot", "bootie", "loafer", "sandal", "dep", "guoc")
                               || paddedCat.Contains(" cao got ", StringComparison.Ordinal);
            bool isShoeName = !startsWithClothingNoun && (
                StartsWithAnyWord(normName, "giay ", "sneaker ", "boots ", "boot ", "bootie ", "loafer ", "sandal ", "dep ", "guoc ")
                || HasAnyWord(paddedName, "giay", "sneaker", "sneakers", "boots", "bootie", "loafer", "loafers", "moccasin", "sandal", "sandals", "stiletto", "slingback", "guoc")
                || paddedName.Contains(" cao got ", StringComparison.Ordinal)
                || paddedName.Contains(" chelsea boot ", StringComparison.Ordinal)
                || paddedName.Contains(" slip on ", StringComparison.Ordinal));

            if (isShoeCategory || (!isExplicitClothingCategory && isShoeName))
            {
                return ("shoes", DetectShoeSubType(paddedName, paddedCat, normDesc), false);
            }

            // 2. Nhận diện PHỤ KIỆN / TÚI XÁCH / BALO / VÍ / THẮT LƯNG / MŨ / KÍNH / KHĂN
            bool isAccessoryCategory = HasAnyWord(paddedCat, "balo", "kinh", "khan", "dong ho", "trang suc")
                                    || paddedCat.Contains(" phu kien ", StringComparison.Ordinal)
                                    || paddedCat.Contains(" tui ", StringComparison.Ordinal)
                                    || paddedCat.Contains(" vi da ", StringComparison.Ordinal)
                                    || paddedCat.Contains(" day lung ", StringComparison.Ordinal)
                                    || paddedCat.Contains(" that lung ", StringComparison.Ordinal)
                                    || paddedCat.Contains(" ca vat ", StringComparison.Ordinal);

            bool isAccessoryName = !startsWithClothingNoun && (
                StartsWithAnyWord(normName, "tui ", "balo ", "ba lo ", "vi ", "that lung ", "day lung ", "day nit ", "non ", "mu ", "kinh ", "mat kinh ", "khan ", "ca vat ", "caravat ", "dong ho ", "vong ", "day chuyen ", "bong tai ")
                || paddedName.Contains(" tui xach ", StringComparison.Ordinal)
                || paddedName.Contains(" tui deo ", StringComparison.Ordinal)
                || paddedName.Contains(" tui tote ", StringComparison.Ordinal)
                || paddedName.Contains(" tui kep nach ", StringComparison.Ordinal)
                || paddedName.Contains(" tui mini ", StringComparison.Ordinal)
                || paddedName.Contains(" clutch ", StringComparison.Ordinal)
                || paddedName.Contains(" handbag ", StringComparison.Ordinal)
                || paddedName.Contains(" backpack ", StringComparison.Ordinal)
                || paddedName.Contains(" vi da ", StringComparison.Ordinal)
                || paddedName.Contains(" vi cam tay ", StringComparison.Ordinal)
                || paddedName.Contains(" wallet ", StringComparison.Ordinal)
                || paddedName.Contains(" that lung ", StringComparison.Ordinal)
                || paddedName.Contains(" day lung ", StringComparison.Ordinal)
                || paddedName.Contains(" day nit ", StringComparison.Ordinal)
                || paddedName.Contains(" mat kinh ", StringComparison.Ordinal)
                || paddedName.Contains(" kinh mat ", StringComparison.Ordinal)
                || paddedName.Contains(" kinh ram ", StringComparison.Ordinal)
                || paddedName.Contains(" sunglasses ", StringComparison.Ordinal)
                || paddedName.Contains(" khan choang ", StringComparison.Ordinal)
                || paddedName.Contains(" khan lua ", StringComparison.Ordinal)
                || paddedName.Contains(" ca vat ", StringComparison.Ordinal));

            if ((!isExplicitClothingCategory && isAccessoryCategory) || (!isExplicitClothingCategory && isAccessoryName))
            {
                return ("accessory", DetectAccessorySubType(paddedName, paddedCat, normDesc), false);
            }

            // 3. Trang phục mặc thân trên / thân dưới / nguyên bộ (top, bottom, full_body)
            var (_, defSlot, defMesh, _, _, _) = TryOn3DSeedHelper.Classify(productName, categoryName, description);
            string resolvedClothingSlot = cleanHint is "top" or "bottom" or "full_body"
                ? cleanHint
                : (defSlot ?? "top");

            string clothingSubType = DetectClothingSubType(resolvedClothingSlot, defMesh, paddedAll);
            return (resolvedClothingSlot, clothingSubType, false);
        }

        private static string DetectShoeSubType(string paddedName, string paddedCat, string normDesc)
        {
            string combined = $"{paddedName} {paddedCat} {PadWords(normDesc)}";
            if (combined.Contains(" cao got ", StringComparison.Ordinal)
                || HasAnyWord(combined, "heels", "heel", "stiletto", "slingback", "pump", "guoc"))
            {
                return "heels";
            }

            if (HasAnyWord(combined, "boots", "boot", "bootie", "chelsea")
                || combined.Contains(" co cao ", StringComparison.Ordinal)
                || combined.Contains(" cao co ", StringComparison.Ordinal))
            {
                return "boots";
            }

            if (HasAnyWord(combined, "oxford", "derby", "brogue")
                || combined.Contains(" giay tay ", StringComparison.Ordinal))
            {
                return "oxford";
            }

            if (HasAnyWord(combined, "loafer", "loafers", "moccasin", "mule")
                || combined.Contains(" giay luoi ", StringComparison.Ordinal)
                || combined.Contains(" slip on ", StringComparison.Ordinal)
                || combined.Contains(" mary jane ", StringComparison.Ordinal))
            {
                return "loafer";
            }

            if (HasAnyWord(combined, "sandal", "sandals", "dep", "slide")
                || combined.Contains(" xang dan ", StringComparison.Ordinal))
            {
                return "sandal";
            }

            return "sneaker";
        }

        private static string DetectAccessorySubType(string paddedName, string paddedCat, string normDesc)
        {
            string combined = $"{paddedName} {paddedCat} {PadWords(normDesc)}";
            if ( combined.Contains(" that lung ", StringComparison.Ordinal)
              || combined.Contains(" day lung ", StringComparison.Ordinal)
              || combined.Contains(" day nit ", StringComparison.Ordinal)
              || HasAnyWord(combined, "belt"))
            {
                return "belt";
            }

            if (HasAnyWord(combined, "tui", "tote", "crossbody", "clutch", "handbag", "balo", "backpack")
                || combined.Contains(" ba lo ", StringComparison.Ordinal)
                || combined.Contains(" deo cheo ", StringComparison.Ordinal)
                || combined.Contains(" kep nach ", StringComparison.Ordinal))
            {
                return "bag";
            }

            if (HasAnyWord(combined, "vi", "wallet", "cardholder")
                || combined.Contains(" vi da ", StringComparison.Ordinal))
            {
                return "wallet";
            }

            if (HasAnyWord(combined, "kinh", "sunglasses"))
            {
                return "glasses";
            }

            if (HasAnyWord(combined, "non", "mu", "cap", "bucket", "beanie", "beret"))
            {
                return "hat";
            }

            if (HasAnyWord(combined, "khan", "scarf", "caravat", "tie")
                || combined.Contains(" ca vat ", StringComparison.Ordinal))
            {
                return "scarf";
            }

            return "accessory";
        }

        private static string DetectClothingSubType(string slot, string? mesh, string paddedAll)
        {
            if (slot == "full_body") return "dress";
            if (slot == "bottom")
            {
                if (paddedAll.Contains(" chan vay ", StringComparison.Ordinal) || HasAnyWord(paddedAll, "skirt")) return "skirt";
                if (HasAnyWord(paddedAll, "short", "shorts", "sooc")) return "shorts";
                if (HasAnyWord(paddedAll, "jean", "jeans", "denim")) return "jeans";
                return "pants";
            }

            return mesh switch
            {
                "Top_Blazer" => "blazer",
                "Top_Jacket" => "jacket",
                "Top_Hoodie" => "hoodie",
                "Top_Sweater" => "sweater",
                "Top_Shirt" => "shirt",
                "Top_Polo" => "polo",
                _ => "tshirt"
            };
        }

        private static string InferAccessoryOrShoeMaterial(string? productName, string? chatLieu, string subType)
        {
            string norm = NormalizeText($"{productName} {chatLieu}");
            if (norm.Contains("da lon") || norm.Contains("suede")) return "leather";
            if (norm.Contains("canvas") || norm.Contains("vai bo")) return "cotton";
            if (norm.Contains("lua") || norm.Contains("silk") || norm.Contains("satin")) return "silk";
            if (norm.Contains("len") || norm.Contains("ni") || norm.Contains("wool")) return "wool";
            if (subType is "boots" or "loafer" or "oxford" or "heels" or "belt" or "wallet" or "bag") return "leather";
            return "cotton";
        }

        // -------------------------------------------------------------------------
        // 3.1 ĐÁNH GIÁ KÍCH CỠ GIÀY (EU/VN 35..39 NỮ, 39..44 NAM + LỊCH SỬ MUA GIÀY)
        // -------------------------------------------------------------------------

        private static (decimal IdealEu, decimal FootLengthCm, bool FromDbHistory, string SourceNote) EstimateIdealShoeSizeForProfile(
            ResolvedCustomerProfile profile,
            string subType,
            string? productName)
        {
            // 1. Kiểm tra cỡ giày khách đã từng mua & đánh giá >= 4 sao trong CSDL (khi khách không kéo chiều cao/giới tính lệch xa hồ sơ gốc)
            bool canTrustDbShoeSize =
                (!profile.HasLiveSliderDelta
                 || (!profile.DbSavedHeightCm.HasValue || Math.Abs(profile.HeightCm - profile.DbSavedHeightCm.Value) <= 4.0m))
                && (profile.DbGender == null || string.Equals(profile.DbGender, profile.EffectiveGender, StringComparison.OrdinalIgnoreCase));

            if (canTrustDbShoeSize)
            {
                var genderWeights = profile.EffectiveGender == "Nữ"
                    ? profile.FemaleShoeSizeWeights
                    : profile.MaleShoeSizeWeights;

                int? bestDbSize = null;
                if (genderWeights.Count > 0)
                {
                    bestDbSize = genderWeights.OrderByDescending(kv => kv.Value).First().Key;
                }
                else if (profile.UnisexShoeSizeWeights.Count > 0)
                {
                    var candidate = profile.UnisexShoeSizeWeights.OrderByDescending(kv => kv.Value).First().Key;
                    bool plausibleForGender = profile.EffectiveGender == "Nữ"
                        ? candidate is >= 34 and <= 40
                        : candidate is >= 38 and <= 45;
                    if (plausibleForGender)
                    {
                        bestDbSize = candidate;
                    }
                }

                if (bestDbSize.HasValue)
                {
                    decimal dbEu = bestDbSize.Value;
                    decimal dbFootCm = EstimateFootLengthCmFromEu(dbEu);
                    string prodRef = !string.IsNullOrWhiteSpace(profile.LastVerifiedShoeProductName)
                        ? $" (theo cỡ giày bạn từng đặt mua \"{profile.LastVerifiedShoeProductName}\")"
                        : " (theo lịch sử cỡ giày bạn đã mua trong CSDL)";
                    return (dbEu, dbFootCm, true, prodRef);
                }
            }

            // 2. Ước lượng nhân trắc học EU/VN từ Chiều cao (cm) + hiệu chỉnh độ bè bàn chân theo BMI + kiểu mũi giày
            decimal idealEu;
            if (profile.EffectiveGender == "Nữ")
            {
                // Nữ: 150..175cm -> dải chuẩn 35..39 EU
                decimal baseEu = 35.0m + (profile.HeightCm - 150.0m) * (4.0m / 25.0m);
                decimal bmiAdj = profile.Bmi >= 27.5m ? 0.80m
                    : (profile.Bmi >= 24.5m ? 0.45m
                    : (profile.Bmi < 18.0m ? -0.35m : 0.0m));

                string normProd = NormalizeText(productName);
                bool narrowToeBox = subType == "heels"
                                 || normProd.Contains("mui nhon")
                                 || (subType == "boots" && profile.Bmi >= 24.0m);
                if (narrowToeBox && profile.Bmi >= 23.5m)
                {
                    bmiAdj += 0.30m;
                }

                decimal maxFemaleEu = profile.HeightCm > 176m ? 40.0m : 39.2m;
                idealEu = Math.Clamp(Math.Round(baseEu + bmiAdj, 1), 35.0m, maxFemaleEu);
            }
            else
            {
                // Nam: 162..188cm -> dải chuẩn 39..44 EU
                decimal baseEu = 39.0m + (profile.HeightCm - 162.0m) * (5.0m / 26.0m);
                decimal bmiAdj = profile.Bmi >= 28.0m ? 0.80m
                    : (profile.Bmi >= 25.0m ? 0.45m
                    : (profile.Bmi < 18.2m ? -0.35m : 0.0m));

                string normProd = NormalizeText(productName);
                if ((subType is "oxford" or "boots" || normProd.Contains("mui nhon")) && profile.Bmi >= 24.5m)
                {
                    bmiAdj += 0.25m;
                }

                decimal minMaleEu = profile.HeightCm < 160m ? 38.5m : 39.0m;
                decimal maxMaleEu = profile.HeightCm > 190m ? 45.0m : 44.3m;
                idealEu = Math.Clamp(Math.Round(baseEu + bmiAdj, 1), minMaleEu, maxMaleEu);
            }

            decimal footCm = EstimateFootLengthCmFromEu(idealEu);
            return (idealEu, footCm, false, string.Empty);
        }

        private static List<SizeFitEvaluation> EvaluateShoeSizesForProfile(
            SanPham p,
            List<BienTheSanPham> variants,
            Dictionary<string, int> stockBySize,
            string subType,
            ResolvedCustomerProfile profile)
        {
            var (idealEu, footCm, fromDbHistory, sourceNote) = EstimateIdealShoeSizeForProfile(profile, subType, p.TenSanPham);
            int roundedIdealEu = (int)Math.Round(idealEu, MidpointRounding.AwayFromZero);

            var availableCodes = variants
                .Select(b => NormalizeVariantSizeCode(b.KichCo, "shoes"))
                .Where(s => !string.IsNullOrWhiteSpace(s))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();

            if (availableCodes.Count == 0)
            {
                availableCodes = profile.EffectiveGender == "Nữ"
                    ? new List<string> { "35", "36", "37", "38", "39" }
                    : new List<string> { "39", "40", "41", "42", "43" };
            }

            var results = new List<SizeFitEvaluation>(availableCodes.Count);
            foreach (var code in availableCodes)
            {
                results.Add(EvaluateSingleShoeSizeCode(
                    code,
                    idealEu,
                    roundedIdealEu,
                    footCm,
                    fromDbHistory,
                    sourceNote,
                    subType,
                    profile,
                    stockBySize.GetValueOrDefault(code, 0)));
            }

            return results
                .OrderBy(r => GetShoeOrGarmentSizeSortOrder(r.SizeCode))
                .ToList();
        }

        private static SizeFitEvaluation EvaluateSingleShoeSizeCode(
            string sizeCode,
            decimal idealEu,
            int roundedIdealEu,
            decimal footCm,
            bool fromDbHistory,
            string sourceNote,
            string subType,
            ResolvedCustomerProfile profile,
            int stockCount)
        {
            if (IsFreeSizeCode(sizeCode))
            {
                return new SizeFitEvaluation
                {
                    SizeCode = sizeCode,
                    FitScore = 80,
                    InStock = stockCount > 0,
                    ShortStatusLabel = "linh hoạt",
                    PrimaryDeltaNote = "Cỡ Freesize co giãn",
                    DimensionSummary = $"bàn chân ~{footCm:0.0}cm (cỡ chuẩn {roundedIdealEu} EU)",
                    DetailExplanation = $"Thiết kế Freesize tương thích với bàn chân ~{footCm:0.0}cm (chiều cao {profile.HeightCm:0.#}cm){sourceNote}",
                    EstimatedShoeEu = idealEu,
                    EstimatedFootCm = footCm,
                    UsedVerifiedDbShoeSize = fromDbHistory
                };
            }

            decimal variantEu;
            bool mappedFromLetter = false;
            if (!TryParseShoeSizeEu(sizeCode, out variantEu))
            {
                mappedFromLetter = true;
                variantEu = MapLetterSizeToShoeEu(sizeCode, profile.EffectiveGender);
            }

            decimal diff = variantEu - idealEu; // >0: giày rộng hơn chân; <0: giày chật hơn chân
            decimal absDiff = Math.Abs(diff);

            int fitScore;
            bool isTight = false;
            bool isTooLoose = false;
            string shortStatus;
            string detail;

            string sizeDisplay = mappedFromLetter
                ? $"size {sizeCode} (~cỡ {variantEu:0.#} EU)"
                : $"cỡ {sizeCode}";

            if (absDiff <= 0.55m)
            {
                fitScore = (int)Math.Clamp(Math.Round(96m - absDiff * 10m, MidpointRounding.AwayFromZero), 89m, 97m);
                if (fromDbHistory && absDiff <= 0.4m)
                {
                    fitScore = Math.Min(98, fitScore + 2);
                }
                shortStatus = "vừa chuẩn cỡ chân";
                detail = $"{char.ToUpperInvariant(sizeDisplay[0])}{sizeDisplay[1..]} ôm vừa vặn chiều dài bàn chân ~{footCm:0.0}cm cho chiều cao {profile.HeightCm:0.#}cm / {profile.WeightKg:0.#}kg{sourceNote}";
            }
            else if (diff > 0m && diff <= 1.25m)
            {
                // Dư nửa đến 1 size: đi tất dày / lót giày được, đặc biệt thoải mái với Sneaker & Boots
                bool forgivingShoe = subType is "sneaker" or "boots";
                fitScore = forgivingShoe ? 81 : 75;
                shortStatus = "hơi dư nhẹ mũi chân";
                detail = $"{char.ToUpperInvariant(sizeDisplay[0])}{sizeDisplay[1..]} dư khoảng {diff * 0.67m:0.0}cm so với bàn chân ~{footCm:0.0}cm (cỡ chuẩn {roundedIdealEu}){(forgivingShoe ? ", vẫn đi êm khi mang tất" : ", có thể hơi nhấc gót nhẹ")}";
            }
            else if (diff < 0m && absDiff <= 1.20m)
            {
                isTight = true;
                fitScore = 54;
                shortStatus = "hơi kích mũi chân";
                detail = $"{char.ToUpperInvariant(sizeDisplay[0])}{sizeDisplay[1..]} nhỏ hơn cỡ chân chuẩn {roundedIdealEu} EU (~{footCm:0.0}cm), dễ bó ngón chân khi di chuyển lâu";
            }
            else if (diff > 1.25m)
            {
                isTooLoose = true;
                fitScore = (int)Math.Clamp(Math.Round(70m - (diff - 1.0m) * 16m, MidpointRounding.AwayFromZero), 22m, 56m);
                shortStatus = "rộng hơn bàn chân";
                detail = $"{char.ToUpperInvariant(sizeDisplay[0])}{sizeDisplay[1..]} rộng hơn đáng kể so với cỡ chuẩn {roundedIdealEu} EU (~{footCm:0.0}cm) của vóc dáng {profile.HeightCm:0.#}cm, dễ tuột gót khi bước đi";
            }
            else
            {
                isTight = true;
                fitScore = (int)Math.Clamp(Math.Round(50m - (absDiff - 1.0m) * 18m, MidpointRounding.AwayFromZero), 16m, 42m);
                shortStatus = "bị chật";
                detail = $"{char.ToUpperInvariant(sizeDisplay[0])}{sizeDisplay[1..]} quá chật so với bàn chân ~{footCm:0.0}cm (cỡ chuẩn {roundedIdealEu} EU)";
            }

            return new SizeFitEvaluation
            {
                SizeCode = sizeCode,
                FitScore = fitScore,
                InStock = stockCount > 0,
                IsTight = isTight,
                IsTooLoose = isTooLoose,
                ShortStatusLabel = shortStatus,
                PrimaryDeltaNote = $"chân chuẩn cỡ {roundedIdealEu} (~{footCm:0.0}cm)",
                DimensionSummary = $"chuẩn cỡ {roundedIdealEu} EU · bàn chân ~{footCm:0.0}cm",
                DetailExplanation = detail,
                EstimatedShoeEu = idealEu,
                EstimatedFootCm = footCm,
                UsedVerifiedDbShoeSize = fromDbHistory
            };
        }

        private static (int Points, AdvisorReasonDto? Reason) EvaluateShoeProportionForBody(
            SanPham p,
            string subType,
            ResolvedCustomerProfile profile)
        {
            string norm = NormalizeText($"{p.TenSanPham} {p.FormDang} {p.MoTa}");
            bool isPetite = (profile.EffectiveGender == "Nữ" && profile.HeightCm < 158m)
                         || (profile.EffectiveGender == "Nam" && profile.HeightCm < 165m);
            bool isTall = (profile.EffectiveGender == "Nữ" && profile.HeightCm >= 166m)
                       || (profile.EffectiveGender == "Nam" && profile.HeightCm >= 176m);

            bool isHighBoot = subType == "boots"
                           || norm.Contains("co cao")
                           || norm.Contains("cao co")
                           || norm.Contains("qua goi");
            bool isChunky = norm.Contains("chunky")
                         || norm.Contains("de don")
                         || norm.Contains("de day")
                         || norm.Contains("de banh mi")
                         || norm.Contains("platform");
            bool isHighStiletto = subType == "heels"
                               && (norm.Contains("got nhon") || norm.Contains("stiletto") || norm.Contains("9cm") || norm.Contains("10cm"));

            if (isHighBoot && isPetite)
            {
                return (8, new AdvisorReasonDto
                {
                    Type = "warning",
                    Title = $"Cổ giày Boots cao dễ chia khúc cổ chân trên chiều cao {profile.HeightCm:0.#}cm",
                    Detail = $"Với chiều cao {profile.HeightCm:0.#}cm, phần cổ Boots che mắt cá dễ làm cẳng chân trông ngắn hơn; hãy phối quần cùng tông màu giày hoặc chọn Loafer/Cao gót thanh thoát để kéo dài chân."
                });
            }

            if (isHighStiletto && profile.Bmi >= 26.0m)
            {
                return (10, new AdvisorReasonDto
                {
                    Type = "warning",
                    Title = $"Gót nhọn mảnh chịu áp lực lớn với cân nặng {profile.WeightKg:0.#}kg (BMI {profile.Bmi:0.0})",
                    Detail = "Thiết kế gót vuông (block heel), đế xuồng hoặc Giày Loafer sẽ nâng đỡ bàn chân vững và êm ái hơn khi di chuyển nhiều giờ."
                });
            }

            if (isChunky && profile.Bmi < 18.0m && isPetite)
            {
                return (11, new AdvisorReasonDto
                {
                    Type = "warning",
                    Title = $"Đế Chunky bản lớn hơi nặng chân trên vóc dáng mảnh ({profile.HeightCm:0.#}cm / {profile.WeightKg:0.#}kg)",
                    Detail = "Với khung xương mảnh (BMI dưới 18), phom Sneaker đế gọn hoặc Loafer tối giản sẽ giữ tổng thể thanh thoát hơn."
                });
            }

            if (subType is "heels" or "loafer" or "oxford")
            {
                return (16, new AdvisorReasonDto
                {
                    Type = "positive",
                    Title = isPetite
                        ? $"Phom giày thanh thoát giúp kéo dài đôi chân cho chiều cao {profile.HeightCm:0.#}cm"
                        : $"Thiết kế {FormatSubTypeLabelVi("shoes", subType)} tôn dáng thanh lịch",
                    Detail = $"Đường cắt mũi giày gọn gàng tạo hiệu ứng liền mạch từ cổ chân, rất tôn vóc dáng {profile.HeightCm:0.#}cm / {profile.WeightKg:0.#}kg."
                });
            }

            if (isHighBoot && isTall)
            {
                return (16, new AdvisorReasonDto
                {
                    Type = "positive",
                    Title = $"Dáng Boots cực kỳ tôn lợi thế chiều cao {profile.HeightCm:0.#}cm",
                    Detail = $"Tỷ lệ ống chân dài trên chiều cao {profile.HeightCm:0.#}cm giúp phom Boots lên dáng sắc sảo và cân đối."
                });
            }

            if (isChunky && isPetite)
            {
                return (15, new AdvisorReasonDto
                {
                    Type = "positive",
                    Title = $"Đế giày nâng chiều cao tự nhiên cho vóc dáng {profile.HeightCm:0.#}cm",
                    Detail = "Phần đế dày êm ái giúp ăn gian thêm 3–4cm chiều cao mà vẫn giữ cảm giác vững chãi khi bước đi."
                });
            }

            return (15, null);
        }

        // -------------------------------------------------------------------------
        // 3.2 ĐÁNH GIÁ KÍCH CỠ & TỶ LỆ PHỤ KIỆN / TÚI XÁCH / THẮT LƯNG / MŨ / KÍNH
        // -------------------------------------------------------------------------

        private static List<SizeFitEvaluation> EvaluateAccessorySizesForProfile(
            SanPham p,
            List<BienTheSanPham> variants,
            Dictionary<string, int> stockBySize,
            string subType,
            ResolvedCustomerProfile profile)
        {
            var availableCodes = variants
                .Select(b => NormalizeVariantSizeCode(b.KichCo, "accessory"))
                .Where(s => !string.IsNullOrWhiteSpace(s))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();

            if (availableCodes.Count == 0)
            {
                availableCodes.Add("FREESIZE");
            }

            var results = new List<SizeFitEvaluation>(availableCodes.Count);
            foreach (var code in availableCodes)
            {
                results.Add(EvaluateSingleAccessorySizeCode(
                    p,
                    code,
                    subType,
                    profile,
                    stockBySize.GetValueOrDefault(code, 0)));
            }

            return results
                .OrderByDescending(x => x.FitScore)
                .ToList();
        }

        private static SizeFitEvaluation EvaluateSingleAccessorySizeCode(
            SanPham p,
            string sizeCode,
            string subType,
            ResolvedCustomerProfile profile,
            int stockCount)
        {
            // 1. Thắt lưng / Dây lưng: đối chiếu chiều dài dây (95..125cm hoặc S/M/L/XL hoặc khóa tự động Freesize) với vòng eo thực tế
            if (subType == "belt")
            {
                decimal idealBeltCm = Math.Clamp(Math.Round(profile.WaistCm + 18m, 0), 85m, 130m);

                if (IsFreeSizeCode(sizeCode))
                {
                    bool fitsStandardStrap = profile.WaistCm <= 104m;
                    return new SizeFitEvaluation
                    {
                        SizeCode = sizeCode,
                        FitScore = fitsStandardStrap ? 93 : 72,
                        InStock = stockCount > 0,
                        IsTight = !fitsStandardStrap,
                        ShortStatusLabel = fitsStandardStrap ? "vừa vòng eo" : "cần kiểm tra chiều dài dây",
                        PrimaryDeltaNote = $"eo {profile.WaistCm:0.#}cm (dây chuẩn ~{idealBeltCm:0}cm)",
                        DimensionSummary = $"dây khóa linh hoạt · vừa vòng eo {profile.WaistCm:0.#}cm",
                        DetailExplanation = fitsStandardStrap
                            ? $"Bản dây {sizeCode} điều chỉnh linh hoạt (chuẩn dài ~110–120cm), vừa vặn với vòng eo {profile.WaistCm:0.#}cm của bạn"
                            : $"Với vòng eo {profile.WaistCm:0.#}cm, bạn nên kiểm tra chiều dài dây tối đa ≥ {idealBeltCm:0}cm để cài khóa thoải mái"
                    };
                }

                decimal beltLenCm = TryParseBeltLengthCm(sizeCode, out decimal parsedBelt)
                    ? parsedBelt
                    : MapLetterToBeltLengthCm(sizeCode);

                decimal delta = beltLenCm - idealBeltCm;
                int beltScore;
                bool beltTight = false;
                bool beltLoose = false;
                string beltStatus;
                string beltDetail;

                if (delta < -7m)
                {
                    beltTight = true;
                    beltScore = (int)Math.Clamp(Math.Round(68m + (delta + 7m) * 4.5m, MidpointRounding.AwayFromZero), 24m, 58m);
                    beltStatus = "ngắn hơn vòng eo";
                    beltDetail = $"Cỡ dây {sizeCode} (~{beltLenCm:0}cm) hơi ngắn so với vòng eo {profile.WaistCm:0.#}cm (cần dây khoảng {idealBeltCm:0}cm)";
                }
                else if (delta > 16m)
                {
                    beltLoose = true;
                    beltScore = 76;
                    beltStatus = "dư đuôi dây";
                    beltDetail = $"Cỡ dây {sizeCode} (~{beltLenCm:0}cm) dài hơn mức chuẩn {idealBeltCm:0}cm cho vòng eo {profile.WaistCm:0.#}cm (có thể cắt ngắn đầu khóa nếu là khóa tháo rời)";
                }
                else
                {
                    beltScore = (int)Math.Clamp(Math.Round(95m - Math.Abs(delta) * 0.9m, MidpointRounding.AwayFromZero), 84m, 96m);
                    beltStatus = "vừa chuẩn vòng eo";
                    beltDetail = $"Cỡ {sizeCode} (~{beltLenCm:0}cm) ôm chuẩn nấc giữa cho vòng eo {profile.WaistCm:0.#}cm của bạn";
                }

                return new SizeFitEvaluation
                {
                    SizeCode = sizeCode,
                    FitScore = beltScore,
                    InStock = stockCount > 0,
                    IsTight = beltTight,
                    IsTooLoose = beltLoose,
                    ShortStatusLabel = beltStatus,
                    PrimaryDeltaNote = $"chuẩn dây ~{idealBeltCm:0}cm cho eo {profile.WaistCm:0.#}cm",
                    DimensionSummary = $"eo {profile.WaistCm:0.#}cm · dây chuẩn ~{idealBeltCm:0}cm",
                    DetailExplanation = beltDetail
                };
            }

            // 2. Túi xách / Balo / Ví / Mũ / Kính / Khăn
            bool isPetite = profile.HeightCm < 158m;
            bool isTallOrBroad = profile.HeightCm >= 175m || profile.Bmi >= 25.5m;
            string upper = sizeCode.ToUpperInvariant();

            if (!IsFreeSizeCode(sizeCode) && subType == "bag")
            {
                if ((upper is "L" or "XL" or "LARGE") && isPetite)
                {
                    return new SizeFitEvaluation
                    {
                        SizeCode = sizeCode,
                        FitScore = 68,
                        InStock = stockCount > 0,
                        IsTooLoose = true,
                        ShortStatusLabel = "bản hơi lớn so với chiều cao",
                        PrimaryDeltaNote = $"chiều cao {profile.HeightCm:0.#}cm hợp túi cỡ S/M",
                        DimensionSummary = $"cỡ {sizeCode} · khung người {profile.HeightCm:0.#}cm",
                        DetailExplanation = $"Phiên bản túi cỡ {sizeCode} khá to so với chiều cao {profile.HeightCm:0.#}cm; cỡ S hoặc M sẽ gọn gàng hơn"
                    };
                }

                if ((upper is "XS" or "MINI" or "S" or "SMALL") && isTallOrBroad)
                {
                    return new SizeFitEvaluation
                    {
                        SizeCode = sizeCode,
                        FitScore = 76,
                        InStock = stockCount > 0,
                        ShortStatusLabel = "cỡ nhỏ nhắn",
                        PrimaryDeltaNote = $"khung người {profile.HeightCm:0.#}cm hợp cỡ M/L",
                        DimensionSummary = $"cỡ {sizeCode} · vóc dáng {profile.HeightCm:0.#}cm/{profile.WeightKg:0.#}kg",
                        DetailExplanation = $"Cỡ {sizeCode} tạo điểm nhấn nhỏ gọn; nếu cần cân đối tỷ lệ thân người {profile.HeightCm:0.#}cm, cỡ M sẽ hài hòa hơn"
                    };
                }
            }

            string labelAcc = FormatSubTypeLabelVi("accessory", subType);
            string displayCode = IsFreeSizeCode(sizeCode) ? "Freesize" : sizeCode;
            return new SizeFitEvaluation
            {
                SizeCode = sizeCode,
                FitScore = 92,
                InStock = stockCount > 0,
                ShortStatusLabel = "tương thích tốt",
                PrimaryDeltaNote = $"kích cỡ {displayCode} chuẩn tỷ lệ",
                DimensionSummary = $"{labelAcc} cỡ {displayCode}",
                DetailExplanation = $"Kích thước {displayCode} của {p.TenSanPham} vừa vặn, dễ mang trên vóc dáng {profile.HeightCm:0.#}cm / {profile.WeightKg:0.#}kg"
            };
        }

        private static (int Points, AdvisorReasonDto? Reason) EvaluateAccessoryProportionForBody(
            SanPham p,
            string subType,
            ResolvedCustomerProfile profile)
        {
            string norm = NormalizeText($"{p.TenSanPham} {p.FormDang} {p.MoTa}");
            bool isPetite = (profile.EffectiveGender == "Nữ" && profile.HeightCm < 158m)
                         || (profile.EffectiveGender == "Nam" && profile.HeightCm < 164m);

            bool isOversizedBag = subType == "bag" && (
                norm.Contains("balo")
                || norm.Contains("ba lo")
                || norm.Contains("tote")
                || norm.Contains("co lon")
                || norm.Contains("size lon")
                || norm.Contains("du lich")
                || norm.Contains("oversize")
                || norm.Contains("laptop"));

            bool isMiniBag = (subType is "bag" or "wallet") && (
                norm.Contains("mini")
                || norm.Contains("micro")
                || norm.Contains("nho gon")
                || norm.Contains("clutch"));

            bool isWideBelt = subType == "belt" && (norm.Contains("ban to") || norm.Contains("ban rong"));

            if (isOversizedBag && isPetite)
            {
                return (9, new AdvisorReasonDto
                {
                    Type = "warning",
                    Title = $"Phom túi/balo bản lớn dễ lấn át vóc dáng {profile.HeightCm:0.#}cm",
                    Detail = $"Trên chiều cao {profile.HeightCm:0.#}cm, phom túi cỡ lớn dễ kéo trọng tâm thị giác xuống thấp; túi đeo chéo cỡ vừa (Medium/Crossbody) hoặc túi kẹp nách sẽ tôn chiều cao hơn."
                });
            }

            if (isMiniBag && (profile.Bmi >= 26.0m || profile.HeightCm >= 178m))
            {
                return (11, new AdvisorReasonDto
                {
                    Type = "warning",
                    Title = $"Phom túi nhỏ tạo tương phản tỷ lệ với khung người {profile.HeightCm:0.#}cm / {profile.WeightKg:0.#}kg",
                    Detail = "Thiết kế túi phom cứng cáp cỡ trung (Structured Medium Bag) sẽ tạo tỷ lệ cân xứng hơn với bờ vai và vòng hông."
                });
            }

            if (isWideBelt && (isPetite || profile.Bmi >= 25.5m))
            {
                return (10, new AdvisorReasonDto
                {
                    Type = "warning",
                    Title = $"Thắt lưng bản to dễ chia đôi tỷ lệ thân người (eo {profile.WaistCm:0.#}cm)",
                    Detail = "Bản dây thanh mảnh vừa phải (2.5–3.2cm) cùng tông màu quần/váy sẽ giúp phần eo trông gọn và thanh thoát hơn."
                });
            }

            if (subType == "bag")
            {
                return (16, new AdvisorReasonDto
                {
                    Type = "positive",
                    Title = $"Phom túi cân đối với tỷ lệ khung người {profile.HeightCm:0.#}cm",
                    Detail = $"Kích thước túi nằm gọn ngang vùng eo – hông ({profile.WaistCm:0.#}/{profile.HipCm:0.#}cm), giúp tổng thể trang phục thanh lịch và có điểm nhấn."
                });
            }

            if (subType == "belt")
            {
                return (15, new AdvisorReasonDto
                {
                    Type = "positive",
                    Title = $"Tạo điểm nhấn định hình vòng eo {profile.WaistCm:0.#}cm",
                    Detail = $"Bản dây gọn gàng giúp phân tách tỷ lệ lưng – chân sắc nét trên chiều cao {profile.HeightCm:0.#}cm."
                });
            }

            return (15, null);
        }

        // -------------------------------------------------------------------------
        // 3.3 ĐÁNH GIÁ ĐỘ ĂN Ý KHI PHỐI CÙNG MÓN ĐANG MẶC TRÊN STUDIO (PairedProductId)
        // -------------------------------------------------------------------------

        private static OutfitPairingEvaluation EvaluatePairedOutfitHarmony(
            SanPham current,
            string currentSlot,
            string currentSubType,
            string currentFitKey,
            string currentCategory,
            string currentColorLabel,
            string currentHex,
            List<SanPham> pairedProducts,
            ResolvedCustomerProfile profile)
        {
            if (pairedProducts == null || pairedProducts.Count == 0)
            {
                return new OutfitPairingEvaluation
                {
                    StylePoints = 15,
                    ProportionPoints = 16,
                    NetBonusDelta = 0
                };
            }

            // Chọn món phối trọng tâm nhất (ưu tiên Quần khi đang chấm Giày/Áo, Áo/Đầm khi đang chấm Phụ kiện/Quần)
            var primaryPaired = pairedProducts
                .Select(pp => new { Product = pp, Info = ClassifyStudioProduct(pp) })
                .OrderBy(x => GetPairingPriority(currentSlot, x.Info.Slot))
                .First();

            var ppProd = primaryPaired.Product;
            var ppInfo = primaryPaired.Info;
            string ppCat = ppProd.LoaiSanPham?.TenLoaiSanPham ?? "Thời trang";

            string currStyle = DetectSlotFashionStyle(current.TenSanPham, currentCategory, currentSlot, currentSubType, currentFitKey);
            string pairStyle = DetectSlotFashionStyle(ppProd.TenSanPham, ppCat, ppInfo.Slot, ppInfo.SubType, ppInfo.FitKey);

            string currNorm = NormalizeText($"{current.TenSanPham} {current.FormDang}");
            string pairNorm = NormalizeText($"{ppProd.TenSanPham} {ppProd.FormDang}");

            bool isPetite = (profile.EffectiveGender == "Nữ" && profile.HeightCm < 158m)
                         || (profile.EffectiveGender == "Nam" && profile.HeightCm < 165m);

            // Quy tắc 1: Giày Chunky Sneaker vs Quần ống rộng / Quần tây công sở
            bool shoeAndBottomPair = (currentSlot == "shoes" && ppInfo.Slot == "bottom")
                                  || (currentSlot == "bottom" && ppInfo.Slot == "shoes");
            if (shoeAndBottomPair)
            {
                bool hasChunkyShoe = (currentSlot == "shoes" ? currNorm : pairNorm).Contains("chunky")
                                  || (currentSlot == "shoes" ? currNorm : pairNorm).Contains("de day")
                                  || (currentSlot == "shoes" ? currNorm : pairNorm).Contains("de don");
                bool hasWideLegBottom = (currentSlot == "bottom" ? currentFitKey : ppInfo.FitKey) == "oversize"
                                     || (currentSlot == "bottom" ? currNorm : pairNorm).Contains("ong rong")
                                     || (currentSlot == "bottom" ? currNorm : pairNorm).Contains("wide");

                if (hasChunkyShoe && hasWideLegBottom && isPetite)
                {
                    return new OutfitPairingEvaluation
                    {
                        StylePoints = 14,
                        ProportionPoints = 10,
                        NetBonusDelta = -4,
                        MatchedPairedProductName = ppProd.TenSanPham,
                        Reason = new AdvisorReasonDto
                        {
                            Type = "warning",
                            Title = $"Đế giày bản to phối quần ống rộng hơi nặng phần chân ({profile.HeightCm:0.#}cm)",
                            Detail = $"Khi kết hợp cùng \"{ppProd.TenSanPham}\" trên chiều cao {profile.HeightCm:0.#}cm, phần gấu rộng cộng đế giày dày dễ dìm dáng; giày mũi gọn hoặc Loafer/Cao gót sẽ thanh thoát hơn."
                        }
                    };
                }

                bool hasPointedOrSleekShoe = (currentSlot == "shoes" ? currentSubType : ppInfo.SubType) is "heels" or "loafer" or "oxford";
                if (hasPointedOrSleekShoe && hasWideLegBottom)
                {
                    return new OutfitPairingEvaluation
                    {
                        StylePoints = 18,
                        ProportionPoints = 20,
                        NetBonusDelta = 3,
                        MatchedPairedProductName = ppProd.TenSanPham,
                        Reason = new AdvisorReasonDto
                        {
                            Type = "positive",
                            Title = $"Kéo dài tỷ lệ đôi chân khi phối cùng \"{ppProd.TenSanPham}\"",
                            Detail = "Mũi giày thanh thoát lấp ló dưới gấu quần ống suông/rộng tạo đường thẳng liền mạch cực kỳ tôn chiều cao."
                        }
                    };
                }
            }

            // Quy tắc 2: Áo Oversize + Quần ống rộng trên vóc dáng nhỏ nhắn
            if (((currentSlot == "top" && ppInfo.Slot == "bottom") || (currentSlot == "bottom" && ppInfo.Slot == "top"))
                && currentFitKey == "oversize" && ppInfo.FitKey == "oversize" && isPetite)
            {
                return new OutfitPairingEvaluation
                {
                    StylePoints = 14,
                    ProportionPoints = 9,
                    NetBonusDelta = -4,
                    MatchedPairedProductName = ppProd.TenSanPham,
                    Reason = new AdvisorReasonDto
                    {
                        Type = "warning",
                        Title = $"Cả áo và quần đều phom rộng dễ nuốt dáng {profile.HeightCm:0.#}cm",
                        Detail = $"Phối phom rộng từ đầu đến chân với \"{ppProd.TenSanPham}\" dễ làm mất đường eo trên chiều cao {profile.HeightCm:0.#}cm; nên áp dụng quy tắc trên ôm – dưới rộng (hoặc ngược lại)."
                    }
                };
            }

            // Quy tắc 3: Xung đột phong cách Formal (Veston/Quần tây/Cao gót/Giày tây) vs Sport/Athleisure (Jogger/Hoodie/Quần nỉ/Dép)
            if ((currStyle == "formal" && pairStyle == "sport") || (currStyle == "sport" && pairStyle == "formal"))
            {
                return new OutfitPairingEvaluation
                {
                    StylePoints = 8,
                    ProportionPoints = 13,
                    NetBonusDelta = -5,
                    MatchedPairedProductName = ppProd.TenSanPham,
                    Reason = new AdvisorReasonDto
                    {
                        Type = "warning",
                        Title = $"Lệch ngôn ngữ phong cách với \"{ppProd.TenSanPham}\" đang mặc",
                        Detail = $"Thiết kế {FormatStyleVi(currStyle)} này chưa thật ăn nhập khi ghép trực tiếp cùng món {FormatStyleVi(pairStyle)} (\"{ppProd.TenSanPham}\")."
                    }
                };
            }

            // Quy tắc 4: Hòa sắc màu giữa món đang chấm và món đang phối
            var ppFirstBt = ppProd.BienTheSanPhams?.FirstOrDefault();
            string ppHex = !string.IsNullOrWhiteSpace(ppFirstBt?.MaMauHex) && ppFirstBt.MaMauHex != "#CBD5E1"
                ? ppFirstBt.MaMauHex
                : TryOn3DSeedHelper.ResolveHex(ppFirstBt?.MauSac, ppProd.TenSanPham);
            string ppColorLabel = ResolveDisplayColorLabel(ppFirstBt?.MauSac, ppProd.TenSanPham, ppHex);

            var (_, currSat, _) = ParseHexToHsl(currentHex);
            var (_, pairSat, _) = ParseHexToHsl(ppHex);
            bool harmoniousPalette = currSat < 0.25 || pairSat < 0.25 || string.Equals(currentColorLabel, ppColorLabel, StringComparison.OrdinalIgnoreCase);

            if (harmoniousPalette)
            {
                return new OutfitPairingEvaluation
                {
                    StylePoints = 18,
                    ProportionPoints = 19,
                    NetBonusDelta = 2,
                    MatchedPairedProductName = ppProd.TenSanPham,
                    Reason = new AdvisorReasonDto
                    {
                        Type = "positive",
                        Title = $"Phối sắc {currentColorLabel} ăn ý cùng \"{ppProd.TenSanPham}\"",
                        Detail = $"Tông {currentColorLabel} kết hợp cân bằng với sắc {ppColorLabel} của \"{ppProd.TenSanPham}\" theo phong cách {FormatStyleVi(currStyle)}."
                    }
                };
            }

            return new OutfitPairingEvaluation
            {
                StylePoints = 16,
                ProportionPoints = 17,
                NetBonusDelta = 1,
                MatchedPairedProductName = ppProd.TenSanPham
            };
        }

        private static int GetPairingPriority(string currentSlot, string candidatePairedSlot)
        {
            return (currentSlot, candidatePairedSlot) switch
            {
                ("shoes", "bottom") or ("shoes", "full_body") => 0,
                ("shoes", "top") => 1,
                ("accessory", "full_body") or ("accessory", "top") => 0,
                ("accessory", "shoes") or ("accessory", "bottom") => 1,
                ("top", "bottom") or ("bottom", "top") => 0,
                _ => 2
            };
        }

        private static SizeFitEvaluation EvaluateFallbackRequestedSize(
            SanPham p,
            string requestedSizeCode,
            string slot,
            string subType,
            string fitKey,
            decimal stretchPct,
            string categoryName,
            ResolvedCustomerProfile profile,
            int stockCount)
        {
            if (slot == "shoes")
            {
                var (idealEu, footCm, fromDb, sourceNote) = EstimateIdealShoeSizeForProfile(profile, subType, p.TenSanPham);
                int roundedIdeal = (int)Math.Round(idealEu, MidpointRounding.AwayFromZero);
                return EvaluateSingleShoeSizeCode(requestedSizeCode, idealEu, roundedIdeal, footCm, fromDb, sourceNote, subType, profile, stockCount);
            }

            if (slot == "accessory")
            {
                return EvaluateSingleAccessorySizeCode(p, requestedSizeCode, subType, profile, stockCount);
            }

            decimal personalEaseShiftCm = ComputePersonalEaseShiftFromReviews(profile, fitKey, categoryName);
            return EvaluateSingleSizeFit(
                new ProductSizeRow(requestedSizeCode, TryOn3DSeedHelper.GetSizeMeasurements(requestedSizeCode, slot, fitKey)),
                slot,
                fitKey,
                stretchPct,
                personalEaseShiftCm,
                profile,
                stockCount);
        }

        // =========================================================================
        // 4. TÌM SẢN PHẨM THAY THẾ PHÙ HỢP HƠN TỪ CSDL CHO CẢ 4 VỊ TRÍ STUDIO 2.5D
        // =========================================================================

        private async Task<List<AdvisorAlternativeDto>> FindBetterAlternativesAsync(
            SanPham currentProduct,
            ProductEvaluationInternal currentEval,
            ResolvedCustomerProfile profile,
            List<SanPham> pairedProducts,
            AdvisorCatalogAuxData auxData,
            CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();

            var (allActiveProducts, _) = await _cache.GetRecommendationCatalogAsync();

            string targetSlot = currentEval.Slot;
            if (profile.EffectiveGender == "Nam" && targetSlot == "full_body")
            {
                targetSlot = "top";
            }

            bool currentNeedsBetterMatch = currentEval.Score < 78 || currentEval.HasHardIssue;
            bool currentAlreadyExcellent = currentEval.Score >= 88 && !currentEval.HasHardIssue;

            var candidates = new List<(SanPham Product, ProductEvaluationInternal Eval, bool SameSlot, bool SameSubType, bool SameCategory)>();

            void CollectCandidates(bool requireSameSlot, bool allowEqualOrNearScore)
            {
                foreach (var cand in allActiveProducts)
                {
                    if (cand.MaSanPham == currentProduct.MaSanPham) continue;
                    if (profile.LowRatedProductIds.Contains(cand.MaSanPham)) continue;
                    if (candidates.Any(c => c.Product.MaSanPham == cand.MaSanPham)) continue;

                    var candClass = ClassifyStudioProduct(cand);
                    if (candClass.IsIntimateOrSock) continue;

                    string candSlot = candClass.Slot;

                    // Trong Studio 2.5D 4 vị trí, Giày và Phụ kiện luôn được phép gợi ý ngay cả khi ChoPhepThu3D (của GLB 3D cũ) = false!
                    if (candSlot is "top" or "bottom" or "full_body")
                    {
                        var (allow3d, _, _, _, _, _) = TryOn3DSeedHelper.Classify(
                            cand.TenSanPham,
                            cand.LoaiSanPham?.TenLoaiSanPham,
                            cand.MoTa);
                        if (!cand.ChoPhepThu3D && !allow3d && string.IsNullOrWhiteSpace(cand.CustomGlbUrl))
                        {
                            continue;
                        }
                    }

                    // Khớp nghiêm ngặt giới tính hiệu lực của khách hàng
                    string candGender = DetectEffectiveProductGender(cand, candSlot);
                    if (candGender != "Unisex" && !string.Equals(candGender, profile.EffectiveGender, StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }
                    if (profile.EffectiveGender == "Nam" && candSlot == "full_body")
                    {
                        continue;
                    }

                    bool sameSlot = string.Equals(ToStudio4Slot(candSlot), ToStudio4Slot(targetSlot), StringComparison.OrdinalIgnoreCase);
                    if (requireSameSlot && !sameSlot)
                    {
                        continue;
                    }

                    var candSizes = auxData.SizeChartsByProduct.GetValueOrDefault(cand.MaSanPham);
                    var candEval = ScoreProductForProfile(
                        cand,
                        auxData.StockByVariant,
                        candSizes,
                        profile,
                        pairedProducts,
                        requestedColor: null,
                        requestedSize: null,
                        slotHint: candSlot,
                        isCandidateEvaluation: true);

                    // Chỉ đề xuất sản phẩm thực sự còn tồn kho ở đúng size/cỡ chuẩn cho khách & không có lỗi cứng
                    int minFitThreshold = allowEqualOrNearScore ? 62 : 68;
                    if (candEval.HasHardIssue || candEval.RecommendedSizeStock <= 0 || candEval.RecommendedSizeFitScore < minFitThreshold)
                    {
                        continue;
                    }

                    if (!currentAlreadyExcellent)
                    {
                        if (!allowEqualOrNearScore && candEval.Score <= currentEval.Score)
                        {
                            continue;
                        }
                        if (allowEqualOrNearScore && candEval.Score < Math.Max(68, currentEval.Score - 2))
                        {
                            continue;
                        }
                    }
                    else if (candEval.Score < 80)
                    {
                        continue;
                    }

                    bool sameSubType = sameSlot && string.Equals(candEval.SubType, currentEval.SubType, StringComparison.OrdinalIgnoreCase);
                    bool sameCategory = cand.MaLoaiSanPham == currentProduct.MaLoaiSanPham
                        || string.Equals(candEval.CategoryName, currentEval.CategoryName, StringComparison.OrdinalIgnoreCase);

                    candidates.Add((cand, candEval, sameSlot, sameSubType, sameCategory));
                }
            }

            // Bước 1: Ưu tiên tuyệt đối sản phẩm thay thế CÙNG VỊ TRÍ (Giày thay Giày, Túi/Phụ kiện thay Phụ kiện, Áo thay Áo, Quần thay Quần) có điểm cao hơn
            CollectCandidates(requireSameSlot: !currentAlreadyExcellent, allowEqualOrNearScore: false);

            // Bước 2: Nếu sản phẩm hiện tại < 78đ (ví dụ giày hoặc phụ kiện chưa hợp) mà ít mẫu cùng slot điểm cao hơn hẳn, nới nhẹ ngưỡng ngang điểm nhưng sẵn kho đúng size
            if (currentNeedsBetterMatch && candidates.Count(x => x.SameSlot) < 2)
            {
                CollectCandidates(requireSameSlot: true, allowEqualOrNearScore: true);
            }

            // Bước 3: Nếu vẫn chưa có ứng viên (ví dụ kho tạm hết toàn bộ nhóm đó), mở rộng sang các vị trí phối đồ khác hợp hồ sơ
            if (!currentAlreadyExcellent && candidates.Count == 0)
            {
                CollectCandidates(requireSameSlot: false, allowEqualOrNearScore: false);
            }

            int maxPick = currentAlreadyExcellent ? 2 : 3;

            var topMatches = candidates
                .OrderByDescending(x => currentAlreadyExcellent
                    ? (!x.SameSlot ? 1 : 0) // Khi món hiện tại đã xuất sắc (>=88đ), ưu tiên gợi ý món phối kèm (Giày/Túi/Quần/Áo) để hoàn thiện set đồ
                    : (x.SameSlot ? 1 : 0)) // Khi món hiện tại chưa tối ưu (<88đ), ưu tiên tuyệt đối món thay thế cùng vị trí
                .ThenByDescending(x => x.Eval.Score)
                .ThenByDescending(x => !currentEval.HasGenderMismatch && x.SameSubType && currentEval.Slot == "accessory" ? 1 : 0)
                .ThenByDescending(x => !currentEval.HasGenderMismatch && x.SameCategory && currentEval.Slot is "top" or "bottom" ? 1 : 0)
                .ThenByDescending(x => x.Eval.MatchedPurchasedCategory ? 1 : 0)
                .ThenByDescending(x => !profile.PurchasedProductIds.Contains(x.Product.MaSanPham) ? 1 : 0)
                .Take(maxPick)
                .ToList();

            var result = new List<AdvisorAlternativeDto>(topMatches.Count);
            foreach (var (cand, candEval, sameSlot, _, _) in topMatches)
            {
                string whyBetter = BuildConcreteWhyBetterReason(
                    cand,
                    candEval,
                    currentEval,
                    profile,
                    sameSlot,
                    currentAlreadyExcellent);

                string studioSlot = ToStudio4Slot(candEval.Slot);
                result.Add(new AdvisorAlternativeDto
                {
                    MaSanPham = cand.MaSanPham,
                    TenSanPham = cand.TenSanPham,
                    Gia = cand.Gia,
                    HinhAnh = string.IsNullOrWhiteSpace(cand.HinhAnh) ? "/images/no-image.png" : cand.HinhAnh.Trim(),
                    LoaiSanPham = candEval.CategoryName,
                    GioiTinh = cand.GioiTinh,
                    Slot = studioSlot,
                    SubType = candEval.SubType,
                    ViTriMac3D = studioSlot,
                    MaPhoi3D = candEval.Mesh,
                    FormDang = cand.FormDang ?? candEval.FitLabel,
                    ChatLieu = cand.ChatLieu ?? candEval.MaterialLabel,
                    RecommendedSize = candEval.RecommendedSize,
                    RecommendedColor = candEval.RecommendedColor,
                    RecommendedColorLabel = candEval.RecommendedColorLabel,
                    MaMauHex = candEval.RecommendedColorHex,
                    MatchScore = candEval.Score,
                    FitScore = candEval.Score,
                    WhyBetter = whyBetter
                });
            }

            return result;
        }

        private static string BuildConcreteWhyBetterReason(
            SanPham cand,
            ProductEvaluationInternal candEval,
            ProductEvaluationInternal currentEval,
            ResolvedCustomerProfile profile,
            bool sameSlot,
            bool currentAlreadyExcellent)
        {
            var parts = new List<string>();

            if (currentEval.HasGenderMismatch)
            {
                string genderTag = string.Equals(candEval.ProductGender, profile.EffectiveGender, StringComparison.OrdinalIgnoreCase)
                    ? $"Đúng phom {profile.EffectiveGender}"
                    : $"Thiết kế Unisex hợp {profile.EffectiveGender}";
                parts.Add(genderTag);
            }
            else if (currentAlreadyExcellent && !sameSlot)
            {
                parts.Add($"Gợi ý phối thêm {FormatSlotNameVi(candEval.Slot).ToLowerInvariant()} hoàn thiện set đồ");
            }

            if (candEval.Slot == "shoes")
            {
                if (candEval.SubType is "heels" or "loafer" or "oxford")
                {
                    parts.Add($"dáng {FormatSubTypeLabelVi("shoes", candEval.SubType)} mũi gọn tôn tỷ lệ chân cho chiều cao {profile.HeightCm:0.#}cm");
                }
                else if (candEval.EstimatedFootCm is > 0)
                {
                    parts.Add($"phom {FormatSubTypeLabelVi("shoes", candEval.SubType)} êm chân, vừa chuẩn bàn chân ~{candEval.EstimatedFootCm:0.0}cm");
                }
                else
                {
                    parts.Add($"thiết kế {FormatSubTypeLabelVi("shoes", candEval.SubType)} tôn dáng {profile.HeightCm:0.#}cm");
                }
            }
            else if (candEval.Slot == "accessory")
            {
                if (candEval.SubType == "belt")
                {
                    parts.Add($"bản dây gọn gàng vừa chuẩn vòng eo {profile.WaistCm:0.#}cm");
                }
                else if (candEval.SubType == "bag")
                {
                    parts.Add($"kích thước túi cân đối với khung người {profile.HeightCm:0.#}cm/{profile.WeightKg:0.#}kg");
                }
                else
                {
                    parts.Add($"tỷ lệ {FormatSubTypeLabelVi("accessory", candEval.SubType).ToLowerInvariant()} hài hòa với vóc dáng {profile.HeightCm:0.#}cm");
                }
            }
            else if (profile.Bmi >= 25.0m && candEval.FitKey == "regular" && currentEval.FitKey == "slim")
            {
                parts.Add($"phom {candEval.FitLabel} thoải mái hơn cho vòng eo {profile.WaistCm:0.#}cm (BMI {profile.Bmi:0.0})");
            }
            else if (profile.HeightCm < 160m && candEval.FitKey != "oversize" && currentEval.FitKey == "oversize")
            {
                parts.Add($"phom {candEval.FitLabel} gọn gàng, tôn chiều cao {profile.HeightCm:0.#}cm");
            }
            else if (candEval.Slot == "bottom")
            {
                parts.Add($"phom {candEval.FitLabel} vừa vặn vòng eo {profile.WaistCm:0.#}cm & hông {profile.HipCm:0.#}cm");
            }
            else
            {
                parts.Add($"phom {candEval.FitLabel} cân đối với vai {profile.ShoulderCm:0.#}cm & ngực {profile.ChestCm:0.#}cm");
            }

            int stockCount = candEval.RecommendedColorInRecSizeStock > 0
                ? candEval.RecommendedColorInRecSizeStock
                : candEval.RecommendedSizeStock;
            string sizePrefix = candEval.Slot == "shoes" ? "cỡ" : "size";
            parts.Add($"sẵn kho {sizePrefix} {candEval.RecommendedSize} màu {candEval.RecommendedColorLabel} ({stockCount} SP)");

            if (candEval.MatchedPurchasedCategory && profile.CategoryPurchaseCounts.TryGetValue(candEval.CategoryName, out int catBoughtCount) && catBoughtCount > 0)
            {
                parts.Add($"đúng nhóm {candEval.CategoryName} bạn từng mua ({catBoughtCount} SP)");
            }
            else if (!string.IsNullOrWhiteSpace(candEval.MatchedCartItemName))
            {
                parts.Add($"phối ăn ý cùng \"{candEval.MatchedCartItemName}\"");
            }
            else if (!string.IsNullOrWhiteSpace(cand.ChatLieu))
            {
                parts.Add($"chất liệu {cand.ChatLieu} bền đẹp");
            }

            if (parts.Count == 0)
            {
                return $"Đạt {candEval.Score}/100 điểm tương thích với hồ sơ, sẵn kho {sizePrefix} {candEval.RecommendedSize}.";
            }

            string joined = string.Join(", ", parts);
            return char.ToUpper(joined[0], CultureInfo.InvariantCulture) + joined[1..] + ".";
        }

        // =========================================================================
        // 5. AI STYLIST COMMENTARY (GEMINI 5S CACHED + DETERMINISTIC FALLBACK)
        // =========================================================================

        private async Task<(string Narrative, bool AiPowered)> GenerateStylistNarrativeAsync(
            SanPham product,
            ProductEvaluationInternal eval,
            ResolvedCustomerProfile profile,
            List<SanPham> pairedProducts,
            List<AdvisorAlternativeDto> alternatives,
            string? username,
            string? sessionKey,
            CancellationToken ct)
        {
            string userBucket = profile.MaNguoiDung.HasValue
                ? $"u{profile.MaNguoiDung.Value}"
                : (!string.IsNullOrWhiteSpace(username) ? $"n:{username}" : (!string.IsNullOrWhiteSpace(sessionKey) ? $"s:{sessionKey}" : "guest"));

            string profileStamp = $"{profile.EffectiveGender}_{profile.HeightCm:0}_{profile.WeightKg:0}_{profile.ShoulderCm:0}_{profile.ChestCm:0}_{profile.WaistCm:0}_{profile.HipCm:0}_{profile.SkinToneHex}_o{profile.OrderCount}_r{profile.ReviewCount}_c{profile.CartItemCount}";
            string pairStamp = pairedProducts.Count > 0 ? string.Join("_", pairedProducts.OrderBy(x => x.MaSanPham).Select(x => x.MaSanPham)) : "solo";
            string altStamp = alternatives.Count > 0 ? string.Join("-", alternatives.Select(a => $"{a.MaSanPham}:{a.RecommendedSize}")) : "none";
            string cacheKey = $"tryon3d:ai_narrative:v3:{userBucket}:{profileStamp}:pair{pairStamp}:p{product.MaSanPham}:{eval.EffectiveSelectedColor}:{eval.EffectiveSelectedSize}:s{eval.Score}:{altStamp}";

            if (_memoryCache.TryGetValue<(string Narrative, bool AiPowered)>(cacheKey, out var cached)
                && !string.IsNullOrWhiteSpace(cached.Narrative))
            {
                return cached;
            }

            string apiKey = await _geminiService.GetGeminiApiKeyAsync();
            if (!string.IsNullOrWhiteSpace(apiKey))
            {
                string? geminiText = await TryCallFastGeminiNarrativeAsync(apiKey, product, eval, profile, pairedProducts, alternatives, ct);
                if (!string.IsNullOrWhiteSpace(geminiText))
                {
                    var result = (geminiText, true);
                    _memoryCache.Set(cacheKey, result, TimeSpan.FromMinutes(10));
                    return result;
                }
            }

            string deterministic = BuildDeterministicVietnameseNarrative(product, eval, profile, alternatives);
            var fallbackResult = (deterministic, false);
            _memoryCache.Set(cacheKey, fallbackResult, TimeSpan.FromMinutes(5));
            return fallbackResult;
        }

        private async Task<string?> TryCallFastGeminiNarrativeAsync(
            string apiKey,
            SanPham product,
            ProductEvaluationInternal eval,
            ResolvedCustomerProfile profile,
            List<SanPham> pairedProducts,
            List<AdvisorAlternativeDto> alternatives,
            CancellationToken outerCt)
        {
            var verifiedFacts = new
            {
                customerProfile = new
                {
                    source = profile.ProfileSource,
                    name = profile.CustomerName,
                    gender = profile.EffectiveGender,
                    heightCm = profile.HeightCm,
                    weightKg = profile.WeightKg,
                    bmi = profile.Bmi,
                    shoulderCm = profile.ShoulderCm,
                    chestCm = profile.ChestCm,
                    waistCm = profile.WaistCm,
                    hipCm = profile.HipCm,
                    estimatedFootCm = eval.EstimatedFootCm,
                    skinTone = profile.SkinAnalysis.Label,
                    orderCount = profile.OrderCount,
                    topPurchasedCategories = profile.CategoryPurchaseCounts
                        .OrderByDescending(kv => kv.Value)
                        .Take(3)
                        .Select(kv => $"{kv.Key} ({kv.Value})")
                        .ToList()
                },
                selectedProduct = new
                {
                    name = product.TenSanPham,
                    slot = eval.Slot,
                    subType = eval.SubType,
                    category = eval.CategoryName,
                    productGender = eval.ProductGender,
                    cutOrStyle = eval.FitLabel,
                    material = eval.MaterialLabel,
                    selectedColor = eval.EffectiveSelectedColorLabel,
                    selectedSize = eval.EffectiveSelectedSize,
                    recommendedSize = eval.RecommendedSize,
                    recommendedColor = eval.RecommendedColorLabel,
                    fitScore = eval.Score,
                    sizeFitScore = eval.SizeFitScore,
                    styleMatchScore = eval.StyleMatchScore,
                    bodyHarmonyScore = eval.BodyHarmonyScore,
                    verdict = eval.VerdictLabel
                },
                pairedWornItems = pairedProducts.Select(pp => pp.TenSanPham).ToList(),
                keyFindings = eval.Reasons.Select(r => new { r.Type, r.Title, r.Detail }).ToList(),
                betterAlternativesFromDb = alternatives.Select(a => new
                {
                    name = a.TenSanPham,
                    slot = a.Slot,
                    recommendedSize = a.RecommendedSize,
                    recommendedColor = string.IsNullOrWhiteSpace(a.RecommendedColorLabel) ? a.RecommendedColor : a.RecommendedColorLabel,
                    matchScore = a.MatchScore,
                    whyBetter = a.WhyBetter
                }).ToList()
            };

            string factsJson = JsonSerializer.Serialize(verifiedFacts, GeminiJsonOptions);

            var payload = new GeminiPayload
            {
                systemInstruction = new GeminiSystemInstruction
                {
                    parts =
                    [
                        new GeminiPart
                        {
                            text = "Bạn là Stylist cá nhân tại Studio Thử Đồ 2.5D của Fashion Store. Hãy viết đúng 2-3 câu tiếng Việt tự nhiên, tinh tế, súc tích (tối đa 75 từ, văn bản thuần, KHÔNG dùng markdown **, KHÔNG gạch đầu dòng). Bắt buộc chỉ dựa trên JSON sự thật từ CSDL được cung cấp, tuyệt đối không bịa thêm số đo, lịch sử đơn hàng hay tên sản phẩm ngoài JSON. Nếu slot là shoes, hãy nhận xét theo cỡ giày EU/tỷ lệ đôi chân (không nhắc ngực/vai); nếu slot là accessory, nhận xét tỷ lệ phụ kiện/túi/thắt lưng với khung người và bộ đồ. Nhắc tên 1 mẫu gợi ý thay thế tốt hơn kèm cỡ gợi ý nếu fitScore < 80."
                        }
                    ]
                },
                contents =
                [
                    new GeminiMessage
                    {
                        role = "user",
                        parts =
                        [
                            new GeminiPart { text = $"Dữ liệu đối chiếu hồ sơ CSDL:\n{factsJson}" }
                        ]
                    }
                ],
                generationConfig = new GeminiGenerationConfig
                {
                    maxOutputTokens = 220,
                    temperature = 0.35
                }
            };

            string payloadJson = JsonSerializer.Serialize(payload, GeminiJsonOptions);
            var client = _httpClientFactory.CreateClient();

            using var cts = CancellationTokenSource.CreateLinkedTokenSource(outerCt);
            cts.CancelAfter(TimeSpan.FromSeconds(5));

            foreach (var modelName in FastGeminiModels)
            {
                if (cts.IsCancellationRequested) break;

                try
                {
                    string url = $"https://generativelanguage.googleapis.com/v1beta/models/{modelName}:generateContent?key={apiKey}";
                    using var content = new StringContent(payloadJson, Encoding.UTF8, "application/json");
                    using var response = await client.PostAsync(url, content, cts.Token);
                    if (!response.IsSuccessStatusCode) continue;

                    string body = await response.Content.ReadAsStringAsync(cts.Token);
                    using var doc = JsonDocument.Parse(body);
                    if (doc.RootElement.TryGetProperty("candidates", out var candidates)
                        && candidates.GetArrayLength() > 0
                        && candidates[0].TryGetProperty("content", out var candContent)
                        && candContent.TryGetProperty("parts", out var parts)
                        && parts.GetArrayLength() > 0
                        && parts[0].TryGetProperty("text", out var textElem))
                    {
                        string cleaned = CleanSingleParagraphText(textElem.GetString());
                        if (cleaned.Length >= 25)
                        {
                            return cleaned;
                        }
                    }
                }
                catch
                {
                    // Chuyển sang model nhanh tiếp theo hoặc fallback tức thì
                }
            }

            return null;
        }

        private static string BuildDeterministicVietnameseNarrative(
            SanPham product,
            ProductEvaluationInternal eval,
            ResolvedCustomerProfile profile,
            List<AdvisorAlternativeDto> alternatives)
        {
            string who = !string.IsNullOrWhiteSpace(profile.CustomerName)
                ? $"hồ sơ của {profile.CustomerName}"
                : (profile.ProfileSource == "saved_body_profile" ? "hồ sơ số đo đã lưu của bạn" : "thông số vóc dáng hiện tại của bạn");

            string sizeWord = eval.Slot == "shoes" ? "cỡ" : "size";
            var topAlt = alternatives.FirstOrDefault();
            string topAltColorDisplay = topAlt == null
                ? string.Empty
                : (string.IsNullOrWhiteSpace(topAlt.RecommendedColorLabel)
                    ? ResolveDisplayColorLabel(topAlt.RecommendedColor, topAlt.TenSanPham, topAlt.MaMauHex)
                    : topAlt.RecommendedColorLabel);

            var primaryIssue = eval.Reasons.FirstOrDefault(r => r.Type == "issue")
                               ?? eval.Reasons.FirstOrDefault(r => r.Type == "warning");

            if (eval.HasGenderMismatch)
            {
                string s1 = $"Theo {who} (giới tính {profile.EffectiveGender}, {profile.HeightCm:0.#}cm/{profile.WeightKg:0.#}kg), mẫu \"{product.TenSanPham}\" chưa phù hợp do được thiết kế theo phom cỡ {eval.ProductGender}.";
                string s2 = topAlt != null
                    ? $"Bạn nên thử ngay \"{topAlt.TenSanPham}\" ({(topAlt.Slot == "shoes" ? "cỡ" : "size")} {topAlt.RecommendedSize}, màu {topAltColorDisplay} — khớp {topAlt.MatchScore}/100 điểm) đúng giới tính {profile.EffectiveGender} và sẵn hàng trong kho."
                    : $"Bạn nên chuyển sang các thiết kế dành cho {profile.EffectiveGender} hoặc Unisex để lên dáng chuẩn xác hơn.";
                return $"{s1} {s2}";
            }

            if (eval.Verdict == "not_suitable")
            {
                string why = primaryIssue != null
                    ? primaryIssue.Detail.TrimEnd('.')
                    : (eval.Slot == "shoes"
                        ? $"chưa tương thích tốt với cỡ bàn chân của chiều cao {profile.HeightCm:0.#}cm"
                        : $"chưa tương thích tốt với tỷ lệ cơ thể {profile.HeightCm:0.#}cm/{profile.WeightKg:0.#}kg");
                string s1 = $"Đối chiếu với {who} ({profile.HeightCm:0.#}cm/{profile.WeightKg:0.#}kg), \"{product.TenSanPham}\" hiện đạt {eval.Score}/100 điểm: {LowerFirst(why)}.";
                string s2 = topAlt != null
                    ? $"Gợi ý thay thế tối ưu hơn từ cửa hàng là \"{topAlt.TenSanPham}\" {(topAlt.Slot == "shoes" ? "cỡ" : "size")} {topAlt.RecommendedSize} ({topAlt.MatchScore}/100 điểm) — {LowerFirst(topAlt.WhyBetter)}"
                    : $"Bạn nên ưu tiên các mẫu còn sẵn {sizeWord} {eval.RecommendedSize} để đảm bảo độ vừa vặn và tôn dáng.";
                return $"{s1} {s2}";
            }

            if (eval.Verdict == "caution")
            {
                string caveat = primaryIssue != null ? LowerFirst(primaryIssue.Detail.TrimEnd('.')) : $"cần lưu ý chọn đúng {sizeWord} {eval.RecommendedSize}";
                string s1 = $"Mẫu \"{product.TenSanPham}\" khá hợp với {who} ({eval.Score}/100 điểm), tuy nhiên {caveat}.";
                if (!eval.EffectiveSelectedSize.Equals(eval.RecommendedSize, StringComparison.OrdinalIgnoreCase) && eval.RecommendedSizeStock > 0)
                {
                    string altTail = topAlt != null
                        ? $", hoặc thử sang \"{topAlt.TenSanPham}\" ({(topAlt.Slot == "shoes" ? "cỡ" : "size")} {topAlt.RecommendedSize}, {topAlt.MatchScore}/100 điểm) có tỷ lệ tôn dáng hơn."
                        : " để đạt độ vừa vặn tối ưu.";
                    return $"{s1} Bạn nên đổi sang {sizeWord} {eval.RecommendedSize} (màu {eval.RecommendedColorLabel}){altTail}";
                }

                string s2 = topAlt != null
                    ? $"Nếu muốn tôn vóc dáng {profile.HeightCm:0.#}cm/{profile.WeightKg:0.#}kg hơn nữa, bạn có thể thử \"{topAlt.TenSanPham}\" {(topAlt.Slot == "shoes" ? "cỡ" : "size")} {topAlt.RecommendedSize} ({topAlt.MatchScore}/100 điểm)."
                    : $"Gợi ý chọn {sizeWord} {eval.RecommendedSize} màu {eval.RecommendedColorLabel} để tổng thể hài hòa nhất.";
                return $"{s1} {s2}";
            }

            // Verdict == "suitable"
            string historyOrPairClause = eval.MatchedPurchasedCategory
                ? $", đồng thời đúng gu {eval.CategoryName} bạn từng chọn mua"
                : (!string.IsNullOrWhiteSpace(eval.MatchedCartItemName)
                    ? $", đồng thời phối rất ăn ý với \"{eval.MatchedCartItemName}\""
                    : string.Empty);

            string anatomySummary = eval.Slot switch
            {
                "shoes" => $"kiểu dáng {FormatSubTypeLabelVi("shoes", eval.SubType)} ở cỡ {eval.RecommendedSize} vừa vặn bàn chân (~{eval.EstimatedFootCm ?? EstimateFootLengthCmFromEu(40):0.0}cm) và tôn tỷ lệ chân trên chiều cao {profile.HeightCm:0.#}cm",
                "accessory" => eval.SubType == "belt"
                    ? $"kích cỡ {eval.RecommendedSize} ôm chuẩn vòng eo {profile.WaistCm:0.#}cm và tạo điểm nhấn gọn gàng cho chiều cao {profile.HeightCm:0.#}cm"
                    : $"tỷ lệ {FormatSubTypeLabelVi("accessory", eval.SubType).ToLowerInvariant()} cân đối với khung người {profile.HeightCm:0.#}cm / {profile.WeightKg:0.#}kg",
                "bottom" => $"phom {eval.FitLabel} ở size {eval.RecommendedSize} ôm vừa vòng eo {profile.WaistCm:0.#}cm, hông {profile.HipCm:0.#}cm và tôn chiều cao {profile.HeightCm:0.#}cm",
                _ => $"phom {eval.FitLabel} ở size {eval.RecommendedSize} cân đối với chiều cao {profile.HeightCm:0.#}cm, vòng ngực {profile.ChestCm:0.#}cm và eo {profile.WaistCm:0.#}cm"
            };

            string good1 = $"\"{product.TenSanPham}\" rất phù hợp với {who} ({eval.Score}/100 điểm): {anatomySummary}{historyOrPairClause}.";
            string good2 = !eval.EffectiveSelectedSize.Equals(eval.RecommendedSize, StringComparison.OrdinalIgnoreCase)
                ? $"Bạn chỉ cần chuyển từ {sizeWord} {eval.EffectiveSelectedSize} sang {sizeWord} {eval.RecommendedSize} (màu {eval.RecommendedColorLabel}) để đạt độ vừa lý tưởng nhất."
                : (topAlt != null
                    ? $"Biến thể màu {eval.EffectiveSelectedColorLabel} {sizeWord} {eval.RecommendedSize} đang sẵn kho; bạn có thể phối hoặc thử thêm \"{topAlt.TenSanPham}\" ({(topAlt.Slot == "shoes" ? "cỡ" : "size")} {topAlt.RecommendedSize}) để hoàn thiện diện mạo."
                    : $"Biến thể màu {eval.EffectiveSelectedColorLabel} {sizeWord} {eval.RecommendedSize} hài hòa với {profile.SkinAnalysis.Label.ToLowerInvariant()} và đang sẵn sàng trong kho.");

            return $"{good1} {good2}";
        }

        // =========================================================================
        // 6. CÁC HÀM PHÂN TÍCH NHÂN TRẮC HỌC TRANG PHỤC, MÀU DA & LỊCH SỬ CSDL
        // =========================================================================

        private async Task<AdvisorCatalogAuxData> GetCatalogAuxDataAsync(CancellationToken ct)
        {
            var cached = await _memoryCache.GetOrCreateAsync(CatalogAuxCacheKey, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromSeconds(60);

                var stockDict = await _context.KhoHangs
                    .AsNoTracking()
                    .GroupBy(k => k.MaBienThe)
                    .Select(g => new { MaBienThe = g.Key, Total = g.Sum(x => x.SoLuongTon) })
                    .ToDictionaryAsync(x => x.MaBienThe, x => x.Total, ct);

                var allSizeRows = await _context.GoiYKichCos
                    .AsNoTracking()
                    .Where(g => g.MaSanPham.HasValue)
                    .ToListAsync(ct);

                var sizeMap = allSizeRows
                    .Where(g => g.MaSanPham.HasValue)
                    .GroupBy(g => g.MaSanPham!.Value)
                    .ToDictionary(g => g.Key, g => g.ToList());

                return new AdvisorCatalogAuxData(stockDict, sizeMap);
            });

            return cached ?? new AdvisorCatalogAuxData(new Dictionary<int, int>(), new Dictionary<int, List<GoiYKichCo>>());
        }

        private static List<ProductSizeRow> BuildProductSizeTable(
            SanPham p,
            List<BienTheSanPham> variants,
            List<GoiYKichCo>? sizeRows,
            string slot,
            string fitKey)
        {
            var availableVariantSizes = variants
                .Select(b => NormalizeVariantSizeCode(b.KichCo, slot))
                .Where(s => !string.IsNullOrWhiteSpace(s))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();

            var rowBySize = new Dictionary<string, ProductSizeRow>(StringComparer.OrdinalIgnoreCase);

            if (sizeRows != null)
            {
                foreach (var g in sizeRows)
                {
                    if (string.IsNullOrWhiteSpace(g.KichCoGoiY)) continue;
                    string code = NormalizeVariantSizeCode(g.KichCoGoiY, slot);
                    if (availableVariantSizes.Count > 0 && !availableVariantSizes.Contains(code, StringComparer.OrdinalIgnoreCase))
                    {
                        continue;
                    }
                    if (rowBySize.ContainsKey(code)) continue;

                    var fallback = TryOn3DSeedHelper.GetSizeMeasurements(code, slot, fitKey);
                    rowBySize[code] = new ProductSizeRow(
                        code,
                        (
                            g.RongVaiTrangPhucCm is > 0 ? g.RongVaiTrangPhucCm.Value : fallback.Shoulder,
                            g.VongNgucTrangPhucCm is > 0 ? g.VongNgucTrangPhucCm.Value : fallback.Chest,
                            g.VongEoTrangPhucCm is > 0 ? g.VongEoTrangPhucCm.Value : fallback.Waist,
                            g.VongHongTrangPhucCm is > 0 ? g.VongHongTrangPhucCm.Value : fallback.Hip,
                            g.ChieuDaiTrangPhucCm is > 0 ? g.ChieuDaiTrangPhucCm.Value : fallback.Length
                        ));
                }
            }

            var targetCodes = availableVariantSizes.Count > 0
                ? availableVariantSizes
                : new List<string> { "S", "M", "L", "XL" };

            foreach (var code in targetCodes)
            {
                if (!rowBySize.ContainsKey(code))
                {
                    rowBySize[code] = new ProductSizeRow(code, TryOn3DSeedHelper.GetSizeMeasurements(code, slot, fitKey));
                }
            }

            if (rowBySize.Count == 0)
            {
                foreach (var code in new[] { "S", "M", "L", "XL" })
                {
                    rowBySize[code] = new ProductSizeRow(code, TryOn3DSeedHelper.GetSizeMeasurements(code, slot, fitKey));
                }
            }

            return rowBySize.Values
                .OrderBy(r => GetShoeOrGarmentSizeSortOrder(r.SizeCode))
                .ToList();
        }

        private static SizeFitEvaluation EvaluateSingleSizeFit(
            ProductSizeRow row,
            string slot,
            string fitKey,
            decimal stretchPct,
            decimal personalEaseShiftCm,
            ResolvedCustomerProfile profile,
            int stockCount)
        {
            if (IsFreeSizeCode(row.SizeCode))
            {
                bool comfortableFree = profile.Bmi is >= 18.0m and <= 25.5m;
                return new SizeFitEvaluation
                {
                    SizeCode = row.SizeCode,
                    FitScore = comfortableFree ? 85 : 66,
                    InStock = stockCount > 0,
                    IsTight = profile.Bmi > 26.5m,
                    IsTooLoose = profile.Bmi < 17.5m,
                    ShortStatusLabel = comfortableFree ? "vừa vặn" : "cần lưu ý phom Freesize",
                    PrimaryDeltaNote = "Thiết kế Freesize",
                    DimensionSummary = "Freesize linh hoạt",
                    DetailExplanation = comfortableFree
                        ? $"Thiết kế Freesize phù hợp với vóc dáng {profile.HeightCm:0.#}cm / {profile.WeightKg:0.#}kg"
                        : $"Thiết kế Freesize có thể hơi kén tỷ lệ BMI {profile.Bmi:0.0} của bạn"
                };
            }

            decimal stretchFactor = Math.Clamp(stretchPct, 0m, 12m) / 100m;

            (decimal idealChestEase, decimal idealWaistEase, decimal idealHipEase, decimal idealShoulderEase) = fitKey switch
            {
                "slim" => (4.5m + personalEaseShiftCm, 4.0m + personalEaseShiftCm, 4.5m + personalEaseShiftCm, 1.0m),
                "oversize" => (14.0m + personalEaseShiftCm, 12.5m + personalEaseShiftCm, 13.0m + personalEaseShiftCm, 4.0m),
                _ => (8.0m + personalEaseShiftCm, 7.2m + personalEaseShiftCm, 7.5m + personalEaseShiftCm, 2.0m)
            };

            decimal penalty = 0m;
            bool isTight = false;
            bool isTooLoose = false;
            var notes = new List<string>();
            var summaryDims = new List<string>();

            if (slot is "top" or "full_body")
            {
                if (row.ChestCm > 0)
                {
                    summaryDims.Add($"ngực áo {row.ChestCm:0.#}cm");
                    decimal stretchAllow = profile.ChestCm * stretchFactor * 0.32m;
                    decimal ease = row.ChestCm - profile.ChestCm;
                    if (ease + stretchAllow < 1.0m)
                    {
                        decimal tightBy = Math.Max(0.5m, profile.ChestCm - row.ChestCm);
                        isTight = true;
                        penalty += 22m + tightBy * 5.2m;
                        notes.Add($"vòng ngực {profile.ChestCm:0.#}cm bó hơn thông số ngực áo {row.ChestCm:0.#}cm ({(ease >= 0 ? $"dư chỉ {ease:0.#}cm" : $"thiếu {Math.Abs(ease):0.#}cm")})");
                    }
                    else if (ease > idealChestEase + 8.5m)
                    {
                        isTooLoose = true;
                        penalty += (ease - (idealChestEase + 8.5m)) * 3.1m;
                        notes.Add($"ngực áo {row.ChestCm:0.#}cm hơi rộng thùng thình so với vòng ngực {profile.ChestCm:0.#}cm (+{ease:0.#}cm)");
                    }
                    else
                    {
                        penalty += Math.Abs(ease - idealChestEase) * 1.45m;
                    }
                }

                if (row.WaistCm > 0)
                {
                    summaryDims.Add($"eo áo {row.WaistCm:0.#}cm");
                    decimal stretchAllow = profile.WaistCm * stretchFactor * 0.30m;
                    decimal ease = row.WaistCm - profile.WaistCm;
                    if (ease + stretchAllow < 1.0m)
                    {
                        decimal tightBy = Math.Max(0.5m, profile.WaistCm - row.WaistCm);
                        isTight = true;
                        penalty += 24m + tightBy * 5.5m;
                        notes.Add($"vòng eo {profile.WaistCm:0.#}cm căng chật so với eo trang phục {row.WaistCm:0.#}cm");
                    }
                    else
                    {
                        penalty += Math.Abs(ease - idealWaistEase) * 1.35m;
                    }
                }

                if (row.ShoulderCm > 0)
                {
                    summaryDims.Add($"vai {row.ShoulderCm:0.#}cm");
                    decimal ease = row.ShoulderCm - profile.ShoulderCm;
                    if (ease < -1.2m)
                    {
                        isTight = true;
                        penalty += 14m + Math.Abs(ease + 1.2m) * 5.5m;
                        notes.Add($"vai áo {row.ShoulderCm:0.#}cm hẹp hơn bờ vai {profile.ShoulderCm:0.#}cm của bạn");
                    }
                    else if (ease > idealShoulderEase + 3.8m)
                    {
                        isTooLoose = true;
                        penalty += (ease - (idealShoulderEase + 3.8m)) * 3.2m;
                    }
                    else
                    {
                        penalty += Math.Abs(ease - idealShoulderEase) * 1.8m;
                    }
                }
            }

            if (slot is "bottom" or "full_body")
            {
                decimal targetBottomWaistEase = slot == "bottom"
                    ? (fitKey == "oversize" ? 4.0m : 2.5m) + personalEaseShiftCm * 0.5m
                    : idealWaistEase;

                if (row.WaistCm > 0 && slot == "bottom")
                {
                    summaryDims.Add($"cạp eo {row.WaistCm:0.#}cm");
                    decimal stretchAllow = profile.WaistCm * stretchFactor * 0.25m;
                    decimal ease = row.WaistCm - profile.WaistCm;
                    if (ease + stretchAllow < 0.2m)
                    {
                        decimal tightBy = Math.Max(0.5m, profile.WaistCm - row.WaistCm);
                        isTight = true;
                        penalty += 28m + tightBy * 6.5m;
                        notes.Add($"vòng eo {profile.WaistCm:0.#}cm chật hơn cạp quần {row.WaistCm:0.#}cm ({(ease < 0 ? $"thiếu {Math.Abs(ease):0.#}cm" : "không còn độ cử động")})");
                    }
                    else if (ease > targetBottomWaistEase + 6.0m)
                    {
                        isTooLoose = true;
                        penalty += 12m + (ease - (targetBottomWaistEase + 6.0m)) * 3.8m;
                        notes.Add($"cạp quần {row.WaistCm:0.#}cm rộng hơn vòng eo {profile.WaistCm:0.#}cm (+{ease:0.#}cm)");
                    }
                    else
                    {
                        penalty += Math.Abs(ease - targetBottomWaistEase) * 2.1m;
                    }
                }

                if (row.HipCm > 0)
                {
                    summaryDims.Add($"hông {row.HipCm:0.#}cm");
                    decimal stretchAllow = profile.HipCm * stretchFactor * 0.30m;
                    decimal ease = row.HipCm - profile.HipCm;
                    decimal targetHipEase = slot == "bottom"
                        ? (fitKey == "oversize" ? 10.5m : (fitKey == "slim" ? 4.0m : 6.5m))
                        : idealHipEase;

                    if (ease + stretchAllow < 1.2m)
                    {
                        decimal tightBy = Math.Max(0.5m, profile.HipCm - row.HipCm);
                        isTight = true;
                        penalty += 20m + tightBy * 5.0m;
                        notes.Add($"vòng hông {profile.HipCm:0.#}cm bị bó ở thông số hông {row.HipCm:0.#}cm");
                    }
                    else if (ease > targetHipEase + 8.5m)
                    {
                        isTooLoose = true;
                        penalty += (ease - (targetHipEase + 8.5m)) * 2.6m;
                    }
                    else
                    {
                        penalty += Math.Abs(ease - targetHipEase) * 1.4m;
                    }
                }
            }

            int fitScore = (int)Math.Clamp(Math.Round(98m - penalty, MidpointRounding.AwayFromZero), 15m, 98m);
            string shortLabel = isTight ? "bị chật" : (isTooLoose ? "hơi rộng" : "chưa tối ưu");

            string detail;
            if (notes.Count > 0)
            {
                string joinedNotes = string.Join("; ", notes);
                detail = $"Ở size {row.SizeCode}, {joinedNotes}";
            }
            else if (slot == "bottom")
            {
                detail = $"Thông số size {row.SizeCode} tạo độ dư thoải mái cho vòng eo {profile.WaistCm:0.#}cm và vòng hông {profile.HipCm:0.#}cm";
            }
            else
            {
                detail = $"Thông số size {row.SizeCode} tạo độ dư vừa vặn cho vai {profile.ShoulderCm:0.#}cm, ngực {profile.ChestCm:0.#}cm và eo {profile.WaistCm:0.#}cm";
            }

            return new SizeFitEvaluation
            {
                SizeCode = row.SizeCode,
                FitScore = fitScore,
                InStock = stockCount > 0,
                IsTight = isTight,
                IsTooLoose = isTooLoose,
                ShortStatusLabel = shortLabel,
                PrimaryDeltaNote = notes.FirstOrDefault() ?? shortLabel,
                DimensionSummary = string.Join(", ", summaryDims),
                DetailExplanation = detail
            };
        }

        private static (int Points, AdvisorReasonDto? Reason) EvaluateSilhouetteForBody(
            string fitKey,
            string slot,
            decimal stretchPct,
            string? rawFormDang,
            ResolvedCustomerProfile profile,
            string categoryName)
        {
            string fitLabel = FormatFitLabel(rawFormDang, fitKey);
            decimal waistToChest = profile.WaistCm / Math.Max(1m, profile.ChestCm);
            decimal waistToHip = profile.WaistCm / Math.Max(1m, profile.HipCm);

            var tightPastReview = profile.Reviews.FirstOrDefault(r =>
                !string.IsNullOrWhiteSpace(r.DoVuaVan)
                && NormalizeText(r.DoVuaVan).Contains("chat")
                && (NormalizeFitKey(r.FormDang, r.FormDang3D, r.TenSanPham) == fitKey
                    || string.Equals(r.CategoryName, categoryName, StringComparison.OrdinalIgnoreCase)));

            if (fitKey == "slim")
            {
                if (profile.Bmi >= 25.5m || waistToChest >= 0.90m || (slot == "bottom" && waistToHip >= 0.92m))
                {
                    int pts = stretchPct >= 6.0m ? 6 : 2;
                    string stretchNote = stretchPct <= 3.5m
                        ? $" (độ co giãn vải chỉ {stretchPct:0.#}% nên càng dễ căng tức khi ngồi)"
                        : string.Empty;
                    return (pts, new AdvisorReasonDto
                    {
                        Type = profile.Bmi >= 27.0m && stretchPct <= 4.0m ? "issue" : "warning",
                        Title = $"Phom {fitLabel} dễ bó lộ vùng eo ({profile.WaistCm:0.#}cm, BMI {profile.Bmi:0.0})",
                        Detail = $"Với chỉ số BMI {profile.Bmi:0.0} và tỷ lệ eo/hông {profile.WaistCm:0.#}/{profile.HipCm:0.#}cm, thiết kế {fitLabel} dễ ôm sát phần bụng{stretchNote}; phom Regular sẽ đứng dáng và che khuyết điểm tốt hơn."
                    });
                }

                if (tightPastReview != null)
                {
                    return (8, new AdvisorReasonDto
                    {
                        Type = "warning",
                        Title = $"Bạn từng phản hồi \"{tightPastReview.DoVuaVan}\" với phom {fitLabel}",
                        Detail = $"Trong lịch sử đánh giá sản phẩm \"{tightPastReview.TenSanPham}\", bạn từng ghi nhận \"{tightPastReview.DoVuaVan}\"; hãy cân nhắc tăng 1 size hoặc chọn phom Regular."
                    });
                }

                if (profile.Bmi < 18.2m)
                {
                    return (9, new AdvisorReasonDto
                    {
                        Type = "warning",
                        Title = $"Phom {fitLabel} ôm sát trên vóc dáng mảnh (BMI {profile.Bmi:0.0})",
                        Detail = $"Với chiều cao {profile.HeightCm:0.#}cm và cân nặng {profile.WeightKg:0.#}kg, phom Regular hoặc chất vải dày dặn sẽ giúp vóc dáng trông đầy đặn hơn."
                    });
                }

                return (15, null);
            }

            if (fitKey == "oversize")
            {
                bool isPetite = (profile.EffectiveGender == "Nữ" && profile.HeightCm < 156m)
                             || (profile.EffectiveGender == "Nam" && profile.HeightCm < 163m)
                             || profile.HeightCm < 156m;
                if (isPetite)
                {
                    return (6, new AdvisorReasonDto
                    {
                        Type = "warning",
                        Title = $"Phom {fitLabel} dễ dìm chiều cao {profile.HeightCm:0.#}cm",
                        Detail = $"Thiết kế {fitLabel} có phom rộng và dài, dễ làm tỷ lệ chân trông ngắn hơn trên chiều cao {profile.HeightCm:0.#}cm so với phom Regular vừa vặn."
                    });
                }

                var loosePastReview = profile.Reviews.FirstOrDefault(r =>
                    !string.IsNullOrWhiteSpace(r.DoVuaVan)
                    && NormalizeText(r.DoVuaVan).Contains("rong")
                    && NormalizeFitKey(r.FormDang, r.FormDang3D, r.TenSanPham) == "oversize");

                if (loosePastReview != null)
                {
                    return (8, new AdvisorReasonDto
                    {
                        Type = "warning",
                        Title = $"Bạn từng nhận xét \"{loosePastReview.DoVuaVan}\" trên thiết kế phom rộng",
                        Detail = $"Dựa trên đánh giá trước đây của bạn cho \"{loosePastReview.TenSanPham}\", bạn có thể hợp phom Regular gọn gàng hơn."
                    });
                }

                return (14, null);
            }

            if (profile.Bmi >= 24.5m)
            {
                string zoneNote = slot == "bottom" ? "thoải mái phần đùi & hông" : "cân đối vai & ngực";
                return (16, new AdvisorReasonDto
                {
                    Type = "positive",
                    Title = $"Phom {fitLabel} tôn dáng và che vòng eo {profile.WaistCm:0.#}cm",
                    Detail = $"Đường cắt {fitLabel} giữ phom thẳng gọn mà không bó sát vùng bụng cho chỉ số BMI {profile.Bmi:0.0} ({zoneNote})."
                });
            }

            return (16, null);
        }

        private static decimal ComputePersonalEaseShiftFromReviews(
            ResolvedCustomerProfile profile,
            string fitKey,
            string categoryName)
        {
            if (profile.Reviews.Count == 0) return 0m;

            int tightCount = 0;
            int looseCount = 0;
            foreach (var r in profile.Reviews)
            {
                if (string.IsNullOrWhiteSpace(r.DoVuaVan)) continue;
                bool relevant = string.Equals(r.CategoryName, categoryName, StringComparison.OrdinalIgnoreCase)
                             || NormalizeFitKey(r.FormDang, r.FormDang3D, r.TenSanPham) == fitKey;
                if (!relevant) continue;

                string norm = NormalizeText(r.DoVuaVan);
                if (norm.Contains("chat")) tightCount++;
                else if (norm.Contains("rong")) looseCount++;
            }

            if (tightCount > looseCount) return 2.2m;
            if (looseCount > tightCount) return -1.8m;
            return 0m;
        }

        private static ColorHarmonyResult EvaluateColorSkinHarmony(
            string colorName,
            string garmentHex,
            string slot,
            string subType,
            SkinToneAnalysis skin)
        {
            var (r, g, b) = ParseHexRgb(garmentHex);
            double garmentLum = ComputeRelativeLuminance(r, g, b);
            var (_, sat, _) = RgbToHsl(r, g, b);

            double lumDelta = Math.Abs(garmentLum - skin.Luminance);

            // Với Giày (đặc biệt Cao gót, Sandal, Loafer), gam màu Be/Kem/Nude tiệp tông da lại có tác dụng kéo dài đôi chân thay vì làm nhợt mặt!
            if (slot == "shoes" && lumDelta < 0.14 && sat < 0.35 && subType is "heels" or "sandal" or "loafer")
            {
                return new ColorHarmonyResult(
                    14,
                    true,
                    true,
                    $"Gam {colorName} tiệp nhẹ với {skin.Label.ToLowerInvariant()} ({skin.Hex}), tạo hiệu ứng nối dài cổ chân và cẳng chân rất tinh tế.");
            }

            // Áo/Đầm/Khăn/Mũ đặt sát gương mặt: màu quá sát độ sáng da và ít bão hòa dễ làm nhợt sắc diện
            bool nearFace = slot is "top" or "full_body" || (slot == "accessory" && subType is "hat" or "scarf" or "glasses");
            if (nearFace && lumDelta < 0.11 && sat < 0.30)
            {
                return new ColorHarmonyResult(
                    6,
                    false,
                    false,
                    $"Sắc {colorName} ({garmentHex}) có độ sáng gần sát tông da ({skin.Hex}), dễ làm tổng thể gần gương mặt kém nổi bật.");
            }

            if (nearFace && lumDelta < 0.08)
            {
                return new ColorHarmonyResult(
                    8,
                    false,
                    false,
                    $"Màu {colorName} có độ tương phản khá thấp so với sắc độ da hiện tại ({skin.Hex}).");
            }

            if (lumDelta >= 0.22)
            {
                return new ColorHarmonyResult(
                    14,
                    true,
                    false,
                    $"Gam {colorName} tạo độ tương phản sang trọng, tôn {skin.Label.ToLowerInvariant()} ({skin.Hex}) sáng và sắc nét hơn.");
            }

            return new ColorHarmonyResult(
                12,
                true,
                false,
                $"Gam {colorName} trung tính, hài hòa và dễ phối với {skin.Label.ToLowerInvariant()}.");
        }

        private static HistoryAffinityEvaluation EvaluateHistoryAndCartAffinity(
            SanPham p,
            string categoryName,
            string slot,
            string subType,
            string fitKey,
            string materialLabel,
            decimal effectiveUnitPrice,
            bool alreadyEvaluatedLivePairedItems,
            ResolvedCustomerProfile profile)
        {
            var result = new HistoryAffinityEvaluation();

            bool hasAnyHistory = profile.OrderCount > 0 || profile.ReviewCount > 0 || profile.CartItems.Count > 0;
            if (!hasAnyHistory)
            {
                result.Points = 10;
                return result;
            }

            int pts = 8;

            // 1. Đánh giá 1-2 sao trong quá khứ cho chính sản phẩm này
            var pastLowReview = profile.Reviews.FirstOrDefault(r => r.MaSanPham == p.MaSanPham && r.DiemDanhGia <= 2);
            if (pastLowReview != null)
            {
                result.Points = 0;
                result.HasHardNegativeReview = true;
                result.Reasons.Add(new AdvisorReasonDto
                {
                    Type = "issue",
                    Title = $"Bạn từng chấm sản phẩm này {pastLowReview.DiemDanhGia}★ trong lịch sử",
                    Detail = $"Hồ sơ đánh giá CSDL ghi nhận bạn từng không hài lòng với mẫu này{(string.IsNullOrWhiteSpace(pastLowReview.DoVuaVan) ? string.Empty : $" ({pastLowReview.DoVuaVan})")}."
                });
                return result;
            }

            // 2. Đối chiếu danh mục hoặc phong cách khách từng đặt mua thành công
            string currentStyle = DetectSlotFashionStyle(p.TenSanPham, categoryName, slot, subType, fitKey);
            if (profile.CategoryPurchaseCounts.TryGetValue(categoryName, out int catCount) && catCount > 0)
            {
                pts += 3;
                result.MatchedPurchasedCategory = true;
                result.Reasons.Add(new AdvisorReasonDto
                {
                    Type = "positive",
                    Title = $"Đúng nhóm {categoryName} bạn ưa chuộng ({catCount} sản phẩm đã mua)",
                    Detail = $"Lịch sử {profile.OrderCount} đơn hàng trong CSDL cho thấy bạn thường xuyên chọn danh mục {categoryName}."
                });
            }
            else if (profile.StylePurchaseCounts.TryGetValue(currentStyle, out int styleCount) && styleCount >= 2)
            {
                pts += 2;
                result.Reasons.Add(new AdvisorReasonDto
                {
                    Type = "positive",
                    Title = $"Đồng điệu gu {FormatStyleVi(currentStyle)} trong lịch sử mua sắm",
                    Detail = $"Thiết kế này khớp với phong cách {FormatStyleVi(currentStyle)} xuất hiện nhiều nhất trong {profile.OrderCount} đơn hàng của bạn."
                });
            }

            // 3. Đối chiếu phom dáng & chất liệu quen thuộc
            if (profile.FitPurchaseCounts.TryGetValue(fitKey, out int fitBought) && fitBought > 0)
            {
                pts += 2;
            }
            if (!string.IsNullOrWhiteSpace(materialLabel)
                && profile.MaterialPurchaseCounts.TryGetValue(materialLabel, out int matBought)
                && matBought > 0)
            {
                pts += 1;
            }

            // 4. Đối chiếu tầm giá chi tiêu trung bình của khách hàng (không phạt phụ kiện nhỏ giá thấp hơn áo khoác/vest)
            if (profile.OrderCount >= 2 && profile.AverageOrderItemPrice is > 0)
            {
                decimal avg = profile.AverageOrderItemPrice.Value;
                if (effectiveUnitPrice > avg * 2.35m)
                {
                    pts -= 3;
                    result.Reasons.Add(new AdvisorReasonDto
                    {
                        Type = "warning",
                        Title = $"Mức giá cao hơn tầm chi tiêu thường chọn ({avg:N0}₫/món)",
                        Detail = $"Giá sản phẩm ({effectiveUnitPrice:N0}₫) cao hơn đáng kể so với mức trung bình {avg:N0}₫ trong {profile.OrderCount} đơn hàng trước của bạn."
                    });
                }
                else if (effectiveUnitPrice <= avg * 1.70m && (slot == "accessory" || effectiveUnitPrice >= avg * 0.45m))
                {
                    pts += 1;
                }
            }

            // 5. Đối chiếu với Giỏ hàng CSDL (khi Studio chưa truyền món phối trực tiếp)
            if (!alreadyEvaluatedLivePairedItems)
            {
                var complementaryCartItem = profile.CartItems.FirstOrDefault(c =>
                {
                    if (c.MaSanPham == p.MaSanPham) return false;
                    var cartClass = ClassifyStudioSlotAndSubType(c.TenSanPham, c.CategoryName, c.ParentCategoryName, null, c.ViTriMac3D);
                    return !string.Equals(cartClass.Slot, slot, StringComparison.OrdinalIgnoreCase);
                });

                if (complementaryCartItem != null)
                {
                    var cartClass = ClassifyStudioSlotAndSubType(
                        complementaryCartItem.TenSanPham,
                        complementaryCartItem.CategoryName,
                        complementaryCartItem.ParentCategoryName,
                        null,
                        complementaryCartItem.ViTriMac3D);
                    string cartFit = NormalizeFitKey(complementaryCartItem.FormDang, complementaryCartItem.FormDang3D, complementaryCartItem.TenSanPham);
                    string cartStyle = DetectSlotFashionStyle(
                        complementaryCartItem.TenSanPham,
                        complementaryCartItem.CategoryName,
                        cartClass.Slot,
                        cartClass.SubType,
                        cartFit);

                    if ((currentStyle == "formal" && cartStyle == "sport") || (currentStyle == "sport" && cartStyle == "formal"))
                    {
                        pts -= 2;
                        result.Reasons.Add(new AdvisorReasonDto
                        {
                            Type = "warning",
                            Title = $"Lệch phong cách với \"{complementaryCartItem.TenSanPham}\" trong giỏ hàng",
                            Detail = $"Mẫu này thiên hướng {FormatStyleVi(currentStyle)}, chưa thật ăn nhập với món {FormatStyleVi(cartStyle)} đang có trong giỏ của bạn."
                        });
                    }
                    else
                    {
                        pts += 2;
                        result.MatchedCartItemName = complementaryCartItem.TenSanPham;
                        string cartColorDisplay = ResolveDisplayColorLabel(
                            complementaryCartItem.MauSac,
                            complementaryCartItem.TenSanPham,
                            TryOn3DSeedHelper.ResolveHex(complementaryCartItem.MauSac, complementaryCartItem.TenSanPham));
                        result.Reasons.Add(new AdvisorReasonDto
                        {
                            Type = "positive",
                            Title = "Phối hợp ăn ý với giỏ hàng hiện tại",
                            Detail = $"Kết hợp hài hòa cùng \"{complementaryCartItem.TenSanPham}\" (màu {cartColorDisplay}) đang có sẵn trong giỏ hàng của bạn."
                        });
                    }
                }
            }

            result.Points = Math.Clamp(pts, 0, 14);
            return result;
        }

        private static AdvisorProfileSummaryDto BuildProfileSummaryDto(ResolvedCustomerProfile p)
        {
            var topCats = p.CategoryPurchaseCounts
                .OrderByDescending(kv => kv.Value)
                .Take(3)
                .Select(kv => kv.Key)
                .ToList();

            var topFits = p.FitPurchaseCounts
                .OrderByDescending(kv => kv.Value)
                .Take(2)
                .Select(kv => FormatFitLabel(null, kv.Key))
                .ToList();

            var topMats = p.MaterialPurchaseCounts
                .OrderByDescending(kv => kv.Value)
                .Take(2)
                .Select(kv => kv.Key)
                .ToList();

            var topSizes = p.SizePurchaseCounts
                .OrderByDescending(kv => kv.Value)
                .Take(2)
                .Select(kv => kv.Key)
                .ToList();

            string? pastFitSummary = null;
            var fitRev = p.Reviews.FirstOrDefault(r => !string.IsNullOrWhiteSpace(r.DoVuaVan));
            if (fitRev != null)
            {
                pastFitSummary = $"Từng phản hồi \"{fitRev.DoVuaVan}\" ({fitRev.TenSanPham})";
            }

            string? styleTag = null;
            if (p.OrderCount > 0)
            {
                var tagParts = new List<string> { $"{p.OrderCount} đơn đã mua" };
                if (topCats.Count > 0) tagParts.Add($"Chuộng {string.Join(", ", topCats.Take(2))}");
                if (topSizes.Count > 0) tagParts.Add($"Hay chọn size {string.Join("/", topSizes)}");
                styleTag = string.Join(" · ", tagParts);
            }
            else if (p.ReviewCount > 0)
            {
                styleTag = $"{p.ReviewCount} đánh giá đã gửi";
            }
            else if (p.CartItemCount > 0)
            {
                styleTag = $"{p.CartItemCount} món đang có trong giỏ";
            }

            bool hasGenderDiff = p.DbGender != null
                              && p.LiveMannequinGender != null
                              && !string.Equals(p.DbGender, p.LiveMannequinGender, StringComparison.OrdinalIgnoreCase);

            return new AdvisorProfileSummaryDto
            {
                IsAuthenticated = p.IsAuthenticated,
                ProfileSource = p.ProfileSource,
                ProfileSourceLabel = p.ProfileSourceLabel,
                MaNguoiDung = p.MaNguoiDung,
                CustomerName = p.CustomerName,
                HoTen = p.CustomerName,
                DbGender = p.DbGender,
                LiveMannequinGender = p.LiveMannequinGender,
                HasLiveGenderDiff = hasGenderDiff,
                Gender = p.EffectiveGender,
                GenderLabel = p.EffectiveGender,
                Age = p.Age,
                VipTier = p.VipTier,
                HeightCm = p.HeightCm,
                WeightKg = p.WeightKg,
                Bmi = p.Bmi,
                BmiCategory = p.BmiCategory,
                ShoulderCm = p.ShoulderCm,
                ChestCm = p.ChestCm,
                WaistCm = p.WaistCm,
                HipCm = p.HipCm,
                SkinToneHex = p.SkinToneHex,
                SkinUndertoneLabel = p.SkinAnalysis.Label,
                HasSavedMeasurements = p.HasSavedMeasurements,
                OrderCount = p.OrderCount,
                ReviewCount = p.ReviewCount,
                CartItemCount = p.CartItemCount,
                TopCategories = topCats,
                PreferredFits = topFits,
                PreferredMaterials = topMats,
                FrequentSizes = topSizes,
                AverageOrderItemPrice = p.AverageOrderItemPrice,
                PastFitFeedbackSummary = pastFitSummary,
                StyleTag = styleTag,
                MissingProfileHint = p.MissingProfileHint
            };
        }

        // =========================================================================
        // 7. TIỆN ÍCH CHUẨN HÓA CỠ GIÀY, PHỤ KIỆN, MÀU SẮC & TÔNG DA
        // =========================================================================

        private static bool TryParseShoeSizeEu(string? rawSize, out decimal euSize)
        {
            euSize = 0m;
            if (string.IsNullOrWhiteSpace(rawSize)) return false;

            var match = Regex.Match(rawSize.Trim(), @"(?<!\d)(3[4-9]|4[0-6])(?:[.,](5))?(?!\d)");
            if (!match.Success) return false;

            if (decimal.TryParse(match.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out decimal whole))
            {
                euSize = match.Groups[2].Success ? whole + 0.5m : whole;
                return true;
            }
            return false;
        }

        private static decimal AdjustShoeEuFromFitFeedback(decimal boughtEu, string? doVuaVan)
        {
            if (string.IsNullOrWhiteSpace(doVuaVan)) return boughtEu;
            string norm = NormalizeText(doVuaVan);
            if (norm.Contains("chat")) return Math.Min(45m, boughtEu + 1.0m);
            if (norm.Contains("rong")) return Math.Max(34m, boughtEu - 1.0m);
            return boughtEu;
        }

        private static decimal MapLetterSizeToShoeEu(string sizeCode, string effectiveGender)
        {
            string u = sizeCode.Trim().ToUpperInvariant();
            if (effectiveGender == "Nữ")
            {
                return u switch
                {
                    "XS" => 35.0m,
                    "S" => 36.0m,
                    "M" => 37.0m,
                    "L" => 38.0m,
                    "XL" or "XXL" or "2XL" => 39.0m,
                    _ => 37.0m
                };
            }

            return u switch
            {
                "XS" => 39.0m,
                "S" => 40.0m,
                "M" => 41.0m,
                "L" => 42.0m,
                "XL" => 43.0m,
                "XXL" or "2XL" => 44.0m,
                _ => 41.0m
            };
        }

        private static decimal EstimateFootLengthCmFromEu(decimal euSize)
        {
            // Công thức chuẩn Paris Point: FootLength(cm) = EU * 0.667 - 1.33 (VD: 37 -> 23.3cm, 41 -> 26.0cm)
            return Math.Clamp(Math.Round(euSize * 0.667m - 1.33m, 1), 21.0m, 30.0m);
        }

        private static bool TryParseBeltLengthCm(string? rawSize, out decimal beltCm)
        {
            beltCm = 0m;
            if (string.IsNullOrWhiteSpace(rawSize)) return false;
            var match = Regex.Match(rawSize.Trim(), @"(?<!\d)(8[0-9]|9[0-9]|1[0-2][0-9]|130)(?:\s*cm)?(?!\d)", RegexOptions.IgnoreCase);
            if (!match.Success) return false;
            return decimal.TryParse(match.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out beltCm);
        }

        private static decimal MapLetterToBeltLengthCm(string sizeCode) => sizeCode.Trim().ToUpperInvariant() switch
        {
            "XS" => 90m,
            "S" => 95m,
            "M" => 105m,
            "L" => 110m,
            "XL" => 115m,
            "XXL" or "2XL" => 120m,
            _ => 108m
        };

        private static bool IsFreeSizeCode(string? code)
        {
            if (string.IsNullOrWhiteSpace(code)) return false;
            string n = NormalizeText(code).Replace(" ", string.Empty);
            return n is "freesize" or "free" or "onesize" or "os" or "tieuchuan" or "macdinh" or "default" or "f";
        }

        private static string NormalizeVariantSizeCode(string? rawSize, string slot)
        {
            if (string.IsNullOrWhiteSpace(rawSize))
            {
                return slot == "accessory" ? "FREESIZE" : string.Empty;
            }

            string trimmed = rawSize.Trim();
            if (IsFreeSizeCode(trimmed))
            {
                return "FREESIZE";
            }

            if (slot == "shoes" && TryParseShoeSizeEu(trimmed, out decimal eu))
            {
                return eu % 1m == 0m
                    ? ((int)eu).ToString(CultureInfo.InvariantCulture)
                    : eu.ToString("0.#", CultureInfo.InvariantCulture);
            }

            return trimmed.ToUpperInvariant();
        }

        private static string NormalizeSkinToneToHex(string? rawSkin, string? fallbackSkin)
        {
            foreach (var candidate in new[] { rawSkin, fallbackSkin })
            {
                if (string.IsNullOrWhiteSpace(candidate)) continue;
                string s = candidate.Trim();

                if (Regex.IsMatch(s, @"^#?[0-9a-fA-F]{6}$"))
                {
                    return s.StartsWith('#') ? s.ToUpperInvariant() : $"#{s.ToUpperInvariant()}";
                }
                if (Regex.IsMatch(s, @"^#?[0-9a-fA-F]{3}$"))
                {
                    string h = s.TrimStart('#').ToUpperInvariant();
                    return $"#{h[0]}{h[0]}{h[1]}{h[1]}{h[2]}{h[2]}";
                }

                string norm = NormalizeText(s);
                if (norm.Contains("sang lanh") || norm.Contains("cool") || norm.Contains("fair") || norm.Contains("porcelain"))
                    return "#F2D3C4";
                if (norm.Contains("sang") || norm.Contains("light") || norm.Contains("ivory"))
                    return "#EBC4AC";
                if (norm.Contains("ngam") || norm.Contains("nau") || norm.Contains("dark") || norm.Contains("deep") || norm.Contains("tan"))
                    return "#B57E59";
                if (norm.Contains("trung binh") || norm.Contains("medium") || norm.Contains("natural") || norm.Contains("olive") || norm.Contains("warm"))
                    return "#D7A382";
            }

            return "#E5B89B";
        }

        private static bool IsGenericColorName(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return true;
            string n = NormalizeText(raw);
            return n is "mac dinh" or "tieu chuan" or "default" or "standard" or "co ban" or "normal" or "khac";
        }

        private static string ResolveDisplayColorLabel(string? rawVariantColor, string? productName, string? hex)
        {
            if (!IsGenericColorName(rawVariantColor))
            {
                return rawVariantColor!.Trim();
            }

            string? fromName = InferFashionColorFromProductName(productName);
            if (!string.IsNullOrWhiteSpace(fromName))
            {
                return fromName;
            }

            string effectiveHex = string.IsNullOrWhiteSpace(hex)
                ? TryOn3DSeedHelper.ResolveHex(rawVariantColor, productName)
                : hex.Trim();

            return InferNearestVietnameseShadeFromHex(effectiveHex);
        }

        private static string? InferFashionColorFromProductName(string? productName)
        {
            if (string.IsNullOrWhiteSpace(productName)) return null;

            string sanitizedRaw = productName.ToLowerInvariant()
                .Replace("cổ bẻ", " ")
                .Replace("bộ đồ", " ")
                .Replace("phối đồ", " ")
                .Replace("tủ đồ", " ");

            string padded = $" {Regex.Replace(NormalizeText(sanitizedRaw), @"[^a-z0-9]+", " ").Trim()} ";

            (string Token, string Display)[] phraseRules =
            {
                (" trang kem ", "Trắng Kem"),
                (" trang sua ", "Trắng Sữa"),
                (" trang nga ", "Trắng Ngà"),
                (" kem bo ", "Kem Bơ"),
                (" be cat ", "Be Cát"),
                (" xanh navy ", "Xanh Navy"),
                (" navy ", "Xanh Navy"),
                (" xanh than ", "Xanh Than"),
                (" xanh coban ", "Xanh Coban"),
                (" xanh jean ", "Xanh Denim"),
                (" xanh denim ", "Xanh Denim"),
                (" denim ", "Xanh Denim"),
                (" xanh reu ", "Xanh Rêu"),
                (" olive ", "Xanh Olive"),
                (" xanh sage ", "Xanh Sage"),
                (" sage ", "Xanh Sage"),
                (" xanh mint ", "Xanh Mint"),
                (" xanh pastel ", "Xanh Pastel"),
                (" xanh baby ", "Xanh Baby"),
                (" xanh da troi ", "Xanh Da Trời"),
                (" xanh nhat ", "Xanh Nhạt"),
                (" xanh dam ", "Xanh Đậm"),
                (" xanh duong ", "Xanh Dương"),
                (" xanh la ", "Xanh Lá"),
                (" xam khoi ", "Xám Khói"),
                (" xam tieu ", "Xám Tiêu"),
                (" xam dam ", "Xám Đậm"),
                (" xam nhat ", "Xám Nhạt"),
                (" xam sang ", "Xám Sáng"),
                (" ghi sang ", "Ghi Sáng"),
                (" than chi ", "Xám Than Chì"),
                (" charcoal ", "Xám Than Chì"),
                (" nau hat de ", "Nâu Hạt Dẻ"),
                (" nau bo ", "Nâu Bò"),
                (" nau dat ", "Nâu Đất"),
                (" nau socola ", "Nâu Socola"),
                (" cognac ", "Nâu Cognac"),
                (" espresso ", "Nâu Espresso"),
                (" mocha ", "Nâu Mocha"),
                (" camel ", "Nâu Camel"),
                (" taupe ", "Nâu Taupe"),
                (" do do ", "Đỏ Đô"),
                (" do ruou ", "Đỏ Rượu"),
                (" burgundy ", "Đỏ Burgundy"),
                (" hong phan ", "Hồng Phấn"),
                (" hong dat ", "Hồng Đất"),
                (" hong pastel ", "Hồng Pastel"),
                (" vang bo ", "Vàng Bơ"),
                (" tim khoi ", "Tím Khói"),
                (" lavender ", "Tím Lavender"),
                (" trang ", "Trắng"),
                (" white ", "Trắng"),
                (" den ", "Đen"),
                (" black ", "Đen"),
                (" xam ", "Xám Ghi"),
                (" ghi ", "Xám Ghi"),
                (" grey ", "Xám Ghi"),
                (" gray ", "Xám Ghi"),
                (" be ", "Màu Be"),
                (" beige ", "Màu Be"),
                (" nude ", "Màu Nude"),
                (" kem ", "Trắng Kem"),
                (" cream ", "Trắng Kem"),
                (" nau ", "Nâu"),
                (" brown ", "Nâu"),
                (" do ", "Đỏ"),
                (" hong ", "Hồng"),
                (" vang ", "Vàng"),
                (" cam ", "Cam Đất"),
                (" tim ", "Tím")
            };

            foreach (var (token, display) in phraseRules)
            {
                if (padded.Contains(token, StringComparison.Ordinal))
                {
                    return display;
                }
            }

            if (padded.Contains(" jean ", StringComparison.Ordinal)) return "Xanh Denim";
            return null;
        }

        private static readonly (int R, int G, int B, string Name)[] ReferenceVietnameseShades =
        {
            (244, 245, 247, "Trắng"),
            (244, 239, 230, "Trắng Kem"),
            (235, 225, 206, "Kem Sáng"),
            (227, 214, 192, "Màu Be"),
            (35, 37, 42, "Đen"),
            (55, 65, 81, "Xám Than Chì"),
            (75, 85, 99, "Xám Đậm"),
            (156, 163, 175, "Xám Ghi"),
            (203, 213, 225, "Xám Sáng"),
            (33, 53, 82, "Xanh Navy"),
            (37, 47, 63, "Xanh Navy Đậm"),
            (68, 104, 143, "Xanh Denim"),
            (46, 90, 136, "Xanh Dương"),
            (127, 166, 206, "Xanh Dương Nhạt"),
            (61, 79, 47, "Xanh Rêu"),
            (75, 93, 54, "Xanh Olive"),
            (124, 168, 138, "Xanh Sage"),
            (134, 184, 168, "Xanh Mint"),
            (120, 36, 42, "Đỏ Đô"),
            (158, 42, 43, "Đỏ"),
            (200, 122, 146, "Hồng Đất"),
            (142, 88, 48, "Nâu Bò"),
            (99, 67, 43, "Nâu Trầm"),
            (201, 154, 46, "Vàng Đất"),
            (194, 89, 40, "Cam Đất"),
            (93, 75, 122, "Tím Trầm")
        };

        private static string InferNearestVietnameseShadeFromHex(string? hex)
        {
            var (r, g, b) = ParseHexRgb(hex);
            string bestName = "Trung Tính";
            long bestDist = long.MaxValue;

            foreach (var shade in ReferenceVietnameseShades)
            {
                long dr = r - shade.R;
                long dg = g - shade.G;
                long db = b - shade.B;
                long dist = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
                if (dist < bestDist)
                {
                    bestDist = dist;
                    bestName = shade.Name;
                }
            }

            return bestName;
        }

        private static string? NormalizeConcreteGender(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return null;
            string n = NormalizeText(raw);
            if (n is "nam" or "male" or "men" or "m" or "boy" or "quy ong") return "Nam";
            if (n is "nu" or "female" or "women" or "f" or "girl" or "phai dep") return "Nữ";
            return null;
        }

        private static string DetectEffectiveProductGender(SanPham p, string slot)
        {
            return DetectGenderFromTextAndField(p.GioiTinh, p.TenSanPham, p.LoaiSanPham?.TenLoaiSanPham, slot);
        }

        private static string DetectGenderFromTextAndField(string? explicitField, string? productName, string? categoryName, string slot)
        {
            string rawLower = $" {(productName ?? string.Empty).ToLowerInvariant()} {(categoryName ?? string.Empty).ToLowerInvariant()} ";
            string paddedRaw = $" {Regex.Replace(rawLower, @"[^\p{L}\p{N}]+", " ").Trim()} ";

            if (slot == "full_body"
                || paddedRaw.Contains(" váy ", StringComparison.Ordinal)
                || paddedRaw.Contains(" đầm ", StringComparison.Ordinal)
                || paddedRaw.Contains(" chân váy ", StringComparison.Ordinal)
                || paddedRaw.Contains(" áo dài ", StringComparison.Ordinal)
                || paddedRaw.Contains(" cao gót ", StringComparison.Ordinal)
                || paddedRaw.Contains(" stiletto ", StringComparison.Ordinal)
                || paddedRaw.Contains(" kẹp nách ", StringComparison.Ordinal)
                || paddedRaw.Contains(" dress ", StringComparison.Ordinal)
                || paddedRaw.Contains(" skirt ", StringComparison.Ordinal)
                || paddedRaw.Contains(" jumpsuit ", StringComparison.Ordinal))
            {
                return "Nữ";
            }

            bool hasUnisexWord = paddedRaw.Contains(" unisex ", StringComparison.Ordinal);
            bool hasMaleWord = paddedRaw.Contains(" nam ", StringComparison.Ordinal)
                || paddedRaw.Contains(" quý ông ", StringComparison.Ordinal)
                || paddedRaw.Contains(" giày tây ", StringComparison.Ordinal)
                || paddedRaw.Contains(" cà vạt ", StringComparison.Ordinal)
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

            if (hasUnisexWord || (hasMaleWord && hasFemaleWord)) return "Unisex";
            if (hasFemaleWord) return "Nữ";
            if (hasMaleWord) return "Nam";

            string? explicitGender = NormalizeConcreteGender(explicitField);
            if (explicitGender != null) return explicitGender;

            return "Unisex";
        }

        private static (decimal Shoulder, decimal Chest, decimal Waist, decimal Hip) EstimateBodyRings(
            decimal heightCm,
            decimal weightKg,
            string gender)
        {
            decimal hM = heightCm / 100m;
            decimal bmi = weightKg / Math.Max(0.5m, hM * hM);
            decimal bmiDelta = bmi - 21.5m;

            if (gender == "Nữ")
            {
                decimal shoulder = Math.Clamp(Math.Round(37.5m + (heightCm - 160m) * 0.14m + bmiDelta * 0.45m, 1), 33m, 48m);
                decimal chest = Math.Clamp(Math.Round(84.0m + bmiDelta * 2.1m + (heightCm - 160m) * 0.15m, 1), 72m, 122m);
                decimal waist = Math.Clamp(Math.Round(66.5m + bmiDelta * 2.3m + (heightCm - 160m) * 0.12m, 1), 56m, 112m);
                decimal hip = Math.Clamp(Math.Round(90.0m + bmiDelta * 2.0m + (heightCm - 160m) * 0.18m, 1), 78m, 128m);
                return (shoulder, chest, waist, hip);
            }
            else
            {
                decimal shoulder = Math.Clamp(Math.Round(43.0m + (heightCm - 170m) * 0.18m + bmiDelta * 0.55m, 1), 37m, 56m);
                decimal chest = Math.Clamp(Math.Round(93.0m + bmiDelta * 2.25m + (heightCm - 170m) * 0.20m, 1), 78m, 132m);
                decimal waist = Math.Clamp(Math.Round(78.0m + bmiDelta * 2.55m + (heightCm - 170m) * 0.16m, 1), 64m, 126m);
                decimal hip = Math.Clamp(Math.Round(94.0m + bmiDelta * 1.85m + (heightCm - 170m) * 0.18m, 1), 80m, 130m);
                return (shoulder, chest, waist, hip);
            }
        }

        private static string ClassifyBmi(decimal bmi) => bmi switch
        {
            < 18.5m => "Mảnh mai",
            < 23.5m => "Cân đối",
            < 25.5m => "Khá đầy đặn",
            _ => "Đậm người"
        };

        private static SkinToneAnalysis AnalyzeSkinTone(string? hex)
        {
            string cleanHex = NormalizeSkinToneToHex(hex, "#E5B89B");
            var (r, g, b) = ParseHexRgb(cleanHex);
            double lum = ComputeRelativeLuminance(r, g, b);
            bool warm = (r - b) >= 34;

            string label = lum switch
            {
                >= 0.58 => warm ? "Da sáng ấm" : "Da sáng trung tính",
                >= 0.36 => warm ? "Da trung bình ấm" : "Da trung bình tự nhiên",
                _ => "Da ngăm khỏe khoắn"
            };

            return new SkinToneAnalysis(cleanHex, lum, warm, label);
        }

        private static (int R, int G, int B) ParseHexRgb(string? hex)
        {
            if (string.IsNullOrWhiteSpace(hex)) return (229, 184, 155);
            string s = hex.Trim().TrimStart('#');
            if (s.Length == 3)
            {
                s = string.Concat(s[0], s[0], s[1], s[1], s[2], s[2]);
            }
            if (s.Length == 6
                && int.TryParse(s[..2], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out int r)
                && int.TryParse(s[2..4], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out int g)
                && int.TryParse(s[4..6], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out int b))
            {
                return (r, g, b);
            }
            return (229, 184, 155);
        }

        private static (double H, double S, double L) ParseHexToHsl(string? hex)
        {
            var (r, g, b) = ParseHexRgb(hex);
            return RgbToHsl(r, g, b);
        }

        private static double ComputeRelativeLuminance(int r, int g, int b)
        {
            static double Channel(int c)
            {
                double v = c / 255.0;
                return v <= 0.03928 ? v / 12.92 : Math.Pow((v + 0.055) / 1.055, 2.4);
            }
            return 0.2126 * Channel(r) + 0.7152 * Channel(g) + 0.0722 * Channel(b);
        }

        private static (double H, double S, double L) RgbToHsl(int r, int g, int b)
        {
            double rd = r / 255.0;
            double gd = g / 255.0;
            double bd = b / 255.0;
            double max = Math.Max(rd, Math.Max(gd, bd));
            double min = Math.Min(rd, Math.Min(gd, bd));
            double l = (max + min) / 2.0;

            if (Math.Abs(max - min) < 1e-6) return (0, 0, l);

            double d = max - min;
            double s = l > 0.5 ? d / (2.0 - max - min) : d / (max + min);
            double h;
            if (Math.Abs(max - rd) < 1e-6) h = (gd - bd) / d + (gd < bd ? 6 : 0);
            else if (Math.Abs(max - gd) < 1e-6) h = (bd - rd) / d + 2;
            else h = (rd - gd) / d + 4;
            h /= 6.0;
            return (h, s, l);
        }

        private static string NormalizeFitKey(string? formDang, string? formDang3D, string? productName)
        {
            string combined = $"{NormalizeText(formDang)} {NormalizeText(formDang3D)} {NormalizeText(productName)}";
            if (combined.Contains("oversize") || combined.Contains("form rong") || combined.Contains("phom rong")
                || combined.Contains("baggy") || combined.Contains("boxy") || combined.Contains("ong rong")
                || combined.Contains("wide leg") || combined.Contains("wide-leg") || combined.Contains("culottes"))
            {
                return "oversize";
            }
            if (combined.Contains("slim") || combined.Contains("om sat") || combined.Contains("form om")
                || combined.Contains("skinny") || combined.Contains("body"))
            {
                return "slim";
            }
            return "regular";
        }

        private static string FormatFitLabel(string? rawFormDang, string fitKey)
        {
            if (!string.IsNullOrWhiteSpace(rawFormDang)) return rawFormDang.Trim();
            return fitKey switch
            {
                "slim" => "Slim Fit",
                "oversize" => "Oversize",
                _ => "Regular Fit"
            };
        }

        private static string FormatSlotStyleOrFitLabel(string? rawFormDang, string slot, string subType, string fitKey)
        {
            if (!string.IsNullOrWhiteSpace(rawFormDang) && slot is not ("shoes" or "accessory"))
            {
                return rawFormDang.Trim();
            }

            if (slot == "shoes" || slot == "accessory")
            {
                return FormatSubTypeLabelVi(slot, subType);
            }

            return FormatFitLabel(rawFormDang, fitKey);
        }

        private static string ToStudio4Slot(string slot)
            => string.Equals(slot, "full_body", StringComparison.OrdinalIgnoreCase) ? "top" : slot;

        private static string FormatSlotNameVi(string slot) => slot switch
        {
            "shoes" => "Giày",
            "accessory" => "Phụ kiện",
            "bottom" => "Quần / Chân váy",
            "full_body" => "Đầm / Set liền",
            _ => "Áo"
        };

        private static string FormatSubTypeLabelVi(string slot, string subType)
        {
            if (slot == "shoes")
            {
                return subType switch
                {
                    "heels" => "Giày Cao Gót",
                    "boots" => "Giày Boots",
                    "loafer" => "Giày Loafer",
                    "oxford" => "Giày Tây Oxford",
                    "sandal" => "Sandal",
                    _ => "Giày Sneaker"
                };
            }

            if (slot == "accessory")
            {
                return subType switch
                {
                    "bag" => "Túi Xách / Balo",
                    "wallet" => "Ví Cầm Tay",
                    "belt" => "Thắt Lưng",
                    "hat" => "Mũ / Nón",
                    "glasses" => "Mắt Kính",
                    "scarf" => "Khăn / Cà Vạt",
                    _ => "Phụ Kiện"
                };
            }

            return FormatFitLabel(null, subType);
        }

        private static string NormalizeMaterialLabel(string? chatLieu, string? chatLieu3D)
        {
            if (!string.IsNullOrWhiteSpace(chatLieu)) return chatLieu.Trim();
            return (chatLieu3D ?? "cotton").ToLowerInvariant() switch
            {
                "denim" => "Denim",
                "silk" => "Lụa / Mềm rũ",
                "wool" => "Nỉ / Dệt kim",
                "leather" => "Da cao cấp",
                "linen" => "Vải Linen",
                "khaki" => "Khaki",
                "poplin" => "Cotton Poplin",
                "pique" => "Cotton Pique",
                _ => "Cotton"
            };
        }

        private static string DetectGarmentStyle(string? name, string? category, string fitKey)
        {
            string t = $"{NormalizeText(name)} {NormalizeText(category)}";
            if (t.Contains("blazer") || t.Contains("vest") || t.Contains("so mi") || t.Contains("quan tay")
                || t.Contains("cong so") || t.Contains("giay tay") || t.Contains("oxford") || t.Contains("cao got") || t.Contains("ca vat"))
            {
                return "formal";
            }
            if (t.Contains("jogger") || t.Contains("hoodie") || t.Contains("quan ni") || t.Contains("short")
                || t.Contains("the thao") || fitKey == "oversize")
            {
                return "sport";
            }
            return "casual";
        }

        private static string DetectSlotFashionStyle(string? name, string? category, string slot, string subType, string fitKey)
        {
            if (slot == "shoes")
            {
                if (subType is "oxford" or "heels") return "formal";
                if (subType == "loafer") return "casual";
                string norm = NormalizeText($"{name} {category}");
                if (subType == "sneaker" && (norm.Contains("chunky") || norm.Contains("running") || norm.Contains("the thao")))
                    return "sport";
                if (subType == "sandal" && norm.Contains("dep"))
                    return "sport";
                return "casual";
            }

            if (slot == "accessory")
            {
                string norm = NormalizeText($"{name} {category}");
                if (norm.Contains("ca vat") || norm.Contains("clutch") || (subType == "belt" && norm.Contains("da bo")))
                    return "formal";
                if (norm.Contains("balo") || norm.Contains("luoi trai") || norm.Contains("bucket"))
                    return "sport";
                return "casual";
            }

            return DetectGarmentStyle(name, category, fitKey);
        }

        private static string FormatStyleVi(string style) => style switch
        {
            "formal" => "thanh lịch công sở",
            "sport" => "năng động thể thao",
            _ => "smart-casual thường nhật"
        };

        private static int GetShoeOrGarmentSizeSortOrder(string sizeCode)
        {
            if (TryParseShoeSizeEu(sizeCode, out decimal eu))
            {
                return 100 + (int)(eu * 2m);
            }

            return sizeCode.ToUpperInvariant() switch
            {
                "XS" or "27" or "28" => 1,
                "S" or "29" => 2,
                "M" or "30" => 3,
                "L" or "31" or "32" => 4,
                "XL" or "33" or "34" => 5,
                "XXL" or "2XL" => 6,
                "FREESIZE" => 50,
                _ => 20
            };
        }

        private static string? FirstNonEmpty(params string?[] values)
        {
            foreach (var v in values)
            {
                if (!string.IsNullOrWhiteSpace(v))
                {
                    return v.Trim();
                }
            }
            return null;
        }

        private static decimal? FirstPositive(params decimal?[] values)
        {
            foreach (var v in values)
            {
                if (v.HasValue && v.Value > 0m)
                {
                    return v.Value;
                }
            }
            return null;
        }

        private static string PadWords(string? normalized)
        {
            if (string.IsNullOrWhiteSpace(normalized)) return " ";
            return $" {Regex.Replace(normalized, @"[^a-z0-9]+", " ").Trim()} ";
        }

        private static bool HasAnyWord(string paddedText, params string[] words)
        {
            foreach (var w in words)
            {
                if (paddedText.Contains($" {w} ", StringComparison.Ordinal))
                {
                    return true;
                }
            }
            return false;
        }

        private static bool StartsWithAnyWord(string normalizedText, params string[] prefixes)
        {
            if (string.IsNullOrWhiteSpace(normalizedText)) return false;
            foreach (var p in prefixes)
            {
                if (normalizedText.StartsWith(p, StringComparison.Ordinal))
                {
                    return true;
                }
            }
            return false;
        }

        private static string NormalizeText(string? input) => TryOn3DSeedHelper.NormalizeVi(input);

        private static string CleanSingleParagraphText(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return string.Empty;
            string cleaned = raw.Replace("**", string.Empty)
                                .Replace("*", string.Empty)
                                .Replace("```", string.Empty)
                                .Trim();
            cleaned = Regex.Replace(cleaned, @"\s+", " ");
            return cleaned.Trim();
        }

        private static string LowerFirst(string input)
        {
            if (string.IsNullOrWhiteSpace(input)) return string.Empty;
            return char.ToLowerInvariant(input[0]) + input[1..];
        }

        // =========================================================================
        // 8. INTERNAL VALUE RECORDS & HELPER TYPES
        // =========================================================================

        private sealed record LiveBodyOverrides(
            string? Gender,
            decimal? HeightCm,
            decimal? WeightKg,
            decimal? ShoulderCm,
            decimal? ChestCm,
            decimal? WaistCm,
            decimal? HipCm,
            string? SkinToneRaw);

        private sealed class GuestSessionBodySnapshot
        {
            public string? GioiTinh { get; set; }
            public decimal? ChieuCaoCm { get; set; }
            public decimal? CanNangKg { get; set; }
            public decimal? VongNgucCm { get; set; }
            public decimal? VongEoCm { get; set; }
            public decimal? VongHongCm { get; set; }
            public string? TongDa { get; set; }
            public string? MaMauDaHex { get; set; }
        }

        private sealed record StudioProductClassification(
            string Slot,
            string SubType,
            string Mesh,
            string Fabric3D,
            string FitKey,
            decimal StretchPct,
            bool IsIntimateOrSock);

        private sealed record VariantColorOption(string ColorName, string Hex, int TotalStock);

        private sealed record AdvisorCatalogAuxData(
            Dictionary<int, int> StockByVariant,
            Dictionary<int, List<GoiYKichCo>> SizeChartsByProduct);

        private sealed record SkinToneAnalysis(string Hex, double Luminance, bool IsWarm, string Label);

        private sealed record ColorHarmonyResult(
            int Points,
            bool IsHarmonious,
            bool ElongatesLegs,
            string ReasonDetail);

        private sealed class OutfitPairingEvaluation
        {
            public int StylePoints { get; init; } = 15;
            public int ProportionPoints { get; init; } = 16;
            public int NetBonusDelta { get; init; }
            public string? MatchedPairedProductName { get; init; }
            public AdvisorReasonDto? Reason { get; init; }
        }

        private sealed record ProductSizeRow(
            string SizeCode,
            decimal ShoulderCm,
            decimal ChestCm,
            decimal WaistCm,
            decimal HipCm,
            decimal LengthCm)
        {
            public ProductSizeRow(string code, (decimal Shoulder, decimal Chest, decimal Waist, decimal Hip, decimal Length) m)
                : this(code, m.Shoulder, m.Chest, m.Waist, m.Hip, m.Length)
            {
            }
        }

        private sealed class SizeFitEvaluation
        {
            public string SizeCode { get; init; } = "M";
            public int FitScore { get; init; }
            public bool InStock { get; init; }
            public bool IsTight { get; init; }
            public bool IsTooLoose { get; init; }
            public string ShortStatusLabel { get; init; } = string.Empty;
            public string PrimaryDeltaNote { get; init; } = string.Empty;
            public string DimensionSummary { get; init; } = string.Empty;
            public string DetailExplanation { get; init; } = string.Empty;
            public decimal? EstimatedShoeEu { get; init; }
            public decimal? EstimatedFootCm { get; init; }
            public bool UsedVerifiedDbShoeSize { get; init; }
        }

        private sealed class HistoryAffinityEvaluation
        {
            public int Points { get; set; }
            public bool HasHardNegativeReview { get; set; }
            public bool MatchedPurchasedCategory { get; set; }
            public string? MatchedCartItemName { get; set; }
            public List<AdvisorReasonDto> Reasons { get; } = new();
        }

        private sealed class ProductEvaluationInternal
        {
            public int Score { get; init; }
            public int SizeFitScore { get; init; }
            public int StyleMatchScore { get; init; }
            public int BodyHarmonyScore { get; init; }
            public bool HasHardIssue { get; init; }
            public bool HasGenderMismatch { get; init; }
            public bool IsSuitable { get; init; }
            public string Verdict { get; init; } = "suitable";
            public string VerdictLabel { get; init; } = "Rất phù hợp";
            public string Slot { get; init; } = "top";
            public string SubType { get; init; } = string.Empty;
            public string Mesh { get; init; } = "Top_TShirt";
            public string FitKey { get; init; } = "regular";
            public string FitLabel { get; init; } = "Regular Fit";
            public string MaterialLabel { get; init; } = "Cotton";
            public decimal StretchPct { get; init; }
            public string CategoryName { get; init; } = "Thời trang";
            public string ProductGender { get; init; } = "Unisex";
            public string EffectiveSelectedColor { get; init; } = string.Empty;
            public string EffectiveSelectedColorLabel { get; init; } = string.Empty;
            public string EffectiveSelectedSize { get; init; } = "M";
            public string RecommendedSize { get; init; } = "M";
            public int RecommendedSizeStock { get; init; }
            public int RecommendedSizeFitScore { get; init; }
            public string RecommendedColor { get; init; } = string.Empty;
            public string RecommendedColorLabel { get; init; } = string.Empty;
            public string RecommendedColorHex { get; init; } = "#CBD5E1";
            public int RecommendedColorInRecSizeStock { get; init; }
            public decimal? EstimatedShoeEu { get; init; }
            public decimal? EstimatedFootCm { get; init; }
            public bool UsedVerifiedDbShoeSize { get; init; }
            public bool MatchedPurchasedCategory { get; init; }
            public string? MatchedCartItemName { get; init; }
            public List<AdvisorReasonDto> Reasons { get; init; } = new();
        }

        private sealed class ResolvedCustomerProfile
        {
            public bool IsAuthenticated { get; init; }
            public string ProfileSource { get; init; } = "live_session";
            public string ProfileSourceLabel { get; init; } = string.Empty;
            public int? MaNguoiDung { get; init; }
            public string? CustomerName { get; init; }
            public string? DbGender { get; init; }
            public string? LiveMannequinGender { get; init; }
            public string EffectiveGender { get; init; } = "Nam";
            public decimal? DbSavedHeightCm { get; init; }
            public decimal? DbSavedWeightKg { get; init; }
            public bool HasLiveSliderDelta { get; init; }
            public int? Age { get; init; }
            public string? VipTier { get; init; }
            public decimal TotalSpend { get; init; }
            public decimal HeightCm { get; init; }
            public decimal WeightKg { get; init; }
            public decimal Bmi { get; init; }
            public string BmiCategory { get; init; } = "Cân đối";
            public decimal ShoulderCm { get; init; }
            public decimal ChestCm { get; init; }
            public decimal WaistCm { get; init; }
            public decimal HipCm { get; init; }
            public string SkinToneHex { get; init; } = "#E5B89B";
            public SkinToneAnalysis SkinAnalysis { get; init; } = new("#E5B89B", 0.55, true, "Da sáng ấm");
            public bool HasSavedMeasurements { get; init; }
            public bool HasAnyDbRecord { get; init; }
            public string? MissingProfileHint { get; init; }

            public int OrderCount { get; set; }
            public int ReviewCount { get; set; }
            public int CartItemCount { get; set; }
            public decimal? AverageOrderItemPrice { get; set; }
            public string? LastVerifiedShoeProductName { get; set; }

            public List<CustomerOrderLineFact> OrderLines { get; set; } = new();
            public List<CustomerReviewFact> Reviews { get; set; } = new();
            public List<CustomerCartItemFact> CartItems { get; set; } = new();

            public HashSet<int> PurchasedProductIds { get; } = new();
            public HashSet<int> LowRatedProductIds { get; } = new();
            public HashSet<int> HighRatedProductIds { get; } = new();

            public Dictionary<string, int> CategoryPurchaseCounts { get; } = new(StringComparer.OrdinalIgnoreCase);
            public Dictionary<string, int> FitPurchaseCounts { get; } = new(StringComparer.OrdinalIgnoreCase);
            public Dictionary<string, int> StylePurchaseCounts { get; } = new(StringComparer.OrdinalIgnoreCase);
            public Dictionary<string, int> MaterialPurchaseCounts { get; } = new(StringComparer.OrdinalIgnoreCase);
            public Dictionary<string, int> SizePurchaseCounts { get; } = new(StringComparer.OrdinalIgnoreCase);
            public Dictionary<string, int> ColorPurchaseCounts { get; } = new(StringComparer.OrdinalIgnoreCase);

            public Dictionary<int, int> FemaleShoeSizeWeights { get; } = new();
            public Dictionary<int, int> MaleShoeSizeWeights { get; } = new();
            public Dictionary<int, int> UnisexShoeSizeWeights { get; } = new();
        }

        private sealed class CustomerOrderLineFact
        {
            public int MaDonHang { get; init; }
            public int MaSanPham { get; init; }
            public string TenSanPham { get; init; } = string.Empty;
            public string? ProductGender { get; init; }
            public string CategoryName { get; init; } = string.Empty;
            public string? ParentCategoryName { get; init; }
            public string? FormDang { get; init; }
            public string? FormDang3D { get; init; }
            public string? ChatLieu { get; init; }
            public string? ChatLieuVai3D { get; init; }
            public string? ViTriMac3D { get; init; }
            public string? KichCo { get; init; }
            public string? MauSac { get; init; }
            public int SoLuong { get; init; }
            public decimal DonGia { get; init; }
        }

        private sealed class CustomerReviewFact
        {
            public int MaSanPham { get; init; }
            public string TenSanPham { get; init; } = string.Empty;
            public string CategoryName { get; init; } = string.Empty;
            public string? ParentCategoryName { get; init; }
            public string? ProductGender { get; init; }
            public string? FormDang { get; init; }
            public string? FormDang3D { get; init; }
            public string? ViTriMac3D { get; init; }
            public int DiemDanhGia { get; init; }
            public string? SizeDaMua { get; init; }
            public string? DoVuaVan { get; init; }
            public string? NoiDung { get; init; }
        }

        private sealed class CustomerCartItemFact
        {
            public int MaSanPham { get; init; }
            public string TenSanPham { get; init; } = string.Empty;
            public string CategoryName { get; init; } = string.Empty;
            public string? ParentCategoryName { get; init; }
            public string? ViTriMac3D { get; init; }
            public string? FormDang { get; init; }
            public string? FormDang3D { get; init; }
            public string MauSac { get; init; } = string.Empty;
            public string KichCo { get; init; } = string.Empty;
            public int SoLuong { get; init; }
        }
    }
}
