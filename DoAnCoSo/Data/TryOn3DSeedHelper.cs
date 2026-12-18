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

        private static string PadTokens(string norm)
        {
            if (string.IsNullOrWhiteSpace(norm)) return string.Empty;
            var sb = new StringBuilder(norm.Length + 4);
            sb.Append(' ');
            foreach (var ch in norm)
            {
                sb.Append(char.IsLetterOrDigit(ch) ? ch : ' ');
            }
            sb.Append(' ');
            return sb.ToString();
        }

        private static bool HasPhrase(string paddedTokens, string phrase)
        {
            return paddedTokens.Contains($" {phrase} ", StringComparison.Ordinal);
        }

        public static (bool Allow3D, string? Slot, string? Mesh, string Fabric, string Fit, decimal Stretch) Classify(
            string? name,
            string? category,
            string? desc = null,
            string? chatLieu = null,
            string? formDang = null)
        {
            var rawCat = (category ?? string.Empty).Trim().ToLowerInvariant();
            var rawName = (name ?? string.Empty).Trim().ToLowerInvariant();
            var rawMat = (chatLieu ?? string.Empty).Trim().ToLowerInvariant();
            var rawFull = $"{rawCat} {rawName} {rawMat} {(desc ?? string.Empty).Trim().ToLowerInvariant()}";

            var cat = NormalizeVi(category);
            var nm = NormalizeVi(name);
            var mat = NormalizeVi(chatLieu);
            var form = NormalizeVi(formDang);
            var text = $"{cat} {nm}".Trim();
            var paddedText = PadTokens($"{text} {mat}");
            var full = $"{text} {mat} {form} {NormalizeVi(desc)}";
            var paddedFull = PadTokens(full);

            string[] accessories =
            {
                "tui xach", "balo", "vi da", "that lung", "day nit", "day lung", "kinh",
                "mu ", "non ", "giay", "dep", "sandal", "sneaker", "boots", "loafer",
                "tat ", "vo ", "trang suc", "vong ", "day chuyen", "nhan ", "nuoc hoa",
                "khan ", "ca vat", "caravat", "do lot", "quan lot", "boxer"
            };
            if (accessories.Any(k => text.Contains(k))) return (false, null, null, "cotton", "regular", 0m);

            bool isWideOrOversize = full.Contains("oversize") || full.Contains("form rong") || full.Contains("phom rong")
                || full.Contains("dang rong") || full.Contains("sieu rong") || full.Contains("ong rong")
                || full.Contains("ong suong") || full.Contains("wide leg") || full.Contains("wide-leg")
                || full.Contains("baggy") || full.Contains("boxy") || full.Contains("relaxed") || full.Contains("culottes");

            bool isSlim = !isWideOrOversize && (full.Contains("slim") || full.Contains("om sat")
                || full.Contains("form om") || full.Contains("phom om") || full.Contains("dang om")
                || full.Contains("body") || full.Contains("skinny") || full.Contains("baby tee"));

            string fit = isWideOrOversize ? "oversize" : (isSlim ? "slim" : "regular");

            // Distinguish Vietnamese "dạ" (wool overcoat/bouclé) from "da" (leather) before accent-stripped checks
            bool isWoolDa = rawFull.Contains("khoác dạ") || rawFull.Contains("áo dạ") || rawFull.Contains("vải dạ")
                || rawFull.Contains("chân váy dạ") || rawFull.Contains("váy dạ") || rawFull.Contains("đầm dạ")
                || rawFull.Contains("dạ tweed") || rawFull.Contains("dạ ép") || rawFull.Contains("dạ lông cừu");

            string? fab = isWoolDa ? "wool"
                : (full.Contains("vai lua") || full.Contains("chat lua") || full.Contains("ao lua") || full.Contains("dam lua") || full.Contains("vay lua") || HasPhrase(paddedText, "lua") || full.Contains("silk") || full.Contains("satin") || full.Contains("voan") || full.Contains("chiffon") || full.Contains("to tam")) ? "silk"
                : (!full.Contains("da ca") && (HasPhrase(paddedText, "ao da") || HasPhrase(paddedText, "quan da") || HasPhrase(paddedText, "vay da") || HasPhrase(paddedText, "khoac da") || text.Contains("da lon") || text.Contains("da pu") || text.Contains("da bo") || text.Contains("da that") || text.Contains("gia da") || mat == "da" || full.Contains("leather") || full.Contains("suede") || full.Contains("chat lieu da") || full.Contains("vai da"))) ? "leather"
                : (full.Contains("linen") || full.Contains("vai lanh") || full.Contains("soi lanh") || full.Contains("chat lanh") || full.Contains("ao lanh") || full.Contains("quan lanh") || full.Contains("dam lanh") || mat == "lanh") ? "linen"
                : (text.Contains("jean") || text.Contains("denim") || text.Contains("quan bo") || text.Contains("vai bo") || mat.Contains("denim") || mat.Contains("jean")) ? "denim"
                : (text.Contains("ao len") || text.Contains("vai len") || text.Contains("det kim") || text.Contains("cardigan") || text.Contains("ao ni") || text.Contains("quan ni") || mat == "len" || mat == "ni" || full.Contains("wool") || full.Contains("cashmere") || full.Contains("fleece") || full.Contains("ni bong") || full.Contains("da ca") || full.Contains("tweed") || full.Contains("flannel")) ? "wool"
                : (full.Contains("pique") || full.Contains("mat chim") || full.Contains("ca sau")) ? "pique"
                : (full.Contains("poplin") || full.Contains("broadcloth") || full.Contains("bamboo") || full.Contains("soi tre") || full.Contains("soi sen") || full.Contains("kate") || (full.Contains("oxford") && !cat.Contains("giay"))) ? "poplin"
                : (full.Contains("khaki") || full.Contains("kaki") || full.Contains("chino") || full.Contains("twill") || full.Contains("gabardine") || full.Contains("tuyet mua")) ? "khaki"
                : null;

            bool isSkirt = text.Contains("chan vay") || text.Contains("quan gia vay") || text.Contains("skirt")
                || rawCat.Contains("chân váy") || rawName.Contains("chân váy");

            // 1. Dresses / Jumpsuits / Áo dài (exclude "chân váy" which belongs to bottom slot so tops stay wearable)
            bool isDress = !isSkirt
                && (rawCat.Contains("đầm") || rawCat.Contains("váy liền") || rawName.Contains("váy đầm") || rawName.Contains("váy liền") || rawName.Contains("áo dài")
                    || (rawName.Contains("đầm") && !rawName.Contains("đầm tay") && !rawName.Contains("vải đầm"))
                    || (rawName.Contains("váy") && !rawName.Contains("chân váy") && !rawName.Contains("áo váy"))
                    || text.Contains("dress") || text.Contains("jumpsuit") || text.Contains("maxi"))
                && !cat.Contains("quan") && !cat.Contains("blazer") && !cat.Contains("jacket") && !cat.Contains("polo") && !cat.Contains("t-shirt");
            if (isDress)
                return (true, "full_body", "Full_Dress", fab ?? "silk", fit, 4.0m);

            // 2. Women's Skirts ("chân váy", "skirt") -> Bottom_Skirt (Three.js gracefully falls back to Bottom_Shorts if needed)
            if (isSkirt)
            {
                bool isFlaredSkirt = full.Contains("xoe") || full.Contains("xep ly") || full.Contains("chu a") || full.Contains("a-line") || full.Contains("pleated") || isWideOrOversize;
                string skirtFit = isSlim ? "slim" : (isFlaredSkirt ? "oversize" : fit);
                return (true, "bottom", "Bottom_Skirt", fab ?? "khaki", skirtFit, 4.0m);
            }

            // 3. Bottoms: Shorts, Jeans / Wide Jeans, Joggers (Bottom_Jogger), Tailored Trousers / Khaki Chinos (Bottom_Trousers)
            if (cat.Contains("short") || text.Contains("quan short") || text.Contains("quan dui") || text.Contains("quan ngo") || text.Contains("sooc") || text.Contains("bermuda") || HasPhrase(paddedText, "short"))
                return (true, "bottom", "Bottom_Shorts", fab ?? "khaki", fit, 4.5m);

            if ((cat.Contains("jean") || text.Contains("quan jean") || text.Contains("quan bo") || (text.Contains("denim") && cat.Contains("quan"))) && !cat.Contains("ao"))
            {
                bool isWideJean = isWideOrOversize || full.Contains("straight");
                return (true, "bottom", isWideJean ? "Bottom_Jeans_Wide" : "Bottom_Jeans", "denim", isWideJean ? "oversize" : fit, 3.0m);
            }

            if ((cat.Contains("quan ni") || text.Contains("quan ni") || text.Contains("jogger") || text.Contains("sweatpant") || text.Contains("track pant") || text.Contains("trackpant") || text.Contains("quan bo gau") || text.Contains("quan bo ong")) && !cat.Contains("ao"))
                return (true, "bottom", "Bottom_Jogger", fab ?? "wool", fit, 7.0m);

            if (cat.Contains("quan") || text.Contains("quan tay") || text.Contains("quan au") || text.Contains("quan kaki") || text.Contains("quan khaki") || text.Contains("chino") || text.Contains("slacks") || text.Contains("quan dai") || text.Contains("quan ong rong") || text.Contains("quan ong suong") || text.Contains("culottes") || text.Contains("palazzo") || text.Contains("trousers"))
                return (true, "bottom", "Bottom_Trousers", fab ?? "khaki", fit, 4.5m);

            // 4. Structured Outerwear: Blazer / Vest / Trench Coat / Măng tô / Áo khoác dạ
            bool isStructuredCoat = cat.Contains("blazer") || cat.Contains("vest") || text.Contains("blazer")
                || text.Contains("com le") || text.Contains("suit") || text.Contains("trench") || text.Contains("mang to")
                || rawName.Contains("khoác dạ") || rawName.Contains("áo dạ")
                || ((text.Contains("ao vest") || HasPhrase(paddedText, "vest")) && !text.Contains("ao thun") && !text.Contains("gile len"));
            if (isStructuredCoat)
            {
                string coatFab = fab ?? (isWoolDa ? "wool" : "khaki");
                return (true, "top", "Top_Blazer", coatFab, fit, 2.0m);
            }

            // 5. Dress & Casual Shirts (Poplin / Linen / Oxford)
            if (cat.Contains("so mi") || ((text.Contains("so mi") || HasPhrase(paddedText, "shirt")) && !text.Contains("t-shirt") && !text.Contains("tshirt") && !text.Contains("sweatshirt")))
                return (true, "top", "Top_Shirt", fab ?? "poplin", fit, 2.5m);

            // 6. Hoodies
            bool hasHood = cat.Contains("hoodie") || text.Contains("hoodie") || full.Contains("co mu") || full.Contains("mu trum");
            if (hasHood)
                return (true, "top", "Top_Hoodie", fab ?? "wool", fit == "regular" ? "oversize" : fit, 6.0m);

            // 7. Knitwear / Sweaters / Cardigans (check cardigan BEFORE generic "áo khoác" so "Áo khoác cardigan len" uses knitwear Top_Sweater instead of sport-zipper Top_Jacket)
            if (text.Contains("cardigan") || cat.Contains("ao len") || text.Contains("ao len") || text.Contains("sweater") || text.Contains("sweatshirt") || text.Contains("pullover") || text.Contains("gile len") || cat.Contains("ao ni") || text.Contains("ao ni"))
                return (true, "top", "Top_Sweater", fab ?? "wool", fit == "regular" ? "oversize" : fit, 6.5m);

            // 8. Jackets / Bombers / Windbreakers / Leather & Denim Jackets
            if (cat.Contains("jacket") || cat.Contains("khoac") || text.Contains("jacket") || text.Contains("bomber") || text.Contains("varsity") || text.Contains("windbreaker") || text.Contains("khoac gio") || text.Contains("ao khoac"))
                return (true, "top", "Top_Jacket", fab ?? "khaki", fit == "regular" ? "oversize" : fit, 3.5m);

            // 9. Polo shirts (Pique honeycomb weave)
            if (cat.Contains("polo") || text.Contains("polo"))
                return (true, "top", "Top_Polo", fab ?? "pique", fit, 6.5m);

            // 10. T-Shirts (Regular/Slim/Croptop vs Oversize/Boxy)
            return (true, "top", fit == "oversize" ? "Top_TShirt_Oversize" : "Top_TShirt", fab ?? "cotton", fit, 8.0m);
        }

        private static readonly (string K, string V)[] FashionColorHexMap =
        {
            // Whites / Creams / Ivories
            ("trang kem", "#F4EFE6"), ("trang sua", "#F7F3EB"), ("trang nga", "#F5F0E4"), ("trang tinh", "#F7F8FA"),
            ("off white", "#F4F1EA"), ("ivory", "#F5F0E4"), ("kem bo", "#F2E5C8"), ("kem sua", "#F4ECDC"),
            ("kem sang", "#F3EDE1"), ("ecru", "#EAE2D3"), ("oatmeal", "#DFD7C8"),
            // Beiges / Sands / Camel / Taupe
            ("be cat", "#DFC9AC"), ("be sang", "#EAE0D0"), ("be dam", "#C7B296"), ("be kem", "#EAE0CE"),
            ("vang cat", "#DEC6A1"), ("taupe", "#8B7D70"), ("camel", "#C19564"), ("khaki", "#C3B091"),
            // Browns / Mocha / Espresso / Coffee
            ("nau hat de", "#6E422B"), ("nau socola", "#4A2E20"), ("chocolate", "#4A2E20"), ("espresso", "#3B261D"),
            ("mocha", "#7A5A46"), ("ca phe", "#6B4C38"), ("coffee", "#6B4C38"), ("nau cafe", "#6B4C38"),
            ("nau bo", "#945D34"), ("nau tay", "#7D4E32"), ("nau dat", "#6B4835"), ("nau reu", "#5C503C"),
            ("nau sang", "#9E7858"), ("nau dam", "#472E20"), ("cognac", "#8F4F2B"), ("caramel", "#A86B3A"),
            // Blacks / Charcoals / Greys / Heather
            ("than chi", "#363A42"), ("charcoal", "#363A42"), ("den nham", "#26282E"), ("den tuyen", "#1D1F24"),
            ("xam tieu", "#8C929C"), ("xam khoi", "#7A818C"), ("xam tro", "#757B84"), ("xam long chuot", "#5A6069"),
            ("xam chi", "#494F58"), ("xam dam", "#4B5563"), ("ghi dam", "#525864"), ("ghi sang", "#CBD1D9"),
            ("xam sang", "#CBD1D9"), ("xam nhat", "#D5D9E0"), ("xam bac", "#C4CAD2"), ("silver", "#C4CAD2"),
            ("heather", "#9CA3AF"),
            // Blues / Navies / Denims / Pastels
            ("xanh navy", "#1F324D"), ("navy", "#1F324D"), ("xanh than", "#1D2B42"), ("xanh den", "#192336"),
            ("xanh coban", "#1D4ED8"), ("cobalt", "#1D4ED8"), ("xanh hoang gia", "#21469E"),
            ("xanh jean nhat", "#7C9EC0"), ("xanh jean dam", "#2D4764"), ("xanh jean", "#44688F"),
            ("xanh denim", "#44688F"), ("indigo", "#2B4263"), ("denim", "#44688F"),
            ("xanh da troi", "#639CD9"), ("sky blue", "#6DA5DF"), ("xanh baby", "#93B7DC"), ("baby blue", "#93B7DC"),
            ("xanh pastel", "#A3C4E0"), ("xanh bang", "#B5CDE0"), ("xanh co vit", "#1F5E6B"), ("teal", "#1F5E6B"),
            ("xanh ngoc luc bao", "#1D6B52"), ("xanh luc bao", "#1D6B52"), ("xanh ngoc", "#3A948E"),
            ("xanh dam", "#1E3A5F"), ("xanh nhat", "#84A9CF"), ("xanh duong", "#2C598A"),
            // Greens / Sage / Mint / Olive / Emerald
            ("xanh sage", "#8FA38E"), ("sage", "#8FA38E"), ("xanh mint", "#8CC2B0"), ("xanh bac ha", "#8CC2B0"),
            ("mint", "#8CC2B0"), ("xanh reu", "#425434"), ("xanh oliu", "#52623B"), ("olive", "#52623B"),
            ("xanh quan doi", "#4A5638"), ("emerald", "#1D6B52"), ("xanh la nhat", "#80AE8E"),
            ("xanh bo", "#76945A"), ("xanh la", "#2D5E40"),
            // Reds / Burgundy / Wine / Terracotta
            ("do ruou", "#6E1F2A"), ("do vang", "#6E1F2A"), ("do man", "#6B2232"), ("do do", "#78242A"),
            ("burgundy", "#73222C"), ("maroon", "#691F27"), ("wine", "#6E1F2A"), ("do dat", "#9C3D32"),
            ("terracotta", "#B2533E"), ("do tuoi", "#B8292B"), ("do cam", "#C44229"),
            // Pinks / Blush / Dusty Rose / Coral
            ("hong phan", "#E8BFC8"), ("hong pastel", "#EBC7D1"), ("hong nhat", "#EAC4CE"), ("hong baby", "#ECC5D0"),
            ("hong dat", "#B87A82"), ("hong ruoc", "#C4848C"), ("dusty rose", "#B87A82"), ("blush", "#E5B8C0"),
            ("hong dao", "#E6A59C"), ("hong san ho", "#D97773"), ("hong sen", "#BA4A78"),
            // Purples / Lavender / Lilac / Dusty Plum
            ("tim khoi", "#847691"), ("tim pastel", "#C2B3D6"), ("tim nhat", "#C2B3D6"), ("tim hoa ca", "#B49FCC"),
            ("lavender", "#B3A2CE"), ("lilac", "#BEA9D6"), ("tim than", "#3D2E54"), ("tim man", "#5E3254"),
            ("plum", "#5E3254"),
            // Yellows / Butter / Mustard / Oranges
            ("vang bo", "#F0DF9E"), ("butter", "#F0DF9E"), ("vang pastel", "#F2E4AD"), ("vang nhat", "#EFE0A6"),
            ("vang chanh", "#E2C844"), ("vang nghe", "#C98D26"), ("mustard", "#C69228"), ("vang dong", "#B58938"),
            ("cam dat", "#BA5B38"), ("cam chay", "#B8522A"), ("cam dao", "#E29578"), ("cam san ho", "#DC6D55"),
            // Single-word core base colors (evaluated last on word boundaries so compound shades always win)
            ("trang", "#F4F5F7"), ("white", "#F4F5F7"),
            ("den", "#23252A"), ("black", "#23252A"),
            ("beige", "#E3D6C0"), ("kem", "#EBE1CE"), ("be", "#E3D6C0"),
            ("nau", "#63432B"), ("brown", "#63432B"),
            ("xam", "#949BA6"), ("ghi", "#949BA6"), ("grey", "#949BA6"), ("gray", "#949BA6"),
            ("blue", "#2C598A"), ("green", "#2D5E40"),
            ("do", "#A3292B"), ("red", "#A3292B"),
            ("hong", "#CD7E95"), ("pink", "#D992A7"),
            ("tim", "#614D80"), ("purple", "#614D80"),
            ("vang", "#CFA032"), ("yellow", "#CFA032"),
            ("cam", "#C65D2B"), ("orange", "#C65D2B")
        };

        private static string SanitizeProductTextForColorLookup(string normProduct)
        {
            if (string.IsNullOrWhiteSpace(normProduct)) return string.Empty;
            // Remove non-color Vietnamese phrases whose accent-stripped forms collide with short color words ("cổ bẻ" -> "be", "bộ đồ" -> "do")
            return normProduct
                .Replace("co be", " ")
                .Replace("be trai", " ")
                .Replace("be gai", " ")
                .Replace("bo do", " ")
                .Replace("do bo", " ")
                .Replace("do the thao", " ")
                .Replace("do lot", " ")
                .Replace("do ngu", " ")
                .Replace("do bơi", " ")
                .Replace("do boi", " ")
                .Replace("tu do", " ")
                .Replace("cam giac", " ")
                .Replace("cam ket", " ");
        }

        public static string ResolveHex(string? colorName, string? productName = null)
        {
            var c = NormalizeVi(colorName);
            if (!string.IsNullOrWhiteSpace(c) && c != "mac dinh" && c != "default" && c != "tieu chuan")
            {
                var paddedC = PadTokens(c);
                foreach (var (k, v) in FashionColorHexMap)
                {
                    if (HasPhrase(paddedC, k)) return v;
                }
            }

            var p = SanitizeProductTextForColorLookup(NormalizeVi(productName));
            if (!string.IsNullOrWhiteSpace(p))
            {
                var paddedP = PadTokens(p);
                foreach (var (k, v) in FashionColorHexMap)
                {
                    if (HasPhrase(paddedP, k)) return v;
                }
                if (p.Contains("hoodie") || p.Contains("ao ni") || p.Contains("sweater")) return "#949BA6";
                if (p.Contains("jean") || p.Contains("denim")) return "#44688F";
                if (p.Contains("blazer") || p.Contains("vest")) return "#252F3F";
                if (p.Contains("trench") || p.Contains("mang to")) return "#C7B296";
                if (p.Contains("vay") || p.Contains("dam") || p.Contains("dress")) return "#E3D6C0";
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
                "Bottom_Jeans" or "Bottom_Jeans_Wide" => "/textures/fabrics/denim_blue.svg",
                "Top_Hoodie" or "Top_Sweater" or "Bottom_Jogger" => "/textures/fabrics/wool_knit.svg",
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
            const string resyncMarkerKey = "TryOn3D_SeedResynced_v8";
            bool runOneTimeResync = resyncMisclassified
                && !context.CauHinhHeThongs.AsNoTracking().Any(c => c.Key == resyncMarkerKey);

            // 1. Phân loại 3D: khi không cần resync toàn bảng thì chỉ tải các sản phẩm chưa được gán MaPhoi3D
            var productsQuery = context.SanPhams
                .Include(s => s.LoaiSanPham)
                .AsQueryable();

            if (!runOneTimeResync)
            {
                productsQuery = productsQuery.Where(s =>
                    s.ChoPhepThu3D
                    && (s.CustomGlbUrl == null || s.CustomGlbUrl == "")
                    && (s.MaPhoi3D == null || s.MaPhoi3D == ""));
            }

            var productsToClassify = productsQuery.ToList();
            bool changed = false;

            foreach (var sp in productsToClassify)
            {
                bool needsInitial = string.IsNullOrWhiteSpace(sp.MaPhoi3D) && sp.ChoPhepThu3D && string.IsNullOrWhiteSpace(sp.CustomGlbUrl);
                bool canResync = runOneTimeResync && sp.ChoPhepThu3D && string.IsNullOrWhiteSpace(sp.CustomGlbUrl);
                if (!needsInitial && !canResync) continue;

                var (allow, slot, mesh, fabric, fit, stretch) = Classify(sp.TenSanPham, sp.LoaiSanPham?.TenLoaiSanPham, sp.MoTa, sp.ChatLieu, sp.FormDang);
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
                    Description = "Đánh dấu đã đồng bộ 14 phôi trang phục 3D Giai đoạn 3 (v8), không ghi đè chỉnh sửa Admin"
                });
                changed = true;
            }

            // Nâng cấp một lần (lọc nhẹ): chuyển Blazer/Áo khoác/Áo nỉ đang dùng khuôn cũ sang khuôn riêng
            const string meshUpgradeKey = "TryOn3D_MeshUpgrade_Blazer_Jacket_Sweater_v2";
            if (!context.CauHinhHeThongs.AsNoTracking().Any(c => c.Key == meshUpgradeKey))
            {
                var legacyTops = context.SanPhams
                    .Include(s => s.LoaiSanPham)
                    .Where(p => p.ChoPhepThu3D
                             && (p.CustomGlbUrl == null || p.CustomGlbUrl == "")
                             && (p.MaPhoi3D == "Top_Shirt" || p.MaPhoi3D == "Top_Hoodie"))
                    .ToList();
                foreach (var sp in legacyTops)
                {
                    var (_, _, mesh, _, _, _) = Classify(sp.TenSanPham, sp.LoaiSanPham?.TenLoaiSanPham, sp.MoTa, sp.ChatLieu, sp.FormDang);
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

            // Nâng cấp một lần (lọc nhẹ): đồng bộ phôi váy/chân váy/cardigan/khoác dạ/trench & 9 chất liệu dệt PBR
            const string cutWeaveUpgradeKey = "TryOn3D_CutAndWeaveUpgrade_v12";
            if (!context.CauHinhHeThongs.AsNoTracking().Any(c => c.Key == cutWeaveUpgradeKey))
            {
                var candidateProducts = context.SanPhams
                    .Include(s => s.LoaiSanPham)
                    .Where(p => p.ChoPhepThu3D && (p.CustomGlbUrl == null || p.CustomGlbUrl == ""))
                    .ToList();
                foreach (var sp in candidateProducts)
                {
                    var (allow, slot, mesh, fabric, fit, _) = Classify(sp.TenSanPham, sp.LoaiSanPham?.TenLoaiSanPham, sp.MoTa, sp.ChatLieu, sp.FormDang);
                    if (!allow) continue;
                    bool meshNeedsFix = (mesh == "Full_Dress" && sp.MaPhoi3D != "Full_Dress")
                                     || (mesh == "Bottom_Shorts" && sp.MaPhoi3D == "Bottom_Trousers")
                                     || (mesh == "Top_Blazer" && (sp.MaPhoi3D == "Top_Jacket" || sp.MaPhoi3D == "Top_Shirt"))
                                     || (mesh == "Top_Sweater" && (sp.MaPhoi3D == "Top_Jacket" || sp.MaPhoi3D == "Top_Hoodie"))
                                     || (mesh == "Bottom_Jeans_Wide" && sp.MaPhoi3D == "Bottom_Jeans");
                    if (meshNeedsFix)
                    {
                        sp.ViTriMac3D = slot;
                        sp.MaPhoi3D = mesh;
                        sp.FormDang3D = fit;
                        changed = true;
                    }
                    if ((string.IsNullOrWhiteSpace(sp.ChatLieuVai3D) || sp.ChatLieuVai3D == "cotton") && fabric != "cotton")
                    {
                        sp.ChatLieuVai3D = fabric;
                        changed = true;
                    }
                }
                context.CauHinhHeThongs.Add(new CauHinhHeThong
                {
                    Key = cutWeaveUpgradeKey,
                    Value = DateTime.Now.ToString("O"),
                    Description = "Đã đồng bộ phôi cắt may & 9 chất liệu dệt vải PBR v12"
                });
                changed = true;
            }

            // Nâng cấp một lần v13: đồng bộ phôi Blender 5.3 mới (Bottom_Trousers, Bottom_Jogger, Bottom_Skirt)
            const string meshMapV13Key = "TryOn3D_MeshMap_v13";
            if (!context.CauHinhHeThongs.AsNoTracking().Any(c => c.Key == meshMapV13Key))
            {
                var v13Products = context.SanPhams
                    .Include(s => s.LoaiSanPham)
                    .Where(p => p.ChoPhepThu3D && (p.CustomGlbUrl == null || p.CustomGlbUrl == ""))
                    .ToList();
                foreach (var sp in v13Products)
                {
                    var (allow, slot, mesh, fabric, fit, stretch) = Classify(
                        sp.TenSanPham,
                        sp.LoaiSanPham?.TenLoaiSanPham,
                        sp.MoTa,
                        sp.ChatLieu,
                        sp.FormDang);
                    if (!allow) continue;

                    bool needsSync = sp.ViTriMac3D != slot
                        || sp.MaPhoi3D != mesh
                        || string.IsNullOrWhiteSpace(sp.ChatLieuVai3D)
                        || (sp.ChatLieuVai3D == "cotton" && fabric != "cotton")
                        || sp.FormDang3D != fit;

                    if (needsSync)
                    {
                        sp.ViTriMac3D = slot;
                        sp.MaPhoi3D = mesh;
                        if (string.IsNullOrWhiteSpace(sp.ChatLieuVai3D) || sp.ChatLieuVai3D == "cotton" || fabric != "cotton")
                        {
                            sp.ChatLieuVai3D = fabric;
                        }
                        sp.FormDang3D = fit;
                        sp.DoCoGianVai = stretch;
                        changed = true;
                    }
                }
                context.CauHinhHeThongs.Add(new CauHinhHeThong
                {
                    Key = meshMapV13Key,
                    Value = DateTime.Now.ToString("O"),
                    Description = "Đã đồng bộ phôi trang phục Blender 5.3 v13 (Bottom_Trousers, Bottom_Jogger, Bottom_Skirt)"
                });
                changed = true;
            }

            if (changed)
            {
                context.SaveChanges();
                changed = false;
            }

            // 2. Tự động gán MaMauHex và AnhTextureVaiUrl chỉ cho các biến thể còn thiếu hoặc nâng cấp 1 lần các mã màu thô/generic
            const string hexResyncKey = "TryOn3D_FashionHexPalette_v12";
            bool runFilteredHexUpgrade = !context.CauHinhHeThongs.AsNoTracking().Any(c => c.Key == hexResyncKey);
            var coarseGenericHexes = new[]
            {
                "#CBD5E1", "#15803D", "#DC2626", "#2563EB",
                "#9CA3AF", "#63432B", "#E3D6C0", "#EBE1CE", "#F4F5F7",
                "#2E5A88", "#2D5A3C", "#9E2A2B", "#C87A92", "#5D4B7A", "#C99A2E", "#C25928"
            };

            var variantsQuery = context.BienTheSanPhams
                .Include(b => b.SanPham)
                .AsQueryable();

            if (!runOneTimeResync)
            {
                if (runFilteredHexUpgrade)
                {
                    variantsQuery = variantsQuery.Where(b =>
                        b.MaMauHex == null || b.MaMauHex == "" || coarseGenericHexes.Contains(b.MaMauHex)
                        || (b.SanPham != null && b.SanPham.ChoPhepThu3D && (b.AnhTextureVaiUrl == null || b.AnhTextureVaiUrl == "")));
                }
                else
                {
                    variantsQuery = variantsQuery.Where(b =>
                        b.MaMauHex == null || b.MaMauHex == "" || b.MaMauHex == "#CBD5E1"
                        || (b.SanPham != null && b.SanPham.ChoPhepThu3D && (b.AnhTextureVaiUrl == null || b.AnhTextureVaiUrl == "")));
                }
            }

            var variants = variantsQuery.ToList();
            foreach (var bt in variants)
            {
                bool isCoarseOrEmpty = string.IsNullOrWhiteSpace(bt.MaMauHex)
                    || bt.MaMauHex == "#CBD5E1"
                    || (runFilteredHexUpgrade && coarseGenericHexes.Contains(bt.MaMauHex));

                if (isCoarseOrEmpty || runOneTimeResync)
                {
                    var resolved = ResolveHex(bt.MauSac, bt.SanPham?.TenSanPham);
                    if (!string.IsNullOrWhiteSpace(resolved) && resolved != "#CBD5E1" && resolved != bt.MaMauHex
                        && (isCoarseOrEmpty || bt.MauSac == "Mặc định"))
                    {
                        bt.MaMauHex = resolved;
                        changed = true;
                    }
                    else if (string.IsNullOrWhiteSpace(bt.MaMauHex))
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
            if (runFilteredHexUpgrade)
            {
                context.CauHinhHeThongs.Add(new CauHinhHeThong
                {
                    Key = hexResyncKey,
                    Value = DateTime.Now.ToString("O"),
                    Description = "Đã nâng cấp bảng màu thời trang 60+ sắc thái Hex 3D v12 (chỉ lọc mã màu thô)"
                });
                changed = true;
            }
            if (changed)
            {
                context.SaveChanges();
                changed = false;
            }

            // 3. Điền thông số cm thực tế chỉ cho các dòng GoiYKichCos chưa đầy đủ
            var incompleteSizeRows = context.GoiYKichCos
                .Include(g => g.BienTheSanPham)
                .ThenInclude(b => b!.SanPham)
                .Where(g => !g.MaSanPham.HasValue || (!g.VongEoTrangPhucCm.HasValue && !g.VongNgucTrangPhucCm.HasValue))
                .ToList();

            foreach (var row in incompleteSizeRows)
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

            // 4. Bổ sung mốc size S/M/L/XL còn thiếu bằng truy vấn chiếu nhẹ AsNoTracking (0 tracking nếu đã đủ)
            var stdSizes = new[] { "S", "M", "L", "XL" };
            var rowsByProduct = context.GoiYKichCos
                .AsNoTracking()
                .Where(r => r.MaSanPham.HasValue)
                .Select(r => new { MaSanPham = r.MaSanPham!.Value, r.KichCoGoiY })
                .AsEnumerable()
                .GroupBy(r => r.MaSanPham)
                .ToDictionary(
                    g => g.Key,
                    g => g.Select(x => (x.KichCoGoiY ?? string.Empty).Trim().ToUpperInvariant()).ToHashSet());

            var active3dProducts = context.SanPhams
                .AsNoTracking()
                .Where(p => p.ChoPhepThu3D)
                .Select(p => new
                {
                    p.MaSanPham,
                    p.ViTriMac3D,
                    p.FormDang3D,
                    Variants = p.BienTheSanPhams
                        .Select(b => new { b.MaBienThe, b.KichCo })
                        .ToList()
                })
                .ToList();

            foreach (var sp in active3dProducts)
            {
                var existingSet = rowsByProduct.GetValueOrDefault(sp.MaSanPham) ?? new HashSet<string>();
                var targetSizes = new List<string>(stdSizes);
                foreach (var bt in sp.Variants)
                {
                    var code = bt.KichCo?.Trim();
                    if (!string.IsNullOrEmpty(code) && !targetSizes.Contains(code, StringComparer.OrdinalIgnoreCase))
                    {
                        targetSizes.Add(code);
                    }
                }

                var slot = sp.ViTriMac3D ?? "top";
                var fit = sp.FormDang3D ?? "regular";
                foreach (var sz in targetSizes)
                {
                    if (existingSet.Contains(sz.ToUpperInvariant())) continue;

                    var matchingBt = sp.Variants.FirstOrDefault(b => (b.KichCo ?? string.Empty).Trim().Equals(sz, StringComparison.OrdinalIgnoreCase));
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

        /// <summary>
        /// Đồng bộ dữ liệu 3D riêng cho 1 sản phẩm vừa tạo/chỉnh sửa trong Admin (tránh quét toàn bộ CSDL).
        /// </summary>
        public static async Task EnsureTryOn3DDataForProductAsync(ApplicationDbContext context, int maSanPham)
        {
            var sp = await context.SanPhams
                .Include(s => s.LoaiSanPham)
                .Include(s => s.BienTheSanPhams)
                .FirstOrDefaultAsync(s => s.MaSanPham == maSanPham);

            if (sp == null) return;

            bool changed = false;

            if (string.IsNullOrWhiteSpace(sp.MaPhoi3D) && sp.ChoPhepThu3D && string.IsNullOrWhiteSpace(sp.CustomGlbUrl))
            {
                var (allow, slot, mesh, fabric, fit, stretch) = Classify(sp.TenSanPham, sp.LoaiSanPham?.TenLoaiSanPham, sp.MoTa, sp.ChatLieu, sp.FormDang);
                sp.ChoPhepThu3D = allow;
                sp.ViTriMac3D = slot;
                sp.MaPhoi3D = mesh;
                sp.ChatLieuVai3D = fabric;
                sp.FormDang3D = fit;
                sp.DoCoGianVai = stretch;
                changed = true;
            }

            foreach (var bt in sp.BienTheSanPhams)
            {
                if (string.IsNullOrWhiteSpace(bt.MaMauHex) || bt.MaMauHex == "#CBD5E1")
                {
                    var resolved = ResolveHex(bt.MauSac, sp.TenSanPham);
                    if (!string.IsNullOrWhiteSpace(resolved) && resolved != bt.MaMauHex)
                    {
                        bt.MaMauHex = resolved;
                        changed = true;
                    }
                }
                if (sp.ChoPhepThu3D && string.IsNullOrWhiteSpace(bt.AnhTextureVaiUrl))
                {
                    var nextTex = ResolveDefaultFabricTexture(sp.ChatLieuVai3D, sp.MaPhoi3D, sp.TenSanPham);
                    if (bt.AnhTextureVaiUrl != nextTex)
                    {
                        bt.AnhTextureVaiUrl = nextTex;
                        changed = true;
                    }
                }
            }

            if (sp.ChoPhepThu3D)
            {
                var existingSizes = (await context.GoiYKichCos
                    .AsNoTracking()
                    .Where(g => g.MaSanPham == sp.MaSanPham)
                    .Select(g => g.KichCoGoiY)
                    .ToListAsync())
                    .Select(s => (s ?? string.Empty).Trim().ToUpperInvariant())
                    .ToHashSet();

                var targetSizes = new List<string> { "S", "M", "L", "XL" };
                foreach (var bt in sp.BienTheSanPhams)
                {
                    var code = bt.KichCo?.Trim();
                    if (!string.IsNullOrEmpty(code) && !targetSizes.Contains(code, StringComparer.OrdinalIgnoreCase))
                    {
                        targetSizes.Add(code);
                    }
                }

                var slot = sp.ViTriMac3D ?? "top";
                var fit = sp.FormDang3D ?? "regular";
                foreach (var sz in targetSizes)
                {
                    if (existingSizes.Contains(sz.ToUpperInvariant())) continue;

                    var matchingBt = sp.BienTheSanPhams.FirstOrDefault(b => (b.KichCo ?? string.Empty).Trim().Equals(sz, StringComparison.OrdinalIgnoreCase));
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
                    existingSizes.Add(sz.ToUpperInvariant());
                    changed = true;
                }
            }

            if (changed)
            {
                await context.SaveChangesAsync();
            }
        }
    }
}
