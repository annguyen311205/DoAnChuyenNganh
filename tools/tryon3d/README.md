# Công cụ dựng khuôn 3D Blazer & Áo khoác

Các script này đã được chạy sẵn: hai file `wwwroot/models/avatar_male.glb` và `avatar_female.glb` mới đã có
thêm 2 khuôn `Top_Blazer` và `Top_Jacket`. Chỉ cần chạy lại khi bạn thay file avatar gốc.

Yêu cầu: Python 3, `pip install pygltflib numpy scipy opencv-python pillow`

```
cd tools/tryon3d
python build_blazer.py  avatar_male_goc.glb  tam.glb      # thêm Top_Blazer (từ khuôn sơ mi)
python build_jacket.py  tam.glb  avatar_male.glb          # thêm Top_Jacket (từ khuôn hoodie, bỏ mũ + túi)
```
Làm tương tự cho avatar_female. Nhớ tăng `?v=release_vX` trong avatar-studio-3d.js để trình duyệt tải file mới.

Cách dựng:
- **Top_Blazer**: lấy lưới áo sơ mi, nới vải ra 7,5 mm, kéo dài vạt áo ~10 cm phủ hông, may gọn tay áo sát cánh tay,
  khoét cổ chữ V, thêm ve áo (tông đậm hơn), 2 cúc sừng và lớp sơ mi trắng bên trong. Giữ nguyên 6 morph target
  (Fat, Thin, ShoulderWidth, ChestSize, WaistWidth, HipWidth) nên áo vẫn co giãn theo số đo.
- **Top_Jacket**: lấy lưới hoodie, bỏ mũ trùm và túi kangaroo (cả hình, normal map, AO), thêm khóa kéo giữa thân.

## Cập nhật: khuôn áo nỉ + làm sạch vết lõm
```
python build_jacket.py   tam.glb  tam2.glb        # thêm Top_Jacket và Top_Sweater (áo nỉ cổ tròn, không mũ/túi)
python clean_spots.py    tam2.glb tam3.glb        # xóa vết rốn/ngực/túi nướng sẵn trong texture
python smooth_front.py   tam3.glb avatar_male.glb Top_TShirt,Top_Polo,Top_Sweater,Top_Jacket,Top_Hoodie
```
