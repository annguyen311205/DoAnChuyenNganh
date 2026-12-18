using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using DoAnCoSo.Data;
using Microsoft.EntityFrameworkCore;

namespace DoAnCoSo.Services
{
    public class VtonRealtimeConfigStatus
    {
        public bool Success { get; set; } = true;
        public string ActiveMode { get; set; } = "mock"; // "decart" | "fal.ai" | "mock"
        public string Mode { get; set; } = "mock";
        public string Provider { get; set; } = "mock";
        public bool FalConfigured { get; set; }
        public bool DecartConfigured { get; set; }
        public bool DecartValid { get; set; }
        public bool IsMock { get; set; } = true;
        public string? RealtimeWsUrl { get; set; }
        public string TryOnEndpoint { get; set; } = "/api/Ai/TryOn";
        public string StaticTryOnEndpoint { get; set; } = "/api/Ai/StaticTryOn";
        public string VtonStaticEndpoint { get; set; } = "/api/Ai/VtonStatic";
        public string DecartKeyEndpoint { get; set; } = "/api/Ai/DecartKey";
        public string SessionEndpoint { get; set; } = "/api/Ai/VtonSession";
        public int MaxDurationSeconds { get; set; } = 60;
        public string AdminConfigPath { get; set; } = "/CauHinhs";
        public string[] SupportedConfigKeys { get; set; } = ["Fal_API_Key", "Vton_API_Key", "Decart_API_Key", "Vton_Provider"];
        public string Message { get; set; } = string.Empty;
    }

    public class VtonSessionCreateRequest
    {
        [JsonNumberHandling(JsonNumberHandling.AllowReadingFromString)]
        public int ProductId { get; set; }
        public string? PreferredMode { get; set; }
    }

    public class VtonSessionResponse
    {
        public bool Success { get; set; } = true;
        public string Mode { get; set; } = "mock"; // "decart", "fal.ai", "mock"
        public string Provider { get; set; } = "mock";
        public bool FalConfigured { get; set; }
        public bool DecartConfigured { get; set; }
        public bool DecartValid { get; set; }
        public int MaxDurationSeconds { get; set; } = 60;
        public string? ClientToken { get; set; }
        public string? WebRtcUrl { get; set; }
        public string Message { get; set; } = string.Empty;
    }

    public class VtonTryOnRequest
    {
        [JsonNumberHandling(JsonNumberHandling.AllowReadingFromString)]
        public int ProductId { get; set; }
        public string ProductName { get; set; } = string.Empty;
        public string? Name { get; set; }
        public string GarmentImageUrl { get; set; } = string.Empty;
        public string? ImageUrl { get; set; }
        public string? ProductImageUrl { get; set; }
        public string UserImageBase64 { get; set; } = string.Empty; // Ảnh chụp/frame từ camera khách hàng
        public string? HumanImageBase64 { get; set; }
        public string? FrameBase64 { get; set; }
        public string? ImageBase64 { get; set; }
        public string Category { get; set; } = "upper_body"; // upper_body, lower_body, dresses
        public string? ClothType { get; set; }
        public bool IsDemoMock { get; set; } = false;
    }

    public class DecartTokenResult
    {
        public bool Success { get; set; }
        public string Token { get; set; } = string.Empty;
        public bool IsUnauthorized { get; set; }
        public string ErrorMessage { get; set; } = string.Empty;
    }

    public class VtonTryOnResponse
    {
        public bool Success { get; set; }
        public string? ResultImageUrl { get; set; }
        public string? ImageUrl { get; set; }
        public string Provider { get; set; } = "mock";
        public string Mode { get; set; } = "mock";
        public string? Model { get; set; }
        public string? Message { get; set; }
        public double ProcessingTimeSeconds { get; set; }
        public bool IsMockResult { get; set; }
        public bool FalConfigured { get; set; }
    }

    /// <summary>
    /// Dịch vụ xử lý tính năng Virtual Try-On (Thử đồ ảo AI qua Camera trực tiếp và ảnh chụp khung hình):
    /// - Mode A: Decart AI WebRTC Realtime Stream (Lucy V-TON qua ephemeral client token).
    /// - Mode B: Fal.ai Real-Time Camera VTON (fal-ai/cat-vton + fallback idm-vton & fashn/tryon/v1.5, tự động mã hóa Base64 ảnh nội bộ từ wwwroot).
    /// - Mode C: Smart Demo Mock dự phòng an toàn khi chưa cấu hình API Key.
    /// </summary>
    public class VtonService
    {
        public const string FalRealtimeWebSocketUrl = "wss://api.fal.ai/decart/lucy2-vton/realtime";
        private const string DecartTokensEndpoint = "https://api.decart.ai/v1/client/tokens";

        private static readonly ConcurrentDictionary<string, (bool IsValid, bool IsUnauthorized, string ErrorMessage, DateTime CheckedAtUtc)> DecartKeyValidationCache
            = new(StringComparer.Ordinal);

        private readonly HttpClient _httpClient;
        private readonly ApplicationDbContext _context;
        private readonly StorefrontCacheService _cache;
        private readonly IWebHostEnvironment _env;
        private readonly IConfiguration _configuration;
        private readonly ILogger<VtonService> _logger;

        public VtonService(
            HttpClient httpClient,
            ApplicationDbContext context,
            StorefrontCacheService cache,
            IWebHostEnvironment env,
            IConfiguration configuration,
            ILogger<VtonService> logger)
        {
            _httpClient = httpClient;
            _context = context;
            _cache = cache;
            _env = env;
            _configuration = configuration;
            _logger = logger;
        }

        private static string CleanApiKey(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw))
            {
                return string.Empty;
            }

            var val = raw.Trim();
            if ((val.StartsWith('"') && val.EndsWith('"')) || (val.StartsWith('\'') && val.EndsWith('\'')))
            {
                if (val.Length > 2)
                {
                    val = val[1..^1].Trim();
                }
            }

            if (val.StartsWith("Key ", StringComparison.OrdinalIgnoreCase))
            {
                val = val[4..].Trim();
            }
            else if (val.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            {
                val = val[7..].Trim();
            }

            return val;
        }

        /// <summary>
        /// Nhận diện định dạng khóa Fal.ai (key_id:key_secret hoặc fal_...) để phân biệt với khóa Decart (dct_...).
        /// </summary>
        public static bool IsLikelyFalApiKey(string? key)
        {
            var cleaned = CleanApiKey(key);
            if (string.IsNullOrWhiteSpace(cleaned))
            {
                return false;
            }

            if (cleaned.StartsWith("dct_", StringComparison.OrdinalIgnoreCase)
                || cleaned.StartsWith("ek_", StringComparison.OrdinalIgnoreCase)
                || cleaned.StartsWith("AIza", StringComparison.Ordinal)
                || cleaned.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                || cleaned.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            if (cleaned.StartsWith("fal_", StringComparison.OrdinalIgnoreCase)
                || cleaned.StartsWith("fal-", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }

            int colonIdx = cleaned.IndexOf(':');
            if (colonIdx >= 8 && cleaned.Length - colonIdx - 1 >= 8 && !cleaned.Contains(' '))
            {
                return true;
            }

            return false;
        }

        /// <summary>
        /// Lấy giá trị Decart_API_Key lưu trong CauHinhHeThongs (hoặc biến môi trường DECART_API_KEY).
        /// </summary>
        public async Task<string> GetStoredDecartApiKeyAsync()
        {
            var configs = await _cache.GetConfigsAsync();
            if (configs.TryGetValue("Decart_API_Key", out var val))
            {
                var cleaned = CleanApiKey(val);
                if (!string.IsNullOrEmpty(cleaned))
                {
                    return cleaned;
                }
            }

            var fromConfig = CleanApiKey(_configuration["Decart_API_Key"] ?? _configuration["Decart:ApiKey"]);
            if (!string.IsNullOrEmpty(fromConfig))
            {
                return fromConfig;
            }

            return CleanApiKey(Environment.GetEnvironmentVariable("DECART_API_KEY"));
        }

        /// <summary>
        /// Lấy khóa Decart thực tế (loại trừ trường hợp Admin dán khóa Fal.ai dạng id:secret vào ô Decart_API_Key).
        /// </summary>
        public async Task<string> GetEffectiveDecartApiKeyAsync()
        {
            var raw = await GetStoredDecartApiKeyAsync();
            if (string.IsNullOrEmpty(raw) || IsLikelyFalApiKey(raw))
            {
                return string.Empty;
            }

            return raw;
        }

        /// <summary>
        /// Lấy khóa Fal.ai từ CauHinhHeThongs (Fal_API_Key / Vton_API_Key / FAL_KEY, hoặc tự nhận diện nếu Admin nhập key id:secret vào ô VTON),
        /// kết hợp fallback IConfiguration và biến môi trường FAL_KEY / FAL_API_KEY / VTON_API_KEY.
        /// </summary>
        public async Task<string> GetFalApiKeyAsync()
        {
            var configs = await _cache.GetConfigsAsync();

            string[] dbKeys = ["Fal_API_Key", "Vton_API_Key", "FAL_KEY", "FAL_API_KEY"];
            foreach (var k in dbKeys)
            {
                if (configs.TryGetValue(k, out var rawVal))
                {
                    var cleaned = CleanApiKey(rawVal);
                    if (!string.IsNullOrEmpty(cleaned))
                    {
                        return cleaned;
                    }
                }
            }

            // Hỗ trợ trường hợp Admin dán khóa Fal.ai (id:secret) trực tiếp vào ô khóa phòng thử đồ ảo trong trang Cấu hình API Keys
            if (configs.TryGetValue("Decart_API_Key", out var decartBoxVal) && IsLikelyFalApiKey(decartBoxVal))
            {
                return CleanApiKey(decartBoxVal);
            }

            string?[] configCandidates =
            [
                _configuration["Fal_API_Key"],
                _configuration["Vton_API_Key"],
                _configuration["Fal:ApiKey"],
                _configuration["FAL_KEY"],
                _configuration["FAL_API_KEY"]
            ];

            foreach (var candidate in configCandidates)
            {
                var cleaned = CleanApiKey(candidate);
                if (!string.IsNullOrEmpty(cleaned))
                {
                    return cleaned;
                }
            }

            string[] envKeys = ["FAL_KEY", "FAL_API_KEY", "VTON_API_KEY"];
            foreach (var envKey in envKeys)
            {
                var cleaned = CleanApiKey(Environment.GetEnvironmentVariable(envKey));
                if (!string.IsNullOrEmpty(cleaned))
                {
                    return cleaned;
                }
            }

            return string.Empty;
        }

        /// <summary>
        /// Bí danh tương thích ngược lấy khóa Fal.ai / VTON API Key.
        /// </summary>
        public Task<string> GetVtonApiKeyAsync() => GetFalApiKeyAsync();

        private async Task<string> GetConfiguredProviderSettingAsync()
        {
            var configs = await _cache.GetConfigsAsync();
            if (configs.TryGetValue("Vton_Provider", out var val) && !string.IsNullOrWhiteSpace(val))
            {
                return NormalizeProviderName(val);
            }

            var fromConfig = _configuration["Vton_Provider"] ?? Environment.GetEnvironmentVariable("VTON_PROVIDER");
            if (!string.IsNullOrWhiteSpace(fromConfig))
            {
                return NormalizeProviderName(fromConfig);
            }

            return string.Empty;
        }

        private static string NormalizeProviderName(string? raw)
        {
            var v = (raw ?? string.Empty).Trim().ToLowerInvariant();
            return v switch
            {
                "fal" or "fal.ai" or "fal-ai" or "cat-vton" => "fal.ai",
                "decart" or "decart.ai" or "lucy" => "decart",
                "mock" or "demo" => "mock",
                _ => string.Empty
            };
        }

        public async Task<string> GetVtonProviderAsync()
        {
            var explicitProvider = await GetConfiguredProviderSettingAsync();
            var falKey = await GetFalApiKeyAsync();
            var decartKey = await GetEffectiveDecartApiKeyAsync();

            bool hasFal = !string.IsNullOrWhiteSpace(falKey);
            bool hasDecart = !string.IsNullOrWhiteSpace(decartKey);

            if (explicitProvider == "fal.ai" && hasFal)
            {
                return "fal.ai";
            }

            if (explicitProvider == "decart" && hasDecart)
            {
                return "decart";
            }

            if (explicitProvider == "mock" && !hasFal && !hasDecart)
            {
                return "mock";
            }

            if (hasDecart)
            {
                return "decart";
            }

            if (hasFal)
            {
                return "fal.ai";
            }

            return "mock";
        }

        private static string HashKeyForCache(string key)
        {
            var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(key));
            return Convert.ToHexString(bytes);
        }

        /// <summary>
        /// Đổi Decart API Key (dct_...) lấy ephemeral client token từ Decart để xác thực và bảo mật key phía server.
        /// </summary>
        public async Task<DecartTokenResult> MintDecartClientTokenAsync(string apiKey, CancellationToken cancellationToken = default)
        {
            var trimmedKey = CleanApiKey(apiKey);
            if (string.IsNullOrWhiteSpace(trimmedKey))
            {
                return new DecartTokenResult
                {
                    Success = false,
                    IsUnauthorized = true,
                    ErrorMessage = "Decart API Key đang trống."
                };
            }

            if (IsLikelyFalApiKey(trimmedKey))
            {
                return new DecartTokenResult
                {
                    Success = false,
                    IsUnauthorized = true,
                    ErrorMessage = "Khóa này có định dạng Fal.ai (key_id:key_secret). Hãy lưu cấu hình để hệ thống chạy chế độ Fal.ai Real-Time Camera VTON, hoặc nhập khóa Decart bắt đầu bằng dct_..."
                };
            }

            var cacheHash = HashKeyForCache(trimmedKey);

            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                cts.CancelAfter(TimeSpan.FromSeconds(10));

                using var req = new HttpRequestMessage(HttpMethod.Post, DecartTokensEndpoint)
                {
                    Content = new StringContent("{}", Encoding.UTF8, "application/json")
                };
                req.Headers.Add("X-API-KEY", trimmedKey);

                using var resp = await _httpClient.SendAsync(req, cts.Token);
                var body = await resp.Content.ReadAsStringAsync(cts.Token);

                if (resp.IsSuccessStatusCode)
                {
                    using var doc = JsonDocument.Parse(body);
                    if (doc.RootElement.TryGetProperty("apiKey", out var tokenProp))
                    {
                        var token = tokenProp.GetString()?.Trim() ?? string.Empty;
                        if (!string.IsNullOrEmpty(token))
                        {
                            DecartKeyValidationCache[cacheHash] = (true, false, string.Empty, DateTime.UtcNow);
                            return new DecartTokenResult
                            {
                                Success = true,
                                Token = token
                            };
                        }
                    }
                }

                if ((int)resp.StatusCode == 401 || (int)resp.StatusCode == 403)
                {
                    var errMsg = "Decart API Key không hợp lệ hoặc đã hết hạn (HTTP " + (int)resp.StatusCode + ").";
                    DecartKeyValidationCache[cacheHash] = (false, true, errMsg, DateTime.UtcNow);
                    return new DecartTokenResult
                    {
                        Success = false,
                        IsUnauthorized = true,
                        ErrorMessage = errMsg
                    };
                }

                var genericErr = $"Decart phản hồi HTTP {(int)resp.StatusCode}: {body}";
                DecartKeyValidationCache[cacheHash] = (false, false, genericErr, DateTime.UtcNow);
                return new DecartTokenResult
                {
                    Success = false,
                    ErrorMessage = genericErr
                };
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Không thể kết nối tới Decart token endpoint.");
                return new DecartTokenResult
                {
                    Success = false,
                    ErrorMessage = "Không thể kết nối tới máy chủ Decart: " + ex.Message
                };
            }
        }

        private async Task<(bool IsValid, string ErrorMessage)> CheckDecartKeyValidityQuickAsync(string decartKey, CancellationToken cancellationToken)
        {
            if (string.IsNullOrWhiteSpace(decartKey))
            {
                return (false, string.Empty);
            }

            if (!decartKey.StartsWith("dct_", StringComparison.OrdinalIgnoreCase))
            {
                return (true, string.Empty);
            }

            var cacheHash = HashKeyForCache(decartKey);
            if (DecartKeyValidationCache.TryGetValue(cacheHash, out var cached)
                && (DateTime.UtcNow - cached.CheckedAtUtc) < TimeSpan.FromSeconds(60))
            {
                return (cached.IsValid, cached.ErrorMessage);
            }

            using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            cts.CancelAfter(TimeSpan.FromSeconds(4));
            var mintResult = await MintDecartClientTokenAsync(decartKey, cts.Token);
            return (mintResult.Success, mintResult.ErrorMessage);
        }

        /// <summary>
        /// Trả về trạng thái cấu hình thời gian thực cho virtual-tryon.js:
        /// - Mode A ("decart"): Decart_API_Key hợp lệ -> WebRTC Realtime Stream.
        /// - Mode B ("fal.ai"): Fal_API_Key / Vton_API_Key đã cấu hình -> Fal.ai Real-Time Camera Frame Stream (/api/Ai/TryOn).
        /// - Mode C ("mock"): Smart Demo Mock khi chưa cấu hình khóa nào.
        /// </summary>
        public async Task<VtonRealtimeConfigStatus> GetRealtimeConfigStatusAsync(CancellationToken cancellationToken = default)
        {
            var falKey = await GetFalApiKeyAsync();
            var decartKey = await GetEffectiveDecartApiKeyAsync();
            var explicitProvider = await GetConfiguredProviderSettingAsync();

            bool falConfigured = !string.IsNullOrWhiteSpace(falKey);
            bool decartConfigured = !string.IsNullOrWhiteSpace(decartKey);
            bool decartValid = false;
            string decartError = string.Empty;

            // Nếu Admin chỉ định rõ Vton_Provider = "fal.ai" và có Fal key thì ưu tiên thẳng Mode B (Fal.ai) mà không cần đợi kiểm tra Decart
            if (explicitProvider == "fal.ai" && falConfigured)
            {
                return new VtonRealtimeConfigStatus
                {
                    Success = true,
                    ActiveMode = "fal.ai",
                    Mode = "fal.ai",
                    Provider = "fal.ai",
                    FalConfigured = true,
                    DecartConfigured = decartConfigured,
                    DecartValid = false,
                    IsMock = false,
                    RealtimeWsUrl = FalRealtimeWebSocketUrl,
                    MaxDurationSeconds = 60,
                    Message = "Phòng thử đồ Camera thời gian thực đang chạy qua Fal.ai (CatVTON Live Camera)."
                };
            }

            if (decartConfigured)
            {
                (decartValid, decartError) = await CheckDecartKeyValidityQuickAsync(decartKey, cancellationToken);
            }

            if (decartValid)
            {
                return new VtonRealtimeConfigStatus
                {
                    Success = true,
                    ActiveMode = "decart",
                    Mode = "decart",
                    Provider = "decart",
                    FalConfigured = falConfigured,
                    DecartConfigured = true,
                    DecartValid = true,
                    IsMock = false,
                    RealtimeWsUrl = falConfigured ? FalRealtimeWebSocketUrl : null,
                    MaxDurationSeconds = 60,
                    Message = falConfigured
                        ? "Decart WebRTC Realtime Stream đã sẵn sàng (có Fal.ai CatVTON dự phòng tự động)."
                        : "Decart WebRTC Realtime Stream (30 FPS) đã sẵn sàng."
                };
            }

            if (falConfigured)
            {
                return new VtonRealtimeConfigStatus
                {
                    Success = true,
                    ActiveMode = "fal.ai",
                    Mode = "fal.ai",
                    Provider = "fal.ai",
                    FalConfigured = true,
                    DecartConfigured = decartConfigured,
                    DecartValid = false,
                    IsMock = false,
                    RealtimeWsUrl = FalRealtimeWebSocketUrl,
                    MaxDurationSeconds = 60,
                    Message = decartConfigured
                        ? "Khóa Decart hiện đã hết hạn/lỗi — hệ thống đã tự động chuyển sang Fal.ai Real-Time Camera VTON."
                        : "Phòng thử đồ Camera thời gian thực đang chạy qua Fal.ai (CatVTON Live Camera)."
                };
            }

            string mockNotice = decartConfigured && !string.IsNullOrWhiteSpace(decartError)
                ? $"Decart_API_Key không hợp lệ hoặc đã hết hạn ({decartError}). Vui lòng cập nhật Fal_API_Key hoặc Decart_API_Key tại Admin > Cấu hình API Keys (/CauHinhs)."
                : "Chưa cấu hình khóa AI thử đồ trực tiếp. Vui lòng nhập Fal_API_Key hoặc Decart_API_Key tại Admin > Cấu hình API Keys (/CauHinhs). Hệ thống đang ở Chế độ Mô phỏng Thông minh (Smart Demo Mock).";

            return new VtonRealtimeConfigStatus
            {
                Success = true,
                ActiveMode = "mock",
                Mode = "mock",
                Provider = "mock",
                FalConfigured = false,
                DecartConfigured = decartConfigured,
                DecartValid = false,
                IsMock = true,
                RealtimeWsUrl = null,
                MaxDurationSeconds = 60,
                Message = mockNotice
            };
        }

        /// <summary>
        /// Khởi tạo phiên thử đồ thời gian thực (Live Camera V-TON session) hỗ trợ "fal.ai" / "fal", "decart", và "mock".
        /// </summary>
        public async Task<VtonSessionResponse> CreateLiveSessionAsync(
            int productId,
            string? preferredMode = null,
            CancellationToken cancellationToken = default)
        {
            var falKey = await GetFalApiKeyAsync();
            var decartKey = await GetEffectiveDecartApiKeyAsync();
            var explicitProvider = NormalizeProviderName(preferredMode);
            if (string.IsNullOrEmpty(explicitProvider))
            {
                explicitProvider = await GetConfiguredProviderSettingAsync();
            }

            bool falConfigured = !string.IsNullOrWhiteSpace(falKey);
            bool decartConfigured = !string.IsNullOrWhiteSpace(decartKey);

            // 1. Ưu tiên Fal.ai nếu được chỉ định rõ "fal.ai" / "fal"
            if (explicitProvider == "fal.ai" && falConfigured)
            {
                return new VtonSessionResponse
                {
                    Success = true,
                    Mode = "fal.ai",
                    Provider = "fal.ai",
                    FalConfigured = true,
                    DecartConfigured = decartConfigured,
                    DecartValid = false,
                    MaxDurationSeconds = 60,
                    ClientToken = "ephemeral_" + Guid.NewGuid().ToString("N"),
                    WebRtcUrl = FalRealtimeWebSocketUrl,
                    Message = "Đã khởi tạo phiên Live Camera V-TON qua Fal.ai."
                };
            }

            // 2. Nếu có Decart_API_Key (Mode A) -> cấp ephemeral client token; nếu lỗi thì tự động failover sang Fal.ai (Mode B)
            if (decartConfigured && explicitProvider != "mock")
            {
                if (decartKey.StartsWith("dct_", StringComparison.OrdinalIgnoreCase))
                {
                    var mintResult = await MintDecartClientTokenAsync(decartKey, cancellationToken);
                    if (mintResult.Success)
                    {
                        return new VtonSessionResponse
                        {
                            Success = true,
                            Mode = "decart",
                            Provider = "decart",
                            FalConfigured = falConfigured,
                            DecartConfigured = true,
                            DecartValid = true,
                            MaxDurationSeconds = 60,
                            ClientToken = mintResult.Token,
                            WebRtcUrl = DecartTokensEndpoint,
                            Message = "Đã khởi tạo phiên Live V-TON thời gian thực qua Decart WebRTC."
                        };
                    }

                    if (falConfigured)
                    {
                        return new VtonSessionResponse
                        {
                            Success = true,
                            Mode = "fal.ai",
                            Provider = "fal.ai",
                            FalConfigured = true,
                            DecartConfigured = true,
                            DecartValid = false,
                            MaxDurationSeconds = 60,
                            ClientToken = "ephemeral_" + Guid.NewGuid().ToString("N"),
                            WebRtcUrl = FalRealtimeWebSocketUrl,
                            Message = "Khóa Decart hết hạn — đã tự động chuyển sang Fal.ai Live Camera V-TON."
                        };
                    }
                }
                else
                {
                    return new VtonSessionResponse
                    {
                        Success = true,
                        Mode = "decart",
                        Provider = "decart",
                        FalConfigured = falConfigured,
                        DecartConfigured = true,
                        DecartValid = true,
                        MaxDurationSeconds = 60,
                        ClientToken = decartKey,
                        WebRtcUrl = DecartTokensEndpoint,
                        Message = "Đã khởi tạo phiên Live V-TON thời gian thực qua Decart WebRTC."
                    };
                }
            }

            // 3. Mode B: Fal.ai Live Camera V-TON
            if (falConfigured && explicitProvider != "mock")
            {
                return new VtonSessionResponse
                {
                    Success = true,
                    Mode = "fal.ai",
                    Provider = "fal.ai",
                    FalConfigured = true,
                    DecartConfigured = decartConfigured,
                    DecartValid = false,
                    MaxDurationSeconds = 60,
                    ClientToken = "ephemeral_" + Guid.NewGuid().ToString("N"),
                    WebRtcUrl = FalRealtimeWebSocketUrl,
                    Message = "Đã khởi tạo phiên Live Camera V-TON qua Fal.ai."
                };
            }

            // 4. Mode C: Smart Demo Mock
            return new VtonSessionResponse
            {
                Success = true,
                Mode = "mock",
                Provider = "mock",
                FalConfigured = falConfigured,
                DecartConfigured = decartConfigured,
                DecartValid = false,
                MaxDurationSeconds = 60,
                ClientToken = null,
                WebRtcUrl = null,
                Message = "Chưa cấu hình Fal_API_Key hoặc Decart_API_Key tại Admin > Cấu hình API Keys (/CauHinhs). Hệ thống đang ở Chế độ Mô phỏng Thông minh (Smart Demo Mock)."
            };
        }

        /// <summary>
        /// Xử lý thử đồ từ khung hình Camera trực tiếp hoặc ảnh tải lên qua Fal.ai API:
        /// Chuỗi model: fal-ai/cat-vton -> fal-ai/idm-vton -> fal-ai/fashn/tryon/v1.5.
        /// Tự động chuyển đổi mọi ảnh sản phẩm nội bộ (/images/..., /uploads/..., http://127.0.0.1:.../images/...) trong wwwroot sang data URI Base64.
        /// </summary>
        public async Task<VtonTryOnResponse> ProcessStaticTryOnAsync(
            VtonTryOnRequest request,
            CancellationToken cancellationToken = default)
        {
            var startTime = DateTime.UtcNow;

            var rawHumanInput = FirstNonEmpty(
                request.UserImageBase64,
                request.HumanImageBase64,
                request.FrameBase64,
                request.ImageBase64);

            var rawGarmentUrl = FirstNonEmpty(
                request.GarmentImageUrl,
                request.ImageUrl,
                request.ProductImageUrl);

            var productName = FirstNonEmpty(request.ProductName, request.Name);
            string? dbCategoryName = null;

            if (request.ProductId > 0 && (string.IsNullOrWhiteSpace(rawGarmentUrl) || string.IsNullOrWhiteSpace(productName)))
            {
                var dbProd = await _context.SanPhams
                    .AsNoTracking()
                    .Where(p => p.MaSanPham == request.ProductId)
                    .Select(p => new
                    {
                        p.TenSanPham,
                        p.HinhAnh,
                        CategoryName = p.LoaiSanPham != null ? p.LoaiSanPham.TenLoaiSanPham : null
                    })
                    .FirstOrDefaultAsync(cancellationToken);

                if (dbProd != null)
                {
                    if (string.IsNullOrWhiteSpace(rawGarmentUrl) && !string.IsNullOrWhiteSpace(dbProd.HinhAnh))
                    {
                        rawGarmentUrl = dbProd.HinhAnh;
                    }

                    if (string.IsNullOrWhiteSpace(productName) && !string.IsNullOrWhiteSpace(dbProd.TenSanPham))
                    {
                        productName = dbProd.TenSanPham;
                    }

                    dbCategoryName = dbProd.CategoryName;
                }
            }
            else if (request.ProductId > 0)
            {
                dbCategoryName = await _context.SanPhams
                    .AsNoTracking()
                    .Where(p => p.MaSanPham == request.ProductId)
                    .Select(p => p.LoaiSanPham != null ? p.LoaiSanPham.TenLoaiSanPham : null)
                    .FirstOrDefaultAsync(cancellationToken);
            }

            string normalizedHumanImage = await NormalizeHumanImageForFalAsync(rawHumanInput, cancellationToken);
            string fallbackPreview = !string.IsNullOrWhiteSpace(normalizedHumanImage)
                ? normalizedHumanImage
                : rawGarmentUrl;

            var falApiKey = await GetFalApiKeyAsync();
            bool falConfigured = !string.IsNullOrWhiteSpace(falApiKey);

            // Chế độ Smart Demo Mock khi người dùng chủ động yêu cầu demo hoặc chưa thiết lập Fal_API_Key / Vton_API_Key
            if (request.IsDemoMock || !falConfigured)
            {
                await Task.Delay(350, cancellationToken);
                var elapsedMock = Math.Round((DateTime.UtcNow - startTime).TotalSeconds, 2);
                var msg = request.IsDemoMock
                    ? "Thử đồ thành công (Chế độ Mô phỏng Thông minh)."
                    : "Chưa cấu hình Fal_API_Key / Vton_API_Key. Vui lòng nhập khóa tại Admin > Cấu hình API Keys (/CauHinhs) để kích hoạt AI mặc đồ thật qua Camera.";

                return new VtonTryOnResponse
                {
                    Success = true,
                    ResultImageUrl = fallbackPreview,
                    ImageUrl = fallbackPreview,
                    Provider = "mock",
                    Mode = "mock",
                    Model = "smart-demo-mock",
                    IsMockResult = true,
                    FalConfigured = falConfigured,
                    ProcessingTimeSeconds = elapsedMock,
                    Message = msg
                };
            }

            if (string.IsNullOrWhiteSpace(normalizedHumanImage))
            {
                return new VtonTryOnResponse
                {
                    Success = false,
                    ResultImageUrl = null,
                    ImageUrl = null,
                    Provider = "fal.ai",
                    Mode = "fal.ai",
                    IsMockResult = false,
                    FalConfigured = true,
                    ProcessingTimeSeconds = Math.Round((DateTime.UtcNow - startTime).TotalSeconds, 2),
                    Message = "Chưa nhận được khung hình từ Camera hoặc ảnh người thử. Vui lòng bật Camera trước khi thử đồ."
                };
            }

            string resolvedGarmentInput = await ResolveGarmentImageForFalAsync(rawGarmentUrl, request.ProductId, forceExternalDownloadAsBase64: false, cancellationToken);
            if (string.IsNullOrWhiteSpace(resolvedGarmentInput))
            {
                return new VtonTryOnResponse
                {
                    Success = false,
                    ResultImageUrl = fallbackPreview,
                    ImageUrl = fallbackPreview,
                    Provider = "fal.ai",
                    Mode = "fal.ai",
                    IsMockResult = true,
                    FalConfigured = true,
                    ProcessingTimeSeconds = Math.Round((DateTime.UtcNow - startTime).TotalSeconds, 2),
                    Message = "Không tìm thấy hình ảnh trang phục hợp lệ để gửi tới Fal.ai."
                };
            }

            var (catVtonClothType, idmCategory, fashnCategory) = ResolveGarmentCategories(
                request.ClothType,
                request.Category,
                productName,
                dbCategoryName);

            string garmentDescription = string.IsNullOrWhiteSpace(productName)
                ? "premium fashion garment"
                : productName.Trim();

            var endpoints = new (string Slug, string Url, Func<string, object> BuildPayload)[]
            {
                (
                    "fal-ai/cat-vton",
                    "https://fal.run/fal-ai/cat-vton",
                    garmentImg => new
                    {
                        human_image_url = normalizedHumanImage,
                        garment_image_url = garmentImg,
                        cloth_type = catVtonClothType
                    }
                ),
                (
                    "fal-ai/idm-vton",
                    "https://fal.run/fal-ai/idm-vton",
                    garmentImg => new
                    {
                        human_image_url = normalizedHumanImage,
                        garment_image_url = garmentImg,
                        description = garmentDescription,
                        category = idmCategory
                    }
                ),
                (
                    "fal-ai/fashn/tryon/v1.5",
                    "https://fal.run/fal-ai/fashn/tryon/v1.5",
                    garmentImg => new
                    {
                        model_image = normalizedHumanImage,
                        garment_image = garmentImg,
                        category = fashnCategory
                    }
                )
            };

            string currentGarmentForFal = resolvedGarmentInput;
            bool convertedExternalToBase64 = currentGarmentForFal.StartsWith("data:", StringComparison.OrdinalIgnoreCase);
            string lastFailureReason = "Không nhận được ảnh kết quả từ Fal.ai.";

            foreach (var (slug, url, buildPayload) in endpoints)
            {
                var attempt = await CallFalEndpointAsync(
                    slug,
                    url,
                    falApiKey,
                    buildPayload(currentGarmentForFal),
                    cancellationToken);

                // Nếu ảnh sản phẩm là URL https:// ngoài mà Fal không tải được (422), tự động tải về server & đổi sang Base64 rồi thử lại ngay
                if (!attempt.Success
                    && !attempt.StopChain
                    && attempt.StatusCode == 422
                    && !convertedExternalToBase64)
                {
                    var base64External = await ResolveGarmentImageForFalAsync(rawGarmentUrl, request.ProductId, forceExternalDownloadAsBase64: true, cancellationToken);
                    if (!string.IsNullOrWhiteSpace(base64External) && base64External.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
                    {
                        currentGarmentForFal = base64External;
                        convertedExternalToBase64 = true;
                        attempt = await CallFalEndpointAsync(
                            slug,
                            url,
                            falApiKey,
                            buildPayload(currentGarmentForFal),
                            cancellationToken);
                    }
                }

                if (attempt.Success && !string.IsNullOrWhiteSpace(attempt.ResultUrl))
                {
                    return new VtonTryOnResponse
                    {
                        Success = true,
                        ResultImageUrl = attempt.ResultUrl,
                        ImageUrl = attempt.ResultUrl,
                        Provider = "fal.ai",
                        Mode = "fal.ai",
                        Model = slug,
                        IsMockResult = false,
                        FalConfigured = true,
                        ProcessingTimeSeconds = Math.Round((DateTime.UtcNow - startTime).TotalSeconds, 2),
                        Message = $"Thử đồ AI thời gian thực thành công ({slug})."
                    };
                }

                lastFailureReason = attempt.ErrorReason;
                if (attempt.StopChain)
                {
                    break;
                }
            }

            return new VtonTryOnResponse
            {
                Success = true,
                ResultImageUrl = fallbackPreview,
                ImageUrl = fallbackPreview,
                Provider = "fal.ai",
                Mode = "mock",
                Model = "fallback-preview",
                IsMockResult = true,
                FalConfigured = true,
                ProcessingTimeSeconds = Math.Round((DateTime.UtcNow - startTime).TotalSeconds, 2),
                Message = lastFailureReason
            };
        }

        private async Task<(bool Success, string? ResultUrl, int StatusCode, bool StopChain, string ErrorReason)> CallFalEndpointAsync(
            string slug,
            string endpointUrl,
            string apiKey,
            object payload,
            CancellationToken cancellationToken)
        {
            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                cts.CancelAfter(TimeSpan.FromSeconds(75));

                using var httpRequest = new HttpRequestMessage(HttpMethod.Post, endpointUrl)
                {
                    Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json")
                };
                httpRequest.Headers.TryAddWithoutValidation("Authorization", $"Key {apiKey}");
                httpRequest.Headers.TryAddWithoutValidation("Accept", "application/json");

                using var response = await _httpClient.SendAsync(httpRequest, cts.Token);
                int statusCode = (int)response.StatusCode;
                var jsonStr = await response.Content.ReadAsStringAsync(cts.Token);

                if (response.IsSuccessStatusCode)
                {
                    var extractedUrl = ExtractFalImageUrl(jsonStr);
                    if (!string.IsNullOrWhiteSpace(extractedUrl))
                    {
                        return (true, extractedUrl, statusCode, false, string.Empty);
                    }

                    _logger.LogWarning("Fal.ai ({Slug}) trả về HTTP 200 nhưng không tìm thấy trường image.url: {Body}", slug, TruncateForLog(jsonStr));
                    return (false, null, statusCode, false, $"Fal.ai ({slug}) không trả về URL hình ảnh hợp lệ.");
                }

                if (statusCode == 401 || statusCode == 403)
                {
                    _logger.LogWarning("Fal.ai ({Slug}) từ chối xác thực/hạn mức HTTP {Status}: {Body}", slug, statusCode, TruncateForLog(jsonStr));
                    return (
                        false,
                        null,
                        statusCode,
                        true,
                        $"Khóa Fal.ai không hợp lệ hoặc đã hết hạn mức (HTTP {statusCode}). Vui lòng kiểm tra lại Fal_API_Key trong Admin > Cấu hình API Keys."
                    );
                }

                _logger.LogWarning("Fal.ai ({Slug}) phản hồi HTTP {Status}: {Body}", slug, statusCode, TruncateForLog(jsonStr));
                return (
                    false,
                    null,
                    statusCode,
                    false,
                    $"Máy chủ Fal.ai ({slug}) phản hồi HTTP {statusCode}."
                );
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                _logger.LogWarning("Hết thời gian chờ khi gọi Fal.ai ({Slug}).", slug);
                return (false, null, 408, false, $"Hết thời gian chờ phản hồi từ Fal.ai ({slug}).");
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Lỗi kết nối khi gọi Fal.ai ({Slug}).", slug);
                return (false, null, 0, false, $"Lỗi kết nối tới Fal.ai ({slug}): {ex.Message}");
            }
        }

        private static string? ExtractFalImageUrl(string jsonStr)
        {
            if (string.IsNullOrWhiteSpace(jsonStr))
            {
                return null;
            }

            try
            {
                using var doc = JsonDocument.Parse(jsonStr);
                return ExtractImageUrlFromElement(doc.RootElement);
            }
            catch
            {
                return null;
            }
        }

        private static string? ExtractImageUrlFromElement(JsonElement root)
        {
            if (root.ValueKind != JsonValueKind.Object)
            {
                return null;
            }

            if (root.TryGetProperty("image", out var imageProp))
            {
                if (imageProp.ValueKind == JsonValueKind.Object
                    && imageProp.TryGetProperty("url", out var urlProp)
                    && urlProp.ValueKind == JsonValueKind.String)
                {
                    var u = urlProp.GetString();
                    if (!string.IsNullOrWhiteSpace(u)) return u;
                }
                else if (imageProp.ValueKind == JsonValueKind.String)
                {
                    var u = imageProp.GetString();
                    if (!string.IsNullOrWhiteSpace(u)) return u;
                }
            }

            if (root.TryGetProperty("images", out var imagesProp)
                && imagesProp.ValueKind == JsonValueKind.Array
                && imagesProp.GetArrayLength() > 0)
            {
                var first = imagesProp[0];
                if (first.ValueKind == JsonValueKind.Object
                    && first.TryGetProperty("url", out var firstUrl)
                    && firstUrl.ValueKind == JsonValueKind.String)
                {
                    var u = firstUrl.GetString();
                    if (!string.IsNullOrWhiteSpace(u)) return u;
                }
                else if (first.ValueKind == JsonValueKind.String)
                {
                    var u = first.GetString();
                    if (!string.IsNullOrWhiteSpace(u)) return u;
                }
            }

            if (root.TryGetProperty("data", out var dataProp) && dataProp.ValueKind == JsonValueKind.Object)
            {
                var nested = ExtractImageUrlFromElement(dataProp);
                if (!string.IsNullOrWhiteSpace(nested))
                {
                    return nested;
                }
            }

            if (root.TryGetProperty("output", out var outputProp) && outputProp.ValueKind == JsonValueKind.Object)
            {
                var nested = ExtractImageUrlFromElement(outputProp);
                if (!string.IsNullOrWhiteSpace(nested))
                {
                    return nested;
                }
            }

            return null;
        }

        private async Task<string> NormalizeHumanImageForFalAsync(string? rawInput, CancellationToken cancellationToken)
        {
            if (string.IsNullOrWhiteSpace(rawInput))
            {
                return string.Empty;
            }

            var trimmed = rawInput.Trim();
            if (trimmed.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase))
            {
                return trimmed;
            }

            if (IsRawBase64Image(trimmed))
            {
                var mime = DetectMimeFromBase64Prefix(trimmed);
                return $"data:{mime};base64,{trimmed}";
            }

            if (trimmed.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                || trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
                || trimmed.StartsWith('/'))
            {
                var resolved = await ResolveGarmentImageForFalAsync(trimmed, productId: 0, forceExternalDownloadAsBase64: false, cancellationToken);
                if (!string.IsNullOrWhiteSpace(resolved))
                {
                    return resolved;
                }
            }

            var defaultMime = DetectMimeFromBase64Prefix(trimmed);
            return $"data:{defaultMime};base64,{trimmed}";
        }

        /// <summary>
        /// Chuyển đổi đường dẫn ảnh sản phẩm nội bộ (/images/..., /uploads/..., hoặc http://127.0.0.1:5105/images/...) từ wwwroot
        /// thành data URI Base64 (data:image/jpeg;base64,...) để máy chủ đám mây Fal.ai đọc được 100% kể cả khi web chạy trên localhost.
        /// Giữ nguyên các URL https:// công khai (như Supabase Storage) hoặc tải về Base64 khi cần.
        /// </summary>
        public async Task<string> ResolveGarmentImageForFalAsync(
            string? garmentImageUrl,
            int productId,
            bool forceExternalDownloadAsBase64,
            CancellationToken cancellationToken = default)
        {
            var candidate = garmentImageUrl?.Trim() ?? string.Empty;

            if (string.IsNullOrEmpty(candidate) && productId > 0)
            {
                candidate = await _context.SanPhams
                    .AsNoTracking()
                    .Where(p => p.MaSanPham == productId)
                    .Select(p => p.HinhAnh)
                    .FirstOrDefaultAsync(cancellationToken) ?? string.Empty;
                candidate = candidate.Trim();
            }

            if (string.IsNullOrEmpty(candidate))
            {
                return string.Empty;
            }

            // 1. Đã là data URI
            if (candidate.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase))
            {
                return candidate;
            }

            // 2. Chuỗi Base64 thô (lưu ý: JPEG base64 bắt đầu bằng "/9j/", tuyệt đối không nhầm với đường dẫn tương đối "/...")
            if (IsRawBase64Image(candidate))
            {
                var mime = DetectMimeFromBase64Prefix(candidate);
                return $"data:{mime};base64,{candidate}";
            }

            // 3. Nếu là URL đầy đủ (http:// hoặc https://)
            if (Uri.TryCreate(candidate, UriKind.Absolute, out var absUri)
                && (absUri.Scheme == Uri.UriSchemeHttp || absUri.Scheme == Uri.UriSchemeHttps))
            {
                // Kiểm tra xem đường dẫn trong URL (ví dụ http://127.0.0.1:5105/images/products/a.jpg) có tồn tại trong wwwroot không
                var localFromUri = await TryReadWebRootFileAsDataUriAsync(absUri.AbsolutePath, cancellationToken);
                if (!string.IsNullOrEmpty(localFromUri))
                {
                    return localFromUri;
                }

                bool isLocalOrPrivateHost = absUri.IsLoopback
                    || string.Equals(absUri.Host, "localhost", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(absUri.Host, "0.0.0.0", StringComparison.OrdinalIgnoreCase)
                    || absUri.Host.StartsWith("192.168.", StringComparison.Ordinal)
                    || absUri.Host.StartsWith("10.", StringComparison.Ordinal)
                    || absUri.Host.EndsWith(".local", StringComparison.OrdinalIgnoreCase);

                // Nếu là URL ngoài: giữ nguyên https:// (Supabase Storage, CDN...) trừ khi là http:// không bảo mật hoặc cần ép sang Base64
                if (!isLocalOrPrivateHost && absUri.Scheme == Uri.UriSchemeHttps && !forceExternalDownloadAsBase64)
                {
                    return candidate;
                }

                // Tải ảnh qua HttpClient và chuyển thành data URI Base64
                var downloaded = await TryDownloadUrlAsDataUriAsync(absUri, cancellationToken);
                if (!string.IsNullOrEmpty(downloaded))
                {
                    return downloaded;
                }

                return isLocalOrPrivateHost ? string.Empty : candidate;
            }

            // 4. Đường dẫn tương đối nội bộ: "/images/...", "~/images/...", "images/...", "/uploads/..."
            var localDataUri = await TryReadWebRootFileAsDataUriAsync(candidate, cancellationToken);
            if (!string.IsNullOrEmpty(localDataUri))
            {
                return localDataUri;
            }

            // Dự phòng cuối: nếu productId > 0 mà URL truyền lên bị lệch, thử đọc lại HinhAnh gốc từ CSDL
            if (productId > 0)
            {
                var dbImg = await _context.SanPhams
                    .AsNoTracking()
                    .Where(p => p.MaSanPham == productId)
                    .Select(p => p.HinhAnh)
                    .FirstOrDefaultAsync(cancellationToken);

                if (!string.IsNullOrWhiteSpace(dbImg) && !string.Equals(dbImg.Trim(), candidate, StringComparison.OrdinalIgnoreCase))
                {
                    return await ResolveGarmentImageForFalAsync(dbImg, productId: 0, forceExternalDownloadAsBase64, cancellationToken);
                }
            }

            return string.Empty;
        }

        private async Task<string> TryReadWebRootFileAsDataUriAsync(string rawRelativePath, CancellationToken cancellationToken)
        {
            if (string.IsNullOrWhiteSpace(rawRelativePath) || string.IsNullOrWhiteSpace(_env.WebRootPath))
            {
                return string.Empty;
            }

            var pathPart = rawRelativePath.Trim();
            int qIdx = pathPart.IndexOfAny(['?', '#']);
            if (qIdx >= 0)
            {
                pathPart = pathPart[..qIdx];
            }

            pathPart = Uri.UnescapeDataString(pathPart);
            if (pathPart.StartsWith("~/", StringComparison.Ordinal))
            {
                pathPart = pathPart[2..];
            }

            pathPart = pathPart.TrimStart('/', '\\');
            if (string.IsNullOrWhiteSpace(pathPart))
            {
                return string.Empty;
            }

            var webRootFull = Path.GetFullPath(_env.WebRootPath);
            var candidateFull = Path.GetFullPath(Path.Combine(webRootFull, pathPart.Replace('/', Path.DirectorySeparatorChar)));

            // Chống Path Traversal ra ngoài wwwroot
            if (!candidateFull.StartsWith(webRootFull, StringComparison.OrdinalIgnoreCase) || !File.Exists(candidateFull))
            {
                return string.Empty;
            }

            var bytes = await File.ReadAllBytesAsync(candidateFull, cancellationToken);
            if (bytes.Length == 0)
            {
                return string.Empty;
            }

            var mime = DetectImageMimeType(bytes, Path.GetExtension(candidateFull));
            return $"data:{mime};base64,{Convert.ToBase64String(bytes)}";
        }

        private async Task<string> TryDownloadUrlAsDataUriAsync(Uri uri, CancellationToken cancellationToken)
        {
            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                cts.CancelAfter(TimeSpan.FromSeconds(10));

                using var resp = await _httpClient.GetAsync(uri, cts.Token);
                if (!resp.IsSuccessStatusCode)
                {
                    return string.Empty;
                }

                var bytes = await resp.Content.ReadAsByteArrayAsync(cts.Token);
                if (bytes.Length == 0)
                {
                    return string.Empty;
                }

                var contentType = resp.Content.Headers.ContentType?.MediaType;
                var mime = !string.IsNullOrWhiteSpace(contentType) && contentType.StartsWith("image/", StringComparison.OrdinalIgnoreCase)
                    ? contentType
                    : DetectImageMimeType(bytes, Path.GetExtension(uri.AbsolutePath));

                return $"data:{mime};base64,{Convert.ToBase64String(bytes)}";
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Không thể tải ảnh trang phục từ URL {Url} sang Base64.", uri);
                return string.Empty;
            }
        }

        private static bool IsRawBase64Image(string value)
        {
            if (value.StartsWith("/9j/", StringComparison.Ordinal)
                || value.StartsWith("iVBORw0KGgo", StringComparison.Ordinal)
                || value.StartsWith("UklGR", StringComparison.Ordinal)
                || value.StartsWith("R0lGOD", StringComparison.Ordinal))
            {
                return value.Length > 64;
            }

            return value.Length > 256
                && !value.Contains("://", StringComparison.Ordinal)
                && !value.StartsWith('/')
                && !value.Contains(' ');
        }

        private static string DetectMimeFromBase64Prefix(string base64)
        {
            if (base64.StartsWith("iVBOR", StringComparison.Ordinal)) return "image/png";
            if (base64.StartsWith("UklGR", StringComparison.Ordinal)) return "image/webp";
            if (base64.StartsWith("R0lGOD", StringComparison.Ordinal)) return "image/gif";
            return "image/jpeg";
        }

        private static string DetectImageMimeType(byte[] bytes, string? extension)
        {
            if (bytes.Length >= 8
                && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47)
            {
                return "image/png";
            }

            if (bytes.Length >= 3
                && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
            {
                return "image/jpeg";
            }

            if (bytes.Length >= 12
                && bytes[0] == (byte)'R' && bytes[1] == (byte)'I' && bytes[2] == (byte)'F' && bytes[3] == (byte)'F'
                && bytes[8] == (byte)'W' && bytes[9] == (byte)'E' && bytes[10] == (byte)'B' && bytes[11] == (byte)'P')
            {
                return "image/webp";
            }

            if (bytes.Length >= 6
                && bytes[0] == (byte)'G' && bytes[1] == (byte)'I' && bytes[2] == (byte)'F')
            {
                return "image/gif";
            }

            return (extension ?? string.Empty).ToLowerInvariant() switch
            {
                ".png" => "image/png",
                ".webp" => "image/webp",
                ".gif" => "image/gif",
                _ => "image/jpeg"
            };
        }

        /// <summary>
        /// Phân loại chuẩn xác nhóm trang phục cho cả 3 schema của Fal.ai (cat-vton, idm-vton, fashn v1.5)
        /// dựa trên tham số category/clothType và tên sản phẩm/danh mục tiếng Việt.
        /// </summary>
        public static (string CatVtonClothType, string IdmCategory, string FashnCategory) ResolveGarmentCategories(
            string? clothType,
            string? category,
            string? productName,
            string? dbCategoryName)
        {
            var rawCat = FirstNonEmpty(clothType, category).ToLowerInvariant();
            if (rawCat is "lower" or "lower_body" or "bottom" or "bottoms" or "pants" or "skirt")
            {
                return ("lower", "lower_body", "bottoms");
            }

            if (rawCat is "overall" or "dresses" or "dress" or "one-pieces" or "one_piece" or "full_body")
            {
                return ("overall", "dresses", "one-pieces");
            }

            // Tự động nhận diện từ tên sản phẩm & danh mục khi frontend gửi mặc định "upper_body"
            var combinedText = $"{productName} {dbCategoryName}".ToLowerInvariant();
            bool hasTopWord = combinedText.Contains("áo")
                || combinedText.Contains("shirt")
                || combinedText.Contains("polo")
                || combinedText.Contains("hoodie")
                || combinedText.Contains("jacket")
                || combinedText.Contains("blazer")
                || combinedText.Contains("sweater");

            bool isOverallWord = combinedText.Contains("đầm")
                || combinedText.Contains("jumpsuit")
                || combinedText.Contains("bộ đồ")
                || combinedText.Contains("bộ vest")
                || (combinedText.Contains("váy") && !combinedText.Contains("chân váy"));

            if (isOverallWord)
            {
                return ("overall", "dresses", "one-pieces");
            }

            bool isBottomWord = !hasTopWord && (
                combinedText.Contains("quần")
                || combinedText.Contains("jean")
                || combinedText.Contains("kaki")
                || combinedText.Contains("khaki")
                || combinedText.Contains("chino")
                || combinedText.Contains("short")
                || combinedText.Contains("jogger")
                || combinedText.Contains("trouser")
                || combinedText.Contains("chân váy")
                || combinedText.Contains("skirt"));

            if (isBottomWord)
            {
                return ("lower", "lower_body", "bottoms");
            }

            return ("upper", "upper_body", "tops");
        }

        private static string FirstNonEmpty(params string?[] values)
        {
            foreach (var v in values)
            {
                if (!string.IsNullOrWhiteSpace(v))
                {
                    return v.Trim();
                }
            }

            return string.Empty;
        }

        private static string TruncateForLog(string? text, int maxLen = 400)
        {
            if (string.IsNullOrEmpty(text))
            {
                return string.Empty;
            }

            return text.Length <= maxLen ? text : text[..maxLen] + "...";
        }
    }
}
