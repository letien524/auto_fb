'use strict';

const fs = require('fs');
const path = require('path');

// 20 câu comment seeding mẫu (tiếng Việt, tự nhiên) — nạp sẵn cho user chỉnh sửa.
const DEFAULT_SEED_COMMENTS = [
  'Sản phẩm nhìn chất lượng quá 👍',
  'Giá này hợp lý ghê, để mình tham khảo thêm',
  ' Shop cho mình xin thêm thông tin với ạ',
  'Nhìn ưng mắt thật sự 😍',
  'Cái này đang cần luôn, cảm ơn shop nha',
  'Hàng đẹp mà giá mềm, ủng hộ shop 🔥',
  'Bạn mình cũng vừa mua cái này, dùng ổn lắm',
  'Cho hỏi còn hàng không shop?',
  'Mẫu này đang hot đúng không mọi người',
  'Trông xịn sò phết, đáng tiền 👏',
  'Ib shop rồi nhé, phản hồi nhanh lắm',
  'Đúng thứ mình đang tìm, quá tuyệt',
  'Đã mua và rất hài lòng, recommend nha 😊',
  'Ai dùng qua cho review với ạ',
  'Giao hàng nhanh, đóng gói cẩn thận nữa',
  'Nhìn thích quá, chốt đơn thôi 🛒',
  'Chất lượng ổn áp trong tầm giá này',
  'Shop uy tín, mua yên tâm nha mọi người',
  'Mẫu mã đa dạng ghê, tha hồ chọn',
  'Ưng cái này từ cái nhìn đầu tiên luôn ❤️'
];

/**
 * Kho dữ liệu JSON đơn giản. Toàn bộ state (accounts, groups, posts,
 * schedules, logs, settings) nằm trong 1 file db.json để dễ backup.
 */
class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'db.json');
    this._data = null;
    this._ensure();
    this._load();
  }

  _ensure() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }

  _default() {
    return {
      accounts: [], // {id, name, note, proxy:'ip:port:user:pass', createdAt, loggedIn}
      groups: [],   // {id, name, url}
      posts: [],    // {id, title, content, link, media:[abs path], createdAt}
      // Chiến dịch đã lưu: {id, name, accountIds[], groupIds[], postId, aiMode,
      //   schedule:{mode,type,at,cron,name}, scheduleId, status, variations:[{groupId,content,ai}],
      //   genMethod, stats:{ok,fail,total}, lastRun, nextRun, createdAt, updatedAt}
      campaigns: [],
      // Kho câu comment seeding dùng lại giữa các campaign seeding: {id, text}
      seedComments: DEFAULT_SEED_COMMENTS.map(t => ({ id: Store.id('sc'), text: t })),
      schedules: [], // xem addSchedule
      logs: [],     // {id, time, scheduleId, accountId, groupId, groupName, status, message, screenshot}
      history: [],  // {id, time, postTitle, content, accountId, accountName, groupId, groupName, groupUrl, postUrl, status, error, screenshot}
      // snapshot chiến dịch gần nhất (để hiện lại trạng thái sau khi tắt/mở app)
      session: { active: false, status: 'idle', total: 0, done: 0, updatedAt: null, postTitle: '', accounts: [] },
      settings: {
        minDelaySec: 30,   // giãn cách tối thiểu giữa 2 group (giây)
        maxDelaySec: 90,   // giãn cách tối đa
        headless: false,   // hiện trình duyệt để theo dõi / xử lý checkpoint
        chromePath: '',    // đường dẫn Chrome thật (rỗng = tự dò); chế độ CDP
        typingSpeed: 'normal', // tốc độ gõ khi soạn bài: 'fast' | 'normal' | 'slow'
        // Giới hạn an toàn cho MỖI tài khoản (chống spam → giảm rủi ro khoá acc).
        // Đếm theo cửa sổ trượt: giờ = 60 phút gần nhất, ngày = 24 giờ gần nhất.
        safety: {
          enabled: true,
          postsPerHour: 5, postsPerDay: 20,       // đăng bài
          commentsPerHour: 10, commentsPerDay: 40, // bình luận (seeding)
          reactionsPerHour: 20, reactionsPerDay: 80 // thả cảm xúc (seeding)
        },
        ai: {
          provider: 'offline',                 // 'offline' | 'claude' | 'gemini' | 'openai'
          keys: { claude: '', gemini: '', openai: '' },
          models: {
            claude: 'claude-3-5-sonnet-latest',
            gemini: 'gemini-1.5-flash',
            openai: 'gpt-4o-mini'
          }
        }
      }
    };
  }

  _load() {
    try {
      if (fs.existsSync(this.file)) {
        this._data = JSON.parse(fs.readFileSync(this.file, 'utf-8'));
        // vá các key thiếu khi nâng cấp phiên bản
        const def = this._default();
        this._data = Object.assign(def, this._data);
        this._data.settings = Object.assign({}, def.settings, this._data.settings);
        this._data.settings.safety = Object.assign({}, def.settings.safety, this._data.settings.safety);
        this._data.settings.ai = Object.assign({}, def.settings.ai, this._data.settings.ai);
        this._data.settings.ai.keys = Object.assign({}, def.settings.ai.keys, (this._data.settings.ai || {}).keys);
        this._data.settings.ai.models = Object.assign({}, def.settings.ai.models, (this._data.settings.ai || {}).models);
      } else {
        this._data = this._default();
        this._save();
      }
    } catch (e) {
      this._data = this._default();
    }
  }

  _save() {
    fs.writeFileSync(this.file, JSON.stringify(this._data, null, 2), 'utf-8');
  }

  static id(prefix) {
    return prefix + '_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  get data() { return this._data; }

  // ---- Generic collection helpers ----
  list(coll) { return this._data[coll] || []; }

  add(coll, item) {
    this._data[coll].push(item);
    this._save();
    return item;
  }

  update(coll, id, patch) {
    const arr = this._data[coll];
    const i = arr.findIndex(x => x.id === id);
    if (i === -1) return null;
    arr[i] = Object.assign({}, arr[i], patch, { id });
    this._save();
    return arr[i];
  }

  remove(coll, id) {
    const arr = this._data[coll];
    const i = arr.findIndex(x => x.id === id);
    if (i === -1) return false;
    arr.splice(i, 1);
    this._save();
    return true;
  }

  get(coll, id) {
    return (this._data[coll] || []).find(x => x.id === id) || null;
  }

  // ---- Settings ----
  getSettings() { return this._data.settings; }
  setSettings(patch) {
    this._data.settings = Object.assign({}, this._data.settings, patch);
    this._save();
    return this._data.settings;
  }

  // ---- Logs (giữ tối đa 1000 dòng gần nhất) ----
  addLog(entry) {
    const log = Object.assign({ id: Store.id('log'), time: new Date().toISOString() }, entry);
    this._data.logs.unshift(log);
    if (this._data.logs.length > 1000) this._data.logs.length = 1000;
    this._save();
    return log;
  }

  clearLogs() {
    this._data.logs = [];
    this._save();
  }

  // ---- History (giữ tối đa 5000 bản ghi gần nhất) ----
  addHistory(entry) {
    const rec = Object.assign({ id: Store.id('his'), time: new Date().toISOString() }, entry);
    this._data.history.unshift(rec);
    if (this._data.history.length > 5000) this._data.history.length = 5000;
    this._save();
    return rec;
  }

  clearHistory() {
    this._data.history = [];
    this._save();
  }

  // ---- Session snapshot (trạng thái chiến dịch gần nhất) ----
  getSession() { return this._data.session || { active: false, status: 'idle', total: 0, done: 0, updatedAt: null, postTitle: '', accounts: [] }; }
  saveSession(snapshot) {
    this._data.session = Object.assign({}, snapshot, { updatedAt: new Date().toISOString() });
    this._save();
    return this._data.session;
  }
  clearSession() {
    this._data.session = { active: false, status: 'idle', total: 0, done: 0, updatedAt: null, postTitle: '', accounts: [] };
    this._save();
  }
}

module.exports = { Store };
