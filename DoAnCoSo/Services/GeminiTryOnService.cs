using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using DoAnCoSo.Data;
using DoAnCoSo.Models;
using Microsoft.EntityFrameworkCore;

namespace DoAnCoSo.Services;

[JsonNumberHandling(JsonNumberHandling.AllowReadingFromString)]
public class Studio25DSlotSelectionDto
{
    public int? ProductId { get; set; }
    public int? MaSanPham { get; set; }
    public int? VariantId { get; set; }
    public int? MaBienThe { get; set; }
}

[JsonNumberHandling(JsonNumberHandling.AllowReadingFromString)]
public class Studio25DTryOnRequest
{
    public string? Gender { get; set; }
    public string? GioiTinh { get; set; }
    public int? AngleDeg { get; set; }
    public int? Angle { get; set; }
    public decimal? HeightCm { get; set; }
    public decimal? ChieuCaoCm { get; set; }
    public decimal? WeightKg { get; set; }
    public decimal? CanNangKg { get; set; }
    public decimal? ChestCm { get; set; }
    public decimal? VongNgucCm { get; set; }
    public decimal? WaistCm { get; set; }
    public decimal? VongEoCm { get; set; }
    public decimal? HipCm { get; set; }
    public decimal? VongHongCm { get; set; }
    public string? SkinTone { get; set; }
    public string? TongDa { get; set; }
    public string? UserPhotoBase64 { get; set; }
    public bool? UseGeminiAi { get; set; }

    public int? TopProductId { get; set; }
    public int? TopVariantId { get; set; }
    public int? BottomProductId { get; set; }
    public int? BottomVariantId { get; set; }
    public int? ShoesProductId { get; set; }
    public int? ShoesVariantId { get; set; }
    public int? AccessoryProductId { get; set; }
    public int? AccessoryVariantId { get; set; }

    public Dictionary<string, Studio25DSlotSelectionDto?>? Slots { get; set; }

    /// <summary>
    /// Đường dẫn ảnh trang phục trực tiếp (dùng khi gọi từ VtonService.ProcessStaticTryOnAsync mà không có ProductId).
    /// </summary>
    public string? DirectGarmentImageUrl { get; set; }
    public string? DirectGarmentName { get; set; }
}

public class Studio25DTryOnResponse
{
    public bool Success { get; set; } = true;
    public string Mode { get; set; } = "compositor-25d"; // "gemini-ai" | "compositor-25d"
    public string? Model { get; set; }
    public string? ResultImageUrl { get; set; }
    public bool Cached { get; set; }
    public string? FallbackReason { get; set; }
    public long ProcessingTimeMs { get; set; }
}

public record Studio25DProductAngles(string Front, string Quarter, string Side, string Back);

/// <summary>
/// Dịch vụ Tổng hợp Ảnh Thử Đồ Ảo Đa Phương Thức bằng Google Gemini API (Multimodal Image Generation),
/// tích hợp bộ nhớ đệm SHA-256 trên ổ đĩa và cơ chế Zero-500 Graceful Fallback về bộ dựng 2.5D Đa góc.
/// </summary>
public class GeminiTryOnService
{
    private readonly ApplicationDbContext _context;
    private readonly HttpClient _httpClient;
    private readonly StorefrontCacheService _cache;
    private readonly GeminiService _geminiService;
    private readonly IWebHostEnvironment _env;
    private readonly ILogger<GeminiTryOnService> _logger;

    private static readonly string[] CandidateImageModels =
    [
        "gemini-2.5-flash-image",
        "gemini-2.5-flash-image-preview",
        "gemini-2.0-flash-exp-image-generation",
        "gemini-2.0-flash-preview-image-generation",
        "gemini-3.1-flash-image-preview"
    ];

    // Ghi nhớ tạm thời các model trả về 404 (10 phút) để các lượt thử đồ kế tiếp bỏ qua tức thì (0ms)
    private static readonly ConcurrentDictionary<string, DateTime> Unavailable404Models = new(StringComparer.OrdinalIgnoreCase);

    private static readonly int[] ValidAngles = [0, 45, 90, 180, 270, 315];
    private static readonly string[] CachedExtensions = ["webp", "png", "jpg"];

    private static readonly JsonSerializerOptions JsonWriteOptions = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    public GeminiTryOnService(
        ApplicationDbContext context,
        HttpClient httpClient,
        StorefrontCacheService cache,
        GeminiService geminiService,
        IWebHostEnvironment env,
        ILogger<GeminiTryOnService> logger)
    {
        _context = context;
        _httpClient = httpClient;
        _cache = cache;
        _geminiService = geminiService;
        _env = env;
        _logger = logger;
    }

    /// <summary>
    /// Xây dựng bộ 4 góc ảnh chuẩn { front, quarter, side, back } từ ảnh sản phẩm trong CSDL.
    /// [0]=front, [1]=quarter, [2]=back, side=[3]||quarter||front, fallback về HinhAnh.
    /// </summary>
    public static Studio25DProductAngles BuildProductAngles(SanPham p)
    {
        var ordered = new List<string>(4);
        void AddIfValid(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return;
            var trimmed = raw.Trim();
            if (!ordered.Contains(trimmed, StringComparer.OrdinalIgnoreCase))
            {
                ordered.Add(trimmed);
            }
        }

        AddIfValid(p.HinhAnh);
        AddIfValid(p.HinhAnh2);
        AddIfValid(p.HinhAnh3);
        AddIfValid(p.HinhAnh4);

        var front = ordered.Count > 0 ? ordered[0] : "/images/no-image.png";
        var quarter = ordered.Count > 1 ? ordered[1] : front;
        var back = ordered.Count > 2 ? ordered[2] : front;
        var side = ordered.Count > 3 ? ordered[3] : quarter;

        return new Studio25DProductAngles(front, quarter, side, back);
    }

    public static bool IsFemaleGender(string? gender)
    {
        if (string.IsNullOrWhiteSpace(gender)) return true;
        var norm = TryOn3DSeedHelper.NormalizeVi(gender);
        if (norm is "male" or "nam" or "m") return false;
        if (norm is "female" or "nu" or "f" or "woman" or "girl") return true;
        return !norm.Contains("nam");
    }

    public static int NormalizeStudioAngle(int? angleDeg)
    {
        if (!angleDeg.HasValue) return 0;
        int norm = ((angleDeg.Value % 360) + 360) % 360;
        int best = 0;
        int bestDiff = int.MaxValue;
        foreach (var candidate in ValidAngles)
        {
            int diff = Math.Abs(norm - candidate);
            diff = Math.Min(diff, 360 - diff);
            if (diff < bestDiff)
            {
                bestDiff = diff;
                best = candidate;
            }
        }
        return best;
    }

    public static (decimal Chest, decimal Waist, decimal Hip) EstimateBodyMeasurements(
        decimal heightCm,
        decimal weightKg,
        bool isFemale)
    {
        decimal hMeter = Math.Max(1.35m, heightCm / 100m);
        decimal bmi = weightKg / (hMeter * hMeter);
        if (isFemale)
        {
            decimal delta = bmi - 19.3m;
            decimal chest = Math.Clamp(Math.Round(84m + delta * 2.1m + (heightCm - 164m) * 0.18m, 1), 68m, 135m);
            decimal waist = Math.Clamp(Math.Round(64m + delta * 2.3m + (heightCm - 164m) * 0.14m, 1), 52m, 125m);
            decimal hip = Math.Clamp(Math.Round(90m + delta * 2.0m + (heightCm - 164m) * 0.20m, 1), 74m, 140m);
            return (chest, waist, hip);
        }
        else
        {
            decimal delta = bmi - 22.2m;
            decimal chest = Math.Clamp(Math.Round(96m + delta * 2.2m + (heightCm - 175m) * 0.22m, 1), 76m, 145m);
            decimal waist = Math.Clamp(Math.Round(78m + delta * 2.5m + (heightCm - 175m) * 0.16m, 1), 60m, 135m);
            decimal hip = Math.Clamp(Math.Round(94m + delta * 1.8m + (heightCm - 175m) * 0.18m, 1), 78m, 142m);
            return (chest, waist, hip);
        }
    }

    /// <summary>
    /// Tổng hợp ảnh mặc thử trang phục bằng Google Gemini Multimodal Image Generation.
    /// Không bao giờ ném lỗi HTTP 500 — luôn hạ cấp an toàn về chế độ "compositor-25d" nếu thiếu API Key hoặc hết hạn mức.
    /// </summary>
    public async Task<Studio25DTryOnResponse> TryOnWithGeminiAsync(
        Studio25DTryOnRequest? request,
        CancellationToken ct = default)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            if (request == null)
            {
                return BuildFallbackResponse("Yêu cầu thử đồ trống — chuyển sang bộ dựng 2.5D Đa góc.", sw);
            }

            if (request.UseGeminiAi == false)
            {
                return BuildFallbackResponse("Đang bật chế độ phối 2.5D Đa góc tức thì.", sw);
            }

            bool isFemale = IsFemaleGender(request.Gender ?? request.GioiTinh);
            string genderKey = isFemale ? "female" : "male";
            bool hasUserPhoto = !string.IsNullOrWhiteSpace(request.UserPhotoBase64);
            int angleDeg = hasUserPhoto ? 0 : NormalizeStudioAngle(request.AngleDeg ?? request.Angle);

            decimal defaultHeight = isFemale ? 164m : 175m;
            decimal defaultWeight = isFemale ? 52m : 68m;
            decimal heightCm = Math.Clamp(request.HeightCm ?? request.ChieuCaoCm ?? defaultHeight, 140m, 205m);
            decimal weightKg = Math.Clamp(request.WeightKg ?? request.CanNangKg ?? defaultWeight, 35m, 140m);

            var estRings = EstimateBodyMeasurements(heightCm, weightKg, isFemale);
            decimal chestCm = Math.Clamp(request.ChestCm ?? request.VongNgucCm ?? estRings.Chest, 55m, 160m);
            decimal waistCm = Math.Clamp(request.WaistCm ?? request.VongEoCm ?? estRings.Waist, 45m, 160m);
            decimal hipCm = Math.Clamp(request.HipCm ?? request.VongHongCm ?? estRings.Hip, 60m, 170m);

            // Rút trích ID sản phẩm & biến thể từ thuộc tính phẳng hoặc dictionary Slots
            var (topId, topVarId) = ResolveSlotIds(request.TopProductId, request.TopVariantId, request.Slots, "top");
            var (bottomId, bottomVarId) = ResolveSlotIds(request.BottomProductId, request.BottomVariantId, request.Slots, "bottom");
            var (shoesId, shoesVarId) = ResolveSlotIds(request.ShoesProductId, request.ShoesVariantId, request.Slots, "shoes");
            var (accId, accVarId) = ResolveSlotIds(request.AccessoryProductId, request.AccessoryVariantId, request.Slots, "accessory");

            bool hasAnyProductSlot = topId > 0 || bottomId > 0 || shoesId > 0 || accId > 0;
            bool hasDirectGarment = !string.IsNullOrWhiteSpace(request.DirectGarmentImageUrl);

            if (!hasAnyProductSlot && !hasDirectGarment)
            {
                return BuildFallbackResponse("Chưa có trang phục nào được chọn để tổng hợp ảnh AI.", sw);
            }

            // 1. Tính khóa băm SHA-256 trên ổ đĩa trước khi truy vấn CSDL để trả kết quả cache trong <5ms
            string personKey = hasUserPhoto
                ? "user_" + ComputeSha256Hex(request.UserPhotoBase64!.Trim())[..24]
                : $"studio_{genderKey}";

            int heightBucket = (int)Math.Round(heightCm / 2m, MidpointRounding.AwayFromZero) * 2;
            int weightBucket = (int)Math.Round(weightKg / 2m, MidpointRounding.AwayFromZero) * 2;
            string directGarmentKey = hasDirectGarment ? ComputeSha256Hex(request.DirectGarmentImageUrl!.Trim())[..16] : "0";

            string cacheRawKey =
                $"s25d_v1|{personKey}|ang:{angleDeg}|h:{heightBucket}|w:{weightBucket}" +
                $"|top:{topId}:{topVarId}|bot:{bottomId}:{bottomVarId}|sho:{shoesId}:{shoesVarId}|acc:{accId}:{accVarId}|dir:{directGarmentKey}";
            string cacheHash = ComputeSha256Hex(cacheRawKey);

            string webRoot = GetSafeWebRootPath();
            string cacheDir = Path.Combine(webRoot, "uploads", "studio-vton-cache");

            foreach (var ext in CachedExtensions)
            {
                string cachedFilePath = Path.Combine(cacheDir, $"{cacheHash}.{ext}");
                if (File.Exists(cachedFilePath))
                {
                    var fi = new FileInfo(cachedFilePath);
                    if (fi.Length > 128)
                    {
                        return new Studio25DTryOnResponse
                        {
                            Success = true,
                            Mode = "gemini-ai",
                            Model = "disk-cache",
                            ResultImageUrl = $"/uploads/studio-vton-cache/{cacheHash}.{ext}",
                            Cached = true,
                            FallbackReason = null,
                            ProcessingTimeMs = sw.ElapsedMilliseconds
                        };
                    }
                }
            }

            // 2. Kiểm tra khóa cấu hình Google Gemini API
            var apiKey = await _geminiService.GetGeminiApiKeyAsync();
            if (string.IsNullOrWhiteSpace(apiKey))
            {
                _logger.LogWarning("Studio25D Gemini VTON fallback: Gemini_API_Key chưa được thiết lập.");
                return BuildFallbackResponse("Chưa cấu hình Gemini_API_Key — đang hiển thị bằng bộ dựng 2.5D Đa góc.", sw);
            }

            // 3. Tải ảnh người mẫu mục tiêu (Ảnh khách hàng tải lên HOẶC ảnh Studio Model theo góc xoay)
            LoadedImageData? personImage = hasUserPhoto
                ? await LoadImageInputAsync(request.UserPhotoBase64!, webRoot, ct)
                : await LoadStudioModelImageAsync(genderKey, angleDeg, webRoot, ct);

            if (personImage == null)
            {
                _logger.LogWarning("Studio25D Gemini VTON fallback: Không thể nạp ảnh người mẫu gốc (gender={Gender}, angle={Angle}).", genderKey, angleDeg);
                return BuildFallbackResponse("Không nạp được ảnh người mẫu gốc — đang hiển thị bằng bộ dựng 2.5D Đa góc.", sw);
            }

            // 4. Nạp thông tin & hình ảnh các trang phục đang mặc từ CSDL
            var garmentEntries = new List<(string SlotTitle, string Description, LoadedImageData Image)>();

            if (hasAnyProductSlot)
            {
                var requestedProductIds = new[] { topId, bottomId, shoesId, accId }
                    .Where(id => id > 0)
                    .Distinct()
                    .ToList();

                var (cachedCatalog, _) = await _cache.GetRecommendationCatalogAsync();
                var productsById = cachedCatalog
                    .Where(s => requestedProductIds.Contains(s.MaSanPham))
                    .GroupBy(s => s.MaSanPham)
                    .ToDictionary(g => g.Key, g => g.First());

                var missingIds = requestedProductIds.Where(id => !productsById.ContainsKey(id)).ToList();
                if (missingIds.Count > 0)
                {
                    var dbMissing = await _context.SanPhams
                        .AsNoTracking()
                        .Include(s => s.LoaiSanPham)
                        .Include(s => s.BienTheSanPhams)
                        .AsSplitQuery()
                        .Where(s => missingIds.Contains(s.MaSanPham))
                        .ToListAsync(ct);

                    foreach (var sp in dbMissing)
                    {
                        productsById[sp.MaSanPham] = sp;
                    }
                }

                await TryAppendSlotGarmentAsync("TOP (Upper-body garment)", topId, topVarId, angleDeg, productsById, webRoot, garmentEntries, ct);
                await TryAppendSlotGarmentAsync("BOTTOM (Lower-body garment)", bottomId, bottomVarId, angleDeg, productsById, webRoot, garmentEntries, ct);
                await TryAppendSlotGarmentAsync("SHOES (Footwear)", shoesId, shoesVarId, angleDeg, productsById, webRoot, garmentEntries, ct);
                await TryAppendSlotGarmentAsync("ACCESSORY (Bag / Belt / Hat / Eyewear / Accessory)", accId, accVarId, angleDeg, productsById, webRoot, garmentEntries, ct);
            }

            if (garmentEntries.Count == 0 && hasDirectGarment)
            {
                var directImg = await LoadImageInputAsync(request.DirectGarmentImageUrl!, webRoot, ct);
                if (directImg != null)
                {
                    var labelName = string.IsNullOrWhiteSpace(request.DirectGarmentName) ? "Selected Fashion Garment" : request.DirectGarmentName.Trim();
                    garmentEntries.Add(("GARMENT", labelName, directImg));
                }
            }

            if (garmentEntries.Count == 0)
            {
                _logger.LogWarning("Studio25D Gemini VTON fallback: Không tìm thấy tệp ảnh hợp lệ cho các sản phẩm đã chọn.");
                return BuildFallbackResponse("Không tìm thấy tệp ảnh sản phẩm trên đĩa — đang hiển thị bằng bộ dựng 2.5D Đa góc.", sw);
            }

            // 5. Xây dựng Prompt đa phương thức & danh sách parts cho Gemini API
            string promptText = BuildVirtualTryOnPrompt(
                isFemale: isFemale,
                hasUserPhoto: hasUserPhoto,
                angleDeg: angleDeg,
                heightCm: heightCm,
                weightKg: weightKg,
                chestCm: chestCm,
                waistCm: waistCm,
                hipCm: hipCm,
                garments: garmentEntries);

            var parts = new List<object>(2 + garmentEntries.Count * 2)
            {
                new { text = promptText },
                new
                {
                    inlineData = new
                    {
                        mimeType = personImage.MimeType,
                        data = personImage.Base64Data
                    }
                }
            };

            for (int i = 0; i < garmentEntries.Count; i++)
            {
                var g = garmentEntries[i];
                parts.Add(new { text = $"Reference Garment #{i + 1} [{g.SlotTitle}]: {g.Description}" });
                parts.Add(new
                {
                    inlineData = new
                    {
                        mimeType = g.Image.MimeType,
                        data = g.Image.Base64Data
                    }
                });
            }

            var payload = new
            {
                contents = new[]
                {
                    new
                    {
                        role = "user",
                        parts
                    }
                },
                generationConfig = new
                {
                    responseModalities = new[] { "TEXT", "IMAGE" },
                    temperature = 0.2
                }
            };

            string jsonPayload = JsonSerializer.Serialize(payload, JsonWriteOptions);

            // 6. Gọi tuần tự qua các model xuất ảnh của Google Gemini theo đúng thứ tự ưu tiên
            int lastStatusCode = 0;
            string lastError = "Không nhận được dữ liệu ảnh từ Gemini API.";

            foreach (var modelName in CandidateImageModels)
            {
                if (ct.IsCancellationRequested)
                {
                    return BuildFallbackResponse("Yêu cầu tổng hợp ảnh đã bị hủy khi đổi trang phục mới.", sw);
                }

                if (Unavailable404Models.TryGetValue(modelName, out var retryAfterUtc) && DateTime.UtcNow < retryAfterUtc)
                {
                    continue;
                }

                string endpoint = $"https://generativelanguage.googleapis.com/v1beta/models/{modelName}:generateContent?key={apiKey}";

                try
                {
                    using var modelCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    modelCts.CancelAfter(TimeSpan.FromSeconds(35));

                    using var httpContent = new StringContent(jsonPayload, Encoding.UTF8, "application/json");
                    using var response = await _httpClient.PostAsync(endpoint, httpContent, modelCts.Token);

                    lastStatusCode = (int)response.StatusCode;
                    string responseBody = await response.Content.ReadAsStringAsync(modelCts.Token);

                    if (response.IsSuccessStatusCode)
                    {
                        Unavailable404Models.TryRemove(modelName, out _);
                        if (TryExtractGeneratedImage(responseBody, out byte[]? imageBytes, out string? outputMime)
                            && imageBytes is { Length: > 128 })
                        {
                            string ext = ResolveImageExtension(imageBytes, outputMime);
                            Directory.CreateDirectory(cacheDir);

                            string finalPath = Path.Combine(cacheDir, $"{cacheHash}.{ext}");
                            string tempPath = Path.Combine(cacheDir, $"{cacheHash}.{Guid.NewGuid():N}.tmp");

                            await File.WriteAllBytesAsync(tempPath, imageBytes, CancellationToken.None);
                            File.Move(tempPath, finalPath, overwrite: true);

                            return new Studio25DTryOnResponse
                            {
                                Success = true,
                                Mode = "gemini-ai",
                                Model = modelName,
                                ResultImageUrl = $"/uploads/studio-vton-cache/{cacheHash}.{ext}",
                                Cached = false,
                                FallbackReason = null,
                                ProcessingTimeMs = sw.ElapsedMilliseconds
                            };
                        }

                        lastError = $"Model {modelName} trả về HTTP 200 nhưng không đính kèm dữ liệu ảnh (inlineData).";
                        _logger.LogWarning("Studio25D Gemini VTON: {Message}", lastError);
                        continue;
                    }

                    if (lastStatusCode == 404)
                    {
                        Unavailable404Models[modelName] = DateTime.UtcNow.AddMinutes(10);
                    }

                    lastError = ExtractConciseGeminiError(modelName, lastStatusCode, responseBody);
                    _logger.LogWarning("Studio25D Gemini VTON model {Model} trả về HTTP {StatusCode}: {Detail}", modelName, lastStatusCode, lastError);
                    // Bỏ qua ngay không delay để chuyển sang model ứng viên tiếp theo nhanh nhất
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested)
                {
                    return BuildFallbackResponse("Đã hủy yêu cầu cũ để ưu tiên trang phục mới nhất.", sw);
                }
                catch (Exception ex)
                {
                    lastError = $"Model {modelName} gặp lỗi kết nối/timeout: {ex.Message}";
                    _logger.LogWarning(ex, "Studio25D Gemini VTON: lỗi khi gọi model {Model}.", modelName);
                }
            }

            // 7. Zero-500 Graceful Fallback: trả về mode = "compositor-25d" để Canvas 2.5D hiển thị mượt mà
            string friendlyFallback = BuildFriendlyFallbackReason(lastStatusCode, lastError);
            _logger.LogWarning("Studio25D Gemini VTON chuyển sang compositor-25d. Lý do: {Reason}", friendlyFallback);

            return BuildFallbackResponse(friendlyFallback, sw);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Studio25D Gemini VTON gặp ngoại lệ không mong muốn — hạ cấp an toàn về compositor-25d.");
            return BuildFallbackResponse("Tạm thời sử dụng bộ dựng 2.5D Đa góc tức thì.", sw);
        }
    }

    private static Studio25DTryOnResponse BuildFallbackResponse(string reason, Stopwatch sw)
    {
        return new Studio25DTryOnResponse
        {
            Success = true,
            Mode = "compositor-25d",
            Model = null,
            ResultImageUrl = null,
            Cached = false,
            FallbackReason = reason,
            ProcessingTimeMs = sw.ElapsedMilliseconds
        };
    }

    private static (int ProductId, int VariantId) ResolveSlotIds(
        int? directProductId,
        int? directVariantId,
        Dictionary<string, Studio25DSlotSelectionDto?>? slots,
        string slotKey)
    {
        int pId = directProductId ?? 0;
        int vId = directVariantId ?? 0;

        if (pId <= 0 && slots != null)
        {
            foreach (var kvp in slots)
            {
                if (string.Equals(kvp.Key, slotKey, StringComparison.OrdinalIgnoreCase) && kvp.Value != null)
                {
                    pId = kvp.Value.ProductId ?? kvp.Value.MaSanPham ?? 0;
                    if (vId <= 0)
                    {
                        vId = kvp.Value.VariantId ?? kvp.Value.MaBienThe ?? 0;
                    }
                    break;
                }
            }
        }

        return (Math.Max(0, pId), Math.Max(0, vId));
    }

    private async Task TryAppendSlotGarmentAsync(
        string slotTitle,
        int productId,
        int variantId,
        int angleDeg,
        Dictionary<int, SanPham> productsById,
        string webRoot,
        List<(string SlotTitle, string Description, LoadedImageData Image)> targetList,
        CancellationToken ct)
    {
        if (productId <= 0 || !productsById.TryGetValue(productId, out var product))
        {
            return;
        }

        BienTheSanPham? variant = null;
        if (variantId > 0)
        {
            variant = product.BienTheSanPhams.FirstOrDefault(b => b.MaBienThe == variantId);
        }

        var angles = BuildProductAngles(product);
        string anglePhoto = SelectAnglePhoto(angles, angleDeg);

        // Ưu tiên ảnh biến thể HinhAnh nếu có, nếu không hoặc tệp không tồn tại thì dùng ảnh sản phẩm theo góc angleDeg
        LoadedImageData? loaded = null;
        if (variant != null && !string.IsNullOrWhiteSpace(variant.HinhAnh))
        {
            loaded = await LoadImageInputAsync(variant.HinhAnh.Trim(), webRoot, ct);
        }

        loaded ??= await LoadImageInputAsync(anglePhoto, webRoot, ct);
        if (loaded == null && !string.Equals(anglePhoto, angles.Front, StringComparison.OrdinalIgnoreCase))
        {
            loaded = await LoadImageInputAsync(angles.Front, webRoot, ct);
        }

        if (loaded == null)
        {
            return;
        }

        var descBuilder = new StringBuilder();
        descBuilder.Append(product.TenSanPham);
        if (product.LoaiSanPham != null && !string.IsNullOrWhiteSpace(product.LoaiSanPham.TenLoaiSanPham))
        {
            descBuilder.Append($" ({product.LoaiSanPham.TenLoaiSanPham})");
        }
        if (variant != null && !string.IsNullOrWhiteSpace(variant.MauSac)
            && !string.Equals(variant.MauSac.Trim(), "Mặc định", StringComparison.OrdinalIgnoreCase))
        {
            descBuilder.Append($", exact color: {variant.MauSac.Trim()}");
        }
        if (!string.IsNullOrWhiteSpace(product.ChatLieu))
        {
            descBuilder.Append($", fabric/material: {product.ChatLieu.Trim()}");
        }
        if (!string.IsNullOrWhiteSpace(product.FormDang))
        {
            descBuilder.Append($", fit/silhouette: {product.FormDang.Trim()}");
        }

        targetList.Add((slotTitle, descBuilder.ToString(), loaded));
    }

    private static string SelectAnglePhoto(Studio25DProductAngles angles, int angleDeg)
    {
        return angleDeg switch
        {
            45 or 315 => !string.IsNullOrWhiteSpace(angles.Quarter) ? angles.Quarter : angles.Front,
            90 or 270 => !string.IsNullOrWhiteSpace(angles.Side)
                ? angles.Side
                : (!string.IsNullOrWhiteSpace(angles.Quarter) ? angles.Quarter : angles.Front),
            180 => !string.IsNullOrWhiteSpace(angles.Back) ? angles.Back : angles.Front,
            _ => angles.Front
        };
    }

    private async Task<LoadedImageData?> LoadStudioModelImageAsync(
        string genderKey,
        int angleDeg,
        string webRoot,
        CancellationToken ct)
    {
        string[] candidateRelativePaths =
        [
            $"/images/studio-models/{genderKey}_{angleDeg}.webp",
            $"/images/studio-models/{genderKey}_{angleDeg}.png",
            $"/images/studio-models/{genderKey}_0.webp",
            $"/images/studio-models/{genderKey}_0.png",
            "/images/looks/style_nu.jpg"
        ];

        foreach (var rel in candidateRelativePaths)
        {
            var img = await LoadImageInputAsync(rel, webRoot, ct);
            if (img != null)
            {
                return img;
            }
        }

        return null;
    }

    private async Task<LoadedImageData?> LoadImageInputAsync(
        string rawInput,
        string webRoot,
        CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(rawInput))
        {
            return null;
        }

        string trimmed = rawInput.Trim();

        // 1. Chuỗi Data URL: data:image/jpeg;base64,...
        if (trimmed.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
        {
            int commaIdx = trimmed.IndexOf(',');
            if (commaIdx <= 0 || commaIdx >= trimmed.Length - 1) return null;

            string meta = trimmed[..commaIdx];
            string b64 = trimmed[(commaIdx + 1)..].Trim();
            string mime = "image/jpeg";

            int colonIdx = meta.IndexOf(':');
            int semiIdx = meta.IndexOf(';');
            if (colonIdx >= 0 && semiIdx > colonIdx)
            {
                mime = meta[(colonIdx + 1)..semiIdx].Trim();
            }

            if (mime.Contains("svg", StringComparison.OrdinalIgnoreCase))
            {
                return null;
            }

            if (!TryDecodeBase64(b64, out var dataUrlBytes) || dataUrlBytes == null) return null;
            if (string.IsNullOrWhiteSpace(mime) || mime == "application/octet-stream")
            {
                mime = DetectMimeTypeFromBytesOrPath(dataUrlBytes, string.Empty, null);
            }
            return new LoadedImageData(mime, b64);
        }

        // 2. URL từ xa http:// hoặc https://
        if (trimmed.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
            || trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                cts.CancelAfter(TimeSpan.FromSeconds(10));
                using var resp = await _httpClient.GetAsync(trimmed, cts.Token);
                if (!resp.IsSuccessStatusCode) return null;

                byte[] bytes = await resp.Content.ReadAsByteArrayAsync(cts.Token);
                if (bytes.Length < 64) return null;

                string? contentType = resp.Content.Headers.ContentType?.MediaType;
                if (contentType != null && contentType.Contains("svg", StringComparison.OrdinalIgnoreCase))
                {
                    return null;
                }

                string mime = DetectMimeTypeFromBytesOrPath(bytes, trimmed, contentType);
                return new LoadedImageData(mime, Convert.ToBase64String(bytes));
            }
            catch
            {
                return null;
            }
        }

        // 3. Đường dẫn tệp cục bộ dưới wwwroot (ví dụ: /images/products/abc.jpg?v=1)
        if (trimmed.StartsWith('/') || trimmed.Contains('/') || trimmed.Contains('\\'))
        {
            string cleanRel = trimmed;
            int qIdx = cleanRel.IndexOf('?');
            if (qIdx >= 0) cleanRel = cleanRel[..qIdx];
            int hashIdx = cleanRel.IndexOf('#');
            if (hashIdx >= 0) cleanRel = cleanRel[..hashIdx];

            cleanRel = cleanRel.TrimStart('/', '\\').Replace('/', Path.DirectorySeparatorChar);
            if (cleanRel.EndsWith(".svg", StringComparison.OrdinalIgnoreCase))
            {
                return null;
            }

            string fullWebRoot = Path.GetFullPath(webRoot);
            string fullCandidate = Path.GetFullPath(Path.Combine(fullWebRoot, cleanRel));
            if (!fullCandidate.StartsWith(fullWebRoot, StringComparison.OrdinalIgnoreCase))
            {
                return null;
            }

            if (!File.Exists(fullCandidate))
            {
                return null;
            }

            byte[] bytes = await File.ReadAllBytesAsync(fullCandidate, ct);
            if (bytes.Length < 64) return null;

            string mime = DetectMimeTypeFromBytesOrPath(bytes, fullCandidate, null);
            return new LoadedImageData(mime, Convert.ToBase64String(bytes));
        }

        // 4. Chuỗi Base64 thuần không có tiền tố data:
        if (trimmed.Length > 128 && TryDecodeBase64(trimmed, out byte[]? rawBytes) && rawBytes != null)
        {
            string mime = DetectMimeTypeFromBytesOrPath(rawBytes, string.Empty, null);
            return new LoadedImageData(mime, trimmed);
        }

        return null;
    }

    private static string BuildVirtualTryOnPrompt(
        bool isFemale,
        bool hasUserPhoto,
        int angleDeg,
        decimal heightCm,
        decimal weightKg,
        decimal chestCm,
        decimal waistCm,
        decimal hipCm,
        List<(string SlotTitle, string Description, LoadedImageData Image)> garments)
    {
        string angleDescription = angleDeg switch
        {
            45 => "45-degree front-right three-quarter view",
            90 => "90-degree right side profile view",
            180 => "180-degree full back view",
            270 => "270-degree left side profile view",
            315 => "315-degree front-left three-quarter view",
            _ => "0-degree straight front view"
        };

        string subjectDesc = hasUserPhoto
            ? "the exact person in Image #1 (customer's own uploaded photo)"
            : $"the {(isFemale ? "female" : "male")} fashion studio model in Image #1 standing on the minimalist cream circular studio podium";

        var sb = new StringBuilder();
        sb.AppendLine("TASK: High-precision Photorealistic Virtual Try-On for a luxury editorial fashion studio.");
        sb.AppendLine($"Image #1 is the TARGET PERSON ({subjectDesc}), captured at {angleDeg} degrees ({angleDescription}).");
        sb.AppendLine("The subsequent reference images are the EXACT GARMENTS / FOOTWEAR / ACCESSORIES to dress onto the target person:");
        for (int i = 0; i < garments.Count; i++)
        {
            sb.AppendLine($"- Reference Garment #{i + 1} [{garments[i].SlotTitle}]: {garments[i].Description}");
        }

        sb.AppendLine();
        sb.AppendLine("STRICT REQUIREMENTS:");
        sb.AppendLine($"1. IDENTITY & SCENE PRESERVATION: Preserve 100% of Image #1's target person — exact face, facial features, jawline, chin, expression, hairstyle, skin tone, hands, exact camera viewing angle ({angleDeg} degrees - {angleDescription}), standing pose, and the exact original background / studio circular podium and lighting.");
        sb.AppendLine("2. GARMENT-ONLY EXTRACTION FROM CATALOG MODEL PHOTOS: Some reference garment images (#2, #3, ...) may show ANOTHER catalog model wearing the clothing, or flat-lay studio product photos with inside collar tags. If a reference image contains another person/mannequin, extract ONLY the specified target garment/footwear/accessory from that reference image — completely IGNORE and NEVER copy the reference model's face, head, hair, skin, hands, pose, other clothing items, or background onto Image #1. Hide any flat-lay inside back-collar brand labels so the garment collar wraps naturally around Image #1's real neck below the chin.");
        sb.AppendLine($"3. BODY PROPORTION CALIBRATION: Subtly calibrate Image #1's body stature and torso/limb silhouette to naturally reflect {heightCm:0} cm height and {weightKg:0} kg weight (approx. chest {chestCm:0} cm, waist {waistCm:0} cm, hip {hipCm:0} cm) while keeping head proportions completely undistorted.");
        sb.AppendLine("4. TRUE WORN FIT & DRAPING: Dress Image #1 realistically so the clothes are genuinely WORN on their 3D body (never flat-pasted), replacing any base t-shirt/camisole/shorts/shoes cleanly without old base sleeves peeking out. Match 100% of each garment's true color shade, fabric weave texture, collar/neckline, sleeve and hem cut, buttons/zippers/logos, natural 3D cloth folds, gravity drape, and soft contact shadows.");
        sb.AppendLine("5. OUTPUT: Generate one crisp, full-body photorealistic image in the exact same portrait framing as Image #1, with zero text overlays, watermarks, double heads, or split-screen collages.");

        return sb.ToString();
    }

    private static bool TryExtractGeneratedImage(
        string responseJson,
        out byte[]? imageBytes,
        out string? mimeType)
    {
        imageBytes = null;
        mimeType = null;

        if (string.IsNullOrWhiteSpace(responseJson))
        {
            return false;
        }

        using var doc = JsonDocument.Parse(responseJson);
        var root = doc.RootElement;

        if (!root.TryGetProperty("candidates", out var candidates) || candidates.ValueKind != JsonValueKind.Array)
        {
            return false;
        }

        foreach (var candidate in candidates.EnumerateArray())
        {
            if (!candidate.TryGetProperty("content", out var content)) continue;
            if (!content.TryGetProperty("parts", out var parts) || parts.ValueKind != JsonValueKind.Array) continue;

            foreach (var part in parts.EnumerateArray())
            {
                if (!part.TryGetProperty("inlineData", out var inlineElem)
                    && !part.TryGetProperty("inline_data", out inlineElem))
                {
                    continue;
                }

                if (!inlineElem.TryGetProperty("data", out var dataElem) || dataElem.ValueKind != JsonValueKind.String)
                {
                    continue;
                }

                string? rawB64 = dataElem.GetString();
                if (string.IsNullOrWhiteSpace(rawB64)) continue;

                try
                {
                    byte[] decoded = Convert.FromBase64String(rawB64);
                    if (decoded.Length <= 128) continue;

                    string? detectedMime = null;
                    if (inlineElem.TryGetProperty("mimeType", out var mimeProp) && mimeProp.ValueKind == JsonValueKind.String)
                    {
                        detectedMime = mimeProp.GetString();
                    }
                    else if (inlineElem.TryGetProperty("mime_type", out var mimeSnakeProp) && mimeSnakeProp.ValueKind == JsonValueKind.String)
                    {
                        detectedMime = mimeSnakeProp.GetString();
                    }

                    imageBytes = decoded;
                    mimeType = detectedMime;
                    return true;
                }
                catch
                {
                    // Tiếp tục kiểm tra part kế tiếp nếu chuỗi base64 không hợp lệ
                }
            }
        }

        return false;
    }

    private static string ResolveImageExtension(byte[] bytes, string? mimeType)
    {
        // Ưu tiên nhận diện theo magic bytes thực tế của file ảnh
        if (bytes.Length >= 12
            && bytes[0] == (byte)'R' && bytes[1] == (byte)'I' && bytes[2] == (byte)'F' && bytes[3] == (byte)'F'
            && bytes[8] == (byte)'W' && bytes[9] == (byte)'E' && bytes[10] == (byte)'B' && bytes[11] == (byte)'P')
        {
            return "webp";
        }

        if (bytes.Length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
        {
            return "jpg";
        }

        if (bytes.Length >= 4 && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47)
        {
            return "png";
        }

        if (!string.IsNullOrWhiteSpace(mimeType))
        {
            if (mimeType.Contains("webp", StringComparison.OrdinalIgnoreCase)) return "webp";
            if (mimeType.Contains("jpeg", StringComparison.OrdinalIgnoreCase) || mimeType.Contains("jpg", StringComparison.OrdinalIgnoreCase)) return "jpg";
        }

        return "png";
    }

    private static string DetectMimeTypeFromBytesOrPath(byte[] bytes, string path, string? headerContentType)
    {
        if (bytes.Length >= 12
            && bytes[0] == (byte)'R' && bytes[1] == (byte)'I' && bytes[2] == (byte)'F' && bytes[3] == (byte)'F'
            && bytes[8] == (byte)'W' && bytes[9] == (byte)'E' && bytes[10] == (byte)'B' && bytes[11] == (byte)'P')
        {
            return "image/webp";
        }

        if (bytes.Length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
        {
            return "image/jpeg";
        }

        if (bytes.Length >= 4 && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47)
        {
            return "image/png";
        }

        if (!string.IsNullOrWhiteSpace(headerContentType) && headerContentType.StartsWith("image/", StringComparison.OrdinalIgnoreCase))
        {
            return headerContentType;
        }

        string ext = Path.GetExtension(path).ToLowerInvariant();
        return ext switch
        {
            ".webp" => "image/webp",
            ".png" => "image/png",
            ".gif" => "image/gif",
            _ => "image/jpeg"
        };
    }

    private static string ExtractConciseGeminiError(string modelName, int statusCode, string responseBody)
    {
        if (!string.IsNullOrWhiteSpace(responseBody))
        {
            try
            {
                using var doc = JsonDocument.Parse(responseBody);
                if (doc.RootElement.TryGetProperty("error", out var errObj)
                    && errObj.TryGetProperty("message", out var msgProp)
                    && msgProp.ValueKind == JsonValueKind.String)
                {
                    return $"{modelName} (HTTP {statusCode}): {msgProp.GetString()}";
                }
            }
            catch
            {
                // Ignore JSON parse errors on non-JSON error payloads
            }
        }

        string snippet = string.IsNullOrWhiteSpace(responseBody)
            ? "Empty error response"
            : (responseBody.Length > 200 ? responseBody[..200] + "..." : responseBody);
        return $"{modelName} (HTTP {statusCode}): {snippet}";
    }

    private static string BuildFriendlyFallbackReason(int statusCode, string rawError)
    {
        return statusCode switch
        {
            429 => "Hạn mức tạo ảnh Gemini AI (Quota) tạm chạm ngưỡng miễn phí — đang hiển thị bằng bộ dựng 2.5D Đa góc tức thì.",
            401 or 403 => "Khóa Gemini API chưa mở quyền xuất ảnh (Image Generation) — đang hiển thị bằng bộ dựng 2.5D Đa góc.",
            400 or 404 => "Model xuất ảnh Gemini chưa khả dụng cho khu vực/khóa hiện tại — đang hiển thị bằng bộ dựng 2.5D Đa góc.",
            503 => "Máy chủ tạo ảnh Gemini AI đang bận — đang hiển thị bằng bộ dựng 2.5D Đa góc tức thì.",
            _ => string.IsNullOrWhiteSpace(rawError)
                ? "Đang hiển thị bằng bộ dựng 2.5D Đa góc tức thì."
                : "Gemini Image chưa phản hồi ảnh — đang hiển thị bằng bộ dựng 2.5D Đa góc tức thì."
        };
    }

    private string GetSafeWebRootPath()
    {
        if (!string.IsNullOrWhiteSpace(_env.WebRootPath))
        {
            return _env.WebRootPath;
        }
        return Path.Combine(_env.ContentRootPath, "wwwroot");
    }

    private static string ComputeSha256Hex(string input)
    {
        byte[] hashBytes = SHA256.HashData(Encoding.UTF8.GetBytes(input));
        return Convert.ToHexString(hashBytes).ToLowerInvariant();
    }

    private static bool TryDecodeBase64(string base64, out byte[]? bytes)
    {
        bytes = null;
        if (string.IsNullOrWhiteSpace(base64)) return false;
        try
        {
            byte[] decoded = Convert.FromBase64String(base64);
            if (decoded.Length <= 64) return false;
            bytes = decoded;
            return true;
        }
        catch
        {
            return false;
        }
    }

    private sealed record LoadedImageData(string MimeType, string Base64Data);
}
