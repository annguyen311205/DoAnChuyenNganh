using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace DoAnCoSo.Services
{
    /// <summary>
    /// Gọi mô hình thử đồ ảo miễn phí OOTDiffusion trên Hugging Face Spaces (giao thức hàng đợi Gradio).
    /// Mỗi lần gọi: ảnh người mẫu + ảnh 1 món đồ + loại (Upper-body / Lower-body / Dress) → ảnh người mẫu mặc món đó.
    /// Space miễn phí dùng GPU ZeroGPU nên có giới hạn lượt; khi hết lượt sẽ ném <see cref="HfTryOnException"/> có thông báo tiếng Việt.
    /// </summary>
    public class HfTryOnService
    {
        public const string DefaultSpace = "levihsu/OOTDiffusion";
        private const string ApiName = "process_dc";

        private readonly IHttpClientFactory _httpFactory;
        private readonly ILogger _logger;

        public HfTryOnService(IHttpClientFactory httpFactory, ILogger logger)
        {
            _httpFactory = httpFactory;
            _logger = logger;
        }

        /// <summary>"owner/space" → https://owner-space.hf.space ; cũng nhận sẵn URL https://...hf.space</summary>
        public static string ResolveSpaceUrl(string? space)
        {
            space = string.IsNullOrWhiteSpace(space) ? DefaultSpace : space.Trim();
            if (space.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                return space.TrimEnd('/');
            var host = Regex.Replace(space.Replace('/', '-').ToLowerInvariant(), "[^a-z0-9-]", "-");
            return $"https://{host}.hf.space";
        }

        public async Task<(byte[] Bytes, string Mime)> TryOnAsync(
            string? space, string? token,
            byte[] person, string personMime,
            byte[] garment, string garmentMime,
            string category, CancellationToken ct, int seed = 42)
        {
            var baseUrl = ResolveSpaceUrl(space);
            var http = _httpFactory.CreateClient();
            http.Timeout = Timeout.InfiniteTimeSpan; // tự quản lý thời gian bằng CancellationToken
            if (!string.IsNullOrWhiteSpace(token))
                http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token.Trim());

            using var overall = CancellationTokenSource.CreateLinkedTokenSource(ct);
            overall.CancelAfter(TimeSpan.FromSeconds(170));
            var tk = overall.Token;

            try
            {
                // 1) Đọc cấu hình Space để biết fn_index và tiền tố API
                var (fnIndex, prefix) = await ReadConfigAsync(http, baseUrl, tk);
                var root = baseUrl + prefix;

                // 2) Tải 2 ảnh lên Space
                var personPath = await UploadAsync(http, root, person, personMime, "person", tk);
                var garmentPath = await UploadAsync(http, root, garment, garmentMime, "garment", tk);

                // 3) Xếp hàng chạy process_dc(vton_img, garm_img, category, n_samples, n_steps, image_scale, seed)
                var sessionHash = Guid.NewGuid().ToString("N")[..11];
                var payload = new
                {
                    data = new object?[]
                    {
                        FileData(personPath, "person"),
                        FileData(garmentPath, "garment"),
                        category,
                        1,      // n_samples
                        20,     // n_steps (ít bước cho nhanh & đỡ tốn lượt GPU)
                        2.0,    // image_scale
                        seed    // cố định 42 cho ổn định; "Tạo lại" dùng số ngẫu nhiên
                    },
                    event_data = (object?)null,
                    fn_index = fnIndex,
                    session_hash = sessionHash,
                    trigger_id = (object?)null
                };
                using (var join = await http.PostAsync($"{root}/queue/join",
                           new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"), tk))
                {
                    var body = await join.Content.ReadAsStringAsync(tk);
                    if (!join.IsSuccessStatusCode)
                        throw new HfTryOnException(MapError(body, join.StatusCode));
                }

                // 4) Đọc luồng sự kiện cho tới khi có kết quả
                var resultRef = await WaitForResultAsync(http, root, sessionHash, tk);

                // 5) Tải ảnh kết quả về
                var url = resultRef.StartsWith("http", StringComparison.OrdinalIgnoreCase) ? resultRef : $"{root}/file={resultRef}";
                using var imgRes = await http.GetAsync(url, tk);
                if (!imgRes.IsSuccessStatusCode)
                    throw new HfTryOnException("Không tải được ảnh kết quả từ máy chủ AI.");
                var bytes = await imgRes.Content.ReadAsByteArrayAsync(tk);
                var mime = imgRes.Content.Headers.ContentType?.MediaType ?? "image/png";
                if (bytes.Length == 0) throw new HfTryOnException("Máy chủ AI trả về ảnh rỗng.");
                return (bytes, mime.StartsWith("image/") ? mime : "image/png");
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                throw new HfTryOnException("Máy chủ AI miễn phí phản hồi quá lâu (có thể đang đông người dùng). Vui lòng thử lại sau ít phút.");
            }
            catch (HttpRequestException ex)
            {
                _logger.LogWarning(ex, "Không kết nối được Hugging Face Space {Url}", baseUrl);
                throw new HfTryOnException("Không kết nối được máy chủ AI miễn phí (Hugging Face). Máy chủ có thể đang tắt hoặc bảo trì.");
            }
        }

        private static object FileData(string path, string name) => new
        {
            path,
            url = (string?)null,
            orig_name = name + ".png",
            meta = new { _type = "gradio.FileData" }
        };

        private async Task<(int FnIndex, string Prefix)> ReadConfigAsync(HttpClient http, string baseUrl, CancellationToken ct)
        {
            using var res = await http.GetAsync($"{baseUrl}/config", ct);
            var body = await res.Content.ReadAsStringAsync(ct);
            if (!res.IsSuccessStatusCode || !body.TrimStart().StartsWith("{"))
            {
                _logger.LogWarning("HF Space config lỗi {Status}: {Body}", (int)res.StatusCode, body.Length > 300 ? body[..300] : body);
                throw new HfTryOnException(res.StatusCode == HttpStatusCode.NotFound
                    ? "Không tìm thấy máy chủ AI (Space) trên Hugging Face. Kiểm tra lại tên Space trong trang admin."
                    : "Máy chủ AI miễn phí đang ngủ hoặc khởi động lại. Thử lại sau 1–2 phút.");
            }

            using var doc = JsonDocument.Parse(body);
            var rootEl = doc.RootElement;
            var prefix = rootEl.TryGetProperty("api_prefix", out var ap) && ap.ValueKind == JsonValueKind.String ? ap.GetString() ?? "" : "";
            prefix = prefix.TrimEnd('/');

            if (rootEl.TryGetProperty("dependencies", out var deps) && deps.ValueKind == JsonValueKind.Array)
            {
                var i = 0;
                foreach (var dep in deps.EnumerateArray())
                {
                    var name = dep.TryGetProperty("api_name", out var an) && an.ValueKind == JsonValueKind.String ? an.GetString() : null;
                    if (name != null && name.TrimStart('/') == ApiName)
                    {
                        var id = dep.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.Number ? idEl.GetInt32() : i;
                        return (id, prefix);
                    }
                    i++;
                }
            }
            throw new HfTryOnException("Máy chủ AI không có chức năng thử đồ toàn thân (process_dc). Hãy dùng Space OOTDiffusion.");
        }

        private static async Task<string> UploadAsync(HttpClient http, string root, byte[] bytes, string mime, string name, CancellationToken ct)
        {
            using var form = new MultipartFormDataContent();
            var file = new ByteArrayContent(bytes);
            file.Headers.ContentType = new MediaTypeHeaderValue(mime);
            var ext = mime switch { "image/jpeg" => ".jpg", "image/webp" => ".webp", _ => ".png" };
            file.Headers.ContentDisposition = new ContentDispositionHeaderValue("form-data")
            {
                Name = "\"files\"",
                FileName = $"\"{name}{ext}\""
            };
            form.Add(file);

            using var res = await http.PostAsync($"{root}/upload", form, ct);
            var body = await res.Content.ReadAsStringAsync(ct);
            if (!res.IsSuccessStatusCode)
                throw new HfTryOnException("Không gửi được ảnh lên máy chủ AI.");
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind == JsonValueKind.Array && doc.RootElement.GetArrayLength() > 0)
            {
                var first = doc.RootElement[0];
                if (first.ValueKind == JsonValueKind.String) return first.GetString()!;
                if (first.ValueKind == JsonValueKind.Object && first.TryGetProperty("path", out var p)) return p.GetString()!;
            }
            throw new HfTryOnException("Máy chủ AI trả về kết quả tải ảnh không hợp lệ.");
        }

        private async Task<string> WaitForResultAsync(HttpClient http, string root, string sessionHash, CancellationToken ct)
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, $"{root}/queue/data?session_hash={sessionHash}");
            req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/event-stream"));
            using var res = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!res.IsSuccessStatusCode)
                throw new HfTryOnException("Máy chủ AI từ chối yêu cầu (hàng đợi).");

            await using var stream = await res.Content.ReadAsStreamAsync(ct);
            using var reader = new StreamReader(stream);
            while (!reader.EndOfStream)
            {
                var line = await reader.ReadLineAsync(ct);
                if (string.IsNullOrEmpty(line) || !line.StartsWith("data:")) continue;
                var json = line[5..].Trim();
                if (!json.StartsWith("{")) continue;

                using var doc = JsonDocument.Parse(json);
                var msg = doc.RootElement.TryGetProperty("msg", out var m) ? m.GetString() : null;
                switch (msg)
                {
                    case "queue_full":
                        throw new HfTryOnException("Máy chủ AI miễn phí đang quá đông. Vui lòng thử lại sau.");
                    case "unexpected_error":
                        throw new HfTryOnException(MapError(json, HttpStatusCode.OK));
                    case "process_completed":
                    {
                        var success = doc.RootElement.TryGetProperty("success", out var s) && s.ValueKind == JsonValueKind.True;
                        var output = doc.RootElement.TryGetProperty("output", out var o) ? o : default;
                        if (!success)
                        {
                            var err = output.ValueKind == JsonValueKind.Object && output.TryGetProperty("error", out var e) ? e.ToString() : json;
                            _logger.LogWarning("HF try-on thất bại: {Error}", err);
                            throw new HfTryOnException(MapError(err, HttpStatusCode.OK));
                        }
                        var reference = FindImageRef(output);
                        if (reference == null) throw new HfTryOnException("Máy chủ AI không trả về ảnh.");
                        return reference;
                    }
                    case "close_stream":
                        throw new HfTryOnException("Máy chủ AI đóng kết nối trước khi xong. Vui lòng thử lại.");
                }
            }
            throw new HfTryOnException("Máy chủ AI ngắt kết nối giữa chừng. Vui lòng thử lại.");
        }

        /// <summary>Tìm url/path ảnh đầu tiên trong output (gallery của Gradio có nhiều dạng).</summary>
        private static string? FindImageRef(JsonElement el)
        {
            switch (el.ValueKind)
            {
                case JsonValueKind.Object:
                    if (el.TryGetProperty("url", out var u) && u.ValueKind == JsonValueKind.String && !string.IsNullOrEmpty(u.GetString()))
                        return u.GetString();
                    if (el.TryGetProperty("path", out var p) && p.ValueKind == JsonValueKind.String && !string.IsNullOrEmpty(p.GetString()))
                        return p.GetString();
                    foreach (var prop in el.EnumerateObject())
                    {
                        var r = FindImageRef(prop.Value);
                        if (r != null) return r;
                    }
                    return null;
                case JsonValueKind.Array:
                    foreach (var item in el.EnumerateArray())
                    {
                        var r = FindImageRef(item);
                        if (r != null) return r;
                    }
                    return null;
                default:
                    return null;
            }
        }

        private static string MapError(string raw, HttpStatusCode status)
        {
            var m = Regex.Match(raw, @"retry in (\d+):(\d+):(\d+)", RegexOptions.IgnoreCase);
            if (raw.Contains("GPU quota", StringComparison.OrdinalIgnoreCase))
            {
                if (m.Success)
                {
                    var mins = int.Parse(m.Groups[1].Value) * 60 + int.Parse(m.Groups[2].Value);
                    return $"Đã hết lượt GPU miễn phí của Hugging Face. Vui lòng thử lại sau khoảng {Math.Max(1, mins)} phút.";
                }
                return "Đã hết lượt GPU miễn phí của Hugging Face. Vui lòng thử lại sau.";
            }
            if (status == HttpStatusCode.Unauthorized || status == HttpStatusCode.Forbidden)
                return "Token Hugging Face không hợp lệ.";
            return "Máy chủ AI miễn phí gặp lỗi khi tạo ảnh. Vui lòng thử lại sau.";
        }
    }

    public class HfTryOnException : Exception
    {
        public HfTryOnException(string message) : base(message) { }
    }
}
