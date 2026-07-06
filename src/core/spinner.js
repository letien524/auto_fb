'use strict';

/**
 * Sinh các "biến thể" của một bài viết — mỗi nhóm một bản khác câu chữ nhưng
 * cùng ý nghĩa, để tránh đăng trùng lặp hàng loạt.
 *
 * Hai chế độ:
 *  - AI (Claude / Gemini / OpenAI): viết lại tự nhiên. Cần API key.
 *  - Offline: xử lý spintax {a|b|c} + biến thể nhẹ (emoji, khoảng trắng). Miễn phí.
 * `generate()` ưu tiên AI nếu đã cấu hình key; lỗi/thiếu key thì tự fallback offline.
 */

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

// ---- Offline spin ----
function resolveSpintax(t) {
  let prev;
  do { prev = t; t = t.replace(/\{([^{}]*)\}/g, (_, g) => pick(g.split('|'))); } while (t !== prev);
  return t;
}
const LEAD = ['', '📌 ', '🔥 ', '✅ ', '👉 ', '⭐ ', '💥 ', '🌟 '];
const TAIL = ['', ' 🙏', ' ✨', ' 😊', ' 👍', ''];

function offlineSpin(text, count) {
  const seen = new Set();
  const res = [];
  let guard = 0;
  while (res.length < count && guard < count * 30) {
    guard++;
    let v = resolveSpintax(text);
    v = pick(LEAD) + v + pick(TAIL);
    v = v.replace(/[ \t]+$/gm, '');
    if (!seen.has(v)) { seen.add(v); res.push(v); }
  }
  while (res.length < count) res.push(resolveSpintax(text)); // bí quá thì chấp nhận trùng
  return res.slice(0, count);
}

// ---- AI spin ----
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const RETRIES = 3; // số lần thử lại khi 1 request tạo biến thể bị lỗi

// Prompt tạo ĐÚNG 1 biến thể — mỗi bài viết gửi 1 request riêng.
function buildPromptOne(text) {
  return `Bạn là trợ lý viết nội dung mạng xã hội. Hãy viết lại đoạn bài đăng dưới đây thành MỘT phiên bản KHÁC nhưng GIỮ NGUYÊN ý nghĩa, thông tin, ngôn ngữ (giữ nguyên tiếng của bài gốc) và giọng điệu. Dùng cách diễn đạt/từ ngữ khác để tránh trùng lặp khi đăng lên nhiều nhóm. KHÔNG thêm hashtag hay link mới. KHÔNG đánh số, KHÔNG giải thích, CHỈ trả về đúng nội dung bài viết.

Bài gốc:
"""${text}"""`;
}

async function callClaude(apiKey, model, prompt) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: model || 'claude-3-5-sonnet-latest', max_tokens: 3000, messages: [{ role: 'user', content: prompt }] })
  });
  if (!r.ok) throw new Error('Claude API ' + r.status + ': ' + (await r.text()).slice(0, 200));
  const d = await r.json();
  return (d.content || []).map(c => c.text || '').join('');
}

async function callOpenAI(apiKey, model, prompt) {
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ model: model || 'gpt-4o-mini', temperature: 0.9, messages: [{ role: 'user', content: prompt }] })
  });
  if (!r.ok) throw new Error('OpenAI API ' + r.status + ': ' + (await r.text()).slice(0, 200));
  const d = await r.json();
  return (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '';
}

async function callGemini(apiKey, model, prompt) {
  const m = model || 'gemini-1.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.9 } })
  });
  if (!r.ok) throw new Error('Gemini API ' + r.status + ': ' + (await r.text()).slice(0, 200));
  const d = await r.json();
  const cand = d.candidates && d.candidates[0];
  return (cand && cand.content && cand.content.parts || []).map(p => p.text || '').join('');
}

async function aiCall(provider, apiKey, model, prompt) {
  if (provider === 'claude') return callClaude(apiKey, model, prompt);
  if (provider === 'openai') return callOpenAI(apiKey, model, prompt);
  if (provider === 'gemini') return callGemini(apiKey, model, prompt);
  throw new Error('Nhà cung cấp AI không hỗ trợ: ' + provider);
}

/**
 * Tạo 1 biến thể bằng AI, tự THỬ LẠI tối đa `retries` lần nếu request lỗi hoặc trả rỗng.
 * @throws nếu vẫn thất bại sau tất cả các lần thử.
 */
async function aiSpinOne({ provider, apiKey, model, text, retries = RETRIES, onLog }) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const raw = await aiCall(provider, apiKey, model, buildPromptOne(text));
      const v = String(raw || '').trim();
      if (v) return v;
      lastErr = new Error('AI trả về rỗng');
    } catch (e) {
      lastErr = e;
    }
    if (onLog) onLog(`⚠ Tạo biến thể lỗi (lần ${attempt}/${retries}): ${lastErr.message}`);
    if (attempt < retries) await sleep(500 * attempt); // backoff tăng dần trước khi thử lại
  }
  throw lastErr || new Error('Không tạo được biến thể');
}

/**
 * Sinh `count` biến thể. Khi dùng AI: MỖI biến thể là 1 request riêng (tuần tự để tránh
 * rate limit), thử lại 3 lần nếu lỗi; bản nào thất bại sau 3 lần thì dùng Offline cho
 * riêng bản đó (không làm hỏng cả loạt). `onLog` (nếu có) nhận thông báo tiến trình/lỗi.
 * @returns {Promise<{method:string, variations:string[]}>}
 */
async function generate(settings, text, count, onLog) {
  const ai = (settings && settings.ai) || {};
  const prov = ai.provider;
  const useAI = prov && prov !== 'offline' && ai.keys && ai.keys[prov];
  if (!useAI) return { method: 'Offline', variations: offlineSpin(text, count) };

  const apiKey = ai.keys[prov];
  const model = (ai.models || {})[prov];
  const variations = [];
  let ok = 0, fallback = 0;
  for (let i = 0; i < count; i++) {
    if (onLog) onLog(`Đang tạo biến thể #${i + 1}/${count}...`);
    try {
      const v = await aiSpinOne({ provider: prov, apiKey, model, text, retries: RETRIES, onLog });
      variations.push(v); ok++;
    } catch (e) {
      variations.push(offlineSpin(text, 1)[0]); fallback++;
      if (onLog) onLog(`↩ Biến thể #${i + 1} dùng Offline sau ${RETRIES} lần thử lỗi.`);
    }
  }
  const method = fallback === 0 ? 'AI · ' + prov
    : (ok === 0 ? 'Offline (AI lỗi toàn bộ)' : `AI · ${prov} (${fallback}/${count} bản Offline)`);
  return { method, variations };
}

// ---- AI sinh comment seeding ----
// Câu seeding chung khi offline / AI lỗi (không phụ thuộc nội dung bài).
const OFFLINE_SEED = [
  'Sản phẩm nhìn ưng quá 👍', 'Giá hợp lý ghê, để mình tham khảo',
  'Shop cho xin thêm thông tin với ạ', 'Cái này đang cần luôn 😍',
  'Nhìn chất lượng thật sự', 'Đúng thứ mình đang tìm, cảm ơn shop',
  'Còn hàng không shop ơi?', 'Mẫu này hot ghê', 'Đáng tiền phết 👏',
  'Ủng hộ shop nha 🔥', 'Ai dùng qua review với ạ', 'Chốt đơn thôi 🛒',
  'Đóng gói cẩn thận, giao nhanh nữa', 'Shop uy tín, mua yên tâm',
  'Ưng từ cái nhìn đầu tiên ❤️', 'Quá tuyệt vời luôn', 'Recommend nha mọi người 😊',
  'Mẫu mã đa dạng thật', 'Trông xịn sò phết', 'Giá tốt trong tầm này'
];
function offlineSeed(count) {
  const pool = OFFLINE_SEED.slice();
  const res = [];
  let guard = 0;
  while (res.length < count && guard < count * 40) {
    guard++;
    let v = pick(pool);
    if (!res.includes(v)) res.push(v);
  }
  let i = 0;
  while (res.length < count) res.push(OFFLINE_SEED[i++ % OFFLINE_SEED.length]);
  return res.slice(0, count);
}
// Prompt: sinh `count` câu comment seeding ngắn, tự nhiên, dựa trên nội dung bài.
function buildCommentPrompt(text, count) {
  return `Bạn là người dùng Facebook bình thường đang bình luận vào một bài đăng bán hàng/nội dung dưới đây. Hãy viết ${count} câu bình luận NGẮN (mỗi câu 1 dòng), tự nhiên như người thật, đa dạng giọng điệu (khen, hỏi giá, quan tâm, xin thông tin...), tiếng Việt, có thể kèm emoji nhẹ. KHÔNG đánh số, KHÔNG giải thích. Mỗi bình luận cách nhau bằng dòng "###C###".

Nội dung bài:
"""${text}"""`;
}
function parseComments(raw, count) {
  let parts = String(raw || '').split(/###C###/g).map(s => s.trim()).filter(Boolean);
  if (parts.length < 2) parts = String(raw || '').split(/\n+/g).map(s => s.replace(/^\s*[-*\d.)\]]+\s*/, '').trim()).filter(Boolean);
  return parts.slice(0, count);
}
/**
 * Sinh `count` câu comment seeding. Ưu tiên AI (1 request), lỗi/thiếu key => offline.
 * @returns {Promise<{method:string, comments:string[]}>}
 */
async function generateComments(settings, text, count, onLog) {
  const ai = (settings && settings.ai) || {};
  const prov = ai.provider;
  const useAI = prov && prov !== 'offline' && ai.keys && ai.keys[prov] && (text || '').trim();
  if (!useAI) return { method: 'Offline', comments: offlineSeed(count) };
  const apiKey = ai.keys[prov];
  const model = (ai.models || {})[prov];
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      if (onLog) onLog(`Đang tạo ${count} comment seeding bằng AI (${prov})...`);
      const raw = await aiCall(prov, apiKey, model, buildCommentPrompt(text, count));
      let comments = parseComments(raw, count);
      if (comments.length) {
        // thiếu thì bù bằng offline cho đủ số lượng
        while (comments.length < count) comments.push(offlineSeed(1)[0]);
        return { method: 'AI · ' + prov, comments: comments.slice(0, count) };
      }
    } catch (e) {
      if (onLog) onLog(`⚠ Tạo comment lỗi (lần ${attempt}/${RETRIES}): ${e.message}`);
      if (attempt < RETRIES) await sleep(500 * attempt);
    }
  }
  return { method: 'Offline (AI lỗi)', comments: offlineSeed(count) };
}

module.exports = { generate, offlineSpin, generateComments };
