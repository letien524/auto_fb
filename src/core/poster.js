'use strict';

const path = require('path');
const fs = require('fs');

/**
 * Engine đăng bài lên Facebook Group bằng cách giả lập thao tác người dùng.
 *
 * ⚠️ LƯU Ý: Facebook thường xuyên đổi giao diện => các selector bên dưới có thể
 * cần chỉnh lại. Tất cả selector gom vào SELECTORS để dễ cập nhật ở 1 chỗ.
 * Hỗ trợ đồng thời giao diện Tiếng Việt và Tiếng Anh.
 */

const SELECTORS = {
  // Nút/ô mở trình soạn bài trên trang group
  openComposer: [
    'div[role="button"]:has-text("Bạn viết gì đi")',
    'div[role="button"]:has-text("Viết gì đó")',
    'span:has-text("Bạn viết gì đi")',
    'div[role="button"]:has-text("Write something")',
    'span:has-text("Write something")',
    'div[role="button"]:has-text("Create post")',
    'div[role="button"]:has-text("Tạo bài viết")'
  ],
  // Ô nhập nội dung trong hộp thoại soạn bài
  editor: [
    'div[role="dialog"] div[role="textbox"][contenteditable="true"]',
    'div[role="dialog"] div[contenteditable="true"]',
    'div[role="textbox"][contenteditable="true"]'
  ],
  // Input file để đính kèm ảnh/video
  fileInput: [
    'div[role="dialog"] input[type="file"]',
    'input[type="file"][accept*="image"]',
    'input[type="file"]'
  ],
  // Nút mở khu vực đính kèm ảnh/video (nếu input bị ẩn)
  photoVideoButton: [
    'div[role="dialog"] div[aria-label="Ảnh/video"]',
    'div[role="dialog"] div[aria-label="Photo/video"]',
    'div[aria-label="Ảnh/video"]',
    'div[aria-label="Photo/video"]'
  ],
  // Nút Đăng
  postButton: [
    'div[role="dialog"] div[aria-label="Đăng"][role="button"]',
    'div[role="dialog"] div[aria-label="Post"][role="button"]',
    'div[aria-label="Đăng"][role="button"]',
    'div[aria-label="Post"][role="button"]'
  ],
  // Nút đóng (X) của hộp thoại chào mừng / mẹo / thông báo che feed nhóm
  closeDialog: [
    'div[role="dialog"] div[aria-label="Đóng"][role="button"]',
    'div[role="dialog"] div[aria-label="Close"][role="button"]',
    'div[role="alertdialog"] div[aria-label="Đóng"][role="button"]',
    'div[role="alertdialog"] div[aria-label="Close"][role="button"]',
    'div[aria-label="Đóng"][role="button"]',
    'div[aria-label="Close"][role="button"]'
  ],
  // Văn bản trên nút "bỏ qua" popup chào mừng (VN + EN) — chỉ dùng khi không thấy nút X
  dismissText: [
    'Bạn đã hiểu', 'Đã hiểu', 'Tôi hiểu', 'Để sau', 'Không phải bây giờ',
    'Bỏ qua', 'Đọc tiếp', 'Got it', 'Not now', 'Maybe later', 'Skip', 'Next'
  ],
  // ==== SEEDING (react + comment trên 1 bài đã đăng) ====
  // Nút Thích/Like chính của bài (ưu tiên trong article để không dính nút của comment)
  likeButton: [
    'div[role="article"] div[aria-label="Thích"][role="button"]',
    'div[role="article"] div[aria-label="Like"][role="button"]',
    'div[aria-label="Thích"][role="button"]',
    'div[aria-label="Like"][role="button"]'
  ],
  // Ô nhập bình luận
  commentBox: [
    'div[role="article"] div[aria-label^="Viết bình luận"][contenteditable="true"]',
    'div[aria-label^="Viết bình luận"][contenteditable="true"]',
    'div[aria-label*="bình luận"][contenteditable="true"]',
    'div[aria-label^="Write a comment"][contenteditable="true"]',
    'div[aria-label*="comment"][contenteditable="true"]',
    'form div[role="textbox"][contenteditable="true"]'
  ],
  // ==== LẤY LINK BÀI: nút Chia sẻ + mục "Sao chép liên kết" ====
  shareButton: [
    'div[aria-label="Chia sẻ"][role="button"]',
    'div[aria-label="Share"][role="button"]',
    'div[aria-label^="Gửi cho bạn bè"][role="button"]',
    'div[aria-label^="Send this to friends"][role="button"]',
    'span:has-text("Chia sẻ")',
    'span:has-text("Share")'
  ],
  copyLink: [
    'div[role="menuitem"]:has-text("Sao chép liên kết")',
    'div[role="menuitem"]:has-text("Copy link")',
    'div[role="button"]:has-text("Sao chép liên kết")',
    'div[role="button"]:has-text("Copy link")',
    'span:has-text("Sao chép liên kết")',
    'span:has-text("Copy link")'
  ]
};

// Nhãn (aria-label) của từng loại cảm xúc trên thanh reaction (VN + EN).
const REACTION_LABELS = {
  like:  ['Thích', 'Like'],
  love:  ['Yêu thích', 'Love'],
  care:  ['Thương thương', 'Care'],
  haha:  ['Haha'],
  wow:   ['Wow'],
  sad:   ['Buồn', 'Sad'],
  angry: ['Phẫn nộ', 'Angry']
};

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function rand(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }

class Poster {
  constructor(browserManager, logger, dataDir) {
    this.bm = browserManager;
    this.log = logger;
    this.shotDir = path.join(dataDir, 'screenshots');
    if (!fs.existsSync(this.shotDir)) fs.mkdirSync(this.shotDir, { recursive: true });
  }

  async _first(page, selectors, timeout = 8000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      for (const sel of selectors) {
        const loc = page.locator(sel).first();
        try {
          if (await loc.count() > 0 && await loc.isVisible()) return loc;
        } catch (_) {}
      }
      await sleep(300);
    }
    return null;
  }

  /**
   * Đóng các hộp thoại "chào mừng thành viên mới / mẹo / thông báo" mà FB thi thoảng
   * bật lên khi vừa vào 1 nhóm — chúng che feed khiến không mở được ô soạn bài.
   * Ưu tiên bấm nút X (đóng), rồi tới nút văn bản "Đã hiểu / Để sau...", cuối cùng Escape.
   * An toàn: chỉ thao tác khi đang CÓ hộp thoại mở (trước khi ta tự mở hộp soạn bài).
   */
  async _dismissWelcome(page) {
    for (let round = 0; round < 3; round++) {
      // chỉ xử lý khi thực sự có hộp thoại đang hiển thị
      let open = false;
      try {
        const dlg = page.locator('div[role="dialog"], div[role="alertdialog"]').first();
        open = (await dlg.count()) > 0 && (await dlg.isVisible());
      } catch (_) {}
      if (!open) return;

      let acted = false;

      // 1) Nút X (đóng)
      for (const sel of SELECTORS.closeDialog) {
        const loc = page.locator(sel).first();
        try {
          if ((await loc.count()) > 0 && (await loc.isVisible())) {
            await loc.click({ timeout: 2500 });
            acted = true;
            this.log.info('Đã đóng popup chào mừng của nhóm.');
            break;
          }
        } catch (_) {}
      }

      // 2) Nút văn bản "Đã hiểu / Để sau / Got it..."
      if (!acted) {
        for (const t of SELECTORS.dismissText) {
          const loc = page.locator(`div[role="dialog"] div[role="button"]:has-text("${t}"), div[role="alertdialog"] div[role="button"]:has-text("${t}")`).first();
          try {
            if ((await loc.count()) > 0 && (await loc.isVisible())) {
              await loc.click({ timeout: 2500 });
              acted = true;
              this.log.info(`Đã bỏ qua popup ("${t}").`);
              break;
            }
          } catch (_) {}
        }
      }

      // 3) Fallback: nhấn Escape
      if (!acted) await page.keyboard.press('Escape').catch(() => {});

      await sleep(rand(600, 1200));
    }
  }

  async _screenshot(page, tag) {
    try {
      const file = path.join(this.shotDir, `${tag}_${Date.now()}.png`);
      await page.screenshot({ path: file, fullPage: false });
      return file;
    } catch (_) { return null; }
  }

  /**
   * Đăng 1 bài (post) lên 1 group bằng 1 account.
   * @returns {Promise<{ok:boolean, message:string, screenshot?:string}>}
   */
  async postToGroup(account, group, post, opts = {}) {
    const step = (typeof opts.onStep === 'function') ? opts.onStep : () => {};
    const context = await this.bm.launch(account.id, { headless: !!opts.headless });
    const page = await this.bm.getPage(context);

    try {
      step('Mở nhóm');
      await page.goto(group.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await sleep(rand(2500, 4500));

      // Chặn trường hợp bị đăng xuất / checkpoint
      if (/login|checkpoint/i.test(page.url())) {
        const shot = await this._screenshot(page, 'need_login');
        return { ok: false, message: 'Tài khoản chưa đăng nhập hoặc bị checkpoint. Hãy đăng nhập lại.', screenshot: shot };
      }

      // 0) Đóng các popup chào mừng / mẹo che feed (nếu có) trước khi soạn bài
      step('Kiểm tra popup');
      await this._dismissWelcome(page);

      // 1) Mở hộp soạn bài
      step('Mở ô soạn bài');
      const opener = await this._first(page, SELECTORS.openComposer, 10000);
      if (!opener) {
        const shot = await this._screenshot(page, 'no_composer');
        return { ok: false, message: 'Không tìm thấy ô soạn bài (giao diện FB có thể đã đổi).', screenshot: shot };
      }
      await opener.click();
      await sleep(rand(1500, 2500));

      // 2) Nhập nội dung
      step('Nhập nội dung');
      const editor = await this._first(page, SELECTORS.editor, 10000);
      if (!editor) {
        const shot = await this._screenshot(page, 'no_editor');
        return { ok: false, message: 'Không tìm thấy ô nhập nội dung.', screenshot: shot };
      }
      const text = [post.content, post.link].filter(Boolean).join('\n\n');
      await editor.click();
      await this._typeHuman(page, text, opts.typeMin, opts.typeMax, opts.typeMode);
      await sleep(rand(1200, 2200));

      // 3) Đính kèm ảnh/video (nếu có)
      const media = (post.media || []).filter(p => p && fs.existsSync(p));
      if (media.length) {
        step('Đính kèm ảnh/video');
        const ok = await this._attachMedia(page, media);
        if (!ok) {
          this.log.warn('Không đính kèm được media, vẫn tiếp tục đăng phần text.', {
            accountId: account.id, groupId: group.id, groupName: group.name
          });
        } else {
          await sleep(rand(2500, 5000)); // chờ upload
        }
      }

      // 4) Bấm Đăng
      step('Đăng bài');
      const postBtn = await this._first(page, SELECTORS.postButton, 12000);
      if (!postBtn) {
        const shot = await this._screenshot(page, 'no_postbtn');
        return { ok: false, message: 'Không tìm thấy nút Đăng.', screenshot: shot };
      }
      await postBtn.click();
      await sleep(rand(3500, 6000));

      // Nhóm kiểm duyệt: bài vào hàng chờ phê duyệt => CHƯA có permalink (không phải lỗi)
      step('Lấy link bài');
      if (await this._isPendingApproval(page)) {
        return { ok: true, message: 'Đăng thành công (bài đang chờ nhóm phê duyệt — chưa có link).', url: '', pending: true };
      }

      // Tạm bỏ qua lấy link (opts.skipLink) — kết thúc ngay sau khi đăng, không mở "Chia sẻ".
      if (opts.skipLink) {
        return { ok: true, message: 'Đăng thành công (đã bỏ qua lấy link).', url: '' };
      }

      // Lấy link: ưu tiên "Chia sẻ → Sao chép liên kết" (link chuẩn FB), fallback quét DOM.
      const postUrl = await this._capturePostUrl(page, group, post.content, step);
      return { ok: true, message: 'Đăng thành công.', url: postUrl };
    } catch (e) {
      const shot = await this._screenshot(page, 'error');
      return { ok: false, message: 'Lỗi: ' + (e && e.message ? e.message : String(e)), screenshot: shot };
    }
  }

  /** Phát hiện bài vừa đăng đang CHỜ PHÊ DUYỆT (nhóm kiểm duyệt) — khi đó chưa có permalink. */
  async _isPendingApproval(page) {
    try {
      return await page.evaluate(() => {
        const t = (document.body.innerText || '').toLowerCase();
        return /chờ (được )?phê duyệt|đang chờ phê duyệt|pending approval|will be visible.*approved|is pending/i.test(t);
      });
    } catch (_) { return false; }
  }

  // Chuẩn hoá 1 href thành link bài hợp lệ, hoặc '' nếu không phải link bài.
  // Bao quát nhiều dạng FB: /posts/<id>, /permalink/<id>, permalink.php?story_fbid=, ?story_fbid=, /share/p/<token>.
  static normalizePostUrl(h) {
    if (!h || !/facebook\.com/i.test(h)) return '';
    const isPerma = /\/(posts|permalink)\/\d/i.test(h)
      || /permalink\.php\?[^ ]*story_fbid=\d/i.test(h)
      || /[?&]story_fbid=\d/i.test(h)
      || /\/share\/p\/[A-Za-z0-9]/i.test(h);
    if (!isPerma) return '';
    // dạng story_fbid cần GIỮ query; các dạng còn lại bỏ query/tham số theo dõi
    if (/permalink\.php|story_fbid=/i.test(h)) return h.split('#')[0];
    return h.split('?')[0].split('#')[0];
  }

  /**
   * Lấy link bài VỪA đăng. Ưu tiên "Chia sẻ → Sao chép liên kết" (link chuẩn FB),
   * fallback quét permalink trong DOM (bao quát nhiều dạng URL). POLL nhiều vòng vì bài mới
   * render chậm; nếu vẫn không thấy thì RELOAD feed rồi thử lại. GHI LOG từng bước để chẩn đoán.
   * Trả về link bài THẬT hoặc '' (không bao giờ trả URL nhóm).
   */
  async _capturePostUrl(page, group, postText, step) {
    const gm = (group.url || '').match(/\/groups\/([^/?#]+)/i);
    const gseg = gm ? gm[1] : '';
    const snippet = String(postText || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const setStep = (typeof step === 'function') ? step : () => {};
    const log = (m) => { try { this.log.info(`[lấy link] ${m}`); } catch (_) {} };
    let shareGaveUp = false;

    // Quét DOM: trả {url, articles, matched, candidates, sample} để vừa lấy link vừa chẩn đoán.
    const scanDom = async () => {
      try {
        return await page.evaluate(({ gseg }) => {
          const isPerma = (h) => /facebook\.com/i.test(h) && (
            /\/(posts|permalink)\/\d/i.test(h) || /permalink\.php\?[^ ]*story_fbid=\d/i.test(h) ||
            /[?&]story_fbid=\d/i.test(h) || /\/share\/p\/[A-Za-z0-9]/i.test(h));
          const inGroup = (h) => !gseg || h.indexOf('/groups/' + gseg) !== -1 || /permalink\.php|story_fbid=|\/share\//i.test(h);
          const norm = (s) => (s || '').replace(/\s+/g, ' ');
          const snip = window.__snip || '';
          const articles = Array.from(document.querySelectorAll('div[role="article"]'));
          let matchedArt = snip ? articles.find(a => norm(a.innerText).includes(snip)) : null;
          const collect = (root) => Array.from(root.querySelectorAll('a[href]')).map(a => a.href).filter(isPerma);
          let cand = [];
          if (matchedArt) cand = collect(matchedArt).filter(inGroup);
          if (!cand.length) cand = collect(document).filter(inGroup);
          return { url: cand[0] || '', articles: articles.length, matched: !!matchedArt, candidates: cand.length, sample: (cand[0] || collect(document)[0] || '') };
        }, { gseg });
      } catch (e) { return { url: '', articles: -1, matched: false, candidates: 0, sample: '' }; }
    };
    // đẩy snippet vào page để scanDom dùng (tránh truyền chuỗi có ký tự lạ vào evaluate arg)
    await page.evaluate((s) => { window.__snip = s; }, snippet).catch(() => {});

    const tryOnce = async (phase) => {
      if (!shareGaveUp) {
        const r = await this._shareCopyLink(page, snippet, gseg, setStep, log);
        if (r.url) { log(`✔ lấy được qua "Chia sẻ": ${r.url}`); return r.url; }
        if (r.seen) { shareGaveUp = true; log('“Chia sẻ” không lấy được link → chuyển sang quét DOM.'); }
      }
      const d = await scanDom();
      const u = Poster.normalizePostUrl(d.url);
      log(`${phase}: ${d.articles} bài trên trang, khớp nội dung=${d.matched}, link ứng viên=${d.candidates}${u ? ' → ' + u : (d.sample ? ' (mẫu: ' + d.sample.slice(0, 80) + ')' : '')}`);
      return u;
    };

    setStep('Lấy link bài');
    for (let i = 0; i < 6; i++) {
      await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
      await sleep(1500);
      const u = await tryOnce('feed');
      if (u) return u;
    }

    try {
      setStep('Tải lại để lấy link');
      log('Chưa thấy trên feed hiện tại → tải lại trang nhóm rồi thử lại.');
      await page.goto(group.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('div[role="article"]', { timeout: 15000 }).catch(() => {});
      await page.evaluate((s) => { window.__snip = s; }, snippet).catch(() => {});
      shareGaveUp = false;
      for (let i = 0; i < 5; i++) {
        await sleep(1500);
        const u = await tryOnce('reload');
        if (u) return u;
      }
    } catch (e) { log('Lỗi khi tải lại: ' + (e && e.message)); }

    const shot = await this._screenshot(page, 'no_link');
    log('❌ Không lấy được link sau khi thử "Chia sẻ" + quét DOM.' + (shot ? ` Ảnh chẩn đoán: ${shot}` : ''));
    return '';
  }

  /**
   * Bấm "Chia sẻ" trên bài rồi "Sao chép liên kết", đọc link từ clipboard (fallback: ô input trong hộp thoại).
   * @returns {Promise<{url:string, seen:boolean}>} url=link lấy được; seen=true nếu đã thấy bài & nút Chia sẻ.
   */
  async _shareCopyLink(page, snippet, gseg, setStep, log) {
    const say = (typeof log === 'function') ? log : () => {};
    try {
      const short = (snippet || '').slice(0, 30);
      const article = short
        ? page.locator('div[role="article"]', { hasText: short }).first()
        : page.locator('div[role="article"]').first();
      if ((await article.count()) === 0) return { url: '', seen: false }; // bài chưa xuất hiện
      await article.scrollIntoViewIfNeeded().catch(() => {});
      await sleep(rand(400, 900));

      let share = null;
      for (const sel of SELECTORS.shareButton) {
        const loc = article.locator(sel).first();
        try { if ((await loc.count()) > 0 && (await loc.isVisible())) { share = loc; break; } } catch (_) {}
      }
      if (!share) { say('Đã thấy bài nhưng chưa thấy nút "Chia sẻ".'); return { url: '', seen: false }; }
      setStep('Lấy link (Chia sẻ)');
      await share.click({ timeout: 4000 });
      await sleep(rand(1000, 1800));

      let copy = null;
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline && !copy) {
        for (const sel of SELECTORS.copyLink) {
          const loc = page.locator(sel).first();
          try { if ((await loc.count()) > 0 && (await loc.isVisible())) { copy = loc; break; } } catch (_) {}
        }
        if (!copy) await sleep(300);
      }
      if (!copy) { say('Mở menu Chia sẻ nhưng không thấy "Sao chép liên kết".'); await page.keyboard.press('Escape').catch(() => {}); return { url: '', seen: true }; }

      await page.evaluate(() => { try { navigator.clipboard.writeText(''); } catch (_) {} }).catch(() => {});
      await copy.click({ timeout: 4000 });
      await sleep(rand(700, 1300));

      // Đọc link: (a) clipboard (cần cửa sổ đang focus), (b) ô input hiện link trong hộp thoại
      await page.bringToFront().catch(() => {}); // tránh lỗi "Document is not focused"
      let url = '';
      try { url = await page.evaluate(() => navigator.clipboard.readText()); } catch (e) { say('Đọc clipboard lỗi (' + (e && e.message ? e.message.slice(0, 60) : '') + '), thử đọc ô input.'); }
      if (!Poster.normalizePostUrl((url || '').trim())) {
        // fallback: nhiều bản FB hiện link trong 1 ô input/textarea để copy
        try {
          const fromInput = await page.evaluate(() => {
            const els = Array.from(document.querySelectorAll('input[type="text"], input[readonly], textarea'));
            for (const el of els) { const v = (el.value || '').trim(); if (/facebook\.com\//i.test(v)) return v; }
            return '';
          });
          if (fromInput) url = fromInput;
        } catch (_) {}
      }
      await page.keyboard.press('Escape').catch(() => {});

      const norm = Poster.normalizePostUrl((url || '').trim());
      if (norm) return { url: norm, seen: true };
      say('Đã bấm "Sao chép liên kết" nhưng không đọc được link hợp lệ (clipboard rỗng/không focus).');
      return { url: '', seen: true };
    } catch (e) {
      try { await page.keyboard.press('Escape'); } catch (_) {}
      say('Lỗi khi Chia sẻ: ' + (e && e.message ? e.message.slice(0, 80) : ''));
      return { url: '', seen: true };
    }
  }

  async _typeHuman(page, text, delayMin = 8, delayMax = 30, mode = 'type') {
    // Nhập nội dung theo từng dòng, giữ xuống dòng bằng Shift+Enter.
    // mode='paste'  → chèn tức thì cả dòng bằng insertText (giống dán, không delay).
    // mode='type'   → giả lập gõ từng ký tự với delay ngẫu nhiên [lo,hi] ms/ký tự.
    const paste = mode === 'paste';
    const lo = Number.isFinite(delayMin) ? delayMin : 8;
    const hi = Number.isFinite(delayMax) ? Math.max(delayMax, lo) : Math.max(30, lo);
    const lines = String(text).split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) {
        if (paste) await page.keyboard.insertText(lines[i]);
        else await page.keyboard.type(lines[i], { delay: rand(lo, hi) });
      }
      if (i < lines.length - 1) {
        await page.keyboard.down('Shift');
        await page.keyboard.press('Enter');
        await page.keyboard.up('Shift');
      }
    }
  }

  async _attachMedia(page, media) {
    // Thử tìm input file trực tiếp trước
    let input = null;
    for (const sel of SELECTORS.fileInput) {
      const loc = page.locator(sel).first();
      if (await loc.count() > 0) { input = loc; break; }
    }
    // Nếu không có, bấm nút Ảnh/video để hiện input
    if (!input) {
      const btn = await this._first(page, SELECTORS.photoVideoButton, 4000);
      if (btn) { await btn.click(); await sleep(1000); }
      for (const sel of SELECTORS.fileInput) {
        const loc = page.locator(sel).first();
        if (await loc.count() > 0) { input = loc; break; }
      }
    }
    if (!input) return false;
    try {
      await input.setInputFiles(media);
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * SEEDING: mở 1 bài đã đăng (permalink) rồi thả cảm xúc và/hoặc bình luận.
   * opts: { react:{enabled, type}, comment:{enabled, text}, headless, typeMin, typeMax, onStep }
   * Trả về { ok, reacted, alreadyReacted, commented, message, screenshot }.
   */
  async seedPost(account, target, opts = {}) {
    const step = (typeof opts.onStep === 'function') ? opts.onStep : () => {};
    const react = opts.react || { enabled: false, type: 'like' };
    const comment = opts.comment || { enabled: false, text: '' };
    const context = await this.bm.launch(account.id, { headless: !!opts.headless });
    const page = await this.bm.getPage(context);
    const out = { ok: true, reacted: false, alreadyReacted: false, commented: false, message: '' };

    try {
      step('Mở bài viết');
      await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await sleep(rand(2500, 4500));
      if (/login|checkpoint/i.test(page.url())) {
        const shot = await this._screenshot(page, 'need_login');
        return { ok: false, message: 'Tài khoản chưa đăng nhập hoặc bị checkpoint. Hãy đăng nhập lại.', screenshot: shot };
      }
      step('Kiểm tra popup');
      await this._dismissWelcome(page);

      if (react.enabled) {
        step('Thả cảm xúc');
        const rr = await this._react(page, react.type || 'like');
        out.reacted = rr.reacted;
        out.alreadyReacted = rr.alreadyReacted;
      }

      if (comment.enabled && (comment.text || '').trim()) {
        step('Bình luận');
        const ok = await this._comment(page, comment.text, opts.typeMin, opts.typeMax, opts.typeMode);
        out.commented = ok;
        if (!ok) out.message = (out.message ? out.message + ' · ' : '') + 'Không tìm thấy ô bình luận';
      }

      if (!out.reacted && !out.alreadyReacted && !out.commented) {
        const shot = await this._screenshot(page, 'seed_noop');
        return { ok: false, reacted: false, commented: false, message: out.message || 'Không thực hiện được react/comment (giao diện FB có thể đã đổi).', screenshot: shot };
      }
      out.message = out.message || (out.alreadyReacted && !out.commented ? 'Đã react từ trước.' : 'Seeding thành công.');
      return out;
    } catch (e) {
      const shot = await this._screenshot(page, 'seed_error');
      return { ok: false, message: 'Lỗi: ' + (e && e.message ? e.message : String(e)), screenshot: shot };
    }
  }

  /** Thả cảm xúc `type` lên bài. Nếu tài khoản đã react trước đó => alreadyReacted=true (không bấm lại). */
  async _react(page, type) {
    const labels = REACTION_LABELS[type] || REACTION_LABELS.like;
    const likeBtn = await this._first(page, SELECTORS.likeButton, 8000);
    if (!likeBtn) return { reacted: false, alreadyReacted: false };
    // best-effort: phát hiện đã react (theo tài khoản này) để không thả trùng / gỡ nhầm
    try {
      const pressed = await likeBtn.getAttribute('aria-pressed');
      const al = (await likeBtn.getAttribute('aria-label')) || '';
      if (pressed === 'true' || /^(Bỏ|Xóa|Xoá|Remove|Undo|Gỡ)/i.test(al)) return { reacted: false, alreadyReacted: true };
    } catch (_) {}

    if (type === 'like') {
      await likeBtn.click();
      await sleep(rand(1200, 2200));
      return { reacted: true, alreadyReacted: false };
    }
    // hover để hiện thanh cảm xúc rồi chọn đúng loại
    try { await likeBtn.hover(); } catch (_) {}
    await sleep(rand(900, 1600));
    for (const lab of labels) {
      const loc = page.locator(`[aria-label="${lab}"][role="button"]`).first();
      try { if (await loc.count() > 0) { await loc.click(); await sleep(rand(1000, 1800)); return { reacted: true, alreadyReacted: false }; } } catch (_) {}
    }
    // không thấy thanh cảm xúc => thả Like thường
    await likeBtn.click();
    await sleep(rand(1000, 1800));
    return { reacted: true, alreadyReacted: false };
  }

  /** Gõ 1 bình luận vào ô bình luận của bài rồi gửi (Enter). */
  async _comment(page, text, typeMin, typeMax, typeMode) {
    try { await page.mouse.wheel(0, 600); await sleep(700); } catch (_) {}
    const box = await this._first(page, SELECTORS.commentBox, 8000);
    if (!box) return false;
    await box.click();
    await sleep(rand(600, 1200));
    await this._typeHuman(page, String(text), typeMin, typeMax, typeMode);
    await sleep(rand(800, 1500));
    await page.keyboard.press('Enter');
    await sleep(rand(1600, 2800));
    return true;
  }
}

module.exports = { Poster, SELECTORS };
