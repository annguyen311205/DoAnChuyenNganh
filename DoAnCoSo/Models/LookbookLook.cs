namespace DoAnCoSo.Models
{
    /// <summary>
    /// Một "bộ phối người mẫu" hiển thị ở mục Lookbook của Phòng thử đồ 3D:
    /// ảnh người mẫu mặc đồ (chụp thật hoặc tạo bằng AI) + 3 điểm ghim ①②③ trỏ tới Áo / Quần / Giày-Phụ kiện.
    /// Danh sách được lưu dạng JSON trong bảng CauHinhHeThong (Key = "Outfit_LookbookLooks") nên không cần đổi cấu trúc CSDL.
    /// </summary>
    public class LookbookLook
    {
        /// <summary>Mã định danh ngắn (tự sinh)</summary>
        public string Id { get; set; } = Guid.NewGuid().ToString("N")[..8];

        /// <summary>Tên bộ phối, ví dụ "Áo Polo Kẻ Ngang & Quần Jeans Wash"</summary>
        public string Title { get; set; } = "";

        /// <summary>Dịp mặc, ví dụ "Cuối tuần"</summary>
        public string Tagline { get; set; } = "";

        /// <summary>Mô tả phong cách ngắn, ví dụ "Polo kẻ ngang, jeans wash"</summary>
        public string Vibe { get; set; } = "";

        /// <summary>Đường dẫn ảnh người mẫu (nên là ảnh dọc 2:3 hoặc 3:4, nền trong suốt hoặc nền sáng)</summary>
        public string Image { get; set; } = "";

        public int? TopId { get; set; }
        public int? BottomId { get; set; }
        public int? AccId { get; set; }

        /// <summary>Vị trí điểm ghim theo % từ cạnh trên / cạnh trái của ảnh</summary>
        public decimal TopPinTop { get; set; } = 38;
        public decimal TopPinLeft { get; set; } = 50;
        public decimal BottomPinTop { get; set; } = 68;
        public decimal BottomPinLeft { get; set; } = 47;
        public decimal AccPinTop { get; set; } = 93;
        public decimal AccPinLeft { get; set; } = 53;

        /// <summary>Có hiển thị ngoài trang khách hay không</summary>
        public bool HienThi { get; set; } = true;
    }

    /// <summary>
    /// Dữ liệu một bộ phối đã ghép sẵn sản phẩm, dùng để vẽ trang Phòng thử đồ.
    /// </summary>
    public class LookbookLookView
    {
        public int Index { get; set; }
        public string Code { get; set; } = "";
        public LookbookLook Look { get; set; } = new();
        public SanPham? Top { get; set; }
        public SanPham? Bottom { get; set; }
        public SanPham? Acc { get; set; }
    }
}
