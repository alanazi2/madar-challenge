/* بنك الأسئلة والتوصيات الافتراضية: ملفات ثابتة داخل الصورة (content/). */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'content');

export function loadContent() {
  const questions = JSON.parse(readFileSync(join(dir, 'questions.json'), 'utf8'));
  const ids = new Set();
  for (const q of questions) {
    if (ids.has(q.id)) throw new Error('duplicate question id ' + q.id);
    ids.add(q.id);
    if (!Array.isArray(q.o) || q.o.length !== 4 || new Set(q.o).size !== 4 || !(q.a >= 0 && q.a <= 3) || !(q.lv >= 1 && q.lv <= 3) || !['pos', 'idn', 'jdg', 'trt'].includes(q.orbit)) throw new Error('invalid question ' + q.id);
  }
  const recs = JSON.parse(readFileSync(join(dir, 'recs.json'), 'utf8'));
  return { questions, byId: new Map(questions.map(q => [q.id, q])), defaultRecs: recs };
}
