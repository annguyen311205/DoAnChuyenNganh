using DoAnCoSo.Data;
using DoAnCoSo.Models;
using DoAnCoSo.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DoAnCoSo.Controllers
{
    public class BodyProfileDto
    {
        public string GioiTinh { get; set; } = "male";
        public decimal ChieuCaoCm { get; set; } = 170m;
        public decimal CanNangKg { get; set; } = 65m;
        public decimal RongVaiCm { get; set; } = 42m;
        public decimal VongNgucCm { get; set; } = 92m;
        public decimal VongEoCm { get; set; } = 76m;
        public decimal VongHongCm { get; set; } = 94m;
        public string MaMauDaHex { get; set; } = "#E5B89B";
        public string MorphTargetsJson { get; set; } = "{\"Fat\":0,\"Thin\":0,\"ShoulderWidth\":0.25,\"ChestSize\":0.27,\"WaistWidth\":0.25,\"HipWidth\":0.29}";
        public string NguonDuLieu { get; set; } = "slider";
    }

    public class ChatImageRequest
    {
        public string Prompt { get; set; } = string.Empty;
        public string Base64Image { get; set; } = string.Empty;
    }

    public class GenerateProductAIInfoRequest
    {
        public string ProductName { get; set; } = string.Empty;
        public string Base64Image { get; set; } = string.Empty;
    }

    public class VisualSearchRequest
    {
        public string Base64Image { get; set; } = string.Empty;
    }

    /// <summary>
    /// API Controller xử lý các yêu cầu Chatbot AI và Tìm kiếm bằng hình ảnh.
    /// </summary>
    [ApiController]
    [Route("api/[controller]")]
    public class AiController : ControllerBase
    {
        private readonly GeminiService _geminiService;
        private readonly VtonService _vtonService;
        private readonly ApplicationDbContext _context;

        public AiController(GeminiService geminiService, VtonService vtonService, ApplicationDbContext context)
        {
            _geminiService = geminiService;
            _vtonService = vtonService;
            _context = context;
        }

        /// <summary>
        /// API tiếp nhận cuộc trò chuyện văn bản thông thường (hỗ trợ lịch sử chat).
        /// POST: /api/Ai/Chat
        /// </summary>
        [HttpPost("Chat")]
        public async Task<IActionResult> Chat([FromBody] List<GeminiMessage> history)
        {
            if (history == null || !history.Any())
            {
                return BadRequest("Lịch sử chat trống.");
            }

            try
            {
                var reply = await _geminiService.ChatAsync(history);
                var userPrompt = history.LastOrDefault(h => h.role == "user")?.parts?.FirstOrDefault()?.text ?? "";
                var recommendedProducts = await GetRecommendedProductsAsync(reply, userPrompt);
                return Ok(new { success = true, reply = reply, products = recommendedProducts });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { success = false, error = ex.Message });
            }
        }

        /// <summary>
        /// API tiếp nhận câu hỏi kèm hình ảnh (tư vấn thời trang qua ảnh).
        /// POST: /api/Ai/ChatImage
        /// </summary>
        [HttpPost("ChatImage")]
        public async Task<IActionResult> ChatImage([FromBody] ChatImageRequest request)
        {
            if (string.IsNullOrEmpty(request.Base64Image))
            {
                return BadRequest("Không nhận được dữ liệu hình ảnh.");
            }

            try
            {
                ParseBase64(request.Base64Image, out string rawBase64, out string mimeType);
                var reply = await _geminiService.ChatWithImageAsync(request.Prompt, rawBase64, mimeType);
                var recommendedProducts = await GetRecommendedProductsAsync(reply, request.Prompt);
                return Ok(new { success = true, reply = reply, products = recommendedProducts });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { success = false, error = ex.Message });
            }
        }

        /// <summary>
        /// API Tìm kiếm sản phẩm bằng hình ảnh (Visual Search).
        /// POST: /api/Ai/VisualSearch
        /// </summary>
        [HttpPost("VisualSearch")]
        public async Task<IActionResult> VisualSearch([FromBody] VisualSearchRequest request)
        {
            if (string.IsNullOrEmpty(request.Base64Image))
            {
                return BadRequest("Không nhận được dữ liệu hình ảnh.");
            }

            try
            {
                ParseBase64(request.Base64Image, out string rawBase64, out string mimeType);
                var keywords = await _geminiService.ExtractKeywordsFromImageAsync(rawBase64, mimeType);

                if (keywords == null || !keywords.Any())
                {
                    return Ok(new { success = false, message = "AI không thể nhận dạng được đặc trưng trang phục trong bức ảnh này. Vui lòng chọn ảnh khác rõ nét hơn." });
                }

                var allProducts = await _context.SanPhams
                    .AsNoTracking()
                    .Where(s => s.TrangThai == "Đang bán")
                    .Include(s => s.LoaiSanPham)
                    .ToListAsync();

                // Tính điểm trùng khớp từ khóa của từng sản phẩm
                var matchedProducts = allProducts
                    .Select(p => new
                    {
                        Product = p,
                        Score = keywords.Count(kw =>
                            p.TenSanPham.Contains(kw, System.StringComparison.OrdinalIgnoreCase) ||
                            (p.MoTa != null && p.MoTa.Contains(kw, System.StringComparison.OrdinalIgnoreCase)) ||
                            (p.LoaiSanPham != null && p.LoaiSanPham.TenLoaiSanPham.Contains(kw, System.StringComparison.OrdinalIgnoreCase))
                        )
                    })
                    .Where(x => x.Score > 0)
                    .OrderByDescending(x => x.Score)
                    .Select(x => new
                    {
                        maSanPham = x.Product.MaSanPham,
                        tenSanPham = x.Product.TenSanPham,
                        gia = x.Product.Gia,
                        hinhAnh = string.IsNullOrEmpty(x.Product.HinhAnh) ? "/images/no-image.png" : x.Product.HinhAnh,
                        loaiSanPham = x.Product.LoaiSanPham?.TenLoaiSanPham ?? "Thời trang",
                        score = x.Score
                    })
                    .Take(8)
                    .ToList();

                if (!matchedProducts.Any())
                {
                    return Ok(new
                    {
                        success = true,
                        keywords = keywords,
                        products = new List<object>(),
                        message = $"Tìm thấy các từ khóa: {string.Join(", ", keywords)} nhưng không có sản phẩm nào tại shop trùng khớp."
                    });
                }

                return Ok(new
                {
                    success = true,
                    keywords = keywords,
                    products = matchedProducts
                });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { success = false, error = ex.Message });
            }
        }

        /// <summary>
        /// API Gợi ý trang phục theo vóc dáng (dựa trên chiều cao, cân nặng, giới tính trong profile).
        /// POST: /api/Ai/BodyRecommendation
        /// </summary>
        [HttpPost("BodyRecommendation")]
        public async Task<IActionResult> BodyRecommendation()
        {
            // Lấy tên đăng nhập từ Session
            var username = HttpContext.Session.GetString("AdminUser");
            if (string.IsNullOrEmpty(username))
            {
                return Unauthorized(new { success = false, message = "Bạn cần đăng nhập để sử dụng tính năng này." });
            }

            try
            {
                // Tìm thông tin khách hàng trong CSDL
                var user = await _context.NguoiDungs
                    .AsNoTracking()
                    .Include(u => u.TaiKhoan)
                    .FirstOrDefaultAsync(u => u.TaiKhoan != null && u.TaiKhoan.TenDangNhap == username);

                if (user == null)
                {
                    return NotFound(new { success = false, message = "Không tìm thấy thông tin tài khoản." });
                }

                // Kiểm tra xem đã có chiều cao và cân nặng chưa
                if (!user.ChieuCao.HasValue || !user.CanNang.HasValue)
                {
                    return Ok(new { success = false, needProfileUpdate = true, message = "Vui lòng cập nhật chiều cao và cân nặng trong hồ sơ để AI có thể gợi ý chính xác." });
                }

                // Lấy danh sách sản phẩm đang kinh doanh tại shop
                var activeProducts = await _context.SanPhams
                    .AsNoTracking()
                    .Where(s => s.TrangThai == "Đang bán")
                    .Include(s => s.LoaiSanPham)
                    .ToListAsync();

                // Gọi Gemini Service phân tích và chọn sản phẩm
                var recommendation = await _geminiService.GetBodyRecommendationAsync(
                    user.ChieuCao.Value,
                    user.CanNang.Value,
                    user.GioiTinh ?? "Unisex",
                    activeProducts
                );

                // Ghép nối danh sách sản phẩm gợi ý
                var recommendedProducts = new List<object>();
                foreach (var rec in recommendation.recommendations)
                {
                    var prod = activeProducts.FirstOrDefault(p => p.MaSanPham == rec.productId);
                    if (prod != null)
                    {
                        recommendedProducts.Add(new
                        {
                            maSanPham = prod.MaSanPham,
                            tenSanPham = prod.TenSanPham,
                            gia = prod.Gia,
                            hinhAnh = string.IsNullOrEmpty(prod.HinhAnh) ? "/images/no-image.png" : prod.HinhAnh,
                            loaiSanPham = prod.LoaiSanPham?.TenLoaiSanPham ?? "Thời trang",
                            reason = rec.reason
                        });
                    }
                }

                return Ok(new
                {
                    success = true,
                    advice = recommendation.advice,
                    recommendedSize = recommendation.recommended_size,
                    height = user.ChieuCao.Value,
                    weight = user.CanNang.Value,
                    gender = user.GioiTinh ?? "Chưa xác định",
                    products = recommendedProducts
                });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { success = false, message = "Lỗi xử lý gợi ý AI: " + ex.Message });
            }
        }

        /// <summary>
        /// API Tự động tạo phân loại và mô tả sản phẩm bằng AI.
        /// POST: /api/Ai/GenerateProductAIInfo
        /// </summary>
        [HttpPost("GenerateProductAIInfo")]
        public async Task<IActionResult> GenerateProductAIInfo([FromBody] GenerateProductAIInfoRequest request)
        {
            if (HttpContext.Session.GetString("VaiTro") != "Quản trị viên")
            {
                return Unauthorized(new { success = false, message = "Bạn không có quyền thực hiện thao tác này." });
            }

            if (string.IsNullOrEmpty(request.Base64Image) || string.IsNullOrEmpty(request.ProductName))
            {
                return BadRequest(new { success = false, message = "Vui lòng cung cấp cả tên sản phẩm và hình ảnh để AI phân tích." });
            }

            try
            {
                ParseBase64(request.Base64Image, out string rawBase64, out string mimeType);
                var aiInfo = await _geminiService.GenerateProductInfoAsync(request.ProductName, rawBase64, mimeType);
                return Ok(new { success = true, data = aiInfo });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { success = false, message = "Lỗi kết nối AI: " + ex.Message });
            }
        }

        /// <summary>
        /// API Quét toàn bộ đánh giá chưa được phân tích cảm xúc (Xử lý hàng loạt / Batch).
        /// POST: /api/Ai/AnalyzeAllReviews
        /// </summary>
        [HttpPost("AnalyzeAllReviews")]
        public async Task<IActionResult> AnalyzeAllReviews()
        {
            var vaiTro = HttpContext.Session.GetString("VaiTro");
            if (vaiTro != "Quản trị viên") return Unauthorized(new { success = false, message = "Bạn không có quyền thực hiện thao tác này." });

            try
            {
                // Lấy tối đa 10 đánh giá mỗi lần quét để tránh timeout và xử lý siêu nhanh
                var unanalyzedReviews = await _context.DanhGias
                    .Where(r => string.IsNullOrEmpty(r.Sentiment))
                    .Take(10)
                    .ToListAsync();

                if (!unanalyzedReviews.Any())
                {
                    return Ok(new { success = true, message = "Tất cả các đánh giá đã được phân tích. Không có đánh giá mới nào." });
                }

                // Xử lý các bình luận trống
                var emptyReviews = unanalyzedReviews.Where(r => string.IsNullOrWhiteSpace(r.NoiDung)).ToList();
                foreach (var review in emptyReviews)
                {
                    review.Sentiment = review.DiemDanhGia >= 4 ? "Tích cực" : (review.DiemDanhGia == 3 ? "Trung lập" : "Tiêu cực");
                    review.AiTags = "Không có nội dung";
                }

                // Đóng gói các bình luận có nội dung để xử lý hàng loạt
                var textReviews = unanalyzedReviews.Where(r => !string.IsNullOrWhiteSpace(r.NoiDung)).ToList();
                if (textReviews.Any())
                {
                    var batchInput = textReviews.Select(r => new BatchReviewInput { Id = r.MaDanhGia, Text = r.NoiDung ?? "" }).ToList();
                    var batchResult = await _geminiService.AnalyzeReviewBatchAsync(batchInput);

                    foreach (var result in batchResult)
                    {
                        var reviewToUpdate = textReviews.FirstOrDefault(r => r.MaDanhGia == result.Id);
                        if (reviewToUpdate != null)
                        {
                            reviewToUpdate.Sentiment = result.Sentiment;
                            reviewToUpdate.AiTags = result.Tags;
                        }
                    }

                    // Đề phòng AI bỏ sót bình luận nào đó (fallback)
                    foreach (var review in textReviews.Where(r => string.IsNullOrEmpty(r.Sentiment)))
                    {
                        review.Sentiment = review.DiemDanhGia >= 4 ? "Tích cực" : (review.DiemDanhGia == 3 ? "Trung lập" : "Tiêu cực");
                        review.AiTags = "AI bỏ sót";
                    }
                }

                await _context.SaveChangesAsync();

                // Kiểm tra xem còn lại bao nhiêu chưa quét
                int totalRemaining = await _context.DanhGias.CountAsync(r => string.IsNullOrEmpty(r.Sentiment));
                
                string msg = $"Đã dùng AI phân tích thành công đợt {unanalyzedReviews.Count} đánh giá.";
                if (totalRemaining > 0)
                {
                    msg += $"\nCòn {totalRemaining} đánh giá chưa quét, hãy bấm lại để tiếp tục.";
                }

                return Ok(new { success = true, message = msg });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { success = false, message = "Lỗi hệ thống: " + ex.Message });
            }
        }

        /// <summary>
        /// API Phân tích rủi ro khách hàng (Bom hàng) dựa trên ID khách hàng.
        /// GET: /api/Ai/AnalyzeFraudRisk/{userId}
        /// </summary>
        [HttpGet("AnalyzeFraudRisk/{userId}")]
        public async Task<IActionResult> AnalyzeFraudRisk(int userId)
        {
            var vaiTro = HttpContext.Session.GetString("VaiTro");
            if (vaiTro != "Quản trị viên") return Unauthorized(new { success = false, message = "Không có quyền" });

            try
            {
                var orders = await _context.DonHangs
                    .AsNoTracking()
                    .Where(d => d.MaNguoiDung == userId)
                    .Select(d => new { d.TrangThaiDonHang, d.TrangThaiThanhToan, d.TongTien })
                    .ToListAsync();
                if (!orders.Any())
                {
                    return Ok(new { success = true, riskLevel = "Thấp", reason = "Khách hàng mới, chưa có lịch sử mua hàng." });
                }

                int totalOrders = orders.Count;
                int canceledOrders = orders.Count(o => o.TrangThaiDonHang == "Đã hủy");
                int completedOrders = orders.Count(o => o.TrangThaiDonHang == "Hoàn thành");
                decimal totalSpent = orders.Where(o => o.TrangThaiThanhToan == "Đã thanh toán" || o.TrangThaiThanhToan == "DaThanhToan").Sum(o => o.TongTien);

                var result = await _geminiService.AnalyzeFraudRiskAsync(totalOrders, canceledOrders, completedOrders, totalSpent);

                return Ok(new { 
                    success = true, 
                    riskLevel = result.RiskLevel, 
                    reason = result.Reason 
                });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { success = false, message = "Lỗi hệ thống: " + ex.Message });
            }
        }

        /// <summary>
        /// API Lấy danh sách sản phẩm theo danh sách ID (để hiển thị trong Chatbot).
        /// GET: /api/Ai/GetProductsByIds
        /// </summary>
        [HttpGet("GetProductsByIds")]
        public async Task<IActionResult> GetProductsByIds([FromQuery] string ids)
        {
            if (string.IsNullOrEmpty(ids))
            {
                return BadRequest("Danh sách ID trống.");
            }

            try
            {
                var idList = ids.Split(',')
                    .Select(x => int.TryParse(x.Trim(), out var id) ? id : 0)
                    .Where(id => id > 0)
                    .ToList();

                if (!idList.Any())
                {
                    return Ok(new { success = true, products = new List<object>() });
                }

                var products = await _context.SanPhams
                    .AsNoTracking()
                    .Where(p => idList.Contains(p.MaSanPham) && p.TrangThai == "Đang bán")
                    .Include(p => p.LoaiSanPham)
                    .Select(p => new
                    {
                        maSanPham = p.MaSanPham,
                        tenSanPham = p.TenSanPham,
                        gia = p.Gia,
                        hinhAnh = string.IsNullOrEmpty(p.HinhAnh) ? "/images/no-image.png" : p.HinhAnh,
                        loaiSanPham = p.LoaiSanPham != null ? p.LoaiSanPham.TenLoaiSanPham : "Thời trang"
                    })
                    .ToListAsync();

                return Ok(new { success = true, products = products });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { success = false, error = ex.Message });
            }
        }

        /// <summary>
        /// Tìm kiếm và đề xuất sản phẩm dựa trên tag gợi ý hoặc từ khóa trong cuộc trò chuyện.
        /// </summary>
        private async Task<List<object>> GetRecommendedProductsAsync(string aiReply, string userPrompt)
        {
            var recommendedProducts = new List<object>();

            try
            {
                var uLower = (userPrompt ?? "").Trim().ToLower();

                // 0. BẢO VỆ TUYỆT ĐỐI: Khi khách hàng khiếu nại, phản ánh hàng lỗi hoặc yêu cầu đổi hàng / đổi size
                // TUYỆT ĐỐI KHÔNG hiển thị thẻ sản phẩm để tránh gây khó chịu và phản cảm cho khách hàng.
                bool isComplaintOrExchange = uLower.Contains("đổi") || uLower.Contains("khiếu nại") || uLower.Contains("trả hàng") ||
                    uLower.Contains("chật") || uLower.Contains("rộng") || uLower.Contains("không vừa") || uLower.Contains("bị lỗi") ||
                    uLower.Contains("hàng lỗi") || uLower.Contains("rách") || uLower.Contains("hỏng");

                if (isComplaintOrExchange)
                {
                    return recommendedProducts;
                }

                // Phân loại chi tiết và ưu tiên các tiểu loại trang phục
                bool isAskingKhoac = uLower.Contains("khoác") || uLower.Contains("jacket") || uLower.Contains("blazer") || uLower.Contains("phao") || uLower.Contains("gió");
                bool isAskingJean = (uLower.Contains("jean") || uLower.Contains("bò")) && !isAskingKhoac;
                bool isAskingQuanTay = uLower.Contains("tây") || uLower.Contains("âu") || uLower.Contains("sartorial") || uLower.Contains("công sở");
                bool isAskingKaki = uLower.Contains("kaki") || uLower.Contains("khaki") || uLower.Contains("chino");
                bool isAskingShort = uLower.Contains("short") || uLower.Contains("đùi");
                bool isAskingQuan = isAskingJean || isAskingQuanTay || isAskingKaki || isAskingShort || uLower.Contains("quần") || uLower.Contains("jogger");

                bool isAskingPolo = uLower.Contains("polo");
                bool isAskingSoMi = uLower.Contains("sơ mi");
                bool isAskingThun = uLower.Contains("thun") || uLower.Contains("t-shirt") || uLower.Contains("phông");
                bool isAskingHoodie = uLower.Contains("hoodie") || uLower.Contains("nỉ") || uLower.Contains("sweater");
                bool isAskingAo = isAskingKhoac || isAskingPolo || isAskingSoMi || isAskingThun || isAskingHoodie || uLower.Contains("áo");

                // 1. Kiểm tra tag [RECOMMEND: 1, 2, ...] trong câu trả lời của AI
                var match = System.Text.RegularExpressions.Regex.Match(aiReply, @"\[RECOMMEND:\s*([0-9\s,\-_]+)\]", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                if (match.Success)
                {
                    var idsStr = match.Groups[1].Value;
                    var idList = idsStr.Split(',')
                        .Select(x => int.TryParse(x.Trim(), out var id) ? id : 0)
                        .Where(id => id > 0)
                        .ToList();

                    if (idList.Any())
                    {
                        var products = await _context.SanPhams
                            .AsNoTracking()
                            .Where(p => idList.Contains(p.MaSanPham) && p.TrangThai == "Đang bán")
                            .Include(p => p.LoaiSanPham)
                            .Select(p => new
                            {
                                maSanPham = p.MaSanPham,
                                tenSanPham = p.TenSanPham,
                                gia = p.Gia,
                                hinhAnh = string.IsNullOrEmpty(p.HinhAnh) ? "/images/no-image.png" : p.HinhAnh,
                                loaiSanPham = p.LoaiSanPham != null ? p.LoaiSanPham.TenLoaiSanPham : "Thời trang"
                            })
                            .ToListAsync();

                        if (isAskingQuan)
                        {
                            // LỌC CHẶT CHẼ: Loại bỏ triệt để bất kỳ sản phẩm áo/jacket/khoác nào khi khách đang hỏi mua quần
                            var onlyQuan = products.Where(p => 
                                (p.tenSanPham.ToLower().Contains("quần") || p.loaiSanPham.ToLower().Contains("quần")) &&
                                !p.tenSanPham.ToLower().Contains("áo") &&
                                !p.loaiSanPham.ToLower().Contains("áo") &&
                                !p.loaiSanPham.ToLower().Contains("jacket") &&
                                !p.loaiSanPham.ToLower().Contains("khoác")
                            ).ToList();

                            if (onlyQuan.Any())
                            {
                                return onlyQuan.Cast<object>().ToList();
                            }
                            // Nếu tag bị conflict, không trả về sản phẩm sai mà chuyển xuống Fallback chính xác
                        }
                        else if (isAskingAo)
                        {
                            var onlyAo = products.Where(p => 
                                (p.tenSanPham.ToLower().Contains("áo") || p.loaiSanPham.ToLower().Contains("áo") || p.tenSanPham.ToLower().Contains("polo") || p.tenSanPham.ToLower().Contains("sơ mi") || p.tenSanPham.ToLower().Contains("thun")) &&
                                !p.tenSanPham.ToLower().Contains("quần") &&
                                !p.loaiSanPham.ToLower().Contains("quần")
                            ).ToList();

                            if (onlyAo.Any())
                            {
                                return onlyAo.Cast<object>().ToList();
                            }
                        }
                        else if (products.Any())
                        {
                            return products.Cast<object>().ToList();
                        }
                    }
                }

                // 2. Fallback Keyword Search: Tìm kiếm chính xác tuyệt đối theo nhóm sản phẩm khách hỏi
                var query = _context.SanPhams
                    .AsNoTracking()
                    .Where(p => p.TrangThai == "Đang bán")
                    .Include(p => p.LoaiSanPham)
                    .AsQueryable();

                bool matched = false;
                if (isAskingJean)
                {
                    query = query.Where(p => 
                        (p.TenSanPham.ToLower().Contains("jean") || (p.LoaiSanPham != null && p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("jean"))) &&
                        !p.TenSanPham.ToLower().Contains("áo")
                    );
                    matched = true;
                }
                else if (isAskingQuanTay)
                {
                    query = query.Where(p => 
                        (p.TenSanPham.ToLower().Contains("tây") || p.TenSanPham.ToLower().Contains("sartorial") || (p.LoaiSanPham != null && p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("tây"))) &&
                        !p.TenSanPham.ToLower().Contains("áo")
                    );
                    matched = true;
                }
                else if (isAskingKaki)
                {
                    query = query.Where(p => 
                        (p.TenSanPham.ToLower().Contains("kaki") || p.TenSanPham.ToLower().Contains("khaki") || (p.LoaiSanPham != null && p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("khaki"))) &&
                        !p.TenSanPham.ToLower().Contains("áo")
                    );
                    matched = true;
                }
                else if (isAskingShort)
                {
                    query = query.Where(p => 
                        (p.TenSanPham.ToLower().Contains("short") || (p.LoaiSanPham != null && p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("short"))) &&
                        !p.TenSanPham.ToLower().Contains("áo")
                    );
                    matched = true;
                }
                else if (isAskingQuan)
                {
                    query = query.Where(p => 
                        (p.TenSanPham.ToLower().Contains("quần") || (p.LoaiSanPham != null && p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("quần"))) &&
                        !p.TenSanPham.ToLower().Contains("áo") &&
                        (p.LoaiSanPham == null || (!p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("áo") && !p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("jacket") && !p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("khoác")))
                    );
                    matched = true;
                }
                else if (isAskingKhoac)
                {
                    query = query.Where(p => 
                        p.TenSanPham.ToLower().Contains("khoác") || p.TenSanPham.ToLower().Contains("jacket") || p.TenSanPham.ToLower().Contains("blazer") ||
                        (p.LoaiSanPham != null && (p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("jacket") || p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("blazer") || p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("khoác")))
                    );
                    matched = true;
                }
                else if (isAskingPolo)
                {
                    query = query.Where(p => p.TenSanPham.ToLower().Contains("polo"));
                    matched = true;
                }
                else if (isAskingSoMi)
                {
                    query = query.Where(p => p.TenSanPham.ToLower().Contains("sơ mi"));
                    matched = true;
                }
                else if (isAskingThun)
                {
                    query = query.Where(p => p.TenSanPham.ToLower().Contains("thun") || p.TenSanPham.ToLower().Contains("t-shirt"));
                    matched = true;
                }
                else if (isAskingHoodie)
                {
                    query = query.Where(p => p.TenSanPham.ToLower().Contains("hoodie") || p.TenSanPham.ToLower().Contains("nỉ") || p.TenSanPham.ToLower().Contains("sweater"));
                    matched = true;
                }
                else if (isAskingAo)
                {
                    query = query.Where(p => (p.TenSanPham.ToLower().Contains("áo") || (p.LoaiSanPham != null && p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("áo"))) && !p.TenSanPham.ToLower().Contains("quần"));
                    matched = true;
                }
                else if (uLower.Contains("váy") || uLower.Contains("đầm"))
                {
                    query = query.Where(p => p.TenSanPham.ToLower().Contains("váy") || p.TenSanPham.ToLower().Contains("đầm") || (p.LoaiSanPham != null && p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("váy")));
                    matched = true;
                }
                else if (uLower.Contains("giày") || uLower.Contains("sneaker") || uLower.Contains("dép"))
                {
                    query = query.Where(p => p.TenSanPham.ToLower().Contains("giày") || p.TenSanPham.ToLower().Contains("sneaker") || p.TenSanPham.ToLower().Contains("dép") || (p.LoaiSanPham != null && p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("giày")));
                    matched = true;
                }
                else if (uLower.Contains("mũ") || uLower.Contains("nón") || uLower.Contains("ví") || uLower.Contains("phụ kiện"))
                {
                    query = query.Where(p => p.TenSanPham.ToLower().Contains("mũ") || p.TenSanPham.ToLower().Contains("nón") || p.TenSanPham.ToLower().Contains("ví") || (p.LoaiSanPham != null && p.LoaiSanPham.TenLoaiSanPham.ToLower().Contains("phụ kiện")));
                    matched = true;
                }

                if (matched)
                {
                    var results = await query.Take(4)
                        .Select(p => new
                        {
                            maSanPham = p.MaSanPham,
                            tenSanPham = p.TenSanPham,
                            gia = p.Gia,
                            hinhAnh = string.IsNullOrEmpty(p.HinhAnh) ? "/images/no-image.png" : p.HinhAnh,
                            loaiSanPham = p.LoaiSanPham != null ? p.LoaiSanPham.TenLoaiSanPham : "Thời trang"
                        })
                        .ToListAsync();

                    return results.Cast<object>().ToList();
                }
            }
            catch (Exception)
            {
                // Suppress database exceptions to ensure chat returns text reply even if search fails
            }

            return recommendedProducts;
        }

        /// <summary>
        /// Hàm helper giải mã chuỗi Base64 và trích xuất MimeType.
        /// </summary>
        private void ParseBase64(string base64Input, out string rawBase64, out string mimeType)
        {
            mimeType = "image/jpeg";
            rawBase64 = base64Input;

            if (base64Input.Contains(","))
            {
                var parts = base64Input.Split(',');
                var meta = parts[0];
                rawBase64 = parts[1];

                var mimeIndex = meta.IndexOf("data:");
                var base64Index = meta.IndexOf(";base64");
                if (mimeIndex >= 0 && base64Index > mimeIndex)
                {
                    mimeType = meta.Substring(mimeIndex + 5, base64Index - (mimeIndex + 5));
                }
            }
        }

        /// <summary>
        /// Trả về trạng thái cấu hình Live Camera V-TON hiện tại (Mode A: Decart WebRTC | Mode B: Fal.ai Live Camera | Mode C: Smart Demo Mock).
        /// GET: /api/Ai/VtonConfig
        /// </summary>
        [HttpGet("VtonConfig")]
        [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
        public async Task<IActionResult> GetVtonConfig(CancellationToken cancellationToken)
        {
            var status = await _vtonService.GetRealtimeConfigStatusAsync(cancellationToken);
            return Ok(status);
        }

        /// <summary>
        /// Khởi tạo phiên thử đồ thời gian thực (Live V-TON session).
        /// GET: /api/Ai/VtonSession/{productId}
        /// </summary>
        [HttpGet("VtonSession/{productId:int}")]
        [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
        public async Task<IActionResult> GetVtonSession(int productId, [FromQuery] string? mode = null, CancellationToken cancellationToken = default)
        {
            var session = await _vtonService.CreateLiveSessionAsync(productId, mode, cancellationToken);
            return Ok(session);
        }

        /// <summary>
        /// Khởi tạo phiên thử đồ thời gian thực qua query string.
        /// GET: /api/Ai/VtonSession?productId=0
        /// </summary>
        [HttpGet("VtonSession")]
        [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
        public async Task<IActionResult> GetVtonSessionQuery([FromQuery] int productId = 0, [FromQuery] string? mode = null, CancellationToken cancellationToken = default)
        {
            var session = await _vtonService.CreateLiveSessionAsync(productId, mode, cancellationToken);
            return Ok(session);
        }

        /// <summary>
        /// Khởi tạo phiên thử đồ thời gian thực qua POST (hỗ trợ cả JSON body lẫn empty body).
        /// POST: /api/Ai/VtonSession và POST: /api/Ai/VtonSession/{productId}
        /// </summary>
        [HttpPost("VtonSession")]
        [HttpPost("VtonSession/{routeProductId:int}")]
        [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
        public async Task<IActionResult> CreateVtonSession(
            int routeProductId = 0,
            [FromQuery] int productId = 0,
            [FromQuery] string? mode = null,
            CancellationToken cancellationToken = default)
        {
            int effectiveProductId = routeProductId > 0 ? routeProductId : productId;
            string? effectiveMode = mode;

            if (Request.ContentLength is > 0
                || (Request.ContentType?.Contains("json", StringComparison.OrdinalIgnoreCase) ?? false))
            {
                try
                {
                    var bodyReq = await System.Text.Json.JsonSerializer.DeserializeAsync<VtonSessionCreateRequest>(
                        Request.Body,
                        new System.Text.Json.JsonSerializerOptions { PropertyNameCaseInsensitive = true },
                        cancellationToken);

                    if (bodyReq != null)
                    {
                        if (bodyReq.ProductId > 0)
                        {
                            effectiveProductId = bodyReq.ProductId;
                        }

                        if (!string.IsNullOrWhiteSpace(bodyReq.PreferredMode))
                        {
                            effectiveMode = bodyReq.PreferredMode;
                        }
                    }
                }
                catch
                {
                    // Bỏ qua nếu client gửi POST không kèm body JSON
                }
            }

            var session = await _vtonService.CreateLiveSessionAsync(effectiveProductId, effectiveMode, cancellationToken);
            return Ok(session);
        }

        /// <summary>
        /// Xử lý thử đồ AI qua khung hình Camera trực tiếp hoặc ảnh tĩnh (Fal.ai CatVTON / IDM-VTON / FASHN v1.5).
        /// POST: /api/Ai/TryOn | /api/Ai/StaticTryOn | /api/Ai/VtonStatic
        /// </summary>
        [HttpPost("TryOn")]
        [HttpPost("StaticTryOn")]
        [HttpPost("VtonStatic")]
        public async Task<IActionResult> ProcessStaticTryOn([FromBody] VtonTryOnRequest? request, CancellationToken cancellationToken)
        {
            if (request == null)
            {
                return BadRequest(new { success = false, message = "Dữ liệu yêu cầu không hợp lệ." });
            }

            var result = await _vtonService.ProcessStaticTryOnAsync(request, cancellationToken);
            return Ok(result);
        }

        /// <summary>
        /// Lấy danh sách sản phẩm trang phục để đổi nhanh ngay trong phòng thử đồ ảo Camera.
        /// GET: /api/Ai/QuickWardrobe
        /// </summary>
        [HttpGet("QuickWardrobe")]
        public async Task<IActionResult> GetQuickWardrobe(CancellationToken cancellationToken)
        {
            try
            {
                var rawItems = await _context.SanPhams
                    .AsNoTracking()
                    .Where(p => !string.IsNullOrEmpty(p.HinhAnh) && (p.TrangThai == "Đang bán" || p.TrangThai == "DangBan"))
                    .OrderByDescending(p => p.MaSanPham)
                    .Take(36)
                    .Select(p => new
                    {
                        p.MaSanPham,
                        p.TenSanPham,
                        p.Gia,
                        p.HinhAnh,
                        CategoryName = p.LoaiSanPham != null ? p.LoaiSanPham.TenLoaiSanPham : null
                    })
                    .ToListAsync(cancellationToken);

                static bool IsNonGarmentAccessory(string? name, string? cat)
                {
                    var text = $"{name} {cat}".ToLowerInvariant();
                    return text.Contains("giày")
                        || text.Contains("sneaker")
                        || text.Contains("loafer")
                        || text.Contains("boots")
                        || text.Contains("sandal")
                        || text.Contains("dép")
                        || text.Contains("ví da")
                        || text.Contains("dây lưng")
                        || text.Contains("thắt lưng")
                        || text.Contains("tất")
                        || text.Contains("cà vạt");
                }

                var wearable = rawItems
                    .Where(p => !IsNonGarmentAccessory(p.TenSanPham, p.CategoryName))
                    .Take(12)
                    .ToList();

                if (wearable.Count == 0)
                {
                    wearable = rawItems.Take(12).ToList();
                }

                var list = wearable.Select(p =>
                {
                    var (clothType, idmCategory, _) = VtonService.ResolveGarmentCategories(null, null, p.TenSanPham, p.CategoryName);
                    return new
                    {
                        id = p.MaSanPham,
                        name = p.TenSanPham,
                        price = p.Gia.ToString("N0") + " đ",
                        imageUrl = string.IsNullOrWhiteSpace(p.HinhAnh) ? "/images/no-image.png" : p.HinhAnh,
                        category = idmCategory,
                        clothType = clothType
                    };
                }).ToList();

                return Ok(list);
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Lỗi nạp tủ đồ: " + ex.Message });
            }
        }

        /// <summary>
        /// Lấy credential Decart AI mới nhất từ cấu hình hệ thống (Admin) để phục vụ luồng WebRTC thời gian thực,
        /// đồng thời trả kèm trạng thái Fal.ai dự phòng để virtual-tryon.js tự động chuyển sang Fal.ai Live Camera khi cần.
        /// GET: /api/Ai/DecartKey
        /// </summary>
        [HttpGet("DecartKey")]
        [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
        public async Task<IActionResult> GetDecartKey(CancellationToken cancellationToken)
        {
            var falKey = await _vtonService.GetFalApiKeyAsync();
            bool falConfigured = !string.IsNullOrWhiteSpace(falKey);
            string fallbackMode = falConfigured ? "fal.ai" : "mock";

            var storedKey = await _vtonService.GetEffectiveDecartApiKeyAsync();
            if (string.IsNullOrWhiteSpace(storedKey))
            {
                return Ok(new
                {
                    key = string.Empty,
                    isConfigured = false,
                    falConfigured = falConfigured,
                    activeMode = fallbackMode,
                    fallbackMode = fallbackMode,
                    error = falConfigured
                        ? "Chưa thiết lập Decart_API_Key — hệ thống sẵn sàng chạy chế độ Fal.ai Real-Time Camera VTON."
                        : "Hệ thống chưa được thiết lập Decart_API_Key hoặc Fal_API_Key. Vui lòng cập nhật trong Admin > Cấu hình API Keys (/CauHinhs)."
                });
            }

            // Nếu là API key chuẩn (dct_...), đổi sang ephemeral client token ngắn hạn để xác thực key và bảo mật key gốc
            if (storedKey.StartsWith("dct_", StringComparison.OrdinalIgnoreCase))
            {
                var tokenResult = await _vtonService.MintDecartClientTokenAsync(storedKey, cancellationToken);
                if (tokenResult.Success)
                {
                    return Ok(new
                    {
                        key = tokenResult.Token,
                        isConfigured = true,
                        isEphemeral = true,
                        falConfigured = falConfigured,
                        activeMode = "decart",
                        fallbackMode = fallbackMode
                    });
                }

                if (tokenResult.IsUnauthorized)
                {
                    return BadRequest(new
                    {
                        key = string.Empty,
                        isConfigured = true,
                        falConfigured = falConfigured,
                        activeMode = fallbackMode,
                        fallbackMode = fallbackMode,
                        error = falConfigured
                            ? "Decart API Key hiện tại đã hết hạn — tự động chuyển sang Fal.ai Real-Time Camera VTON."
                            : "Decart API Key hiện tại không hợp lệ hoặc đã hết hạn. Vui lòng cập nhật key mới trong Admin > Cấu hình API Keys (/CauHinhs)."
                    });
                }

                return StatusCode(502, new
                {
                    key = string.Empty,
                    isConfigured = true,
                    falConfigured = falConfigured,
                    activeMode = fallbackMode,
                    fallbackMode = fallbackMode,
                    error = tokenResult.ErrorMessage
                });
            }

            return Ok(new
            {
                key = storedKey,
                isConfigured = true,
                isEphemeral = false,
                falConfigured = falConfigured,
                activeMode = "decart",
                fallbackMode = fallbackMode
            });
        }

        private async Task<(NguoiDung? User, string? SessionKey)> ResolveBodyProfileOwnerAsync(bool ensureGuestKey = false)
        {
            NguoiDung? user = null;
            var username = HttpContext.Session.GetString("AdminUser");
            if (!string.IsNullOrEmpty(username))
            {
                user = await _context.NguoiDungs
                    .Include(u => u.TaiKhoan)
                    .FirstOrDefaultAsync(u => u.TaiKhoan != null && u.TaiKhoan.TenDangNhap == username);
            }

            var sessionKey = HttpContext.Session.GetString("TryOn3DSessionKey")
                             ?? Request.Cookies["TryOn3DSessionKey"];

            if (user == null && string.IsNullOrWhiteSpace(sessionKey) && ensureGuestKey)
            {
                sessionKey = Guid.NewGuid().ToString("N");
                HttpContext.Session.SetString("TryOn3DSessionKey", sessionKey);
                Response.Cookies.Append("TryOn3DSessionKey", sessionKey, new CookieOptions
                {
                    HttpOnly = true,
                    IsEssential = true,
                    SameSite = SameSiteMode.Lax,
                    Expires = DateTimeOffset.UtcNow.AddDays(30)
                });
            }

            return (user, sessionKey);
        }

        /// <summary>
        /// GET: /api/tryon3d/body-profile
        /// Lấy hồ sơ vóc dáng 3D của khách hàng hoặc khách vãng lai theo Cookie/Session.
        /// </summary>
        [HttpGet("/api/tryon3d/body-profile")]
        public async Task<IActionResult> GetBodyProfile()
        {
            var (user, sessionKey) = await ResolveBodyProfileOwnerAsync(ensureGuestKey: false);

            HoSoVocDang? profile = null;
            if (user != null)
            {
                profile = await _context.HoSoVocDangs
                    .AsNoTracking()
                    .OrderByDescending(h => h.NgayCapNhat)
                    .FirstOrDefaultAsync(h => h.MaNguoiDung == user.MaNguoiDung);
            }
            if (profile == null && !string.IsNullOrWhiteSpace(sessionKey))
            {
                profile = await _context.HoSoVocDangs
                    .AsNoTracking()
                    .OrderByDescending(h => h.NgayCapNhat)
                    .FirstOrDefaultAsync(h => h.SessionKey == sessionKey);
            }

            if (profile == null)
            {
                string defaultGender = (user?.GioiTinh == "Nữ" || user?.GioiTinh == "Nu") ? "female" : "male";
                decimal h = user?.ChieuCao is > 0 ? (decimal)user.ChieuCao.Value : 170m;
                decimal w = user?.CanNang is > 0 ? (decimal)user.CanNang.Value : 65m;

                return Ok(new
                {
                    success = true,
                    isDefault = true,
                    isAuthenticated = user != null,
                    profile = new
                    {
                        gioiTinh = defaultGender,
                        chieuCaoCm = h,
                        canNangKg = w,
                        rongVaiCm = 42m,
                        vongNgucCm = 92m,
                        vongEoCm = 76m,
                        vongHongCm = 94m,
                        maMauDaHex = "#E5B89B",
                        morphTargetsJson = "{\"Fat\":0,\"Thin\":0,\"ShoulderWidth\":0.25,\"ChestSize\":0.27,\"WaistWidth\":0.25,\"HipWidth\":0.29}",
                        nguonDuLieu = "default",
                        ngayCapNhat = DateTime.Now
                    }
                });
            }

            return Ok(new
            {
                success = true,
                isDefault = false,
                isAuthenticated = user != null,
                profile = new
                {
                    gioiTinh = profile.GioiTinh,
                    chieuCaoCm = profile.ChieuCaoCm,
                    canNangKg = profile.CanNangKg,
                    rongVaiCm = profile.RongVaiCm,
                    vongNgucCm = profile.VongNgucCm,
                    vongEoCm = profile.VongEoCm,
                    vongHongCm = profile.VongHongCm,
                    maMauDaHex = profile.MaMauDaHex,
                    morphTargetsJson = profile.MorphTargetsJson,
                    nguonDuLieu = profile.NguonDuLieu,
                    ngayCapNhat = profile.NgayCapNhat
                }
            });
        }

        /// <summary>
        /// POST: /api/tryon3d/body-profile
        /// Lưu hồ sơ vóc dáng 3D cho khách hàng hoặc khách vãng lai.
        /// </summary>
        [HttpPost("/api/tryon3d/body-profile")]
        public async Task<IActionResult> SaveBodyProfile([FromBody] BodyProfileDto? dto)
        {
            if (dto == null)
            {
                return BadRequest(new { success = false, message = "Dữ liệu hồ sơ vóc dáng không hợp lệ." });
            }

            var (user, sessionKey) = await ResolveBodyProfileOwnerAsync(ensureGuestKey: true);

            HoSoVocDang? profile = null;
            if (user != null)
            {
                profile = await _context.HoSoVocDangs
                    .OrderByDescending(h => h.NgayCapNhat)
                    .FirstOrDefaultAsync(h => h.MaNguoiDung == user.MaNguoiDung);
            }
            else if (!string.IsNullOrWhiteSpace(sessionKey))
            {
                profile = await _context.HoSoVocDangs
                    .OrderByDescending(h => h.NgayCapNhat)
                    .FirstOrDefaultAsync(h => h.SessionKey == sessionKey);
            }

            if (profile == null)
            {
                profile = new HoSoVocDang
                {
                    MaNguoiDung = user?.MaNguoiDung,
                    SessionKey = user == null ? sessionKey : null
                };
                _context.HoSoVocDangs.Add(profile);
            }

            profile.GioiTinh = string.IsNullOrWhiteSpace(dto.GioiTinh) ? "male" : dto.GioiTinh.Trim();
            profile.ChieuCaoCm = Math.Clamp(dto.ChieuCaoCm, 120m, 230m);
            profile.CanNangKg = Math.Clamp(dto.CanNangKg, 30m, 200m);
            profile.RongVaiCm = Math.Clamp(dto.RongVaiCm, 25m, 70m);
            profile.VongNgucCm = Math.Clamp(dto.VongNgucCm, 55m, 160m);
            profile.VongEoCm = Math.Clamp(dto.VongEoCm, 45m, 160m);
            profile.VongHongCm = Math.Clamp(dto.VongHongCm, 60m, 170m);
            profile.MaMauDaHex = string.IsNullOrWhiteSpace(dto.MaMauDaHex) ? "#E5B89B" : dto.MaMauDaHex.Trim();
            profile.MorphTargetsJson = string.IsNullOrWhiteSpace(dto.MorphTargetsJson) ? "{}" : dto.MorphTargetsJson;
            profile.NguonDuLieu = string.IsNullOrWhiteSpace(dto.NguonDuLieu) ? "slider" : dto.NguonDuLieu.Trim();
            profile.NgayCapNhat = DateTime.Now;

            if (user != null)
            {
                user.ChieuCao = (double)profile.ChieuCaoCm;
                user.CanNang = (double)profile.CanNangKg;
                _context.NguoiDungs.Update(user);
            }

            await _context.SaveChangesAsync();

            return Ok(new
            {
                success = true,
                isAuthenticated = user != null,
                savedScope = user != null ? "database" : "browser",
                message = user != null
                    ? "Đã lưu hồ sơ số đo vào tài khoản của bạn!"
                    : "Đã lưu số đo trên trình duyệt này!",
                profile = new
                {
                    gioiTinh = profile.GioiTinh,
                    chieuCaoCm = profile.ChieuCaoCm,
                    canNangKg = profile.CanNangKg,
                    rongVaiCm = profile.RongVaiCm,
                    vongNgucCm = profile.VongNgucCm,
                    vongEoCm = profile.VongEoCm,
                    vongHongCm = profile.VongHongCm,
                    maMauDaHex = profile.MaMauDaHex,
                    morphTargetsJson = profile.MorphTargetsJson,
                    nguonDuLieu = profile.NguonDuLieu,
                    ngayCapNhat = profile.NgayCapNhat
                }
            });
        }
    }
}
