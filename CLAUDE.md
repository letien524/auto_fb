# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Dự án
AutoFB — tool desktop (Electron) tự động đăng bài lên Facebook Group theo nội dung + lịch,
chạy trên Windows và macOS. Đăng bài bằng **browser automation (Playwright)**, KHÔNG dùng
Graph API vì Facebook đã ngừng Groups API. Giao diện tiếng Việt.

## Lệnh thường dùng
```bash
npm install          # cài deps; postinstall tự chạy `playwright install chromium`
npm start            # chạy app dev (electron .)
npm run dist:win     # đóng gói .exe (chạy trên máy Windows)
npm run dist:mac     # đóng gói .dmg (chạy trên máy Mac)
node --check <file>  # kiểm tra syntax nhanh 1 file
```
Chưa có test runner. Kiểm thử logic core headless bằng cách `require` trực tiếp các module
trong `src/core/` từ một script node (xem ví dụ smoke test đã dùng: khởi tạo Store/Scheduler/
Poster với thư mục tạm).

## Kiến trúc
Electron 2 tiến trình, IPC qua `invoke/handle`:

- **Main process** (`main.js`) — khởi tạo toàn bộ singleton (`store`, `logger`,
  `browserManager`, `poster`, `scheduler`), đăng ký mọi `ipcMain.handle(...)`, và chứa các
  hàm điều phối cốt lõi:
  - `runCampaign({accountIds, groupIds, postId, variations, scheduleId})` — chiến dịch
    **nhiều tài khoản**: chia nhóm luân phiên `group[i] -> account[i % k]`, gom theo tài khoản
    để mở trình duyệt 1 lần/tài khoản, giãn cách ngẫu nhiên `[minDelaySec,maxDelaySec]`, ghi log
    từng nhóm, phát `posting:start` / `posting:progress` (kèm `percent`) / `posting:done`.
  - `executeSchedule(scheduleId)` — đọc `accountIds` (fallback `accountId`) của lịch rồi gọi
    `runCampaign`. Gọi bởi scheduler khi tới giờ.
  - IPC chính của UI mới: `campaign:start` (đăng ngay) và `campaign:schedule` (tạo lịch).
    `runPosting`/`post:now` (1 tài khoản) vẫn còn nhưng UI hiện tại dùng campaign.
- **Preload** (`preload.js`) — `contextBridge` phơi `window.api.*` (không bật nodeIntegration).
  Mọi thao tác renderer→main đi qua đây; thêm chức năng mới phải khai báo ở CẢ preload và main.
- **Renderer** (`renderer/`) — SPA thuần (không framework), 4 tab: **Campaign / Bài viết /
  Lịch sử / Cài đặt**.
  - **Campaign** (`#tab-campaign`) là **danh sách chiến dịch đã lưu** (`#camp-table`) + nút
    **New campaign** mở form `#modal-campaign`. Form dùng lại 4 popup chọn (tài khoản
    `#modal-accounts`, nhóm `#modal-groups`, bài `#modal-posts`, lịch `#modal-schedule`) qua các
    hàng `.cf-row[data-open]`; state form gom trong object `wiz` (`editingId`, `name`, Set
    `accountIds`/`groupIds`, `postId`, `aiMode`, `schedule`). Cờ AI (`#cf-ai`) ở **cấp campaign**.
    3 nút: **Lưu** (`campaign:save`, status `pending`/`scheduled`), **Lưu & tạo bài AI**
    (`campaign:generate` → sinh nội dung trước, status `generating`→`generated`, chưa đăng),
    **Lưu & chạy** (`campaign:run` → đăng ngay, status `processing`). Mỗi dòng có Chạy/Dừng,
    xem/sửa nội dung đã gen (`#spin-modal` qua `openSavedContentModal`), Sửa/Nhân bản/Xoá, và
    tiến trình realtime (map theo `activity:update.campaignId`). Dưới cùng vẫn là action panel
    (`#activity-list`) + progress bar (`#prog-fill`) + log realtime (`#home-log`).
  - **Cài đặt** có 3 sub-tab: Tài khoản (quản lý acc + đăng nhập + quét nhóm), Thời gian &
    Trình duyệt (giãn cách/headless/chromePath), Cấu hình AI.
  - `state` cục bộ nạp qua `getAll`; realtime qua
    `api.onLog/onStart/onProgress/onDone/onFetchProgress/onActivity/onHistoryRec/onCampaignChanged`.

### Core modules (`src/core/`)
- `store.js` — persistence JSON 1 file (`db.json`). Collections: `accounts`, `groups`,
  `posts`, `campaigns` (chiến dịch đã lưu: `aiMode`, `variations:[{groupId,content,ai}]`,
  `schedule`, `status`, `scheduleId`, `stats`), `schedules`, `history`, `logs`, `settings`.
  API generic: `add/update/remove/get/list`.
  `Store.id(prefix)` sinh id. Không có DB ngoài.
- `browser.js` `BrowserManager` — Playwright `launchPersistentContext` (profile riêng mỗi
  account tại `profiles/<accountId>`) **kèm tinh chỉnh giống trình duyệt thật**: ưu tiên
  `channel:'chrome'` (hoặc `executablePath: settings.chromePath`), fallback Chromium đóng gói;
  `ignoreDefaultArgs:['--enable-automation']` + `REAL_ARGS` (disable AutomationControlled,
  infobars...); `locale`/`timezoneId`/`viewport` thực tế; `addInitScript(STEALTH_INIT)` vá
  `navigator.webdriver/languages/plugins`, `window.chrome`, `permissions.query`, WebGL vendor.
  Verified: `navigator.webdriver=false`. `_open: accountId -> BrowserContext`; `close()` =
  `context.close()`. Constructor `(dataDir, getSettings)` đọc `headless`/`chromePath` runtime.
  ⚠️ headless=true làm UA lộ "HeadlessChrome" → mặc định & khuyến nghị headed. `login()` resolve
  khi context 'close' (user đóng cửa sổ). `scrapeJoinedGroups(...)` mở `groups/joins/`, cuộn tải
  hết, gom link `/groups/<id>/` + tên (lọc `RESERVED`) → modal chọn nhiều → `group:addSelected`.
- `poster.js` `Poster` — engine đăng 1 bài lên 1 nhóm. **Mọi selector Facebook gom trong
  hằng `SELECTORS`** (hỗ trợ cả UI tiếng Việt lẫn tiếng Anh, nhiều fallback). Khi FB đổi giao
  diện và tool hỏng, sửa ở đây trước. Chụp screenshot vào `<userData>/store/screenshots/` khi lỗi.
- `scheduler.js` `Scheduler` — bọc `node-schedule`. `type:'once'` dùng `Date`, `type:'recurring'`
  dùng cron 5 trường `"m h * * dow"`. `reloadAll()` nạp lại toàn bộ job đang bật lúc khởi động.
  `Scheduler.buildCron({hour,minute,weekdays})` tạo cron từ lựa chọn GUI.
- `logger.js` `Logger` — ghi vào Store (giữ tối đa 1000 log) + console + callback realtime.
- `spinner.js` — sinh biến thể nội dung (mỗi nhóm 1 bản). `generate(settings, text, count)` ưu
  tiên AI theo `settings.ai.provider` (`claude`|`gemini`|`openai`, gọi REST bằng global `fetch`),
  thiếu key hoặc lỗi thì **fallback `offlineSpin`** (spintax `{a|b|c}` + biến thể nhẹ). Trả
  `{method, variations[]}`. Prompt yêu cầu tách các bản bằng `###V###`.

### Luồng "spin" (nội dung khác nhau theo nhóm)
- `runPosting`/`executeSchedule`/`post:now` nhận `variations[]` **cùng thứ tự với `groups`**;
  mỗi nhóm đăng `Object.assign(post, {content: variations[i]})`. Link giữ nguyên, không spin.
- Lịch lưu `schedule.variations` (align theo `groupIds`; khi 1 nhóm bị xoá, `executeSchedule`
  ghép cặp `(group, variation)` rồi lọc để giữ đúng align).
- GUI: checkbox `#run-spin`/`#sch-spin` → mở modal `#spin-modal` xem trước/sửa/tạo lại từng bản
  (IPC `spin:generate`) trước khi đăng/tạo lịch.
- Cấu hình AI ở tab Cài đặt: `settings.ai = { provider, keys:{claude,gemini,openai}, models:{...} }`.
  Key lưu cục bộ trong `db.json`.

## Quy ước khi thêm tính năng
- Luồng dữ liệu: renderer gọi `window.api.x` → `ipcMain.handle('x')` trong main → thao tác
  `store`/`poster`/... → renderer `refresh()` đọc lại toàn bộ qua `data:all`. Giữ nguyên mẫu này.
- Thời gian lưu dạng ISO string; format hiển thị ở renderer (`fmt`, `cronText`).
- Đường dẫn media là path tuyệt đối trên máy user (chọn qua dialog ở main). Không copy file.
- Sửa selector đăng bài chỉ ở `SELECTORS` trong `poster.js`.

## Lưu ý an toàn / vận hành
- Automation vi phạm ToS Facebook ⇒ rủi ro khoá acc. Giữ giãn cách ngẫu nhiên, đừng bỏ.
- Mặc định chạy **headed** (`settings.headless=false`) để user xử lý checkpoint/2FA.
- `checkLogin()` phát hiện đăng xuất bằng cách nhận diện URL `login|checkpoint`.
