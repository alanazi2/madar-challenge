import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/core.mjs';
import { loadContent } from '../src/content.mjs';

const { questions } = loadContent();

test('cleanName: يقبل 2 إلى 24 حرفًا ويزيل الرموز الخطرة والمسافات الزائدة', () => {
  assert.equal(C.cleanName('  ريم   العتيبي '), 'ريم العتيبي');
  assert.equal(C.cleanName('<b>Ali</b>'), 'bAli/b');
  assert.equal(C.cleanName('x'), null);
  assert.equal(C.cleanName('a'.repeat(25)), null);
  assert.equal(C.cleanName(null), null);
  assert.equal(C.cleanName(42), null);
});

test('cleanPhone: صيغ الجوال السعودي والدولي', () => {
  for (const [i, o] of [['0501234567', '0501234567'], ['+966501234567', '0501234567'], ['00966501234567', '0501234567'], ['٠٥٠١٢٣٤٥٦٧', '0501234567'], ['501234567', '0501234567'], ['+97150123456', '+97150123456']])
    assert.equal(C.cleanPhone(i), o, i);
  for (const bad of [null, '', '123', 'abc', '0401234567', 7]) assert.equal(C.cleanPhone(bad), null, String(bad));
});

test('draw: 12/15/15 سؤالًا بدون تكرار، من المجال والمدار المطلوبين، وبدرجات صعوبة تصاعدية', () => {
  for (const [lv, n] of [[1, 12], [2, 15], [3, 15]]) {
    for (const orbit of ['idn', 'mix']) {
      const d = C.draw(questions, 'ai', orbit, lv);
      assert.equal(d.length, n);
      assert.equal(new Set(d.map(x => x.q.id)).size, n);
      assert.ok(d.every(x => x.q.field === 'ai' && (orbit === 'mix' || x.q.orbit === orbit)));
      assert.deepEqual(d.map(x => x.q.lv), d.map(x => x.q.lv).slice().sort((a, b) => a - b));
      assert.ok(d.every(x => [...x.perm].sort().join() === '0,1,2,3'));
    }
  }
});

test('grade: 100 نقطة + مكافأة سرعة، والمهلة والاختيار غير الصالح بلا نقاط', () => {
  const byId = new Map(questions.map(q => [q.id, q]));
  const mk = () => { const d = C.draw(questions, 'cyber', 'trt', 1); return { items: d.map(x => ({ id: x.q.id, perm: x.perm })), index: 0, sentAt: 1000, score: 0, correct: 0, totalMs: 0, log: [] }; };
  const right = s => s.items[s.index].perm.indexOf(byId.get(s.items[s.index].id).a);
  let s = mk(); let g = C.grade(s, right(s), byId, 1000);            // فوري: 150
  assert.equal(g.ok, true); assert.equal(g.pts, 150);
  s = mk(); g = C.grade(s, right(s), byId, 1000 + 20000);            // آخر لحظة: 100
  assert.equal(g.pts, 100);
  s = mk(); g = C.grade(s, right(s), byId, 1000 + 23001);            // بعد السماح: 0
  assert.equal(g.ok, false); assert.equal(g.pts, 0);
  s = mk(); g = C.grade(s, -1, byId, 1000);                          // بلا اختيار
  assert.equal(g.ok, false);
  s = mk(); g = C.grade(s, 9, byId, 1000); assert.equal(g.ok, false);
});

test('roundEven: التقريب إلى الزوجي عند المنتصف', () => {
  assert.deepEqual([0.5, 1.5, 2.5, 2.4, 2.6].map(C.roundEven), [0, 2, 2, 2, 3]);
});

test('bestPerName: أفضل جولة لكل اسم بلا حساسية للحالة، والتعادل بالزمن', () => {
  const r = (name, score, ms) => ({ name, score, ms });
  const b = C.bestPerName([r('Ali', 100, 5), r('ali ', 300, 9), r('Sara', 300, 4), r('Noor', 50, 1)]);
  assert.deepEqual(b.map(x => x.name), ['Sara', 'ali ', 'Noor']);
});

test('dayOf و hourOf: بتوقيت الرياض (UTC+3)', () => {
  const t = Date.UTC(2026, 0, 1, 21, 30);           // 00:30 يوم 2 يناير بالرياض
  assert.equal(C.dayOf(t), '2026-01-02');
  assert.equal(C.hourOf(t), 0);
});

test('csvSafe: يمنع حقن الصيغ', () => {
  assert.equal(C.csvSafe('=1+1'), "'=1+1");
  assert.equal(C.csvSafe('سارة'), 'سارة');
  assert.equal(C.csvE('a"b'), '"a""b"');
});

test('بنك الأسئلة: 192 سؤالًا صالحًا', () => { assert.equal(questions.length, 192); });
