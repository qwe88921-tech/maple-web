// 帳號系統：註冊、登入、登出、角色建立/刪除（HTTP JSON API）
// 密碼使用 scrypt + 隨機鹽雜湊；登入憑證為隨機 token，資料庫只存 token 的 SHA-256
const crypto = require('crypto');
const { MAP } = require('./public/shared.js');

const SESSION_DAYS = 30;
const MAX_CHARS = 3;
const USERNAME_RE = /^[a-zA-Z0-9_]{4,16}$/;
const CHARNAME_RE = /^[\p{L}\p{N}_]{2,12}$/u;
const COLOR_RE = /^#[0-9a-f]{6}$/i;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const key = Buffer.from(keyHex, 'hex');
  const test = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), key.length);
  return crypto.timingSafeEqual(key, test);
}
const hashToken = t => crypto.createHash('sha256').update(String(t)).digest('hex');
// 用來在帳號不存在時也跑一次雜湊，避免從回應時間猜出帳號是否存在
const DUMMY_HASH = hashPassword('dummy-password');

// 簡易頻率限制：每個 IP 每分鐘最多 N 次
const buckets = new Map();
function rateLimited(ip, key, max) {
  const now = Date.now(), k = ip + '|' + key;
  let b = buckets.get(k);
  if (!b || now > b.reset) { b = { n: 0, reset: now + 60000 }; buckets.set(k, b); }
  return ++b.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k); }, 60000).unref();

function publicChar(c) {
  return { id: c.id, name: c.name, color: c.color, level: c.level, exp: c.exp, meso: c.meso, updated_at: c.updated_at };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', d => { size += d.length; if (size > 10000) { reject(new Error('TOO_LARGE')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('BAD_JSON')); } });
    req.on('error', reject);
  });
}

module.exports = function createAuth(db, hooks = {}) {
  async function createSession(accountId) {
    const token = crypto.randomBytes(32).toString('base64url');
    await db.createSession(hashToken(token), accountId, Date.now() + SESSION_DAYS * 864e5);
    return token;
  }
  async function accountFromToken(token) {
    if (!token || typeof token !== 'string' || token.length > 100) return null;
    const s = await db.getSession(hashToken(token));
    return s ? db.getAccount(s.accountId) : null;
  }

  // 回傳 true 代表這個請求是 API，已經處理完畢
  async function handle(req, res) {
    if (!req.url.startsWith('/api/')) return false;
    await route(req, res);
    return true;
  }

  async function route(req, res) {
    const url = req.url.split('?')[0];
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
    const fail = (code, msg) => reply(code, { error: msg });

    try {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');

      // ---------- 不需登入 ----------
      if (req.method === 'POST' && url === '/api/register') {
        if (rateLimited(ip, 'register', 5)) return fail(429, '註冊太頻繁，請一分鐘後再試');
        const username = String(body.username || '').trim().toLowerCase();
        const password = String(body.password || '');
        if (!USERNAME_RE.test(username)) return fail(400, '帳號需為 4～16 個英文字母、數字或底線');
        if (password.length < 6 || password.length > 64) return fail(400, '密碼長度需為 6～64 個字元');
        let id;
        try { id = await db.createAccount(username, hashPassword(password)); }
        catch (e) { if (e.message === 'EXISTS') return fail(409, '這個帳號已經有人使用'); throw e; }
        await db.touchLogin(id);
        return reply(200, { token: await createSession(id), username });
      }
      if (req.method === 'POST' && url === '/api/login') {
        if (rateLimited(ip, 'login', 10)) return fail(429, '登入嘗試太多次，請一分鐘後再試');
        const username = String(body.username || '').trim().toLowerCase();
        const password = String(body.password || '');
        const acc = await db.getAccountByName(username);
        const ok = verifyPassword(password, acc ? acc.pass_hash : DUMMY_HASH);
        if (!acc || !ok) return fail(401, '帳號或密碼錯誤');
        await db.touchLogin(acc.id);
        return reply(200, { token: await createSession(acc.id), username: acc.username });
      }

      // ---------- 需要登入 ----------
      const acc = await accountFromToken(token);
      if (!acc) return fail(401, '登入已過期，請重新登入');

      if (req.method === 'POST' && url === '/api/logout') {
        await db.deleteSession(hashToken(token));
        return reply(200, { ok: true });
      }
      if (req.method === 'GET' && url === '/api/me') {
        return reply(200, { username: acc.username });
      }
      if (req.method === 'GET' && url === '/api/characters') {
        const list = await db.listCharacters(acc.id);
        return reply(200, { characters: list.map(publicChar), max: MAX_CHARS });
      }
      if (req.method === 'POST' && url === '/api/characters') {
        if (rateLimited(ip, 'create', 10)) return fail(429, '操作太頻繁，請稍後再試');
        const name = String(body.name || '').trim();
        const color = String(body.color || '');
        if (!CHARNAME_RE.test(name)) return fail(400, '角色名稱需為 2～12 個中英文字或數字（不可有空白和符號）');
        if (!COLOR_RE.test(color)) return fail(400, '顏色格式錯誤');
        const list = await db.listCharacters(acc.id);
        if (list.length >= MAX_CHARS) return fail(400, `每個帳號最多 ${MAX_CHARS} 個角色`);
        try {
          const c = await db.createCharacter(acc.id, {
            name, color, level: 1, exp: 0, hp: 100, max_hp: 100, meso: 0,
            map: 'field1', x: MAP.spawn.x, y: MAP.spawn.y, data: {},
          });
          return reply(200, { character: publicChar(c) });
        } catch (e) { if (e.message === 'NAME_TAKEN') return fail(409, '這個角色名稱已經有人使用'); throw e; }
      }
      const del = url.match(/^\/api\/characters\/(\d+)\/delete$/);
      if (req.method === 'POST' && del) {
        if (rateLimited(ip, 'delete', 10)) return fail(429, '操作太頻繁，請稍後再試');
        if (!verifyPassword(String(body.password || ''), acc.pass_hash)) return fail(401, '密碼錯誤，無法刪除角色');
        const id = +del[1];
        if (hooks.isCharacterOnline && hooks.isCharacterOnline(id)) return fail(400, '角色目前在線上，無法刪除');
        const ok = await db.deleteCharacter(id, acc.id);
        return ok ? reply(200, { ok: true }) : fail(404, '找不到這個角色');
      }
      return fail(404, '未知的 API');
    } catch (e) {
      if (e.message === 'TOO_LARGE' || e.message === 'BAD_JSON') return fail(400, '請求格式錯誤');
      console.error('[API 錯誤]', e);
      return fail(500, '伺服器錯誤，請稍後再試');
    }
  }

  return { handle, accountFromToken, hashToken };
};
