# build/ — tài nguyên đóng gói

- `icon.png` — icon app (512×512). Đây là **icon tạm** do script sinh ra.
  Muốn dùng icon riêng: thay `icon.png` bằng ảnh **vuông tối thiểu 512×512** (giữ nguyên tên).
  electron-builder tự chuyển sang `.icns` (macOS) và `.ico` (Windows) khi build.
- Không cần chỉnh `package.json` khi đổi icon — chỉ cần thay file này.
