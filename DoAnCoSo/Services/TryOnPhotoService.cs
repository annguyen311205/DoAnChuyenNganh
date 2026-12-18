using System.Text.Json;
using DoAnCoSo.Data;
using DoAnCoSo.Models;
using Microsoft.EntityFrameworkCore;

namespace DoAnCoSo.Services
{
    /// <summary>Đọc / ghi danh sách ảnh "Chế độ ảnh thật" của Phòng thử đồ (JSON trong CauHinhHeThong).</summary>
    public static class TryOnPhotoService
    {
        public const string ConfigKey = "TryOn_PhotoLooks";
        public const string ExcludeKey = "TryOn_Hf_ExcludeIds";

        /// <summary>Loại phom 3D mà AI miễn phí hay làm hỏng (áo khoác nhiều lớp) → mặc định không cho AI tạo ảnh.</summary>
        private static readonly string[] DefaultExcludedMeshes = { "Top_Blazer", "Top_Jacket" };

        /// <summary>
        /// Danh sách mã sản phẩm KHÔNG dùng AI tự tạo ảnh (khách bấm sẽ được mời xem bằng 3D).
        /// Admin chưa lưu lần nào thì mặc định là các sản phẩm blazer / áo khoác.
        /// </summary>
        public static async Task<HashSet<int>> GetAiExcludedIdsAsync(ApplicationDbContext context)
        {
            var row = await context.CauHinhHeThongs.AsNoTracking().FirstOrDefaultAsync(c => c.Key == ExcludeKey);
            if (row != null)
            {
                return (row.Value ?? "")
                    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                    .Select(x => int.TryParse(x, out var id) ? id : 0)
                    .Where(id => id > 0)
                    .ToHashSet();
            }

            var products = await context.SanPhams.AsNoTracking()
                .Include(s => s.LoaiSanPham)
                .Where(s => s.ChoPhepThu3D)
                .Select(s => new { s.MaSanPham, s.TenSanPham, s.MaPhoi3D, s.MoTa, Loai = s.LoaiSanPham != null ? s.LoaiSanPham.TenLoaiSanPham : null })
                .ToListAsync();
            return products
                .Where(p =>
                {
                    var mesh = string.IsNullOrWhiteSpace(p.MaPhoi3D)
                        ? TryOn3DSeedHelper.Classify(p.TenSanPham, p.Loai, p.MoTa).Mesh
                        : p.MaPhoi3D;
                    return mesh != null && DefaultExcludedMeshes.Contains(mesh);
                })
                .Select(p => p.MaSanPham)
                .ToHashSet();
        }

        public static async Task SaveAiExcludedIdsAsync(ApplicationDbContext context, IEnumerable<int> ids)
        {
            var value = string.Join(",", ids.Where(i => i > 0).Distinct().OrderBy(i => i));
            var row = await context.CauHinhHeThongs.FirstOrDefaultAsync(c => c.Key == ExcludeKey);
            if (row == null)
                context.CauHinhHeThongs.Add(new CauHinhHeThong { Key = ExcludeKey, Value = value, Description = "Sản phẩm không dùng AI tự tạo ảnh (xem bằng 3D)" });
            else
                row.Value = value;
            await context.SaveChangesAsync();
        }

        public static async Task<List<TryOnPhoto>> GetAllAsync(ApplicationDbContext context)
        {
            var row = await context.CauHinhHeThongs.AsNoTracking().FirstOrDefaultAsync(c => c.Key == ConfigKey);
            if (row == null || string.IsNullOrWhiteSpace(row.Value)) return new List<TryOnPhoto>();
            try
            {
                return JsonSerializer.Deserialize<List<TryOnPhoto>>(row.Value) ?? new List<TryOnPhoto>();
            }
            catch (JsonException)
            {
                return new List<TryOnPhoto>();
            }
        }

        public static async Task SaveAllAsync(ApplicationDbContext context, List<TryOnPhoto> photos)
        {
            var json = JsonSerializer.Serialize(photos);
            var row = await context.CauHinhHeThongs.FirstOrDefaultAsync(c => c.Key == ConfigKey);
            if (row == null)
            {
                context.CauHinhHeThongs.Add(new CauHinhHeThong
                {
                    Key = ConfigKey,
                    Value = json,
                    Description = "Ảnh người mẫu cho Chế độ ảnh thật của Phòng thử đồ"
                });
            }
            else
            {
                row.Value = json;
            }
            await context.SaveChangesAsync();
        }
    }
}
