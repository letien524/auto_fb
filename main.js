'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// Khi đã đóng gói (build): trỏ Playwright tới Chromium ship kèm trong resources
// để chạy được cả trên máy KHÔNG cài Google Chrome. Ở chế độ dev dùng cache mặc định.
// Phải đặt TRƯỚC khi require các module có `require('playwright')` bên dưới.
if (app.isPackaged) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(process.resourcesPath, 'ms-playwright');
}

const { Store } = require('./src/core/store');
const { Logger } = require('./src/core/logger');
const { BrowserManager, parseProxy } = require('./src/core/browser');
const { Poster } = require('./src/core/poster');
const { Scheduler } = require('./src/core/scheduler');
const spinner = require('./src/core/spinner');

let mainWindow = null;
let store, logger, browserManager, poster, scheduler;
let currentCampaign = null; // controller chiến dịch đang chạy (pause/resume/stop)

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

// Tốc độ gõ khi soạn bài (ms/ký tự) theo cài đặt — đọc tươi để đổi giữa chừng có tác dụng.
const TYPING_PRESETS = { fast: [2, 12], normal: [8, 30], slow: [30, 75] };
function typingRange() {
  const s = store.getSettings() || {};
  if (s.typingSpeed === 'custom') {
    const c = s.typingCustom || {};
    let lo = Math.max(0, Math.floor(Number(c.min)));
    let hi = Math.max(0, Math.floor(Number(c.max)));
    if (!Number.isFinite(lo)) lo = TYPING_PRESETS.normal[0];
    if (!Number.isFinite(hi)) hi = TYPING_PRESETS.normal[1];
    if (hi < lo) hi = lo;
    return [lo, hi];
  }
  return TYPING_PRESETS[s.typingSpeed] || TYPING_PRESETS.normal;
}
// Chế độ nhập nội dung: 'paste' = dán tức thì, 'type' = giả lập gõ. Mặc định 'type'.
function typeModeOf() {
  return (store.getSettings() || {}).typeMode === 'paste' ? 'paste' : 'type';
}

// ===================== GIỚI HẠN AN TOÀN THEO TÀI KHOẢN =====================
/** Đếm số tương tác THÀNH CÔNG của 1 tài khoản trong 60 phút & 24 giờ gần nhất. */
function accountUsage(accountId) {
  const now = Date.now();
  const hourAgo = now - 3600e3, dayAgo = now - 24 * 3600e3;
  const u = { postH: 0, postD: 0, cmtH: 0, cmtD: 0, reactH: 0, reactD: 0 };
  for (const h of store.list('history')) {
    if (h.accountId !== accountId) continue;
    if (!(h.status === 'success' || h.status === 'ok')) continue;
    const t = new Date(h.time).getTime();
    if (!(t >= dayAgo)) continue;
    if (typeof h.note === 'string' && h.note.startsWith('Bỏ qua')) continue; // lượt bị bỏ qua không tính
    const inHour = t >= hourAgo;
    if (h.kind === 'seeding') {
      if (h.reaction) { u.reactD++; if (inHour) u.reactH++; }
      if (h.content) { u.cmtD++; if (inHour) u.cmtH++; }
    } else {
      u.postD++; if (inHour) u.postH++;
    }
  }
  return u;
}
function safetyOf() { const s = store.getSettings() || {}; return s.safety || {}; }
/** Đã chạm giới hạn cho hành động 'post' | 'comment' | 'reaction'? */
function overLimit(u, safety, action) {
  if (!safety || !safety.enabled) return false;
  if (action === 'post') return u.postD >= safety.postsPerDay || u.postH >= safety.postsPerHour;
  if (action === 'comment') return u.cmtD >= safety.commentsPerDay || u.cmtH >= safety.commentsPerHour;
  if (action === 'reaction') return u.reactD >= safety.reactionsPerDay || u.reactH >= safety.reactionsPerHour;
  return false;
}
/** Đánh dấu các lượt còn lại của 1 tài khoản là 'skipped' (khi chạm giới hạn / dừng). */
function skipRemaining(st, fromIndex, reason) {
  let n = 0;
  for (let k = fromIndex; k < st.list.length; k++) {
    const it = st.list[k];
    if (it && it.historyId) setHistory(it.historyId, { status: 'skipped', step: 'Bỏ qua', error: reason });
    n++;
  }
  st.skipped = (st.skipped || 0) + n;
  st.pending = 0;
  return n;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    title: 'AutoFB — Tự động đăng bài Facebook Group',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // mainWindow.webContents.openDevTools();
}

function emitToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

/**
 * Chạy đăng: 1 account đăng `post` lần lượt lên nhiều group, giãn cách ngẫu nhiên.
 * Nếu truyền `variations` (mảng nội dung cùng độ dài & thứ tự với `groups`),
 * mỗi nhóm sẽ đăng bản nội dung riêng của nó.
 */
async function runPosting({ account, post, groups, scheduleId, variations }) {
  const settings = store.getSettings();
  logger.info(`Bắt đầu đăng "${post.title || post.id}" bằng "${account.name}" lên ${groups.length} nhóm.`, {
    accountId: account.id, scheduleId
  });

  // tiền tạo bản ghi lịch sử ('pending') cho từng nhóm theo đúng thứ tự đăng
  const historyIds = groups.map((group, i) => {
    const effContent = (variations && variations[i] != null) ? variations[i] : (post.content || '');
    const rec = store.addHistory({
      postTitle: post.title || '', content: effContent,
      accountId: account.id, accountName: account.name,
      groupId: group.id, groupName: group.name, groupUrl: group.url,
      postUrl: '', status: 'pending'
    });
    emitToRenderer('history:rec', rec);
    return rec.id;
  });

  let ok = 0, fail = 0;
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    const effPost = (variations && variations[i]) ? Object.assign({}, post, { content: variations[i] }) : post;
    const procRec = store.update('history', historyIds[i], { status: 'processing' });
    if (procRec) emitToRenderer('history:rec', procRec);
    emitToRenderer('posting:progress', { current: i + 1, total: groups.length, groupName: group.name, accountId: account.id, historyId: historyIds[i] });
    try {
      const [typeMin, typeMax] = typingRange();
      const res = await poster.postToGroup(account, group, effPost, { headless: settings.headless, typeMin, typeMax, typeMode: typeModeOf() });
      if (res.ok) {
        ok++;
        logger.success(`✔ ${group.name}: ${res.message}`, {
          accountId: account.id, groupId: group.id, groupName: group.name, scheduleId
        });
        const patch = { status: 'success', postUrl: res.url || '' };
        if (res.pending) patch.note = 'Chờ nhóm phê duyệt (chưa có link)';
        else if (!res.url) patch.note = 'Chưa lấy được link bài';
        const r = store.update('history', historyIds[i], patch);
        if (r) emitToRenderer('history:rec', r);
      } else {
        fail++;
        logger.error(`✗ ${group.name}: ${res.message}`, {
          accountId: account.id, groupId: group.id, groupName: group.name, scheduleId, screenshot: res.screenshot
        });
        const r = store.update('history', historyIds[i], { status: 'failed', error: res.message || 'Đăng thất bại', screenshot: res.screenshot || '' });
        if (r) emitToRenderer('history:rec', r);
      }
    } catch (e) {
      fail++;
      logger.error(`✗ ${group.name}: ${e && e.message}`, {
        accountId: account.id, groupId: group.id, groupName: group.name, scheduleId
      });
      const r = store.update('history', historyIds[i], { status: 'failed', error: (e && e.message) ? e.message : String(e) });
      if (r) emitToRenderer('history:rec', r);
    }

    // giãn cách trước group tiếp theo (đọc cài đặt mới nhất)
    if (i < groups.length - 1) {
      const sNow = store.getSettings();
      const delay = rand(sNow.minDelaySec, sNow.maxDelaySec) * 1000;
      logger.info(`Chờ ${Math.round(delay / 1000)}s trước nhóm tiếp theo...`, { scheduleId });
      await sleep(delay);
    }
  }

  await browserManager.close(account.id).catch(() => {});
  logger.info(`Hoàn tất: ${ok} thành công, ${fail} lỗi.`, { accountId: account.id, scheduleId });
  emitToRenderer('posting:done', { ok, fail });
  return { ok, fail };
}

/**
 * Chạy 1 "chiến dịch": nhiều tài khoản đăng 1 bài lên nhiều nhóm.
 * Nhóm được chia luân phiên cho các tài khoản (group[i] -> account[i % k]) để giảm tải/rủi ro.
 * `variations` (nếu có) căn theo thứ tự `groupIds`.
 */
async function runCampaign({ accountIds, groupIds, postId, variations, spin, scheduleId, campaignId }) {
  if (currentCampaign && currentCampaign.running) {
    logger.warn('Đang có chiến dịch chạy — bỏ qua yêu cầu bắt đầu mới.');
    emitToRenderer('posting:done', { ok: 0, fail: 0, total: 0 });
    return;
  }
  const post = store.get('posts', postId);
  const accounts = (accountIds || []).map(id => store.get('accounts', id)).filter(Boolean);
  if (!post || !accounts.length) {
    logger.error('Thiếu bài viết hoặc tài khoản hợp lệ.', { scheduleId });
    emitToRenderer('posting:done', { ok: 0, fail: 0, total: 0 });
    return;
  }

  // căn nhóm + biến thể theo thứ tự, gán tài khoản luân phiên
  const items = [];
  (groupIds || []).forEach((gid, i) => {
    const g = store.get('groups', gid);
    if (g) items.push({ group: g, variation: variations ? variations[i] : null });
  });
  items.forEach((it, idx) => { it.account = accounts[idx % accounts.length]; });
  if (!items.length) {
    logger.error('Không có nhóm hợp lệ để đăng.', { scheduleId });
    emitToRenderer('posting:done', { ok: 0, fail: 0, total: 0 });
    return;
  }

  // Lần chạy mới => runId mới. Tiền tạo lịch sử 'pending' (tự chứa link/media để chạy tiếp/chạy lại được).
  const runId = Store.id('run');
  for (const it of items) {
    it.effContent = it.variation != null ? it.variation : (post.content || '');
    it.link = post.link || '';
    it.media = post.media || [];
    it.postTitle = post.title || '';
    const rec = store.addHistory({
      campaignId: campaignId || null, runId,
      postTitle: it.postTitle, content: it.effContent,
      accountId: it.account.id, accountName: it.account.name,
      groupId: it.group.id, groupName: it.group.name, groupUrl: it.group.url,
      link: it.link, media: it.media,
      postUrl: '', status: 'pending', step: 'Chờ đăng'
    });
    it.historyId = rec.id;
    emitToRenderer('history:rec', rec);
  }
  if (campaignId) {
    updateCampaign(campaignId, {
      status: 'processing', lastRun: new Date().toISOString(), runId,
      stats: campaignStats(campaignId, runId)
    });
  }

  return runItems({
    items, campaignId, runId, scheduleId,
    postTitle: post.title || '(không tiêu đề)',
    spin: !!spin,                   // bật => mỗi nhóm tự sinh nội dung AI ngay trong luồng (không review)
    spinSource: post.content || '', // nội dung gốc để AI viết lại
    media: post.media || [], link: post.link || '',
    logStart: `Bắt đầu đăng "${post.title || post.id}" bằng ${accounts.length} tài khoản (song song) lên ${items.length} nhóm.`,
    logDone: (ok, fail, total) => `Hoàn tất: ${ok} thành công, ${fail} lỗi trên ${total} nhóm.`
  });
}

/**
 * CHẠY TIẾP một chiến dịch bị gián đoạn (tắt app / bấm Dừng / chạm giới hạn an toàn).
 * Chỉ nhận những bài CHƯA xử lý xong (`pending` + `processing`) của ĐÚNG lần chạy đó và
 * dùng lại chính bản ghi history cũ => các bài `success`/`failed` giữ nguyên trạng thái.
 *
 * ⚠️ Bài đang ở `processing` lúc gián đoạn có thể đã lên Facebook rồi mà app chưa kịp ghi nhận;
 * chạy tiếp sẽ đăng lại bài đó. Cảnh báo này được hiện cho người dùng ở banner gián đoạn.
 */
async function resumeCampaign(campaignId) {
  if (currentCampaign && currentCampaign.running) return { ok: false, busy: true, error: 'Đang có chiến dịch chạy.' };
  const c = store.get('campaigns', campaignId);
  if (!c) return { ok: false, error: 'Không tìm thấy campaign.' };
  const runId = c.runId || null;

  // history được unshift (mới nhất lên đầu) => đảo lại để chạy đúng thứ tự nhóm ban đầu
  const recs = store.list('history').filter(h =>
    h.campaignId === campaignId && (!runId || h.runId === runId) &&
    (h.status === 'pending' || h.status === 'processing')
  ).slice().reverse();

  let skipAcc = 0, skipUrl = 0;
  const items = [];
  for (const h of recs) {
    const account = store.get('accounts', h.accountId);
    if (!account) { skipAcc++; continue; }
    if (!h.groupUrl || !/^https?:\/\//i.test(h.groupUrl)) { skipUrl++; continue; }
    items.push({
      account, group: { id: h.groupId, name: h.groupName, url: h.groupUrl },
      historyId: h.id, effContent: h.content || '', link: h.link || '', media: h.media || [], postTitle: h.postTitle || ''
    });
  }
  if (!items.length) {
    updateCampaign(campaignId, { status: 'done', stats: campaignStats(campaignId, runId) });
    logger.info(`"${c.name}": không còn bài nào chưa đăng.`);
    return { ok: true, total: 0 };
  }

  const retry = recs.filter(h => h.status === 'processing').length;
  updateCampaign(campaignId, { status: 'processing', lastRun: new Date().toISOString() });
  return runItems({
    items, campaignId, runId, scheduleId: null,
    postTitle: c.name || '(không tên)', spin: false, spinSource: '',
    logStart: `Chạy tiếp "${c.name}": còn ${items.length} bài.`
      + (retry ? ` (${retry} bài đang đăng dở lúc gián đoạn — sẽ thử đăng lại)` : '')
      + (skipAcc || skipUrl ? ` (bỏ qua ${skipAcc} do tài khoản đã xoá, ${skipUrl} do thiếu URL)` : ''),
    logDone: (ok, fail, total) => `Chạy tiếp xong: ${ok} thành công, ${fail} lỗi / ${total}.`
  });
}

/**
 * LÕI CHẠY dùng chung: nhận các item ĐÃ CÓ `historyId`, gom theo tài khoản (mỗi tài khoản
 * 1 worker chạy song song), theo dõi pause/stop, tính lại thống kê sau mỗi thay đổi.
 * Dùng cho: chạy campaign mới · chạy tiếp campaign gián đoạn · chạy lại bài đã chọn.
 */
async function runItems({ items, campaignId, runId, scheduleId, postTitle, spin, spinSource, media, link, logStart, logDone }) {
  const byAcc = new Map();
  items.forEach(it => {
    if (!byAcc.has(it.account.id)) byAcc.set(it.account.id, []);
    byAcc.get(it.account.id).push(it);
  });
  const total = items.length;

  // Controller: theo dõi + điều khiển (pause/resume/stop) toàn bộ & từng tài khoản
  const campaign = {
    running: true, pausedAll: false, stoppedAll: false, total,
    scheduleId: scheduleId || null, campaignId: campaignId || null, runId: runId || null,
    spin: !!spin, spinSource: spinSource || '', postTitle, accounts: new Map()
  };
  currentCampaign = campaign;

  for (const [accId, list] of byAcc) {
    const account = store.get('accounts', accId);
    campaign.accounts.set(accId, {
      accountId: accId, accountName: account.name, postTitle,
      status: 'waiting', step: 'Chờ bắt đầu',
      success: 0, failed: 0, pending: list.length, skipped: 0, total: list.length,
      currentGroupName: '', currentContent: '', currentMedia: media || [], currentLink: link || '',
      paused: false, stopped: false, list
    });
  }

  emitToRenderer('posting:start', { total });
  emitActivity(campaign);
  persistSession(campaign);
  if (logStart) logger.info(logStart, { scheduleId });

  await Promise.all([...byAcc.keys()].map(accId => runAccountWorker(campaign, accId, scheduleId)));

  campaign.running = false;
  const vals = [...campaign.accounts.values()];
  const ok = vals.reduce((s, a) => s + a.success, 0);
  const fail = vals.reduce((s, a) => s + a.failed, 0);
  emitActivity(campaign);
  persistSession(campaign);
  if (logDone) logger.info(logDone(ok, fail, total), { scheduleId });
  emitToRenderer('posting:done', { ok, fail, total });

  if (campaignId) {
    const stats = syncStats(campaignId, runId);
    // Còn bài chưa xử lý (bị dừng giữa chừng) => 'stopped' để nút "Chạy tiếp" xuất hiện.
    updateCampaign(campaignId, { status: (campaign.stoppedAll || hasUnfinished(stats)) ? 'stopped' : 'done', stats });
  }
  if (currentCampaign === campaign) currentCampaign = null;
  return { ok, fail, total };
}

/**
 * Chạy lại các bản ghi lịch sử ĐƯỢC CHỌN (theo id, mọi trạng thái). Tái sử dụng chính bản
 * ghi đó (không tạo mới), chạy song song theo tài khoản. Không sinh AI (nội dung đã cố định).
 * Bỏ qua bản ghi có tài khoản đã xoá hoặc URL nhóm không hợp lệ.
 */
async function rerunSelected(ids) {
  if (currentCampaign && currentCampaign.running) {
    logger.warn('Đang có chiến dịch chạy — không thể chạy lại lúc này.');
    emitToRenderer('posting:done', { ok: 0, fail: 0, total: 0 });
    return { ok: false, error: 'Đang có chiến dịch chạy.' };
  }
  const idSet = new Set(Array.isArray(ids) ? ids : []);
  let skipAcc = 0, skipUrl = 0;
  const items = [];
  for (const h of store.list('history')) {
    if (!idSet.has(h.id)) continue;
    const account = store.get('accounts', h.accountId);
    if (!account) { skipAcc++; continue; }
    if (!h.groupUrl || !/^https?:\/\//i.test(h.groupUrl)) { skipUrl++; continue; }
    items.push({
      account,
      group: { id: h.groupId, name: h.groupName, url: h.groupUrl },
      historyId: h.id, effContent: h.content || '', link: h.link || '', media: h.media || [], postTitle: h.postTitle || ''
    });
  }
  if (!items.length) {
    logger.info(`Không có bài hợp lệ để chạy lại.` + (skipAcc || skipUrl ? ` (bỏ qua ${skipAcc} do tài khoản đã xoá, ${skipUrl} do thiếu URL)` : ''));
    emitToRenderer('posting:done', { ok: 0, fail: 0, total: 0 });
    return { ok: true, total: 0 };
  }

  const nAcc = new Set(items.map(it => it.account.id)).size;
  await runItems({
    items, campaignId: null, runId: null, scheduleId: null,
    postTitle: 'Chạy lại bài đã chọn', spin: false, spinSource: '',
    logStart: `Chạy lại ${items.length} bài đã chọn bằng ${nAcc} tài khoản.` + (skipAcc || skipUrl ? ` (bỏ qua ${skipAcc} do tài khoản đã xoá, ${skipUrl} do thiếu URL)` : ''),
    logDone: (ok, fail, total) => `Chạy lại xong: ${ok} thành công, ${fail} lỗi / ${total}.`
  });
  return { ok: true, total: items.length };
}

/** Worker cho 1 tài khoản: đăng lần lượt các item của nó, tôn trọng pause/stop.
 *  Mỗi item tự chứa nội dung/link/media => dùng chung cho cả đăng mới lẫn chạy lại.
 *  Đọc settings TƯƠI ở mỗi lượt => sửa cài đặt giữa chừng áp dụng cho các bài chưa đăng. */
async function runAccountWorker(campaign, accId, scheduleId) {
  const st = campaign.accounts.get(accId);
  const account = store.get('accounts', accId);
  const waitIfPaused = async () => {
    while ((st.paused || campaign.pausedAll) && !st.stopped && !campaign.stoppedAll) {
      if (st.status !== 'paused') { st.status = 'paused'; st.step = 'Đã tạm dừng'; emitActivity(campaign); }
      await sleep(400);
    }
  };

  for (let i = 0; i < st.list.length; i++) {
    if (st.stopped || campaign.stoppedAll) break;
    await waitIfPaused();
    if (st.stopped || campaign.stoppedAll) break;

    // Giới hạn an toàn: nếu tài khoản đã chạm mức đăng bài (giờ/ngày) => dừng, bỏ qua các lượt còn lại
    const safety = safetyOf();
    if (safety.enabled) {
      const u = accountUsage(accId);
      if (overLimit(u, safety, 'post')) {
        const reason = `Đạt giới hạn an toàn đăng bài (${u.postH}/${safety.postsPerHour} giờ · ${u.postD}/${safety.postsPerDay} ngày)`;
        const n = skipRemaining(st, i, reason);
        st.limitHit = reason;
        logger.warn(`[${account.name}] ${reason} — bỏ qua ${n} lượt còn lại.`);
        emitActivity(campaign);
        break;
      }
    }

    const it = st.list[i];
    st.status = 'running';
    st.currentGroupName = it.group.name;
    st.currentContent = it.effContent;
    st.step = 'Bắt đầu';
    st.pending = Math.max(0, st.pending - 1);
    setHistory(it.historyId, { status: 'processing', step: 'Bắt đầu', error: '' });
    emitActivity(campaign);

    // Bước "Tạo nội dung AI" (nếu bật): mỗi nhóm 1 bản khác nhau, KHÔNG review, tự đăng.
    if (campaign.spin) {
      st.step = 'Tạo nội dung AI';
      setHistoryStep(it.historyId, st.step);
      emitActivity(campaign);
      const src = campaign.spinSource || '';
      try {
        const gen = await spinner.generate(store.getSettings(), src, 1, (m) => logger.info(`[${account.name}] ${m}`));
        it.effContent = (gen.variations && gen.variations[0]) || src;
      } catch (e) {
        it.effContent = src;
        logger.warn(`[${account.name}] Tạo nội dung AI lỗi, dùng nội dung gốc: ${e && e.message}`);
      }
      st.currentContent = it.effContent;
      const cRec = store.update('history', it.historyId, { content: it.effContent });
      if (cRec) emitToRenderer('history:rec', cRec);
      emitActivity(campaign);
    }

    const effPost = { title: it.postTitle || '', content: it.effContent, link: it.link || '', media: it.media || [] };
    try {
      const [typeMin, typeMax] = typingRange();
      const res = await poster.postToGroup(account, it.group, effPost, {
        headless: store.getSettings().headless, typeMin, typeMax, typeMode: typeModeOf(),
        // step được ghi xuống store liên tục => tắt app giữa chừng vẫn biết bài dừng ở bước nào
        onStep: (stp) => { st.step = stp; setHistoryStep(it.historyId, stp); emitActivity(campaign); }
      });
      if (res.ok) {
        st.success++;
        // poster trả về link bài THẬT hoặc rỗng (không trả URL nhóm) => dùng thẳng
        const patch = { status: 'success', postUrl: res.url || '', step: 'Đã đăng' };
        if (res.pending) patch.note = 'Chờ nhóm phê duyệt (chưa có link)';
        else if (!res.url) patch.note = 'Chưa lấy được link bài';
        setHistory(it.historyId, patch);
        logger.success(`✔ [${account.name}] ${it.group.name}: ${res.message}`, { accountId: accId, groupId: it.group.id, groupName: it.group.name, scheduleId });
      } else {
        st.failed++;
        setHistory(it.historyId, { status: 'failed', step: 'Lỗi', error: res.message || 'Đăng thất bại', screenshot: res.screenshot || '' });
        logger.error(`✗ [${account.name}] ${it.group.name}: ${res.message}`, { accountId: accId, groupId: it.group.id, groupName: it.group.name, scheduleId, screenshot: res.screenshot });
      }
    } catch (e) {
      st.failed++;
      setHistory(it.historyId, { status: 'failed', step: 'Lỗi', error: (e && e.message) ? e.message : String(e) });
      logger.error(`✗ [${account.name}] ${it.group.name}: ${e && e.message}`, { accountId: accId, groupName: it.group.name, scheduleId });
    }
    emitActivity(campaign);
    persistSession(campaign); // lưu tiến độ sau mỗi lượt để mở lại app thấy đúng trạng thái

    // giãn cách trước lượt tiếp theo của CHÍNH tài khoản này (chia nhỏ để phản hồi pause/stop nhanh)
    const moreLeft = i < st.list.length - 1 && !st.stopped && !campaign.stoppedAll;
    if (moreLeft) {
      const sNow = store.getSettings(); // giãn cách theo cài đặt MỚI NHẤT
      st.step = 'Chờ giãn cách';
      emitActivity(campaign);
      const until = Date.now() + rand(sNow.minDelaySec, sNow.maxDelaySec) * 1000;
      while (Date.now() < until) {
        if (st.stopped || campaign.stoppedAll) break;
        if (st.paused || campaign.pausedAll) { await waitIfPaused(); break; }
        await sleep(Math.min(500, Math.max(0, until - Date.now())));
      }
    }
  }

  await browserManager.close(accId).catch(() => {});
  st.currentGroupName = ''; st.currentContent = '';
  const stopped = st.stopped || campaign.stoppedAll;
  st.status = stopped ? 'stopped' : 'done';
  st.step = stopped ? 'Đã dừng' : (st.limitHit ? `⚠ ${st.limitHit}` : 'Hoàn tất');
  emitActivity(campaign);
}

/** Phát trạng thái hoạt động (danh sách tài khoản + tổng hợp) tới renderer. */
function emitActivity(campaign) {
  const accounts = [...campaign.accounts.values()].map(a => ({
    accountId: a.accountId, accountName: a.accountName, postTitle: a.postTitle,
    status: a.status, step: a.step,
    success: a.success, failed: a.failed, pending: a.pending, skipped: a.skipped || 0, total: a.total,
    currentGroupName: a.currentGroupName, currentContent: a.currentContent,
    currentMedia: a.currentMedia, currentLink: a.currentLink,
    paused: !!a.paused, stopped: !!a.stopped
  }));
  const doneCount = accounts.reduce((s, a) => s + a.success + a.failed, 0);
  emitToRenderer('activity:update', {
    running: campaign.running, pausedAll: campaign.pausedAll, stoppedAll: campaign.stoppedAll,
    campaignId: campaign.campaignId || null,
    total: campaign.total, done: doneCount,
    percent: campaign.total ? Math.round(doneCount / campaign.total * 100) : 0,
    accounts
  });
}

/** Lưu snapshot trạng thái chiến dịch xuống store để hiện lại sau khi tắt/mở app. */
function persistSession(campaign) {
  const accounts = [...campaign.accounts.values()].map(a => ({
    accountId: a.accountId, accountName: a.accountName, status: a.status, step: a.step,
    success: a.success, failed: a.failed, pending: a.pending, total: a.total,
    currentGroupName: a.currentGroupName || ''
  }));
  const done = accounts.reduce((s, a) => s + a.success + a.failed, 0);
  let status = 'running';
  if (!campaign.running) status = 'done';
  else if (campaign.stoppedAll) status = 'stopped';
  else if (campaign.pausedAll) status = 'paused';
  // Danh sách bài CỦA ĐÚNG LƯỢT CHẠY NÀY. Không có nó, banner "Tiếp tục đăng" phải đếm toàn bộ
  // history `pending` mọi thời điểm => luôn dính các bản ghi mồ côi của những lần chạy cũ.
  const historyIds = [];
  for (const a of campaign.accounts.values()) {
    for (const it of (a.list || [])) if (it.historyId) historyIds.push(it.historyId);
  }
  store.saveSession({
    active: campaign.running, status, total: campaign.total, done,
    postTitle: campaign.postTitle || '', campaignId: campaign.campaignId || null,
    historyIds, accounts
  });
}

/** Điều khiển chiến dịch. accountId rỗng = áp dụng cho TẤT CẢ tài khoản. */
function campaignControl(action, accountId) {
  const c = currentCampaign;
  if (!c || !c.running) return { ok: false, error: 'Không có chiến dịch đang chạy.' };
  if (accountId) {
    const st = c.accounts.get(accountId);
    if (!st) return { ok: false, error: 'Không tìm thấy tài khoản.' };
    if (action === 'pause') st.paused = true;
    else if (action === 'resume') st.paused = false;
    else if (action === 'stop') { st.stopped = true; st.paused = false; logger.warn(`Đã yêu cầu DỪNG tài khoản "${st.accountName}".`); }
  } else {
    if (action === 'pause') c.pausedAll = true;
    else if (action === 'resume') c.pausedAll = false;
    else if (action === 'stop') { c.stoppedAll = true; c.pausedAll = false; logger.warn('Đã yêu cầu DỪNG toàn bộ chiến dịch.'); }
  }
  emitActivity(c);
  persistSession(c);
  return { ok: true };
}

// ------------------------- CAMPAIGN (chiến dịch đã lưu) -------------------------

/** Cập nhật 1 campaign đã lưu + phát sự kiện cho renderer để danh sách tự làm mới. */
function updateCampaign(id, patch) {
  const c = store.update('campaigns', id, Object.assign({}, patch, { updatedAt: new Date().toISOString() }));
  if (c) emitToRenderer('campaign:changed', c);
  return c;
}

// ===================== THỐNG KÊ CHIẾN DỊCH =====================
// Nguồn sự thật DUY NHẤT là các bản ghi `history` của lần chạy hiện tại (`runId`).
// Mỗi lần bấm "Chạy" (chạy mới) sinh 1 `runId` mới; "Chạy tiếp" dùng lại `runId` cũ nên
// total/success/failed không bị nhân đôi, đồng thời lịch sử các lần chạy trước vẫn còn nguyên.
const CAMP_STAT_KEYS = ['pending', 'processing', 'success', 'failed', 'skipped'];
function campaignStats(campaignId, runId) {
  const s = { total: 0, pending: 0, processing: 0, success: 0, failed: 0, skipped: 0 };
  for (const h of store.list('history')) {
    if (h.campaignId !== campaignId) continue;
    if (runId && h.runId !== runId) continue;
    s.total++;
    const k = h.status === 'ok' ? 'success' : (h.status === 'fail' ? 'failed' : h.status);
    if (CAMP_STAT_KEYS.indexOf(k) !== -1) s[k]++;
  }
  return s;
}
/** Tính lại thống kê rồi ghi vào campaign (kéo theo `campaign:changed` để UI tự cập nhật). */
function syncStats(campaignId, runId) {
  const stats = campaignStats(campaignId, runId);
  if (campaignId) updateCampaign(campaignId, { stats });
  return stats;
}
/** Còn bài chưa xử lý xong => campaign có thể "Chạy tiếp". */
function hasUnfinished(stats) { return (stats.pending + stats.processing) > 0; }

/**
 * Các campaign dở dang: bị gián đoạn (tắt app khi đang chạy) hoặc bị dừng mà còn bài chưa đăng.
 * Kèm thống kê để UI hiện "còn N bài".
 */
function interruptedCampaigns() {
  return store.list('campaigns')
    .filter(c => c.status === 'interrupted' || c.status === 'stopped')
    .map(c => ({ id: c.id, name: c.name, status: c.status, interruptedAt: c.interruptedAt || null, stats: campaignStats(c.id, c.runId) }))
    .filter(c => hasUnfinished(c.stats));
}

/** Cập nhật 1 bản ghi history + phát tới UI + tính lại thống kê của campaign chứa nó. */
function setHistory(historyId, patch) {
  const r = store.update('history', historyId, patch);
  if (!r) return null;
  emitToRenderer('history:rec', r);
  if (r.campaignId) syncStats(r.campaignId, r.runId);
  return r;
}
/** Ghi `step` (current_step) của 1 bài — gọi liên tục khi đang chạy, KHÔNG tính lại thống kê.
 *  Nhờ ghi xuống store, khi app tắt/crash ta vẫn biết bài đó dừng ở bước nào. */
function setHistoryStep(historyId, step) {
  const r = store.update('history', historyId, { step });
  if (r) emitToRenderer('history:rec', r);
}

/**
 * Đồng bộ lịch (scheduler) cho 1 campaign: xoá job/schedule cũ, tạo mới nếu campaign đặt lịch.
 * Trả về scheduleId mới (hoặc null nếu đăng ngay).
 */
function syncCampaignSchedule(c) {
  if (c.scheduleId) { scheduler.cancel(c.scheduleId); store.remove('schedules', c.scheduleId); }
  const sc = c.schedule || {};
  if (sc.mode === 'schedule') {
    const sch = store.add('schedules', {
      id: Store.id('sch'), name: c.name || 'Campaign', campaignId: c.id,
      type: sc.type, at: sc.at || null, cron: sc.cron || null,
      enabled: true, lastRun: null, nextRun: null, createdAt: new Date().toISOString()
    });
    scheduler.register(sch);
    const job = scheduler.jobs.get(sch.id);
    const next = job && job.nextInvocation();
    store.update('campaigns', c.id, { scheduleId: sch.id, nextRun: next ? next.toISOString() : null });
    return sch.id;
  }
  store.update('campaigns', c.id, { scheduleId: null, nextRun: null });
  return null;
}

/**
 * Tạo bài viết cho từng nhóm của campaign (KHÔNG đăng). Cờ AI ở cấp campaign quyết định:
 *  - aiMode = true  => dùng AI sinh mỗi nhóm 1 biến thể khác nhau (cùng nội dung gốc).
 *  - aiMode = false => mỗi nhóm dùng NGUYÊN nội dung bài viết gốc.
 * Kết quả lưu vào `variations` (kèm cờ `ai`), status chuyển 'generated'.
 */
async function generateCampaignContent(id) {
  const c = store.get('campaigns', id);
  if (!c) return { ok: false, error: 'Không tìm thấy campaign.' };
  const post = store.get('posts', c.postId);
  const groups = (c.groupIds || []).map(g => store.get('groups', g)).filter(Boolean);
  if (!post) { updateCampaign(id, { status: 'error' }); logger.error('Tạo bài: thiếu bài viết.'); return { ok: false }; }
  if (!groups.length) { updateCampaign(id, { status: 'error' }); logger.error('Tạo bài: không có nhóm hợp lệ.'); return { ok: false }; }

  // Không bật AI => mỗi nhóm giữ nguyên nội dung bài gốc (không gọi AI).
  // Lưu cờ `ai` + `source` (nội dung gốc lúc tạo campaign) vào TỪNG bài để "tạo lại" đúng cách.
  if (!c.aiMode) {
    const variations = groups.map(g => ({ groupId: g.id, content: post.content || '', ai: false, source: post.content || '' }));
    updateCampaign(id, { status: 'generated', variations, genMethod: 'original' });
    logger.success(`Đã tạo ${variations.length} bài (nội dung gốc) cho campaign "${c.name}".`);
    return { ok: true, method: 'original' };
  }

  updateCampaign(id, { status: 'generating' });
  logger.info(`Đang tạo nội dung AI cho campaign "${c.name}" (${groups.length} nhóm)...`);
  try {
    const res = await spinner.generate(store.getSettings(), post.content || '', groups.length, (m) => logger.info(m));
    const variations = groups.map((g, i) => ({ groupId: g.id, content: res.variations[i] || post.content || '', ai: true, source: post.content || '' }));
    updateCampaign(id, { status: 'generated', variations, genMethod: res.method });
    logger.success(`Đã tạo ${variations.length} nội dung AI cho campaign "${c.name}" (${res.method}).`);
    return { ok: true, method: res.method };
  } catch (e) {
    updateCampaign(id, { status: 'error' });
    logger.error('Tạo nội dung AI lỗi: ' + (e && e.message ? e.message : String(e)));
    return { ok: false, error: e && e.message };
  }
}

/**
 * Chạy 1 campaign đã lưu: đọc bài viết → nếu aiMode & đã có nội dung gen thì dùng lại,
 * nếu aiMode & chưa gen thì sinh ngay trong luồng (spin), nếu không aiMode thì dùng bài gốc.
 */
async function runStoredCampaign(id) {
  const c = store.get('campaigns', id);
  if (!c) return;
  if (c.type === 'seeding') return runSeeding(id);
  let variations = null, spin = false;
  if (c.variations && c.variations.length) {
    // Đã "tạo bài viết" (AI hoặc nội dung gốc) => dùng đúng nội dung đã tạo/sửa,
    // căn theo thứ tự groupIds hiện tại (nhóm bị xoá => bỏ qua).
    variations = (c.groupIds || []).map(gid => {
      const v = c.variations.find(x => x.groupId === gid);
      return v ? v.content : null;
    });
  } else if (c.aiMode) {
    spin = true; // bật AI nhưng chưa tạo bài => sinh nội dung AI ngay trong luồng
  }
  await runCampaign({ accountIds: c.accountIds, groupIds: c.groupIds, postId: c.postId, variations, spin, scheduleId: null, campaignId: id });
}

// ===================== SEEDING (react + comment bài đã đăng) =====================
/** Lấy danh sách bài mục tiêu (đã đăng thành công, có permalink thật) từ campaign nguồn. */
function seedTargets(sourceCampaignId) {
  const seen = new Set();
  const out = [];
  for (const h of store.list('history')) {
    if (h.campaignId !== sourceCampaignId) continue;
    if (!(h.status === 'success' || h.status === 'ok')) continue;
    const url = h.postUrl || '';
    if (!/^https?:\/\//i.test(url)) continue;
    if (!/\/(posts|permalink|groups)\//i.test(url)) continue; // cần là link bài, không phải rỗng
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ url, groupId: h.groupId, groupName: h.groupName || '', content: h.content || '' });
  }
  return out;
}

/** Kiểm tra tài khoản này đã seeding (react/comment thành công) bài này chưa — để chạy lại không bị trùng. */
function alreadySeeded(campaignId, accountId, url) {
  return store.list('history').some(h =>
    h.campaignId === campaignId && h.kind === 'seeding' &&
    h.accountId === accountId && h.postUrl === url &&
    (h.status === 'success' || h.status === 'ok'));
}

/**
 * Chạy 1 campaign seeding: mỗi tài khoản seeding sẽ react/comment lên TỪNG bài mục tiêu.
 * Chạy song song theo tài khoản (worker/account), tôn trọng pause/resume/stop như runCampaign.
 */
async function runSeeding(id) {
  if (currentCampaign && currentCampaign.running) {
    logger.warn('Đang có chiến dịch chạy — bỏ qua yêu cầu seeding.');
    emitToRenderer('posting:done', { ok: 0, fail: 0, total: 0 });
    return { ok: false, busy: true };
  }
  const c = store.get('campaigns', id);
  if (!c) return { ok: false };
  const accounts = (c.accountIds || []).map(a => store.get('accounts', a)).filter(Boolean);
  const targets = seedTargets(c.sourceCampaignId);
  const reactTypes = (c.reactions && c.reactions.length) ? c.reactions : ['like'];
  const doReact = c.doReact !== false && reactTypes.length > 0;
  const doComment = !!c.doComment;
  const comments = (c.comments || []).filter(t => (t || '').trim());

  if (!accounts.length) { updateCampaign(id, { status: 'error' }); logger.error('Seeding: chưa chọn tài khoản hợp lệ.'); emitToRenderer('posting:done', { ok: 0, fail: 0, total: 0 }); return { ok: false }; }
  if (!targets.length) { updateCampaign(id, { status: 'error' }); logger.error('Seeding: campaign nguồn chưa có bài nào đăng thành công (có link).'); emitToRenderer('posting:done', { ok: 0, fail: 0, total: 0 }); return { ok: false }; }
  if (!doReact && !(doComment && comments.length)) { updateCampaign(id, { status: 'error' }); logger.error('Seeding: cần bật thả cảm xúc hoặc có câu comment.'); emitToRenderer('posting:done', { ok: 0, fail: 0, total: 0 }); return { ok: false }; }

  const total = accounts.length * targets.length;
  const runId = Store.id('run'); // mỗi lần seeding = 1 lượt chạy riêng => thống kê không cộng dồn
  const campaign = {
    running: true, pausedAll: false, stoppedAll: false, total, scheduleId: null, campaignId: id, runId,
    seeding: true, spin: false, spinSource: '',
    postTitle: `Seeding: ${c.name}`, accounts: new Map()
  };
  currentCampaign = campaign;
  updateCampaign(id, { status: 'processing', lastRun: new Date().toISOString(), runId });

  accounts.forEach((account, ai) => {
    // mỗi tài khoản seeding tất cả bài; comment lấy luân phiên, lệch theo tài khoản cho đa dạng
    const list = targets.map((t, ti) => ({
      target: t,
      reaction: reactTypes[Math.floor(Math.random() * reactTypes.length)],
      comment: (doComment && comments.length) ? comments[(ai + ti) % comments.length] : ''
    }));
    const st = {
      accountId: account.id, accountName: account.name, postTitle: campaign.postTitle,
      status: 'waiting', step: 'Chờ bắt đầu',
      success: 0, failed: 0, pending: list.length, skipped: 0, total: list.length,
      currentGroupName: '', currentContent: '', currentMedia: [], currentLink: '',
      paused: false, stopped: false, list
    };
    campaign.accounts.set(account.id, st);
    // tiền tạo lịch sử 'pending' cho từng (tài khoản, bài)
    for (const it of list) {
      const rec = store.addHistory({
        campaignId: id, runId, kind: 'seeding',
        postTitle: `[Seeding] ${it.target.groupName || ''}`.trim(),
        content: it.comment || '', reaction: doReact ? it.reaction : '',
        accountId: account.id, accountName: account.name,
        groupId: it.target.groupId, groupName: it.target.groupName, groupUrl: it.target.url,
        postUrl: it.target.url, status: 'pending', step: 'Chờ xử lý'
      });
      it.historyId = rec.id;
      emitToRenderer('history:rec', rec);
    }
  });

  emitToRenderer('posting:start', { total });
  emitActivity(campaign);
  persistSession(campaign);
  logger.info(`Bắt đầu seeding "${c.name}": ${accounts.length} tài khoản × ${targets.length} bài = ${total} lượt.`);

  await Promise.all([...campaign.accounts.keys()].map(accId => runSeedingWorker(campaign, accId, { doReact, doComment, comments })));

  campaign.running = false;
  const vals = [...campaign.accounts.values()];
  const ok = vals.reduce((s, a) => s + a.success, 0);
  const fail = vals.reduce((s, a) => s + a.failed, 0);
  emitActivity(campaign);
  persistSession(campaign);
  logger.info(`Seeding xong: ${ok} thành công, ${fail} lỗi / ${total}.`);
  emitToRenderer('posting:done', { ok, fail, total });
  updateCampaign(id, { status: campaign.stoppedAll ? 'stopped' : 'done', stats: campaignStats(id, runId) });
  if (currentCampaign === campaign) currentCampaign = null;
  return { ok: true, total };
}

/** Worker seeding cho 1 tài khoản: mở trình duyệt 1 lần, xử lý lần lượt từng bài. */
async function runSeedingWorker(campaign, accId, cfg) {
  const st = campaign.accounts.get(accId);
  const account = store.get('accounts', accId);
  const waitIfPaused = async () => {
    while ((st.paused || campaign.pausedAll) && !st.stopped && !campaign.stoppedAll) {
      if (st.status !== 'paused') { st.status = 'paused'; st.step = 'Đã tạm dừng'; emitActivity(campaign); }
      await sleep(400);
    }
  };

  for (let i = 0; i < st.list.length; i++) {
    if (st.stopped || campaign.stoppedAll) break;
    await waitIfPaused();
    if (st.stopped || campaign.stoppedAll) break;

    const it = st.list[i];
    st.status = 'running';
    st.currentGroupName = it.target.groupName || it.target.url;
    st.currentContent = it.comment || '(chỉ thả cảm xúc)';
    st.currentLink = it.target.url;
    st.step = 'Mở bài viết';
    st.pending = Math.max(0, st.pending - 1);
    const procRec = store.update('history', it.historyId, { status: 'processing' });
    if (procRec) emitToRenderer('history:rec', procRec);
    emitActivity(campaign);

    // Điều kiện "chưa reaction" theo tài khoản: nếu tài khoản này ĐÃ react bài đó ở lần chạy trước
    // => bỏ qua CẢ react lẫn comment cho bài này (tránh seeding trùng).
    if (cfg.doReact && alreadySeeded(campaign.campaignId, accId, it.target.url)) {
      st.success++;
      st.step = 'Bỏ qua (đã react)';
      const r = store.update('history', it.historyId, { status: 'success', note: 'Bỏ qua — tài khoản đã react bài này trước đó' });
      if (r) emitToRenderer('history:rec', r);
      logger.info(`↷ [${account.name}] bỏ qua ${it.target.groupName || it.target.url}: đã react trước đó`);
      emitActivity(campaign);
      persistSession(campaign);
      continue; // sang bài tiếp theo (không mở trình duyệt, không cần giãn cách)
    }

    // Giới hạn an toàn theo tài khoản: tắt bớt hành động đã chạm mức (giờ/ngày).
    const safety = safetyOf();
    const u = safety.enabled ? accountUsage(accId) : null;
    let reactNow = cfg.doReact && !(u && overLimit(u, safety, 'reaction'));
    let commentNow = cfg.doComment && !!it.comment && !(u && overLimit(u, safety, 'comment'));
    // Nếu không còn hành động nào thực hiện được vì chạm giới hạn => dừng tài khoản, bỏ qua phần còn lại.
    if (safety.enabled && !reactNow && !commentNow) {
      const reason = `Đạt giới hạn an toàn seeding (react ${u.reactH}/${safety.reactionsPerHour}h·${u.reactD}/${safety.reactionsPerDay}ng · cmt ${u.cmtH}/${safety.commentsPerHour}h·${u.cmtD}/${safety.commentsPerDay}ng)`;
      const n = skipRemaining(st, i, reason); // gồm cả lượt hiện tại, đặt pending=0
      st.limitHit = reason;
      logger.warn(`[${account.name}] ${reason} — bỏ qua ${n} lượt.`);
      emitActivity(campaign);
      break;
    }
    try {
      const [typeMin, typeMax] = typingRange();
      const res = await poster.seedPost(account, it.target, {
        headless: store.getSettings().headless, typeMin, typeMax, typeMode: typeModeOf(),
        react: { enabled: reactNow, type: it.reaction },
        comment: { enabled: commentNow, text: it.comment },
        onStep: (stp) => { st.step = stp; emitActivity(campaign); }
      });
      if (res.ok) {
        st.success++;
        const parts = [];
        if (res.reacted) parts.push('đã ' + it.reaction);
        else if (res.alreadyReacted) parts.push('đã react từ trước');
        if (res.commented) parts.push('đã comment');
        const r = store.update('history', it.historyId, { status: 'success', postUrl: it.target.url, note: parts.join(' · ') });
        if (r) emitToRenderer('history:rec', r);
        logger.success(`✔ [${account.name}] seeding ${it.target.groupName || it.target.url}: ${parts.join(' · ') || 'ok'}`);
      } else {
        st.failed++;
        const r = store.update('history', it.historyId, { status: 'failed', error: res.message || 'Seeding thất bại', screenshot: res.screenshot || '' });
        if (r) emitToRenderer('history:rec', r);
        logger.error(`✗ [${account.name}] seeding ${it.target.groupName || it.target.url}: ${res.message}`, { screenshot: res.screenshot });
      }
    } catch (e) {
      st.failed++;
      const r = store.update('history', it.historyId, { status: 'failed', error: (e && e.message) ? e.message : String(e) });
      if (r) emitToRenderer('history:rec', r);
      logger.error(`✗ [${account.name}] seeding lỗi: ${e && e.message}`);
    }
    emitActivity(campaign);
    persistSession(campaign);

    // giãn cách trước lượt tiếp theo của tài khoản này (chia nhỏ để phản hồi pause/stop nhanh)
    const moreLeft = i < st.list.length - 1 && !st.stopped && !campaign.stoppedAll;
    if (moreLeft) {
      const sNow = store.getSettings();
      st.step = 'Chờ giãn cách';
      emitActivity(campaign);
      const until = Date.now() + rand(sNow.minDelaySec, sNow.maxDelaySec) * 1000;
      while (Date.now() < until) {
        if (st.stopped || campaign.stoppedAll) break;
        if (st.paused || campaign.pausedAll) { await waitIfPaused(); break; }
        await sleep(Math.min(500, Math.max(0, until - Date.now())));
      }
    }
  }
  await browserManager.close(accId).catch(() => {});
  st.currentGroupName = ''; st.currentContent = '';
  const sStopped = st.stopped || campaign.stoppedAll;
  st.status = sStopped ? 'stopped' : 'done';
  st.step = sStopped ? 'Đã dừng' : (st.limitHit ? `⚠ ${st.limitHit}` : 'Hoàn tất');
  emitActivity(campaign);
}

/** Sinh nội dung comment seeding bằng AI (đọc bài đầu tiên của campaign nguồn), lưu vào campaign. */
async function generateSeedComments(id, count) {
  const c = store.get('campaigns', id);
  if (!c || c.type !== 'seeding') return { ok: false, error: 'Không tìm thấy campaign seeding.' };
  const n = Math.min(20, Math.max(1, parseInt(count, 10) || 5)); // mặc định 5, tối đa 20
  // lấy nội dung 1 bài mẫu từ campaign nguồn để AI đọc & viết comment
  const targets = seedTargets(c.sourceCampaignId);
  let sample = targets.find(t => (t.content || '').trim());
  if (!sample) { const src = store.get('campaigns', c.sourceCampaignId); const p = src && store.get('posts', src.postId); sample = { content: p ? (p.content || '') : '' }; }
  updateCampaign(id, { status: 'generating' });
  logger.info(`Đang tạo ${n} comment seeding bằng AI cho "${c.name}"...`);
  try {
    const res = await spinner.generateComments(store.getSettings(), (sample && sample.content) || '', n, (m) => logger.info(m));
    updateCampaign(id, { status: 'generated', comments: res.comments, commentMode: 'ai', genMethod: res.method });
    logger.success(`Đã tạo ${res.comments.length} comment seeding (${res.method}).`);
    return { ok: true, method: res.method, comments: res.comments };
  } catch (e) {
    updateCampaign(id, { status: 'error' });
    logger.error('Tạo comment seeding lỗi: ' + (e && e.message ? e.message : String(e)));
    return { ok: false, error: e && e.message };
  }
}

/** Thực thi 1 lịch theo id. */
async function executeSchedule(scheduleId) {
  const sch = store.get('schedules', scheduleId);
  if (!sch) return;
  store.update('schedules', scheduleId, { lastRun: new Date().toISOString() });
  if (sch.campaignId) {
    await runStoredCampaign(sch.campaignId);
  } else {
    const accountIds = (sch.accountIds && sch.accountIds.length) ? sch.accountIds : (sch.accountId ? [sch.accountId] : []);
    await runCampaign({ accountIds, groupIds: sch.groupIds, postId: sch.postId, variations: sch.variations, spin: sch.spin, scheduleId });
  }
  const job = scheduler.jobs.get(scheduleId);
  if (job) {
    const next = job.nextInvocation();
    store.update('schedules', scheduleId, { nextRun: next ? next.toISOString() : null });
    if (sch.campaignId) store.update('campaigns', sch.campaignId, { nextRun: next ? next.toISOString() : null });
  }
}

// ------------------------- IPC HANDLERS -------------------------
// "Thời điểm cập nhật gần nhất" (ISO). Bản đã cài: đọc build-info.json (ghi lúc đóng gói).
// Chạy dev: lấy mtime MỚI NHẤT trong mã nguồn => phản ánh lần sửa code gần nhất. Cache 1 lần.
let _updatedAtCache = null;
function appUpdatedAt() {
  if (_updatedAtCache) return _updatedAtCache;
  const infos = [
    path.join(__dirname, 'build-info.json'),
    app.isPackaged ? path.join(process.resourcesPath, 'build-info.json') : null
  ].filter(Boolean);
  for (const f of infos) {
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (j && j.builtAt) return (_updatedAtCache = j.builtAt); } catch (_) {}
  }
  let newest = 0;
  const bump = (p) => { try { const m = fs.statSync(p).mtimeMs; if (m > newest) newest = m; } catch (_) {} };
  const walk = (dir) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!/^(node_modules|\.git|ms-playwright|dist)$/.test(e.name)) walk(p); }
      else bump(p);
    }
  };
  bump(path.join(__dirname, 'main.js'));
  bump(path.join(__dirname, 'preload.js'));
  walk(path.join(__dirname, 'src'));
  walk(path.join(__dirname, 'renderer'));
  _updatedAtCache = newest ? new Date(newest).toISOString() : new Date().toISOString();
  return _updatedAtCache;
}

function registerIpc() {
  // Phiên bản = thời điểm cập nhật gần nhất (renderer định dạng Y-m-d H:i:s)
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), updatedAt: appUpdatedAt() }));

  // Danh mục chung
  ipcMain.handle('data:all', () => ({
    accounts: store.list('accounts'),
    groups: store.list('groups'),
    posts: store.list('posts'),
    campaigns: store.list('campaigns'),
    seedComments: store.list('seedComments'),
    schedules: store.list('schedules'),
    logs: store.list('logs'),
    history: store.list('history'),
    session: store.getSession(),
    settings: store.getSettings()
  }));
  // Bỏ qua/ẩn snapshot phiên trước (khi user không muốn tiếp tục)
  ipcMain.handle('session:dismiss', () => { store.clearSession(); return true; });

  // --- Accounts ---
  ipcMain.handle('account:add', (_e, { name, note, proxy }) => {
    return store.add('accounts', { id: Store.id('acc'), name, note: note || '', proxy: (proxy || '').trim(), createdAt: new Date().toISOString(), loggedIn: false });
  });
  ipcMain.handle('account:update', (_e, { id, patch }) => {
    const p = { name: patch.name, note: patch.note || '' };
    if (patch.proxy !== undefined) p.proxy = (patch.proxy || '').trim();
    return store.update('accounts', id, p);
  });
  ipcMain.handle('account:remove', (_e, id) => {
    browserManager.deleteProfile(id);
    return store.remove('accounts', id);
  });
  // Gán proxy hàng loạt: nhận [{id, proxy}] đã ghép cặp sẵn từ renderer.
  ipcMain.handle('account:assignProxies', (_e, pairs) => {
    let n = 0;
    (Array.isArray(pairs) ? pairs : []).forEach(({ id, proxy }) => {
      if (!id) return;
      if (proxy && !parseProxy(proxy)) return; // bỏ qua proxy sai định dạng
      if (store.update('accounts', id, { proxy: (proxy || '').trim() })) n++;
    });
    return { updated: n };
  });
  // Kiểm tra proxy: mở context của tài khoản (đi qua proxy nếu có) rồi đọc IP công khai.
  ipcMain.handle('account:testProxy', async (_e, id) => {
    const acc = store.get('accounts', id);
    if (!acc) return { ok: false, error: 'Không tìm thấy tài khoản.' };
    if (!parseProxy(acc.proxy)) return { ok: false, error: 'Tài khoản chưa cấu hình proxy hợp lệ (ip:port:username:password).' };
    const wasOpen = browserManager._open.has(id);
    try {
      const context = await browserManager.launch(id, { headless: true });
      const page = await browserManager.getPage(context);
      await page.goto('https://api.ipify.org?format=json', { waitUntil: 'domcontentloaded', timeout: 30000 });
      const body = await page.evaluate(() => document.body.innerText).catch(() => '');
      if (!wasOpen) await browserManager.close(id).catch(() => {});
      let ip = '';
      try { ip = (JSON.parse(body) || {}).ip || ''; } catch (_) { ip = (body || '').trim().slice(0, 60); }
      if (!ip) return { ok: false, error: 'Không đọc được IP (proxy có thể lỗi/timeout).' };
      logger.success(`Proxy OK cho "${acc.name}" — IP: ${ip}`, { accountId: id });
      return { ok: true, ip };
    } catch (e) {
      if (!wasOpen) await browserManager.close(id).catch(() => {});
      const msg = (e && e.message) ? e.message : String(e);
      logger.error(`Kiểm tra proxy "${acc.name}" lỗi: ${msg}`, { accountId: id });
      return { ok: false, error: 'Proxy lỗi: ' + msg };
    }
  });
  ipcMain.handle('account:login', async (_e, id) => {
    logger.info('Mở trình duyệt để đăng nhập. Đăng nhập xong hãy đóng cửa sổ trình duyệt.', { accountId: id });
    await browserManager.login(id);
    const loggedIn = await browserManager.checkLogin(id);
    store.update('accounts', id, { loggedIn });
    logger[loggedIn ? 'success' : 'warn'](loggedIn ? 'Đăng nhập thành công.' : 'Chưa xác nhận được đăng nhập.', { accountId: id });
    return { loggedIn };
  });
  ipcMain.handle('account:check', async (_e, id) => {
    const loggedIn = await browserManager.checkLogin(id);
    store.update('accounts', id, { loggedIn });
    return { loggedIn };
  });
  // Đăng nhập bằng cookie (bỏ qua nhập mật khẩu/captcha).
  ipcMain.handle('account:importCookies', async (_e, { id, cookies }) => {
    const acc = store.get('accounts', id);
    if (!acc) return { ok: false, error: 'Không tìm thấy tài khoản.' };
    const r = await browserManager.importCookies(id, cookies || '');
    if (r.ok) {
      store.update('accounts', id, { loggedIn: r.loggedIn });
      logger[r.loggedIn ? 'success' : 'warn'](
        r.loggedIn
          ? `Nhập cookie thành công cho "${acc.name}" (${r.count} cookie) — đã đăng nhập.`
          : `Đã nạp ${r.count} cookie cho "${acc.name}" nhưng KHÔNG thấy c_user — cookie thiếu/hết hạn.`,
        { accountId: id });
    } else {
      logger.error(`Nhập cookie "${acc.name}" lỗi: ${r.error}`, { accountId: id });
    }
    return r;
  });
  ipcMain.handle('account:fetchGroups', async (_e, id) => {
    const settings = store.getSettings();
    logger.info('Đang lấy danh sách nhóm đã tham gia (mở trình duyệt, vui lòng chờ)...', { accountId: id });
    const res = await browserManager.scrapeJoinedGroups(id, { headless: settings.headless },
      (n, target) => emitToRenderer('fetch:progress', { count: n, target: target || null }));
    if (res.ok) {
      logger.success(`Tìm thấy ${res.groups.length} nhóm đã tham gia.`, { accountId: id });
      if (res.partial) logger.warn(`⚠ Có thể chưa lấy đủ nhóm (${res.reason || 'mạng chậm/gián đoạn'}). Hãy lấy lại — nhóm trùng sẽ tự bỏ qua.`, { accountId: id });
      if (res.unnamed) logger.warn(`⚠ ${res.unnamed} nhóm chưa đọc được tên (sẽ tạm dùng link). Lấy lại để bổ sung tên.`, { accountId: id });
    }
    else if (res.needLogin) logger.warn('Tài khoản chưa đăng nhập — hãy đăng nhập trước.', { accountId: id });
    else logger.error('Không lấy được danh sách nhóm: ' + (res.error || ''), { accountId: id });
    return res;
  });

  // --- Groups ---
  ipcMain.handle('group:add', (_e, { name, url, category }) =>
    store.add('groups', { id: Store.id('grp'), name, url, category: category || '' }));
  ipcMain.handle('group:update', (_e, { id, patch }) => store.update('groups', id, patch));
  ipcMain.handle('group:remove', (_e, id) => store.remove('groups', id));
  ipcMain.handle('group:removeMany', (_e, ids) => {
    (ids || []).forEach(id => store.remove('groups', id));
    return true;
  });
  ipcMain.handle('group:setCategoryMany', (_e, { ids, category }) => {
    (ids || []).forEach(id => store.update('groups', id, { category: category || '' }));
    return true;
  });
  ipcMain.handle('group:addBulk', (_e, { text, category }) => {
    // mỗi dòng: "Tên | URL"  hoặc chỉ "URL"
    const added = [];
    for (const line of String(text || '').split('\n')) {
      const t = line.trim();
      if (!t) continue;
      let name = t, url = t;
      if (t.includes('|')) { const [n, u] = t.split('|'); name = n.trim(); url = u.trim(); }
      if (!/^https?:\/\//i.test(url)) continue;
      added.push(store.add('groups', { id: Store.id('grp'), name, url, category: category || '' }));
    }
    return added;
  });
  ipcMain.handle('group:addSelected', (_e, { groups, category }) => {
    const existing = new Set(store.list('groups').map(g => g.url));
    let added = 0;
    for (const g of groups || []) {
      if (!/^https?:\/\//i.test(g.url || '')) continue;
      if (existing.has(g.url)) continue; // bỏ trùng theo URL
      store.add('groups', { id: Store.id('grp'), name: g.name || g.url, url: g.url, category: category || '' });
      existing.add(g.url); added++;
    }
    return { added };
  });
  ipcMain.handle('group:export', async () => {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Xuất danh sách nhóm',
      defaultPath: 'nhom-autofb.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (res.canceled || !res.filePath) return { ok: false };
    fs.writeFileSync(res.filePath, JSON.stringify(store.list('groups'), null, 2), 'utf-8');
    return { ok: true, path: res.filePath, count: store.list('groups').length };
  });
  ipcMain.handle('group:import', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Nhập danh sách nhóm',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (res.canceled || !res.filePaths.length) return { ok: false };
    let list;
    try { list = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf-8')); }
    catch (e) { return { ok: false, error: 'File không hợp lệ' }; }
    if (!Array.isArray(list)) return { ok: false, error: 'Định dạng không đúng' };
    const existing = new Set(store.list('groups').map(g => g.url));
    let added = 0;
    for (const g of list) {
      if (!g || !/^https?:\/\//i.test(g.url || '')) continue;
      if (existing.has(g.url)) continue; // bỏ trùng theo URL
      store.add('groups', { id: Store.id('grp'), name: g.name || g.url, url: g.url, category: g.category || '' });
      existing.add(g.url); added++;
    }
    return { ok: true, added };
  });

  // --- Posts ---
  ipcMain.handle('post:add', (_e, data) => store.add('posts', {
    id: Store.id('post'), title: data.title || '', content: data.content || '',
    link: data.link || '', media: data.media || [], createdAt: new Date().toISOString()
  }));
  ipcMain.handle('post:update', (_e, { id, patch }) => store.update('posts', id, patch));
  ipcMain.handle('post:remove', (_e, id) => store.remove('posts', id));
  ipcMain.handle('post:pickMedia', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Chọn ảnh/video',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Media', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4', 'mov', 'avi', 'mkv'] }]
    });
    return res.canceled ? [] : res.filePaths;
  });

  // --- Schedules ---
  ipcMain.handle('schedule:add', (_e, data) => {
    const sch = store.add('schedules', {
      id: Store.id('sch'),
      name: data.name || 'Lịch mới',
      accountId: data.accountId,
      postId: data.postId,
      groupIds: data.groupIds || [],
      type: data.type, // 'once' | 'recurring'
      at: data.at || null,
      cron: data.cron || null,
      variations: data.variations || null, // mảng nội dung theo từng nhóm (nếu bật spin)
      enabled: data.enabled !== false,
      lastRun: null,
      nextRun: null,
      createdAt: new Date().toISOString()
    });
    if (sch.enabled) scheduler.register(sch);
    return store.get('schedules', sch.id);
  });
  ipcMain.handle('schedule:update', (_e, { id, patch }) => {
    const sch = store.update('schedules', id, patch);
    scheduler.cancel(id);
    if (sch && sch.enabled) scheduler.register(sch);
    return store.get('schedules', id);
  });
  ipcMain.handle('schedule:remove', (_e, id) => { scheduler.cancel(id); return store.remove('schedules', id); });
  ipcMain.handle('schedule:runNow', async (_e, id) => { executeSchedule(id); return { started: true }; });

  // --- Đăng ngay (không cần tạo lịch) ---
  ipcMain.handle('post:now', async (_e, { accountId, postId, groupIds, variations }) => {
    const account = store.get('accounts', accountId);
    const post = store.get('posts', postId);
    const pairs = (groupIds || []).map((gid, idx) => ({
      g: store.get('groups', gid),
      v: variations ? variations[idx] : null
    })).filter(p => p.g);
    const groups = pairs.map(p => p.g);
    const vars = variations ? pairs.map(p => p.v) : null;
    if (!account || !post || !groups.length) {
      return { ok: false, message: 'Thiếu tài khoản / bài viết / nhóm.' };
    }
    runPosting({ account, post, groups, scheduleId: null, variations: vars }); // chạy nền
    return { started: true };
  });

  // --- Chiến dịch: nhiều tài khoản → nhiều nhóm ---
  ipcMain.handle('campaign:start', (_e, { accountIds, groupIds, postId, variations, spin }) => {
    runCampaign({ accountIds, groupIds, postId, variations, spin, scheduleId: null }); // chạy nền
    return { started: true };
  });
  // Chạy lại các bản ghi lịch sử được chọn (mọi trạng thái)
  ipcMain.handle('campaign:rerunSelected', (_e, ids) => { rerunSelected(ids); return { started: true }; });
  // Điều khiển chiến dịch đang chạy (accountId rỗng = toàn bộ)
  ipcMain.handle('campaign:pause', (_e, accountId) => campaignControl('pause', accountId));
  ipcMain.handle('campaign:resume', (_e, accountId) => campaignControl('resume', accountId));
  ipcMain.handle('campaign:stop', (_e, accountId) => campaignControl('stop', accountId));
  // Chạy TIẾP campaign bị gián đoạn/dừng giữa chừng (chỉ các bài chưa xử lý xong)
  ipcMain.handle('campaign:continue', (_e, id) => {
    if (currentCampaign && currentCampaign.running) return { ok: false, busy: true, error: 'Đang có chiến dịch chạy.' };
    resumeCampaign(id); // chạy nền
    return { ok: true, started: true };
  });
  // Danh sách campaign đang dở dang (để hiện thông báo lúc mở app)
  ipcMain.handle('campaign:interrupted', () => interruptedCampaigns());
  ipcMain.handle('campaign:schedule', (_e, data) => {
    const sch = store.add('schedules', {
      id: Store.id('sch'),
      name: data.name || 'Lịch đăng',
      accountIds: data.accountIds || [],
      postId: data.postId,
      groupIds: data.groupIds || [],
      type: data.type,               // 'once' | 'recurring'
      at: data.at || null,
      cron: data.cron || null,
      variations: data.variations || null,
      spin: !!data.spin, // tự sinh nội dung AI theo từng nhóm lúc chạy (không review)
      enabled: true, lastRun: null, nextRun: null,
      createdAt: new Date().toISOString()
    });
    scheduler.register(sch);
    return store.get('schedules', sch.id);
  });

  // --- Campaign (chiến dịch đã lưu: list / form) ---
  function campaignFields(data) {
    const base = {
      name: (data.name || '').trim() || 'Campaign chưa đặt tên',
      accountIds: data.accountIds || [],
      schedule: data.schedule || { mode: 'now', type: 'once', at: null, cron: null, name: '' }
    };
    if (data.type === 'seeding') {
      return Object.assign(base, {
        type: 'seeding',
        sourceCampaignId: data.sourceCampaignId || null,
        reactions: Array.isArray(data.reactions) && data.reactions.length ? data.reactions : ['like'],
        doReact: data.doReact !== false,
        doComment: !!data.doComment,
        commentMode: data.commentMode === 'ai' ? 'ai' : 'list',
        comments: Array.isArray(data.comments) ? data.comments.filter(t => (t || '').trim()) : []
      });
    }
    return Object.assign(base, {
      type: 'post',
      groupIds: data.groupIds || [],
      postId: data.postId || null,
      aiMode: !!data.aiMode
    });
  }
  // Tạo mới hoặc cập nhật campaign. Khi đổi bài/nhóm/aiMode => xoá nội dung đã gen (không còn khớp).
  ipcMain.handle('campaign:save', (_e, data) => {
    const fields = campaignFields(data);
    const scheduled = (fields.schedule || {}).mode === 'schedule';
    let c;
    if (data.id) {
      const prev = store.get('campaigns', data.id);
      if (!prev) return null;
      const patch = Object.assign({}, fields, { updatedAt: new Date().toISOString() });
      if (fields.type === 'seeding') {
        // Chế độ AI mà form chưa gửi comment (chưa gen) => giữ lại comment đã gen trước đó
        if (fields.commentMode === 'ai' && (!fields.comments || !fields.comments.length) && prev.comments && prev.comments.length) patch.comments = prev.comments;
        const hasComments = (patch.comments && patch.comments.length);
        patch.status = scheduled ? 'scheduled' : ((fields.commentMode === 'ai' && !hasComments) ? 'pending' : (hasComments || !fields.doComment ? 'generated' : 'pending'));
      } else {
        const changed = prev.postId !== fields.postId || prev.aiMode !== fields.aiMode ||
          JSON.stringify(prev.groupIds) !== JSON.stringify(fields.groupIds);
        const keepGen = !changed && prev.variations && prev.variations.length;
        if (keepGen) patch.status = scheduled ? 'scheduled' : 'generated';
        else { patch.variations = null; patch.status = scheduled ? 'scheduled' : 'pending'; }
      }
      c = store.update('campaigns', data.id, patch);
    } else {
      c = store.add('campaigns', Object.assign({
        id: Store.id('camp'), status: scheduled ? 'scheduled' : 'pending', variations: null, genMethod: '',
        scheduleId: null, stats: null, lastRun: null, nextRun: null,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
      }, fields));
    }
    syncCampaignSchedule(c);
    const saved = store.get('campaigns', c.id);
    emitToRenderer('campaign:changed', saved);
    return saved;
  });
  ipcMain.handle('campaign:remove', (_e, id) => {
    const c = store.get('campaigns', id);
    if (c && c.scheduleId) { scheduler.cancel(c.scheduleId); store.remove('schedules', c.scheduleId); }
    return store.remove('campaigns', id);
  });
  ipcMain.handle('campaign:duplicate', (_e, id) => {
    const c = store.get('campaigns', id);
    if (!c) return null;
    const copy = store.add('campaigns', Object.assign({}, c, {
      id: Store.id('camp'), name: (c.name || 'Campaign') + ' (bản sao)',
      status: 'pending', variations: null, scheduleId: null, stats: null,
      lastRun: null, nextRun: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    }));
    syncCampaignSchedule(copy);
    return store.get('campaigns', copy.id);
  });
  // Chạy 1 campaign đã lưu (đăng ngay). Trả busy nếu đang có chiến dịch chạy.
  ipcMain.handle('campaign:run', (_e, id) => {
    const c = store.get('campaigns', id);
    if (!c) return { ok: false, error: 'Không tìm thấy campaign.' };
    if (currentCampaign && currentCampaign.running) return { ok: false, busy: true, error: 'Đang có chiến dịch chạy — hãy đợi hoặc dừng trước.' };
    runStoredCampaign(id); // chạy nền
    return { ok: true, started: true };
  });
  // Sinh nội dung AI trước cho campaign (không đăng)
  ipcMain.handle('campaign:generate', (_e, id) => { generateCampaignContent(id); return { started: true }; });
  // Seeding: sinh N câu comment bằng AI (đọc bài campaign nguồn) rồi lưu vào campaign
  ipcMain.handle('campaign:generateSeedComments', async (_e, { id, count }) => generateSeedComments(id, count));
  // Seeding: cập nhật danh sách comment của campaign (sau khi user sửa)
  ipcMain.handle('campaign:updateSeedComments', (_e, { id, comments }) => {
    const c = store.get('campaigns', id);
    if (!c) return null;
    return updateCampaign(id, { comments: Array.isArray(comments) ? comments.filter(t => (t || '').trim()) : [] });
  });

  // --- Kho câu comment seeding (thêm/sửa/xoá) ---
  ipcMain.handle('seedComment:add', (_e, text) => {
    const t = (text || '').trim();
    if (!t) return null;
    return store.add('seedComments', { id: Store.id('sc'), text: t });
  });
  ipcMain.handle('seedComment:update', (_e, { id, text }) => store.update('seedComments', id, { text: (text || '').trim() }));
  ipcMain.handle('seedComment:remove', (_e, id) => store.remove('seedComments', id));
  ipcMain.handle('seedComment:addBulk', (_e, text) => {
    const lines = String(text || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
    lines.forEach(t => store.add('seedComments', { id: Store.id('sc'), text: t }));
    return { added: lines.length };
  });
  // Sửa nội dung đã gen của campaign (mảng {groupId, content})
  ipcMain.handle('campaign:updateContent', (_e, { id, variations }) => {
    const c = store.get('campaigns', id);
    if (!c) return null;
    const merged = (c.variations || []).map(v => {
      const nv = (variations || []).find(x => x.groupId === v.groupId);
      return nv ? Object.assign({}, v, { content: nv.content }) : v;
    });
    return updateCampaign(id, { variations: merged });
  });

  // --- Sinh biến thể nội dung (AI / offline) ---
  ipcMain.handle('spin:generate', async (_e, { content, count }) => {
    if (!content || !count) return { ok: false, error: 'Thiếu nội dung hoặc số lượng.' };
    try {
      const res = await spinner.generate(store.getSettings(), content, count, (m) => logger.info(m));
      logger.info(`Đã tạo ${res.variations.length} biến thể nội dung (${res.method}).`);
      return { ok: true, method: res.method, variations: res.variations };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });

  // --- Settings ---
  ipcMain.handle('settings:save', (_e, patch) => {
    const s = store.setSettings(patch);
    if (currentCampaign && currentCampaign.running) {
      logger.info('⚙️ Đã cập nhật cài đặt — áp dụng cho các bài CHƯA đăng của chiến dịch đang chạy.');
    }
    return s;
  });

  // --- History ---
  ipcMain.handle('history:clear', () => { store.clearHistory(); return true; });
  ipcMain.handle('history:export', async (_e, rows) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Xuất lịch sử đăng bài',
      defaultPath: 'lich-su-dang-bai.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    });
    if (res.canceled || !res.filePath) return { ok: false };
    const cols = ['Giờ đăng', 'Tiêu đề', 'Nội dung', 'Tài khoản', 'Nhóm', 'Link bài đăng', 'Trạng thái', 'Ghi chú lỗi'];
    const STATUS = { pending: 'Chờ xử lý', processing: 'Đang xử lý', success: 'Thành công', failed: 'Lỗi', ok: 'Thành công', fail: 'Lỗi' };
    const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""').replace(/\r?\n/g, ' ') + '"';
    const lines = [cols.map(q).join(',')];
    for (const r of (rows || [])) {
      lines.push([r.time, r.postTitle, r.content, r.accountName, r.groupName, r.postUrl, STATUS[r.status] || r.status || '', r.error || ''].map(q).join(','));
    }
    fs.writeFileSync(res.filePath, '﻿' + lines.join('\r\n'), 'utf-8'); // BOM cho Excel
    return { ok: true, path: res.filePath, count: (rows || []).length };
  });
  ipcMain.handle('open:external', (_e, url) => { if (url) shell.openExternal(url); return true; });
  ipcMain.handle('open:file', async (_e, p) => {
    if (!p) return { ok: false, error: 'Không có đường dẫn' };
    const err = await shell.openPath(p); // '' nếu OK, chuỗi lỗi nếu file không tồn tại
    return { ok: !err, error: err || '' };
  });

  // --- Logs ---
  ipcMain.handle('logs:clear', () => { store.clearLogs(); return true; });
  ipcMain.handle('log:write', (_e, { level, message }) => {
    const fn = ['info', 'success', 'warn', 'error'].includes(level) ? level : 'info';
    logger[fn](message);
    return true;
  });
}

/**
 * Khi khởi động: hoà giải bản ghi 'processing' mồ côi (app tắt giữa lúc đang đăng) => đưa về
 * 'pending' để có thể đăng tiếp; đánh dấu snapshot phiên trước là 'interrupted' nếu chưa kết thúc.
 */
function reconcileOnStartup() {
  // ⚠️ KHÔNG đụng vào status của history: trạng thái từng bài (kể cả `processing` và `step`
  // đang dở) phải được GIỮ NGUYÊN đúng thời điểm gián đoạn. "Chạy tiếp" sẽ xử lý tiếp từ đó.
  const orphans = store.list('history').filter(h => h.status === 'processing');
  if (orphans.length) {
    logger.warn(`Có ${orphans.length} bài đang đăng dở khi tắt app — giữ nguyên trạng thái, bấm "Chạy tiếp" để xử lý tiếp.`);
  }
  // Campaign kẹt ở 'processing' khi tắt app => 'interrupted' (chạy tiếp được), 'generating' => 'pending'.
  store.list('campaigns').forEach(c => {
    const patch = {};
    if (c.status === 'processing') { patch.status = 'interrupted'; patch.interruptedAt = new Date().toISOString(); }
    else if (c.status === 'generating') patch.status = 'pending';
    // Tính lại thống kê từ history cho các campaign chạy theo runId (nguồn sự thật nằm ở history,
    // `stats` chỉ là bản đệm để UI khỏi phải tự cộng). Campaign cũ (chưa có runId) giữ nguyên stats.
    if (c.runId) patch.stats = campaignStats(c.id, c.runId);
    if (Object.keys(patch).length) store.update('campaigns', c.id, patch);
  });
  const sess = store.getSession();
  if (sess && sess.active) {
    const accounts = (sess.accounts || []).map(a =>
      Object.assign({}, a, a.status === 'done'
        ? { step: 'Hoàn tất' }
        : { status: 'interrupted', step: 'Gián đoạn (tắt app)' }));
    store.saveSession(Object.assign({}, sess, { active: false, status: 'interrupted', accounts }));
    logger.info('Phát hiện chiến dịch bị gián đoạn ở lần chạy trước.');
  }
}

app.whenReady().then(() => {
  const dataDir = path.join(app.getPath('userData'), 'store');
  store = new Store(dataDir);
  logger = new Logger(store, (entry) => emitToRenderer('log:new', entry));
  browserManager = new BrowserManager(dataDir, () => store.getSettings(), (id) => store.get('accounts', id));
  poster = new Poster(browserManager, logger, dataDir);
  scheduler = new Scheduler(store, executeSchedule, logger);

  reconcileOnStartup();
  registerIpc();
  createWindow();
  scheduler.reloadAll();
  logger.info('AutoFB đã khởi động.');

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', async () => {
  await browserManager.closeAll().catch(() => {});
  if (process.platform !== 'darwin') app.quit();
});
