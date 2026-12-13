// 資料儲存層
// 有設定環境變數 DATABASE_URL → 使用 PostgreSQL（正式上線用，資料永久保存）
// 沒有設定 → 使用本機 data/db.json（只適合自己電腦開發測試）
const fs = require('fs');
const path = require('path');

const CHAR_FIELDS = ['name', 'color', 'level', 'exp', 'hp', 'max_hp', 'meso', 'map', 'x', 'y', 'data'];

// ---------------- PostgreSQL ----------------
function createPg(url) {
  const { Pool } = require('pg');
  const local = /localhost|127\.0\.0\.1/.test(url);
  const pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: 5 });
  const q = (sql, params) => pool.query(sql, params);

  return {
    kind: 'PostgreSQL',
    async init() {
      await q(`
        CREATE TABLE IF NOT EXISTS accounts (
          id SERIAL PRIMARY KEY,
          username TEXT NOT NULL UNIQUE,
          pass_hash TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          last_login TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE IF NOT EXISTS characters (
          id SERIAL PRIMARY KEY,
          account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          color TEXT NOT NULL,
          level INTEGER NOT NULL DEFAULT 1,
          exp INTEGER NOT NULL DEFAULT 0,
          hp INTEGER NOT NULL DEFAULT 100,
          max_hp INTEGER NOT NULL DEFAULT 100,
          meso BIGINT NOT NULL DEFAULT 0,
          map TEXT NOT NULL DEFAULT 'field1',
          x REAL,
          y REAL,
          data JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS characters_name_lower ON characters (lower(name));
        CREATE INDEX IF NOT EXISTS characters_account ON characters (account_id);
      `);
      await q('DELETE FROM sessions WHERE expires_at < now()');
    },
    async createAccount(username, passHash) {
      try {
        const r = await q('INSERT INTO accounts (username, pass_hash) VALUES ($1, $2) RETURNING id', [username, passHash]);
        return r.rows[0].id;
      } catch (e) { if (e.code === '23505') throw new Error('EXISTS'); throw e; }
    },
    async getAccountByName(username) {
      const r = await q('SELECT * FROM accounts WHERE username = $1', [username]);
      return r.rows[0] || null;
    },
    async getAccount(id) {
      const r = await q('SELECT * FROM accounts WHERE id = $1', [id]);
      return r.rows[0] || null;
    },
    async touchLogin(id) { await q('UPDATE accounts SET last_login = now() WHERE id = $1', [id]); },
    async createSession(tokenHash, accountId, expiresAt) {
      await q('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES ($1, $2, $3)', [tokenHash, accountId, new Date(expiresAt)]);
    },
    async getSession(tokenHash) {
      const r = await q('SELECT account_id FROM sessions WHERE token_hash = $1 AND expires_at > now()', [tokenHash]);
      return r.rows[0] ? { accountId: r.rows[0].account_id } : null;
    },
    async deleteSession(tokenHash) { await q('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]); },
    async listCharacters(accountId) {
      const r = await q('SELECT * FROM characters WHERE account_id = $1 ORDER BY id', [accountId]);
      return r.rows.map(normPg);
    },
    async getCharacter(id) {
      const r = await q('SELECT * FROM characters WHERE id = $1', [id]);
      return r.rows[0] ? normPg(r.rows[0]) : null;
    },
    async createCharacter(accountId, c) {
      try {
        const r = await q(
          'INSERT INTO characters (account_id, name, color, level, exp, hp, max_hp, meso, map, x, y, data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',
          [accountId, c.name, c.color, c.level, c.exp, c.hp, c.max_hp, c.meso, c.map, c.x, c.y, JSON.stringify(c.data || {})]);
        return normPg(r.rows[0]);
      } catch (e) { if (e.code === '23505') throw new Error('NAME_TAKEN'); throw e; }
    },
    async deleteCharacter(id, accountId) {
      const r = await q('DELETE FROM characters WHERE id = $1 AND account_id = $2', [id, accountId]);
      return r.rowCount > 0;
    },
    async saveCharacter(id, c) {
      await q('UPDATE characters SET level=$2, exp=$3, hp=$4, max_hp=$5, meso=$6, map=$7, x=$8, y=$9, data=$10, updated_at=now() WHERE id=$1',
        [id, c.level, c.exp, c.hp, c.max_hp, c.meso, c.map, c.x, c.y, JSON.stringify(c.data || {})]);
    },
    async close() { await pool.end(); },
  };
}
function normPg(r) { return { ...r, meso: Number(r.meso) }; }

// ---------------- 本機 JSON 檔案（開發用） ----------------
function createJson(file) {
  let db = { seq: { accounts: 0, characters: 0 }, accounts: [], sessions: [], characters: [] };
  let timer = null;
  const persist = () => {
    clearTimeout(timer);
    timer = setTimeout(flush, 200);
  };
  const flush = () => {
    clearTimeout(timer); timer = null;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(db));
    fs.renameSync(file + '.tmp', file);
  };
  const clone = o => o && JSON.parse(JSON.stringify(o));

  return {
    kind: `本機檔案 (${path.relative(process.cwd(), file)})`,
    async init() {
      if (fs.existsSync(file)) db = JSON.parse(fs.readFileSync(file, 'utf8'));
      const now = Date.now();
      db.sessions = db.sessions.filter(s => s.expires_at > now);
    },
    async createAccount(username, passHash) {
      if (db.accounts.some(a => a.username === username)) throw new Error('EXISTS');
      const a = { id: ++db.seq.accounts, username, pass_hash: passHash, created_at: Date.now(), last_login: null };
      db.accounts.push(a); persist(); return a.id;
    },
    async getAccountByName(username) { return clone(db.accounts.find(a => a.username === username)) || null; },
    async getAccount(id) { return clone(db.accounts.find(a => a.id === id)) || null; },
    async touchLogin(id) { const a = db.accounts.find(a => a.id === id); if (a) { a.last_login = Date.now(); persist(); } },
    async createSession(tokenHash, accountId, expiresAt) { db.sessions.push({ token_hash: tokenHash, account_id: accountId, expires_at: expiresAt }); persist(); },
    async getSession(tokenHash) {
      const s = db.sessions.find(s => s.token_hash === tokenHash && s.expires_at > Date.now());
      return s ? { accountId: s.account_id } : null;
    },
    async deleteSession(tokenHash) { db.sessions = db.sessions.filter(s => s.token_hash !== tokenHash); persist(); },
    async listCharacters(accountId) { return clone(db.characters.filter(c => c.account_id === accountId)); },
    async getCharacter(id) { return clone(db.characters.find(c => c.id === id)) || null; },
    async createCharacter(accountId, c) {
      if (db.characters.some(x => x.name.toLowerCase() === c.name.toLowerCase())) throw new Error('NAME_TAKEN');
      const row = { id: ++db.seq.characters, account_id: accountId, ...c, data: c.data || {}, created_at: Date.now(), updated_at: Date.now() };
      db.characters.push(row); persist(); return clone(row);
    },
    async deleteCharacter(id, accountId) {
      const n = db.characters.length;
      db.characters = db.characters.filter(c => !(c.id === id && c.account_id === accountId));
      persist(); return db.characters.length < n;
    },
    async saveCharacter(id, c) {
      const row = db.characters.find(x => x.id === id);
      if (!row) return;
      for (const k of CHAR_FIELDS) if (k !== 'name' && k !== 'color' && c[k] !== undefined) row[k] = clone(c[k]);
      row.updated_at = Date.now(); persist();
    },
    async close() { flush(); },
  };
}

module.exports = function createDb() {
  if (process.env.DATABASE_URL) return createPg(process.env.DATABASE_URL);
  return createJson(path.join(__dirname, 'data', 'db.json'));
};
