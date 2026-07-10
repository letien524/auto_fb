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
   *
   * Danh sách nhóm được FB tải dần khi cuộn (lazy load). Mạng chậm => cuộn xong nhưng
   * dữ liệu chưa về, dễ dừng sớm và LẤY THIẾU nhóm. Facebook KHÔNG công bố tổng số nhóm
   * ở trang này, nên không có con số để đối chiếu. Cách bảo đảm đủ:
   *   1. Sau mỗi lần cuộn, CHỜ spinner `[role="progressbar"]` biến mất (FB đang tải).
   *   2. Chỉ dừng khi đã `idleMs` (mặc định 20s) KHÔNG có nhóm mới VÀ không còn spinner.
   *      (Trước đây: 5 vòng × 1.5s = 7.5s — mạng chậm là hụt.)
   *   3. Làm thêm `confirmPasses` lượt xác nhận: cuộn sâu + chờ lâu; có nhóm mới thì quay lại (1).
   *   4. Hết `maxMs` mà vẫn chưa yên => trả `partial:true` để UI CẢNH BÁO là còn thiếu,
   *      thay vì im lặng báo thành công.
   * Chạy lại rồi thêm tiếp là an toàn: `group:addSelected` bỏ trùng theo URL.
   *
   * @returns {Promise<{ok, groups, partial, reason?, elapsedMs}>}
   */
  async scrapeJoinedGroups(accountId, opts = {}, onProgress) {
    const idleMs = Number(opts.idleMs) > 0 ? Number(opts.idleMs) : 20000;
    const maxMs = Number(opts.maxMs) > 0 ? Number(opts.maxMs) : 10 * 60 * 1000;
    const confirmPasses = Number(opts.confirmPasses) >= 0 ? Number(opts.confirmPasses) : 2;
    const loadWaitMs = Number(opts.loadWaitMs) > 0 ? Number(opts.loadWaitMs) : 30000;
    // Các "id" không phải nhóm thật (đường dẫn điều hướng của FB) — bỏ qua.
    const RESERVED = new Set(['feed', 'joins', 'joined', 'discover', 'create', 'search', 'your_groups',
      'category', 'categories', 'browse', 'notifications', 'invites', 'requests', 'settings', 'edit', 'admin']);
    const wasOpen = this._open.has(accountId);
    const context = await this.launch(accountId, { headless: !!opts.headless });
    const page = await this.getPage(context);
    const collected = new Map(); // url -> name (chỉ nhóm ĐÃ THAM GIA)
    const pendingUrls = new Set(); // nhóm CHỜ DUYỆT — luôn loại khỏi kết quả

    // Dòng phụ FB gắn kèm dưới tên nhóm trong danh sách (KHÔNG phải một phần của tên).
    const META_LINE = /^(Last active|Hoạt động|Bạn và|You and|\d[\d.,]*\s*(members|thành viên|posts|bài viết)|Nhóm (công khai|riêng tư)|(Public|Private) group)$/i;
    // Chữ trên NÚT/nhãn điều hướng, không phải tên nhóm — loại hẳn.
    const UI_LABEL = /^(View group|Xem nhóm|Join|Tham gia|Visit|Ghé thăm|Group|Nhóm|See more|Xem thêm)$/i;
    // Placeholder khi FB CHƯA tải được tên nhóm (nhóm cũ/đã tham gia thật). Không phải tên =>
    // coi như CHƯA CÓ TÊN (dùng link), nhưng VẪN GIỮ nhóm. Khác hẳn "Pending group requests".
    const PLACEHOLDER_NAME = /^(Group title (pending|unavailable)|Tiêu đề nhóm đang (chờ|tải)|Nhóm không có sẵn)$/i;

    /**
     * Gom link nhóm hiện có trên DOM vào `collected`. Trả về true nếu có thêm mục mới.
     *
     * TÊN NHÓM: thẻ <a> chứa 2 dòng — "Tên nhóm\nLast active 3 days ago". `textContent` dán dính
     * chúng ("Chạy tinLast active 4 hours ago") nên PHẢI dùng `innerText` rồi lấy dòng đầu không
     * phải dòng phụ. `aria-label` thường null ở trang này. Mỗi nhóm có thể có nhiều <a> (ảnh đại
     * diện + tên) => giữ tên dài nhất/không rỗng tìm được qua các lượt cuộn.
     */
    const harvest = async () => {
      let items = [];
      try {
        items = await page.evaluate(() => {
          // Trang joins có nhiều mục: "Pending group requests" (chờ duyệt), "Groups you manage"
          // (bản xem trước), rồi "All groups you've joined" (danh sách chính). Ta CHỈ lấy mục cuối.
          // Neo theo THỨ TỰ DOM: chỉ nhận anchor đứng SAU heading "All groups you've joined".
          // ⚠️ Trang có HAI heading joined-ish, theo thứ tự DOM:
          //   "Groups you've joined" (tiêu đề mục, ĐỨNG TRƯỚC pending)  ← KHÔNG neo vào cái này
          //   "All groups you've joined (505)" (danh sách chính, sau pending) ← neo vào cái NÀY
          // Neo nhầm cái đầu thì pending (nằm giữa hai heading) lọt vào. Nên ưu tiên heading có
          // chữ "All"/"Tất cả" hoặc kèm "(số)"; nếu không, lấy heading joined CUỐI CÙNG.
          const RE_JOIN = /All groups you['’]?ve joined|Groups you['’]?ve joined|Tất cả (?:các )?nhóm (?:mà )?(?:bạn )?đã tham gia|Nhóm (?:bạn )?đã tham gia/i;
          const RE_JOIN_MAIN = /(All groups you['’]?ve joined|Tất cả (?:các )?nhóm)|(?:joined|đã tham gia)\s*\(\s*[\d.,]+\s*\)/i;
          const RE_PEND = /Pending group requests|Yêu cầu (?:tham gia )?nhóm|đang chờ (?:được )?(?:phê )?duyệt/i;
          const heads = Array.from(document.querySelectorAll('h1,h2,h3,[role="heading"]'));
          const joins = heads.filter(e => RE_JOIN.test(e.innerText || ''));
          const hJoin = joins.find(e => RE_JOIN_MAIN.test(e.innerText || '')) || joins[joins.length - 1] || null;
          const hPend = heads.find(e => RE_PEND.test(e.innerText || ''));
          const FOLLOW = Node.DOCUMENT_POSITION_FOLLOWING;
          const after = (ref, node) => !!(ref.compareDocumentPosition(node) & FOLLOW);

          // Anchor thuộc mục PENDING = đứng sau heading pending và trước heading joined.
          const inPending = (a) => {
            if (!hPend) return false;
            if (!after(hPend, a)) return false;
            return hJoin ? !after(hJoin, a) : true;
          };
          // Anchor được GIỮ (thuộc mục "đã tham gia").
          const keep = (a) => {
            if (hJoin) return after(hJoin, a);
            if (hPend) return !after(hPend, a);
            return true; // không xác định được mốc => giữ (thà dư còn hơn thiếu)
          };
          const all = Array.from(document.querySelectorAll('a[href*="/groups/"]'));
          const pend = [];
          const kept = [];
          for (const a of all) {
            if (inPending(a)) { pend.push(a.href); continue; }
            if (keep(a)) kept.push({
              href: a.href,
              aria: a.getAttribute('aria-label') || '',
              lines: (a.innerText || '').split('\n'),
              raw: a.textContent || ''
            });
          }
          return { kept, pend };
        });
      } catch (_) { return false; }

      // Ghi nhớ URL chờ duyệt để LUÔN loại — kể cả khi heading mốc bị unmount lúc cuộn sâu.
      for (const href of (items.pend || [])) {
        const m = href.match(/\/groups\/([^/?#]+)/i);
        if (m) pendingUrls.add('https://www.facebook.com/groups/' + decodeURIComponent(m[1]) + '/');
      }
      items = items.kept || [];

      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const usable = (s) => s && !/^https?:/i.test(s) && s.length <= 120 && !UI_LABEL.test(s) && !PLACEHOLDER_NAME.test(s);
      const pickName = (it) => {
        const lines = it.lines.map(clean).filter(Boolean);
        const fromText = lines.find(l => !META_LINE.test(l) && !UI_LABEL.test(l));
        // innerText rỗng (mục ngoài vùng hiển thị) => gỡ phần đuôi "Last active..." khỏi textContent
        const fallback = clean(it.raw.replace(/(Last active|Hoạt động)\b[\s\S]*$/i, ''));
        const aria = clean(it.aria);
        const name = (usable(aria) && aria) || fromText || fallback;
        return usable(name) ? name : '';
      };

      const before = collected.size;
      let changed = false;
      for (const it of items) {
        // KHÔNG ràng buộc domain (www/web/m/l.facebook.com...) — chỉ cần có /groups/<id>
        const m = it.href.match(/\/groups\/([^/?#]+)/i);
        if (!m) continue;
        const id = decodeURIComponent(m[1]);
        if (!id || RESERVED.has(id.toLowerCase())) continue;
        const url = 'https://www.facebook.com/groups/' + id + '/';
        if (pendingUrls.has(url)) { collected.delete(url); continue; } // nhóm chờ duyệt — bỏ
        const name = pickName(it);
        const cur = collected.get(url);
        if (cur === undefined) { collected.set(url, name); changed = true; }
        // lần cuộn sau mới render ra tên (hoặc tên đầy đủ hơn) => nâng cấp
        else if (name && name.length > cur.length) { collected.set(url, name); changed = true; }
      }
      // `changed` gồm cả việc bổ sung TÊN cho nhóm đã biết => vòng lặp kiên nhẫn thêm, không dừng sớm
      return changed || collected.size > before;
    };

    // TỔNG SỐ NHÓM MỤC TIÊU: FB hiển thị "All groups you've joined (505)" / "...đã tham gia (505)".
    // Đây là con số ĐÁNG TIN để biết đã lấy đủ chưa (thay vì chỉ đoán qua spinner/idle).
    // Trả số hoặc null (đôi khi FB không kèm số, hoặc chưa render kịp).
    const readTarget = () => page.evaluate(() => {
      const RE = /(All groups you['’]?ve joined|Groups you['’]?ve joined|Tất cả (?:các )?nhóm (?:mà )?(?:bạn )?đã tham gia|Nhóm (?:bạn )?đã tham gia)\s*\(\s*([\d.,]+)\s*\)/i;
      // ưu tiên các heading, sau đó toàn trang
      const texts = Array.from(document.querySelectorAll('h1,h2,h3,[role="heading"]')).map(e => e.innerText || '');
      texts.push(document.body.innerText || '');
      for (const t of texts) {
        const m = t.match(RE);
        if (m) { const n = parseInt(m[2].replace(/[.,]/g, ''), 10); if (n > 0) return n; }
      }
      return null;
    }).catch(() => null);

    // Cuộn window + container cuộn cao nhất (FB dùng danh sách ảo hoá).
    const scrollDown = () => page.evaluate(() => {
      window.scrollBy(0, window.innerHeight * 0.9);
      let best = null, bh = 0;
      for (const d of document.querySelectorAll('div')) {
        if (d.clientHeight > 300 && d.scrollHeight > d.clientHeight + 300 && d.scrollHeight > bh) {
          bh = d.scrollHeight; best = d;
        }
      }
      if (best) best.scrollTop = best.scrollHeight;
    }).catch(() => {});

    // FB đang tải thêm? (spinner hiển thị)
    const isLoading = () => page.evaluate(() =>
      Array.from(document.querySelectorAll('[role="progressbar"]'))
        .some(e => e.getBoundingClientRect().width > 0)
    ).catch(() => false);

    // Chờ spinner tắt — đây là chỗ mạng chậm cần kiên nhẫn.
    const waitLoaded = async (budget) => {
      const end = Date.now() + budget;
      while (Date.now() < end) {
        if (!(await isLoading())) return true;
        await sleep(500);
      }
      return false; // vẫn đang tải sau `budget` ms
    };

    const t0 = Date.now();
    let target = null; // tổng số nhóm FB công bố (nếu đọc được)
    const result = (partial, reason) => {
      const entries = [...collected.entries()];
      return {
        ok: collected.size > 0 || !partial,
        partial, reason,
        target, // tổng FB báo — để UI hiển thị "đã lấy X/target"
        elapsedMs: Date.now() - t0,
        unnamed: entries.filter(([, name]) => !name).length, // nhóm chỉ có link, chưa đọc được tên
        groups: entries.map(([url, name]) => ({ url, name: name || url }))
      };
    };
    // Dừng CHẮC CHẮN khi gom đủ đúng số FB công bố. Trường hợp lệch (FB đếm ±1, có nhóm
    // placeholder) để nhánh idle/xác nhận bên dưới kết luận — tránh vừa dừng sớm vừa tránh treo.
    const reachedTarget = () => target != null && collected.size >= target;

    try {
      await page.goto('https://www.facebook.com/groups/joins/', { waitUntil: 'domcontentloaded', timeout: 60000 });
      // đợi tới khi có link nhóm xuất hiện (giao diện tải bất đồng bộ)
      await page.waitForSelector('a[href*="/groups/"]', { timeout: 25000 }).catch(() => {});
      await waitLoaded(loadWaitMs);
      await sleep(2000);
      if (/login|checkpoint/i.test(page.url())) return { ok: false, needLogin: true, groups: [], partial: true };

      target = await readTarget();
      await harvest();
      if (onProgress) onProgress(collected.size, target);
      if (reachedTarget()) return result(false); // đã đủ ngay từ đầu (ít nhóm)

      let lastGrowth = Date.now();
      let passesLeft = confirmPasses;
      let timedOut = false, closedByUser = false;

      for (;;) {
        // User đóng cửa sổ giữa chừng => dừng NGAY, giữ nguyên các nhóm đã gom (không quay vô ích).
        if (page.isClosed()) { closedByUser = true; break; }
        if (Date.now() - t0 > maxMs) { timedOut = true; break; }

        await scrollDown();
        await sleep(800);
        const finished = await waitLoaded(loadWaitMs); // spinner tắt = FB đã trả dữ liệu
        const grew = await harvest();
        if (onProgress) onProgress(collected.size, target);
        if (target == null) target = await readTarget(); // số có thể render muộn

        // MỤC TIÊU RÕ RÀNG: gom đủ số FB công bố là dừng chắc chắn.
        if (reachedTarget()) return result(false);

        if (grew) { lastGrowth = Date.now(); passesLeft = confirmPasses; continue; }
        if (!finished) continue;                       // vẫn đang tải => chưa được kết luận là hết
        if (Date.now() - lastGrowth < idleMs) continue; // chưa đủ kiên nhẫn

        // Đã yên: làm thêm vài lượt xác nhận (cuộn sâu + chờ lâu) trước khi kết luận là hết nhóm.
        if (passesLeft > 0) {
          passesLeft--;
          await scrollDown(); await sleep(1500); await scrollDown();
          await waitLoaded(loadWaitMs);
          await sleep(3000);
          if (await harvest()) { lastGrowth = Date.now(); passesLeft = confirmPasses; if (onProgress) onProgress(collected.size, target); }
          continue;
        }
        break; // idle hết mức: coi như hết nhóm
      }

      // Kết luận partial khi: user đóng trình duyệt, quá giờ, hoặc biết target mà gom chưa đủ.
      if (closedByUser) return result(true, `Bạn đã đóng trình duyệt — danh sách lấy đến thời điểm đó (${collected.size}${target != null ? '/' + target : ''} nhóm). Lấy lại để bổ sung (nhóm trùng tự bỏ qua).`);
      if (timedOut) return result(true, `Quá ${Math.round(maxMs / 1000)}s — mới lấy ${collected.size}${target != null ? '/' + target : ''} nhóm.`);
      if (target != null && collected.size < target - 1) {
        return result(true, `Chỉ lấy được ${collected.size}/${target} nhóm FB báo — có thể do mạng chậm. Hãy lấy lại (nhóm trùng tự bỏ qua).`);
      }
      return result(false);
    } catch (e) {
      // Lỗi giữa chừng: có dữ liệu nhưng CHẮC CHẮN chưa đủ => đánh dấu partial.
      return result(true, e && e.message ? e.message : String(e));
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
