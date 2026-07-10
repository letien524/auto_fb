'use strict';

/**
 * Ghi `build-info.json` với thời điểm đóng gói (chạy trước mỗi lệnh `dist*`).
 * Đây là "thời điểm cập nhật gần nhất" hiển thị lên app cho bản đã cài (.exe/.dmg).
 * Ở chế độ dev (npm start) không có file này => main.js tự lấy mtime file nguồn mới nhất.
 */
const fs = require('fs');
const path = require('path');

const out = path.join(__dirname, '..', 'build-info.json');
const builtAt = new Date().toISOString();
fs.writeFileSync(out, JSON.stringify({ builtAt }, null, 2));
console.log('[gen-build-info] builtAt =', builtAt);
