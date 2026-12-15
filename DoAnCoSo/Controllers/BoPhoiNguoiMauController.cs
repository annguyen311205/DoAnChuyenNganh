using DoAnCoSo.Data;
using DoAnCoSo.Filters;
using DoAnCoSo.Models;
using DoAnCoSo.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DoAnCoSo.Controllers
{
    /// <summary>
    /// Admin quản lý "Bộ phối người mẫu" (Lookbook trong Phòng thử đồ 3D):
    /// ảnh người mẫu mặc đồ + 3 điểm ghim Áo / Quần / Giày-Phụ kiện.
    /// </summary>
    [AdminAuthorize]
    public class BoPhoiNguoiMauController : Controller
    {
        private static readonly string[] AllowedExt = { ".jpg", ".jpeg", ".png", ".webp" };
        private const long MaxImageBytes = 10 * 1024 * 1024;

        private readonly ApplicationDbContext _context;
        private readonly IWebHostEnvironment _env;

        public BoPhoiNguoiMauController(ApplicationDbContext context, IWebHostEnvironment env)
        {
            _context = context;
            _env = env;
        }

        // GET: /BoPhoiNguoiMau
        public async Task<IActionResult> Index()
        {
            var looks = await LookbookLookService.GetAllAsync(_context);
            var ids = looks.SelectMany(l => new[] { l.TopId, l.BottomId, l.AccId }).Where(i => i.HasValue).Select(i => i!.Value).Distinct().ToList();
            ViewBag.Products = await _context.SanPhams.AsNoTracking()
                .Where(s => ids.Contains(s.MaSanPham))
                .ToDictionaryAsync(s => s.MaSanPham);
            return View(looks);
        }

        // GET: /BoPhoiNguoiMau/Edit/{id}  (id rỗng = thêm mới)
        public async Task<IActionResult> Edit(string? id)
        {
            var looks = await LookbookLookService.GetAllAsync(_context);
            var look = string.IsNullOrEmpty(id) ? new LookbookLook() : looks.FirstOrDefault(l => l.Id == id);
            if (look == null) return NotFound();
            await LoadProductListsAsync();
            ViewBag.IsNew = string.IsNullOrEmpty(id);
            return View(look);
        }

        // POST: /BoPhoiNguoiMau/Edit
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> Edit(LookbookLook model, IFormFile? imageFile, bool isNew)
        {
            if (string.IsNullOrWhiteSpace(model.Title))
                ModelState.AddModelError(nameof(model.Title), "Vui lòng nhập tên bộ phối.");

            if (imageFile != null && imageFile.Length > 0)
            {
                var saved = await SaveImageAsync(imageFile);
                if (saved == null)
                    ModelState.AddModelError("", "Ảnh phải là JPG, PNG hoặc WEBP và nhỏ hơn 10 MB.");
                else
                {
                    if (!isNew) TryDeleteUploadedImage(model.Image);
                    model.Image = saved;
                }
            }
            if (string.IsNullOrWhiteSpace(model.Image))
                ModelState.AddModelError("", "Vui lòng tải lên ảnh người mẫu.");

            if (!model.TopId.HasValue && !model.BottomId.HasValue && !model.AccId.HasValue)
                ModelState.AddModelError("", "Vui lòng chọn ít nhất một sản phẩm cho bộ phối.");

            model.TopPinTop = Clamp(model.TopPinTop); model.TopPinLeft = Clamp(model.TopPinLeft);
            model.BottomPinTop = Clamp(model.BottomPinTop); model.BottomPinLeft = Clamp(model.BottomPinLeft);
            model.AccPinTop = Clamp(model.AccPinTop); model.AccPinLeft = Clamp(model.AccPinLeft);
            model.Title = model.Title?.Trim() ?? "";
            model.Tagline = model.Tagline?.Trim() ?? "";
            model.Vibe = model.Vibe?.Trim() ?? "";

            if (!ModelState.IsValid)
            {
                await LoadProductListsAsync();
                ViewBag.IsNew = isNew;
                return View(model);
            }

            var looks = await LookbookLookService.GetAllAsync(_context);
            var idx = looks.FindIndex(l => l.Id == model.Id);
            if (isNew || idx < 0)
            {
                model.Id = Guid.NewGuid().ToString("N")[..8];
                looks.Add(model);
            }
            else
            {
                looks[idx] = model;
            }
            await LookbookLookService.SaveAllAsync(_context, looks);
            TempData["SuccessMessage"] = $"Đã lưu bộ phối \"{model.Title}\".";
            return RedirectToAction(nameof(Index));
        }

        // POST: /BoPhoiNguoiMau/Delete/{id}
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> Delete(string id)
        {
            var looks = await LookbookLookService.GetAllAsync(_context);
            var look = looks.FirstOrDefault(l => l.Id == id);
            if (look != null)
            {
                looks.Remove(look);
                TryDeleteUploadedImage(look.Image);
                await LookbookLookService.SaveAllAsync(_context, looks);
                TempData["SuccessMessage"] = $"Đã xóa bộ phối \"{look.Title}\".";
            }
            return RedirectToAction(nameof(Index));
        }

        // POST: /BoPhoiNguoiMau/ToggleVisible/{id}
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> ToggleVisible(string id)
        {
            var looks = await LookbookLookService.GetAllAsync(_context);
            var look = looks.FirstOrDefault(l => l.Id == id);
            if (look != null)
            {
                look.HienThi = !look.HienThi;
                await LookbookLookService.SaveAllAsync(_context, looks);
            }
            return RedirectToAction(nameof(Index));
        }

        // POST: /BoPhoiNguoiMau/Move/{id}?dir=-1|1
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> Move(string id, int dir)
        {
            var looks = await LookbookLookService.GetAllAsync(_context);
            var i = looks.FindIndex(l => l.Id == id);
            var j = i + Math.Sign(dir);
            if (i >= 0 && j >= 0 && j < looks.Count)
            {
                (looks[i], looks[j]) = (looks[j], looks[i]);
                await LookbookLookService.SaveAllAsync(_context, looks);
            }
            return RedirectToAction(nameof(Index));
        }

        private static decimal Clamp(decimal v) => Math.Min(100m, Math.Max(0m, Math.Round(v, 2)));

        private async Task LoadProductListsAsync()
        {
            var products = await _context.SanPhams.AsNoTracking()
                .Include(s => s.LoaiSanPham).ThenInclude(l => l!.LoaiCha)
                .Where(s => s.TrangThai == "Đang bán" || s.TrangThai == "DangBan")
                .OrderBy(s => s.TenSanPham)
                .Select(s => new
                {
                    s.MaSanPham,
                    s.TenSanPham,
                    s.Gia,
                    s.HinhAnh,
                    Loai = s.LoaiSanPham != null ? s.LoaiSanPham.TenLoaiSanPham : "",
                    LoaiCha = s.LoaiSanPham != null && s.LoaiSanPham.LoaiCha != null ? s.LoaiSanPham.LoaiCha.TenLoaiSanPham : ""
                })
                .ToListAsync();

            bool Is(string a, string b, string kw) => a.Contains(kw, StringComparison.OrdinalIgnoreCase) || b.Contains(kw, StringComparison.OrdinalIgnoreCase);
            var items = products.Select(p => new LookbookProductOption
            {
                Id = p.MaSanPham,
                Name = p.TenSanPham,
                Price = p.Gia,
                Image = p.HinhAnh ?? "/images/no-image.png",
                Group = Is(p.Loai, p.LoaiCha, "Quần") && !Is(p.Loai, p.LoaiCha, "Lót") ? "bottom"
                      : Is(p.Loai, p.LoaiCha, "Áo") || Is(p.Loai, p.LoaiCha, "Đầm") || Is(p.Loai, p.LoaiCha, "Váy") ? "top"
                      : "acc"
            }).ToList();
            ViewBag.ProductOptions = items;
        }

        private async Task<string?> SaveImageAsync(IFormFile file)
        {
            var ext = Path.GetExtension(file.FileName).ToLowerInvariant();
            if (!AllowedExt.Contains(ext) || file.Length > MaxImageBytes) return null;
            if (!(file.ContentType?.StartsWith("image/", StringComparison.OrdinalIgnoreCase) ?? false)) return null;

            var folder = Path.Combine(_env.WebRootPath, "images", "lookbooks");
            Directory.CreateDirectory(folder);
            var name = $"look_{Guid.NewGuid():N}{ext}";
            await using (var fs = new FileStream(Path.Combine(folder, name), FileMode.Create))
            {
                await file.CopyToAsync(fs);
            }
            return $"/images/lookbooks/{name}";
        }

        /// <summary>Chỉ xóa ảnh do admin tải lên (thư mục /images/lookbooks/look_*), không đụng ảnh mặc định.</summary>
        private void TryDeleteUploadedImage(string? path)
        {
            if (string.IsNullOrWhiteSpace(path) || !path.StartsWith("/images/lookbooks/look_", StringComparison.OrdinalIgnoreCase)) return;
            var full = Path.Combine(_env.WebRootPath, "images", "lookbooks", Path.GetFileName(path));
            try { if (System.IO.File.Exists(full)) System.IO.File.Delete(full); } catch (IOException) { }
        }
    }

    public class LookbookProductOption
    {
        public int Id { get; set; }
        public string Name { get; set; } = "";
        public decimal Price { get; set; }
        public string Image { get; set; } = "";
        public string Group { get; set; } = "acc";
    }
}
