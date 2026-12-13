// 多人連線伺服器：靜態檔案 + WebSocket
// 怪物 AI、戰鬥、經驗值、掉落物皆由伺服器運算（權威伺服器）
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { MAP, MOB_TYPES, expToNext } = require('./public/shared.js');
const createDb = require('./db.js');
const createAuth = require('./auth.js');

const db = createDb();
const auth = createAuth(db, { isCharacterOnline: id => [...players.values()].some(p => p.charId === id) });
const AUTOSAVE_MS = 30000;

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };

const server = http.createServer(async (req, res) => {
  if (await auth.handle(req, res)) return;
  let url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/') url = '/index.html';
  const file = path.normalize(path.join(PUB, url));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});
const wss = new WebSocketServer({ server });

let nextId = 1;
const players = new Map();
const drops = new Map();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function makeMob(s) {
  const T = MOB_TYPES[s.type];
  const pl = MAP.platforms[s.plat];
  const minX = s.range ? s.range[0] : pl.x + T.w / 2;
  const maxX = s.range ? s.range[1] : pl.x + pl.w - T.w / 2;
  return {
    id: nextId++, spawn: s, type: s.type, minX, maxX,
    x: minX + Math.random() * (maxX - minX), y: pl.y,
    dir: Math.random() < 0.5 ? -1 : 1, hp: T.hp, maxHp: T.hp,
    dead: false, respawnAt: 0, hurtUntil: 0, think: 0, moving: false, target: null,
  };
}
const monsters = MAP.spawns.map(makeMob);

function send(p, msg) { if (p.ws.readyState === 1) p.ws.send(JSON.stringify(msg)); }
function broadcast(msg) { const s = JSON.stringify(msg); for (const p of players.values()) if (p.ws.readyState === 1) p.ws.send(s); }
function selfStats(p) { return { hp: p.hp, maxHp: p.maxHp, level: p.level, exp: p.exp, next: expToNext(p.level), meso: p.meso }; }
function pushSelf(p) { send(p, { t: 'self', ...selfStats(p) }); }

// ================= 角色存檔 =================
function toRecord(p) {
  return { level: p.level, exp: p.exp, hp: Math.max(1, p.hp), max_hp: p.maxHp, meso: p.meso, map: p.map, x: p.x, y: p.y, data: p.data };
}
// 同一角色的存檔依序執行，避免舊資料覆蓋新資料
function savePlayer(p) {
  p.dirty = false;
  const rec = toRecord(p);
  p.saving = (p.saving || Promise.resolve()).then(() => db.saveCharacter(p.charId, rec)).catch(e => {
    p.dirty = true;
    console.error(`[存檔失敗] ${p.name}`, e.message);
  });
  return p.saving;
}
setInterval(() => { for (const p of players.values()) if (p.dirty) savePlayer(p); }, AUTOSAVE_MS);

function validPos(x, y) { return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= MAP.width && y >= 0 && y <= MAP.height; }

async function joinGame(ws, m) {
  const acc = await auth.accountFromToken(m.token);
  if (!acc) return { error: 'auth', text: '登入已過期，請重新登入' };
  const c = await db.getCharacter(+m.charId);
  if (!c || c.account_id !== acc.id) return { error: 'char', text: '找不到這個角色' };

  // 同一帳號重複登入：先把舊連線的進度存好，再踢掉
  for (const old of [...players.values()]) {
    if (old.accountId !== acc.id) continue;
    old.kicked = true;
    players.delete(old.id);
    await savePlayer(old);
    if (old.ws.readyState === 1) {
      old.ws.send(JSON.stringify({ t: 'kicked', text: '你的帳號已在其他地方登入' }));
      old.ws.close();
    }
    broadcast({ t: 'sys', text: `${old.name} 離開了遊戲` });
  }
  if (ws.readyState !== 1) return null;

  const saved = await db.getCharacter(c.id); // 重新讀取，確保拿到剛存好的最新資料
  if (!saved) return { error: 'char', text: '找不到這個角色' };
  const pos = validPos(saved.x, saved.y) ? { x: saved.x, y: saved.y } : { ...MAP.spawn };
  return {
    player: {
      id: nextId++, ws, accountId: acc.id, charId: saved.id,
      name: saved.name, color: saved.color,
      x: pos.x, y: pos.y, dir: 1, anim: 'stand', map: saved.map,
      hp: Math.max(1, saved.hp), maxHp: saved.max_hp, level: saved.level, exp: saved.exp, meso: saved.meso,
      data: saved.data || {},
      invulnUntil: 0, lastAtk: 0, lastChat: 0, lastHurt: 0, dirty: false,
    },
  };
}

wss.on('connection', ws => {
  let me = null, joining = false;
  ws.on('message', async raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!me) {
      if (m.t !== 'join' || joining) return;
      joining = true;
      let r;
      try { r = await joinGame(ws, m); }
      catch (e) { console.error('[進入遊戲失敗]', e); r = { error: 'server', text: '伺服器錯誤，請稍後再試' }; }
      joining = false;
      if (!r) return;
      if (r.error) { ws.send(JSON.stringify({ t: 'error', code: r.error, text: r.text })); ws.close(); return; }
      me = r.player;
      players.set(me.id, me);
      send(me, { t: 'welcome', id: me.id, x: me.x, y: me.y, self: selfStats(me) });
      broadcast({ t: 'sys', text: `${me.name} 進入了遊戲` });
      return;
    }
    switch (m.t) {
      case 'pos': {
        const x = +m.x, y = +m.y;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        // 簡易防瞬移：單次封包移動距離過大就拉回
        if (Math.abs(x - me.x) > 90 || Math.abs(y - me.y) > 140) { send(me, { t: 'correct', x: me.x, y: me.y }); return; }
        me.x = clamp(x, 0, MAP.width); me.y = clamp(y, 0, MAP.height);
        me.dir = m.dir < 0 ? -1 : 1;
        me.anim = ['stand', 'walk', 'jump', 'climb'].includes(m.anim) ? m.anim : 'stand';
        me.dirty = true;
        break;
      }
      case 'atk': doAttack(me); break;
      case 'pick': doPick(me); break;
      case 'chat': {
        const text = String(m.text || '').trim().slice(0, 80);
        const now = Date.now();
        if (!text || now - me.lastChat < 500) return;
        me.lastChat = now;
        broadcast({ t: 'chat', id: me.id, name: me.name, text });
        break;
      }
    }
  });
  ws.on('close', () => {
    if (!me || me.kicked) return;
    players.delete(me.id);
    savePlayer(me);
    broadcast({ t: 'sys', text: `${me.name} 離開了遊戲` });
  });
});

function doAttack(p) {
  const now = Date.now();
  if (now - p.lastAtk < 380 || p.anim === 'climb') return;
  p.lastAtk = now;
  broadcast({ t: 'fx', kind: 'atk', id: p.id });
  const x1 = p.dir > 0 ? p.x - 10 : p.x - 95;
  const x2 = p.dir > 0 ? p.x + 95 : p.x + 10;
  let best = null, bd = Infinity;
  for (const m of monsters) {
    if (m.dead) continue;
    const T = MOB_TYPES[m.type];
    if (m.x + T.w / 2 < x1 || m.x - T.w / 2 > x2) continue;
    if (m.y - T.h > p.y || m.y < p.y - 60) continue;
    const d = Math.abs(m.x - p.x);
    if (d < bd) { bd = d; best = m; }
  }
  if (!best) return;
  const T = MOB_TYPES[best.type];
  const crit = Math.random() < 0.15;
  const dmg = Math.round((10 + p.level * 4) * (0.8 + Math.random() * 0.4) * (crit ? 1.6 : 1));
  best.hp -= dmg;
  best.hurtUntil = now + 350;
  best.target = p.id;
  best.x = clamp(best.x + p.dir * 12, best.minX, best.maxX);
  broadcast({ t: 'dmg', x: best.x, y: best.y - T.h - 10, n: dmg, crit, kind: 'mob' });
  if (best.hp <= 0) killMob(best, p);
}

function killMob(m, p) {
  const T = MOB_TYPES[m.type];
  m.dead = true; m.hp = 0; m.respawnAt = Date.now() + 7000; m.target = null;
  broadcast({ t: 'fx', kind: 'die', mid: m.id });
  gainExp(p, T.exp);
  const id = nextId++;
  const amount = T.meso[0] + Math.floor(Math.random() * (T.meso[1] - T.meso[0] + 1));
  drops.set(id, { id, x: m.x, y: m.y, amount, expire: Date.now() + 60000 });
}

function gainExp(p, n) {
  p.exp += n;
  let up = false;
  while (p.exp >= expToNext(p.level)) { p.exp -= expToNext(p.level); p.level++; p.maxHp += 25; p.hp = p.maxHp; up = true; }
  p.dirty = true;
  if (up) {
    broadcast({ t: 'fx', kind: 'lvl', id: p.id });
    broadcast({ t: 'sys', text: `恭喜 ${p.name} 升到 ${p.level} 等！` });
    savePlayer(p); // 升級是重要進度，立即存檔
  }
  pushSelf(p);
}

function doPick(p) {
  for (const d of drops.values()) {
    if (Math.abs(d.x - p.x) < 40 && Math.abs(d.y - p.y) < 30) {
      drops.delete(d.id);
      p.meso += d.amount;
      p.dirty = true;
      pushSelf(p);
      send(p, { t: 'sys', text: `獲得 ${d.amount} 金幣` });
      return;
    }
  }
}

function updateMobs(now, dt) {
  for (const m of monsters) {
    const T = MOB_TYPES[m.type];
    if (m.dead) {
      if (now >= m.respawnAt) Object.assign(m, makeMob(m.spawn), { id: m.id });
      continue;
    }
    if (now < m.hurtUntil) { m.moving = false; continue; }
    const tgt = m.target && players.get(m.target);
    if (tgt && Math.abs(tgt.y - m.y) < 90 && Math.abs(tgt.x - m.x) < 450) {
      m.dir = tgt.x > m.x ? 1 : -1;
      m.moving = Math.abs(tgt.x - m.x) > 6;
    } else {
      m.target = null;
      if (now >= m.think) {
        m.think = now + 1000 + Math.random() * 2500;
        m.moving = Math.random() < 0.6;
        if (Math.random() < 0.5) m.dir *= -1;
      }
    }
    if (m.moving) {
      m.x += m.dir * T.speed * (m.target ? 1.6 : 1) * dt;
      if (m.x < m.minX) { m.x = m.minX; if (!m.target) m.dir = 1; }
      if (m.x > m.maxX) { m.x = m.maxX; if (!m.target) m.dir = -1; }
    }
  }
}

function updateContacts(now) {
  for (const p of players.values()) {
    if (now < p.invulnUntil) continue;
    for (const m of monsters) {
      if (m.dead) continue;
      const T = MOB_TYPES[m.type];
      if (Math.abs(p.x - m.x) < T.w / 2 + 12 && p.y > m.y - T.h && p.y - 55 < m.y) {
        const dmg = Math.max(1, Math.round(T.atk * (0.85 + Math.random() * 0.3)));
        p.hp -= dmg; p.invulnUntil = now + 1500; p.lastHurt = now; p.dirty = true;
        broadcast({ t: 'dmg', x: p.x, y: p.y - 70, n: dmg, kind: 'player' });
        if (p.hp <= 0) {
          p.hp = p.maxHp; p.exp = Math.floor(p.exp * 0.9);
          p.x = MAP.spawn.x; p.y = MAP.spawn.y;
          send(p, { t: 'respawn', x: p.x, y: p.y });
          send(p, { t: 'sys', text: '你倒下了…已在村莊復活（損失 10% 經驗）' });
        } else {
          send(p, { t: 'hurt', kb: p.x < m.x ? -1 : 1 });
        }
        pushSelf(p);
        break;
      }
    }
  }
}

// 遊戲邏輯 30Hz
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  updateMobs(now, (now - lastTick) / 1000);
  updateContacts(now);
  lastTick = now;
}, 1000 / 30);

// 自然回血
setInterval(() => {
  const now = Date.now();
  for (const p of players.values()) {
    if (p.hp < p.maxHp && now - p.lastHurt > 4000) { p.hp = Math.min(p.maxHp, p.hp + 3 + p.level); pushSelf(p); }
  }
}, 3000);

// 狀態廣播 20Hz
setInterval(() => {
  const now = Date.now();
  for (const [id, d] of drops) if (now > d.expire) drops.delete(id);
  broadcast({
    t: 's',
    p: [...players.values()].map(p => ({ id: p.id, name: p.name, color: p.color, x: p.x, y: p.y, dir: p.dir, anim: p.anim, hp: p.hp, maxHp: p.maxHp, level: p.level, inv: now < p.invulnUntil })),
    m: monsters.map(m => ({ id: m.id, type: m.type, x: Math.round(m.x), y: m.y, dir: m.dir, hp: m.hp, maxHp: m.maxHp, dead: m.dead, mv: m.moving, hurt: now < m.hurtUntil })),
    d: [...drops.values()].map(d => ({ id: d.id, x: d.x, y: d.y })),
  });
}, 50);

// ================= 啟動與關閉 =================
// 雲端平台重新部署或休眠前會送出 SIGTERM：先把所有線上角色存檔再關閉
let shuttingDown = false;
async function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`收到 ${sig}，儲存 ${players.size} 位線上玩家的資料…`);
  broadcast({ t: 'sys', text: '伺服器維護中，你的進度已自動儲存' });
  try {
    await Promise.all([...players.values()].map(savePlayer));
    await db.close();
  } catch (e) { console.error('[關閉時存檔失敗]', e); }
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

db.init().then(() => {
  server.listen(PORT, () => console.log(`伺服器已啟動：http://localhost:${PORT}（資料儲存：${db.kind}）`));
}).catch(e => {
  console.error('資料庫初始化失敗：', e.message);
  process.exit(1);
});
