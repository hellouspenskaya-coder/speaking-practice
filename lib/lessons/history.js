// "Did we do this?": searches everything one student has had. Reads only.
// Lesson rows of every Progress database on the student's page (At the lesson, HT, names of the assignments),
// plus sets and lessons given to them that are on no lesson row.
const { notion, queryAll, IDS, fullRelation } = require('../set-delivery/notion');
const { schemaOf, rowsSince } = require('./progress');

// "5 B" and "5b" are the same; "5B" must not find "15B"
const norm = s => String(s || '').toLowerCase().replace(/(\d)\s+([a-h])\b/g, '$1$2').replace(/\s+/g, ' ').trim();
function matcher(q) {
  const n = norm(q), esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp((/^\d/.test(n) ? '(^|[^0-9])' : '') + esc);
  return s => re.test(norm(s));
}
const plainId = s => String(s).replace(/-/g, '');

async function progressDbs(studentId) {
  const out = [];
  let cursor;
  do {
    const data = await notion(`/blocks/${studentId}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`);
    for (const b of data.results) if (b.type === 'child_database' && /^progress/i.test((b.child_database.title || '').trim())) out.push(b.id);
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return out;
}

async function historyFor(studentId, q) {
  const hit = matcher(q);
  // assignments whose title may match: ask Notion with the longest word, then check the whole phrase here
  const word = norm(q).split(' ').sort((a, b) => b.length - a.length)[0] || '';
  const spaced = word.replace(/^(\d+)([a-h])$/, '$1 $2');
  const [dbs, page, found] = await Promise.all([
    progressDbs(studentId),
    notion(`/pages/${studentId}`),
    queryAll(IDS.assignments(), { or: [...new Set([word, spaced])].map(w => ({ property: 'Assignment Title', title: { contains: w } })) })
  ]);
  const titles = new Map();
  for (const p of found) {
    const t = Object.values(p.properties).find(x => x.type === 'title');
    const name = ((t && t.title) || []).map(x => x.plain_text).join('');
    if (hit(name)) titles.set(plainId(p.id), name);
  }
  const rows = [], onRows = new Set();
  for (const id of dbs) for (const r of await rowsSince(id, await schemaOf(id), '2000-01-01')) {
    const names = [];
    for (const a of r.assignmentIds) if (titles.has(plainId(a))) { names.push(titles.get(plainId(a))); onRows.add(plainId(a)); }
    const title = hit(r.title) ? r.title : '', ht = hit(r.ht) ? r.ht : '';
    if (title || ht || names.length) rows.push({ date: r.date, title: r.title, ht, assignments: names });
  }
  rows.sort((a, b) => b.date.localeCompare(a.date));
  const given = new Set();
  for (const name of ['Assignments', 'Sent sets']) if (page.properties[name]) for (const id of await fullRelation(page, name)) given.add(plainId(id));
  const other = [...titles].filter(([id]) => given.has(id) && !onRows.has(id)).map(x => x[1]);
  return { rows: rows.slice(0, 40), other };
}

module.exports = { historyFor, matcher };
