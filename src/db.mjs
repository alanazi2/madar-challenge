/* تخزين PostgreSQL. مجمّع اتصالات قابل للضبط، ولا يعتمد على حالة الجلسة (يعمل خلف PgBouncer في وضع المعاملات).
   كل دالة تأخذ منفّذًا q (المجمّع أو اتصالًا داخل معاملة). */
import pg from 'pg';
import { pgOptions } from './config.mjs';

const DEFAULT_CONFIG = { platform: 'none', side: 'left', publicUrl: '', closedDays: {} };
const ROUND_COLS = 'id, day, ts, name, department, phone, field, orbit, level, score, correct, total, ms, hidden';
const toRound = r => ({ ...r, ts: Number(r.ts) });

export function createDb(cfg) {
  const pool = new pg.Pool({ ...pgOptions(cfg.db), max: cfg.db.poolMax, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000 });
  pool.on('error', e => { process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level: 'error', msg: 'pg pool error', code: e.code || 'unknown' }) + '\n'); });

  /* معاملة: BEGIN … COMMIT مع ROLLBACK عند الخطأ */
  async function tx(fn) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) {
      try { await c.query('ROLLBACK'); } catch (x) { /* الاتصال قد يكون انقطع */ }
      throw e;
    } finally { c.release(); }
  }

  return {
    pool, tx,
    async ping() { await pool.query('SELECT 1'); },
    close: () => pool.end(),

    /* ---- الإعدادات ---- */
    async getConfig(q = pool) {
      const r = await q.query("SELECT value FROM app_config WHERE key = 'config'");
      return { ...DEFAULT_CONFIG, ...(r.rows[0] ? r.rows[0].value : {}) };
    },
    async saveConfig(c, q = pool) {
      await q.query("INSERT INTO app_config (key, value) VALUES ('config', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [JSON.stringify(c)]);
    },
    async getRecs(defaults, q = pool) {
      const r = await q.query("SELECT value FROM app_config WHERE key = 'recs'");
      return r.rows[0] ? r.rows[0].value : defaults;
    },
    async saveRecs(recs, q = pool) {
      await q.query("INSERT INTO app_config (key, value) VALUES ('recs', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [JSON.stringify(recs)]);
    },

    /* ---- الجولات ---- */
    async insertRound(r, q = pool) {
      await q.query('INSERT INTO rounds (id, day, ts, name, department, phone, field, orbit, level, score, correct, total, ms, hidden, answers) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb)',
        [r.id, r.day, r.ts, r.name, r.department, r.phone, r.field, r.orbit, r.level, r.score, r.correct, r.total, r.ms, !!r.hidden, JSON.stringify(r.answers || [])]);
    },
    /* جولات ليوم معيّن (أو كل الأيام عندما day == null). visibleOnly يستثني المخفية. */
    async rounds({ day = null, visibleOnly = true, answers = false } = {}, q = pool) {
      const w = [], p = [];
      if (day != null) { p.push(day); w.push(`day = $${p.length}`); }
      if (visibleOnly) w.push('NOT hidden');
      const r = await q.query(`SELECT ${ROUND_COLS}${answers ? ', answers' : ''} FROM rounds${w.length ? ' WHERE ' + w.join(' AND ') : ''} ORDER BY ts`, p);
      return r.rows.map(toRound);
    },
    async countVisible(q = pool) { return Number((await q.query('SELECT count(*) AS n FROM rounds WHERE NOT hidden')).rows[0].n); },
    async recentRounds(day, limit, q = pool) {
      const r = await q.query(`SELECT ${ROUND_COLS} FROM rounds${day == null ? '' : ' WHERE day = $1'} ORDER BY ts DESC LIMIT ${Number(limit) | 0}`, day == null ? [] : [day]);
      return r.rows.map(toRound);
    },
    async recentDays(limit, q = pool) {
      const r = await q.query(`SELECT DISTINCT day FROM rounds ORDER BY day DESC LIMIT ${Number(limit) | 0}`);
      return r.rows.map(x => x.day);
    },
    async setHidden(id, hidden, q = pool) {
      const r = await q.query('UPDATE rounds SET hidden = $2 WHERE id = $1', [id, hidden]);
      return r.rowCount > 0;
    },

    /* ---- الجلسات الجارية ---- */
    async createSession(s, q = pool) {
      await q.query('INSERT INTO sessions (id, created, data) VALUES ($1, $2, $3::jsonb)', [s.id, s.created, JSON.stringify(s)]);
    },
    async lockSession(id, q) {
      const r = await q.query('SELECT data FROM sessions WHERE id = $1 FOR UPDATE', [id]);
      return r.rows[0] ? r.rows[0].data : null;
    },
    async saveSession(s, q = pool) {
      await q.query('UPDATE sessions SET data = $2::jsonb WHERE id = $1', [s.id, JSON.stringify(s)]);
    },
    async deleteSession(id, q = pool) { await q.query('DELETE FROM sessions WHERE id = $1', [id]); },
    async sweepSessions(olderThanMs, q = pool) { await q.query('DELETE FROM sessions WHERE created < $1', [olderThanMs]); },
    async countSessions(q = pool) { return Number((await q.query('SELECT count(*) AS n FROM sessions')).rows[0].n); },

    /* ---- حدّ الطلبات (مشترك بين النسخ) ---- */
    async hit(ip, minute, q = pool) {
      const r = await q.query('INSERT INTO rate_hits (ip, minute, n) VALUES ($1, $2, 1) ON CONFLICT (ip, minute) DO UPDATE SET n = rate_hits.n + 1 RETURNING n', [ip, minute]);
      if (Math.random() < 0.02) await q.query('DELETE FROM rate_hits WHERE minute < $1', [minute - 5]).catch(() => {});
      return r.rows[0].n;
    },
  };
}
