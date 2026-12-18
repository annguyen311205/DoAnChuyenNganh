using System.IO.Compression;
using System.Text.Json;
using System.Text.Json.Serialization;
using DoAnCoSo.Data;
using DoAnCoSo.Models;
using Microsoft.EntityFrameworkCore;

namespace DoAnCoSo.Services
{
    public class DbSnapshotPayload
    {
        public List<TaiKhoan> TaiKhoans { get; set; } = new();
        public List<NguoiDung> NguoiDungs { get; set; } = new();
        public List<LoaiSanPham> LoaiSanPhams { get; set; } = new();
        public List<SanPham> SanPhams { get; set; } = new();
        public List<BienTheSanPham> BienTheSanPhams { get; set; } = new();
        public List<KhoHang> KhoHangs { get; set; } = new();
        public List<BoSuuTap> BoSuuTaps { get; set; } = new();
        public List<DiemGhimBoSuuTap> DiemGhimBoSuuTaps { get; set; } = new();
        public List<BaiViet> BaiViets { get; set; } = new();
        public List<KhuyenMai> KhuyenMais { get; set; } = new();
        public List<CauHinhHeThong> CauHinhHeThongs { get; set; } = new();
        public List<DonHang> DonHangs { get; set; } = new();
        public List<ChiTietDonHang> ChiTietDonHangs { get; set; } = new();
        public List<GioHang> GioHangs { get; set; } = new();
        public List<ChiTietGioHang> ChiTietGioHangs { get; set; } = new();
        public List<DanhGia> DanhGias { get; set; } = new();
        public List<GoiYKichCo> GoiYKichCos { get; set; } = new();
        public List<ThongBaoHetHang> ThongBaoHetHangs { get; set; } = new();
        public List<LichSuDiemThuong> LichSuDiemThuongs { get; set; } = new();
        public List<NhatKyHeThong> NhatKyHeThongs { get; set; } = new();
        public List<HoSoVocDang> HoSoVocDangs { get; set; } = new();
    }

    /// <summary>
    /// Xuất và nhập toàn bộ dữ liệu thực tế (21 bảng) giữa SQL Server cục bộ và PostgreSQL trên cloud.
    /// </summary>
    public static class DbSnapshotService
    {
        public const string SnapshotMarkerKey = "__SnapshotImported_v2";
        private const string LegacySnapshotMarkerKey = "__SnapshotImported_v1";

        private static readonly JsonSerializerOptions SnapshotJsonOptions = new()
        {
            ReferenceHandler = ReferenceHandler.IgnoreCycles,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        };

        public static string GetSnapshotPath()
        {
            return Path.Combine(AppContext.BaseDirectory, "Data", "SeedDataSnapshot.json.gz");
        }

        public static async Task ExportFromSqlServerAsync(string sqlConnectionString, string outputGzPath)
        {
            var options = new DbContextOptionsBuilder<ApplicationDbContext>()
                .UseSqlServer(sqlConnectionString)
                .UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking)
                .Options;

            await using var context = new ApplicationDbContext(options);

            var payload = new DbSnapshotPayload
            {
                TaiKhoans = await context.TaiKhoans.AsNoTracking().OrderBy(x => x.MaTaiKhoan).ToListAsync(),
                NguoiDungs = await context.NguoiDungs.AsNoTracking().OrderBy(x => x.MaNguoiDung).ToListAsync(),
                LoaiSanPhams = await context.LoaiSanPhams.AsNoTracking().OrderBy(x => x.MaLoaiSanPham).ToListAsync(),
                SanPhams = await context.SanPhams.AsNoTracking().OrderBy(x => x.MaSanPham).ToListAsync(),
                BienTheSanPhams = await context.BienTheSanPhams.AsNoTracking().OrderBy(x => x.MaBienThe).ToListAsync(),
                KhoHangs = await context.KhoHangs.AsNoTracking().OrderBy(x => x.MaKhoHang).ToListAsync(),
                BoSuuTaps = await context.BoSuuTaps.AsNoTracking().OrderBy(x => x.MaBoSuuTap).ToListAsync(),
                DiemGhimBoSuuTaps = await context.DiemGhimBoSuuTaps.AsNoTracking().OrderBy(x => x.MaDiemGhim).ToListAsync(),
                BaiViets = await context.BaiViets.AsNoTracking().OrderBy(x => x.MaBaiViet).ToListAsync(),
                KhuyenMais = await context.KhuyenMais.AsNoTracking().OrderBy(x => x.Code).ToListAsync(),
                CauHinhHeThongs = await context.CauHinhHeThongs.AsNoTracking()
                    .Where(x => x.Key != SnapshotMarkerKey && x.Key != LegacySnapshotMarkerKey)
                    .OrderBy(x => x.Id)
                    .ToListAsync(),
                DonHangs = await context.DonHangs.AsNoTracking().OrderBy(x => x.MaDonHang).ToListAsync(),
                ChiTietDonHangs = await context.ChiTietDonHangs.AsNoTracking().OrderBy(x => x.MaChiTietDonHang).ToListAsync(),
                GioHangs = await context.GioHangs.AsNoTracking().OrderBy(x => x.MaGioHang).ToListAsync(),
                ChiTietGioHangs = await context.ChiTietGioHangs.AsNoTracking().OrderBy(x => x.MaChiTietGioHang).ToListAsync(),
                DanhGias = await context.DanhGias.AsNoTracking().OrderBy(x => x.MaDanhGia).ToListAsync(),
                GoiYKichCos = await context.GoiYKichCos.AsNoTracking().OrderBy(x => x.MaGoiY).ToListAsync(),
                ThongBaoHetHangs = await context.ThongBaoHetHangs.AsNoTracking().OrderBy(x => x.MaThongBao).ToListAsync(),
                LichSuDiemThuongs = await context.LichSuDiemThuongs.AsNoTracking().OrderBy(x => x.Id).ToListAsync(),
                NhatKyHeThongs = await context.NhatKyHeThongs.AsNoTracking().OrderBy(x => x.Id).ToListAsync(),
                HoSoVocDangs = await context.HoSoVocDangs.AsNoTracking().OrderBy(x => x.MaHoSo).ToListAsync()
            };

            // Chuẩn hóa tên thương hiệu trong cấu hình trước khi đóng gói snapshot
            foreach (var cfg in payload.CauHinhHeThongs)
            {
                if (string.Equals(cfg.Key, "SiteName", StringComparison.OrdinalIgnoreCase))
                {
                    cfg.Value = "Fashion Store";
                }
            }

            // Đảm bảo toàn bộ mật khẩu chưa băm đều được nâng cấp sang PBKDF2 trước khi đóng gói
            foreach (var tk in payload.TaiKhoans)
            {
                if (!string.IsNullOrEmpty(tk.MatKhau) && !PasswordHasherService.IsHashed(tk.MatKhau))
                {
                    tk.MatKhau = PasswordHasherService.HashPassword(tk.MatKhau);
                }
            }

            var outDir = Path.GetDirectoryName(Path.GetFullPath(outputGzPath));
            if (!string.IsNullOrEmpty(outDir))
            {
                Directory.CreateDirectory(outDir);
            }

            await using var fs = new FileStream(outputGzPath, FileMode.Create, FileAccess.Write, FileShare.None);
            await using var gz = new GZipStream(fs, CompressionLevel.Optimal);
            await JsonSerializer.SerializeAsync(gz, payload, SnapshotJsonOptions);
            await gz.FlushAsync();

            Console.WriteLine(
                $"Snapshot exported: SanPhams={payload.SanPhams.Count}, BienTheSanPhams={payload.BienTheSanPhams.Count}, " +
                $"LoaiSanPhams={payload.LoaiSanPhams.Count}, DonHangs={payload.DonHangs.Count}, " +
                $"TaiKhoans={payload.TaiKhoans.Count}, DanhGias={payload.DanhGias.Count}");
        }

        public static bool TryImportSnapshot(ApplicationDbContext context, ILogger? logger = null)
        {
            var snapshotPath = GetSnapshotPath();
            if (!File.Exists(snapshotPath))
            {
                return false;
            }

            if (context.CauHinhHeThongs.AsNoTracking().Any(c => c.Key == SnapshotMarkerKey))
            {
                logger?.LogInformation("Snapshot đã được đồng bộ trước đó, bỏ qua bước nạp lại.");
                return true;
            }

            DbSnapshotPayload? payload;
            using (var fs = new FileStream(snapshotPath, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var gz = new GZipStream(fs, CompressionMode.Decompress))
            {
                payload = JsonSerializer.Deserialize<DbSnapshotPayload>(gz, SnapshotJsonOptions);
            }

            if (payload == null)
            {
                logger?.LogWarning("Không thể giải mã nội dung file snapshot.");
                return false;
            }

            using var tx = context.Database.BeginTransaction();

            // 1. Xóa sạch dữ liệu mẫu hiện có theo thứ tự ngược khóa ngoại
            ClearExistingData(context);

            // 2. Chèn dữ liệu thực tế theo thứ tự cha -> con và giữ nguyên khóa chính
            InsertBatch(context, payload.TaiKhoans);

            var referralParents = payload.NguoiDungs
                .Where(u => u.NguoiGioiThieuId.HasValue)
                .ToDictionary(u => u.MaNguoiDung, u => u.NguoiGioiThieuId);
            foreach (var u in payload.NguoiDungs)
            {
                u.NguoiGioiThieuId = null;
            }
            InsertBatch(context, payload.NguoiDungs);
            if (referralParents.Count > 0)
            {
                foreach (var kv in referralParents)
                {
                    var nd = context.NguoiDungs.Find(kv.Key);
                    if (nd != null) nd.NguoiGioiThieuId = kv.Value;
                }
                context.SaveChanges();
                context.ChangeTracker.Clear();
            }

            var categoryParents = payload.LoaiSanPhams
                .Where(c => c.MaLoaiCha.HasValue)
                .ToDictionary(c => c.MaLoaiSanPham, c => c.MaLoaiCha);
            foreach (var c in payload.LoaiSanPhams)
            {
                c.MaLoaiCha = null;
            }
            InsertBatch(context, payload.LoaiSanPhams);
            if (categoryParents.Count > 0)
            {
                foreach (var kv in categoryParents)
                {
                    var cat = context.LoaiSanPhams.Find(kv.Key);
                    if (cat != null) cat.MaLoaiCha = kv.Value;
                }
                context.SaveChanges();
                context.ChangeTracker.Clear();
            }

            InsertBatch(context, payload.SanPhams);
            InsertBatch(context, payload.BienTheSanPhams);
            InsertBatch(context, payload.KhoHangs);
            InsertBatch(context, payload.BoSuuTaps);
            InsertBatch(context, payload.DiemGhimBoSuuTaps);
            InsertBatch(context, payload.BaiViets);
            InsertBatch(context, payload.KhuyenMais);

            // Lọc trùng Key (không phân biệt hoa/thường), chuẩn hóa SiteName và khóa chính <= 0 trước khi chèn
            var dedupConfigs = payload.CauHinhHeThongs
                .Where(c => !string.IsNullOrWhiteSpace(c.Key)
                         && !string.Equals(c.Key, SnapshotMarkerKey, StringComparison.OrdinalIgnoreCase)
                         && !string.Equals(c.Key, LegacySnapshotMarkerKey, StringComparison.OrdinalIgnoreCase))
                .GroupBy(c => c.Key.Trim(), StringComparer.OrdinalIgnoreCase)
                .Select(g => g.Last())
                .ToList();
            foreach (var cfg in dedupConfigs)
            {
                if (string.Equals(cfg.Key, "SiteName", StringComparison.OrdinalIgnoreCase))
                {
                    cfg.Value = "Fashion Store";
                }
            }
            NormalizeZeroPrimaryKeys(dedupConfigs, x => x.Id, (x, id) => x.Id = id);
            InsertBatch(context, dedupConfigs);

            InsertBatch(context, payload.DonHangs);
            InsertBatch(context, payload.ChiTietDonHangs);
            InsertBatch(context, payload.GioHangs);
            InsertBatch(context, payload.ChiTietGioHangs);

            // Chuẩn hóa các khóa chính <= 0 ở bảng lá để tránh ValueGeneratedOnAdd sinh trùng ID = 1
            NormalizeZeroPrimaryKeys(payload.DanhGias, x => x.MaDanhGia, (x, id) => x.MaDanhGia = id);
            InsertBatch(context, payload.DanhGias);

            NormalizeZeroPrimaryKeys(payload.GoiYKichCos, x => x.MaGoiY, (x, id) => x.MaGoiY = id);
            InsertBatch(context, payload.GoiYKichCos);

            NormalizeZeroPrimaryKeys(payload.ThongBaoHetHangs, x => x.MaThongBao, (x, id) => x.MaThongBao = id);
            InsertBatch(context, payload.ThongBaoHetHangs);

            NormalizeZeroPrimaryKeys(payload.LichSuDiemThuongs, x => x.Id, (x, id) => x.Id = id);
            InsertBatch(context, payload.LichSuDiemThuongs);

            NormalizeZeroPrimaryKeys(payload.NhatKyHeThongs, x => x.Id, (x, id) => x.Id = id);
            InsertBatch(context, payload.NhatKyHeThongs);

            NormalizeZeroPrimaryKeys(payload.HoSoVocDangs, x => x.MaHoSo, (x, id) => x.MaHoSo = id);
            InsertBatch(context, payload.HoSoVocDangs);

            // 3. Đồng bộ lại toàn bộ identity sequence trên PostgreSQL trước khi ghi marker
            if (context.Database.IsNpgsql())
            {
                ResetPostgresSequences(context);
            }

            context.CauHinhHeThongs.Add(new CauHinhHeThong
            {
                Key = SnapshotMarkerKey,
                Value = "true",
                Description = "Snapshot imported from local DoAnCoSoDB"
            });
            context.SaveChanges();
            context.ChangeTracker.Clear();

            tx.Commit();

            logger?.LogInformation(
                "Đã nạp snapshot dữ liệu thật thành công: {SanPhams} sản phẩm, {BienThes} biến thể, {DanhMucs} danh mục, {DonHangs} đơn hàng, {TaiKhoans} tài khoản.",
                payload.SanPhams.Count,
                payload.BienTheSanPhams.Count,
                payload.LoaiSanPhams.Count,
                payload.DonHangs.Count,
                payload.TaiKhoans.Count);

            return true;
        }

        private static void NormalizeZeroPrimaryKeys<T>(List<T> items, Func<T, int> getId, Action<T, int> setId)
        {
            if (items.Count == 0) return;
            int nextId = Math.Max(0, items.Max(getId)) + 1;
            foreach (var item in items)
            {
                if (getId(item) <= 0)
                {
                    setId(item, nextId++);
                }
            }
        }

        private static void ClearExistingData(ApplicationDbContext context)
        {
            if (context.Database.IsNpgsql())
            {
                context.Database.ExecuteSqlRaw(@"
                    TRUNCATE TABLE
                        ""DiemGhimBoSuuTaps"", ""ChiTietDonHangs"", ""ChiTietGioHangs"", ""DanhGias"",
                        ""GoiYKichCos"", ""ThongBaoHetHangs"", ""LichSuDiemThuongs"", ""HoSoVocDangs"", ""KhoHangs"",
                        ""BienTheSanPhams"", ""SanPhams"", ""DonHangs"", ""GioHangs"", ""LoaiSanPhams"",
                        ""NguoiDungs"", ""TaiKhoans"", ""BoSuuTaps"", ""BaiViets"", ""KhuyenMais"",
                        ""NhatKyHeThongs"", ""CauHinhHeThongs""
                    RESTART IDENTITY CASCADE;
                ");
                context.ChangeTracker.Clear();
                return;
            }

            context.DiemGhimBoSuuTaps.RemoveRange(context.DiemGhimBoSuuTaps);
            context.ChiTietDonHangs.RemoveRange(context.ChiTietDonHangs);
            context.ChiTietGioHangs.RemoveRange(context.ChiTietGioHangs);
            context.DanhGias.RemoveRange(context.DanhGias);
            context.GoiYKichCos.RemoveRange(context.GoiYKichCos);
            context.ThongBaoHetHangs.RemoveRange(context.ThongBaoHetHangs);
            context.LichSuDiemThuongs.RemoveRange(context.LichSuDiemThuongs);
            context.HoSoVocDangs.RemoveRange(context.HoSoVocDangs);
            context.KhoHangs.RemoveRange(context.KhoHangs);
            context.SaveChanges();
            context.ChangeTracker.Clear();

            context.BienTheSanPhams.RemoveRange(context.BienTheSanPhams);
            context.DonHangs.RemoveRange(context.DonHangs);
            context.GioHangs.RemoveRange(context.GioHangs);
            context.SaveChanges();
            context.ChangeTracker.Clear();

            context.SanPhams.RemoveRange(context.SanPhams);
            context.SaveChanges();
            context.ChangeTracker.Clear();

            foreach (var cat in context.LoaiSanPhams.Where(c => c.MaLoaiCha != null).ToList())
            {
                cat.MaLoaiCha = null;
            }
            context.SaveChanges();
            context.LoaiSanPhams.RemoveRange(context.LoaiSanPhams);
            context.SaveChanges();
            context.ChangeTracker.Clear();

            context.NguoiDungs.RemoveRange(context.NguoiDungs);
            context.SaveChanges();
            context.TaiKhoans.RemoveRange(context.TaiKhoans);
            context.BoSuuTaps.RemoveRange(context.BoSuuTaps);
            context.BaiViets.RemoveRange(context.BaiViets);
            context.KhuyenMais.RemoveRange(context.KhuyenMais);
            context.NhatKyHeThongs.RemoveRange(context.NhatKyHeThongs);
            context.CauHinhHeThongs.RemoveRange(context.CauHinhHeThongs);
            context.SaveChanges();
            context.ChangeTracker.Clear();
        }

        private static void InsertBatch<T>(ApplicationDbContext context, List<T> items) where T : class
        {
            if (items.Count == 0) return;
            context.Set<T>().AddRange(items);
            context.SaveChanges();
            context.ChangeTracker.Clear();
        }

        private static void ResetPostgresSequences(ApplicationDbContext context)
        {
            var sequences = new (string Table, string Column)[]
            {
                ("TaiKhoans", "MaTaiKhoan"),
                ("NguoiDungs", "MaNguoiDung"),
                ("LoaiSanPhams", "MaLoaiSanPham"),
                ("SanPhams", "MaSanPham"),
                ("BienTheSanPhams", "MaBienThe"),
                ("KhoHangs", "MaKhoHang"),
                ("BoSuuTaps", "MaBoSuuTap"),
                ("DiemGhimBoSuuTaps", "MaDiemGhim"),
                ("BaiViets", "MaBaiViet"),
                ("CauHinhHeThongs", "Id"),
                ("DonHangs", "MaDonHang"),
                ("ChiTietDonHangs", "MaChiTietDonHang"),
                ("GioHangs", "MaGioHang"),
                ("ChiTietGioHangs", "MaChiTietGioHang"),
                ("DanhGias", "MaDanhGia"),
                ("GoiYKichCos", "MaGoiY"),
                ("ThongBaoHetHangs", "MaThongBao"),
                ("LichSuDiemThuongs", "Id"),
                ("NhatKyHeThongs", "Id"),
                ("HoSoVocDangs", "MaHoSo")
            };

            foreach (var (table, col) in sequences)
            {
                var sql = $"SELECT setval(pg_get_serial_sequence('\"{table}\"', '{col}'), GREATEST(COALESCE((SELECT MAX(\"{col}\") FROM \"{table}\"), 0), 1), EXISTS(SELECT 1 FROM \"{table}\"));";
                context.Database.ExecuteSqlRaw(sql);
            }
        }
    }
}
