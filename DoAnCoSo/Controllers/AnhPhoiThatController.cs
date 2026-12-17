using DoAnCoSo.Data;
using DoAnCoSo.Filters;
using DoAnCoSo.Models;
using DoAnCoSo.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DoAnCoSo.Controllers
{
    /// <summary>
    /// Admin quản lý ảnh cho "Chế độ ảnh thật" của Phòng thử đồ:
    /// mỗi ảnh là người mẫu mặc một cặp Áo + Quần (hoặc một bộ Đầm). Khách bấm món nào
    /// thì phòng thử đồ hiện đúng ảnh của bộ đó (giống video "Maison Edit").
    /// </summary>
    [AdminAuthorize]
    public class AnhPhoiThatController : Controller
    {
        private static readonly string[] AllowedExt = { ".jpg", ".jpeg", ".png", ".webp" };
        private const long MaxImageBytes = 10 * 1024 * 1024;

        private readonly ApplicationDbContext _context;
        private readonly IWebHostEnvironment _env;

        public AnhPhoiThatController(ApplicationDbContext context, IWebHostEnvironment env)
        {
            _context = context;
            _env = env;
        }

        // GET: /AnhPhoiThat
        public async Task<IActionResult> Index()
        {
            var photos = await TryOnPhotoService.GetAllAsync(_context);
            var options = await LoadProductOptionsAsync();
            ViewBag.ProductOptions = options;
            ViewBag.ProductMap = options.ToDictionary(o => o.Id);

            var cfg = await _context.CauHinhHeThongs.AsNoTracking()
                .Where(c => c.Key.StartsWith("TryOn_Hf_") || c.Key.StartsWith("TryOn_BaseModel_"))
                .ToListAsync();
            string Get(string k) => cfg.FirstOrDefault(c => c.Key == k)?.Value ?? "";
            ViewBag.HfEnabled = string.Equals(Get("TryOn_Hf_Enabled"), "true", StringComparison.OrdinalIgnoreCase);
            ViewBag.HfHasToken = !string.IsNullOrWhiteSpace(Get("TryOn_Hf_Token"));
            ViewBag.HfSpace = string.IsNullOrWhiteSpace(Get("TryOn_Hf_Space")) ? HfTryOnService.DefaultSpace : Get("TryOn_Hf_Space");
            ViewBag.BaseMale = Get("TryOn_BaseModel_male");
            ViewBag.BaseFemale = Get("TryOn_BaseModel_female");
            ViewBag.AiExcluded = await TryOnPhotoService.GetAiExcludedIdsAsync(_context);
            return View(photos.OrderBy(p => p.Gender).ThenBy(p => p.NgayTao).ToList());
        }

        // POST: /AnhPhoiThat/Upload
        [HttpPost]
        [ValidateAntiForgeryToken]
        [RequestSizeLimit(12 * 1024 * 1024)]
        public async Task<IActionResult> Upload(string? gender, int? topId, int? bottomId, int? fullId, IFormFile? imageFile)
        {
            gender = gender == "male" ? "male" : "female";
            if (fullId.HasValue) { topId = null; bottomId = null; }

            if (!fullId.HasValue && !topId.HasValue && !bottomId.HasValue)
            {
                TempData["ErrorMessage"] = "Hãy chọn áo + quần (hoặc một bộ đầm) cho ảnh này.";
                return RedirectToAction(nameof(Index));
            }
            if (imageFile == null || imageFile.Length == 0)
            {
                TempData["ErrorMessage"] = "Hãy chọn ảnh người mẫu để tải lên.";
                return RedirectToAction(nameof(Index));
            }

            var options = await LoadProductOptionsAsync();
            bool Valid(int? id, string slot) => !id.HasValue || options.Any(o => o.Id == id.Value && o.Group == slot);
            if (!Valid(topId, "top") || !Valid(bottomId, "bottom") || !Valid(fullId, "full_body"))
            {
                TempData["ErrorMessage"] = "Sản phẩm đã chọn không hợp lệ hoặc chưa bật thử đồ 3D.";
                return RedirectToAction(nameof(Index));
            }

            var saved = await SaveImageAsync(imageFile, "tryon-photos", "photo");
            if (saved == null)
            {
                TempData["ErrorMessage"] = "Ảnh phải là JPG, PNG hoặc WEBP và nhỏ hơn 10 MB.";
                return RedirectToAction(nameof(Index));
            }

            var photos = await TryOnPhotoService.GetAllAsync(_context);
            // Cùng giới tính + cùng bộ đồ thì thay ảnh cũ
            var dup = photos.FirstOrDefault(p => p.Gender == gender && p.TopId == topId && p.BottomId == bottomId && p.FullId == fullId);
            if (dup != null)
            {
                TryDeleteUploadedImage(dup.Image);
                dup.Image = saved;
                dup.NgayTao = DateTime.Now;
                TempData["SuccessMessage"] = "Đã thay ảnh cho bộ đồ này.";
            }
            else
            {
                photos.Add(new TryOnPhoto { Gender = gender, TopId = topId, BottomId = bottomId, FullId = fullId, Image = saved });
                TempData["SuccessMessage"] = "Đã thêm ảnh phối thật.";
            }
            await TryOnPhotoService.SaveAllAsync(_context, photos);
            TempData["LastGender"] = gender;
            return RedirectToAction(nameof(Index));
        }

        // POST: /AnhPhoiThat/SaveAi  (cài đặt tự tạo ảnh bằng AI miễn phí - Hugging Face)
        [HttpPost]
        [ValidateAntiForgeryToken]
        [RequestSizeLimit(24 * 1024 * 1024)]
        public async Task<IActionResult> SaveAi(bool hfEnabled, string? hfToken, bool clearToken, string? hfSpace,
            IFormFile? baseMale, IFormFile? baseFemale)
        {
            await SetConfigAsync("TryOn_Hf_Enabled", hfEnabled ? "true" : "false", "Tự tạo ảnh phối thật bằng AI miễn phí (Hugging Face)");
            if (clearToken)
                await SetConfigAsync("TryOn_Hf_Token", "", "Token Hugging Face (tùy chọn, giúp có nhiều lượt GPU hơn)");
            else if (!string.IsNullOrWhiteSpace(hfToken))
                await SetConfigAsync("TryOn_Hf_Token", hfToken.Trim(), "Token Hugging Face (tùy chọn, giúp có nhiều lượt GPU hơn)");
            var space = string.IsNullOrWhiteSpace(hfSpace) ? HfTryOnService.DefaultSpace : hfSpace.Trim();
            await SetConfigAsync("TryOn_Hf_Space", space, "Tên Space thử đồ trên Hugging Face (mặc định levihsu/OOTDiffusion)");

            var errors = new List<string>();
            foreach (var (gender, file) in new[] { ("male", baseMale), ("female", baseFemale) })
            {
                if (file == null || file.Length == 0) continue;
                var saved = await SaveImageAsync(file, "tryon-base", $"base_{gender}");
                if (saved == null) { errors.Add($"Ảnh người mẫu gốc {(gender == "male" ? "nam" : "nữ")} không hợp lệ (JPG/PNG/WEBP, dưới 10 MB)."); continue; }
                await SetConfigAsync($"TryOn_BaseModel_{gender}", saved, $"Ảnh người mẫu gốc ({gender}) cho AI thử đồ");
            }

            await _context.SaveChangesAsync();
            if (errors.Count > 0) TempData["ErrorMessage"] = string.Join(" ", errors);
            TempData["SuccessMessage"] = "Đã lưu cài đặt ảnh AI.";
            return RedirectToAction(nameof(Index));
        }

        private async Task SetConfigAsync(string key, string value, string description)
        {
            var row = await _context.CauHinhHeThongs.FirstOrDefaultAsync(c => c.Key == key);
            if (row == null)
                _context.CauHinhHeThongs.Add(new CauHinhHeThong { Key = key, Value = value, Description = description });
            else
                row.Value = value;
        }

        // POST: /AnhPhoiThat/SaveExclude  (sản phẩm không dùng AI tự tạo ảnh)
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> SaveExclude(List<int>? excludeIds)
        {
            await TryOnPhotoService.SaveAiExcludedIdsAsync(_context, excludeIds ?? new List<int>());
            TempData["SuccessMessage"] = $"Đã lưu: {excludeIds?.Count ?? 0} sản phẩm sẽ xem bằng 3D thay vì AI.";
            return RedirectToAction(nameof(Index));
        }

        // POST: /AnhPhoiThat/Delete/{id}
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> Delete(string id)
        {
            var photos = await TryOnPhotoService.GetAllAsync(_context);
            var p = photos.FirstOrDefault(x => x.Id == id);
            if (p != null)
            {
                photos.Remove(p);
                TryDeleteUploadedImage(p.Image);
                await TryOnPhotoService.SaveAllAsync(_context, photos);
                TempData["SuccessMessage"] = "Đã xóa ảnh.";
            }
            return RedirectToAction(nameof(Index));
        }

        /// <summary>Sản phẩm đang bán và được thử 3D, chia theo vị trí mặc (giống danh mục trong phòng thử đồ).</summary>
        private async Task<List<LookbookProductOption>> LoadProductOptionsAsync()
        {
            var products = await _context.SanPhams.AsNoTracking()
                .Include(s => s.LoaiSanPham)
                .Where(s => s.ChoPhepThu3D && (s.TrangThai == "Đang bán" || s.TrangThai == "DangBan"))
                .OrderBy(s => s.TenSanPham)
                .ToListAsync();

            return products.Select(p =>
            {
                var (_, defSlot, _, _, _, _) = TryOn3DSeedHelper.Classify(p.TenSanPham, p.LoaiSanPham?.TenLoaiSanPham, p.MoTa);
                var slot = string.IsNullOrWhiteSpace(p.ViTriMac3D) ? (defSlot ?? "top") : p.ViTriMac3D;
                return new LookbookProductOption
                {
                    Id = p.MaSanPham,
                    Name = p.TenSanPham,
                    Price = p.Gia,
                    Image = string.IsNullOrWhiteSpace(p.HinhAnh) ? "/images/no-image.png" : p.HinhAnh,
                    Group = slot
                };
            }).ToList();
        }

        private async Task<string?> SaveImageAsync(IFormFile file, string subFolder, string prefix)
        {
            var ext = Path.GetExtension(file.FileName).ToLowerInvariant();
            if (!AllowedExt.Contains(ext) || file.Length > MaxImageBytes) return null;
            if (!(file.ContentType?.StartsWith("image/", StringComparison.OrdinalIgnoreCase) ?? false)) return null;

            var folder = Path.Combine(_env.WebRootPath, "images", subFolder);
            Directory.CreateDirectory(folder);
            var name = $"{prefix}_{Guid.NewGuid():N}{ext}";
            await using (var fs = new FileStream(Path.Combine(folder, name), FileMode.Create))
            {
                await file.CopyToAsync(fs);
            }
            return $"/images/{subFolder}/{name}";
        }

        private void TryDeleteUploadedImage(string? path)
        {
            if (string.IsNullOrWhiteSpace(path) || !path.StartsWith("/images/tryon-photos/photo_", StringComparison.OrdinalIgnoreCase)) return;
            var full = Path.Combine(_env.WebRootPath, "images", "tryon-photos", Path.GetFileName(path));
            try { if (System.IO.File.Exists(full)) System.IO.File.Delete(full); } catch (IOException) { }
        }
    }
}
