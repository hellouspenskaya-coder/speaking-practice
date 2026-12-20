// Reads each student's Progress database (inline in the student's page in Students). Reads only.
// The Progress databases differ from student to student, so every field is found by name and type,
// and what is missing or different is reported (lessonsMoney → survey) instead of guessed.
const { notion, queryAll } = require('../set-delivery/notion');

const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');
const plain = s => String(s || '').trim().toLowerCase();

const dbCache = new Map();      // studentId -> { at, dbId, title } (or { at, dbId: null })
const schemaCache = new Map();  // dbId -> { at, schema }
const TTL = 30 * 60 * 1000;

// Progress database ids remembered in Notion (Lesson reminders, Kind "progress"), read once per instance.
let known = null;
async function knownIds() {
  if (known && Date.now() - known.at < TTL) return known.map;
  try { known = { at: Date.now(), map: (await require('./store').loadChoices()).progress || {} }; }
  catch (e) { known = { at: Date.now(), map: {} }; }
  return known.map;
}

async function findProgressDb(studentId) {
  const c = dbCache.get(studentId);
  if (c && Date.now() - c.at < TTL) return c;
  const map = await knownIds(), k = map[studentId.replace(/-/g, '')] || map[studentId];
  if (k && k.dbId) {
    try {
      const db = await notion(`/databases/${k.dbId}`);
      const v = { at: Date.now(), dbId: db.id, title: ((db.title || []).map(t => t.plain_text).join('') || 'Progress').trim() };
      dbCache.set(studentId, v); schemaCache.set(db.id, { at: Date.now(), schema: readSchema(db) });
      return v;
    } catch (e) { /* moved or deleted: search the page again */ }
  }
  let cursor, found = null;
  do {
    const data = await notion(`/blocks/${studentId}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`);
    for (const b of data.results) {
      if (b.type === 'child_database' && /^progress/i.test((b.child_database.title || '').trim())) { found = { dbId: b.id, title: b.child_database.title.trim() }; break; }
    }
    cursor = !found && data.has_more ? data.next_cursor : null;
  } while (cursor);
  const v = { at: Date.now(), dbId: found ? found.dbId : null, title: found ? found.title : '' };
  dbCache.set(studentId, v);
  if (found) { try { const key = studentId.replace(/-/g, ''); await require('./store').saveProgressId(map[key] || map[studentId], key, found.dbId); map[key] = { dbId: found.dbId }; } catch (e) { /* only a shortcut */ } }
  return v;
}

// Which property plays which part in this Progress database.
function readSchema(db) {
  const props = db.properties || {};
  const byName = n => Object.values(props).find(p => plain(p.name) === plain(n));
  const title = Object.values(props).find(p => p.type === 'title');
  const date = byName('Date') && byName('Date').type === 'date' ? byName('Date') : null;
  const payDate = Object.values(props).find(p => p.type === 'date' && p !== date && /pa(id|yment)/i.test(p.name)) || null;
  const payment = byName('Payment') && byName('Payment').type === 'select' ? byName('Payment') : null;
  const number = byName('Number of lesson for Invoice');
  const sum = byName('Sum for Invoice');
  const price = byName('Lesson price');
  const ht = byName('HT');
  const assignments = byName('Assignments');
  return {
    title: title ? title.name : null,
    date: date ? date.name : null,
    payDate: payDate ? payDate.name : null,
    payment: payment ? payment.name : null,
    paymentOptions: payment ? payment.select.options.map(o => o.name) : [],
    number: number && number.type === 'number' ? number.name : null,
    sum: sum ? sum.name : null,
    sumType: sum ? sum.type : null,
    price: price && price.type === 'number' ? price.name : null,
    ht: ht ? ht.name : null,
    assignments: assignments && assignments.type === 'relation' ? assignments.name : null
  };
}

async function schemaOf(dbId) {
  const c = schemaCache.get(dbId);
  if (c && Date.now() - c.at < TTL) return c.schema;
  const db = await notion(`/databases/${dbId}`);
  const schema = readSchema(db);
  schemaCache.set(dbId, { at: Date.now(), schema });
  return schema;
}

function num(p) {
  if (!p) return null;
  if (typeof p.number === 'number') return p.number;
  if (p.formula && typeof p.formula.number === 'number') return p.formula.number;
  return null;
}
const dateStart = p => (p && p.date && p.date.start ? p.date.start.slice(0, 10) : null);

// Lesson rows of one Progress database on or after `since` (YYYY-MM-DD).
async function rowsSince(dbId, schema, since) {
  if (!schema.date) return [];
  const pages = await queryAll(dbId, { property: schema.date, date: { on_or_after: since } });
  return pages.map(p => {
    const pr = p.properties;
    return {
      id: p.id,
      date: dateStart(pr[schema.date]),
      title: schema.title ? text(pr[schema.title]).trim() : '',
      payment: schema.payment ? (((pr[schema.payment] || {}).select || {}).name || '').trim() : '',
      payDate: schema.payDate ? dateStart(pr[schema.payDate]) : null,
      number: schema.number ? num(pr[schema.number]) : null,
      sum: schema.sum ? num(pr[schema.sum]) : null,
      price: schema.price ? num(pr[schema.price]) : null,
      ht: schema.ht ? text(pr[schema.ht]).trim() : '',
      assignments: schema.assignments ? ((pr[schema.assignments] || {}).relation || []).length : 0,
      assignmentIds: schema.assignments ? ((pr[schema.assignments] || {}).relation || []).map(r => r.id) : []
    };
  }).filter(r => r.date).sort((a, b) => a.date.localeCompare(b.date));
}

// What is missing or different in this database, in plain words for Anna.
function problems(schema) {
  const out = [];
  if (!schema.date) out.push('no Date field');
  if (!schema.payment) out.push('no Payment field');
  if (!schema.payDate) out.push('no payment date field');
  if (!schema.number) out.push('no "Number of lesson for Invoice"');
  if (!schema.sum) out.push('no "Sum for Invoice"');
  if (!schema.price) out.push('no "Lesson price" yet');
  return out;
}

// Runs fn over items, at most `limit` at a time (Notion allows about 3 requests a second).
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// Every active student: their Progress database, its fields and their lessons since `since`.
async function progressFor(students, since) {
  return pool(students, 3, async s => {
    try {
      const found = await findProgressDb(s.id);
      if (!found.dbId) return { studentId: s.id, student: s.name, error: 'No Progress database found on the student page (or the connection has no access to it).' };
      const schema = await schemaOf(found.dbId);
      const rows = await rowsSince(found.dbId, schema, since);
      return { studentId: s.id, student: s.name, dbId: found.dbId, dbTitle: found.title, schema, problems: problems(schema), rows };
    } catch (e) {
      return { studentId: s.id, student: s.name, error: e.message };
    }
  });
}

function forgetSchema(dbId) { schemaCache.delete(dbId); }

module.exports = { forgetSchema, findProgressDb, schemaOf, rowsSince, progressFor, readSchema, problems, pool };
