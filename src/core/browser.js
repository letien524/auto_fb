'use strict';

const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * Phân tích chuỗi proxy dạng `ip:port:username:password` (username/password tuỳ chọn)
 * thành object proxy cho Playwright: `{ server, username?, password? }`.
 * Chấp nhận cả tiền tố scheme (http/https/socks5). Mặc định `http`.
 * Trả về null nếu chuỗi rỗng/không hợp lệ.
 */
function parseProxy(str) {
  if (!str || typeof str !== 'string') return null;
  let rest = str.trim();
  if (!rest) return null;
  let scheme = 'http';
  const m = rest.match(/^(https?|socks5|socks4):\/\/(.*)$/i);
  if (m) { scheme = m[1].toLowerCase(); rest = m[2]; }
  const parts = rest.split(':');
  if (parts.length < 2) return null;
  const host = parts[0].trim();
  const port = (parts[1] || '').trim();
  if (!host || !/^\d+$/.test(port)) return null;
  const proxy = { server: `${scheme}://${host}:${port}` };
  if (parts.length >= 3 && parts[2]) proxy.username = parts[2];
  if (parts.length >= 4) proxy.password = parts.slice(3).join(':'); // mật khẩu có thể chứa ':'
  return proxy;
}

/** Chuẩn hoá giá trị sameSite về đúng dạng Playwright chấp nhận. */
function mapSameSite(v) {
  const s = String(v == null ? '' : v).toLowerCase();
  if (s === 'no_restriction' || s === 'none') return 'None';
  if (s === 'strict') return 'Strict';
  if (s === 'lax') return 'Lax';
  return 'Lax'; // 'unspecified'/khác → Lax (mặc định của Chrome)
}

/**
 * Chuẩn hoá 1 cookie (từ tiện ích trình duyệt) về object cho `context.addCookies`.
 * Chỉ nhận cookie thuộc domain facebook. Trả về null nếu không hợp lệ.
 */
function normalizeCookie(c) {
  if (!c || !c.name || c.value == null) return null;
  let domain = String(c.domain || '.facebook.com').trim();
  if (!/facebook\.com$/i.test(domain.replace(/^\./, ''))) return null; // bỏ cookie ngoài facebook
  const out = {
    name: String(c.name),
    value: String(c.value),
    domain,
    path: c.path || '/',
    secure: c.secure != null ? !!c.secure : true,
    httpOnly: !!c.httpOnly,
    sameSite: mapSameSite(c.sameSite)
  };
  if (out.sameSite === 'None') out.secure = true; // Playwright yêu cầu secure khi SameSite=None
  const exp = c.expires != null ? c.expires : c.expirationDate;
  if (typeof exp === 'number' && isFinite(exp) && exp > 0 && !c.session) out.expires = Math.floor(exp);
  return out;
}

/**
 * Phân tích chuỗi cookie do user dán vào. Hỗ trợ 3 định dạng:
 *  1) JSON array (Cookie-Editor / EditThisCookie): [{name,value,domain,...}]
 *  2) JSON object có khoá `cookies` (J2TEAM Cookies): {"url":...,"cookies":[...]}
 *  3) Chuỗi header: "c_user=100...; xs=...; datr=..."
 * Trả về mảng cookie đã chuẩn hoá cho `context.addCookies`.
 */
function parseCookieInput(raw) {
  if (!raw || typeof raw !== 'string') return [];
  const text = raw.trim();
  if (!text) return [];
  try {
    const j = JSON.parse(text);
    const arr = Array.isArray(j) ? j : (j && Array.isArray(j.cookies) ? j.cookies : null);
    if (arr) return arr.map(normalizeCookie).filter(Boolean);
  } catch (_) { /* không phải JSON → thử dạng header bên dưới */ }
  const out = [];
  for (const part of text.split(/;\s*|[\r\n]+/)) {
    const seg = part.trim();
    if (!seg) continue;
    const i = seg.indexOf('=');
    if (i <= 0) continue;
    const name = seg.slice(0, i).trim();
    const value = seg.slice(i + 1).trim();
    const nc = normalizeCookie({ name, value });
    if (nc) out.push(nc);
  }
  return out;
}

/**
 * Quản lý phiên trình duyệt theo từng tài khoản bằng Playwright
 * (`launchPersistentContext`), KÈM các tinh chỉnh để giống trình duyệt thật:
 *  - Dùng Google Chrome thật (`channel: 'chrome'`) nếu có, fallback Chromium đóng gói.
 *  - Bỏ cờ `--enable-automation` (⇒ không hiện thanh "đang bị điều khiển", webdriver=false).
 *  - Đặt locale/timezone/viewport thực tế.
 *  - `addInitScript` vá các dấu vết automation phổ biến (webdriver, plugins, languages,
 *    window.chrome, permissions, WebGL vendor).
 * Mỗi account = 1 thư mục profile riêng ⇒ cookie/session tách biệt, không lưu mật khẩu.
 */

const REAL_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-infobars',
  // ⚠️ KHÔNG tắt site-per-process/IsolateOrigins: captcha của Facebook nằm trong iframe
  // khác origin; tắt cách ly iframe làm hỏng/lặp luồng captcha và là dấu hiệu bot.
  '--disable-features=Translate',
  '--start-maximized'
];

// Chạy trong ngữ cảnh trang, trước khi web tải — che các dấu vết automation.
// ⚠️ CHỈ patch những gì KHỚP với thực tế của Chrome thật. Không giả mạo plugins/WebGL:
// với Chrome thật, giá trị giả (plugins=[1,2,3,4,5], WebGL vendor cứng "Intel Inc.") sẽ
// MÂU THUẪN với fingerprint thật của máy → Facebook đối chiếu phát hiện bot → captcha lặp.
// (webdriver=false thực chất đã được bảo đảm bởi --disable-blink-features=AutomationControlled;
//  giữ lại đây như lớp an toàn, và nó vẫn khớp thực tế.)
const STEALTH_INIT = () => {
  try { Object.defineProperty(navigator, 'webdriver', { get: () => false }); } catch (e) {}
  try { window.chrome = window.chrome || { runtime: {} }; } catch (e) {}
  try {
    const q = navigator.permissions && navigator.permissions.query;
    if (q) navigator.permissions.query = (p) =>
      (p && p.name === 'notifications') ? Promise.resolve({ state: Notification.permission }) : q(p);
  } catch (e) {}
};

class BrowserManager {
  constructor(dataDir, getSettings, getAccount) {
    this.profilesDir = path.join(dataDir, 'profiles');
    if (!fs.existsSync(this.profilesDir)) fs.mkdirSync(this.profilesDir, { recursive: true });
    this.getSettings = getSettings || (() => ({}));
    this.getAccount = getAccount || (() => null); // (accountId) -> account (để đọc proxy)
    this._open = new Map(); // accountId -> BrowserContext
  }

  profileDir(accountId) { return path.join(this.profilesDir, accountId); }

  /**
   * Mở persistent context cho 1 account với các option "giống trình duyệt thật".
   * @returns {Promise<import('playwright').BrowserContext>}
   */
  async launch(accountId, opts = {}) {
    if (this._open.has(accountId)) return this._open.get(accountId);

    const s = this.getSettings() || {};
    const headless = opts.headless != null ? opts.headless : !!s.headless;
    const account = this.getAccount(accountId) || null;
    const proxy = parseProxy(account && account.proxy);
    const base = {
      headless,
      // viewport=null => trang bám theo kích thước CỬA SỔ THẬT và co giãn được (không khoá cứng).
      // Kết hợp --start-maximized để mở to sẵn. Chế độ ẩn không có cửa sổ nên dùng 1 kích thước hợp lý.
      viewport: headless ? { width: 1440, height: 900 } : null,
      locale: 'vi-VN',
      timezoneId: 'Asia/Ho_Chi_Minh',
      // Cho phép đọc/ghi clipboard (để lấy link bài qua "Sao chép liên kết")
      permissions: ['clipboard-read', 'clipboard-write'],
      ignoreDefaultArgs: ['--enable-automation'],
      args: REAL_ARGS.slice(),
      // Proxy riêng cho từng tài khoản (nếu có) — mỗi acc đi 1 IP khác nhau.
      ...(proxy ? { proxy } : {})
    };
    const tryLaunch = (extra) =>
      chromium.launchPersistentContext(this.profileDir(accountId), Object.assign({}, base, extra));

    let context;
    try {
      // ưu tiên Chrome thật (UA/codec thật). chromePath tùy chọn, nếu trống dùng channel 'chrome'.
      context = s.chromePath ? await tryLaunch({ executablePath: s.chromePath }) : await tryLaunch({ channel: 'chrome' });
    } catch (e) {
      // fallback: Chromium đóng gói của Playwright (nếu chưa cài Chrome)
      context = await tryLaunch({});
    }

    await context.addInitScript(STEALTH_INIT).catch(() => {});
    this._open.set(accountId, context);
    context.on('close', () => this._open.delete(accountId));
    return context;
  }

  async getPage(context) {
    const pages = context.pages();
    return pages.length ? pages[0] : await context.newPage();
  }

  /**
   * Mở trình duyệt (headed) cho user tự đăng nhập Facebook.
   * Trả về khi user đóng cửa sổ trình duyệt => session đã lưu vào profile dir.
   */
  async login(accountId) {
    const context = await this.launch(accountId, { headless: false });
    const page = await this.getPage(context);
    await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
    return new Promise((resolve) => context.on('close', () => resolve({ ok: true })));
  }

  /**
   * Kiểm tra account đã đăng nhập chưa — đọc cookie `c_user` (id người dùng FB, chỉ có khi
   * đã đăng nhập) NGAY TRONG PROFILE, KHÔNG tải trang Facebook nào.
   * ⚠️ Trước đây hàm này `goto('/me')` bằng headless → Facebook thấy phiên "HeadlessChrome"
   * trên cùng profile và có thể bắt xác minh lại (checkpoint/captcha lặp). Đọc cookie tránh
   * hoàn toàn rủi ro đó và cũng nhanh + đáng tin cậy hơn.
   */
  async checkLogin(accountId) {
    const wasOpen = this._open.has(accountId);
    try {
      const context = await this.launch(accountId, { headless: true });
      const cookies = await context.cookies('https://www.facebook.com');
      const loggedIn = cookies.some(c => c.name === 'c_user' && c.value);
      if (!wasOpen) await this.close(accountId);
      return loggedIn;
    } catch (e) {
      if (!wasOpen) await this.close(accountId).catch(() => {});
      return false;
    }
  }

  /**
   * Nhập cookie đăng nhập vào profile của account (bỏ qua nhập mật khẩu/captcha).
   * Nạp cookie vào persistent context (không tải trang FB) rồi lưu vào profile; lần mở
   * trình duyệt sau sẽ tự đăng nhập. Trả về `loggedIn=true` nếu có cookie `c_user`.
   * @returns {Promise<{ok:boolean,count:number,loggedIn:boolean,error?:string}>}
   */
  async importCookies(accountId, raw) {
    const cookies = parseCookieInput(raw);
    if (!cookies.length) {
      return { ok: false, count: 0, loggedIn: false, error: 'Không đọc được cookie hợp lệ (kiểm tra lại nội dung dán vào).' };
    }
    const wasOpen = this._open.has(accountId);
    try {
      const context = await this.launch(accountId, { headless: true });
      await context.addCookies(cookies);
      const now = await context.cookies('https://www.facebook.com');
      const loggedIn = now.some(c => c.name === 'c_user' && c.value);
      if (!wasOpen) await this.close(accountId);
      return { ok: true, count: cookies.length, loggedIn };
    } catch (e) {
      if (!wasOpen) await this.close(accountId).catch(() => {});
      return { ok: false, count: 0, loggedIn: false, error: e && e.message ? e.message : String(e) };
    }
  }

  /**
   * Quét toàn bộ nhóm mà tài khoản đã tham gia.
   * ⚠️ Phụ thuộc giao diện FB — có thể cần chỉnh khi FB đổi layout.
   */
  async scrapeJoinedGroups(accountId, opts = {}, onProgress) {
    // Các "id" không phải nhóm thật (đường dẫn điều hướng của FB) — bỏ qua.
    const RESERVED = new Set(['feed', 'joins', 'joined', 'discover', 'create', 'search', 'your_groups',
      'category', 'categories', 'browse', 'notifications', 'invites', 'requests', 'settings', 'edit', 'admin']);
    const wasOpen = this._open.has(accountId);
    const context = await this.launch(accountId, { headless: !!opts.headless });
    const page = await this.getPage(context);
    const collected = new Map(); // url -> name

    // Gom link nhóm hiện có trên DOM vào `collected`. Trả về true nếu có thêm mục mới.
    const harvest = async () => {
      let items = [];
      try {
        items = await page.$$eval('a[href*="/groups/"]', (as) => as.map(a => ({
          href: a.href,
          // ưu tiên aria-label (link ảnh đại diện nhóm thường để tên ở đây), fallback textContent
          text: (a.getAttribute('aria-label') || a.textContent || '').replace(/\s+/g, ' ').trim()
        })));
      } catch (_) { return false; }
      const before = collected.size;
      for (const it of items) {
        // KHÔNG ràng buộc domain (www/web/m/l.facebook.com...) — chỉ cần có /groups/<id>
        const m = it.href.match(/\/groups\/([^/?#]+)/i);
        if (!m) continue;
        const id = decodeURIComponent(m[1]);
        if (!id || RESERVED.has(id.toLowerCase())) continue;
        const url = 'https://www.facebook.com/groups/' + id + '/';
        // tên hợp lệ: không rỗng, không phải chính URL, không quá dài (tránh dính cả cụm mô tả)
        const name = it.text && it.text.length <= 120 && !/^https?:/i.test(it.text) ? it.text : '';
        const cur = collected.get(url);
        if (cur === undefined || (!cur && name)) collected.set(url, name);
      }
      return collected.size > before;
    };

    try {
      await page.goto('https://www.facebook.com/groups/joins/', { waitUntil: 'domcontentloaded', timeout: 60000 });
      // đợi tới khi có link nhóm xuất hiện (giao diện tải bất đồng bộ)
      await page.waitForSelector('a[href*="/groups/"]', { timeout: 25000 }).catch(() => {});
      await sleep(2500);
      if (/login|checkpoint/i.test(page.url())) return { ok: false, needLogin: true, groups: [] };

      await harvest();
      if (onProgress) onProgress(collected.size);

      // Cuộn để tải hết danh sách (FB dùng danh sách ảo hoá). Cuộn cả window lẫn
      // container cuộn cao nhất; dừng khi nhiều vòng liên tiếp không có mục mới.
      let stable = 0;
      for (let i = 0; i < 100 && stable < 5; i++) {
        await page.evaluate(() => {
          window.scrollBy(0, window.innerHeight * 0.9);
          let best = null, bh = 0;
          for (const d of document.querySelectorAll('div')) {
            if (d.clientHeight > 300 && d.scrollHeight > d.clientHeight + 300 && d.scrollHeight > bh) {
              bh = d.scrollHeight; best = d;
            }
          }
          if (best) best.scrollTop = best.scrollHeight;
        }).catch(() => {});
        await sleep(1500);
        const grew = await harvest();
        if (onProgress) onProgress(collected.size);
        if (grew) stable = 0; else stable++;
      }

      const groups = [...collected.entries()].map(([url, name]) => ({ url, name: name || url }));
      return { ok: true, groups };
    } catch (e) {
      // Lỗi giữa chừng nhưng vẫn có dữ liệu ⇒ coi như thành công một phần.
      const groups = [...collected.entries()].map(([url, name]) => ({ url, name: name || url }));
      return { ok: groups.length > 0, error: e && e.message ? e.message : String(e), groups };
    } finally {
      if (!wasOpen) await this.close(accountId).catch(() => {});
    }
  }

  async close(accountId) {
    const ctx = this._open.get(accountId);
    if (ctx) await ctx.close().catch(() => {});
    this._open.delete(accountId);
  }

  async closeAll() {
    for (const id of [...this._open.keys()]) await this.close(id);
  }

  /** Xoá profile (dùng khi xoá account). */
  deleteProfile(accountId) {
    const dir = this.profileDir(accountId);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { BrowserManager, parseProxy, parseCookieInput };
