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
  // ⚠️ Mở permalink của bài => Facebook hiện bài trong 1 POPUP `[role="dialog"]` đè lên feed nhóm.
  // Feed phía sau CŨNG có nút Like/ô comment của bài khác. Nếu không neo trong popup thì:
  //   · bắt nhầm nút Like của feed (thậm chí ô đếm "3 người đã thích"),
  //   · overlay của popup chặn chuột => hover không mở được bảng cảm xúc.
  // => MỌI thao tác seeding phải nằm trong popup này (fallback: cả trang, khi bài không mở dạng popup).
  postDialog: '[role="dialog"]',
  // Nút Thích/Like. KHÔNG ràng buộc thẻ `div` và KHÔNG dùng `div[role="article"]`
  // (FB đã bỏ role=article cho bài viết — xem ghi chú ở phần LẤY LINK BÀI).
  // ⚠️ MỖI BÌNH LUẬN cũng có nút "Like" y hệt. Khi bài đã được react, nhãn nút của bài đổi thành
  // "Remove Haha"/"Bỏ thích" nên không còn khớp "Like" => phần tử khớp đầu tiên sẽ là nút Like của
  // một BÌNH LUẬN, và ta react nhầm vào comment người khác. => luôn neo theo thanh action của bài
  // (thanh chứa nút "Bình luận"; bình luận chỉ có "Trả lời"), xem `_markPostBar`.
  likeButton: [
    '[aria-label="Thích"][role="button"]',
    '[aria-label="Like"][role="button"]'
  ],
  // Nhãn nút Thích của bài — gồm cả trạng thái ĐÃ react ("Remove Haha", "Bỏ thích"...).
  likeLabels: ['Like', 'Thích'],
  // Nút "Bình luận" trên thanh action — dùng để nhận ra thanh action của CHÍNH bài.
  commentButton: [
    '[aria-label="Bình luận"][role="button"]',
    '[aria-label="Leave a comment"][role="button"]',
    '[aria-label="Comment"][role="button"]'
  ],
  // Đã react rồi thì aria-label của nút đổi thành "Bỏ thích" / "Remove Like"...
  unreactLabel: /^(Bỏ|Gỡ|Xoá|Xóa|Remove|Undo)/i,
  // Ô nhập bình luận
  commentBox: [
    '[aria-label^="Viết bình luận"][contenteditable="true"]',
    '[aria-label*="bình luận"][contenteditable="true"]',
    '[aria-label^="Write a comment"][contenteditable="true"]',
    '[aria-label*="comment"][contenteditable="true"]',
    'form [role="textbox"][contenteditable="true"]'
  ],
  // ==== LẤY LINK BÀI (cách chính): link ở THỜI GIAN ĐĂNG trên header bài vừa đăng ====
  // ⚠️ Ba sự thật về DOM Facebook hiện tại (đã kiểm chứng trên feed nhóm thật):
  //  1. Bài viết KHÔNG còn nằm trong `div[role="article"]` (các node role=article còn lại đều rỗng).
  //     => Nhận diện khối bài bằng LINK TÁC GIẢ: a[href*="/user/<c_user>/"] (id lấy từ cookie c_user).
  //  2. Text thời gian bị làm nhiễu chống scraper (span mồi + CSS đảo thứ tự): innerText đọc ra
  //     rác kiểu "r s S o p n o d t e" => KHÔNG được khớp theo chữ "Vừa xong"/"Just now".
  //  3. href của link thời gian ban đầu chỉ là "?__cft__[0]=..." (không có permalink).
  //     FB chỉ gán href thật KHI HOVER. => hover rồi đọc href; nếu vẫn không được thì click.
  // Link tác giả trong header bài — `%s` thay bằng user id (cookie c_user).
  authorLink: 'a[href*="/user/%s/"]',
  // Link thời gian = anchor trong khối bài, KHÔNG trỏ tới tác giả, href là "?..." hoặc đã là permalink.
  timestampHref: /^\?|\/(posts|permalink)\/\d|story_fbid=\d/,
  // ==== LẤY LINK BÀI (dự phòng): nút Chia sẻ + mục "Sao chép liên kết" ====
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
   *
   * ⚠️ `opts.keepPostDialog` (dùng khi SEEDING): mở permalink thì chính BÀI VIẾT nằm trong một
   * `[role="dialog"]` có nút ✕ — nếu không loại trừ, hàm này sẽ đóng luôn bài cần seeding.
   */
  async _dismissWelcome(page, opts = {}) {
    // Popup bài viết = dialog có thanh action (nút Bình luận) bên trong.
    const isPostDialog = async (dlg) => {
      if (!opts.keepPostDialog) return false;
      for (const sel of SELECTORS.commentButton) {
        try { if (await dlg.locator(sel).count() > 0) return true; } catch (_) {}
      }
      return false;
    };

    for (let round = 0; round < 3; round++) {
      // chỉ xử lý khi thực sự có hộp thoại (KHÁC popup bài viết) đang hiển thị
      let target = null;
      try {
        const dlgs = page.locator('div[role="dialog"], div[role="alertdialog"]');
        const n = await dlgs.count();
        for (let i = 0; i < n; i++) {
          const d = dlgs.nth(i);
          if (!(await d.isVisible())) continue;
          if (await isPostDialog(d)) continue;
          target = d; break;
        }
      } catch (_) {}
      if (!target) return;

      let acted = false;

      // 1) Nút X (đóng) — chỉ trong đúng hộp thoại đang xét
      for (const sel of SELECTORS.closeDialog) {
        const loc = target.locator(sel.replace(/^div\[role="(alert)?dialog"\]\s*/, '')).first();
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
          const loc = target.locator(`div[role="button"]:has-text("${t}")`).first();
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

      // 3) Fallback: nhấn Escape. Bỏ qua khi đang giữ popup bài viết — Escape sẽ đóng nhầm nó.
      if (!acted && !opts.keepPostDialog) await page.keyboard.press('Escape').catch(() => {});
      if (!acted && opts.keepPostDialog) return;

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

      // Lấy link: ưu tiên link ở "thời gian đăng" của bài vừa đăng, fallback Chia sẻ + quét DOM.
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
   * Lấy link bài VỪA đăng. Thứ tự: (1) link ở THỜI GIAN ĐĂNG của bài vừa đăng (cách chính,
   * giống thao tác tay), (2) "Chia sẻ → Sao chép liên kết", (3) quét permalink trong DOM
   * (bao quát nhiều dạng URL). POLL nhiều vòng vì bài mới
   * render chậm; nếu vẫn không thấy thì RELOAD feed rồi thử lại. GHI LOG từng bước để chẩn đoán.
   * Trả về link bài THẬT hoặc '' (không bao giờ trả URL nhóm).
   */
  async _capturePostUrl(page, group, postText, step) {
    const gm = (group.url || '').match(/\/groups\/([^/?#]+)/i);
    const gseg = gm ? gm[1] : '';
    const snippet = String(postText || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    // Dòng đầu tiên của nội dung — dùng để dò TEXT NODE trong DOM (text node không chứa xuống dòng,
    // nên `snippet` cắt ngang 2 dòng sẽ không bao giờ khớp).
    const needle = (String(postText || '').split(/\r?\n/).map(s => s.trim()).find(Boolean) || '')
      .replace(/\s+/g, ' ').slice(0, 40);
    const setStep = (typeof step === 'function') ? step : () => {};
    const log = (m) => { try { this.log.info(`[lấy link] ${m}`); } catch (_) {} };
    let tsGaveUp = false, shareGaveUp = false;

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
          const marked = Array.from(document.querySelectorAll('[data-autofb-story]'));
          const articles = marked.length ? marked : Array.from(document.querySelectorAll('div[role="article"]'));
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
      // (1) Cách chính: link ở thời gian đăng của bài vừa đăng.
      if (!tsGaveUp) {
        const r = await this._timestampLink(page, needle, gseg, setStep, log);
        if (r.url) return r.url;
        if (r.seen) { tsGaveUp = true; log('Link thời gian đăng không dùng được → thử "Chia sẻ".'); }
      }
      // (2) Dự phòng: Chia sẻ → Sao chép liên kết.
      if (!shareGaveUp) {
        const r = await this._shareCopyLink(page, snippet, gseg, setStep, log);
        if (r.url) { log(`✔ lấy được qua "Chia sẻ": ${r.url}`); return r.url; }
        if (r.seen) { shareGaveUp = true; log('“Chia sẻ” không lấy được link → chuyển sang quét DOM.'); }
      }
      // (3) Dự phòng cuối: quét permalink trong DOM. Nạp lại __snip vì các bước trên có thể đã điều hướng.
      await page.evaluate((s) => { window.__snip = s; }, snippet).catch(() => {});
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
      tsGaveUp = false; shareGaveUp = false; // trang mới → thử lại từ cách chính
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

  /** User id Facebook của account đang chạy (cookie `c_user`) — để nhận ra bài của chính mình. */
  async _myUserId(page) {
    try {
      const cookies = await page.context().cookies('https://www.facebook.com');
      const c = cookies.find(x => x.name === 'c_user');
      return (c && c.value) || '';
    } catch (_) { return ''; }
  }

  /**
   * Tìm KHỐI BÀI vừa đăng ngay dưới ô soạn bài rồi ĐÁNH DẤU nó trong DOM
   * (`[data-autofb-story]`) cùng link thời gian của nó (`[data-autofb-ts]`),
   * để phía Playwright thao tác được bằng locator.
   *
   * Khối bài = tổ tiên nhỏ nhất của đoạn nội dung vừa gõ mà có chứa link tác giả là CHÍNH MÌNH.
   * Nếu không thấy nội dung (bài chỉ có ảnh, hoặc text bị FB cắt), lùi về bài trên cùng của mình.
   * @returns {Promise<{story:boolean, ts:boolean}>}
   */
  async _markMyPost(page, needle, uid) {
    const tsSrc = SELECTORS.timestampHref.source;
    return await page.evaluate(({ needle, uid, tsSrc }) => {
      const tsRe = new RegExp(tsSrc);
      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const authorSel = `a[href*="/user/${uid}/"]`;
      document.querySelectorAll('[data-autofb-story], [data-autofb-ts]')
        .forEach(e => { e.removeAttribute('data-autofb-story'); e.removeAttribute('data-autofb-ts'); });

      const climbToStory = (from) => {
        for (let el = from; el && el !== document.body; el = el.parentElement) {
          if (el.querySelector && el.querySelector(authorSel)) return el;
        }
        return null;
      };

      let story = null;
      if (needle) {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n; (n = w.nextNode());) {
          if (!clean(n.nodeValue).includes(needle)) continue;
          story = climbToStory(n.parentElement);
          if (story) break;
        }
      }
      if (!story) {
        // Lùi: bài trên cùng của chính mình = khối quanh link tác giả đầu tiên, có link thời gian.
        const a = document.querySelector(authorSel);
        for (let el = a && a.parentElement; el && el !== document.body; el = el.parentElement) {
          if (el.querySelector('a[href^="?"]')) { story = el; break; }
        }
      }
      if (!story) return { story: false, ts: false };
      story.setAttribute('data-autofb-story', '1');

      const ts = Array.from(story.querySelectorAll('a[href]')).find(a => {
        const h = a.getAttribute('href') || '';
        if (h.indexOf(`/user/${uid}/`) !== -1) return false;   // link tác giả
        if (/comment_id=/.test(h)) return false;               // link bình luận
        return tsRe.test(h);
      });
      if (ts) ts.setAttribute('data-autofb-ts', '1');
      return { story: true, ts: !!ts };
    }, { needle, uid, tsSrc });
  }

  /**
   * CÁCH CHÍNH lấy link bài — mô phỏng đúng thao tác tay:
   * bài vừa đăng hiện ngay dưới vùng soạn bài, có nickname của mình → lấy link ở THỜI GIAN ĐĂNG.
   *
   * Thực thi:
   *  1. HOVER lên link thời gian — FB chỉ gán href thật (permalink) khi hover; trước đó href chỉ là
   *     "?__cft__[0]=...". Đọc href là xong, không phải rời trang.
   *  2. Nếu hover không ăn thì CLICK để FB mở trang bài, lấy URL rồi quay lại feed nhóm.
   *
   * @returns {Promise<{url:string, seen:boolean}>} seen=true nếu đã thấy bài của mình trên feed.
   */
  async _timestampLink(page, snippet, gseg, setStep, log) {
    const say = (typeof log === 'function') ? log : () => {};
    const feedUrl = page.url();
    const inGroup = (u) => !gseg || u.indexOf('/groups/' + gseg + '/') !== -1 || /\/share\/p\//i.test(u);
    const abs = (h) => { try { return new URL(h, page.url()).href; } catch (_) { return ''; } };
    try {
      const uid = await this._myUserId(page);
      if (!uid) { say('Không đọc được cookie c_user → không nhận diện được bài của mình.'); return { url: '', seen: false }; }

      // Bài viết KHÔNG còn là div[role="article"] — đánh dấu khối bài + link thời gian trong DOM.
      const m = await this._markMyPost(page, snippet, uid);
      if (!m.story) return { url: '', seen: false }; // bài chưa render xong
      if (!m.ts) { say('Thấy bài của mình nhưng chưa thấy link thời gian đăng.'); return { url: '', seen: true }; }

      setStep('Lấy link (thời gian đăng)');
      const ts = page.locator('[data-autofb-ts]').first();
      await ts.scrollIntoViewIfNeeded().catch(() => {});

      // 1) Hover → FB thay href="?..." bằng permalink thật.
      await ts.hover({ timeout: 5000 }).catch(() => {});
      await sleep(rand(800, 1500));
      const hovered = abs((await ts.getAttribute('href').catch(() => '')) || '');
      const u = Poster.normalizePostUrl(hovered);
      if (u && inGroup(u)) { say(`✔ hover link thời gian đăng → ${u}`); return { url: u, seen: true }; }

      // 2) Hover không ăn → bấm vào link thời gian, FB mở trang bài; lấy URL rồi quay lại feed.
      await ts.click({ timeout: 5000 });
      await page.waitForURL(x => !!Poster.normalizePostUrl(String(x)), { timeout: 8000 }).catch(() => {});
      const opened = Poster.normalizePostUrl(page.url());
      if (page.url() !== feedUrl) {
        await page.goto(feedUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      }
      if (opened && inGroup(opened)) { say(`✔ bấm thời gian đăng → mở trang bài: ${opened}`); return { url: opened, seen: true }; }
      say('Đã bấm thời gian đăng nhưng URL không phải link bài của nhóm này.');
      return { url: '', seen: true };
    } catch (e) {
      say('Lỗi khi lấy link ở thời gian đăng: ' + (e && e.message ? e.message.slice(0, 80) : ''));
      if (feedUrl && page.url() !== feedUrl) {
        await page.goto(feedUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      }
      return { url: '', seen: false };
    }
  }

  /**
   * Bấm "Chia sẻ" trên bài rồi "Sao chép liên kết", đọc link từ clipboard (fallback: ô input trong hộp thoại).
   * @returns {Promise<{url:string, seen:boolean}>} url=link lấy được; seen=true nếu đã thấy bài & nút Chia sẻ.
   */
  async _shareCopyLink(page, snippet, gseg, setStep, log) {
    const say = (typeof log === 'function') ? log : () => {};
    try {
      // Ưu tiên khối bài đã được _markMyPost đánh dấu (FB không còn dùng div[role="article"]).
      const short = (snippet || '').slice(0, 30);
      const marked = page.locator('[data-autofb-story]').first();
      const article = (await marked.count().catch(() => 0))
        ? marked
        : (short ? page.locator('div[role="article"]', { hasText: short }).first()
                 : page.locator('div[role="article"]').first());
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
      await this._dismissWelcome(page, { keepPostDialog: true }); // bài viết nằm trong popup — đừng đóng nó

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

  /** Như `_first` nhưng tìm trong 1 phạm vi (Page hoặc Locator của popup bài viết). */
  async _firstIn(root, selectors, timeout = 8000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      for (const sel of selectors) {
        const loc = root.locator(sel).first();
        try {
          if (await loc.count() > 0 && await loc.isVisible()) return loc;
        } catch (_) {}
      }
      await sleep(300);
    }
    return null;
  }

  /**
   * Phạm vi thao tác seeding: POPUP chứa bài (khi mở permalink), fallback là cả trang.
   * Popup hợp lệ = `[role="dialog"]` đang hiện & có nút Bình luận của bài bên trong.
   */
  async _seedScope(page) {
    const dialogs = page.locator(SELECTORS.postDialog);
    const n = await dialogs.count().catch(() => 0);
    for (let i = n - 1; i >= 0; i--) { // popup trên cùng trước
      const d = dialogs.nth(i);
      try {
        if (!(await d.isVisible())) continue;
        const hasBar = await this._firstIn(d, SELECTORS.commentButton, 500);
        if (hasBar) return { scope: d, inDialog: true };
      } catch (_) {}
    }
    return { scope: page, inDialog: false };
  }

  /**
   * Đánh dấu THANH ACTION CỦA BÀI (`[data-autofb-bar]`) và nút Thích của bài (`[data-autofb-like]`).
   *
   * Thanh action của bài = tổ tiên gần nhất của nút "Bình luận"/"Leave a comment" mà có chứa
   * nút Thích. Bình luận KHÔNG có nút "Bình luận" (chỉ có "Trả lời"/"Reply") nên không lẫn.
   * Nút Thích ở đây nhận cả trạng thái đã react ("Remove Haha"/"Bỏ thích") — thứ mà selector
   * `[aria-label="Like"]` bỏ sót, khiến các phiên bản trước react nhầm vào bình luận.
   *
   * @returns {Promise<{ok:boolean, aria?:string}>} `aria` = nhãn hiện tại của nút Thích của bài.
   */
  async _markPostBar(page) {
    const args = {
      cmtSels: SELECTORS.commentButton,
      likeLabels: SELECTORS.likeLabels,
      unreactSrc: SELECTORS.unreactLabel.source
    };
    return await page.evaluate(({ cmtSels, likeLabels, unreactSrc }) => {
      const un = new RegExp(unreactSrc, 'i');
      document.querySelectorAll('[data-autofb-bar], [data-autofb-like]')
        .forEach(e => { e.removeAttribute('data-autofb-bar'); e.removeAttribute('data-autofb-like'); });

      const isLike = (e) => {
        const a = e.getAttribute('aria-label') || '';
        return likeLabels.indexOf(a) !== -1 || un.test(a);
      };
      // Bài mở dạng popup => chỉ tìm trong popup trên cùng; nếu không có popup thì cả trang.
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'))
        .filter(d => d.getBoundingClientRect().width > 0);
      const root = dialogs.length ? dialogs[dialogs.length - 1] : document.body;

      let cmt = null;
      for (const s of cmtSels) { cmt = root.querySelector(s); if (cmt) break; }
      if (!cmt) return { ok: false };

      for (let bar = cmt.parentElement; bar && bar !== document.body; bar = bar.parentElement) {
        const like = Array.from(bar.querySelectorAll('[role="button"][aria-label]')).find(isLike);
        if (!like) continue;
        bar.setAttribute('data-autofb-bar', '1');
        like.setAttribute('data-autofb-like', '1');
        return { ok: true, aria: like.getAttribute('aria-label') || '' };
      }
      return { ok: false };
    }, args);
  }

  /** Rê chuột THẬT tới giữa 1 phần tử (Playwright hover bị overlay của FB chặn). */
  async _moveTo(page, loc) {
    await loc.scrollIntoViewIfNeeded().catch(() => {});
    await sleep(rand(250, 500));
    const b = await loc.boundingBox();
    if (!b) return null;
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    await page.mouse.move(cx, cy - 24);          // tới gần
    await sleep(rand(120, 260));
    await page.mouse.move(cx, cy, { steps: 8 }); // rồi vào giữa nút
    return { cx, cy };
  }

  /**
   * Thả cảm xúc `type` lên bài — mô phỏng đúng thao tác tay:
   * rê chuột lên nút Thích → chờ bảng cảm xúc hiện → bấm đúng biểu tượng → kiểm chứng.
   * Nếu tài khoản đã react trước đó => alreadyReacted=true (không bấm lại, tránh gỡ nhầm).
   */
  async _react(page, type) {
    const labels = REACTION_LABELS[type] || REACTION_LABELS.like;
    // Neo vào thanh action CỦA BÀI — tuyệt đối không lấy nút Like của bình luận.
    let marked = { ok: false };
    const deadlineMark = Date.now() + 8000;
    while (Date.now() < deadlineMark && !marked.ok) {
      marked = await this._markPostBar(page).catch(() => ({ ok: false }));
      if (!marked.ok) await sleep(400);
    }
    if (!marked.ok) return { reacted: false, alreadyReacted: false };
    const likeBtn = page.locator('[data-autofb-like]').first();

    const ariaOf = () => likeBtn.getAttribute('aria-label').catch(() => '');
    const before = marked.aria || '';
    // Đã react: aria-label đổi thành "Bỏ thích"/"Remove Like"... hoặc aria-pressed=true
    try {
      const pressed = await likeBtn.getAttribute('aria-pressed');
      if (pressed === 'true' || SELECTORS.unreactLabel.test(before)) return { reacted: false, alreadyReacted: true };
    } catch (_) {}

    const clickAt = async (loc) => {
      const p = await this._moveTo(page, loc);
      if (!p) return false;
      await page.mouse.down(); await sleep(rand(60, 140)); await page.mouse.up();
      return true;
    };

    if (type === 'like') {
      if (!(await clickAt(likeBtn))) return { reacted: false, alreadyReacted: false };
      await sleep(rand(1200, 2200));
      return { reacted: true, alreadyReacted: false };
    }

    // Đánh dấu các nút cảm xúc ĐÃ CÓ trước khi hover (vd ô đếm "Haha") để không bấm nhầm chúng.
    await page.evaluate((labs) => {
      document.querySelectorAll('[data-autofb-pre]').forEach(e => e.removeAttribute('data-autofb-pre'));
      labs.forEach(l => document.querySelectorAll(`[aria-label="${l}"][role="button"]`)
        .forEach(e => e.setAttribute('data-autofb-pre', '1')));
    }, labels).catch(() => {});

    // Rê chuột lên nút Thích và GIỮ ở đó cho bảng cảm xúc hiện ra (FB cần hover ~0.5–1.5s)
    if (!(await this._moveTo(page, likeBtn))) return { reacted: false, alreadyReacted: false };
    let picked = null;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !picked) {
      for (const lab of labels) {
        // chỉ nhận nút MỚI hiện ra (thuộc bảng cảm xúc vừa bung), bỏ qua nút có sẵn từ trước
        const loc = page.locator(`[aria-label="${lab}"][role="button"]:not([data-autofb-pre])`).first();
        try { if (await loc.count() > 0 && await loc.isVisible()) { picked = loc; break; } } catch (_) {}
      }
      if (!picked) await sleep(250);
    }

    if (picked) {
      await clickAt(picked);
      await sleep(rand(1200, 2000));
      // Kiểm chứng: react thành công thì nút đổi nhãn (vd "Remove Haha" / "Bỏ Haha")
      const after = (await ariaOf()) || '';
      if (after !== before || SELECTORS.unreactLabel.test(after)) return { reacted: true, alreadyReacted: false };
      return { reacted: false, alreadyReacted: false };
    }

    // Không hiện bảng cảm xúc => thả Like thường (vẫn hơn không react gì)
    if (!(await clickAt(likeBtn))) return { reacted: false, alreadyReacted: false };
    await sleep(rand(1000, 1800));
    return { reacted: true, alreadyReacted: false };
  }

  /** Gõ 1 bình luận vào ô bình luận của bài rồi gửi (Enter). */
  async _comment(page, text, typeMin, typeMax, typeMode) {
    // Đóng bảng cảm xúc còn treo + đưa chuột ra chỗ trống, kẻo nó che ô bình luận.
    await page.mouse.move(5, 5).catch(() => {});
    await sleep(rand(400, 800));
    const { scope } = await this._seedScope(page);
    const box = await this._firstIn(scope, SELECTORS.commentBox, 8000);
    if (!box) return false;
    await box.scrollIntoViewIfNeeded().catch(() => {});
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
