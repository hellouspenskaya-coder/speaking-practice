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
async function classroomFor(name, ctx) {
  const all = ctx && ctx.rooms ? ctx.rooms : await children(CLASSROOMS());
  if (ctx && !ctx.rooms) ctx.rooms = all;
  const rooms = all.filter(b => fits(b.child_page.title, name));
  rooms.sort((a, b) => norm(b.child_page.title).join('').length - norm(a.child_page.title).join('').length);
  return rooms[0] || null;
}
function cleanTitle(t, name, room) {
  const words = new Set([...norm(name), ...norm(room)]);
  const m = String(t).match(/^(.*?)\s+-\s+(?:for\s+)?([^-]+)$/i);
  if (m && norm(m[2]).every(w => words.has(w) || [...words].some(x => x.startsWith(w)))) return m[1].trim();
  return String(t).trim();
}
// A page of person pages, like ŽUR (Sigitas, Sonata, Aušra Z): a child title is just a name, no " - lesson" part.
const OLD = /^(old|archive|archived|done|past|старое|архив)$/i;
const looksLikePerson = t => !/\s-\s/.test(t) && !OLD.test(String(t).trim()) && norm(t).length >= 1 && norm(t).length <= 2;
// opts.ctx: a shared cache for a run over many students; opts.urls false: skip the page links (one call per lesson)
async function notionLessons(studentId, name, opts = {}) {
  const ctx = opts.ctx || null;
  const st = await notion(`/pages/${studentId}`);
  if (!name) name = text(st.properties['Name']);
  // Students → Notion page (a link to the student's own page in Notion Classrooms) wins over the name match
  const cp = st.properties['Notion page'];
  const cval = String((cp && (cp.url || text(cp))) || '');
  const cid = cval.replace(/-/g, '').match(/[0-9a-f]{32}(?![0-9a-f])/i);
  // a number after the link: show only that many newest lessons ("https://…Irena-T-21f8… 5")
  const lim = Number((cval.match(/\s(\d{1,2})\s*$/) || [])[1]) || 0;
  let roomId, roomTitle;
  if (cid) {
    const pg = await notion(`/pages/${cid[0]}`).catch(() => null);
    if (!pg) return [];
    roomId = pg.id; roomTitle = text(Object.values(pg.properties).find(x => x.type === 'title'));
  } else {
    const room = await classroomFor(name, ctx);
    if (!room) return [];
    // never show one student's lessons to another: the classroom must fit this student alone
    const all = ctx && ctx.names ? ctx.names : (await require('../lessons/students').loadStudents().catch(() => [])).map(x => x.name);
    if (ctx && !ctx.names) ctx.names = all;
    if (all.filter(n => fits(room.child_page.title, n)).length > 1) return [];
    roomId = room.id; roomTitle = room.child_page.title;
  }
  let kids = (await children(roomId)).filter(k => !OLD.test(k.child_page.title.trim()));
  // a company page: go into this student's own subpage, and show nothing if there is none
  if (kids.some(k => looksLikePerson(k.child_page.title))) {
    const own = kids.filter(k => looksLikePerson(k.child_page.title) && fits(k.child_page.title, name));
    if (own.length !== 1) return [];
    roomId = own[0].id; roomTitle = own[0].child_page.title;
    kids = (await children(roomId)).filter(k => !OLD.test(k.child_page.title.trim()));
    if (kids.some(k => looksLikePerson(k.child_page.title))) return [];
  }
  kids.sort((a, b) => (a.created_time < b.created_time ? 1 : -1));
  if (lim) kids = kids.slice(0, lim);
  const pages = [];
  if (opts.urls !== false) for (const k of kids) pages.push(await notion(`/pages/${k.id}`).catch(() => null)); // one at a time, Notion's limit
  const out = kids.map((k, i) => ({
    id: plain(k.id), title: cleanTitle(k.child_page.title, name, roomTitle) || 'Lesson',
    url: opts.urls === false ? '' : (pages[i] && (pages[i].public_url || pages[i].url)) || 'https://www.notion.so/' + plain(k.id),
    date: (k.created_time || '').slice(0, 10)
  })).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  out.found = true; // the student has a page in Classrooms, even an empty one
  return out;
}
async function lessonUrl(id) {
  const pg = await notion(`/pages/${id}`).catch(() => null);
  return (pg && (pg.public_url || pg.url)) || 'https://www.notion.so/' + plain(id);
}
// For Desk: which classroom page each student got
async function classroomMap(names) {
  const rooms = await children(CLASSROOMS());
  return names.map(n => { const r = rooms.filter(b => fits(b.child_page.title, n)).sort((a, b) => norm(b.child_page.title).join('').length - norm(a.child_page.title).join('').length)[0];
    return { name: n, room: r ? r.child_page.title : '' }; });
}
module.exports = { ticksFor, setTick, notionLessons, lessonUrl, classroomMap, plain };
