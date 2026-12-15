using System.Globalization;
using System.Text;
using DoAnCoSo.Models;
using Microsoft.EntityFrameworkCore;

namespace DoAnCoSo.Data
{
    public static class TryOn3DSeedHelper
    {
        public static string NormalizeVi(string? input)
        {
            if (string.IsNullOrWhiteSpace(input)) return string.Empty;
            var norm = input.Trim().ToLowerInvariant().Replace('đ', 'd').Normalize(NormalizationForm.FormD);
            var sb = new StringBuilder(norm.Length);
            foreach (var c in norm)
                if (CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark) sb.Append(c);
            return sb.ToString().Normalize(NormalizationForm.FormC);
        }

        public static (bool Allow3D, string? Slot, string? Mesh, string Fabric, string Fit, decimal Stretch) Classify(string? name, string? category, string? desc = null)
        {
            var rawCat = (category ?? string.Empty).Trim().ToLowerInvariant();
            var rawName = (name ?? string.Empty).Trim().ToLowerInvariant();
            var rawText = $"{rawCat} {rawName}";
            var cat = NormalizeVi(category);
            var nm = NormalizeVi(name);
            var text = $"{cat} {nm}";
            var full = $"{text} {NormalizeVi(desc)}";

            string[] accessories = { "tui xach", "balo", "vi da", "that lung", "day nit", "day lung", "kinh", "mu ", "non ", "giay", "dep", "sandal", "sneaker", "tat ", "vo ", "trang suc", "vong ", "day chuyen", "nhan ", "nuoc hoa", "khan ", "ca vat", "do lot", "boxer" };
            if (accessories.Any(k => text.Contains(k))) return (false, null, null, "cotton", "regular", 0m);

            string fit = (full.Contains("oversize") || full.Contains("form rong") || full.Contains("phom rong") || full.Contains("sieu rong") || full.Contains("baggy") || full.Contains("boxy")) ? "oversize"
                       : (full.Contains("slim") || full.Contains("om sat") || full.Contains("form om") || full.Contains("body") || full.Contains("skinny")) ? "slim" : "regular";

            // Use unambiguous multi-word fabric phrases so Vietnamese words like "đã", "lựa", "lên", "bo cổ", "vải da cá" (French terry) never misclassify fabric
            string? fab = (full.Contains("vai lua") || full.Contains("chat lua") || full.Contains("ao lua") || full.Contains("dam lua") || full.Contains("silk") || full.Contains("satin") || full.Contains("voan") || full.Contains("chiffon")) ? "silk"
                        : ((text.Contains("ao da") || text.Contains("quan da") || text.Contains("vay da") || text.Contains("da lon") || text.Contains("da pu") || text.Contains("da that") || text.Contains("gia da") || full.Contains("leather") || full.Contains("suede") || ((full.Contains("chat lieu da") || full.Contains("vai da")) && !full.Contains("da ca")))) ? "leather"
                        : (text.Contains("jean") || text.Contains("denim") || text.Contains("quan bo") || text.Contains("vai bo")) ? "denim"
                        : (text.Contains("ao len") || text.Contains("vai len") || text.Contains("det kim") || text.Contains("ao ni") || text.Contains("quan ni") || full.Contains("wool") || full.Contains("cashmere") || full.Contains("fleece") || full.Contains("ni bong") || full.Contains("da ca")) ? "wool"
                        : null;

            // 1. Respect explicit category / unambiguous garment nouns first
            bool isDress = (rawCat.Contains("đầm") || rawCat.Contains("váy liền") || rawName.Contains("váy đầm") || rawName.Contains("váy liền") || rawName.Contains("áo dài")
                            || (rawName.Contains("đầm") && !rawName.Contains("đầm tay") && !rawName.Contains("vải đầm"))
                            || text.Contains("dress") || text.Contains("jumpsuit"))
                           && !cat.Contains("quan") && !cat.Contains("blazer") && !cat.Contains("jacket") && !cat.Contains("polo") && !cat.Contains("t-shirt");
            if (isDress)
                return (true, "full_body", "Full_Dress", fab ?? "silk", fit, 4.0m);

            if (cat.Contains("short") || text.Contains("quan short") || text.Contains("quan dui") || text.Contains("quan ngo") || text.Contains("sooc") || text.Contains("short"))
                return (true, "bottom", "Bottom_Shorts", fab ?? "cotton", fit, 4.5m);
            if ((cat.Contains("jean") || text.Contains("quan jean") || text.Contains("quan bo") || (text.Contains("denim") && cat.Contains("quan"))) && !cat.Contains("ao"))
                return (true, "bottom", "Bottom_Jeans", "denim", fit, 3.0m);
            if (cat.Contains("quan") || text.Contains("quan tay") || text.Contains("quan kaki") || text.Contains("quan khaki") || text.Contains("quan dai") || text.Contains("trousers") || text.Contains("jogger") || text.Contains("chan vay") || text.Contains("skirt"))
                return (true, "bottom", "Bottom_Trousers", fab ?? "cotton", fit, 4.5m);
            // Blazer / vest / com-lê: khuôn áo vest có ve áo + sơ mi trắng bên trong
            if (cat.Contains("blazer") || cat.Contains("vest") || text.Contains("blazer") || text.Contains("ao vest") || text.Contains("com le") || text.Contains("suit"))
                return (true, "top", "Top_Blazer", fab ?? "wool", fit, 2.0m);
            // Áo khoác không mũ (jacket, bomber, cardigan, gió...): khuôn áo khoác khóa kéo
            if ((cat.Contains("khoac") || cat.Contains("jacket") || text.Contains("khoac") || text.Contains("jacket") || text.Contains("bomber") || text.Contains("cardigan") || text.Contains("windbreaker"))
                && !text.Contains("hoodie") && !text.Contains("co mu") && !text.Contains("trum dau"))
                return (true, "top", "Top_Jacket", fab ?? "cotton", fit, 4.0m);
            if (cat.Contains("so mi") || ((text.Contains("so mi") || text.Contains("shirt") || text.Contains("blazer") || text.Contains("vest")) && !text.Contains("t-shirt") && !text.Contains("tshirt")))
                return (true, "top", "Top_Shirt", fab ?? "cotton", fit, 2.5m);
            // Áo nỉ / sweater / sweatshirt / áo len cổ tròn: không mũ, không túi bụng (kể cả khi tên có chữ "Hoodie")
            if (text.Contains("sweater") || text.Contains("sweatshirt") || text.Contains("crewneck")
                || ((cat.Contains("ao ni") || cat.Contains("ao len") || text.Contains("ao ni") || text.Contains("ao len")) && !text.Contains("hoodie") && !text.Contains("co mu")))
                return (true, "top", "Top_Sweater", fab ?? "cotton", fit, 4.0m);
            if (cat.Contains("hoodie") || cat.Contains("jacket") || cat.Contains("ao ni") || text.Contains("hoodie") || text.Contains("sweater") || text.Contains("khoac") || text.Contains("jacket") || text.Contains("cardigan") || text.Contains("bomber") || text.Contains("ao len"))
                return (true, "top", "Top_Hoodie", fab ?? "wool", fit == "regular" ? "oversize" : fit, 6.0m);
            if (cat.Contains("polo") || text.Contains("polo"))
                return (true, "top", "Top_Polo", fab ?? "cotton", fit, 6.5m);

            return (true, "top", "Top_TShirt", fab ?? "cotton", fit, 8.0m);
        }

        public static string ResolveHex(string? colorName, string? productName = null)
        {
            var map = new (string K, string V)[] {
                ("trang kem","#F4EFE6"),("trang","#F4F5F7"),("white","#F4F5F7"),("xanh jean","#44688F"),("denim","#44688F"),
                ("den","#23252A"),("black","#23252A"),("xanh navy","#213552"),("navy","#213552"),("xanh than","#1E2C44"),("xanh dam","#1E3A5F"),
                ("xanh nhat","#7FA6CE"),("xanh duong","#2E5A88"),("xanh baby","#8EB2D9"),("xanh reu","#3D4F2F"),("olive","#4B5D36"),
                ("xanh la nhat","#7CA88A"),("xanh mint","#86B8A8"),("xanh la","#2D5A3C"),
                ("do do","#78242A"),("burgundy","#78242A"),("do","#9E2A2B"),("hong","#C87A92"),("nau bo","#8E5830"),("nau","#63432B"),
                ("be","#E3D6C0"),("beige","#E3D6C0"),("kem","#EBE1CE"),
                ("xam dam","#4B5563"),("xam nhat","#D1D5DB"),("xam sang","#CBD1D9"),("xam","#9CA3AF"),("ghi","#9CA3AF"),
                ("vang","#C99A2E"),("cam","#C25928"),("tim","#5D4B7A")
            };

            var c = NormalizeVi(colorName);
            if (!string.IsNullOrWhiteSpace(c) && c != "mac dinh")
            {
                foreach (var (k, v) in map) if (c.Contains(k)) return v;
            }

            var p = NormalizeVi(productName);
            if (!string.IsNullOrWhiteSpace(p))
            {
                foreach (var (k, v) in map) if (p.Contains(k)) return v;
                if (p.Contains("hoodie") || p.Contains("ao ni") || p.Contains("sweater")) return "#9CA3AF";
                if (p.Contains("jean") || p.Contains("denim")) return "#44688F";
                if (p.Contains("blazer") || p.Contains("vest")) return "#252F3F";
                if (p.Contains("vay lien") || p.Contains("dress")) return "#E3D6C0";
            }

            return "#CBD5E1";
        }

        public static string? ResolveDefaultFabricTexture(string? fabric, string? meshCode, string? name)
        {
            var n = NormalizeVi(name);
            if (n.Contains("ke soc") || n.Contains("ke caro") || n.Contains("ca-ro") || n.Contains("ca ro") || n.Contains("caro") || n.Contains("soc doc") || n.Contains("soc ngang") || n.Contains("plaid") || n.Contains("pinstripe") || n.Contains("flannel"))
                return "/textures/fabrics/plaid_check.svg";
            if (n.Contains("hoa nhi") || n.Contains("in hoa") || n.Contains("vay hoa") || n.Contains("dam hoa") || n.Contains("floral"))
                return "/textures/fabrics/silk_floral.svg";

            return meshCode switch
            {
                "Top_Polo" => "/textures/fabrics/polo_pique.svg",
                "Bottom_Jeans" => "/textures/fabrics/denim_blue.svg",
                "Top_Hoodie" => "/textures/fabrics/wool_knit.svg",
                _ => fabric switch
                {
                    "denim" => "/textures/fabrics/denim_dark.svg",
                    "wool" => "/textures/fabrics/wool_knit.svg",
                    "silk" => "/textures/fabrics/silk_floral.svg",
                    _ => "/textures/fabrics/cotton_weave.svg"
                }
            };
        }

        public static (decimal Shoulder, decimal Chest, decimal Waist, decimal Hip, decimal Length) GetSizeMeasurements(
            string sizeCode, string slot, string fit)
        {
            decimal ease = fit switch
            {
                "slim" => 4.0m,
                "oversize" => 14.0m,
                _ => 8.0m
            };

            // Chuẩn hóa size số (quần 28-36) hoặc size chữ (S/M/L/XL/XXL)
            var s = (sizeCode ?? "M").Trim().ToUpperInvariant();
            (decimal BaseShoulder, decimal BaseChest, decimal BaseWaist, decimal BaseHip, decimal BaseLenTop, decimal BaseLenBot) = s switch
            {
                "XS" or "27" or "28" => (40m, 86m, 70m, 88m, 65m, 96m),
                "S" or "29" => (42m, 90m, 74m, 92m, 67m, 98m),
                "M" or "30" => (44m, 96m, 79m, 96m, 69m, 100m),
                "L" or "31" or "32" => (46m, 102m, 85m, 102m, 71m, 102m),
                "XL" or "33" or "34" => (48m, 108m, 91m, 108m, 73m, 104m),
                "XXL" or "2XL" or "36" => (50m, 114m, 97m, 114m, 75m, 105m),
                _ => (44m, 96m, 79m, 96m, 69m, 100m)
            };

            if (slot == "bottom")
            {
                decimal len = BaseLenBot;
                return (0m, 0m, BaseWaist + ease * 0.55m, BaseHip + ease * 0.70m, len);
            }
            if (slot == "full_body")
            {
                return (BaseShoulder + ease * 0.20m, BaseChest + ease, BaseWaist + ease * 0.85m, BaseHip + ease * 1.1m, BaseLenTop + 34m);
            }
            return (BaseShoulder + ease * 0.25m, BaseChest + ease, BaseWaist + ease * 0.90m, 0m, BaseLenTop);
        }

        public static void EnsureTryOn3DData(ApplicationDbContext context, bool resyncMisclassified = false)
        {
            const string resyncMarkerKey = "TryOn3D_SeedResynced_v6";
            bool runOneTimeResync = false;
            if (resyncMisclassified)
            {
                runOneTimeResync = !context.CauHinhHeThongs.AsNoTracking().Any(c => c.Key == resyncMarkerKey);
            }

            // 1. Phân loại 3D cho tất cả SanPham chưa có MaPhoi3D (chỉ re-sync các sản phẩm chưa có CustomGlbUrl đúng 1 lần theo marker)
            var products = context.SanPhams
                .Include(s => s.LoaiSanPham)
                .Include(s => s.BienTheSanPhams)
                .ToList();

            bool changed = false;
            foreach (var sp in products)
            {
                bool needsInitial = string.IsNullOrWhiteSpace(sp.MaPhoi3D) && sp.ChoPhepThu3D && string.IsNullOrWhiteSpace(sp.CustomGlbUrl);
                bool canResync = runOneTimeResync && sp.ChoPhepThu3D && string.IsNullOrWhiteSpace(sp.CustomGlbUrl);
                if (!needsInitial && !canResync) continue;

                var (allow, slot, mesh, fabric, fit, stretch) = Classify(sp.TenSanPham, sp.LoaiSanPham?.TenLoaiSanPham, sp.MoTa);
                if (needsInitial)
                {
                    sp.ChoPhepThu3D = allow;
                    sp.ViTriMac3D = slot;
                    sp.MaPhoi3D = mesh;
                    sp.ChatLieuVai3D = fabric;
                    sp.FormDang3D = fit;
                    sp.DoCoGianVai = stretch;
                    changed = true;
                }
                else if (canResync && allow && (sp.ViTriMac3D != slot || sp.MaPhoi3D != mesh || sp.ChatLieuVai3D != fabric || sp.FormDang3D != fit))
                {
                    sp.ViTriMac3D = slot;
                    sp.MaPhoi3D = mesh;
                    sp.ChatLieuVai3D = fabric;
                    sp.FormDang3D = fit;
                    sp.DoCoGianVai = stretch;
                    changed = true;
                }
            }

            if (runOneTimeResync)
            {
                context.CauHinhHeThongs.Add(new CauHinhHeThong
                {
                    Key = resyncMarkerKey,
                    Value = DateTime.Now.ToString("O"),
                    Description = "Đánh dấu đã đồng bộ phân loại 3D & chất liệu/họa tiết chính xác (v5), không ghi đè chỉnh sửa Admin"
                });
                changed = true;
            }

            // Nâng cấp một lần: chuyển Blazer/Áo khoác/Áo nỉ đang dùng khuôn cũ (sơ mi / hoodie) sang khuôn mới
            const string meshUpgradeKey = "TryOn3D_MeshUpgrade_Blazer_Jacket_Sweater_v2";
            if (!context.CauHinhHeThongs.AsNoTracking().Any(c => c.Key == meshUpgradeKey))
            {
                foreach (var sp in products.Where(p => p.ChoPhepThu3D && string.IsNullOrWhiteSpace(p.CustomGlbUrl)))
                {
                    var (_, _, mesh, _, _, _) = Classify(sp.TenSanPham, sp.LoaiSanPham?.TenLoaiSanPham, sp.MoTa);
                    bool upgrade = (mesh == "Top_Blazer" && sp.MaPhoi3D == "Top_Shirt")
                                || (mesh == "Top_Jacket" && (sp.MaPhoi3D == "Top_Hoodie" || sp.MaPhoi3D == "Top_Shirt"))
                                || (mesh == "Top_Sweater" && sp.MaPhoi3D == "Top_Hoodie");
                    if (upgrade) { sp.MaPhoi3D = mesh; sp.ViTriMac3D = "top"; changed = true; }
                }
                context.CauHinhHeThongs.Add(new CauHinhHeThong
                {
                    Key = meshUpgradeKey,
                    Value = DateTime.Now.ToString("O"),
                    Description = "Đã chuyển sản phẩm Blazer/Áo khoác/Áo nỉ sang khuôn 3D Top_Blazer/Top_Jacket/Top_Sweater"
                });
                changed = true;
            }

            if (changed)
            {
                context.SaveChanges();
                changed = false;
            }

            // 2. Tự động gán MaMauHex và AnhTextureVaiUrl cho các biến thể
            var variants = context.BienTheSanPhams
                .Include(b => b.SanPham)
                .ToList();

            foreach (var bt in variants)
            {
                if (string.IsNullOrWhiteSpace(bt.MaMauHex) || bt.MaMauHex == "#CBD5E1" || runOneTimeResync)
                {
                    var resolved = ResolveHex(bt.MauSac, bt.SanPham?.TenSanPham);
                    if (!string.IsNullOrWhiteSpace(resolved) && resolved != bt.MaMauHex && (runOneTimeResync ? (bt.MauSac == "Mặc định" || string.IsNullOrWhiteSpace(bt.MaMauHex) || bt.MaMauHex == "#CBD5E1" || bt.MaMauHex == "#15803D" || bt.MaMauHex == "#DC2626" || bt.MaMauHex == "#2563EB") : true))
                    {
                        bt.MaMauHex = resolved;
                        changed = true;
                    }
                }
                if (bt.SanPham != null && bt.SanPham.ChoPhepThu3D && (string.IsNullOrWhiteSpace(bt.AnhTextureVaiUrl) || (runOneTimeResync && bt.AnhTextureVaiUrl.StartsWith("/textures/fabrics/", StringComparison.OrdinalIgnoreCase))))
                {
                    var nextTex = ResolveDefaultFabricTexture(bt.SanPham.ChatLieuVai3D, bt.SanPham.MaPhoi3D, bt.SanPham.TenSanPham);
                    if (bt.AnhTextureVaiUrl != nextTex)
                    {
                        bt.AnhTextureVaiUrl = nextTex;
                        changed = true;
                    }
                }
            }
            if (changed)
            {
                context.SaveChanges();
                changed = false;
            }

            // 3. Điền thông số cm thực tế cho GoiYKichCos (hàng có sẵn chưa có cm + seed 4 mốc S/M/L/XL cho sản phẩm cho phép thử 3D)
            var existingSizeRows = context.GoiYKichCos
                .Include(g => g.BienTheSanPham)
                .ThenInclude(b => b!.SanPham)
                .ToList();

            foreach (var row in existingSizeRows)
            {
                var sp = row.SanPham ?? row.BienTheSanPham?.SanPham;
                if (sp == null) continue;
                if (!row.MaSanPham.HasValue)
                {
                    row.MaSanPham = sp.MaSanPham;
                    changed = true;
                }
                if (!row.VongEoTrangPhucCm.HasValue && !row.VongNgucTrangPhucCm.HasValue)
                {
                    var sz = string.IsNullOrWhiteSpace(row.KichCoGoiY) ? (row.BienTheSanPham?.KichCo ?? "M") : row.KichCoGoiY;
                    var slot = sp.ViTriMac3D ?? "top";
                    var fit = sp.FormDang3D ?? "regular";
                    var m = GetSizeMeasurements(sz, slot, fit);
                    row.RongVaiTrangPhucCm = m.Shoulder > 0 ? m.Shoulder : null;
                    row.VongNgucTrangPhucCm = m.Chest > 0 ? m.Chest : null;
                    row.VongEoTrangPhucCm = m.Waist > 0 ? m.Waist : null;
                    row.VongHongTrangPhucCm = m.Hip > 0 ? m.Hip : null;
                    row.ChieuDaiTrangPhucCm = m.Length > 0 ? m.Length : null;
                    changed = true;
                }
            }
            if (changed)
            {
                context.SaveChanges();
                changed = false;
            }

            // Seed đủ 4 mốc S/M/L/XL (cùng mọi size hiện có của biến thể) cho từng SanPham ChoPhepThu3D
            var stdSizes = new[] { "S", "M", "L", "XL" };
            var rowsByProduct = existingSizeRows
                .Where(r => r.MaSanPham.HasValue)
                .GroupBy(r => r.MaSanPham!.Value)
                .ToDictionary(g => g.Key, g => g.Select(x => x.KichCoGoiY.Trim().ToUpperInvariant()).ToHashSet());

            foreach (var sp in products.Where(p => p.ChoPhepThu3D))
            {
                var existingSet = rowsByProduct.GetValueOrDefault(sp.MaSanPham) ?? new HashSet<string>();
                var targetSizes = new List<string>(stdSizes);
                if (sp.BienTheSanPhams != null)
                {
                    foreach (var bt in sp.BienTheSanPhams)
                    {
                        var code = bt.KichCo?.Trim();
                        if (!string.IsNullOrEmpty(code) && !targetSizes.Contains(code, StringComparer.OrdinalIgnoreCase))
                        {
                            targetSizes.Add(code);
                        }
                    }
                }

                var slot = sp.ViTriMac3D ?? "top";
                var fit = sp.FormDang3D ?? "regular";
                foreach (var sz in targetSizes)
                {
                    if (existingSet.Contains(sz.ToUpperInvariant())) continue;

                    var matchingBt = sp.BienTheSanPhams?.FirstOrDefault(b => b.KichCo.Trim().Equals(sz, StringComparison.OrdinalIgnoreCase));
                    var m = GetSizeMeasurements(sz, slot, fit);
                    context.GoiYKichCos.Add(new GoiYKichCo
                    {
                        MaNguoiDung = null,
                        MaSanPham = sp.MaSanPham,
                        MaBienThe = matchingBt?.MaBienThe,
                        KichCoGoiY = sz,
                        LyDoGoiY = $"Thông số chuẩn 3D ({fit})",
                        ThoiGianGoiY = DateTime.Now,
                        RongVaiTrangPhucCm = m.Shoulder > 0 ? m.Shoulder : null,
                        VongNgucTrangPhucCm = m.Chest > 0 ? m.Chest : null,
                        VongEoTrangPhucCm = m.Waist > 0 ? m.Waist : null,
                        VongHongTrangPhucCm = m.Hip > 0 ? m.Hip : null,
                        ChieuDaiTrangPhucCm = m.Length > 0 ? m.Length : null
                    });
                    existingSet.Add(sz.ToUpperInvariant());
                    changed = true;
                }
            }
            if (changed)
            {
                context.SaveChanges();
            }
        }
    }
}
