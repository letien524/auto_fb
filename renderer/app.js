'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let state = { accounts: [], groups: [], posts: [], seedComments: [], schedules: [], logs: [], history: [], session: null, settings: {} };
let fullLogOpen = false;

// Trạng thái form campaign đang tạo/sửa (các popup chọn tài khoản/nhóm/bài/lịch cùng đọc-ghi ở đây)
const wiz = {
  editingId: null,          // id campaign đang sửa (null = tạo mới)
  name: '',
  accountIds: new Set(),
  groupIds: new Set(),
  postId: null,
  aiMode: false,            // cờ AI ở cấp campaign
  schedule: { mode: 'now', type: 'once', at: null, cron: null, name: '' }
};

// Các loại cảm xúc (khớp value các checkbox .sf-react trong HTML)
const ALL_REACTIONS = ['like', 'love', 'care', 'haha', 'wow', 'sad', 'angry'];

// Trạng thái form campaign SEEDING (react + comment bài đã đăng)
const seed = {
  editingId: null,
  name: '',
  sourceCampaignId: null,
  accountIds: new Set(),        // dùng chung popup chọn tài khoản với wiz? -> KHÔNG, để riêng
  reactEnabled: true,
  reactions: new Set(ALL_REACTIONS), // bật "Thả cảm xúc" => mặc định chọn HẾT các loại
  commentEnabled: true,
  commentMode: 'list',          // 'list' | 'ai'
  listSelected: new Set(),      // id câu comment trong kho được chọn
  aiComments: [],               // câu comment AI đã tạo (editable)
  schedule: { mode: 'now', type: 'once', at: null, cron: null, name: '' }
};

// ---------- Tabs & subtabs ----------
$$('.tab').forEach(t => t.addEventListener('click', () => {
  $$('.tab').forEach(x => x.classList.toggle('active', x === t));
  $$('.panel').forEach(p => p.classList.remove('active'));
  $('#tab-' + t.dataset.tab).classList.add('active');
  if (t.dataset.tab === 'history') renderHistory(); // đồng bộ bản ghi realtime khi mở tab
}));
$$('.subtab').forEach(t => t.addEventListener('click', () => {
  $$('.subtab').forEach(x => x.classList.toggle('active', x === t));
  $$('.subpanel').forEach(p => p.classList.remove('active'));
  $('#sub-' + t.dataset.sub).classList.add('active');
}));

// ---------- Modal helpers (a11y: Esc, click nền, focus-trap, trả focus) ----------
let _modalStack = [];
let _modalLastFocus = null;
function _modalFocusables(m) {
  return Array.from(m.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'))
    .filter(el => el.offsetParent !== null);
}
function openModal(id) {
  const m = document.getElementById(id);
  if (!m) return;
  if (!_modalStack.length) _modalLastFocus = document.activeElement;
  const box = m.querySelector('.modal-box');
  if (box && !box.hasAttribute('role')) { box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); }
  m.classList.remove('hidden');
  _modalStack.push(id);
  const f = _modalFocusables(m);
  const first = f.find(el => el.matches('input, textarea, select')) || f[0];
  if (first) setTimeout(() => { try { first.focus(); } catch (_) {} }, 30);
}
// Callback chạy 1 lần sau khi modal đóng (bằng nút, Esc hay bấm nền tối) — dùng để quay lại popup trước.
const _modalOnClose = {};
function onModalClose(id, fn) { _modalOnClose[id] = fn; }
function closeModal(id) {
  const m = document.getElementById(id);
  if (!m) return;
  m.classList.add('hidden');
  _modalStack = _modalStack.filter(x => x !== id);
  if (!_modalStack.length && _modalLastFocus && document.body.contains(_modalLastFocus)) {
    try { _modalLastFocus.focus(); } catch (_) {}
    _modalLastFocus = null;
  }
  const cb = _modalOnClose[id];
  if (cb) { delete _modalOnClose[id]; cb(); }
}
// đóng khi bấm nút có [data-close]
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-close]');
  if (c) { const m = c.closest('.modal'); if (m) closeModal(m.id); }
});
// đóng khi bấm ra nền tối (ngoài hộp)
document.addEventListener('mousedown', (e) => {
  const t = e.target;
  if (t.classList && t.classList.contains('modal') && !t.classList.contains('hidden')) closeModal(t.id);
});
// bàn phím: Esc đóng modal trên cùng; Tab giữ focus trong modal; Enter/Space kích hoạt phần tử bấm được
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && !_modalStack.length &&
      e.target.matches('.wstep, .fa-row, [role="button"][tabindex]')) {
    e.preventDefault(); e.target.click(); return;
  }
  if (!_modalStack.length) return;
  const m = document.getElementById(_modalStack[_modalStack.length - 1]);
  if (!m) return;
  if (e.key === 'Escape') { e.preventDefault(); closeModal(m.id); return; }
  if (e.key === 'Enter' && (e.target.matches('.fa-row, [role="button"][tabindex]'))) { e.preventDefault(); e.target.click(); return; }
  if (e.key === 'Tab') {
    const f = _modalFocusables(m);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});
// gán nhãn cho các nút icon đóng
document.querySelectorAll('.modal-x').forEach(b => { if (!b.getAttribute('aria-label')) b.setAttribute('aria-label', 'Đóng'); });

// Popup thông báo / báo lỗi (lỗi được ghi vào log)
function showAlert(title, msg) { $('#alert-title').textContent = title; $('#alert-msg').textContent = msg; openModal('alert-modal'); }
function showError(msg) { showAlert('⚠️ Lỗi', msg); try { window.api.logMessage('error', msg); } catch (e) {} }
function showInfo(msg) { showAlert('Thông báo', msg); }
$('#alert-ok').addEventListener('click', () => closeModal('alert-modal'));
$('#alert-x').addEventListener('click', () => closeModal('alert-modal'));

// ---------- Category / group filter helpers ----------
function categories() {
  return [...new Set(state.groups.map(g => g.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi'));
}
function fillDatalist() {
  $('#cat-list').innerHTML = categories().map(c => `<option value="${esc(c)}"></option>`).join('');
}
function fillCatSelect(sel, current) {
  if (!sel) return;
  sel.innerHTML = `<option value="">Tất cả danh mục</option>` +
    categories().map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  sel.value = current || '';
}
function matchGroup(g, q, cat) {
  if (cat && (g.category || '') !== cat) return false;
  if (q && !((g.name + ' ' + g.url).toLowerCase().includes(q.toLowerCase()))) return false;
  return true;
}
const countExisting = (set, coll) => [...set].filter(id => state[coll].some(x => x.id === id)).length;

// Dòng thông tin phụ của 1 bài viết: thời gian tạo · media · link đính kèm (nếu có)
function postMeta(p) {
  const parts = [`🕒 ${fmt(p.createdAt)}`];
  const nMedia = (p.media || []).length;
  if (nMedia) parts.push(`🖼 ${nMedia} media`);
  const meta = parts.join(' · ');
  return p.link
    ? `${meta} · 🔗 <span class="post-link">${esc(p.link)}</span>`
    : meta;
}

// Bài viết sắp xếp mới nhất lên đầu
function sortedPosts() {
  return state.posts.slice().sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}
/**
 * Render 1 trang danh sách bài viết để CHỌN (popup "Xem full bài viết" của wizard).
 * opts: { containerId, pagerId, page, perPage, search }
 * Trả về { page, pages, total } (page đã kẹp trong khoảng hợp lệ).
 */
function renderPostPage(opts) {
  const q = (opts.search || '').toLowerCase();
  const all = sortedPosts().filter(p => !q || (p.title + ' ' + p.content).toLowerCase().includes(q));
  const total = all.length;
  const pages = Math.max(1, Math.ceil(total / opts.perPage));
  const page = Math.min(Math.max(1, opts.page), pages);
  const start = (page - 1) * opts.perPage;
  const slice = all.slice(start, start + opts.perPage);

  $('#' + opts.containerId).innerHTML = slice.length ? slice.map((p, i) => {
    const sel = wiz.postId === p.id;
    return `<div class="post-card ${sel ? 'selected' : ''}" data-pick="${p.id}" role="button" tabindex="0" aria-pressed="${sel}">
      <div class="post-card-main">
        <div class="post-card-title">#${start + i + 1} · ${esc(p.title || '(không tên)')}</div>
        <div class="post-card-content">${esc(p.content || '') || '(không có nội dung)'}</div>
        <div class="post-card-meta" style="margin-top:6px">${postMeta(p)}</div>
      </div>
      <div class="post-card-side">
        <button class="mini" data-edit-pick="${p.id}" title="Sửa bài viết">✏ Sửa</button>
        <div class="pick-check">✓</div>
      </div>
    </div>`;
  }).join('') : '<p class="empty">Không có bài viết khớp.</p>';

  if (opts.pagerId) {
    $('#' + opts.pagerId).innerHTML = total ? `
      <button data-pg="prev" ${page <= 1 ? 'disabled' : ''}>‹ Trước</button>
      <span>Trang ${page}/${pages} · Tổng ${total} bài</span>
      <button data-pg="next" ${page >= pages ? 'disabled' : ''}>Sau ›</button>` : '';
  }
  return { page, pages, total };
}

// ================= CAMPAIGN FORM (popup tạo/sửa) =================
// Bấm (hoặc Enter/Space) vào 1 hàng của form để mở popup chọn tương ứng.
$$('#modal-campaign .cf-row').forEach(row => {
  row.addEventListener('click', () => {
    const w = row.dataset.open;
    if (w === 'accounts') openAccountsModal();
    else if (w === 'groups') openGroupsModal();
    else if (w === 'posts') openPostsModal();
    else if (w === 'schedule') openScheduleModal();
  });
  row.addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); row.click(); } }); // Enter đã do handler modal chung xử lý
});
$('#cf-name').addEventListener('input', (e) => { wiz.name = e.target.value; });
$('#cf-ai').addEventListener('change', (e) => { wiz.aiMode = e.target.checked; });

// Form đang mở (post = wiz | seeding = seed) — popup chọn tài khoản/lịch dùng chung đọc-ghi ở đây.
let activeForm = wiz;
function updateActiveForm() { if (activeForm === seed) updateSeedForm(); else updateWizard(); }

// Cập nhật các dòng tóm tắt trong form (giữ tên updateWizard vì nhiều popup gọi tới).
function updateWizard() {
  const selAcc = [...wiz.accountIds].map(id => state.accounts.find(a => a.id === id)).filter(Boolean);
  const accN = selAcc.length;
  const needAuth = accN > 0 && !selAcc.every(a => a.loggedIn);
  const grpN = countExisting(wiz.groupIds, 'groups');
  const post = state.posts.find(p => p.id === wiz.postId);
  const sc = wiz.schedule;

  const sa = $('#sum-accounts'); if (sa) sa.textContent = accN ? `Đã chọn ${accN} tài khoản${needAuth ? ' · ⚠ cần đăng nhập' : ''}` : 'Chưa chọn';
  const sg = $('#sum-groups'); if (sg) sg.textContent = grpN ? `Đã chọn ${grpN} nhóm` : 'Chưa chọn';
  const sp = $('#sum-post'); if (sp) sp.textContent = post ? (post.title || '(không tên)') : 'Chưa chọn';
  const ss = $('#sum-schedule'); if (ss) ss.textContent = sc.mode === 'now'
    ? '⚡ Đăng ngay'
    : (sc.type === 'once' ? `🗓 1 lần • ${fmt(sc.at)}` : `🗓 Lặp • ${cronText(sc.cron)}`);
}

// ---- Bước 1: tài khoản ----
function renderMac() {
  const q = ($('#mac-search').value || '').toLowerCase();
  const rows = state.accounts.filter(a => !q || a.name.toLowerCase().includes(q));
  $('#mac-list').innerHTML = rows.length ? rows.map(a =>
    `<div class="pick-row">
       <label><input type="checkbox" class="mac" value="${a.id}" ${activeForm.accountIds.has(a.id) ? 'checked' : ''}/> ${esc(a.name)} <span class="badge ${a.loggedIn ? 'on' : 'off'}">${a.loggedIn ? 'đã đăng nhập' : 'chưa đăng nhập'}</span>${usageBadge(a.id)}</label>
       ${a.loggedIn ? '' : `<button class="mini mac-login" data-login="${a.id}">Đăng nhập</button>`}
     </div>`).join('')
    : '<span class="hint">Chưa có tài khoản. Thêm ở ô trên.</span>';
  $('#mac-count').textContent = `Đã chọn ${countExisting(activeForm.accountIds, 'accounts')}`;
}
function openAccountsModal() { $('#mac-search').value = ''; renderMac(); openModal('modal-accounts'); }
$('#mac-search').addEventListener('input', renderMac);
$('#mac-list').addEventListener('change', (e) => {
  if (e.target.classList.contains('mac')) {
    if (e.target.checked) activeForm.accountIds.add(e.target.value); else activeForm.accountIds.delete(e.target.value);
    $('#mac-count').textContent = `Đã chọn ${countExisting(activeForm.accountIds, 'accounts')}`;
    updateActiveForm();
  }
});
$('#mac-list').addEventListener('click', async (e) => {
  const b = e.target.closest('.mac-login');
  if (!b) return;
  e.preventDefault();
  b.textContent = 'Đang mở...'; b.disabled = true;
  await window.api.loginAccount(b.dataset.login);
  await refresh(); renderMac();
});
$('#mac-add').addEventListener('click', async () => {
  const name = $('#mac-name').value.trim();
  if (!name) return showError('Nhập tên tài khoản');
  await window.api.addAccount({ name });
  $('#mac-name').value = '';
  await refresh(); renderMac();
});

// ---- Bước 2: nhóm ----
const mgrFilter = { q: '', cat: '' };
function renderMgr() {
  fillCatSelect($('#mgr-filter-cat'), mgrFilter.cat);
  const rows = state.groups.filter(g => matchGroup(g, mgrFilter.q, mgrFilter.cat));
  $('#mgr-list').innerHTML = rows.length ? rows.map(g =>
    `<label><input type="checkbox" class="mgr" value="${g.id}" ${wiz.groupIds.has(g.id) ? 'checked' : ''}/> ${esc(g.name)}${g.category ? ` <span class="cat-tag">${esc(g.category)}</span>` : ''}</label>`).join('')
    : '<span class="hint">Không có nhóm khớp. Thêm ở trên hoặc bấm “Lấy nhóm đã tham gia”.</span>';
  $('#mgr-count').textContent = `Đã chọn ${countExisting(wiz.groupIds, 'groups')}`;
}
function openGroupsModal() {
  mgrFilter.q = ''; mgrFilter.cat = ''; $('#mgr-search').value = '';
  renderMgr(); openModal('modal-groups');
}
$('#mgr-search').addEventListener('input', (e) => { mgrFilter.q = e.target.value; renderMgr(); });
$('#mgr-filter-cat').addEventListener('change', (e) => { mgrFilter.cat = e.target.value; renderMgr(); });
$('#mgr-list').addEventListener('change', (e) => {
  if (e.target.classList.contains('mgr')) {
    if (e.target.checked) wiz.groupIds.add(e.target.value); else wiz.groupIds.delete(e.target.value);
    $('#mgr-count').textContent = `Đã chọn ${countExisting(wiz.groupIds, 'groups')}`;
    updateWizard();
  }
});
$('#mgr-all').addEventListener('click', () => {
  state.groups.filter(g => matchGroup(g, mgrFilter.q, mgrFilter.cat)).forEach(g => wiz.groupIds.add(g.id));
  renderMgr(); updateWizard();
});
$('#mgr-none').addEventListener('click', () => {
  state.groups.filter(g => matchGroup(g, mgrFilter.q, mgrFilter.cat)).forEach(g => wiz.groupIds.delete(g.id));
  renderMgr(); updateWizard();
});
let fetchFromGroups = false; // đánh dấu import được mở từ luồng popup chọn nhóm

// Nút "Thêm nhóm": mở popup form thêm nhóm
$('#mgr-add-open').addEventListener('click', () => {
  $('#ag-name').value = ''; $('#ag-url').value = ''; $('#ag-cat').value = '';
  closeModal('modal-groups'); openModal('modal-addgroup');
});
function backToGroups() { closeModal('modal-addgroup'); openModal('modal-groups'); renderMgr(); }
$('#ag-cancel').addEventListener('click', backToGroups);
$('#ag-x').addEventListener('click', backToGroups);
$('#ag-save').addEventListener('click', async () => {
  const url = $('#ag-url').value.trim();
  if (!/^https?:\/\//i.test(url)) return showError('URL nhóm không hợp lệ (phải bắt đầu bằng http).');
  const name = $('#ag-name').value.trim();
  await window.api.addGroup({ name: name || url, url, category: $('#ag-cat').value.trim() });
  await refresh();
  backToGroups();
});

// Nút "Lấy nhóm theo tài khoản": mở popup chọn 1 tài khoản đã đăng nhập
let faSel = null;
function renderFaList() {
  const logged = state.accounts.filter(a => a.loggedIn);
  faSel = logged.some(a => a.id === faSel) ? faSel : null;
  $('#fa-list').innerHTML = logged.length ? logged.map(a => {
    const on = faSel === a.id;
    return `<label class="fa-row${on ? ' selected' : ''}">
      <input type="radio" name="fa" class="fa" value="${a.id}" ${on ? 'checked' : ''}/>
      <span class="fa-ic">${on ? '✅' : '👤'}</span>
      <span class="fa-name">${esc(a.name)}</span>
      ${on ? '<span class="fa-mark">Đang chọn</span>' : ''}
    </label>`;
  }).join('')
    : '<span class="hint">Chưa có tài khoản nào đã đăng nhập. Vào Cài đặt → Tài khoản để đăng nhập.</span>';
}
$('#mgr-fetch-open').addEventListener('click', () => {
  faSel = null; renderFaList();
  closeModal('modal-groups'); openModal('modal-fetchacc');
});
$('#fa-list').addEventListener('change', (e) => { if (e.target.classList.contains('fa')) { faSel = e.target.value; renderFaList(); } });
function backFromFa() { closeModal('modal-fetchacc'); openModal('modal-groups'); renderMgr(); }
$('#fa-cancel').addEventListener('click', backFromFa);
$('#fa-x').addEventListener('click', backFromFa);
$('#fa-go').addEventListener('click', async () => {
  if (!faSel) return showError('Chọn 1 tài khoản để lấy nhóm.');
  const btn = $('#fa-go'); btn.disabled = true; const orig = btn.textContent; btn.textContent = 'Đang lấy...'; fetchingBtn = btn;
  const res = await window.api.fetchAccountGroups(faSel);
  fetchingBtn = null; btn.disabled = false; btn.textContent = orig;
  if (res && res.ok) {
    if (res.groups.length) { fetchFromGroups = true; closeModal('modal-fetchacc'); openImportModal(res.groups); warnPartialFetch(res); }
    else { showInfo('Không tìm thấy nhóm nào cho tài khoản này.'); }
  } else if (res && res.needLogin) showError('Tài khoản chưa đăng nhập.');
  else showError('Lỗi khi lấy nhóm: ' + ((res && res.error) || ''));
});
// Cảnh báo khi quét nhóm có thể chưa đủ/thiếu tên — để user chủ động lấy lại (trùng tự bỏ qua).
function warnPartialFetch(res) {
  if (!res) return;
  const msgs = [];
  if (res.partial) msgs.push(`Có thể chưa lấy đủ nhóm (${res.reason || 'mạng chậm/bị gián đoạn'}).`);
  if (res.unnamed) msgs.push(`${res.unnamed} nhóm chưa đọc được tên (tạm dùng link).`);
  if (msgs.length) showInfo(`⚠ ${msgs.join(' ')} Bạn nên bấm “Lấy nhóm” lại — nhóm trùng sẽ tự bỏ qua, chỉ bổ sung phần còn thiếu.`);
}

// ---- Bước 3: bài viết ----
function renderMp() {
  const q = ($('#mp-search').value || '').toLowerCase();
  const rows = sortedPosts().filter(p => !q || (p.title + ' ' + p.content).toLowerCase().includes(q)).slice(0, 5); // 5 mới nhất
  $('#mp-list').innerHTML = rows.length ? rows.map(p => `
    <div class="post-card ${wiz.postId === p.id ? 'selected' : ''}" data-pick="${p.id}" role="button" tabindex="0" aria-pressed="${wiz.postId === p.id}">
      <div class="post-card-main">
        <div class="post-card-title">${esc(p.title || '(không tên)')}</div>
        <div class="post-card-content">${esc(p.content || '') || '(không có nội dung)'}</div>
        <div class="post-card-meta">${postMeta(p)}</div>
      </div>
      <div class="post-card-side">
        <button class="mini" data-edit-pick="${p.id}" title="Sửa bài viết">✏ Sửa</button>
        <div class="pick-check">✓</div>
      </div>
    </div>`).join('')
    : '<span class="hint">Chưa có bài viết. Bấm “＋ Thêm bài viết”.</span>';
  const selPost = state.posts.find(p => p.id === wiz.postId);
  $('#mp-selected').textContent = selPost ? `Đang chọn: ${selPost.title || '(không tên)'}` : `Hiển thị 5 bài mới nhất`;
}
function openPostsModal() { $('#mp-search').value = ''; renderMp(); openModal('modal-posts'); }
// Mở editor bài viết từ popup chọn bài; đóng editor (kể cả Esc) thì quay lại đúng popup vừa rời.
function editFromPicker(id, fromModal, back) {
  closeModal(fromModal);
  openPostEditor(id, back);
}
$('#mp-search').addEventListener('input', renderMp);
$('#mp-list').addEventListener('click', (e) => {
  const ed = e.target.closest('[data-edit-pick]');
  if (ed) { editFromPicker(ed.dataset.editPick, 'modal-posts', backToPicker); return; }
  const c = e.target.closest('[data-pick]');
  if (c) { wiz.postId = c.dataset.pick; renderMp(); updateWizard(); }
});

// Xem full bài viết (phân trang) từ popup chọn bài
let fullPage = 1, fullSearch = '';
function renderFullPosts() {
  const r = renderPostPage({ containerId: 'pf-list', pagerId: 'pf-pager', page: fullPage, perPage: 10, search: fullSearch, mode: 'select' });
  fullPage = r.page;
}
$('#mp-full').addEventListener('click', () => {
  fullPage = 1; fullSearch = ''; $('#pf-search').value = '';
  closeModal('modal-posts'); openModal('modal-postsfull'); renderFullPosts();
});
$('#pf-search').addEventListener('input', (e) => { fullSearch = e.target.value; fullPage = 1; renderFullPosts(); });
$('#pf-pager').addEventListener('click', (e) => { const b = e.target.closest('[data-pg]'); if (!b) return; fullPage += b.dataset.pg === 'next' ? 1 : -1; renderFullPosts(); });
$('#pf-list').addEventListener('click', (e) => {
  const ed = e.target.closest('[data-edit-pick]');
  if (ed) { editFromPicker(ed.dataset.editPick, 'modal-postsfull', backToFull); return; }
  const c = e.target.closest('[data-pick]');
  if (c) { wiz.postId = c.dataset.pick; renderFullPosts(); updateWizard(); }
});
function backFromFull() { closeModal('modal-postsfull'); openModal('modal-posts'); renderMp(); }
$('#pf-done').addEventListener('click', backFromFull);
$('#pf-x').addEventListener('click', backFromFull);

// Quay lại popup chọn bài / xem full sau khi đóng editor (editor đã tự đóng qua hook onModalClose).
function backToPicker() { openModal('modal-posts'); renderMp(); updateWizard(); }
function backToFull() { openModal('modal-postsfull'); renderFullPosts(); updateWizard(); }

// Nút "Thêm bài viết": ẩn popup chọn bài, mở editor bài viết ở chế độ thêm mới
$('#mp-open-add').addEventListener('click', () => editFromPicker(null, 'modal-posts', backToPicker));

// ---- Bước 4: lịch ----
function openScheduleModal() {
  $('#smode-now').checked = activeForm.schedule.mode === 'now';
  $('#smode-sch').checked = activeForm.schedule.mode === 'schedule';
  $('#ms-config').classList.toggle('hidden', activeForm.schedule.mode !== 'schedule');
  openModal('modal-schedule');
}
$$('input[name="smode"]').forEach(r => r.addEventListener('change', () => {
  $('#ms-config').classList.toggle('hidden', !$('#smode-sch').checked);
}));
$('#ms-type').addEventListener('change', (e) => {
  const rec = e.target.value === 'recurring';
  $('#ms-recurring').classList.toggle('hidden', !rec);
  $('#ms-once').classList.toggle('hidden', rec);
});
$('#ms-done').addEventListener('click', () => {
  const mode = $('#smode-sch').checked ? 'schedule' : 'now';
  const sc = { mode, name: $('#ms-name').value.trim(), type: 'once', at: null, cron: null };
  if (mode === 'schedule') {
    sc.type = $('#ms-type').value;
    if (sc.type === 'once') {
      if (!$('#ms-at').value) return showError('Chọn thời điểm đăng');
      sc.at = new Date($('#ms-at').value).toISOString();
    } else {
      const wd = $$('.ms-wd:checked').map(x => x.value);
      sc.cron = `${+$('#ms-min').value} ${+$('#ms-hour').value} * * ${wd.length ? wd.join(',') : '*'}`;
    }
  }
  activeForm.schedule = sc;
  closeModal('modal-schedule');
  updateActiveForm();
});

// ---- Mở form tạo mới / sửa campaign ----
function openCampaignForm(id) {
  const c = id ? (state.campaigns || []).find(x => x.id === id) : null;
  activeForm = wiz;
  wiz.editingId = c ? c.id : null;
  wiz.name = c ? (c.name || '') : '';
  wiz.accountIds = new Set(c ? (c.accountIds || []) : []);
  wiz.groupIds = new Set(c ? (c.groupIds || []) : []);
  wiz.postId = c ? (c.postId || null) : null;
  wiz.aiMode = c ? !!c.aiMode : false;
  wiz.schedule = c && c.schedule ? Object.assign({ mode: 'now', type: 'once', at: null, cron: null, name: '' }, c.schedule)
    : { mode: 'now', type: 'once', at: null, cron: null, name: '' };
  $('#cf-head').textContent = id ? 'Sửa campaign' : 'Tạo campaign';
  $('#cf-name').value = wiz.name;
  $('#cf-ai').checked = wiz.aiMode;
  updateWizard();
  openModal('modal-campaign');
}
// "New campaign" -> chọn loại (đăng bài / seeding)
$('#camp-new').addEventListener('click', () => openModal('modal-camp-type'));
$('#modal-camp-type').addEventListener('click', (e) => {
  const card = e.target.closest('[data-ctype]');
  if (!card) return;
  closeModal('modal-camp-type');
  if (card.dataset.ctype === 'seeding') openSeedingForm(null);
  else openCampaignForm(null);
});
$('#cf-cancel').addEventListener('click', () => closeModal('modal-campaign'));

// Thu thập + kiểm tra dữ liệu form. Trả về payload hoặc null (kèm báo lỗi).
function collectCampaign() {
  const accountIds = [...wiz.accountIds].filter(id => state.accounts.some(a => a.id === id));
  const groupIds = [...wiz.groupIds].filter(id => state.groups.some(g => g.id === id));
  const post = state.posts.find(p => p.id === wiz.postId);
  if (!accountIds.length) { showError('Chọn ít nhất 1 tài khoản.'); return null; }
  if (!groupIds.length) { showError('Chọn ít nhất 1 nhóm.'); return null; }
  if (!post) { showError('Chọn 1 bài viết.'); return null; }
  return {
    id: wiz.editingId || undefined,
    name: (wiz.name || '').trim() || (post.title || 'Campaign'),
    accountIds, groupIds, postId: post.id, aiMode: wiz.aiMode, schedule: wiz.schedule
  };
}

// Cảnh báo nếu có tài khoản chưa đăng nhập (chỉ khi sắp CHẠY, không chặn khi chỉ Lưu).
function warnNotLogged(accountIds) {
  const n = accountIds.filter(id => { const a = state.accounts.find(x => x.id === id); return a && !a.loggedIn; }).length;
  if (n) { showError(`Có ${n} tài khoản chưa đăng nhập. Hãy đăng nhập (Cài đặt → Tài khoản) trước khi chạy.`); return true; }
  return false;
}

// 💾 Lưu: chỉ lưu, trạng thái pending (hoặc scheduled nếu đặt lịch).
$('#cf-save').addEventListener('click', async () => {
  const data = collectCampaign(); if (!data) return;
  await window.api.saveCampaign(data);
  closeModal('modal-campaign');
  await refresh();
  showInfo(data.schedule.mode === 'schedule' ? '✅ Đã lưu campaign & đặt lịch.' : '✅ Đã lưu campaign (chờ chạy).');
});

// 🚀 Lưu & chạy: lưu rồi đăng ngay (hoặc để lịch tự chạy nếu đặt lịch).
$('#cf-save-start').addEventListener('click', async () => {
  const data = collectCampaign(); if (!data) return;
  if (warnNotLogged(data.accountIds)) return;
  const post = state.posts.find(p => p.id === data.postId);
  if (data.aiMode && !(post.content || '').trim()) return showError('Bài viết không có nội dung để AI tạo biến thể.');
  const saved = await window.api.saveCampaign(data);
  closeModal('modal-campaign');
  await refresh();
  if (data.schedule.mode === 'schedule') { showInfo('✅ Đã lưu & đặt lịch. Giữ app mở để lịch tự chạy đúng giờ.'); return; }
  if (!confirm(`${preRunWarning(data.accountIds, ['post'])}Đăng campaign "${saved.name}" lên ${data.groupIds.length} nhóm bằng ${data.accountIds.length} tài khoản ngay bây giờ?`)) return;
  resetProgress();
  const r = await window.api.runStoredCampaign(saved.id);
  if (r && r.busy) showError(r.error || 'Đang có chiến dịch chạy.');
});

// 📝 Lưu & tạo bài viết: lưu rồi tạo sẵn bài cho từng nhóm (KHÔNG đăng). Cờ AI quyết định
// nội dung: bật => AI sinh mỗi nhóm 1 biến thể; tắt => mỗi nhóm dùng nguyên nội dung bài gốc.
$('#cf-save-make').addEventListener('click', async () => {
  const data = collectCampaign(); if (!data) return;
  const post = state.posts.find(p => p.id === data.postId);
  if (data.aiMode && !(post.content || '').trim()) return showError('Bài viết không có nội dung để AI tạo biến thể.');
  const saved = await window.api.saveCampaign(data);
  closeModal('modal-campaign');
  await window.api.generateCampaign(saved.id);
  await refresh();
  openCampaignDetail(saved.id); // mở chi tiết để xem danh sách bài + trạng thái
  showInfo(data.aiMode
    ? '✨ Đang tạo nội dung AI cho từng nhóm. Theo dõi trạng thái trong màn Chi tiết; xong bấm ▶ để đăng.'
    : '📝 Đã tạo bài cho từng nhóm bằng nội dung bài gốc. Xem/sửa trong màn Chi tiết rồi bấm ▶ để đăng.');
});

// ================= SEEDING FORM (react + comment) =================
// Số bài đã đăng (có link) của 1 campaign nguồn — để hiển thị & validate.
function seedTargetCount(campaignId) {
  const seen = new Set();
  (state.history || []).forEach(h => {
    if (h.campaignId !== campaignId) return;
    if (!(h.status === 'success' || h.status === 'ok')) return;
    const u = h.postUrl || '';
    if (/^https?:\/\//i.test(u) && /\/(posts|permalink|groups)\//i.test(u)) seen.add(u);
  });
  return seen.size;
}
// Các campaign đăng bài có thể làm nguồn seeding
/** Campaign nguồn để seeding: chỉ campaign đăng bài, MỚI NHẤT lên đầu (theo ngày tạo). */
function seedSourceCampaigns() {
  return (state.campaigns || [])
    .filter(c => (c.type || 'post') === 'post')
    .sort((a, b) => campCreated(b) - campCreated(a));
}
function campCreated(c) {
  const t = new Date(c.createdAt || 0).getTime();
  return isNaN(t) ? 0 : t;
}
function updateSeedForm() {
  const accN = countExisting(seed.accountIds, 'accounts');
  const selAcc = [...seed.accountIds].map(id => state.accounts.find(a => a.id === id)).filter(Boolean);
  const needAuth = accN > 0 && !selAcc.every(a => a.loggedIn);
  const sa = $('#sum-accounts-seed'); if (sa) sa.textContent = accN ? `Đã chọn ${accN} tài khoản${needAuth ? ' · ⚠ cần đăng nhập' : ''}` : 'Chưa chọn';
  const sc = seed.schedule;
  const ss = $('#sum-schedule-seed'); if (ss) ss.textContent = sc.mode === 'now' ? '⚡ Chạy ngay'
    : (sc.type === 'once' ? `🗓 1 lần • ${fmt(sc.at)}` : `🗓 Lặp • ${cronText(sc.cron)}`);
  const info = $('#sf-source-info');
  if (info) info.textContent = seed.sourceCampaignId ? `${seedTargetCount(seed.sourceCampaignId)} bài đã đăng có thể seeding` : '';
}
function renderSeedSourceSelect() {
  const opts = seedSourceCampaigns();
  // Kèm ngày tạo vì nhiều campaign hay trùng tên — đây là thứ để phân biệt.
  $('#sf-source').innerHTML = `<option value="">— Chọn campaign nguồn —</option>` +
    opts.map(c => `<option value="${c.id}">${esc(c.name || '(không tên)')} — ${seedTargetCount(c.id)} bài · tạo ${fmtFull(c.createdAt)}</option>`).join('');
  $('#sf-source').value = seed.sourceCampaignId || '';
}
// Kho câu comment (chế độ list)
function renderSeedListPicker() {
  const items = state.seedComments || [];
  $('#sf-list').innerHTML = items.length ? items.map(sc =>
    `<label class="sf-cmt-row"><input type="checkbox" class="sf-cmt" value="${sc.id}" ${seed.listSelected.has(sc.id) ? 'checked' : ''}/> <span>${esc(sc.text)}</span></label>`).join('')
    : '<span class="hint">Kho trống. Vào Cài đặt → Comment seeding để thêm.</span>';
  $('#sf-list-count').textContent = `Đã chọn ${[...seed.listSelected].filter(id => items.some(x => x.id === id)).length}/${items.length} câu`;
}
// Danh sách comment AI đã tạo (editable)
function renderSeedAiList() {
  $('#sf-ai-list').innerHTML = seed.aiComments.length
    ? seed.aiComments.map((t, i) => `
      <div class="sf-ai-item">
        <textarea data-ai-idx="${i}" rows="2">${esc(t)}</textarea>
        <button class="mini danger" data-ai-del="${i}" title="Xoá">🗑</button>
      </div>`).join('')
    : '<span class="hint">Chưa có. Chọn số lượng rồi bấm “Tạo comment bằng AI”.</span>';
}
function syncSeedCommentPanels() {
  const on = seed.commentEnabled;
  $('#sf-comment-box').classList.toggle('hidden', !on);
  $('#sf-cmode-list').classList.toggle('hidden', seed.commentMode !== 'list');
  $('#sf-cmode-ai').classList.toggle('hidden', seed.commentMode !== 'ai');
}
function openSeedingForm(id) {
  const c = id ? (state.campaigns || []).find(x => x.id === id) : null;
  activeForm = seed;
  seed.editingId = c ? c.id : null;
  seed.name = c ? (c.name || '') : '';
  seed.sourceCampaignId = c ? (c.sourceCampaignId || null) : null;
  seed.accountIds = new Set(c ? (c.accountIds || []) : []);
  seed.reactEnabled = c ? c.doReact !== false : true;
  // Campaign mới: mặc định chọn HẾT cảm xúc. Sửa campaign cũ: giữ đúng lựa chọn đã lưu.
  seed.reactions = new Set(c && c.reactions && c.reactions.length ? c.reactions : ALL_REACTIONS);
  seed.commentEnabled = c ? !!c.doComment : true;
  seed.commentMode = c && c.commentMode === 'ai' ? 'ai' : 'list';
  seed.aiComments = (c && c.commentMode === 'ai' && c.comments) ? c.comments.slice() : [];
  // list mode: nếu đang sửa & mode list, tick lại các câu trùng nội dung với kho
  seed.listSelected = new Set();
  if (c && c.commentMode !== 'ai' && c.comments && c.comments.length) {
    (state.seedComments || []).forEach(sc => { if (c.comments.includes(sc.text)) seed.listSelected.add(sc.id); });
  } else if (!c) {
    (state.seedComments || []).forEach(sc => seed.listSelected.add(sc.id)); // mặc định chọn hết
  }
  seed.schedule = c && c.schedule ? Object.assign({ mode: 'now', type: 'once', at: null, cron: null, name: '' }, c.schedule)
    : { mode: 'now', type: 'once', at: null, cron: null, name: '' };

  $('#sf-head').textContent = id ? 'Sửa campaign seeding' : 'Tạo campaign seeding';
  $('#sf-name').value = seed.name;
  $('#sf-react-on').checked = seed.reactEnabled;
  $('#sf-react-box').classList.toggle('hidden', !seed.reactEnabled);
  $$('.sf-react').forEach(cb => { cb.checked = seed.reactions.has(cb.value); });
  $('#sf-comment-on').checked = seed.commentEnabled;
  $$('input[name="sf-cmode"]').forEach(r => { r.checked = r.value === seed.commentMode; });
  $('#sf-ai-status').textContent = '';
  renderSeedSourceSelect();
  renderSeedListPicker();
  renderSeedAiList();
  syncSeedCommentPanels();
  updateSeedForm();
  openModal('modal-seeding');
}
// mở popup chọn tài khoản/lịch từ form seeding
$$('#modal-seeding .cf-row').forEach(row => {
  row.addEventListener('click', () => {
    if (row.dataset.open === 'accounts') openAccountsModal();
    else if (row.dataset.open === 'schedule') openScheduleModal();
  });
  row.addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); row.click(); } });
});
$('#sf-name').addEventListener('input', (e) => { seed.name = e.target.value; });
$('#sf-source').addEventListener('change', (e) => { seed.sourceCampaignId = e.target.value || null; updateSeedForm(); });
$('#sf-react-on').addEventListener('change', (e) => {
  seed.reactEnabled = e.target.checked;
  $('#sf-react-box').classList.toggle('hidden', !e.target.checked);
  // Tích "Thả cảm xúc" => tự chọn TẤT CẢ loại cảm xúc.
  if (e.target.checked) {
    seed.reactions = new Set(ALL_REACTIONS);
    $$('.sf-react').forEach(cb => { cb.checked = true; });
  }
});
$$('.sf-react').forEach(cb => cb.addEventListener('change', () => {
  if (cb.checked) seed.reactions.add(cb.value); else seed.reactions.delete(cb.value);
  // Bỏ hết loại cảm xúc => coi như KHÔNG thả cảm xúc: tự bỏ tích "Thả cảm xúc" & ẩn danh sách.
  if (seed.reactions.size === 0) {
    seed.reactEnabled = false;
    $('#sf-react-on').checked = false;
    $('#sf-react-box').classList.add('hidden');
  }
}));
$('#sf-comment-on').addEventListener('change', (e) => { seed.commentEnabled = e.target.checked; syncSeedCommentPanels(); });
$$('input[name="sf-cmode"]').forEach(r => r.addEventListener('change', () => {
  if (r.checked) { seed.commentMode = r.value; syncSeedCommentPanels(); }
}));
$('#sf-list').addEventListener('change', (e) => {
  const cb = e.target.closest('.sf-cmt'); if (!cb) return;
  if (cb.checked) seed.listSelected.add(cb.value); else seed.listSelected.delete(cb.value);
  renderSeedListPicker();
});
$('#sf-list-all').addEventListener('click', () => { (state.seedComments || []).forEach(sc => seed.listSelected.add(sc.id)); renderSeedListPicker(); });
$('#sf-list-none').addEventListener('click', () => { seed.listSelected.clear(); renderSeedListPicker(); });
$('#sf-list-manage').addEventListener('click', () => {
  closeModal('modal-seeding');
  document.querySelector('.tab[data-tab="settings"]').click();
  document.querySelector('.subtab[data-sub="seedcmt"]').click();
});
$('#sf-ai-list').addEventListener('input', (e) => { if (e.target.dataset.aiIdx != null) seed.aiComments[+e.target.dataset.aiIdx] = e.target.value; });
$('#sf-ai-list').addEventListener('click', (e) => {
  const d = e.target.closest('[data-ai-del]'); if (!d) return;
  seed.aiComments.splice(+d.dataset.aiDel, 1); renderSeedAiList();
});
$('#sf-ai-gen').addEventListener('click', async () => {
  if (!seed.sourceCampaignId) return showError('Chọn campaign nguồn trước để AI đọc nội dung bài.');
  // lưu campaign (chưa cần đủ điều kiện chạy) để backend biết source rồi mới sinh comment
  const count = Math.min(20, Math.max(1, parseInt($('#sf-ai-count').value, 10) || 5)); // 5/10/15/20, kẹp 1..20
  const btn = $('#sf-ai-gen'); btn.disabled = true;
  $('#sf-ai-status').textContent = `⏳ Đang tạo ${count} comment bằng AI...`;
  const saved = await window.api.saveCampaign(seedPayload());
  if (!saved) { btn.disabled = false; $('#sf-ai-status').textContent = '⚠ Không lưu được campaign.'; return; }
  seed.editingId = saved.id;
  const r = await window.api.generateSeedComments(saved.id, count);
  btn.disabled = false;
  if (r && r.ok) {
    seed.aiComments = r.comments || [];
    renderSeedAiList();
    $('#sf-ai-status').textContent = `✓ Đã tạo ${seed.aiComments.length} câu (${r.method || 'AI'}). Sửa lại nếu cần rồi Lưu.`;
  } else {
    $('#sf-ai-status').textContent = '⚠ Tạo comment lỗi: ' + ((r && r.error) || 'không rõ');
  }
});

// Gom dữ liệu form seeding -> payload (KHÔNG kiểm tra điều kiện chạy)
function seedPayload() {
  const accountIds = [...seed.accountIds].filter(id => state.accounts.some(a => a.id === id));
  const reactions = [...seed.reactions];
  const doReact = seed.reactEnabled && reactions.length > 0;
  const doComment = seed.commentEnabled;
  let comments = [];
  if (doComment) {
    if (seed.commentMode === 'ai') comments = seed.aiComments.map(t => (t || '').trim()).filter(Boolean);
    else comments = (state.seedComments || []).filter(sc => seed.listSelected.has(sc.id)).map(sc => sc.text);
  }
  return {
    id: seed.editingId || undefined, type: 'seeding',
    name: (seed.name || '').trim() || 'Seeding',
    sourceCampaignId: seed.sourceCampaignId, accountIds,
    reactions, doReact, doComment,
    commentMode: seed.commentMode, comments,
    schedule: seed.schedule
  };
}
// Kiểm tra đủ điều kiện để lưu & chạy
function collectSeeding() {
  if (!seed.sourceCampaignId) { showError('Chọn campaign nguồn.'); return null; }
  const p = seedPayload();
  if (!p.accountIds.length) { showError('Chọn ít nhất 1 tài khoản seeding.'); return null; }
  if (!p.doReact && !(p.doComment && p.comments.length)) { showError('Cần bật thả cảm xúc, hoặc chọn/tạo ít nhất 1 câu comment.'); return null; }
  return p;
}
$('#sf-cancel').addEventListener('click', () => closeModal('modal-seeding'));
$('#sf-save').addEventListener('click', async () => {
  const data = collectSeeding(); if (!data) return;
  const saved = await window.api.saveCampaign(data); if (!saved) return;
  seed.editingId = saved.id;
  closeModal('modal-seeding');
  await refresh();
  showInfo(saved.schedule && saved.schedule.mode === 'schedule' ? '✅ Đã lưu campaign seeding & đặt lịch.' : '✅ Đã lưu campaign seeding (chờ chạy).');
});
$('#sf-save-run').addEventListener('click', async () => {
  const data = collectSeeding(); if (!data) return;
  if (warnNotLogged(data.accountIds)) return;
  const saved = await window.api.saveCampaign(data);
  closeModal('modal-seeding');
  await refresh();
  if (data.schedule.mode === 'schedule') { showInfo('✅ Đã lưu & đặt lịch seeding. Giữ app mở để chạy đúng giờ.'); return; }
  const nTargets = seedTargetCount(data.sourceCampaignId);
  const seedActs = [data.doReact && 'reaction', data.doComment && 'comment'].filter(Boolean);
  if (!confirm(`${preRunWarning(data.accountIds, seedActs)}Chạy seeding "${saved.name}" trên ${nTargets} bài bằng ${data.accountIds.length} tài khoản ngay bây giờ?`)) return;
  resetProgress();
  const r = await window.api.runStoredCampaign(saved.id);
  if (r && r.busy) showError(r.error || 'Đang có chiến dịch chạy.');
});

// ---- Kho câu comment seeding (Cài đặt) ----
function renderSeedCommentLib() {
  const items = state.seedComments || [];
  $('#sc-list').innerHTML = items.map((sc, i) => `
    <div class="sc-row" data-id="${sc.id}">
      <span class="sc-idx">${i + 1}</span>
      <input class="sc-text" data-id="${sc.id}" value="${esc(sc.text)}" />
      <button class="mini danger" data-sc-del="${sc.id}" title="Xoá">🗑</button>
    </div>`).join('');
  $('#sc-count').textContent = `${items.length} câu`;
  toggleEmpty('#sc-empty', items.length === 0);
}
$('#sc-add').addEventListener('click', async () => {
  const v = $('#sc-input').value.trim();
  if (!v) return;
  if (v.includes('\n')) await window.api.addSeedCommentsBulk(v);
  else await window.api.addSeedComment(v);
  $('#sc-input').value = '';
  await refresh();
});
$('#sc-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#sc-add').click(); } });
$('#sc-list').addEventListener('click', async (e) => {
  const d = e.target.closest('[data-sc-del]'); if (!d) return;
  await window.api.removeSeedComment(d.dataset.scDel);
  await refresh();
});
$('#sc-list').addEventListener('change', async (e) => {
  const t = e.target.closest('.sc-text'); if (!t) return;
  await window.api.updateSeedComment(t.dataset.id, t.value.trim());
  await refresh();
});

// ================= GIỚI HẠN AN TOÀN (renderer: tính usage để cảnh báo) =================
function safetyCfg() { return (state.settings && state.settings.safety) || {}; }
// Đếm tương tác thành công của 1 tài khoản trong 60 phút & 24 giờ gần nhất (khớp logic main).
function accountUsageR(accountId) {
  const now = Date.now(), hourAgo = now - 3600e3, dayAgo = now - 24 * 3600e3;
  const u = { postH: 0, postD: 0, cmtH: 0, cmtD: 0, reactH: 0, reactD: 0 };
  (state.history || []).forEach(h => {
    if (h.accountId !== accountId) return;
    if (!(h.status === 'success' || h.status === 'ok')) return;
    const t = new Date(h.time).getTime();
    if (!(t >= dayAgo)) return;
    if (typeof h.note === 'string' && h.note.startsWith('Bỏ qua')) return;
    const inHour = t >= hourAgo;
    if (h.kind === 'seeding') { if (h.reaction) { u.reactD++; if (inHour) u.reactH++; } if (h.content) { u.cmtD++; if (inHour) u.cmtH++; } }
    else { u.postD++; if (inHour) u.postH++; }
  });
  return u;
}
// Mức dùng của 1 hành động ('post'|'comment'|'reaction') so với giới hạn.
function usageStatus(accountId, action) {
  const sf = safetyCfg(); if (!sf.enabled) return { over: false, near: false };
  const u = accountUsageR(accountId);
  const m = {
    post: { h: u.postH, d: u.postD, lh: sf.postsPerHour, ld: sf.postsPerDay },
    comment: { h: u.cmtH, d: u.cmtD, lh: sf.commentsPerHour, ld: sf.commentsPerDay },
    reaction: { h: u.reactH, d: u.reactD, lh: sf.reactionsPerHour, ld: sf.reactionsPerDay }
  }[action];
  if (!m) return { over: false, near: false };
  const over = m.h >= m.lh || m.d >= m.ld;
  const near = !over && (m.h >= m.lh * 0.8 || m.d >= m.ld * 0.8);
  return { over, near, h: m.h, d: m.d, lh: m.lh, ld: m.ld };
}
const ACT_LABEL = { post: 'đăng bài', comment: 'bình luận', reaction: 'cảm xúc' };
// Chuỗi cảnh báo trước khi chạy (rỗng nếu không có gì đáng lo).
function preRunWarning(accountIds, actions) {
  const sf = safetyCfg(); if (!sf.enabled) return '';
  const lines = [];
  (accountIds || []).forEach(id => {
    const a = state.accounts.find(x => x.id === id); if (!a) return;
    const over = (actions || []).filter(act => usageStatus(id, act).over).map(act => ACT_LABEL[act]);
    const near = (actions || []).filter(act => { const s = usageStatus(id, act); return s.near; }).map(act => ACT_LABEL[act]);
    if (over.length) lines.push(`• ${a.name}: ĐÃ đạt giới hạn ${over.join(', ')}`);
    else if (near.length) lines.push(`• ${a.name}: gần đạt giới hạn ${near.join(', ')}`);
  });
  return lines.length ? `⚠ Giới hạn an toàn:\n${lines.join('\n')}\n(các lượt vượt sẽ tự bị bỏ qua)\n\n` : '';
}
// Nhãn nhỏ hiển thị usage 24h của 1 tài khoản (đỏ = đã vượt, vàng = gần đạt).
function usageBadge(accountId) {
  const sf = safetyCfg(); if (!sf.enabled) return '';
  const u = accountUsageR(accountId);
  const ps = usageStatus(accountId, 'post'), cs = usageStatus(accountId, 'comment'), rs = usageStatus(accountId, 'reaction');
  const cls = (ps.over || cs.over || rs.over) ? 'over' : ((ps.near || cs.near || rs.near) ? 'near' : '');
  const title = `Trong 24h — Đăng ${u.postD}/${sf.postsPerDay} · Comment ${u.cmtD}/${sf.commentsPerDay} · Cảm xúc ${u.reactD}/${sf.reactionsPerDay}`;
  return ` <span class="usage-badge ${cls}" title="${esc(title)}">📝${u.postD} 💬${u.cmtD} ❤️${u.reactD}</span>`;
}

// ================= CAMPAIGN LIST =================
let campSearch = '';
let activeCampaignId = null; // campaign đang chạy (từ activity:update)
const CAMP_STATUS = {
  pending:    { label: 'Chờ chạy', cls: 'pending' },
  scheduled:  { label: 'Đã đặt lịch', cls: 'scheduled' },
  generating: { label: 'Đang tạo AI…', cls: 'processing' },
  generated:  { label: 'Đã tạo nội dung', cls: 'generated' },
  processing: { label: 'Đang đăng…', cls: 'processing' },
  done:       { label: 'Hoàn tất', cls: 'done' },
  stopped:    { label: 'Đã dừng', cls: 'stopped' },
  interrupted:{ label: 'Gián đoạn', cls: 'stopped' },
  error:      { label: 'Lỗi', cls: 'failed' }
};

// Thống kê 1 campaign. Chuẩn mới: {total,pending,processing,success,failed,skipped}.
// Campaign cũ chỉ có {ok,fail,total} => quy đổi để không vỡ giao diện.
function campStats(c) {
  const s = c && c.stats;
  if (!s) return null;
  if (s.success == null && s.ok != null) {
    return { total: s.total || 0, pending: 0, processing: 0, success: s.ok || 0, failed: s.fail || 0, skipped: 0 };
  }
  return { total: 0, pending: 0, processing: 0, success: 0, failed: 0, skipped: 0, ...s };
}
/** Campaign còn bài chưa xử lý xong => hiện nút "Chạy tiếp". */
function campUnfinished(c) {
  const s = campStats(c);
  return !!s && (s.pending + s.processing) > 0;
}
/**
 * Cảnh báo trước khi chạy tiếp. Bài kẹt ở `processing` có thể ĐÃ lên Facebook rồi mà app
 * chưa kịp ghi nhận (tắt máy giữa chừng) — chạy tiếp sẽ đăng lại bài đó.
 */
function continueWarning(s) {
  if (!s) return '';
  const left = s.pending + s.processing;
  let t = `Còn ${left} bài chưa đăng (${s.pending} chờ, ${s.processing} đang xử lý dở).\n`;
  t += `Đã xong: ${s.success} thành công, ${s.failed} lỗi — sẽ giữ nguyên, không đăng lại.\n`;
  if (s.processing) t += `\n⚠ ${s.processing} bài đang dở có thể đã đăng lên Facebook trước khi gián đoạn; chạy tiếp sẽ thử đăng lại (có thể trùng bài).\n`;
  return t + '\n';
}
/** Dãy chip: tổng · chờ · đang xử lý · thành công · lỗi (ẩn chip = 0 cho gọn, luôn hiện tổng). */
function statsChips(s) {
  if (!s || !s.total) return '';
  const chip = (cls, ic, n, title) => n ? `<span class="cstat ${cls}" title="${title}">${ic}${n}</span>` : '';
  return `<span class="cstats">
    <span class="cstat total" title="Tổng số bài sẽ đăng">Σ${s.total}</span>
    ${chip('pending', '🕒', s.pending, 'Chờ đăng')}
    ${chip('processing', '⏳', s.processing, 'Đang xử lý')}
    ${chip('success', '✅', s.success, 'Thành công')}
    ${chip('failed', '❌', s.failed, 'Lỗi')}
    ${chip('skipped', '⤼', s.skipped, 'Bỏ qua')}
  </span>`;
}
function campScheduleText(c) {
  const sc = c.schedule || {};
  if (sc.mode !== 'schedule') return '⚡ Đăng ngay';
  return sc.type === 'once' ? `🗓 ${fmt(sc.at)}` : `🔁 ${cronText(sc.cron)}`;
}
function renderCampaigns() {
  const q = campSearch.toLowerCase();
  const all = (state.campaigns || []).slice()
    .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0))
    .filter(c => !q || (c.name || '').toLowerCase().includes(q));
  const running = !!(lastActivity && lastActivity.running);
  $('#camp-table tbody').innerHTML = all.map((c, i) => {
    const st = CAMP_STATUS[c.status] || { label: c.status || '', cls: '' };
    const isSeed = (c.type === 'seeding');
    const post = state.posts.find(p => p.id === c.postId);
    const src = isSeed ? (state.campaigns || []).find(x => x.id === c.sourceCampaignId) : null;
    const accN = (c.accountIds || []).filter(id => state.accounts.some(a => a.id === id)).length;
    const grpN = (c.groupIds || []).filter(id => state.groups.some(g => g.id === id)).length;
    const isThis = activeCampaignId === c.id && running;
    const pct = isThis ? (lastActivity.percent || 0) : null;
    const busy = c.status === 'processing' || c.status === 'generating';
    const canRun = !running && !busy;
    const canContinue = !running && !busy && !isSeed && campUnfinished(c);
    const stats = statsChips(campStats(c));
    const typeTag = isSeed ? '<span class="camp-type-tag seed">💬 Seeding</span>'
      : (c.aiMode ? '<span class="camp-ai-tag">✨ AI</span>' : '');
    const col4 = isSeed ? `${seedTargetCount(c.sourceCampaignId)} bài` : `${grpN} nhóm`;
    const col5 = isSeed ? (src ? `↳ ${esc(src.name || '(nguồn)')}` : '⚠ thiếu nguồn') : esc(post ? (post.title || '(không tên)') : '—');
    const aiCol = isSeed ? (c.commentMode === 'ai' ? '✨' : '—') : (c.aiMode ? '✨' : '—');
    return `<tr data-camp="${c.id}">
      <td class="col-stt">${i + 1}</td>
      <td><a class="camp-name camp-name-link" data-camp-detail="${c.id}" role="button" tabindex="0" title="Xem chi tiết">${esc(c.name || '(không tên)')}</a>${typeTag}</td>
      <td class="cell-sub">${accN} TK</td>
      <td class="cell-sub">${col4}</td>
      <td class="cell-sub">${col5}</td>
      <td class="cell-sub">${campScheduleText(c)}</td>
      <td class="col-ai">${aiCol}</td>
      <td>
        <span class="stbadge ${st.cls}">${st.label}</span>${stats}
        ${pct != null ? `<div class="camp-prog"><div class="camp-prog-fill" style="width:${pct}%"></div></div><span class="cell-sub">${lastActivity.done}/${lastActivity.total} (${pct}%)</span>` : ''}
      </td>
      <td class="col-act-camp">
        ${canContinue ? `<button class="mini primary" data-camp-continue="${c.id}" title="Chạy tiếp các bài chưa đăng">⏭ Chạy tiếp</button>` : ''}
        ${canRun ? `<button class="mini ${canContinue ? '' : 'primary'}" data-camp-run="${c.id}" title="Chạy lại từ đầu (tạo lượt chạy mới)">▶ Chạy</button>` : ''}
        ${isThis ? `<button class="mini danger" data-camp-stop="${c.id}" title="Dừng">⏹ Dừng</button>` : ''}
        <button class="mini" data-camp-detail="${c.id}" title="Xem danh sách bài viết & trạng thái">🔍 Chi tiết</button>
        <button class="mini" data-camp-edit="${c.id}" title="Sửa" ${busy ? 'disabled' : ''}>✏ Sửa</button>
        <button class="mini" data-camp-dup="${c.id}" title="Nhân bản">⧉</button>
        <button class="mini danger" data-camp-del="${c.id}" title="Xoá" ${busy ? 'disabled' : ''}>🗑</button>
      </td>
    </tr>`;
  }).join('');
  toggleEmpty('#camp-empty', all.length === 0);
}
$('#camp-search').addEventListener('input', (e) => { campSearch = e.target.value; renderCampaigns(); });

// Thao tác trên bảng campaign (event delegation)
$('#camp-table').addEventListener('click', async (e) => {
  const run = e.target.closest('[data-camp-run]');
  if (run) {
    const c = (state.campaigns || []).find(x => x.id === run.dataset.campRun);
    if (!c) return;
    if (warnNotLogged(c.accountIds || [])) return;
    const acts = c.type === 'seeding' ? [c.doReact !== false && 'reaction', c.doComment && 'comment'].filter(Boolean) : ['post'];
    if (!confirm(`${preRunWarning(c.accountIds || [], acts)}Chạy campaign "${c.name}" ngay bây giờ?`)) return;
    resetProgress();
    const r = await window.api.runStoredCampaign(c.id);
    if (r && r.busy) showError(r.error || 'Đang có chiến dịch chạy.');
    return;
  }
  const cont = e.target.closest('[data-camp-continue]');
  if (cont) {
    const c = (state.campaigns || []).find(x => x.id === cont.dataset.campContinue);
    if (!c) return;
    if (warnNotLogged(c.accountIds || [])) return;
    const s = campStats(c);
    if (!confirm(continueWarning(s) + `Chạy tiếp campaign "${c.name}"?`)) return;
    resetProgress();
    const r = await window.api.continueCampaign(c.id);
    if (r && r.busy) showError(r.error || 'Đang có chiến dịch chạy.');
    return;
  }
  const stop = e.target.closest('[data-camp-stop]');
  if (stop) { if (confirm('Dừng campaign đang chạy? Các lượt chưa đăng được giữ nguyên — bấm "Chạy tiếp" sau để đăng nốt.')) window.api.stopCampaign(); return; }
  const detail = e.target.closest('[data-camp-detail]');
  if (detail) { openCampaignDetail(detail.dataset.campDetail); return; }
  const edit = e.target.closest('[data-camp-edit]');
  if (edit) {
    const c = (state.campaigns || []).find(x => x.id === edit.dataset.campEdit);
    if (c && c.type === 'seeding') openSeedingForm(edit.dataset.campEdit); else openCampaignForm(edit.dataset.campEdit);
    return;
  }
  const dup = e.target.closest('[data-camp-dup]');
  if (dup) { await window.api.duplicateCampaign(dup.dataset.campDup); await refresh(); return; }
  const del = e.target.closest('[data-camp-del]');
  if (del) {
    const c = (state.campaigns || []).find(x => x.id === del.dataset.campDel);
    if (confirm(`Xoá campaign "${c ? c.name : ''}"?`)) { await window.api.removeCampaign(del.dataset.campDel); await refresh(); }
    return;
  }
});

// Xem / sửa nội dung AI đã tạo của campaign (tái sử dụng spin-modal, không tự sinh lại)
function openCampaignContentModal(id) {
  const c = (state.campaigns || []).find(x => x.id === id);
  if (!c || !c.variations || !c.variations.length) return showInfo('Campaign này chưa có nội dung đã tạo.');
  const post = state.posts.find(p => p.id === c.postId);
  const items = c.variations.map(v => {
    const g = state.groups.find(x => x.id === v.groupId);
    return {
      group: g || { id: v.groupId, name: '(nhóm đã xoá)' }, groupId: v.groupId,
      content: v.content || '',
      ai: !!v.ai, // cờ AI thừa hưởng từ campaign, lưu theo TỪNG bài
      source: v.source != null ? v.source : (post ? (post.content || '') : '') // bài gốc lúc tạo campaign
    };
  });
  openSavedContentModal({
    title: `Nội dung đã tạo — ${c.name}`,
    method: c.aiMode ? '✨ Campaign dùng AI' : '📄 Campaign dùng nội dung bài gốc',
    sourceContent: post ? (post.content || '') : '',
    items,
    onConfirm: async (vars) => {
      const variations = items.map((it, i) => ({ groupId: it.groupId, content: vars[i] }));
      await window.api.updateCampaignContent(id, variations);
      await refresh();
      if (detailCampaignId === id && !$('#modal-camp-detail').classList.contains('hidden')) renderCampaignDetail();
      showInfo('✅ Đã lưu nội dung.');
    }
  });
}

// ================= CAMPAIGN DETAIL (danh sách bài viết theo nhóm) =================
let detailCampaignId = null;
// Trạng thái từng bài viết (theo nhóm) trong 1 campaign
const POST_STATUS = {
  draft:      { label: 'Chưa tạo bài', cls: 'pending' },
  ready:      { label: 'Sẵn sàng đăng', cls: 'generated' },
  pending:    { label: 'Chờ đăng', cls: 'pending' },
  processing: { label: 'Đang đăng…', cls: 'processing' },
  success:    { label: 'Đã đăng', cls: 'success' },
  failed:     { label: 'Lỗi', cls: 'failed' },
  skipped:    { label: 'Bỏ qua', cls: 'skipped' },
  ok:         { label: 'Đã đăng', cls: 'success' },
  fail:       { label: 'Lỗi', cls: 'failed' }
};
// Ghép mỗi nhóm với tài khoản đăng (luân phiên như runCampaign) + nội dung bài (biến thể hoặc gốc).
function campaignPosts(c) {
  const groups = (c.groupIds || []).map(id => state.groups.find(g => g.id === id)).filter(Boolean);
  const accounts = (c.accountIds || []).map(id => state.accounts.find(a => a.id === id)).filter(Boolean);
  const post = state.posts.find(p => p.id === c.postId);
  return groups.map((g, i) => {
    const v = (c.variations || []).find(x => x.groupId === g.id);
    return {
      group: g,
      account: accounts.length ? accounts[i % accounts.length] : null,
      content: v ? (v.content || '') : (post ? (post.content || '') : ''),
      ai: v ? !!v.ai : false,
      materialized: !!v
    };
  });
}
function openCampaignDetail(id) {
  detailCampaignId = id;
  renderCampaignDetail();
  openModal('modal-camp-detail');
}
function renderCampaignDetail() {
  const c = (state.campaigns || []).find(x => x.id === detailCampaignId);
  if (!c) { closeModal('modal-camp-detail'); return; }
  if (c.type === 'seeding') { renderSeedingDetail(c); return; }
  const cst = CAMP_STATUS[c.status] || { label: c.status || '', cls: '' };
  const posts = campaignPosts(c);
  const running = activeCampaignId === c.id && !!(lastActivity && lastActivity.running);

  $('#cd-title').textContent = `Chi tiết — ${c.name || '(không tên)'}`;
  const aiText = c.aiMode ? '✨ Dùng AI · mỗi nhóm nội dung khác nhau' : '📄 Dùng nội dung bài gốc';
  $('#cd-summary').innerHTML =
    `<span class="stbadge ${cst.cls}">${cst.label}</span>
     <span class="cd-sum-item">${aiText}</span>
     <span class="cd-sum-item">📍 ${posts.length} nhóm</span>
     <span class="cd-sum-item">👥 ${(c.accountIds || []).filter(id => state.accounts.some(a => a.id === id)).length} tài khoản</span>
     ${statsChips(campStats(c))}`;

  $('#cd-table tbody').innerHTML = posts.map((p, i) => {
    // trạng thái từ lịch sử của ĐÚNG campaign + nhóm (bản ghi mới nhất)
    const hist = (state.history || [])
      .filter(h => h.campaignId === c.id && h.groupId === p.group.id)
      .sort((a, b) => new Date(b.time) - new Date(a.time))[0];
    const stKey = hist ? hist.status : (p.materialized ? 'ready' : 'draft');
    const badge = POST_STATUS[stKey] || { label: stKey || '', cls: '' };
    // bước hiện tại: chỉ khi đang chạy & tài khoản này đang xử lý đúng nhóm này
    let step = '';
    if (running && p.account) {
      const acc = (lastActivity.accounts || []).find(a => a.accountId === p.account.id);
      if (acc && acc.status === 'running' && acc.currentGroupName === p.group.name) step = acc.step || '';
    }
    if (!step && hist) {
      if (hist.status === 'success') step = hist.postUrl ? 'Đã đăng' : (hist.note || 'Đã đăng');
      else if (hist.status === 'failed') step = hist.error ? ('⚠ ' + hist.error) : 'Lỗi';
      // Không chạy mà vẫn 'processing' => bài bị gián đoạn; `hist.step` là bước cuối đã lưu.
      else if (hist.status === 'processing') step = hist.step ? `⏸ Gián đoạn tại: ${hist.step}` : 'Đang đăng…';
      else if (hist.step) step = hist.step;
    }
    const link = hist && (hist.status === 'success' || hist.status === 'ok') && hist.postUrl
      ? ` <a class="his-link" data-cd-url="${esc(hist.postUrl)}">Mở link</a>` : '';
    const preview = (p.content || '(chưa có nội dung)').replace(/\s+/g, ' ').slice(0, 160);
    return `<tr>
      <td class="col-stt">${i + 1}</td>
      <td>${esc(p.group.name || '(nhóm đã xoá)')}</td>
      <td class="cell-sub">${esc(p.account ? p.account.name : '—')}</td>
      <td class="cd-content" title="${esc(p.content || '')}">${esc(preview)}${p.ai ? ' <span class="camp-ai-tag">✨</span>' : ''}</td>
      <td><span class="stbadge ${badge.cls}">${badge.label}</span></td>
      <td class="cell-sub">${esc(step) || '—'}${link}</td>
    </tr>`;
  }).join('');

  toggleEmpty('#cd-empty', posts.length === 0);
  const busy = c.status === 'processing' || c.status === 'generating';
  const canRun = !(lastActivity && lastActivity.running) && !busy;
  const hasContent = !!(c.variations && c.variations.length);
  $('#cd-empty').textContent = 'Chưa tạo bài viết. Bấm “📝 Tạo bài viết” hoặc “▶ Chạy” để bắt đầu.';
  $('#cd-run').disabled = !canRun;
  $('#cd-make').classList.remove('hidden');
  $('#cd-make').disabled = !canRun;
  $('#cd-make').textContent = hasContent ? '🔄 Tạo lại bài viết' : '📝 Tạo bài viết';
  $('#cd-edit').classList.toggle('hidden', !hasContent);
}
// Chi tiết campaign SEEDING: 1 dòng / (tài khoản × bài) với react/comment + trạng thái + bước.
function renderSeedingDetail(c) {
  const cst = CAMP_STATUS[c.status] || { label: c.status || '', cls: '' };
  const running = activeCampaignId === c.id && !!(lastActivity && lastActivity.running);
  const src = (state.campaigns || []).find(x => x.id === c.sourceCampaignId);
  const nTargets = seedTargetCount(c.sourceCampaignId);
  const reactStr = (c.reactions || ['like']).join(', ');
  const recs = (state.history || []).filter(h => h.campaignId === c.id && h.kind === 'seeding')
    .sort((a, b) => (a.groupName || '').localeCompare(b.groupName || '') || (a.accountName || '').localeCompare(b.accountName || ''));

  $('#cd-title').textContent = `Chi tiết seeding — ${c.name || '(không tên)'}`;
  $('#cd-summary').innerHTML =
    `<span class="stbadge ${cst.cls}">${cst.label}</span>
     <span class="cd-sum-item">💬 Seeding</span>
     <span class="cd-sum-item">↳ Nguồn: ${esc(src ? src.name : '(thiếu)')}</span>
     <span class="cd-sum-item">📄 ${nTargets} bài</span>
     <span class="cd-sum-item">👥 ${(c.accountIds || []).filter(id => state.accounts.some(a => a.id === id)).length} TK</span>
     ${c.doReact !== false ? `<span class="cd-sum-item">❤️ ${esc(reactStr)}</span>` : ''}
     ${c.doComment ? `<span class="cd-sum-item">💬 ${(c.comments || []).length} câu (${c.commentMode === 'ai' ? 'AI' : 'kho'})</span>` : ''}
     ${statsChips(campStats(c))}`;

  if (!recs.length) {
    $('#cd-table tbody').innerHTML = '';
    $('#cd-empty').textContent = 'Chưa chạy lần nào. Bấm “▶ Chạy” để bắt đầu seeding các bài của campaign nguồn.';
    toggleEmpty('#cd-empty', true);
  } else {
    toggleEmpty('#cd-empty', false);
    $('#cd-table tbody').innerHTML = recs.map((h, i) => {
      const badge = POST_STATUS[h.status] || { label: h.status || '', cls: '' };
      let step = '';
      if (running) {
        const acc = (lastActivity.accounts || []).find(a => a.accountId === h.accountId);
        if (acc && acc.status === 'running' && acc.currentLink === h.postUrl) step = acc.step || '';
      }
      if (!step) {
        if (h.status === 'success' || h.status === 'ok') step = h.note || 'Đã seeding';
        else if (h.status === 'failed' || h.status === 'fail') step = h.error ? ('⚠ ' + h.error) : 'Lỗi';
        else if (h.status === 'processing') step = 'Đang xử lý…';
      }
      const react = h.reaction ? `<span class="camp-type-tag">❤️ ${esc(h.reaction)}</span> ` : '';
      const content = h.content ? esc(h.content) : '<span class="hint">(chỉ thả cảm xúc)</span>';
      const link = h.postUrl ? ` <a class="his-link" data-cd-url="${esc(h.postUrl)}">Mở bài</a>` : '';
      return `<tr>
        <td class="col-stt">${i + 1}</td>
        <td>${esc(h.groupName || '(bài)')}</td>
        <td class="cell-sub">${esc(h.accountName || '')}</td>
        <td class="cd-content" title="${esc(h.content || '')}">${react}${content}</td>
        <td><span class="stbadge ${badge.cls}">${badge.label}</span></td>
        <td class="cell-sub">${esc(step) || '—'}${link}</td>
      </tr>`;
    }).join('');
  }
  const busy = c.status === 'processing' || c.status === 'generating';
  const canRun = !(lastActivity && lastActivity.running) && !busy;
  $('#cd-run').disabled = !canRun;
  $('#cd-make').classList.add('hidden');
  $('#cd-edit').classList.add('hidden');
}
// tạo (hoặc tạo lại) bài viết cho campaign đang xem
$('#cd-make').addEventListener('click', async () => {
  if (!detailCampaignId) return;
  await window.api.generateCampaign(detailCampaignId);
  await refresh();
  renderCampaignDetail();
});
// xem/sửa nội dung từng nhóm
$('#cd-edit').addEventListener('click', () => { if (detailCampaignId) openCampaignContentModal(detailCampaignId); });
// chạy campaign đang xem
$('#cd-run').addEventListener('click', async () => {
  const c = (state.campaigns || []).find(x => x.id === detailCampaignId);
  if (!c) return;
  if (warnNotLogged(c.accountIds || [])) return;
  const acts = c.type === 'seeding' ? [c.doReact !== false && 'reaction', c.doComment && 'comment'].filter(Boolean) : ['post'];
  if (!confirm(`${preRunWarning(c.accountIds || [], acts)}Chạy campaign "${c.name}" ngay bây giờ?`)) return;
  resetProgress();
  const r = await window.api.runStoredCampaign(c.id);
  if (r && r.busy) showError(r.error || 'Đang có chiến dịch chạy.');
});
// mở link bài đã đăng
$('#cd-table').addEventListener('click', (e) => {
  const a = e.target.closest('[data-cd-url]');
  if (a && a.dataset.cdUrl) window.api.openExternal(a.dataset.cdUrl);
});

// Cập nhật campaign realtime từ main (đổi trạng thái, gen xong, chạy xong...)
window.api.onCampaignChanged((c) => {
  if (!state.campaigns) state.campaigns = [];
  const i = state.campaigns.findIndex(x => x.id === c.id);
  if (i === -1) state.campaigns.unshift(c); else state.campaigns[i] = c;
  if ($('#tab-campaign').classList.contains('active')) renderCampaigns();
  if (detailCampaignId === c.id && !$('#modal-camp-detail').classList.contains('hidden')) renderCampaignDetail();
});

// ---------- Tiến trình & log (Home) ----------
function resetProgress() {
  $('#prog-fill').style.width = '0%';
  $('#prog-text').textContent = 'Đang bắt đầu...';
  $('#home-log').innerHTML = '';
  // dọn panel hoạt động của lượt trước
  lastActivity = null;
  $('#activity-list').innerHTML = '';
  $('#activity-idle').classList.remove('hidden');
  $('#ctrl-all').classList.add('hidden');
}
function logLine(l) {
  return `<div class="l ${esc(l.status)}"><span class="t">[${fmt(l.time)}]</span> ${esc(l.message)}</div>`;
}
function renderHomeLog() {
  const v = $('#home-log');
  if (!v) return;
  v.innerHTML = state.logs.slice(0, 5).reverse().map(logLine).join(''); // 5 dòng gần nhất
  v.scrollTop = v.scrollHeight;
}
$('#home-log-clear').addEventListener('click', async () => { await window.api.clearLogs(); refresh(); });

// Full log (popup)
async function openFullLog() {
  state = await window.api.getAll();
  fullLogOpen = true;
  renderFullLog();
  openModal('log-modal');
}
function renderFullLog() {
  const fv = $('#full-log');
  if (!fv) return;
  fv.innerHTML = state.logs.slice().reverse().map(logLine).join('');
  fv.scrollTop = fv.scrollHeight;
}
function closeFullLog() { fullLogOpen = false; closeModal('log-modal'); }
$('#home-log-full').addEventListener('click', openFullLog);
$('#log-x').addEventListener('click', closeFullLog);
$('#log-close').addEventListener('click', closeFullLog);
$('#full-log-clear').addEventListener('click', async () => {
  await window.api.clearLogs();
  state = await window.api.getAll();
  renderFullLog(); renderHomeLog();
});

function setAnimating(on) { $('#prog-fill').classList.toggle('animating', on); }
function mediaHtml(media) {
  if (!media || !media.length) return '';
  return `<div class="action-media">${media.map(m => {
    const name = esc(m.split(/[\\/]/).pop());
    const url = 'file://' + encodeURI(m.replace(/\\/g, '/'));
    const isVid = /\.(mp4|mov|avi|mkv|webm)$/i.test(m);
    const thumb = isVid ? `<div class="vidbox">🎬</div>` : `<img src="${url}" alt="" />`;
    return `<div class="item">${thumb}<div class="cap">${name}</div></div>`;
  }).join('')}</div>`;
}
// ---------- Panel "Hoạt động hiện tại" (đa tài khoản, realtime) ----------
let lastActivity = null;
const ACT_STATUS = {
  waiting: { label: 'Chờ', cls: 'waiting' },
  running: { label: 'Đang chạy', cls: 'running' },
  paused:  { label: 'Tạm dừng', cls: 'paused' },
  stopped: { label: 'Đã dừng', cls: 'stopped' },
  interrupted: { label: 'Gián đoạn', cls: 'stopped' },
  done:    { label: 'Hoàn tất', cls: 'done' }
};
function renderActivity(p) {
  lastActivity = p;
  const accs = (p && p.accounts) || [];
  $('#activity-idle').classList.toggle('hidden', accs.length > 0);
  $('#ctrl-all').classList.toggle('hidden', !(p && p.running));
  if (p) {
    $('#btn-pause-all').classList.toggle('hidden', !!p.pausedAll);
    $('#btn-resume-all').classList.toggle('hidden', !p.pausedAll);
  }
  $('#activity-list').innerHTML = accs.map(a => {
    const st = ACT_STATUS[a.status] || { label: a.status || '', cls: '' };
    const active = a.status === 'running' || a.status === 'paused' || a.status === 'waiting';
    const ctrl = active
      ? `<div class="act-controls">
           ${a.paused
             ? `<button class="mini" data-act-resume="${a.accountId}">▶ Tiếp tục</button>`
             : `<button class="mini" data-act-pause="${a.accountId}">⏸ Tạm dừng</button>`}
           <button class="mini danger" data-act-stop="${a.accountId}">⏹ Dừng</button>
           <button class="mini" data-act-view="${a.accountId}">👁 Xem nội dung</button>
         </div>`
      : `<div class="act-controls"><button class="mini" data-act-view="${a.accountId}">👁 Xem nội dung</button></div>`;
    return `<div class="act-acc st-${st.cls}">
      <div class="act-head">
        <span class="act-name">${esc(a.accountName)}</span>
        <span class="act-badge ${st.cls}">${st.label}</span>
      </div>
      <div class="act-line">📝 <b>${esc(a.postTitle || '')}</b></div>
      <div class="act-line act-cur">${a.currentGroupName ? `📍 ${esc(a.currentGroupName)}` : '—'}${a.step ? ` <span class="act-step">• ${esc(a.step)}</span>` : ''}</div>
      <div class="act-stats">
        <span class="ast success" title="Thành công">✅ ${a.success}</span>
        <span class="ast failed" title="Lỗi">❌ ${a.failed}</span>
        <span class="ast pending" title="Chờ">⏳ ${a.pending}</span>
        ${a.skipped ? `<span class="ast skipped" title="Bỏ qua (giới hạn an toàn)">⏭ ${a.skipped}</span>` : ''}
        <span class="ast total">/ ${a.total}</span>
      </div>
      ${ctrl}
    </div>`;
  }).join('');
}

// Điều khiển TOÀN BỘ
$('#btn-pause-all').addEventListener('click', () => window.api.pauseCampaign());
$('#btn-resume-all').addEventListener('click', () => window.api.resumeCampaign());
$('#btn-stop-all').addEventListener('click', () => {
  if (confirm('Dừng TOÀN BỘ chiến dịch? Các lượt chưa đăng sẽ bị bỏ.')) window.api.stopCampaign();
});

// Điều khiển TỪNG tài khoản + xem nội dung (event delegation)
$('#activity-list').addEventListener('click', (e) => {
  const pa = e.target.closest('[data-act-pause]'); if (pa) { window.api.pauseCampaign(pa.dataset.actPause); return; }
  const re = e.target.closest('[data-act-resume]'); if (re) { window.api.resumeCampaign(re.dataset.actResume); return; }
  const stp = e.target.closest('[data-act-stop]');
  if (stp) {
    const a = ((lastActivity && lastActivity.accounts) || []).find(x => x.accountId === stp.dataset.actStop);
    if (confirm(`Dừng tài khoản "${a ? a.accountName : ''}"? Các lượt chưa đăng của tài khoản này sẽ bị bỏ.`)) window.api.stopCampaign(stp.dataset.actStop);
    return;
  }
  const vw = e.target.closest('[data-act-view]'); if (vw) openContentModal(vw.dataset.actView);
});

function openContentModal(accountId) {
  const a = ((lastActivity && lastActivity.accounts) || []).find(x => x.accountId === accountId);
  if (!a) return;
  $('#content-title').textContent = `Nội dung đang đăng — ${a.accountName}`;
  $('#content-sub').textContent = a.currentGroupName ? `📍 ${a.currentGroupName}${a.step ? ' • ' + a.step : ''}` : (a.postTitle || '');
  const body = a.currentContent || '(tài khoản chưa bắt đầu lượt đăng nào)';
  $('#content-body').textContent = a.currentLink ? (body + '\n\n' + a.currentLink) : body;
  $('#content-media').innerHTML = mediaHtml(a.currentMedia);
  openModal('content-modal');
}
$('#content-x').addEventListener('click', () => closeModal('content-modal'));
$('#content-ok').addEventListener('click', () => closeModal('content-modal'));

window.api.onStart((p) => {
  setAnimating(true);
  $('#prog-fill').style.width = '0%';
  $('#prog-text').textContent = `Bắt đầu: 0/${p.total}`;
});
window.api.onActivity((p) => {
  if (p.running) $('#resume-banner').classList.add('hidden'); // đang chạy => ẩn banner khôi phục
  setAnimating(!!p.running);
  $('#prog-fill').style.width = (p.percent || 0) + '%';
  const active = p.accounts.filter(a => a.status === 'running' || a.status === 'paused').length;
  $('#prog-text').textContent = p.running
    ? `Đang chạy ${active} tài khoản • ${p.done}/${p.total} lượt (${p.percent}%)`
    : `Xong: ${p.done}/${p.total} lượt`;
  renderActivity(p);
  activeCampaignId = p.running ? (p.campaignId || null) : null;
  renderCampaigns(); // cập nhật tiến trình/nút trên dòng campaign đang chạy
  if (detailCampaignId && !$('#modal-camp-detail').classList.contains('hidden')) renderCampaignDetail();
});

// ---- Khôi phục trạng thái phiên trước (sau khi tắt/mở app) ----
/**
 * Bài chưa xử lý xong CỦA ĐÚNG LƯỢT CHẠY TRƯỚC (theo `session.historyIds`).
 * Không được đếm toàn bộ history `pending`: các lần chạy cũ để lại bản ghi mồ côi,
 * sẽ khiến banner "còn bài sót" hiện mãi dù chiến dịch vừa rồi đã xong sạch.
 */
function sessionUnfinished(sess) {
  if (!sess || !Array.isArray(sess.historyIds)) return []; // snapshot cũ => không đoán bừa
  const ids = new Set(sess.historyIds);
  return (state.history || []).filter(h => ids.has(h.id) && (h.status === 'pending' || h.status === 'processing'));
}
function renderSession() {
  const sess = state.session;
  const running = !!(lastActivity && lastActivity.running);
  const banner = $('#resume-banner');
  if (running || !sess || !sess.accounts || !sess.accounts.length || sess.active) {
    banner.classList.add('hidden');
    return;
  }
  // vẽ lại bảng tài khoản từ snapshot (không có controls vì không còn chạy)
  renderActivity({ running: false, pausedAll: false, accounts: sess.accounts });
  const left = sessionUnfinished(sess);
  const pct = sess.total ? Math.round((sess.done || 0) / sess.total * 100) : 0;
  $('#prog-fill').style.width = pct + '%';
  $('#prog-text').textContent = `Phiên trước: ${sess.done || 0}/${sess.total || 0} lượt`;
  if (left.length) {
    const midway = left.some(h => h.status === 'processing');
    const label = midway ? 'bị gián đoạn' : (sess.status === 'stopped' ? 'đã dừng' : 'còn bài sót');
    $('#rb-title').textContent = `Chiến dịch trước ${label}`;
    $('#rb-sub').textContent = `Còn ${left.length} bài chưa đăng${sess.updatedAt ? ' · ' + fmt(sess.updatedAt) : ''}. Bấm "Tiếp tục đăng" để đăng nốt.`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}
$('#rb-resume').addEventListener('click', async () => {
  const sess = state.session;
  // Campaign có lượt chạy riêng => dùng đúng luồng "Chạy tiếp" (giữ nguyên success/failed).
  if (sess && sess.campaignId) {
    const c = (state.campaigns || []).find(x => x.id === sess.campaignId);
    if (c) {
      if (warnNotLogged(c.accountIds || [])) return;
      if (!confirm(continueWarning(campStats(c)) + `Chạy tiếp campaign "${c.name}"?`)) return;
      $('#resume-banner').classList.add('hidden');
      resetProgress();
      const r = await window.api.continueCampaign(c.id);
      if (r && r.busy) showError(r.error || 'Đang có chiến dịch chạy.');
      return;
    }
  }
  const ids = sessionUnfinished(sess).map(h => h.id);
  if (!ids.length) return;
  if (!confirm(`Tiếp tục đăng ${ids.length} bài chưa đăng? App sẽ mở trình duyệt và đăng nốt.`)) return;
  $('#resume-banner').classList.add('hidden');
  resetProgress();
  await window.api.rerunSelected(ids);
});
$('#rb-dismiss').addEventListener('click', async () => {
  $('#resume-banner').classList.add('hidden');
  await window.api.dismissSession();
  state.session = { active: false, status: 'idle', total: 0, done: 0, accounts: [] };
  lastActivity = null;
  $('#activity-list').innerHTML = '';
  $('#activity-idle').classList.remove('hidden');
  $('#prog-text').textContent = 'Sẵn sàng';
  $('#prog-fill').style.width = '0%';
});
window.api.onDone((p) => {
  setAnimating(false);
  $('#prog-fill').style.width = '100%';
  $('#prog-text').textContent = `Xong: ${p.ok} thành công, ${p.fail} lỗi / ${p.total} nhóm`;
  setTimeout(refresh, 400);
});
window.api.onLog((entry) => {
  const v = $('#home-log');
  if (v) {
    v.insertAdjacentHTML('beforeend', logLine(entry));
    while (v.children.length > 5) v.removeChild(v.firstChild); // giữ 5 dòng
    v.scrollTop = v.scrollHeight;
  }
  if (fullLogOpen) {
    const fv = $('#full-log');
    if (fv) { fv.insertAdjacentHTML('beforeend', logLine(entry)); fv.scrollTop = fv.scrollHeight; }
  }
});

// ================= TAB POSTS (quản lý) =================
let pendingMedia = [];
let editingPostId = null;
let fromPicker = false; // editor đang mở từ popup chọn bài (màn tạo campaign)
let postsPage = 1, postsSearch = '';
const POSTS_PER_PAGE = 15;

// Danh sách bài viết dạng bảng: STT · Tiêu đề · Thao tác (xem/sửa/xoá)
function renderPosts() {
  const q = postsSearch.toLowerCase();
  const all = sortedPosts().filter(p => !q || (p.title + ' ' + p.content).toLowerCase().includes(q));
  const total = all.length;
  const pages = Math.max(1, Math.ceil(total / POSTS_PER_PAGE));
  postsPage = Math.min(Math.max(1, postsPage), pages);
  const start = (postsPage - 1) * POSTS_PER_PAGE;
  const rows = all.slice(start, start + POSTS_PER_PAGE);
  $('#posts-table tbody').innerHTML = rows.map((p, i) => {
    const nMedia = (p.media || []).length;
    return `<tr>
      <td class="col-stt">${start + i + 1}</td>
      <td>
        <div class="pt-title">${esc(p.title || '(không tên)')}</div>
        <div class="cell-sub">🕒 ${fmt(p.createdAt)}${nMedia ? ` · 🖼 ${nMedia}` : ''}${p.link ? ' · 🔗' : ''}</div>
      </td>
      <td class="col-act">
        <button data-view-post="${p.id}">👁 Xem</button>
        <button data-edit-post="${p.id}">✏ Sửa</button>
        <button class="danger" data-del-post="${p.id}">🗑 Xoá</button>
      </td>
    </tr>`;
  }).join('');
  $('#posts-pager').innerHTML = total ? `
    <button data-pg="prev" ${postsPage <= 1 ? 'disabled' : ''}>‹ Trước</button>
    <span>Trang ${postsPage}/${pages} · Tổng ${total} bài</span>
    <button data-pg="next" ${postsPage >= pages ? 'disabled' : ''}>Sau ›</button>` : '';
  toggleEmpty('#post-empty', total === 0);
}
$('#posts-search').addEventListener('input', (e) => { postsSearch = e.target.value; postsPage = 1; renderPosts(); });
$('#posts-pager').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pg]'); if (!b) return;
  postsPage += b.dataset.pg === 'next' ? 1 : -1;
  renderPosts();
});

// ---- Popup Thêm / Sửa bài viết ----
function renderPendingMedia() {
  $('#pe-media').textContent = pendingMedia.length ? `${pendingMedia.length} file` : 'Chưa chọn media';
  $('#pe-media-list').innerHTML = pendingMedia.map((m, i) => `<span class="chip">${esc(m.split(/[\\/]/).pop())} <a href="#" data-rm-media="${i}">✕</a></span>`).join('');
}
/**
 * Mở popup thêm/sửa bài viết.
 * @param {string|null} id     null = thêm mới
 * @param {Function} [back]    gọi khi editor đóng (mở từ popup chọn bài của campaign);
 *                             khi có `back`, bài vừa lưu được chọn luôn cho campaign.
 */
function openPostEditor(id, back) {
  editingPostId = id || null;
  fromPicker = !!back;
  const p = id ? state.posts.find(x => x.id === id) : null;
  pendingMedia = p ? (p.media || []).slice() : [];
  $('#pe-head').textContent = id ? 'Sửa bài viết' : 'Thêm bài viết';
  $('#pe-save').textContent = id ? 'Cập nhật bài viết' : 'Lưu bài viết';
  $('#pe-title').value = p ? (p.title || '') : '';
  $('#pe-content').value = p ? (p.content || '') : '';
  $('#pe-link').value = p ? (p.link || '') : '';
  renderPendingMedia();
  if (back) onModalClose('modal-postedit', back);
  openModal('modal-postedit');
}
$('#post-add-open').addEventListener('click', () => openPostEditor(null));
$('#pe-pick').addEventListener('click', async () => { pendingMedia = pendingMedia.concat(await window.api.pickMedia()); renderPendingMedia(); });
$('#pe-media-list').addEventListener('click', (e) => {
  if (e.target.dataset.rmMedia != null) { e.preventDefault(); pendingMedia.splice(+e.target.dataset.rmMedia, 1); renderPendingMedia(); }
});
$('#pe-save').addEventListener('click', async () => {
  const data = { title: $('#pe-title').value.trim(), content: $('#pe-content').value, link: $('#pe-link').value.trim(), media: pendingMedia };
  if (!data.content && !data.media.length && !data.link) return showError('Bài viết trống');
  let saved;
  if (editingPostId) await window.api.updatePost(editingPostId, data); else saved = await window.api.addPost(data);
  // Mở từ campaign: chọn luôn bài vừa thêm mới cho campaign đang soạn.
  if (fromPicker && saved) wiz.postId = saved.id;
  editingPostId = null; pendingMedia = [];
  await refresh();
  closeModal('modal-postedit'); // hook onModalClose sẽ mở lại popup chọn bài nếu cần
});
$('#pe-cancel').addEventListener('click', () => closeModal('modal-postedit'));
$('#pe-x').addEventListener('click', () => closeModal('modal-postedit'));

// ---- Thao tác trên bảng: xem / sửa / xoá ----
$('#posts-table').addEventListener('click', async (e) => {
  const v = e.target.closest('[data-view-post]'); if (v) { openPostContentModal(v.dataset.viewPost); return; }
  const ed = e.target.closest('[data-edit-post]'); if (ed) { openPostEditor(ed.dataset.editPost); return; }
  const dl = e.target.closest('[data-del-post]'); if (dl) { if (confirm('Xoá bài viết?')) { await window.api.removePost(dl.dataset.delPost); refresh(); } return; }
});

// ---- Xem nội dung bài (dùng chung content-modal) ----
function openPostContentModal(id) {
  const p = state.posts.find(x => x.id === id);
  if (!p) return;
  $('#content-title').textContent = p.title || '(không tên)';
  $('#content-sub').textContent = `🕒 ${fmt(p.createdAt)}`;
  const body = p.content || '(không có nội dung)';
  $('#content-body').textContent = p.link ? (body + '\n\n' + p.link) : body;
  $('#content-media').innerHTML = mediaHtml(p.media);
  openModal('content-modal');
}

// ================= SETTINGS: Tài khoản =================
function renderAccountsTable() {
  $('#acc-table tbody').innerHTML = state.accounts.map((a, i) => `
    <tr>
      <td class="col-stt">${i + 1}</td>
      <td><b>${esc(a.name)}</b>${a.proxy ? `<div class="acc-proxy" title="${esc(a.proxy)}">🌐 ${esc(proxyLabel(a.proxy))}</div>` : '<div class="acc-proxy none">🌐 không proxy</div>'}</td>
      <td><span class="badge ${a.loggedIn ? 'on' : 'off'}">${a.loggedIn ? 'Đã đăng nhập' : 'Chưa đăng nhập'}</span></td>
      <td class="cell-sub">${esc(a.note)}</td>
      <td class="col-act-acc">
        <button data-login="${a.id}">Đăng nhập</button>
        <button data-fetch="${a.id}">Lấy nhóm</button>
        <button data-check="${a.id}">Kiểm tra</button>
        ${a.proxy ? `<button data-proxy-test="${a.id}">Test proxy</button>` : ''}
        <button data-edit-acc="${a.id}">Sửa</button>
        <button class="danger" data-del-acc="${a.id}">Xoá</button>
      </td>
    </tr>`).join('');
  toggleEmpty('#acc-empty', state.accounts.length === 0);
}

// ---- Popup Thêm / Sửa tài khoản ----
let editingAccId = null;
function openAccountEditor(id) {
  editingAccId = id || null;
  const a = id ? state.accounts.find(x => x.id === id) : null;
  $('#ae-head').textContent = id ? 'Sửa tài khoản' : 'Thêm tài khoản';
  $('#ae-name').value = a ? (a.name || '') : '';
  $('#ae-note').value = a ? (a.note || '') : '';
  $('#ae-proxy').value = a ? (a.proxy || '') : '';
  $('#ae-proxy-status').textContent = '';
  $('#ae-cookie').value = '';
  $('#ae-cookie-status').textContent = '';
  $('#ae-hint').classList.toggle('hidden', !!id); // ẩn gợi ý đăng nhập khi đang sửa
  openModal('modal-accedit');
}
// Kiểm tra định dạng proxy phía client (rỗng = không dùng proxy, vẫn hợp lệ).
function validProxy(str) {
  if (!str) return true;
  let rest = String(str).trim();
  const m = rest.match(/^(https?|socks5|socks4):\/\/(.*)$/i);
  if (m) rest = m[2];
  const p = rest.split(':');
  return p.length >= 2 && !!p[0] && /^\d+$/.test((p[1] || '').trim());
}
// Rút gọn proxy để hiển thị: chỉ host:port (ẩn user:pass).
function proxyLabel(str) {
  if (!str) return '';
  let rest = String(str).trim();
  const m = rest.match(/^(https?|socks5|socks4):\/\/(.*)$/i);
  if (m) rest = m[2];
  const p = rest.split(':');
  return p.length >= 2 ? `${p[0]}:${p[1]}${p.length >= 3 ? ' 🔑' : ''}` : '';
}
$('#acc-add-open').addEventListener('click', () => openAccountEditor(null));
$('#ae-save').addEventListener('click', async () => {
  const name = $('#ae-name').value.trim();
  if (!name) return showError('Nhập tên tài khoản');
  const note = $('#ae-note').value.trim();
  const proxy = $('#ae-proxy').value.trim();
  if (!validProxy(proxy)) return showError('Sai định dạng proxy. Dùng: ip:port:username:password (hoặc ip:port).');
  if (editingAccId) await window.api.updateAccount(editingAccId, { name, note, proxy });
  else await window.api.addAccount({ name, note, proxy });
  closeModal('modal-accedit'); editingAccId = null;
  refresh();
});
// Kiểm tra proxy: lưu tài khoản (dùng đúng proxy vừa nhập) rồi mở trình duyệt ẩn đọc IP.
$('#ae-test').addEventListener('click', async () => {
  const proxy = $('#ae-proxy').value.trim();
  if (!proxy) return showError('Chưa nhập proxy để kiểm tra.');
  if (!validProxy(proxy)) return showError('Sai định dạng proxy. Dùng: ip:port:username:password (hoặc ip:port).');
  const name = $('#ae-name').value.trim() || 'Tài khoản';
  const note = $('#ae-note').value.trim();
  if (editingAccId) {
    await window.api.updateAccount(editingAccId, { name, note, proxy });
  } else {
    const a = await window.api.addAccount({ name, note, proxy });
    editingAccId = a.id;
    $('#ae-head').textContent = 'Sửa tài khoản';
    $('#ae-hint').classList.add('hidden');
  }
  const btn = $('#ae-test'); btn.disabled = true;
  $('#ae-proxy-status').textContent = '⏳ Đang kiểm tra proxy (mở trình duyệt ẩn)...';
  const r = await window.api.testAccountProxy(editingAccId);
  btn.disabled = false;
  if (r && r.ok) $('#ae-proxy-status').innerHTML = `✅ Proxy hoạt động — IP: <b>${esc(r.ip)}</b>`;
  else $('#ae-proxy-status').textContent = '❌ ' + ((r && r.error) || 'Không kiểm tra được proxy');
  await refresh();
});
// Đăng nhập bằng cookie: đảm bảo tài khoản đã tồn tại (tạo mới nếu cần) rồi nạp cookie vào profile.
$('#ae-cookie-import').addEventListener('click', async () => {
  const cookies = $('#ae-cookie').value.trim();
  if (!cookies) return showError('Chưa dán cookie. Dán chuỗi cookie hoặc JSON từ tiện ích trình duyệt.');
  const name = $('#ae-name').value.trim();
  if (!name) return showError('Nhập tên tài khoản trước khi đăng nhập bằng cookie.');
  const note = $('#ae-note').value.trim();
  const proxy = $('#ae-proxy').value.trim();
  if (proxy && !validProxy(proxy)) return showError('Sai định dạng proxy. Dùng: ip:port:username:password (hoặc ip:port).');
  if (editingAccId) {
    await window.api.updateAccount(editingAccId, { name, note, proxy });
  } else {
    const a = await window.api.addAccount({ name, note, proxy });
    editingAccId = a.id;
    $('#ae-head').textContent = 'Sửa tài khoản';
    $('#ae-hint').classList.add('hidden');
  }
  const btn = $('#ae-cookie-import'); btn.disabled = true;
  $('#ae-cookie-status').textContent = '⏳ Đang nạp cookie vào trình duyệt...';
  const r = await window.api.importAccountCookies(editingAccId, cookies);
  btn.disabled = false;
  if (r && r.ok && r.loggedIn) $('#ae-cookie-status').innerHTML = `✅ Đăng nhập bằng cookie thành công (${r.count} cookie).`;
  else if (r && r.ok) $('#ae-cookie-status').innerHTML = `⚠️ Đã nạp ${r.count} cookie nhưng <b>không thấy c_user</b> — cookie thiếu/hết hạn. Cần có ít nhất <b>c_user</b> và <b>xs</b>.`;
  else $('#ae-cookie-status').textContent = '❌ ' + ((r && r.error) || 'Không nạp được cookie');
  await refresh();
});
$('#ae-cancel').addEventListener('click', () => closeModal('modal-accedit'));
$('#ae-x').addEventListener('click', () => closeModal('modal-accedit'));

// ---- Nhập proxy hàng loạt (gán lần lượt cho các tài khoản) ----
function pbMode() { return ($$('input[name="pb-mode"]:checked')[0] || {}).value || 'empty'; }
function pbTargets() { return pbMode() === 'all' ? state.accounts.slice() : state.accounts.filter(a => !a.proxy); }
function pbLines() { return ($('#pb-input').value || '').split('\n').map(s => s.trim()).filter(Boolean); }
function renderPbPreview() {
  const lines = pbLines();
  const valid = lines.filter(validProxy);
  const invalid = lines.length - valid.length;
  const targets = pbTargets();
  const pairN = Math.min(valid.length, targets.length);
  $('#pb-preview').innerHTML = targets.length ? targets.map((acc, i) => {
    const px = i < valid.length ? valid[i] : null;
    return `<div class="pb-row ${px ? '' : 'pb-none'}">
      <span class="pb-acc">${esc(acc.name)}${acc.proxy ? ' <span class="acc-proxy" title="' + esc(acc.proxy) + '">🌐</span>' : ''}</span>
      <span class="pb-arrow">←</span>
      <span class="pb-px">${px ? esc(proxyLabel(px)) : '<i>(giữ nguyên)</i>'}</span>
    </div>`;
  }).join('') : '<span class="hint">Không có tài khoản phù hợp.</span>';
  const parts = [`${pairN} cặp sẽ gán`];
  if (valid.length > targets.length) parts.push(`${valid.length - targets.length} proxy dư`);
  if (targets.length > valid.length) parts.push(`${targets.length - valid.length} TK chưa có proxy`);
  if (invalid) parts.push(`${invalid} dòng sai định dạng (bỏ qua)`);
  $('#pb-summary').textContent = '· ' + parts.join(' · ');
}
function openProxyBulk() {
  if (!state.accounts.length) return showError('Chưa có tài khoản nào để gán proxy.');
  $('#pb-input').value = '';
  $$('input[name="pb-mode"]').forEach(r => { r.checked = r.value === 'empty'; });
  renderPbPreview();
  openModal('modal-proxybulk');
}
$('#acc-proxybulk').addEventListener('click', openProxyBulk);
$('#pb-input').addEventListener('input', renderPbPreview);
$$('input[name="pb-mode"]').forEach(r => r.addEventListener('change', renderPbPreview));
$('#pb-apply').addEventListener('click', async () => {
  const valid = pbLines().filter(validProxy);
  if (!valid.length) return showError('Chưa có proxy hợp lệ để gán.');
  const targets = pbTargets();
  const pairN = Math.min(valid.length, targets.length);
  if (!pairN) return showError('Không có tài khoản phù hợp để gán.');
  const pairs = [];
  for (let i = 0; i < pairN; i++) pairs.push({ id: targets[i].id, proxy: valid[i] });
  const r = await window.api.assignProxies(pairs);
  closeModal('modal-proxybulk');
  await refresh();
  showInfo(`✅ Đã gán proxy cho ${(r && r.updated) || 0} tài khoản.`);
});

let fetchingBtn = null;
$('#acc-table').addEventListener('click', async (e) => {
  const t = e.target;
  if (t.dataset.login) { t.textContent = 'Đang mở...'; await window.api.loginAccount(t.dataset.login); refresh(); }
  else if (t.dataset.check) { t.textContent = '...'; await window.api.checkAccount(t.dataset.check); refresh(); }
  else if (t.dataset.proxyTest) {
    const orig = t.textContent; t.disabled = true; t.textContent = 'Đang test...';
    const r = await window.api.testAccountProxy(t.dataset.proxyTest);
    t.disabled = false; t.textContent = orig;
    if (r && r.ok) showInfo(`✅ Proxy hoạt động — IP: ${r.ip}`);
    else showError((r && r.error) || 'Không kiểm tra được proxy');
  }
  else if (t.dataset.editAcc) { openAccountEditor(t.dataset.editAcc); }
  else if (t.dataset.delAcc) { if (confirm('Xoá tài khoản và profile trình duyệt?')) { await window.api.removeAccount(t.dataset.delAcc); refresh(); } }
  else if (t.dataset.fetch) {
    const orig = t.textContent; t.disabled = true; t.textContent = 'Đang lấy...'; fetchingBtn = t;
    const res = await window.api.fetchAccountGroups(t.dataset.fetch);
    fetchingBtn = null; t.disabled = false; t.textContent = orig;
    if (res && res.ok) {
      if (!res.groups.length) showInfo('Không tìm thấy nhóm nào. Có thể chưa đăng nhập / FB đổi giao diện.');
      else { openImportModal(res.groups); warnPartialFetch(res); }
    } else if (res && res.needLogin) showError('Tài khoản chưa đăng nhập. Bấm "Đăng nhập" trước.');
    else showError('Lỗi khi lấy nhóm: ' + ((res && res.error) || ''));
  }
});
window.api.onFetchProgress((p) => {
  if (!fetchingBtn) return;
  // Hiện "đã lấy / tổng FB báo" để user biết còn thiếu hay đã đủ.
  fetchingBtn.textContent = p.target ? `Đang lấy... (${p.count}/${p.target})` : `Đang lấy... (${p.count})`;
});

// ---- Modal: nhóm đã tham gia (kết quả quét) ----
let imGroups = [], imSel = new Set(), imQ = '';
function existingUrls() { return new Set(state.groups.map(g => g.url)); }
function imFiltered() { const q = imQ.toLowerCase(); return imGroups.filter(g => !q || (g.name + ' ' + g.url).toLowerCase().includes(q)); }
function openImportModal(list) {
  imGroups = list; imSel = new Set(); imQ = '';
  $('#im-search').value = ''; $('#im-cat').value = '';
  $('#im-title').textContent = `Nhóm đã tham gia (${list.length})`;
  openModal('import-modal'); renderImport();
}
function imCount() { $('#im-count').textContent = `Đã chọn ${imSel.size} · Tổng ${imGroups.length}`; }
function renderImport() {
  const have = existingUrls();
  const rows = imFiltered();
  $('#im-list').innerHTML = rows.length ? rows.map(g => {
    const ex = have.has(g.url);
    return `<label><input type="checkbox" class="imk" value="${esc(g.url)}" ${imSel.has(g.url) ? 'checked' : ''} ${ex ? 'disabled' : ''}/> ${esc(g.name)}${ex ? '<span class="im-exists">(đã có)</span>' : ''}</label>`;
  }).join('') : '<span class="hint">Không có nhóm khớp.</span>';
  imCount();
}
$('#im-search').addEventListener('input', (e) => { imQ = e.target.value; renderImport(); });
$('#im-list').addEventListener('change', (e) => { if (e.target.classList.contains('imk')) { if (e.target.checked) imSel.add(e.target.value); else imSel.delete(e.target.value); imCount(); } });
$('#im-all').addEventListener('click', () => { const have = existingUrls(); imFiltered().forEach(g => { if (!have.has(g.url)) imSel.add(g.url); }); renderImport(); });
$('#im-none').addEventListener('click', () => { imFiltered().forEach(g => imSel.delete(g.url)); renderImport(); });
function afterImportClose() {
  closeModal('import-modal');
  if (fetchFromGroups) { fetchFromGroups = false; openModal('modal-groups'); }
  if (!$('#modal-groups').classList.contains('hidden')) renderMgr();
}
$('#im-add').addEventListener('click', async () => {
  if (!imSel.size) return showError('Chưa chọn nhóm nào');
  const groups = imGroups.filter(g => imSel.has(g.url));
  const r = await window.api.addSelectedGroups(groups, $('#im-cat').value.trim());
  await refresh();
  afterImportClose();
  showInfo(`Đã thêm ${r.added} nhóm.`);
});
$('#im-close').addEventListener('click', afterImportClose);
$('#im-close2').addEventListener('click', afterImportClose);

// ================= SETTINGS: Thời gian & AI =================
function renderSettings() {
  const s = state.settings || {};
  $('#set-min').value = s.minDelaySec ?? 30;
  $('#set-max').value = s.maxDelaySec ?? 90;
  $('#set-chrome').value = s.chromePath || '';
  $('#set-headless').checked = !!s.headless;
  $('#set-typemode').value = s.typeMode === 'paste' ? 'paste' : 'type';
  $('#set-typing').value = s.typingSpeed || 'normal';
  const tc = s.typingCustom || {};
  $('#set-typing-min').value = tc.min ?? 8;
  $('#set-typing-max').value = tc.max ?? 30;
  updateTypingUI();
  const sf = s.safety || {};
  $('#saf-enabled').checked = sf.enabled !== false;
  $('#saf-post-h').value = sf.postsPerHour ?? 5;
  $('#saf-post-d').value = sf.postsPerDay ?? 20;
  $('#saf-cmt-h').value = sf.commentsPerHour ?? 10;
  $('#saf-cmt-d').value = sf.commentsPerDay ?? 40;
  $('#saf-react-h').value = sf.reactionsPerHour ?? 20;
  $('#saf-react-d').value = sf.reactionsPerDay ?? 80;
  const ai = s.ai || {}, keys = ai.keys || {}, models = ai.models || {};
  $('#ai-provider').value = ai.provider || 'offline';
  $('#ai-key-claude').value = keys.claude || ''; $('#ai-model-claude').value = models.claude || '';
  $('#ai-key-gemini').value = keys.gemini || ''; $('#ai-model-gemini').value = models.gemini || '';
  $('#ai-key-openai').value = keys.openai || ''; $('#ai-model-openai').value = models.openai || '';
  updateAiBoxes();
}
function updateAiBoxes() {
  const p = $('#ai-provider').value;
  $$('.ai-box').forEach(b => b.classList.toggle('show', b.dataset.prov === p));
}
$('#ai-provider').addEventListener('change', updateAiBoxes);
// Chế độ 'paste' không cần tốc độ gõ → ẩn phần tốc độ; ô custom chỉ hiện khi tốc độ = 'custom'.
function updateTypingUI() {
  const paste = $('#set-typemode').value === 'paste';
  $('#set-typing-wrap').classList.toggle('hidden', paste);
  $('#set-typing-custom').classList.toggle('hidden', paste || $('#set-typing').value !== 'custom');
}
$('#set-typemode').addEventListener('change', updateTypingUI);
$('#set-typing').addEventListener('change', updateTypingUI);
$('#set-save').addEventListener('click', async () => {
  const tMin = Math.max(0, Math.floor(+$('#set-typing-min').value) || 0);
  const tMax = Math.max(tMin, Math.floor(+$('#set-typing-max').value) || 0);
  await window.api.saveSettings({
    minDelaySec: +$('#set-min').value, maxDelaySec: +$('#set-max').value,
    chromePath: $('#set-chrome').value.trim(), headless: $('#set-headless').checked,
    typeMode: $('#set-typemode').value,
    typingSpeed: $('#set-typing').value,
    typingCustom: { min: tMin, max: tMax }
  });
  showInfo('Đã lưu cài đặt');
});
$('#saf-save').addEventListener('click', async () => {
  const num = (id, d) => { const v = Math.max(0, Math.floor(+$(id).value)); return Number.isFinite(v) ? v : d; };
  await window.api.saveSettings({
    safety: {
      enabled: $('#saf-enabled').checked,
      postsPerHour: num('#saf-post-h', 5), postsPerDay: num('#saf-post-d', 20),
      commentsPerHour: num('#saf-cmt-h', 10), commentsPerDay: num('#saf-cmt-d', 40),
      reactionsPerHour: num('#saf-react-h', 20), reactionsPerDay: num('#saf-react-d', 80)
    }
  });
  await refresh();
  showInfo('✅ Đã lưu giới hạn an toàn.');
});
$('#ai-save').addEventListener('click', async () => {
  await window.api.saveSettings({
    ai: {
      provider: $('#ai-provider').value,
      keys: { claude: $('#ai-key-claude').value.trim(), gemini: $('#ai-key-gemini').value.trim(), openai: $('#ai-key-openai').value.trim() },
      models: {
        claude: $('#ai-model-claude').value.trim() || 'claude-3-5-sonnet-latest',
        gemini: $('#ai-model-gemini').value.trim() || 'gemini-1.5-flash',
        openai: $('#ai-model-openai').value.trim() || 'gpt-4o-mini'
      }
    }
  });
  showInfo('Đã lưu cấu hình AI'); refresh();
});

// ================= Modal: xem/sửa nội dung đã tạo (theo nhóm) =================
let spinItems = [], spinContent = '', spinOnConfirm = null;
// Mở modal với nội dung có sẵn (không tự sinh). Cho phép sửa & tạo lại từng bản.
// Mỗi bài giữ cờ `ai` (thừa hưởng từ campaign) + `source` (bài gốc lúc tạo campaign):
//  - ai=true  => "Tạo lại" gọi AI sinh biến thể mới.
//  - ai=false => "Tạo lại" chỉ lấy lại nguyên bài gốc (KHÔNG gọi AI).
function openSavedContentModal({ title, method, items, sourceContent, onConfirm }) {
  spinContent = sourceContent || '';
  spinOnConfirm = onConfirm;
  spinItems = items.map(it => ({ group: it.group, content: it.content || '', ai: !!it.ai, source: it.source != null ? it.source : (sourceContent || '') }));
  const anyAi = spinItems.some(it => it.ai);
  $('#spin-title').textContent = title || 'Nội dung theo nhóm';
  $('#spin-method').textContent = (method ? `${method} · ` : '') + 'Sửa lại từng bản nếu cần rồi bấm Lưu.';
  $('#spin-confirm').textContent = '💾 Lưu nội dung';
  $('#spin-regen').textContent = anyAi ? '🔄 Tạo lại tất cả' : '↺ Lấy lại bài gốc tất cả';
  openModal('spin-modal');
  renderSpinList();
}
function renderSpinList() {
  $('#spin-list').innerHTML = spinItems.map((it, i) => {
    const modeTag = it.ai ? `<span class="spin-mode ai">✨ AI</span>` : `<span class="spin-mode orig">📄 Bài gốc</span>`;
    const regenLabel = it.ai ? '🔄 Tạo lại (AI)' : '↺ Lấy bài gốc';
    return `
    <div class="spin-item">
      <div class="spin-head">
        <span class="spin-grp">${i + 1}. ${esc(it.group.name)} ${modeTag}</span>
        <span class="spin-status" data-status="${i}"></span>
        <button data-regen="${i}">${regenLabel}</button>
      </div>
      <textarea data-idx="${i}">${esc(it.content)}</textarea>
    </div>`;
  }).join('');
}
function setSpinStatus(i, msg) { const el = $(`.spin-status[data-status="${i}"]`); if (el) el.textContent = msg || ''; }
function setSpinText(i, val) { const ta = $(`textarea[data-idx="${i}"]`); if (ta) ta.value = val; }
$('#spin-list').addEventListener('input', (e) => { if (e.target.dataset.idx != null) spinItems[+e.target.dataset.idx].content = e.target.value; });
// Tạo lại 1 bài (không re-render toàn bộ để giữ dòng trạng thái đang hiển thị)
$('#spin-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-regen]');
  if (!btn) return;
  const i = +btn.dataset.regen;
  const it = spinItems[i];
  const src = it.source || spinContent || '';
  if (!it.ai) {
    // Bài không dùng AI => lấy lại nguyên bài gốc lúc tạo campaign
    it.content = src;
    setSpinText(i, src);
    setSpinStatus(i, '✓ Đã lấy lại bài gốc');
    return;
  }
  // Bài dùng AI => sinh biến thể mới, hiển thị trạng thái đang tạo
  btn.disabled = true;
  setSpinStatus(i, '⏳ Đang tạo bằng AI…');
  const r = await window.api.spinGenerate(src, 1);
  btn.disabled = false;
  if (r && r.ok && r.variations[0]) {
    it.content = r.variations[0];
    setSpinText(i, it.content);
    setSpinStatus(i, `✓ Đã tạo bằng AI (${r.method || 'AI'})`);
  } else {
    setSpinStatus(i, '⚠ Tạo lại lỗi, giữ nội dung cũ');
    showError('Tạo lại bằng AI lỗi: ' + ((r && r.error) || 'không rõ'));
  }
});
// Tạo lại TẤT CẢ: bài AI => sinh mới bằng AI; bài gốc => lấy lại nội dung gốc
$('#spin-regen').addEventListener('click', async () => {
  const btn = $('#spin-regen');
  // trước tiên khôi phục bài gốc cho các bản không AI
  spinItems.forEach((it, i) => { if (!it.ai) { it.content = it.source || spinContent || ''; } });
  const aiIdx = spinItems.map((it, i) => it.ai ? i : -1).filter(i => i >= 0);
  if (!aiIdx.length) {
    renderSpinList();
    $('#spin-method').textContent = '✓ Đã lấy lại nội dung bài gốc cho tất cả.';
    return;
  }
  btn.disabled = true;
  $('#spin-method').textContent = '⏳ Đang tạo lại các bài AI bằng AI…';
  const r = await window.api.spinGenerate(spinContent, aiIdx.length);
  btn.disabled = false;
  if (r && r.ok) {
    aiIdx.forEach((idx, k) => { spinItems[idx].content = r.variations[k] || spinItems[idx].source || spinContent; });
    $('#spin-method').textContent = `✓ Đã tạo lại bằng AI (${r.method || 'AI'}).`;
  } else {
    $('#spin-method').textContent = '⚠ Tạo lại bằng AI lỗi.';
    showError('Tạo lại tất cả lỗi: ' + ((r && r.error) || 'không rõ'));
  }
  renderSpinList();
});
function closeSpin() { closeModal('spin-modal'); spinOnConfirm = null; }
$('#spin-x').addEventListener('click', closeSpin);
$('#spin-cancel').addEventListener('click', closeSpin);
$('#spin-confirm').addEventListener('click', () => { const vars = spinItems.map(it => it.content); const cb = spinOnConfirm; closeSpin(); if (cb) cb(vars); });

// ================= HISTORY =================
const hisFilter = { acc: '', status: '', from: '', to: '' }; // bộ lọc ĐÃ áp dụng (chỉ đổi khi bấm "Lọc")
let hisPage = 1, hisPageSize = 20;
const hisSelected = new Set(); // id bản ghi được tick để chạy lại (giữ qua trang/lọc)
function hisSelectedCount() { return [...hisSelected].filter(id => (state.history || []).some(h => h.id === id)).length; }
function updateRerunBtn() {
  const n = hisSelectedCount();
  const b = $('#his-rerun-sel');
  if (b) { b.disabled = n === 0; b.textContent = `▶ Chạy lại đã chọn (${n})`; }
}
const HIS_STATUS = {
  pending: { cls: 'pending', label: 'Chờ xử lý' },
  processing: { cls: 'processing', label: 'Đang xử lý' },
  success: { cls: 'success', label: 'Thành công' },
  failed: { cls: 'failed', label: 'Lỗi' },
  skipped: { cls: 'skipped', label: 'Bỏ qua' },
  // tương thích ngược dữ liệu cũ
  ok: { cls: 'success', label: 'Thành công' },
  fail: { cls: 'failed', label: 'Lỗi' }
};
const HIS_STATUS_ALIAS = { success: ['success', 'ok'], failed: ['failed', 'fail'] }; // gộp dữ liệu cũ
function filteredHistory() {
  return (state.history || []).filter(h => {
    if (hisFilter.acc && h.accountId !== hisFilter.acc) return false;
    if (hisFilter.status && !(HIS_STATUS_ALIAS[hisFilter.status] || [hisFilter.status]).includes(h.status)) return false;
    if (hisFilter.from && new Date(h.time) < new Date(hisFilter.from + 'T00:00:00')) return false;
    if (hisFilter.to && new Date(h.time) > new Date(hisFilter.to + 'T23:59:59')) return false;
    return true;
  }); // history lưu sẵn mới nhất trước (lượt đăng sau hiển thị trước)
}
function renderHistory() {
  // rebuild danh sách tài khoản nhưng giữ nguyên lựa chọn đang soạn (chưa bấm "Lọc")
  const accDraft = $('#his-acc').value || hisFilter.acc;
  $('#his-acc').innerHTML = `<option value="">Tất cả tài khoản</option>` +
    state.accounts.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('');
  $('#his-acc').value = accDraft;

  const all = filteredHistory();
  const totalRows = all.length;
  const pages = Math.max(1, Math.ceil(totalRows / hisPageSize));
  hisPage = Math.min(Math.max(1, hisPage), pages);
  const start = (hisPage - 1) * hisPageSize;
  const rows = all.slice(start, start + hisPageSize);

  $('#his-table tbody').innerHTML = rows.map(h => {
    const st = HIS_STATUS[h.status] || { cls: '', label: h.status || '' };
    const linkCell = st.cls === 'success'
      ? (h.postUrl ? `<a class="his-link" data-url="${esc(h.postUrl)}">Mở link</a>` : (h.note ? `<span class="hint" title="${esc(h.note)}">${esc(h.note)}</span>` : '—'))
      : (st.cls === 'failed'
        ? `${h.error ? `<span class="his-err" title="${esc(h.error)}">⚠ ${esc(h.error)}</span>` : '—'}${h.screenshot ? ` <a class="his-shot" data-path="${esc(h.screenshot)}" title="Mở ảnh chụp lỗi" role="button" tabindex="0" aria-label="Mở ảnh chụp lỗi">📷</a>` : ''}`
        : (st.cls === 'skipped'
          ? `<span class="hint" title="${esc(h.error || '')}">⏭ ${esc(h.error || 'Bỏ qua')}</span>`
          : '<span class="hint">…</span>'));
    return `<tr class="his-${st.cls}">
      <td class="col-check"><input type="checkbox" class="his-check" data-id="${h.id}" ${hisSelected.has(h.id) ? 'checked' : ''} aria-label="Chọn để chạy lại" /></td>
      <td class="cell-sub">${fmt(h.time)}</td>
      <td>${esc(h.postTitle || '(không tên)')}</td>
      <td class="his-content" title="${esc(h.content || '')}">${esc((h.content || '').replace(/\s+/g, ' '))}</td>
      <td>${esc(h.accountName || '')}</td>
      <td class="cell-sub">${esc(h.groupName || '')}</td>
      <td><span class="stbadge ${st.cls}">${st.label}</span></td>
      <td>${linkCell}</td>
    </tr>`;
  }).join('');

  const total = (state.history || []).length;
  $('#his-meta').textContent = `${totalRows} bản ghi${total !== totalRows ? ` / tổng ${total}` : ''}`;
  $('#his-pageinfo').textContent = totalRows ? `Trang ${hisPage}/${pages}` : '';
  $('#his-prev').disabled = hisPage <= 1;
  $('#his-next').disabled = hisPage >= pages;
  $('#his-pager-row').classList.toggle('hidden', totalRows === 0);
  toggleEmpty('#his-empty', total === 0);

  // đồng bộ ô "chọn tất cả" — chỉ tính theo các dòng ĐANG hiển thị ở trang này
  const selInPage = rows.filter(h => hisSelected.has(h.id)).length;
  const allChk = $('#his-check-all');
  if (allChk) { allChk.checked = rows.length > 0 && selInPage === rows.length; allChk.indeterminate = selInPage > 0 && selInPage < rows.length; }
  updateRerunBtn();
}
// tick từng dòng
$('#his-table').addEventListener('change', (e) => {
  const c = e.target.closest('.his-check');
  if (!c) return;
  if (c.checked) hisSelected.add(c.dataset.id); else hisSelected.delete(c.dataset.id);
  // đồng bộ ô "chọn tất cả" theo các dòng đang hiển thị (trang hiện tại)
  const boxes = [...$('#his-table').querySelectorAll('.his-check')];
  const sel = boxes.filter(b => b.checked).length;
  const allChk = $('#his-check-all');
  allChk.checked = boxes.length > 0 && sel === boxes.length;
  allChk.indeterminate = sel > 0 && sel < boxes.length;
  updateRerunBtn();
});
// chọn/bỏ tất cả — CHỈ các dòng ở trang hiện tại (sang trang sau để chọn tiếp)
$('#his-check-all').addEventListener('change', (e) => {
  [...$('#his-table').querySelectorAll('.his-check')].forEach(b => {
    if (e.target.checked) hisSelected.add(b.dataset.id); else hisSelected.delete(b.dataset.id);
  });
  renderHistory();
});
// chạy lại các bài đã chọn (mọi trạng thái)
$('#his-rerun-sel').addEventListener('click', async () => {
  const ids = [...hisSelected].filter(id => (state.history || []).some(h => h.id === id));
  if (!ids.length) return;
  if (!confirm(`Chạy lại ${ids.length} bài đã chọn?\nApp sẽ mở trình duyệt và ĐĂNG LẠI các bài này (kể cả bài đã đăng — có thể trùng).`)) return;
  hisSelected.clear();
  document.querySelector('.tab[data-tab="campaign"]').click(); // sang tab Campaign để theo dõi
  resetProgress();
  await window.api.rerunSelected(ids);
});
// Bộ lọc chỉ áp dụng khi bấm "Lọc" (các input là bản nháp cho tới lúc submit)
function applyHisFilter() {
  hisFilter.acc = $('#his-acc').value;
  hisFilter.status = $('#his-status').value;
  hisFilter.from = $('#his-from').value;
  hisFilter.to = $('#his-to').value;
  hisPage = 1;
  renderHistory();
}
$('#his-apply').addEventListener('click', applyHisFilter);
// Enter trong ô ngày cũng áp dụng cho tiện
[$('#his-from'), $('#his-to')].forEach(el => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyHisFilter(); }));
$('#his-clearfilter').addEventListener('click', () => {
  hisFilter.acc = ''; hisFilter.status = ''; hisFilter.from = ''; hisFilter.to = ''; hisPage = 1;
  $('#his-acc').value = ''; $('#his-status').value = ''; $('#his-from').value = ''; $('#his-to').value = '';
  renderHistory();
});
$('#his-pagesize').addEventListener('change', (e) => { hisPageSize = +e.target.value || 20; hisPage = 1; renderHistory(); });
$('#his-prev').addEventListener('click', () => { hisPage--; renderHistory(); });
$('#his-next').addEventListener('click', () => { hisPage++; renderHistory(); });
// Bản ghi lịch sử realtime (tạo mới 'pending' / cập nhật 'processing'→'ok'/'fail')
window.api.onHistoryRec((rec) => {
  if (!state.history) state.history = [];
  const i = state.history.findIndex(h => h.id === rec.id);
  if (i === -1) state.history.unshift(rec); else state.history[i] = rec;
  if ($('#tab-history').classList.contains('active')) renderHistory();
  if (detailCampaignId && rec.campaignId === detailCampaignId && !$('#modal-camp-detail').classList.contains('hidden')) renderCampaignDetail();
});
$('#his-table').addEventListener('click', async (e) => {
  const a = e.target.closest('.his-link');
  if (a && a.dataset.url) { window.api.openExternal(a.dataset.url); return; }
  const s = e.target.closest('.his-shot');
  if (s && s.dataset.path) {
    const r = await window.api.openFile(s.dataset.path);
    if (r && !r.ok) showError('Không mở được ảnh chụp lỗi (có thể file đã bị xoá): ' + (r.error || ''));
  }
});
$('#his-export').addEventListener('click', async () => {
  const rows = filteredHistory();
  if (!rows.length) return showError('Không có dữ liệu để xuất.');
  const r = await window.api.exportHistory(rows);
  if (r && r.ok) showInfo(`Đã xuất ${r.count} bản ghi ra file:\n${r.path}`);
});
$('#his-clear').addEventListener('click', async () => {
  if (!confirm('Xoá toàn bộ lịch sử đăng bài?')) return;
  hisSelected.clear();
  await window.api.clearHistory(); refresh();
});

// ---------- utils ----------
function toggleEmpty(id, isEmpty) { const el = $(id); if (el) el.classList.toggle('hidden', !isEmpty); }
function fmt(iso) {
  if (!iso) return '—';
  const d = new Date(iso); if (isNaN(d)) return iso;
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
/** Như `fmt` nhưng CÓ NĂM — dùng ở chỗ cần phân biệt bản ghi cách nhau nhiều tháng/năm. */
function fmtFull(iso) {
  if (!iso) return '—';
  const d = new Date(iso); if (isNaN(d)) return iso;
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
/** Định dạng version = thời điểm cập nhật gần nhất: Y-m-d H:i:s (theo giờ máy). */
function fmtVersion(iso) {
  if (!iso) return '';
  const d = new Date(iso); if (isNaN(d)) return iso;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function cronText(cron) {
  if (!cron) return '';
  const [m, h, , , dow] = cron.split(' ');
  const days = dow === '*' ? 'mỗi ngày' : dow.split(',').map(d => ({ 0: 'CN', 1: 'T2', 2: 'T3', 3: 'T4', 4: 'T5', 5: 'T6', 6: 'T7' }[d] || d)).join(',');
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} • ${days}`;
}

// ---------- Load ----------
async function refresh() {
  state = await window.api.getAll();
  fillDatalist();
  renderCampaigns();
  renderPosts();
  renderAccountsTable();
  renderSettings();
  renderHomeLog();
  renderHistory();
  renderSession();
  renderSeedCommentLib();
  updateWizard();
}

// ---- Thông báo campaign bị gián đoạn (chỉ hiện 1 lần lúc mở app) ----
function renderInterrupted(list) {
  $('#itr-list').innerHTML = list.map(c => {
    const s = c.stats;
    const left = s.pending + s.processing;
    return `<div class="itr-row">
      <div class="itr-main">
        <div class="itr-name">${esc(c.name || '(không tên)')}</div>
        <div class="cell-sub">Còn ${left}/${s.total} bài · ✅ ${s.success} · ❌ ${s.failed}${c.interruptedAt ? ' · ' + fmt(c.interruptedAt) : ''}</div>
        ${s.processing ? `<div class="itr-warn">⚠ ${s.processing} bài đang đăng dở — có thể đã lên Facebook, chạy tiếp sẽ thử lại</div>` : ''}
      </div>
      <button class="mini primary" data-itr-run="${c.id}">⏭ Chạy tiếp</button>
    </div>`;
  }).join('');
}
$('#itr-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-itr-run]');
  if (!b) return;
  const c = (state.campaigns || []).find(x => x.id === b.dataset.itrRun);
  if (c && warnNotLogged(c.accountIds || [])) return;
  closeModal('modal-interrupted');
  resetProgress();
  const r = await window.api.continueCampaign(b.dataset.itrRun);
  if (r && r.busy) showError(r.error || 'Đang có chiến dịch chạy.');
});
// Tick "không hiện lại" => lưu vào settings ngay, lần mở app sau bỏ qua thông báo.
$('#itr-mute').addEventListener('change', async (e) => {
  await window.api.saveSettings({ hideInterruptedNotice: !!e.target.checked });
  state.settings = { ...(state.settings || {}), hideInterruptedNotice: !!e.target.checked };
});
async function checkInterrupted() {
  if ((state.settings || {}).hideInterruptedNotice) return;
  const list = await window.api.listInterruptedCampaigns();
  if (!list || !list.length) return;
  $('#itr-mute').checked = false;
  renderInterrupted(list);
  openModal('modal-interrupted');
}

refresh().then(checkInterrupted);

// Version = thời điểm cập nhật gần nhất (Y-m-d H:i:s)
window.api.getAppInfo().then((info) => {
  const el = $('#app-version');
  if (el && info) el.textContent = `v ${fmtVersion(info.updatedAt)}`;
}).catch(() => {});
