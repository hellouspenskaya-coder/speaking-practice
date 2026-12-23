// Anna's choices for lesson reminders, kept in the Notion database "Lesson reminders"
// (under the "Set delivery" page). Only this database is written; Students, Progress and Money Flow are not.
const { notion, queryAll } = require('../set-delivery/notion');

const DB = () => process.env.NOTION_LESSON_REMINDERS_DATABASE_ID || '4398c84386cd81e184c2fc19e0c68027';
const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');
const rich = s => (s ? [{ type: 'text', text: { content: String(s).slice(0, 2000) } }] : []);

async function loadChoices() {
  const pages = await queryAll(DB());
  const titles = {}, lessons = {}, extras = [], progress = {}, todos = [], notes = [];
  for (const p of pages) {
    const pr = p.properties, key = text(pr['Key']).trim(), kind = ((pr['Kind'] || {}).select || {}).name;
    if (!key) continue;
    if (kind === 'title') titles[key] = { pageId: p.id, studentId: ((pr['Student'] || {}).relation || [])[0]?.id || null, notLesson: !!(pr['Not a lesson'] || {}).checkbox };
    if (kind === 'lesson') lessons[key] = { pageId: p.id, text: text(pr['Reminder text']), skip: !!(pr['Skip'] || {}).checkbox };
    if (kind === 'progress') progress[key] = { pageId: p.id, dbId: text(pr['Reminder text']).trim() };
    if (kind === 'note' || kind === 'note-sent') notes.push({ key, pageId: p.id, sent: kind === 'note-sent', studentId: ((pr['Student'] || {}).relation || [])[0]?.id || null, date: (((pr['Date'] || {}).date) || {}).start || null, text: text(pr['Reminder text']) });
    if (kind === 'todo') todos.push({ key, pageId: p.id, studentId: ((pr['Student'] || {}).relation || [])[0]?.id || null, date: (((pr['Date'] || {}).date) || {}).start || null, note: text(pr['Reminder text']) });
    if (kind === 'extra') extras.push({ key, pageId: p.id, studentId: ((pr['Student'] || {}).relation || [])[0]?.id || null, date: (((pr['Date'] || {}).date) || {}).start || null });
  }
  return { titles, lessons, extras, progress, todos, notes };
}

async function upsert(existingId, properties) {
  if (existingId) return notion(`/pages/${existingId}`, { method: 'PATCH', body: JSON.stringify({ properties }) });
  return notion('/pages', { method: 'POST', body: JSON.stringify({ parent: { database_id: DB() }, properties }) });
}

async function saveTitle(choices, titleKey, { studentId, notLesson }) {
  return upsert(choices.titles[titleKey]?.pageId, {
    Key: { title: rich(titleKey) }, Kind: { select: { name: 'title' } },
    Student: { relation: studentId ? [{ id: studentId }] : [] }, 'Not a lesson': { checkbox: !!notLesson }
  });
}

async function saveLesson(choices, id, { date, text: t, skip }) {
  return upsert(choices.lessons[id]?.pageId, {
    Key: { title: rich(id) }, Kind: { select: { name: 'lesson' } }, Date: { date: date ? { start: date } : null },
    'Reminder text': { rich_text: rich(t || '') }, Skip: { checkbox: !!skip }
  });
}

// A lesson added in Desk that is not in the calendar, so the day still shows it.
async function saveExtra(studentId, date) {
  const key = `extra:${studentId}:${date}`;
  const { extras } = await loadChoices();
  if (extras.some(x => x.key === key)) return null;
  return upsert(null, { Key: { title: rich(key) }, Kind: { select: { name: 'extra' } }, Student: { relation: [{ id: studentId }] }, Date: { date: { start: date } } });
}

// Where each student's Progress database is, remembered so a cold start does not search every student page again.
// Kept as rows of Kind "progress": Key = student id, the database id in "Reminder text".
async function saveProgressId(existing, studentId, dbId) {
  return upsert(existing && existing.pageId, { Key: { title: rich(studentId) }, Kind: { select: { name: 'progress' } }, 'Reminder text': { rich_text: rich(dbId) } });
}

// "To finish later" on a lesson: homework still to prepare (a set to make, a Notion copy), shown until done.
async function saveTodo(studentId, date, note) {
  const key = `todo:${studentId}:${date}`;
  const { todos } = await loadChoices();
  const had = todos.find(x => x.key === key);
  return upsert(had && had.pageId, { Key: { title: rich(key) }, Kind: { select: { name: 'todo' } }, Student: { relation: [{ id: studentId }] }, Date: { date: { start: date } }, 'Reminder text': { rich_text: rich(note || '') } });
}
async function clearTodo(pageId) {
  return notion(`/pages/${pageId}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
}

// "Note for the student" on a lesson: shown on their page (until a newer one, at most two weeks)
// and emailed once, with the next morning email or Send now. Kind "note" until emailed, then "note-sent".
async function saveNote(studentId, date, note) {
  const key = `note:${studentId}:${date}`;
  const { notes } = await loadChoices();
  const had = notes.find(x => x.key === key);
  if (!String(note || '').trim()) { if (had) await notion(`/pages/${had.pageId}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) }); return null; }
  if (had && had.text === String(note).trim()) return had;
  return upsert(had && had.pageId, { Key: { title: rich(key) }, Kind: { select: { name: 'note' } }, Student: { relation: [{ id: studentId }] }, Date: { date: { start: date } }, 'Reminder text': { rich_text: rich(String(note).trim()) } });
}
async function markNoteSent(pageId) {
  return notion(`/pages/${pageId}`, { method: 'PATCH', body: JSON.stringify({ properties: { Kind: { select: { name: 'note-sent' } } } }) });
}
const same = (a, b) => String(a || '').replace(/-/g, '') === String(b || '').replace(/-/g, '');
// the note the student sees now: the newest one, if it is at most 14 days old
function currentNote(notes, studentId, today) {
  const from = new Date(Date.parse(today + 'T12:00:00Z') - 14 * 86400000).toISOString().slice(0, 10);
  const mine = notes.filter(n => same(n.studentId, studentId) && n.date && n.date.slice(0, 10) >= from).sort((a, b) => b.date.localeCompare(a.date));
  return mine[0] ? { date: mine[0].date.slice(0, 10), text: mine[0].text } : null;
}

module.exports = { loadChoices, saveTitle, saveLesson, saveExtra, saveProgressId, saveTodo, clearTodo, saveNote, markNoteSent, currentNote };
