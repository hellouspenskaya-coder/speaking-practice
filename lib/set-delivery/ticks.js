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
async function notionLessons(studentId) {
  if (!IDS.assignments()) return [];
  const rows = await queryAll(IDS.assignments(), { and: [
    { property: 'Assigned to', relation: { contains: studentId } },
    { property: 'Platform', select: { equals: 'notion' } }
  ] });
  return rows.map(r => {
    const t = Object.values(r.properties).find(p => p.type === 'title');
    return { id: plain(r.id), title: text(t).trim() || 'Lesson', url: (r.properties['URL'] || {}).url || '', date: (r.created_time || '').slice(0, 10) };
  }).filter(x => /^https:\/\/([\w-]+\.)?notion\.(so|site|com)\//.test(x.url));
}

module.exports = { ticksFor, setTick, notionLessons, plain };
