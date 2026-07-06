'use strict';

/**
 * Cài Chromium của Playwright vào thư mục `ms-playwright/` NGAY TRONG dự án
 * (thay vì cache hệ thống) để electron-builder gói kèm vào app khi build.
 * Chạy tự động trước mỗi lệnh `dist*` (xem package.json).
 *
 * Dùng đường dẫn tuyệt đối => chạy giống nhau trên Windows lẫn macOS.
 */
const path = require('path');
const { execFileSync } = require('child_process');

const dest = path.join(__dirname, '..', 'ms-playwright');
process.env.PLAYWRIGHT_BROWSERS_PATH = dest;

console.log('[install-browsers] Cài Chromium vào:', dest);
const cli = path.join(path.dirname(require.resolve('playwright/package.json')), 'cli.js');
execFileSync(process.execPath, [cli, 'install', 'chromium'], {
  stdio: 'inherit',
  env: process.env
});
console.log('[install-browsers] Xong.');
