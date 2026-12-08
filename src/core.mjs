/* منطق المنصة الصافي (بدون قاعدة بيانات): التحقق، سحب الأسئلة، النقاط، الترتيب، الأيام. */
import { randomInt, randomBytes } from 'node:crypto';

export const LIMIT_MS = 20000;      // مهلة السؤال
export const GRACE_MS = 3000;       // سماح لتأخر الشبكة
export const BASE_POINTS = 100, MAX_BONUS = 50;
export const ORBITS = ['pos', 'idn', 'jdg', 'trt'];
export const FIELDS = ['ai', 'cyber'];
export const countFor = level => (level === 1 ? 12 : 15);
const MIX = { 1: [7, 4, 1], 2: [3, 7, 5], 3: [2, 5, 8] };   // توزيع الصعوبة [lv1, lv2, lv3]

export const newId = () => randomBytes(12).toString('hex');

/* تقريب إلى أقرب زوجي عند المنتصف (نفس سلوك Math.Round في النسخة الأصلية) */
export function roundEven(x) {
  const f = Math.floor(x), d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

/* ---------- التحقق ---------- */
export function cleanName(n) {
  if (typeof n !== 'string') return null;
  let s = n.replace(/\p{Cc}/gu, '').replace(/[<>]/g, '');
  s = s.split(' ').filter(Boolean).join(' ');
  return s.length < 2 || s.length > 24 ? null : s;
}

/* يوحّد صيغة الجوال: أرقام عربية وهندية، 05xxxxxxxx و5xxxxxxxx و+9665xxxxxxxx و009665xxxxxxxx → 05xxxxxxxx.
   الأرقام الدولية الأخرى (9–15 رقمًا) تُحفظ مع +. */
export function cleanPhone(p) {
  if (typeof p !== 'string') return null;
  let d = '';
  for (const c of p) {
    if (c >= '0' && c <= '9') d += c;
    else if (c >= '٠' && c <= '٩') d += String(c.charCodeAt(0) - 0x660);
    else if (c >= '۰' && c <= '۹') d += String(c.charCodeAt(0) - 0x6F0);
  }
  let s = d;
  if (s.startsWith('00')) s = s.slice(2);
  if (s.startsWith('966') && s.length === 12 && s[3] === '5') return '0' + s.slice(3);
  if (s.length === 10 && s.startsWith('05')) return s;
  if (s.length === 9 && s[0] === '5') return '0' + s;
  const t = p.trimStart();
  if (t.startsWith('+') || t.startsWith('00')) return s.length >= 9 && s.length <= 15 ? '+' + s : null;
  return null;
}

/* ---------- سحب الأسئلة ---------- */
function shuffle(arr, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/* سحب عشوائي لكل متسابق من (المجال × المدار) بحسب توزيع الصعوبة، ثم ترتيب من الأسهل للأصعب مع خلط داخل كل درجة،
   وخلط خيارات كل سؤال. المدار "mix" يسحب من المدارات الأربعة معًا. يرجع [{ q, perm }]. */
export function draw(questions, field, orbit, level, rnd = randomInt) {
  const pool = questions.filter(q => q.field === field && (orbit === 'mix' || q.orbit === orbit));
  const want = MIX[level];
  const picked = [], leftovers = [];
  for (let lv = 1; lv <= 3; lv++) {
    const bucket = shuffle(pool.filter(q => q.lv === lv), rnd);
    const take = Math.min(want[lv - 1], bucket.length);
    picked.push(...bucket.slice(0, take));
    leftovers.push(...bucket.slice(take));
  }
  const need = countFor(level) - picked.length;       // تعويض النقص لو المجموعة أصغر
  if (need > 0) picked.push(...shuffle(leftovers, rnd).slice(0, need));
  const out = [];
  for (let lv = 1; lv <= 3; lv++) out.push(...shuffle(picked.filter(q => q.lv === lv), rnd));
  return out.map(q => ({ q, perm: shuffle([0, 1, 2, 3], rnd) }));
}

/* ---------- عرض سؤال وتصحيح إجابة ---------- */
export function viewOf(s, byId) {
  const { id, perm } = s.items[s.index];
  const q = byId.get(id);
  const en = s.lang === 'en' ? q.en : null;
  const opts = (en && en.o) || q.o;
  return { index: s.index + 1, total: s.items.length, id: q.id, orbit: q.orbit, lv: q.lv, q: (en && en.q) || q.q, o: perm.map(i => opts[i]), src: q.src, limitMs: LIMIT_MS };
}

/* يصحّح إجابة على الجلسة s (يعدّلها). يرجع { ok, pts, ms, correctShown, q, finished }. */
export function grade(s, choice, byId, now) {
  const { id, perm } = s.items[s.index];
  const q = byId.get(id);
  const elapsed = Math.max(0, now - s.sentAt);
  const timedOut = elapsed > LIMIT_MS + GRACE_MS;
  const chosen = Number.isInteger(choice) && choice >= 0 && choice < 4 ? perm[choice] : -1;
  const ok = !timedOut && chosen === q.a;
  const ms = Math.min(elapsed, LIMIT_MS);
  const pts = ok ? BASE_POINTS + roundEven(MAX_BONUS * Math.max(0, 1 - ms / LIMIT_MS)) : 0;
  s.score += pts; if (ok) s.correct++; s.totalMs += ms;
  s.log.push({ qid: q.id, ok, ms });
  s.index++;
  return { ok, pts, ms, correctShown: perm.indexOf(q.a), q, finished: s.index >= s.items.length };
}

/* ---------- الترتيب ---------- */
const key = r => r.name.trim().toLowerCase();
/* أفضل جولة لكل اسم (بدون حساسية للحالة) */
export function bestPerName(rounds) {
  const g = new Map();
  for (const r of rounds) { const k = key(r); (g.get(k) || g.set(k, []).get(k)).push(r); }
  const cmp = (a, b) => b.score - a.score || a.ms - b.ms;
  return [...g.values()].map(l => l.slice().sort(cmp)[0]).sort(cmp);
}
export const distinctNames = rounds => new Set(rounds.map(key)).size;

/* ---------- الأيام (توقيت الرياض) ---------- */
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' });
const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Riyadh', hour: '2-digit', hourCycle: 'h23' });
export const dayOf = ts => dayFmt.format(ts);
export const hourOf = ts => parseInt(hourFmt.format(ts), 10);

/* ---------- أدوات CSV (منع حقن الصيغ في Excel) ---------- */
export const csvE = s => '"' + String(s).replace(/"/g, '""') + '"';
export const csvSafe = s => (s.length > 0 && '=+-@\t\r'.includes(s[0]) ? "'" + s : s);
export const sec1 = ms => (Math.round(ms / 100) / 10).toFixed(1);
