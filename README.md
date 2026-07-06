# AutoFB

Tool desktop **tự động đăng bài lên Facebook Group** theo nội dung và lịch cài sẵn.
Chạy trên **Windows** và **macOS**, giao diện đơn giản.

> ⚠️ **Lưu ý:** Đăng tự động có thể vi phạm Điều khoản dịch vụ của Facebook và dẫn tới
> việc tài khoản bị hạn chế/khoá. Chỉ dùng cho tài khoản & nhóm bạn có quyền, đặt giãn
> cách hợp lý và không spam. Bạn tự chịu trách nhiệm khi sử dụng.

## Tính năng
- **Nhiều tài khoản** — mỗi tài khoản dùng 1 profile trình duyệt riêng (session tách biệt, không lưu mật khẩu; đăng nhập 1 lần).
- **Nội dung** — text, ảnh, video, link.
- **Lịch linh hoạt** — đăng 1 lần (hẹn giờ) hoặc lặp định kỳ (theo giờ + thứ trong tuần).
- **Đăng ngay** — chạy tức thì không cần tạo lịch.
- **Giãn cách ngẫu nhiên** giữa các nhóm để giảm rủi ro.
- **Nhật ký realtime** + chụp màn hình khi lỗi.

## Vì sao dùng trình duyệt tự động (không dùng API)?
Facebook đã **ngừng cung cấp Groups API** (quyền `publish_to_groups` bị gỡ), nên không còn
cách chính thức để đăng lên group. Tool điều khiển trình duyệt thật qua **Playwright** để
giả lập thao tác người dùng.

## Chống nhận diện
Tool mở trình duyệt bằng Playwright (`launchPersistentContext`) nhưng **tinh chỉnh cho giống
trình duyệt thật**: bỏ cờ `--enable-automation`, vá `navigator.webdriver=false`, plugins, ngôn
ngữ, `window.chrome`, WebGL... Ưu tiên dùng **Google Chrome thật** (`channel: 'chrome'`) nếu đã
cài để có UA/codec thật; chưa cài thì tự dùng Chromium đóng gói. Nên để **hiện cửa sổ (headed)** —
ở chế độ ẩn (headless), UA lộ chuỗi "HeadlessChrome".

## Yêu cầu
- Node.js 18+ (khuyến nghị 20/22)
- Nên **cài Google Chrome** để dùng trình duyệt thật (không bắt buộc — thiếu thì fallback
  Chromium đóng gói). Cài ở vị trí lạ thì nhập đường dẫn ở tab Cài đặt.

## Cài đặt & chạy (chế độ dev)
```bash
npm install      # cài deps + tự tải Chromium cho Playwright
npm start        # mở app
```

## Đóng gói thành app
```bash
npm run dist:win   # tạo file cài .exe (chạy trên Windows)
npm run dist:mac   # tạo .dmg (chạy trên macOS)
```
> Build cho Windows nên thực hiện trên máy Windows, build cho macOS trên máy Mac.

## Cách dùng nhanh
1. **Tài khoản** → thêm tài khoản → **Đăng nhập** (đăng nhập Facebook trong cửa sổ mở ra, xong thì đóng cửa sổ).
2. **Nhóm** → thêm URL các group đích (có thể thêm hàng loạt).
3. **Bài viết** → soạn nội dung, đính kèm ảnh/video/link, lưu.
4. **Lịch đăng** → chọn tài khoản + bài + nhóm, đặt kiểu *1 lần* hoặc *lặp định kỳ*.
   **hoặc** → tab **Đăng ngay** để chạy tức thì.
5. **Nhật ký** → theo dõi kết quả.

## Dữ liệu lưu ở đâu?
- macOS: `~/Library/Application Support/autofb/store/`
- Windows: `%APPDATA%\autofb\store\`
- Gồm `db.json` (dữ liệu), `profiles/` (session từng account), `screenshots/` (ảnh lỗi).

## Khi Facebook đổi giao diện → tool không đăng được?
Các selector giao diện nằm tập trung ở `src/core/poster.js` (biến `SELECTORS`).
Chỉ cần cập nhật lại các selector ở đây là chạy lại được.
