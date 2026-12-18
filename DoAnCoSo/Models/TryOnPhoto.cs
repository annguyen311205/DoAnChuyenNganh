namespace DoAnCoSo.Models
{
    /// <summary>
    /// Một ảnh "người mẫu thật" cho Chế độ ảnh thật của Phòng thử đồ:
    /// ảnh người mẫu (tạo sẵn bằng AI hoặc chụp thật) mặc đúng một cặp Áo + Quần (hoặc một bộ Đầm).
    /// Danh sách lưu dạng JSON trong CauHinhHeThong (Key = "TryOn_PhotoLooks"), không cần đổi CSDL.
    /// </summary>
    public class TryOnPhoto
    {
        public string Id { get; set; } = Guid.NewGuid().ToString("N")[..10];

        /// <summary>"female" hoặc "male"</summary>
        public string Gender { get; set; } = "female";

        public int? TopId { get; set; }
        public int? BottomId { get; set; }

        /// <summary>Đầm / bộ liền (khi có thì bỏ qua TopId, BottomId)</summary>
        public int? FullId { get; set; }

        public string Image { get; set; } = "";

        public DateTime NgayTao { get; set; } = DateTime.Now;

        /// <summary>true nếu ảnh do AI (Hugging Face) tự tạo khi khách chọn đồ</summary>
        public bool Ai { get; set; }
    }
}
