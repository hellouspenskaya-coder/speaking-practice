// Writes one lesson from the Desk into Notion, only when Anna presses Save:
//   the lesson row in the student's Progress (created, or the day's row updated),
//   chosen assignments (link sets into the student's To send; the rest into the row's Assignments and Assigned to),
//   and money received (a new Income row in Money Flow).
const { notion, IDS, addAssignedTo, fullRelation } = require('../set-delivery/notion');
const { findProgressDb, schemaOf, rowsSince, forgetSchema } = require('./progress');
const { assignmentTitle, assignmentFromPage } = require('./desk');

const rich = s => (s ? [{ type: 'text', text: { content: String(s).slice(0, 2000) } }] : []);
const MONEY_DB = () => (process.env.LESSONS_MONEY_FLOW_IDS || '2dd8c84386cd81629c8dc76303804dc4').split(',')[0].trim();
const ymdOk = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

// Search Assignments by title, newest first.
// studentId: what this student already had (Assigned to or Sent to) is marked and goes to the end
// Everything a student already had (their Assignments and Sent sets, read in full), as plain ids.
// Kept for two minutes, since the search asks again with every few letters typed.
const givenCache = new Map();
async function givenTo(studentId) {
  const k = String(studentId).replace(/-/g, ''), hit = givenCache.get(k);
  if (hit && Date.now() - hit.at < 120000) return hit.ids;
  const ids = new Set();
  try {
    const st = await notion(`/pages/${studentId}`);
    for (const name of ['Assignments', 'Sent sets']) if (st.properties[name]) for (const id of await fullRelation(st, name)) ids.add(String(id).replace(/-/g, ''));
  } catch (e) { /* the set side still helps */ }
  givenCache.set(k, { at: Date.now(), ids });
  return ids;
}
function forgetGiven(studentId) { givenCache.delete(String(studentId).replace(/-/g, '')); }

async function findAssignments(q, studentId) {
  const data = await notion(`/databases/${IDS.assignments()}/query`, { method: 'POST', body: JSON.stringify({
    page_size: 20,
    filter: { property: 'Assignment Title', title: { contains: String(q || '').slice(0, 100) } },
    sorts: [{ timestamp: 'created_time', direction: 'descending' }]
  }) });
  const me = String(studentId || '').replace(/-/g, '');
  // what this student already had: their own Assignments and Sent sets (read in full), and the set's Assigned to / Sent to
  const mine = me ? await givenTo(studentId) : new Set();
  const had = p => !!me && (mine.has(p.id.replace(/-/g, '')) || ['Assigned to', 'Sent to'].some(k => (((p.properties[k] || {}).relation) || []).some(r => r.id.replace(/-/g, '') === me)));
  const items = data.results.map(p => ({ ...assignmentFromPage(p), given: had(p) }));
  const fresh = items.filter(x => !x.given).concat(items.filter(x => x.given));
  return setsBeforeTests(fresh);
}

// "Title · test" (the word test) never stands above "Title" itself (the set that is emailed)
function setsBeforeTests(items) {
  const out = items.slice();
  for (let i = 0; i < out.length; i++) {
    const base = out[i].title.replace(/\s*·\s*test\s*$/i, '');
    if (base === out[i].title) continue;
    const j = out.findIndex((x, k) => k > i && x.title === base);
    if (j > 0) { const [set] = out.splice(j, 1); out.splice(i, 0, set); i++; }
  }
  return out;
}

async function ensurePriceColumn(dbId, schema) {
  if (schema.price) return schema.price;
  await notion(`/databases/${dbId}`, { method: 'PATCH', body: JSON.stringify({ properties: { 'Lesson price': { number: { format: 'euro' } } } }) });
  forgetSchema(dbId);
  return 'Lesson price';
}

async function addToSend(studentId, ids) {
  const page = await notion(`/pages/${studentId}`);
  const cur = await fullRelation(page, 'To send');
  const next = [...new Set([...cur, ...ids])];
  if (next.length === cur.length) return;
  await notion(`/pages/${studentId}`, { method: 'PATCH', body: JSON.stringify({ properties: { 'To send': { relation: next.map(id => ({ id })) } } }) });
}

async function writeLesson(b) {
  if (b && b.studentId) forgetGiven(b.studentId);
  const studentId = String(b.studentId || ''), date = String(b.date || '');
  if (!studentId || !ymdOk(date)) throw new Error('Student and date are needed');
  const found = await findProgressDb(studentId);
  if (!found.dbId) throw new Error('No Progress database found for this student');
  let schema = await schemaOf(found.dbId);
  if (!schema.title || !schema.date) throw new Error('This Progress database has no title or Date field');

  // The day's row, if there is one.
  const dayRows = (await rowsSince(found.dbId, schema, date)).filter(r => r.date === date);
  const row = b.rowId ? dayRows.find(r => r.id === b.rowId) : dayRows[0];

  // Sort the new assignments by where they go.
  const newIds = [...new Set((b.addAssignments || []).map(String))];
  const items = await Promise.all(newIds.map(assignmentTitle));
  const toLesson = items.filter(i => i.route === 'lesson').map(i => i.id);
  const toSend = items.filter(i => i.route === 'send').map(i => i.id);

  const props = {};
  const title = b.lateCancel ? ('Late cancel' + (b.title ? ': ' + b.title : '')) : (b.title || '');
  props[schema.title] = { title: rich(title) };
  props[schema.date] = { date: { start: date } };
  if (schema.ht) props[schema.ht] = { rich_text: rich(b.ht || '') };
  // Both kinds go in the lesson's Assignments, so the row shows everything given; only the emailed ones go to To send.
  if (schema.assignments && (newIds.length || b.removeAssignments)) {
    const keep = (row ? row.assignmentIds : []).filter(id => !(b.removeAssignments || []).includes(id));
    props[schema.assignments] = { relation: [...new Set([...keep, ...toLesson, ...toSend])].map(id => ({ id })) };
  }
  if (b.price !== undefined && b.price !== null && b.price !== '') {
    const name = await ensurePriceColumn(found.dbId, schema);
    props[name] = { number: Number(b.price) };
  }
  if (schema.payment && b.payment !== undefined) props[schema.payment] = { select: b.payment ? { name: String(b.payment) } : null };
  if (schema.payDate && b.payDate !== undefined) props[schema.payDate] = { date: ymdOk(b.payDate) ? { start: b.payDate } : null };

  const saved = row
    ? await notion(`/pages/${row.id}`, { method: 'PATCH', body: JSON.stringify({ properties: props }) })
    : await notion('/pages', { method: 'POST', body: JSON.stringify({ parent: { database_id: found.dbId }, properties: props }) });

  for (const id of toLesson) await addAssignedTo(id, studentId);
  if (toSend.length) await addToSend(studentId, toSend);

  let money = null;
  const r = b.received || {};
  if (Number(r.amount) > 0) {
    money = await notion('/pages', { method: 'POST', body: JSON.stringify({ parent: { database_id: MONEY_DB() }, properties: {
      'Payment Description': { title: rich(`${b.studentName || 'Lesson'} · ${date.split('-').reverse().join('.')}`) },
      Euro: { number: Number(r.amount) },
      Paid: { date: { start: ymdOk(r.date) ? r.date : date } },
      'Payment method': r.method ? { select: { name: String(r.method) } } : { select: null },
      'in or out': { select: { name: 'Income' } },
      '🪜 Students table': { relation: [{ id: studentId }] }
    } }) });
  }
  return { rowId: saved.id, created: !row, sentToQueue: toSend.length, addedToLesson: toLesson.length, moneyRow: money ? money.id : null };
}

// One price for every lesson of a student since a date that has no price yet (rows that have one are left as they are).
async function fillPrices(studentId, price, since) {
  const found = await findProgressDb(studentId);
  if (!found.dbId) throw new Error('No Progress database found for this student');
  let schema = await schemaOf(found.dbId);
  const name = await ensurePriceColumn(found.dbId, schema);
  schema = await schemaOf(found.dbId);
  const rows = (await rowsSince(found.dbId, schema, since)).filter(r => r.price == null && !/not applied/i.test(r.payment));
  for (const r of rows) await notion(`/pages/${r.id}`, { method: 'PATCH', body: JSON.stringify({ properties: { [name]: { number: Number(price) } } }) });
  return { filled: rows.length };
}

module.exports = { givenTo, forgetGiven, writeLesson, findAssignments, ensurePriceColumn, fillPrices };
