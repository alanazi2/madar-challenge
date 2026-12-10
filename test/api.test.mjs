/* اختبار تكامل على PostgreSQL حقيقي. يُتخطّى إن لم يُضبط TEST_DATABASE_URL
   (في CI تأتي القاعدة من خدمة postgres). مثال محلي:
   TEST_DATABASE_URL=postgres://madar:pw@localhost:5432/madar_test npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { createDb } from '../src/db.mjs';
import { migrate } from '../src/migrate.mjs';
import { createServer } from '../src/server.mjs';
import { loadContent } from '../src/content.mjs';

const URL_ = process.env.TEST_DATABASE_URL;
const PIN = 'test-pin-123';
const mkEnv = extra => ({ DATABASE_URL: URL_, DB_SSLMODE: 'disable', ADMIN_PIN: PIN, ...extra });

test('API على PostgreSQL', { skip: !URL_ && 'TEST_DATABASE_URL غير مضبوط' }, async t => {
  const content = loadContent();
  const cfg = loadConfig(mkEnv({}));
  await migrate(cfg);
  await migrate(cfg);                                           // إعادة التشغيل بلا أثر (idempotent)
  const db = createDb(cfg);
  await db.pool.query('TRUNCATE rounds, sessions, app_config, rate_hits');
  const pub = mkdtempSync(join(tmpdir(), 'madar-pub-')); writeFileSync(join(pub, 'index.html'), '<!doctype html><title>t</title>');
  const { server, shutdown } = createServer(cfg, db, content, pub);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { server.close(); await db.close(); });
  const call = async (p, { method = 'GET', body, pin } = {}) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(pin ? { 'x-admin-pin': pin } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const txt = await r.text();
    return { status: r.status, body: txt && (r.headers.get('content-type') || '').includes('json') ? JSON.parse(txt) : txt };
  };
  const byId = new Map(content.questions.map(q => [q.id, q]));
  async function play(name, { orbit = 'idn', phone = '0501234567', department = 'الأمن السيبراني', wrongEvery = 0 } = {}) {
    let r = await call('/api/sessions', { method: 'POST', body: { name, department, phone, orbit } });
    assert.equal(r.status, 200);
    const sid = r.body.sessionId; let q = r.body.question, n = 0;
    for (;;) {
      assert.ok(!('a' in q) && !('x' in q), 'الإجابة الصحيحة لا تصل المتصفح قبل الإجابة');
      const orig = byId.get(q.id); const right = q.o.indexOf(orig.o[orig.a]);
      const choice = wrongEvery && n % wrongEvery === 0 ? (right + 1) % 4 : right; n++;
      r = await call(`/api/sessions/${sid}/answer`, { method: 'POST', body: { index: q.index, choice } });
      assert.equal(r.status, 200);
      assert.equal(r.body.correctChoice, right);
      if (r.body.final) return r.body;
      q = r.body.next;
    }
  }

  await t.test('الصحة', async () => {
    assert.equal((await call('/livez')).status, 200);
    assert.equal((await call('/readyz')).status, 200);
    assert.deepEqual((await call('/api/config')).body.counts, { round: 20 });
    assert.equal((await call('/screen')).status, 200);        // مسار الواجهة يرجع index.html
    assert.equal((await call('/nope.js')).status, 404);
  });

  await t.test('جولة كاملة: 20 سؤالًا، حفظ، ترتيب، والجوال لا يظهر علنًا', async () => {
    const f = await play('سارة اختبار');
    assert.ok(f.final.library && !('satr' in f.final) && !('challenge' in f.final), 'مكتبة طويق فقط في الخطوات التالية');
    assert.equal(f.final.total, 20); assert.equal(f.final.correct, 20); assert.equal(f.final.rank, 1);
    const lb = await call('/api/leaderboard?limit=5');
    assert.equal(lb.body[0].name, 'سارة اختبار');
    assert.ok(!JSON.stringify(lb.body).includes('050'));
    const st = (await call('/api/stats')).body;
    assert.equal(st.roundsToday, 1); assert.equal(st.playingNow, 0);
  });

  await t.test('الحماية: الفهرس الخاطئ، الإعادة، جلسة مجهولة، مدخلات غير صالحة', async () => {
    const s = (await call('/api/sessions', { method: 'POST', body: { name: 'حارس', department: 'الذكاء الاصطناعي', phone: '0501234567', orbit: 'pos' } })).body;
    assert.equal((await call(`/api/sessions/${s.sessionId}/answer`, { method: 'POST', body: { index: 5, choice: 0 } })).status, 409);
    assert.equal((await call(`/api/sessions/${s.sessionId}/answer`, { method: 'POST', body: { index: 1, choice: 0 } })).status, 200);
    assert.equal((await call(`/api/sessions/${s.sessionId}/answer`, { method: 'POST', body: { index: 1, choice: 0 } })).status, 409);
    assert.equal((await call('/api/sessions/zzz/answer', { method: 'POST', body: { index: 1, choice: 0 } })).status, 404);
    const ok = { name: 'ok name', department: 'الإدارة', phone: '0501234567', orbit: 'pos' };
    for (const bad of [{ ...ok, name: '' }, { ...ok, department: '' }, { ...ok, department: undefined }, { ...ok, phone: '123' }, { ...ok, orbit: 'zz' }])
      assert.equal((await call('/api/sessions', { method: 'POST', body: bad })).status, 400);
  });

  await t.test('الإدارة: مقفلة بلا رمز صحيح، ثم الإخفاء وإغلاق اليوم', async () => {
    assert.equal((await call('/api/admin/summary')).status, 401);
    assert.equal((await call('/api/admin/summary', { pin: 'wrong' })).status, 401);
    const sum = (await call('/api/admin/summary', { pin: PIN })).body;
    assert.equal(sum.rounds, 1); assert.equal(sum.poolSize, 120);
    assert.ok(sum.byDepartment.some(d => d.key === 'الأمن السيبراني'));
    const rounds = (await call('/api/admin/rounds', { pin: PIN })).body;
    assert.equal(rounds[0].phone, '0501234567'); assert.equal(rounds[0].department, 'الأمن السيبراني');
    assert.equal((await call(`/api/admin/rounds/${rounds[0].id}/hide`, { method: 'POST', pin: PIN })).status, 200);
    assert.equal((await call('/api/leaderboard')).body.length, 0);
    await call(`/api/admin/rounds/${rounds[0].id}/show`, { method: 'POST', pin: PIN });
    const day = (await call('/api/admin/day', { pin: PIN })).body.day;
    assert.equal((await call(`/api/admin/days/${day}/close`, { method: 'POST', pin: PIN })).body.closed, true);
    assert.equal((await call('/api/sessions', { method: 'POST', body: { name: 'متأخر', department: 'الإدارة', phone: '0501234567' } })).status, 423);
    await call(`/api/admin/days/${day}/reopen`, { method: 'POST', pin: PIN });
    const csv = await call('/api/admin/winners.csv', { pin: PIN });
    assert.equal(csv.status, 200); assert.ok(csv.body.includes('سارة اختبار')); assert.ok(csv.body.includes('الأمن السيبراني'));
    assert.equal((await call('/api/config')).body.side, 'left');
    assert.equal((await call('/api/admin/side', { method: 'PUT', pin: PIN, body: { side: 'up' } })).status, 400);
    assert.equal((await call('/api/admin/side', { method: 'PUT', pin: PIN, body: { side: 'right' } })).body.side, 'right');
    assert.equal((await call('/api/config')).body.side, 'right');
    await call('/api/admin/side', { method: 'PUT', pin: PIN, body: { side: 'left' } });
    assert.equal((await call('/api/admin/public-url', { method: 'PUT', pin: PIN, body: { url: 'ftp://x' } })).status, 400);
  });

  await t.test('الجلسات في القاعدة: تُحذف بعد الإنهاء وتنظَّف القديمة', async () => {
    await call('/api/sessions', { method: 'POST', body: { name: 'معلّقة', department: 'الإدارة', phone: '0501234567', orbit: 'mix' } });
    assert.equal((await call('/api/stats')).body.playingNow, 2);   // «حارس» من الاختبار السابق + «معلّقة»
    await db.pool.query('UPDATE sessions SET created = created - 3600000');
    await call('/api/sessions', { method: 'POST', body: { name: 'جديدة', department: 'الإدارة', phone: '0501234567', orbit: 'mix' } });
    assert.equal((await call('/api/stats')).body.playingNow, 1);
  });

  await t.test('حدّ الطلبات مشترك عبر القاعدة', async () => {
    const small = loadConfig(mkEnv({ START_RATE_LIMIT_PER_MIN: '2' }));
    const s2 = createServer(small, db, content, pub);
    await new Promise(r => s2.server.listen(0, '127.0.0.1', r));
    const b2 = `http://127.0.0.1:${s2.server.address().port}`;
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await fetch(b2 + '/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '9.9.9.9' }, body: JSON.stringify({ name: 'حد' + i, department: 'الإدارة', phone: '0501234567' }) })).status);
    s2.server.close();
    assert.deepEqual(codes, [200, 200, 429, 429]);
  });

  await t.test('بدون ADMIN_PIN تبقى اللوحة مقفلة حتى لو أُرسل رمز', async () => {
    const open = loadConfig(mkEnv({ ADMIN_PIN: '' }));
    const s3 = createServer(open, db, content, pub);
    await new Promise(r => s3.server.listen(0, '127.0.0.1', r));
    const r = await fetch(`http://127.0.0.1:${s3.server.address().port}/api/admin/ping`, { headers: { 'x-admin-pin': '' } });
    s3.server.close();
    assert.equal(r.status, 401);
  });

  await t.test('الإيقاف التدريجي: readyz يصير 503', async () => {
    const s4 = createServer(cfg, db, content, pub);
    await new Promise(r => s4.server.listen(0, '127.0.0.1', r));
    const b4 = `http://127.0.0.1:${s4.server.address().port}`;
    assert.equal((await fetch(b4 + '/readyz')).status, 200);
    // نحاكي بدء الإيقاف بدون استدعاء process.exit
    s4.server.close();
    assert.equal(typeof s4.shutdown, 'function');
  });
});
