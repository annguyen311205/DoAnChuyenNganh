using System.Text.Json;
using DoAnCoSo.Data;
using DoAnCoSo.Models;
using Microsoft.EntityFrameworkCore;

namespace DoAnCoSo.Services
{
    /// <summary>
    /// Đọc / ghi danh sách "Bộ phối người mẫu" (lưu JSON trong CauHinhHeThong).
    /// Khi admin chưa lưu lần nào thì trả về 5 bộ phối mặc định có sẵn của shop.
    /// </summary>
    public static class LookbookLookService
    {
        public const string ConfigKey = "Outfit_LookbookLooks";

        private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = false };

        /// <summary>5 bộ phối mặc định (ảnh có sẵn trong wwwroot/images/looks)</summary>
        public static List<LookbookLook> Defaults() => new()
        {
            new() { Id = "def01", Title = "Áo Polo Navy Bo Cổ & Quần Jeans Xanh Nhạt", Tagline = "Đi làm thoải mái", Vibe = "Polo navy, jeans sáng", Image = "/images/looks/look_transparent_1.png", TopId = 2, BottomId = 53 },
            new() { Id = "def02", Title = "Áo Polo Dệt Sọc Dọc & Quần Jeans Xám Khói", Tagline = "Tông trung tính", Vibe = "Polo sọc dọc, jeans xám", Image = "/images/looks/look_transparent_2.png", TopId = 3, BottomId = 54 },
            new() { Id = "def03", Title = "Áo Polo Kẻ Ngang Túi Ngực & Quần Jeans Wash", Tagline = "Cuối tuần", Vibe = "Polo kẻ ngang, jeans wash", Image = "/images/looks/look_transparent_3.png", TopId = 4, BottomId = 55 },
            new() { Id = "def04", Title = "Áo Nỉ Brave Mode & Quần Jeans Ghi Sáng", Tagline = "Mặc thường ngày", Vibe = "Áo nỉ, jeans ghi sáng", Image = "/images/looks/look_transparent_4.png", TopId = 41, BottomId = 58 },
            new() { Id = "def05", Title = "Áo Bomber Da Lộn Nâu & Quần Jeans Vintage", Tagline = "Trời se lạnh", Vibe = "Bomber da lộn, jeans cổ điển", Image = "/images/looks/look_transparent_5.png", TopId = 30, BottomId = 56 },
        };

        public static async Task<List<LookbookLook>> GetAllAsync(ApplicationDbContext context)
        {
            var row = await context.CauHinhHeThongs.AsNoTracking().FirstOrDefaultAsync(c => c.Key == ConfigKey);
            if (row == null || string.IsNullOrWhiteSpace(row.Value)) return Defaults();
            try
            {
                return JsonSerializer.Deserialize<List<LookbookLook>>(row.Value, JsonOpts) ?? Defaults();
            }
            catch (JsonException)
            {
                return Defaults();
            }
        }

        public static async Task SaveAllAsync(ApplicationDbContext context, List<LookbookLook> looks)
        {
            var json = JsonSerializer.Serialize(looks, JsonOpts);
            var row = await context.CauHinhHeThongs.FirstOrDefaultAsync(c => c.Key == ConfigKey);
            if (row == null)
            {
                context.CauHinhHeThongs.Add(new CauHinhHeThong
                {
                    Key = ConfigKey,
                    Value = json,
                    Description = "Danh sách bộ phối người mẫu (Lookbook) của Phòng thử đồ 3D"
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
