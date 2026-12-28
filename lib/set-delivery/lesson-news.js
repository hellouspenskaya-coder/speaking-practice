// Morning notice of new Notion lessons: a page that appeared under the student's page in Notion Classrooms
// (made there, or moved in from Task Templates) since the last check. Pages already there on the first check
// are only remembered, never announced. What was seen is kept per student in "Lesson reminders" (Kind "seen").
const { notion, queryAll } = require('./notion');
const { notionLessons, lessonUrl } = require('./ticks');

const DB = () => process.env.NOTION_LESSON_REMINDERS_DATABASE_ID || '4398c84386cd81e184c2fc19e0c68027';
const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');
const chunks = s => { const out = []; for (let i = 0; i < s.length && out.length < 100; i += 1900) out.push({ type: 'text', text: { content: s.slice(i, i + 1900) } }); return out; };
const plain = id => String(id || '').replace(/-/g, '');

async function loadSeen() {
  // keys are "seen:<student id>"; filtering by the title, not by Kind, works before the Kind option exists
  const rows = await queryAll(DB(), { property: 'Key', title: { starts_with: 'seen:' } });
  const out = new Map();
  for (const r of rows) out.set(plain(text(r.properties['Key']).slice(5)), { pageId: r.id, ids: new Set(text(r.properties['Reminder text']).split(/\s+/).filter(Boolean)) });
  return out;
}

async function saveSeen(existing, studentId, ids) {
  const properties = { Key: { title: [{ type: 'text', text: { content: 'seen:' + plain(studentId) } }] }, Kind: { select: { name: 'seen' } }, 'Reminder text': { rich_text: chunks([...ids].join(' ')) } };
  if (existing) return notion(`/pages/${existing.pageId}`, { method: 'PATCH', body: JSON.stringify({ properties }) });
  return notion('/pages', { method: 'POST', body: JSON.stringify({ parent: { database_id: DB() }, properties }) });
}

// students: [{ id, name, email, archived }]. Stops looking when the deadline (ms) passes; the rest wait for tomorrow.
// Returns Map studentId -> { lessons: [{ id, title, url }], commit() } for students with something new.
async function findNews(students, deadline) {
  const seen = await loadSeen(), ctx = {}, news = new Map(), baseline = [];
  const todo = students.filter(st => !st.archived && st.email);
  let next = 0;
  // three students at a time (Notion allows about three requests a second; notion() waits and retries when asked)
  await Promise.all([0, 1, 2].map(async () => { while (next < todo.length) { const st = todo[next++]; if (Date.now() > deadline) return; await one(st); } }));
  return { news, baseline };
  async function one(st) {
    let list;
    try { list = await notionLessons(st.id, st.name, { ctx, urls: false }); } catch (e) { return; }
    if (!list.found) return; // no page in Classrooms; an empty page still gets remembered, so its first lesson is announced
    const had = seen.get(plain(st.id));
    if (!had) { baseline.push(st.name); try { await saveSeen(null, st.id, new Set(list.map(l => l.id))); } catch (e) { /* try again tomorrow */ } return; }
    const fresh = list.filter(l => !had.ids.has(l.id));
    if (!fresh.length) return;
    for (const l of fresh) l.url = await lessonUrl(l.id);
    news.set(st.id, { lessons: fresh, commit: () => saveSeen(had, st.id, new Set([...had.ids, ...fresh.map(l => l.id)])) });
  }
}

module.exports = { findNews };
