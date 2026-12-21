// "Done" ticks students set on their own page, and their Notion lessons. Kept in the Notion database
// "Student ticks" (under Desk): one row per student and task. Students reach this only with their access code.
const { notion, queryAll, IDS } = require('./notion');

const DB = () => process.env.NOTION_TICKS_DATABASE_ID || '43c8c84386cd81f1b1ecd94be3b08984';
const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');
const rich = s => [{ type: 'text', text: { content: String(s || '').slice(0, 2000) } }];
const plain = id => String(id || '').replace(/-/g, '');

async function ticksFor(studentId) {
  const rows = await queryAll(DB(), { property: 'Student', rich_text: { equals: plain(studentId) } });
  const out = {};
  for (const r of rows) { const item = text(r.properties['Item']); if (item) out[item] = { rowId: r.id, on: ((r.properties['Done on'] || {}).date || {}).start || '' }; }
  return out;
}

async function setTick(studentId, item, title, on) {
  const have = await ticksFor(studentId);
  const key = plain(item);
  if (on) {
    if (have[key]) return have[key];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());
    await notion('/pages', { method: 'POST', body: JSON.stringify({ parent: { database_id: DB() }, properties: {
      Key: { title: rich(plain(studentId) + ':' + key) }, Student: { rich_text: rich(plain(studentId)) }, Item: { rich_text: rich(key) },
      Title: { rich_text: rich(title) }, 'Done on': { date: { start: today } } } }) });
    return { on: today };
  }
  if (have[key]) await notion(`/pages/${have[key].rowId}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
  return null;
}

// Notion lessons made for this student: Assignments on the Notion platform, assigned to them.
// Notion lessons: the student's own copies, kept as subpages of their page under "Notion Classrooms"
// (the template link in Assignments is not theirs).
const CLASSROOMS = () => process.env.NOTION_CLASSROOMS_PAGE_ID || '1c98c84386cd804690d1cedac36080dd';
const norm = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
async function children(id) {
  const out = []; let cur = '';
  do { const r = await notion(`/blocks/${id}/children?page_size=100${cur ? '&start_cursor=' + cur : ''}`); out.push(...r.results); cur = r.has_more ? r.next_cursor : ''; } while (cur);
  return out.filter(b => b.type === 'child_page' && !b.archived && !b.in_trash);
}
// every word of the classroom title starts a word of the student's name ("Simona K" → "Simona Kol", "ŽUR" → "Sigitas D ZUR")
function fits(title, name) { const c = norm(title), n = norm(name); return c.length > 0 && c.every(w => n.some(x => x.startsWith(w))); }
async function classroomFor(name) {
  const rooms = (await children(CLASSROOMS())).filter(b => fits(b.child_page.title, name));
  rooms.sort((a, b) => norm(b.child_page.title).join('').length - norm(a.child_page.title).join('').length);
  return rooms[0] || null;
}
function cleanTitle(t, name, room) {
  const words = new Set([...norm(name), ...norm(room)]);
  const m = String(t).match(/^(.*?)\s+-\s+(?:for\s+)?([^-]+)$/i);
  if (m && norm(m[2]).every(w => words.has(w) || [...words].some(x => x.startsWith(w)))) return m[1].trim();
  return String(t).trim();
}
async function notionLessons(studentId, name) {
  if (!name) { const p = await notion(`/pages/${studentId}`); name = text(p.properties['Name']); }
  const room = await classroomFor(name);
  if (!room) return [];
  // never show one student's lessons to another: the classroom must fit this student alone
  const all = (await require('../lessons/students').loadStudents().catch(() => [])).map(x => x.name);
  if (all.filter(n => fits(room.child_page.title, n)).length > 1) return [];
  const kids = await children(room.id);
  const pages = [];
  for (const k of kids) pages.push(await notion(`/pages/${k.id}`).catch(() => null)); // one at a time, Notion's limit
  return kids.map((k, i) => ({
    id: plain(k.id), title: cleanTitle(k.child_page.title, name, room.child_page.title) || 'Lesson',
    url: (pages[i] && (pages[i].public_url || pages[i].url)) || 'https://www.notion.so/' + plain(k.id),
    date: (k.created_time || '').slice(0, 10)
  })).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
// For Desk: which classroom page each student got
async function classroomMap(names) {
  const rooms = await children(CLASSROOMS());
  return names.map(n => { const r = rooms.filter(b => fits(b.child_page.title, n)).sort((a, b) => norm(b.child_page.title).join('').length - norm(a.child_page.title).join('').length)[0];
    return { name: n, room: r ? r.child_page.title : '' }; });
}
module.exports = { ticksFor, setTick, notionLessons, classroomMap, plain };
