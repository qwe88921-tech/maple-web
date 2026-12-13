// 前端：輸入、本地物理預測、渲染、網路同步
const cvs = document.getElementById('game');
let ctx = cvs.getContext('2d');
const W = cvs.width, H = cvs.height;

let ws = null, myId = null, me = null, self = {};
const others = new Map();   // 所有玩家（含自己）的伺服器狀態
const mobs = new Map();
let drops = [];
const floaters = [];
const effects = [];
const bubbles = new Map();
const keys = {};
let chatting = false, tick = 0, lastAtk = 0, lastPick = 0;
const cam = { x: 0, y: 0 };

// ================= 帳號、角色選擇 =================
const $ = id => document.getElementById(id);
const COLORS = ['#4a90e2', '#e2574a', '#3fbf6a', '#b05ae0', '#f0a030', '#2bc4c4'];
const SCREENS = ['authScreen', 'charScreen', 'createScreen', 'loading'];
let token = localStorage.getItem('mw_token');
let pickedColor = COLORS[0], regMode = false, charList = [], maxChars = 3, selectedChar = null;
let currentChar = null, leaving = false, fatal = false, retryTimer = null;

function showScreen(id) { for (const s of SCREENS) $(s).classList.toggle('hidden', s !== id); }
function setMsg(id, text, ok) { $(id).textContent = text || ''; $(id).classList.toggle('ok', !!ok); }

async function api(path, method = 'GET', body) {
  try {
    const r = await fetch(path, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, data, error: data.error || (r.ok ? '' : `錯誤 (${r.status})`) };
  } catch {
    return { ok: false, status: 0, data: {}, error: '無法連線到伺服器，請稍後再試' };
  }
}

// ----- 登入 / 註冊 -----
function setRegMode(on) {
  regMode = on;
  $('tabLogin').classList.toggle('on', !on); $('tabReg').classList.toggle('on', on);
  $('password2').classList.toggle('hidden', !on); $('regHint').classList.toggle('hidden', !on);
  $('authBtn').textContent = on ? '註冊並登入' : '登入';
  $('password').autocomplete = on ? 'new-password' : 'current-password';
  setMsg('authMsg', '');
}
$('tabLogin').onclick = () => setRegMode(false);
$('tabReg').onclick = () => setRegMode(true);
$('authForm').onsubmit = async e => {
  e.preventDefault();
  const username = $('username').value.trim(), password = $('password').value;
  if (!username || !password) return setMsg('authMsg', '請輸入帳號和密碼');
  if (regMode && password !== $('password2').value) return setMsg('authMsg', '兩次輸入的密碼不一樣');
  $('authBtn').disabled = true; setMsg('authMsg', '處理中…', true);
  const r = await api(regMode ? '/api/register' : '/api/login', 'POST', { username, password });
  $('authBtn').disabled = false;
  if (!r.ok) return setMsg('authMsg', r.error);
  token = r.data.token; localStorage.setItem('mw_token', token);
  $('password').value = $('password2').value = '';
  setMsg('authMsg', '');
  showCharSelect(r.data.username);
};
async function logout() {
  leaveGame(true);
  if (token) api('/api/logout', 'POST');
  token = null; localStorage.removeItem('mw_token');
  setRegMode(false); showScreen('authScreen');
}
$('logoutBtn').onclick = logout;
$('logoutBtn2').onclick = logout;

// ----- 角色選擇 -----
async function showCharSelect(username, msg) {
  showScreen('charScreen');
  setMsg('charMsg', msg || '讀取角色中…', !msg);
  if (username) $('accName').textContent = username;
  else api('/api/me').then(r => { if (r.ok) $('accName').textContent = r.data.username; });
  const r = await api('/api/characters');
  if (r.status === 401) { token = null; localStorage.removeItem('mw_token'); showScreen('authScreen'); return setMsg('authMsg', r.error); }
  if (!r.ok) return setMsg('charMsg', r.error);
  charList = r.data.characters; maxChars = r.data.max;
  if (!charList.some(c => c.id === (selectedChar && selectedChar.id))) selectedChar = charList[0] || null;
  else selectedChar = charList.find(c => c.id === selectedChar.id);
  if (!msg) setMsg('charMsg', '');
  renderSlots();
}
function renderSlots() {
  const box = $('slots'); box.innerHTML = '';
  for (let i = 0; i < maxChars; i++) {
    const c = charList[i];
    const el = document.createElement('div');
    if (c) {
      el.className = 'slot' + (selectedChar && selectedChar.id === c.id ? ' sel' : '');
      const pv = document.createElement('canvas'); pv.width = 110; pv.height = 100;
      drawPreview(pv, c.color, c.name);
      el.appendChild(pv);
      el.insertAdjacentHTML('beforeend', `<div class="lv">Lv. ${c.level}</div><div class="ms">💰 ${c.meso.toLocaleString()} 金幣</div>`);
      el.onclick = () => { selectedChar = c; renderSlots(); };
      el.ondblclick = () => enterGame(c);
    } else {
      el.className = 'slot empty';
      el.innerHTML = '<div class="plus">＋</div><div>建立角色</div>';
      el.onclick = openCreate;
    }
    box.appendChild(el);
  }
  $('playBtn').disabled = !selectedChar;
  $('delBtn').disabled = !selectedChar;
}
function drawPreview(cv, color, name) {
  const main = ctx; ctx = cv.getContext('2d');
  try { drawChar(cv.width / 2, 72, 1, color, 'stand', 0, -1, name); } finally { ctx = main; }
}
$('playBtn').onclick = () => selectedChar && enterGame(selectedChar);
$('delBtn').onclick = async () => {
  if (!selectedChar) return;
  const pw = prompt(`確定要刪除「${selectedChar.name}」(Lv.${selectedChar.level}) 嗎？\n刪除後無法復原！\n\n請輸入帳號密碼確認：`);
  if (!pw) return;
  const r = await api(`/api/characters/${selectedChar.id}/delete`, 'POST', { password: pw });
  if (!r.ok) return setMsg('charMsg', r.error);
  selectedChar = null;
  showCharSelect(null, '角色已刪除');
};

// ----- 建立角色 -----
const colorsEl = $('colors');
COLORS.forEach((c, i) => {
  const s = document.createElement('span');
  s.style.background = c; if (i === 0) s.className = 'sel';
  s.onclick = () => { pickedColor = c; [...colorsEl.children].forEach(e => e.className = ''); s.className = 'sel'; };
  colorsEl.appendChild(s);
});
function openCreate() { $('newName').value = ''; setMsg('createMsg', ''); showScreen('createScreen'); $('newName').focus(); }
$('cancelCreateBtn').onclick = () => showScreen('charScreen');
$('newName').addEventListener('keydown', e => { if (e.key === 'Enter') $('createBtn').click(); });
$('createBtn').onclick = async () => {
  const name = $('newName').value.trim();
  if (!name) return setMsg('createMsg', '請輸入角色名稱');
  $('createBtn').disabled = true;
  const r = await api('/api/characters', 'POST', { name, color: pickedColor });
  $('createBtn').disabled = false;
  if (!r.ok) return setMsg('createMsg', r.error);
  selectedChar = r.data.character;
  showCharSelect(null, `角色「${name}」建立成功！`);
};

// ----- 進入 / 離開遊戲 -----
function enterGame(c) {
  currentChar = c; leaving = false; fatal = false;
  $('loadingText').textContent = `${c.name} 進入遊戲中…`;
  showScreen('loading');
  connect();
}
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const sock = new WebSocket(`${proto}://${location.host}`);
  ws = sock;
  sock.onopen = () => sock.send(JSON.stringify({ t: 'join', token, charId: currentChar.id }));
  sock.onmessage = e => { if (ws === sock) handle(JSON.parse(e.data)); };
  sock.onclose = () => {
    if (ws !== sock || leaving || fatal || retryTimer) return;
    addLog('⚠ 與伺服器斷線，3 秒後自動重新連線…', 'sys');
    retryTimer = setTimeout(() => { retryTimer = null; if (!leaving && !fatal) connect(); }, 3000);
  };
}
function resetWorld() {
  me = null; myId = null; self = {};
  others.clear(); mobs.clear(); drops = []; floaters.length = 0; effects.length = 0; bubbles.clear();
  for (const k in keys) keys[k] = false;
  closeChat(); $('chatlog').innerHTML = '';
  $('menuBtn').classList.add('hidden'); $('gameMenu').classList.add('hidden');
}
function leaveGame(silent) {
  leaving = true;
  clearTimeout(retryTimer); retryTimer = null;
  if (ws) { ws.close(); ws = null; }
  resetWorld();
  if (!silent) showCharSelect();
}
function toggleMenu(show) { $('gameMenu').classList.toggle('hidden', !show); if (show) for (const k in keys) keys[k] = false; }
$('menuBtn').onclick = () => toggleMenu(true);
$('resumeBtn').onclick = () => toggleMenu(false);
$('toCharBtn').onclick = () => leaveGame();

// ----- 開啟網頁時：有保存的登入就直接進角色選擇 -----
setRegMode(false);
if (token) showCharSelect(); else showScreen('authScreen');

function net(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

// ================= 網路訊息 =================
function handle(m) {
  switch (m.t) {
    case 'welcome':
      myId = m.id; self = m.self;
      showScreen(null); $('menuBtn').classList.remove('hidden');
      me = { x: m.x, y: m.y, vx: 0, vy: 0, dir: 1, onGround: false, climbing: false, ropeIdx: -1, platIdx: -1, dropThrough: -1, ropeLock: 0, stun: 0, phase: 0, anim: 'stand' };
      addLog('歡迎來到楓葉冒險！按 Enter 可以聊天', 'sys');
      break;
    case 's': applyState(m); break;
    case 'self': Object.assign(self, m); break;
    case 'dmg': floaters.push({ x: m.x, y: m.y, n: m.n, crit: m.crit, kind: m.kind, t: 0 }); break;
    case 'fx':
      if (m.kind === 'atk' && m.id !== myId) { const o = others.get(m.id); if (o) o.atkAt = performance.now(); }
      if (m.kind === 'die') { const o = mobs.get(m.mid); if (o) o.dieAt = performance.now(); }
      if (m.kind === 'lvl') effects.push({ kind: 'lvl', id: m.id, t: 0 });
      break;
    case 'hurt': if (me) { me.vy = -5; me.vx = m.kb * 3.5; me.onGround = false; me.climbing = false; me.stun = 18; } break;
    case 'respawn': if (me) { me.x = m.x; me.y = m.y; me.vx = me.vy = 0; me.climbing = false; } break;
    case 'correct': if (me) { me.x = m.x; me.y = m.y; me.vx = me.vy = 0; } break;
    case 'chat': addLog(`${m.name}：${m.text}`); bubbles.set(m.id, { text: m.text, until: performance.now() + 4000 }); break;
    case 'sys': addLog(m.text, 'sys'); break;
    case 'error':
      fatal = true; resetWorld();
      if (m.code === 'auth') { token = null; localStorage.removeItem('mw_token'); showScreen('authScreen'); setMsg('authMsg', m.text); }
      else showCharSelect(null, m.text);
      break;
    case 'kicked':
      fatal = true; resetWorld(); showCharSelect(null, m.text);
      break;
  }
}

function applyState(m) {
  const seen = new Set();
  for (const p of m.p) {
    seen.add(p.id);
    let o = others.get(p.id);
    if (!o) { o = { rx: p.x, ry: p.y, atkAt: -1e9, phase: 0 }; others.set(p.id, o); }
    Object.assign(o, p);
  }
  for (const id of [...others.keys()]) if (!seen.has(id)) others.delete(id);
  for (const s of m.m) {
    let o = mobs.get(s.id);
    if (!o) { o = { rx: s.x, ry: s.y, dieAt: -1e9 }; mobs.set(s.id, o); }
    if (o.dead && !s.dead) { o.rx = s.x; o.ry = s.y; o.dieAt = -1e9; } // 重生時直接定位
    Object.assign(o, s);
  }
  drops = m.d;
}

// ================= 輸入 =================
const chatInput = document.getElementById('chatinput');
const BLOCK = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'AltLeft', 'AltRight', 'ControlLeft', 'ControlRight'];
window.addEventListener('keydown', e => {
  if (!me) return;
  if (!$('gameMenu').classList.contains('hidden')) { if (e.key === 'Escape') toggleMenu(false); return; }
  if (chatting) {
    if (e.key === 'Enter') {
      const t = chatInput.value.trim();
      if (t) net({ t: 'chat', text: t });
      chatInput.value = ''; closeChat();
    } else if (e.key === 'Escape') closeChat();
    return;
  }
  if (e.key === 'Escape') { toggleMenu(true); return; }
  if (e.key === 'Enter') { chatting = true; chatInput.style.display = 'block'; chatInput.focus(); for (const k in keys) keys[k] = false; e.preventDefault(); return; }
  if (BLOCK.includes(e.code)) e.preventDefault();
  keys[e.code] = true;
});
window.addEventListener('keyup', e => { keys[e.code] = false; if (BLOCK.includes(e.code)) e.preventDefault(); });
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
function closeChat() { chatting = false; chatInput.style.display = 'none'; chatInput.blur(); }

function addLog(text, cls) {
  const log = document.getElementById('chatlog');
  const d = document.createElement('div');
  d.textContent = text; if (cls) d.className = cls;
  log.appendChild(d);
  while (log.children.length > 8) log.removeChild(log.firstChild);
}

// ================= 更新（60Hz 固定步長） =================
function update() {
  tick++;
  if (me) {
    let inp = chatting ? {} : {
      left: keys.ArrowLeft, right: keys.ArrowRight, up: keys.ArrowUp, down: keys.ArrowDown,
      jump: keys.Space || keys.AltLeft || keys.AltRight,
    };
    if (me.stun > 0) { me.stun--; inp = {}; }
    stepPlayer(me, inp, MAP);
    me.anim = me.climbing ? 'climb' : !me.onGround ? 'jump' : Math.abs(me.vx) > 0.1 ? 'walk' : 'stand';
    if (me.anim === 'walk') me.phase += 0.25;
    if (me.anim === 'climb' && (inp.up || inp.down)) me.phase += 0.2;

    const now = performance.now();
    if (!chatting && (keys.ControlLeft || keys.ControlRight || keys.KeyX) && !me.climbing && now - lastAtk > 400) {
      lastAtk = now; me.atkAt = now; net({ t: 'atk' });
    }
    if (!chatting && keys.KeyZ && now - lastPick > 150) { lastPick = now; net({ t: 'pick' }); }
    if (tick % 3 === 0) net({ t: 'pos', x: Math.round(me.x * 10) / 10, y: Math.round(me.y * 10) / 10, dir: me.dir, anim: me.anim });
  }
  // 其他玩家與怪物位置平滑插值
  for (const o of others.values()) {
    const dx = o.x - o.rx;
    o.rx += dx * 0.25; o.ry += (o.y - o.ry) * 0.25;
    if (o.anim === 'walk' || (o.anim === 'climb' && Math.abs(o.y - o.ry) > 0.5)) o.phase += 0.25;
  }
  for (const o of mobs.values()) { o.rx += (o.x - o.rx) * 0.2; o.ry += (o.y - o.ry) * 0.2; }
  for (let i = floaters.length - 1; i >= 0; i--) { const f = floaters[i]; f.t++; f.y -= 0.7; if (f.t > 70) floaters.splice(i, 1); }
  for (let i = effects.length - 1; i >= 0; i--) { if (++effects[i].t > 100) effects.splice(i, 1); }

  if (me) {
    cam.x = Math.max(0, Math.min(MAP.width - W, me.x - W / 2));
    cam.y = Math.max(0, Math.min(MAP.height - H, me.y - H * 0.62));
  }
}

// ================= 渲染 =================
function render(t) {
  drawBackground(t);
  ctx.save();
  ctx.translate(-Math.round(cam.x), -Math.round(cam.y));
  drawMap();
  drawDrops(t);
  for (const o of mobs.values()) drawMob(o, t);
  for (const o of others.values()) {
    if (o.id === myId) continue;
    drawChar(o.rx, o.ry, o.dir, o.color, o.anim, o.phase, t - o.atkAt, `Lv.${o.level} ${o.name}`, o.inv, o.hp / o.maxHp);
    drawBubble(o.id, o.rx, o.ry, t);
  }
  if (me) {
    const o = others.get(myId);
    const inv = o && o.inv;
    drawChar(me.x, me.y, me.dir, o ? o.color : '#4a90e2', me.anim, me.phase, t - (me.atkAt || -1e9), `Lv.${self.level || 1} ${o ? o.name : ''}`, inv);
    drawBubble(myId, me.x, me.y, t);
  }
  drawEffects();
  drawFloaters();
  ctx.restore();
  drawHUD();
  drawMinimap();
}

function drawBackground(t) {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#6ec3f4'); g.addColorStop(1, '#d8f1ff');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // 雲
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (let i = 0; i < 7; i++) {
    const x = ((i * 380 + t * 0.008 - cam.x * 0.1) % (W + 300) + W + 300) % (W + 300) - 150;
    const y = 50 + (i * 53) % 140 - cam.y * 0.05;
    ctx.beginPath(); ctx.arc(x, y, 26, 0, 7); ctx.arc(x + 30, y - 12, 32, 0, 7); ctx.arc(x + 62, y, 24, 0, 7); ctx.fill();
  }
  // 遠山（視差）
  hills(0.2, '#9ad3a6', 330, 90, 0.004);
  hills(0.45, '#6fbf7e', 400, 60, 0.008);
}
function hills(f, color, base, amp, freq) {
  ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(0, H);
  const oy = base - cam.y * f * 0.6 + 120 * f;
  for (let x = 0; x <= W; x += 10) {
    const wx = x + cam.x * f;
    ctx.lineTo(x, oy - Math.sin(wx * freq) * amp - Math.sin(wx * freq * 2.7) * amp * 0.3);
  }
  ctx.lineTo(W, H); ctx.fill();
}

function drawMap() {
  for (const r of MAP.ropes) {
    ctx.strokeStyle = '#8a5a2b'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(r.x, r.y1 - 6); ctx.lineTo(r.x, r.y2); ctx.stroke();
    ctx.fillStyle = '#6b4320';
    for (let y = r.y1 + 6; y < r.y2; y += 14) ctx.fillRect(r.x - 4, y, 8, 3);
  }
  for (const p of MAP.platforms) {
    if (p.ground) {
      ctx.fillStyle = '#9b6a3c'; ctx.fillRect(p.x, p.y, p.w, MAP.height - p.y);
      ctx.fillStyle = '#86592f';
      for (let x = 0; x < p.w; x += 60) ctx.fillRect(x + 20, p.y + 30 + (x % 120 ? 20 : 0), 18, 8);
      ctx.fillStyle = '#5cb84a'; ctx.fillRect(p.x, p.y, p.w, 12);
      ctx.fillStyle = '#4a9a3a'; ctx.fillRect(p.x, p.y + 12, p.w, 4);
    } else {
      ctx.fillStyle = 'rgba(0,0,0,0.15)'; roundRect(p.x + 4, p.y + 6, p.w, 24, 8); ctx.fill();
      ctx.fillStyle = '#a8743f'; roundRect(p.x, p.y, p.w, 24, 8); ctx.fill();
      ctx.fillStyle = '#5cb84a'; roundRect(p.x - 3, p.y - 2, p.w + 6, 10, 5); ctx.fill();
    }
  }
}

function drawChar(x, y, dir, color, anim, phase, atkDt, label, inv, hpRatio) {
  if (inv && Math.floor(performance.now() / 100) % 2) ctx.globalAlpha = 0.4;
  ctx.save();
  ctx.translate(Math.round(x), Math.round(y));
  const skin = '#ffdcb5';
  if (anim === 'climb') {
    const s = Math.sin(phase) * 4;
    ctx.fillStyle = '#334'; ctx.fillRect(-9, -16 + s, 7, 16); ctx.fillRect(2, -16 - s, 7, 16);
    ctx.fillStyle = color; roundRect(-11, -38, 22, 24, 5); ctx.fill();
    ctx.fillStyle = skin; ctx.fillRect(-14, -52 - s, 6, 16); ctx.fillRect(8, -52 + s, 6, 16);
    ctx.fillStyle = shade(color, -40); ctx.beginPath(); ctx.arc(0, -50, 13, 0, 7); ctx.fill();
  } else {
    const walk = anim === 'walk' ? Math.sin(phase) * 5 : 0;
    const jump = anim === 'jump';
    ctx.fillStyle = '#334';
    ctx.fillRect(-8 + walk, -16, 7, jump ? 12 : 16);
    ctx.fillRect(1 - walk, -16, 7, 16);
    ctx.fillStyle = color; roundRect(-11, -38, 22, 24, 5); ctx.fill();
    // 頭
    ctx.fillStyle = skin; ctx.beginPath(); ctx.arc(0, -50, 13, 0, 7); ctx.fill();
    ctx.fillStyle = shade(color, -40);
    ctx.beginPath(); ctx.arc(0, -53, 13.5, Math.PI * 1.05, Math.PI * 1.95); ctx.fill();
    ctx.fillRect(-13 * dir - (dir > 0 ? 0 : 0), -56, 5 * dir, 10);
    // 眼睛
    ctx.fillStyle = '#222';
    ctx.fillRect(dir * 3 - 1, -51, 3, 5); ctx.fillRect(dir * 9 - 1, -51, 3, 5);
    // 武器
    const atk = atkDt >= 0 && atkDt < 260;
    ctx.save();
    ctx.translate(dir * 6, -28);
    let ang;
    if (atk) { const k = atkDt / 260; ang = (-2.0 + k * 3.0); }
    else ang = 0.5;
    ctx.scale(dir, 1); ctx.rotate(ang);
    ctx.fillStyle = skin; ctx.fillRect(-3, -3, 10, 6);
    ctx.fillStyle = '#6b4320'; ctx.fillRect(6, -2, 6, 4);
    ctx.fillStyle = '#dde6f0'; ctx.fillRect(12, -3, 28, 6);
    ctx.fillStyle = '#f5c542'; ctx.fillRect(10, -6, 3, 12);
    ctx.restore();
    if (atk) { // 劍光
      ctx.strokeStyle = `rgba(255,255,255,${1 - atkDt / 260})`; ctx.lineWidth = 6;
      ctx.beginPath();
      if (dir > 0) ctx.arc(6, -28, 44, -1.8, 1.0); else ctx.arc(-6, -28, 44, Math.PI - 1.0, Math.PI + 1.8);
      ctx.stroke();
    }
  }
  ctx.restore();
  ctx.globalAlpha = 1;
  // 名牌
  ctx.font = 'bold 12px sans-serif'; ctx.textAlign = 'center';
  const tw = ctx.measureText(label).width + 10;
  ctx.fillStyle = 'rgba(0,0,0,0.6)'; roundRect(x - tw / 2, y + 4, tw, 17, 4); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.fillText(label, x, y + 17);
  if (hpRatio !== undefined && hpRatio < 1) {
    ctx.fillStyle = '#300'; ctx.fillRect(x - 20, y - 72, 40, 5);
    ctx.fillStyle = '#e33'; ctx.fillRect(x - 20, y - 72, 40 * hpRatio, 5);
  }
}

function drawMob(o, t) {
  const T = MOB_TYPES[o.type];
  let alpha = 1;
  if (o.dead) { const k = (t - o.dieAt) / 500; if (k >= 1 || k < 0) return; alpha = 1 - k; }
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(Math.round(o.rx), Math.round(o.ry));
  ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.beginPath(); ctx.ellipse(0, 0, T.w / 2, 5, 0, 0, 7); ctx.fill();
  const bob = o.mv ? Math.abs(Math.sin(t / 120)) : Math.abs(Math.sin(t / 400)) * 0.3;
  if (o.type === 'slime') {
    const sq = 1 + bob * 0.15;
    ctx.fillStyle = o.hurt ? '#fff' : '#58d36b';
    ctx.beginPath(); ctx.ellipse(0, -14 * sq, 20 / sq, 15 * sq, 0, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.beginPath(); ctx.ellipse(-7, -22 * sq, 5, 3, -0.5, 0, 7); ctx.fill();
    ctx.fillStyle = '#163'; ctx.fillRect(o.dir * 4 - 2, -18 * sq, 3, 5); ctx.fillRect(o.dir * 11 - 2, -18 * sq, 3, 5);
  } else {
    const hop = bob * 8;
    ctx.fillStyle = '#5a3a1a'; ctx.fillRect(-12, -6, 9, 6); ctx.fillRect(3, -6, 9, 6);
    ctx.fillStyle = o.hurt ? '#fff' : '#f3dfb8'; roundRect(-12, -26 - hop, 24, 22, 6); ctx.fill();
    ctx.fillStyle = '#222'; ctx.fillRect(o.dir * 3 - 2, -20 - hop, 3, 5); ctx.fillRect(o.dir * 9 - 2, -20 - hop, 3, 5);
    ctx.fillStyle = o.hurt ? '#fff' : '#ef7a2a';
    ctx.beginPath(); ctx.ellipse(0, -28 - hop, 24, 17, 0, Math.PI, 0); ctx.fill();
    ctx.fillStyle = '#fff4dc';
    ctx.beginPath(); ctx.arc(-9, -36 - hop, 4, 0, 7); ctx.arc(7, -40 - hop, 5, 0, 7); ctx.arc(14, -31 - hop, 3, 0, 7); ctx.fill();
  }
  ctx.restore();
  if (!o.dead && o.hp < o.maxHp) {
    ctx.fillStyle = '#300'; ctx.fillRect(o.rx - 22, o.ry - T.h - 14, 44, 5);
    ctx.fillStyle = '#e33'; ctx.fillRect(o.rx - 22, o.ry - T.h - 14, 44 * Math.max(0, o.hp / o.maxHp), 5);
  }
}

function drawDrops(t) {
  for (const d of drops) {
    const y = d.y - 12 - Math.abs(Math.sin(t / 300 + d.id)) * 4;
    const sx = Math.abs(Math.cos(t / 250 + d.id));
    ctx.fillStyle = '#c98a00'; ctx.beginPath(); ctx.ellipse(d.x, y, 8 * sx + 1, 8, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#ffd23f'; ctx.beginPath(); ctx.ellipse(d.x, y, 6 * sx + 0.5, 6, 0, 0, 7); ctx.fill();
  }
}

function drawFloaters() {
  ctx.textAlign = 'center';
  for (const f of floaters) {
    ctx.globalAlpha = Math.min(1, (70 - f.t) / 25);
    const size = f.crit ? 30 : 24;
    ctx.font = `900 ${size}px Impact, sans-serif`;
    ctx.lineWidth = 4; ctx.strokeStyle = '#000';
    ctx.fillStyle = f.kind === 'player' ? '#c86cf0' : f.crit ? '#ff3b3b' : '#ffa02e';
    ctx.strokeText(f.n, f.x, f.y); ctx.fillText(f.n, f.x, f.y);
  }
  ctx.globalAlpha = 1;
}

function drawEffects() {
  for (const e of effects) {
    if (e.kind !== 'lvl') continue;
    const p = e.id === myId && me ? { x: me.x, y: me.y } : (() => { const o = others.get(e.id); return o && { x: o.rx, y: o.ry }; })();
    if (!p) continue;
    const k = e.t / 100;
    ctx.globalAlpha = 1 - k;
    ctx.strokeStyle = '#ffe14d'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.ellipse(p.x, p.y - 30, 30 + k * 40, 50 + k * 30, 0, 0, 7); ctx.stroke();
    ctx.font = '900 26px Impact, sans-serif'; ctx.textAlign = 'center';
    ctx.lineWidth = 5; ctx.strokeStyle = '#7a4a00'; ctx.fillStyle = '#ffe14d';
    ctx.strokeText('LEVEL UP!', p.x, p.y - 90 - k * 30); ctx.fillText('LEVEL UP!', p.x, p.y - 90 - k * 30);
    ctx.globalAlpha = 1;
  }
}

function drawBubble(id, x, y, t) {
  const b = bubbles.get(id);
  if (!b) return;
  if (t > b.until) { bubbles.delete(id); return; }
  ctx.font = '13px sans-serif'; ctx.textAlign = 'center';
  const lines = [];
  for (let i = 0; i < b.text.length; i += 16) lines.push(b.text.slice(i, i + 16));
  const w = Math.max(...lines.map(l => ctx.measureText(l).width)) + 16;
  const h = lines.length * 16 + 8;
  const top = y - 80 - h;
  ctx.fillStyle = 'rgba(255,255,255,0.95)'; ctx.strokeStyle = '#555'; ctx.lineWidth = 1;
  roundRect(x - w / 2, top, w, h, 6); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#222';
  lines.forEach((l, i) => ctx.fillText(l, x, top + 17 + i * 16));
}

function drawHUD() {
  ctx.fillStyle = 'rgba(20,24,36,0.88)'; ctx.fillRect(0, H - 52, W, 52);
  if (!me) return;
  const o = others.get(myId);
  ctx.textAlign = 'left'; ctx.font = 'bold 18px sans-serif'; ctx.fillStyle = '#ffd34d';
  ctx.fillText(`Lv.${self.level}`, 14, H - 20);
  ctx.font = '14px sans-serif'; ctx.fillStyle = '#fff';
  ctx.fillText(o ? o.name : '', 80, H - 20);
  bar(220, H - 40, 260, 14, self.hp / self.maxHp, '#e8443a', `HP ${self.hp} / ${self.maxHp}`);
  bar(220, H - 20, 260, 10, self.exp / self.next, '#f2c94c', `EXP ${self.exp} / ${self.next} (${(self.exp / self.next * 100).toFixed(1)}%)`);
  ctx.fillStyle = '#ffd34d'; ctx.font = 'bold 15px sans-serif'; ctx.textAlign = 'left';
  ctx.fillText(`💰 ${self.meso} 金幣`, 510, H - 20);
  ctx.textAlign = 'right'; ctx.fillStyle = '#9fd'; ctx.font = '13px sans-serif';
  ctx.fillText(`線上人數：${others.size}`, W - 14, H - 20);
}
function bar(x, y, w, h, r, color, label) {
  ctx.fillStyle = '#111'; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color; ctx.fillRect(x, y, w * Math.max(0, Math.min(1, r || 0)), h);
  ctx.strokeStyle = '#000'; ctx.strokeRect(x, y, w, h);
  ctx.fillStyle = '#fff'; ctx.font = `bold ${h - 2}px sans-serif`; ctx.textAlign = 'center';
  ctx.fillText(label, x + w / 2, y + h - 2);
}

function drawMinimap() {
  const mw = 200, s = mw / MAP.width, mh = MAP.height * s;
  const x0 = 10, y0 = 10;
  ctx.fillStyle = 'rgba(0,0,0,0.55)'; roundRect(x0 - 4, y0 - 4, mw + 8, mh + 22, 6); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'left';
  ctx.fillText('🍁 新手草原', x0, y0 + 9);
  const oy = y0 + 14;
  ctx.fillStyle = '#7c7';
  for (const p of MAP.platforms) ctx.fillRect(x0 + p.x * s, oy + p.y * s, p.w * s, 2);
  ctx.fillStyle = '#fc4';
  for (const r of MAP.ropes) ctx.fillRect(x0 + r.x * s, oy + r.y1 * s, 1, (r.y2 - r.y1) * s);
  for (const o of others.values()) {
    if (o.id === myId) continue;
    ctx.fillStyle = '#f55'; ctx.fillRect(x0 + o.rx * s - 2, oy + o.ry * s - 4, 4, 4);
  }
  if (me) { ctx.fillStyle = '#ff0'; ctx.fillRect(x0 + me.x * s - 2, oy + me.y * s - 4, 4, 4); }
}

// ================= 工具 =================
function roundRect(x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const c = v => Math.max(0, Math.min(255, v + amt));
  return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
}

// ================= 主迴圈 =================
let last = performance.now(), acc = 0;
function loop(t) {
  acc += Math.min(200, t - last); last = t;
  while (acc >= 1000 / 60) { update(); acc -= 1000 / 60; }
  render(t);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
