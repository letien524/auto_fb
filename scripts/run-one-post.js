// Chạy thử 1 lần: đăng 1 bài vào 1 nhóm bằng ĐÚNG code path của app (Store/BrowserManager/Poster),
// để kiểm chứng luồng lấy link ở "thời gian đăng". Dùng chung dataDir với app nên tái dùng profile đã đăng nhập.
//   node scripts/run-one-post.js "<tên nhóm>"
const path = require('path');
const os = require('os');
const { Store } = require('../src/core/store.js');
const { Logger } = require('../src/core/logger.js');
const { BrowserManager } = require('../src/core/browser.js');
const { Poster } = require('../src/core/poster.js');

// Cùng thư mục dữ liệu với app (Electron `app.getPath('userData')`), theo từng hệ điều hành.
function userDataDir() {
  const home = os.homedir();
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'autofb');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'autofb');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'autofb');
}
const DATA_DIR = path.join(userDataDir(), 'store');
const groupName = process.argv[2] || 'Chạy tin';

(async () => {
  const store = new Store(DATA_DIR);
  const logger = new Logger(store, (e) => console.log(`[${e.status}] ${e.message}`));
  const bm = new BrowserManager(DATA_DIR, () => store.getSettings(), (id) => store.get('accounts', id));
  const poster = new Poster(bm, logger, DATA_DIR);

  const account = store.list('accounts').find(a => a.loggedIn);
  const group = store.list('groups').find(g => g.name === groupName);
  if (!account) throw new Error('Không có tài khoản đã đăng nhập.');
  if (!group) throw new Error(`Không thấy nhóm "${groupName}".`);

  const stamp = new Date().toISOString().slice(11, 19);
  const post = { title: 'test lấy link', content: `test lấy link bài viết ${stamp}`, link: '', media: [] };

  console.log(`→ Đăng vào "${group.name}" (${group.url}) bằng acc "${account.name}"`);
  console.log(`→ Nội dung: ${post.content}\n`);

  const res = await poster.postToGroup(account, group, post, {
    headless: store.getSettings().headless,
    onStep: (s) => console.log('   · ' + s)
  });

  console.log('\n=== KẾT QUẢ ===');
  console.log('ok      :', res.ok);
  console.log('message :', res.message);
  console.log('url     :', JSON.stringify(res.url));
  if (res.screenshot) console.log('ảnh lỗi :', res.screenshot);
  await bm.close(account.id).catch(() => {});
  process.exit(res.ok && res.url ? 0 : 1);
})().catch(e => { console.error('LỖI:', e); process.exit(2); });
