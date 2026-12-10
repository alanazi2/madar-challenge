/* واجهة /api/*: نفس العقد (المسارات والحقول) الذي تستعمله واجهة React. تستقبل { method, path, query, body, pin, ip }
   وترجع { status, body } أو { status, csv, filename }. الأخطاء غير المتوقعة تصعد للخادم (500). */
import { timingSafeEqual } from 'node:crypto';
import * as C from './core.mjs';

const json = (status, body) => ({ status, body });
const csv = (filename, text) => ({ status: 200, csv: '﻿' + text, filename });
const normRec = r => ({ title: String(r.title ?? ''), url: String(r.url ?? ''), why: String(r.why ?? ''), titleEn: r.titleEn ?? null, whyEn: r.whyEn ?? null });
const EMPTY_REC = normRec({});
const pct1 = x => Math.round(x * 10) / 10;

export function createApi({ cfg, db, content }) {
  const { questions, byId, defaultRecs } = content;
  const pinBuf = Buffer.from(cfg.adminPin);
  const isAdmin = pin => {
    if (cfg.adminPin.length < 6) return false;            // لا رمز افتراضي: بدون ADMIN_PIN تبقى اللوحة مقفلة
    const b = Buffer.from(String(pin || ''));
    return b.length === pinBuf.length && timingSafeEqual(b, pinBuf);
  };
  const withUrl = c => ({ platform: c.platform, side: c.side === 'right' ? 'right' : 'left', publicUrl: cfg.appUrl || c.publicUrl, closedDays: c.closedDays });   /* APP_URL يتقدّم على المخزَّن */
  const countsOf = () => ({ round: C.ROUND_QUESTIONS });

  async function report(day) {
    const [rows, conf] = await Promise.all([db.rounds({ day }), db.getConfig()]);
    const best = C.bestPerName(rows);
    const played = new Map();
    for (const r of rows) { const k = r.name.trim().toLowerCase(); played.set(k, (played.get(k) || 0) + 1); }
    const at = conf.closedDays[day] || 0;
    return { day, closed: at > 0, closedAt: at > 0 ? at : null, participants: best.length, rounds: rows.length,
      rows: best.map((r, i) => ({ rank: i + 1, name: r.name, department: r.department, phone: r.phone, orbit: r.orbit, score: r.score, correct: r.correct, total: r.total,
        seconds: Math.round(r.ms / 100) / 10, roundsPlayed: played.get(r.name.trim().toLowerCase()) })) };
  }

  async function winners(top) {
    const today = C.dayOf(Date.now());
    const [rows, conf] = await Promise.all([db.rounds({}), db.getConfig()]);
    const byDay = new Map();
    for (const r of rows) (byDay.get(r.day) || byDay.set(r.day, []).get(r.day)).push(r);
    return [...byDay.keys()].sort().reverse().slice(0, 14).map(d => {
      const g = byDay.get(d);
      return { day: d, open: d === today && !(d in conf.closedDays), participants: C.distinctNames(g), rounds: g.length,
        top: C.bestPerName(g).slice(0, top).map((r, i) => ({ rank: i + 1, name: r.name, department: r.department, phone: r.phone, score: r.score, correct: r.correct, total: r.total, orbit: r.orbit, seconds: Math.round(r.ms / 100) / 10 })) };
    });
  }

  async function pick(recs, key, i) {
    const l = recs[key] || [];
    return l.length === 0 ? EMPTY_REC : normRec(l[Math.min(Math.max(i, 0), l.length - 1)]);
  }

  /* ---------- بدء جولة ---------- */
  async function start(body, ip) {
    const minute = Math.floor(Date.now() / 60000);
    if ((await db.hit(ip, minute)) > cfg.rateLimitPerMin) return { status: 429, body: null };
    const conf = await db.getConfig();
    if (C.dayOf(Date.now()) in conf.closedDays) return json(423, { error: 'closed' });
    const b = body || {};
    const name = C.cleanName(b.name), department = C.cleanDept(b.department), phone = C.cleanPhone(b.phone);
    const orbit = b.orbit ? b.orbit : 'mix';
    if (!name || !department || !phone || (orbit !== 'mix' && !C.ORBITS.includes(orbit))) return json(400, { error: 'invalid' });
    const now = Date.now();
    await db.sweepSessions(now - 45 * 60000);
    const items = C.draw(questions, orbit).map(x => ({ id: x.q.id, perm: x.perm }));
    const s = { id: C.newId(), created: now, lang: b.lang === 'en' ? 'en' : 'ar', name, department, phone, orbit, items, index: 0, sentAt: now, score: 0, correct: 0, totalMs: 0, log: [] };
    await db.createSession(s);
    return json(200, { sessionId: s.id, question: C.viewOf(s, byId) });
  }

  /* ---------- إجابة ---------- */
  async function answer(id, body) {
    const b = body || {};
    const index = Number.isInteger(b.index) ? b.index : 0, choice = Number.isInteger(b.choice) ? b.choice : 0;
    return db.tx(async c => {
      const s = await db.lockSession(id, c);
      if (!s) return json(404, { error: 'notfound' });
      if (index !== s.index + 1) return json(409, { error: 'badindex' });          // يمنع الإعادة والقفز
      const g = C.grade(s, choice, byId, Date.now());
      const q = g.q, en = s.lang === 'en' ? q.en : null;
      const expl = (en && en.x) || q.x;
      if (!g.finished) {
        s.sentAt = Date.now();
        await db.saveSession(s, c);
        return json(200, { correct: g.ok, correctChoice: g.correctShown, explanation: expl, src: q.src, points: g.pts, score: s.score, ms: g.ms, next: C.viewOf(s, byId), final: null });
      }
      const round = { id: C.newId(), day: C.dayOf(Date.now()), ts: Date.now(), name: s.name, department: s.department, phone: s.phone, field: 'all', orbit: s.orbit, level: 0,
        score: s.score, correct: s.correct, total: s.items.length, ms: s.totalMs, hidden: false, answers: s.log };
      await db.insertRound(round, c);
      await db.deleteSession(id, c);
      const today = await db.rounds({ day: round.day }, c);
      const best = C.bestPerName(today);
      const mine = best.find(x => x.name.trim().toLowerCase() === s.name.trim().toLowerCase());
      const rank = best.filter(x => x.score > mine.score).length + 1;
      const recs = await db.getRecs(defaultRecs, c);
      const final = { roundId: round.id, name: s.name, score: s.score, correct: s.correct, total: s.items.length, ms: s.totalMs, rank, participants: best.length,
        library: await pick(recs, s.orbit === 'pos' ? 'library-pos' : 'library-default', 0) };
      return json(200, { correct: g.ok, correctChoice: g.correctShown, explanation: expl, src: q.src, points: g.pts, score: s.score, ms: g.ms, next: null, final });
    });
  }

  /* ---------- لوحة التحكم ---------- */
  async function admin(method, path, query, body) {
    const day = query.day || C.dayOf(Date.now());
    let m;
    if (method === 'GET' && path === '/admin/ping') return json(200, { ok: true });

    if (method === 'GET' && path === '/admin/summary') {
      const d = query.day || C.dayOf(Date.now());
      const [all, conf, days] = await Promise.all([db.rounds({ day: d === 'all' ? null : d, answers: true }), db.getConfig(), db.recentDays(10)]);
      const rows = all;
      const pct = l => { const t = l.reduce((a, r) => a + r.total, 0); return t === 0 ? 0 : pct1(100 * l.reduce((a, r) => a + r.correct, 0) / t); };
      const by = (keys, f) => keys.map(k => { const l = rows.filter(r => f(r) === k); return { key: k, rounds: l.length, pct: pct(l) }; });
      const byDept = l => { const m = new Map(); for (const r of l) { const k = r.department || '—'; (m.get(k) || m.set(k, []).get(k)).push(r); }
        return [...m.entries()].map(([key, g]) => ({ key, rounds: g.length, pct: pct(g) })).sort((a, b) => b.rounds - a.rounds).slice(0, 12); };
      const hours = new Map();
      for (const r of rows) { const h = C.hourOf(r.ts); hours.set(h, (hours.get(h) || 0) + 1); }
      const qs = new Map();
      for (const r of rows) for (const a of r.answers) { const e = qs.get(a.qid) || { n: 0, ok: 0, ms: 0 }; e.n++; if (a.ok) e.ok++; e.ms += a.ms; qs.set(a.qid, e); }
      const hardest = [...qs.entries()].filter(([id, e]) => byId.has(id) && e.n >= 3)
        .map(([id, e]) => { const q = byId.get(id); return { id, q: q.q, qEn: q.en ? q.en.q : null, orbit: q.orbit, n: e.n, pct: pct1(100 * e.ok / e.n), avgMs: Math.trunc(e.ms / e.n) }; })
        .sort((a, b) => a.pct - b.pct || b.n - a.n).slice(0, 8);
      return json(200, { day: d, days, rounds: rows.length, participants: C.distinctNames(rows), pct: pct(rows),
        avgScore: rows.length === 0 ? 0 : C.roundEven(rows.reduce((a, r) => a + r.score, 0) / rows.length),
        byOrbit: by(C.ORBITS, r => r.orbit), byDepartment: byDept(rows),
        byHour: [...hours.entries()].sort((a, b) => a[0] - b[0]).map(([hour, n]) => ({ hour, rounds: n })),
        hardest, poolSize: questions.length, config: withUrl(conf) });
    }

    if (method === 'GET' && path === '/admin/rounds') {
      const d = query.day || C.dayOf(Date.now());
      const l = await db.recentRounds(d === 'all' ? null : d, 200);
      return json(200, l.map(r => ({ id: r.id, name: r.name, department: r.department, phone: r.phone, score: r.score, correct: r.correct, total: r.total, orbit: r.orbit, hidden: r.hidden, ts: r.ts })));
    }
    if ((m = path.match(/^\/admin\/rounds\/([\w-]+)\/(hide|show)$/)) && method === 'POST')
      return (await db.setHidden(m[1], m[2] === 'hide')) ? json(200, null) : json(404, null);

    if (method === 'PUT' && path === '/admin/platform') {
      const p = body && body.platform;
      if (!['none', 'challenges', 'satr', 'library'].includes(p)) return json(400, null);
      const c = await db.getConfig(); c.platform = p; await db.saveConfig(c);
      return json(200, withUrl(c));
    }
    if (method === 'PUT' && path === '/admin/side') {
      const sd = body && body.side;
      if (sd !== 'left' && sd !== 'right') return json(400, null);
      const c = await db.getConfig(); c.side = sd; await db.saveConfig(c);
      return json(200, withUrl(c));
    }
    if (method === 'PUT' && path === '/admin/public-url') {
      const u = String((body && body.url) || '').trim();
      if (u !== '') { let uri; try { uri = new URL(u); } catch (e) { return json(400, { error: 'url' }); } if (uri.protocol !== 'http:' && uri.protocol !== 'https:') return json(400, { error: 'url' }); }
      const c = await db.getConfig(); c.publicUrl = u.replace(/\/+$/, ''); await db.saveConfig(c);
      return json(200, withUrl(c));
    }

    if (method === 'GET' && path === '/admin/recs') return json(200, await db.getRecs(defaultRecs));
    if (method === 'PUT' && path === '/admin/recs') {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, null);
      const out = {};
      for (const [k, list] of Object.entries(body)) {
        if (!Array.isArray(list)) return json(400, null);
        out[k] = list.map(normRec);
        for (const r of out[k]) if (r.url !== '') { let u; try { u = new URL(r.url); } catch (e) { return json(400, { error: 'url', url: r.url }); } if (u.protocol !== 'https:') return json(400, { error: 'url', url: r.url }); }
      }
      await db.saveRecs(out);
      return json(200, out);
    }

    if (method === 'GET' && path === '/admin/day') return json(200, await report(day));
    if ((m = path.match(/^\/admin\/days\/([^/]+)\/(close|reopen)$/)) && method === 'POST') {
      const d = decodeURIComponent(m[1]);
      if (m[2] === 'close' && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return json(400, null);
      const c = await db.getConfig();
      if (m[2] === 'close') c.closedDays = { ...c.closedDays, [d]: Date.now() }; else { c.closedDays = { ...c.closedDays }; delete c.closedDays[d]; }
      await db.saveConfig(c);
      return json(200, await report(d));
    }
    if (method === 'GET' && path === '/admin/day.csv') {
      const rep = await report(day);
      let t = 'اليوم,الترتيب,الاسم,الإدارة,الجوال,المدار,أفضل نقاط,الصحيحة,الإجمالي,الزمن(ث),عدد الجولات\n';
      for (const r of rep.rows) t += [day, r.rank, C.csvE(C.csvSafe(r.name)), C.csvE(C.csvSafe(r.department)), C.csvE(C.csvSafe(r.phone)), r.orbit, r.score, r.correct, r.total, r.seconds.toFixed(1), r.roundsPlayed].join(',') + '\n';
      return csv(`madar-${day}.csv`, t);
    }
    const top = Math.min(Math.max(parseInt(query.top, 10) || 3, 1), 10);
    if (method === 'GET' && path === '/admin/winners') return json(200, await winners(top));
    if (method === 'GET' && path === '/admin/winners.csv') {
      let t = 'اليوم,المركز,الاسم,الإدارة,الجوال,النقاط,الصحيحة,الإجمالي,المدار\n';
      for (const d of (await winners(top)).reverse()) for (const w of d.top) t += [d.day, w.rank, C.csvE(C.csvSafe(w.name)), C.csvE(C.csvSafe(w.department)), C.csvE(C.csvSafe(w.phone)), w.score, w.correct, w.total, w.orbit].join(',') + '\n';
      return csv('madar-winners.csv', t);
    }
    if (method === 'GET' && path === '/admin/export.csv') {
      let t = 'التاريخ,الاسم,الإدارة,الجوال,المدار,النقاط,الصحيحة,الإجمالي,الزمن(ث)\n';
      for (const r of await db.rounds({ visibleOnly: false })) t += [r.day, C.csvE(C.csvSafe(r.name)), C.csvE(C.csvSafe(r.department)), C.csvE(C.csvSafe(r.phone)), r.orbit, r.score, r.correct, r.total, C.sec1(r.ms)].join(',') + '\n';
      return csv('madar-rounds.csv', t);
    }
    return json(404, null);
  }

  /* ---------- الموجّه ---------- */
  return async function handle({ method, path, query = {}, body = null, pin = '', ip = '?' }) {
    let m;
    if (path.startsWith('/admin/') || path === '/admin') return isAdmin(pin) ? admin(method, path, query, body) : json(401, null);
    if (method === 'GET' && path === '/health') return json(200, { ok: true });
    if (method === 'GET' && path === '/config') {
      const c = await db.getConfig();
      return json(200, { platform: c.platform, side: c.side === 'right' ? 'right' : 'left', closed: C.dayOf(Date.now()) in c.closedDays, publicUrl: cfg.appUrl || c.publicUrl, limitMs: C.LIMIT_MS, counts: countsOf() });
    }
    if (method === 'POST' && path === '/sessions') return start(body, ip);
    if (method === 'POST' && (m = path.match(/^\/sessions\/([\w-]+)\/answer$/))) return answer(m[1], body);
    if (method === 'GET' && path === '/leaderboard') {
      const day = C.dayOf(Date.now());
      const rows = (await db.rounds({ day: query.scope === 'all' ? null : day })).filter(r => !query.orbit || query.orbit === 'all' || r.orbit === query.orbit);
      const lim = Math.min(Math.max(parseInt(query.limit, 10) || 10, 1), 50);
      return json(200, C.bestPerName(rows).slice(0, lim).map((r, i) => ({ rank: i + 1, name: r.name, score: r.score, correct: r.correct, total: r.total, orbit: r.orbit })));
    }
    if (method === 'GET' && path === '/stats') {
      const day = C.dayOf(Date.now());
      const [today, roundsAll] = await Promise.all([db.rounds({ day }), db.countVisible()]);
      const tot = today.reduce((a, r) => a + r.total, 0);
      return json(200, { roundsToday: today.length, participantsToday: C.distinctNames(today),
        avgPct: today.length === 0 || tot === 0 ? 0 : C.roundEven(100 * today.reduce((a, r) => a + r.correct, 0) / tot), roundsAll, playingNow: await db.countSessions() });
    }
    return json(404, { error: 'notfound' });
  };
}
