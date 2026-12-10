using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace DoAnCoSo.Models
{
    /// <summary>
    /// Lưu trữ hồ sơ vóc dáng 3D & số đo nhân trắc học của khách hàng (hoặc khách vãng lai theo SessionKey).
    /// </summary>
    public class HoSoVocDang
    {
        [Key]
        public int MaHoSo { get; set; }

        [ForeignKey("NguoiDung")]
        public int? MaNguoiDung { get; set; }

        [StringLength(100)]
        public string? SessionKey { get; set; }

        [Required]
        [StringLength(15)]
        public string GioiTinh { get; set; } = "male";

        public decimal ChieuCaoCm { get; set; } = 170m;

        public decimal CanNangKg { get; set; } = 65m;

        public decimal RongVaiCm { get; set; } = 42m;

        public decimal VongNgucCm { get; set; } = 92m;

        public decimal VongEoCm { get; set; } = 76m;

        public decimal VongHongCm { get; set; } = 94m;

        [StringLength(15)]
        public string MaMauDaHex { get; set; } = "#E5B89B";

        public string MorphTargetsJson { get; set; } = "{\"Fat\":0,\"Thin\":0,\"ShoulderWidth\":0.25,\"ChestSize\":0.27,\"WaistWidth\":0.25,\"HipWidth\":0.29}";

        [StringLength(20)]
        public string NguonDuLieu { get; set; } = "default";

        public DateTime NgayCapNhat { get; set; } = DateTime.Now;

        public virtual NguoiDung? NguoiDung { get; set; }
    }
}
