// "Ideas" for one student in Desk (reads only), loaded when Anna opens the block:
//   - where they are in the coursebook: the latest Progress row with a unit mark like "Beg 5C WB Gr" or "PreInt TB 10B";
//   - their tracks: what was sent, what comes next (a "test" set shows up as the next one);
//   - Notion assignments of their level they have not had yet (Platform notion, not Group format).
const { notion, queryAll, IDS, fullRelation } = require('../set-delivery/notion');
const { findProgressDb, schemaOf, rowsSince } = require('./progress');

const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const LEVEL_WORD = /\b(beg|beginner|el|elem|elementary|preint|pre-int|pre-intermediate|int|inter|intermediate|upint|up-int|upper|upper-int|adv|advanced)\b/i;
const UNIT = /\b\d{1,2} ?[A-F]\b/;
const BOOK = /\b(SB|WB|TB)\b/i;
function coursebookMark(s) {
  const t = String(s || '');
  if (!UNIT.test(t)) return false;
  return LEVEL_WORD.test(t) || BOOK.test(t);
}

async function coursebook(studentId, ymd) {
  const found = await findProgressDb(studentId);
  if (!found.dbId) return null;
  const schema = await schemaOf(found.dbId);
  const rows = (await rowsSince(found.dbId, schema, addDays(ymd, -365))).filter(r => r.date <= ymd).reverse();
  const r = rows.find(x => coursebookMark(x.title) || coursebookMark(x.ht));
  return r ? { date: r.date, text: coursebookMark(r.title) ? r.title : r.ht } : null;
}

const setOrder = (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.created.localeCompare(b.created);

async function tracksFor(page, studentId) {
  const sentIds = new Set(await fullRelation(page, 'Sent sets'));
  const trackIds = new Set();
  // tracks from subscriptions
  for (const r of ((page.properties['Subscriptions'] || {}).relation || []).slice(0, 6)) {
    try { const sp = await notion(`/pages/${r.id}`); for (const t of ((sp.properties['Track'] || {}).relation || [])) trackIds.add(t.id); } catch (e) { /* skip */ }
  }
  // tracks of the latest sets sent by hand; sets with no Track but a numbered part in their link
  // (listening.html?test=fce-1&part=2) make a series of their own
  const series = new Map();
  for (const id of [...sentIds].slice(-10)) {
    try {
      const ap = await notion(`/pages/${id}`);
      const tr = (ap.properties['Track'] || {}).relation || [];
      if (tr.length) { if (trackIds.size < 6) for (const t of tr) trackIds.add(t.id); continue; }
      const u = String((ap.properties['URL'] || {}).url || ''), m = u.match(/[?&]test=([\w-]+)&part=\d+/);
      if (m && !series.has(m[1])) series.set(m[1], text(ap.properties['Assignment Title']).replace(/\s+Part\s+\d+.*$/i, '') || m[1]);
    } catch (e) { /* skip */ }
  }
  const out = [];
  for (const tid of [...trackIds].slice(0, 6)) {
    try {
      const tp = await notion(`/pages/${tid}`);
      const name = text(Object.values(tp.properties).find(x => x.type === 'title')) || 'Track';
      const sets = (await queryAll(IDS.assignments(), { property: 'Track', relation: { contains: tid } })).map(p => ({
        id: p.id, title: text(p.properties['Assignment Title']) || 'Untitled set',
        order: (p.properties['Order'] || {}).number ?? null, created: p.created_time, sent: sentIds.has(p.id)
      })).sort(setOrder);
      const sent = sets.filter(s => s.sent);
      if (!sent.length) continue; // a track this student has nothing from yet
      const next = sets.filter(s => !s.sent).slice(0, 8); // several, so small sets can be added one after another
      out.push({ name, total: sets.length, sent: sent.length, last: sent[sent.length - 1].title, next: next.map(s => ({ id: s.id, title: s.title })) });
    } catch (e) { /* skip this track */ }
  }
  for (const [key, name] of [...series].slice(0, 4)) {
    try {
      const partOf = p => Number((String((p.properties['URL'] || {}).url || '').match(/[?&]part=(\d+)/) || [])[1]) || 0;
      const sets = (await queryAll(IDS.assignments(), { property: 'URL', url: { contains: 'test=' + key + '&' } }))
        .map(p => ({ id: p.id, title: text(p.properties['Assignment Title']) || 'Untitled set', part: partOf(p), sent: sentIds.has(p.id) }))
        .sort((a, b) => a.part - b.part);
      const sent = sets.filter(x => x.sent), next = sets.filter(x => !x.sent).slice(0, 8);
      if (!sent.length || !next.length) continue;
      out.push({ name, total: sets.length, sent: sent.length, last: sent[sent.length - 1].title, next: next.map(x => ({ id: x.id, title: x.title })) });
    } catch (e) { /* skip this series */ }
  }
  return out;
}

async function notGiven(studentId, level) {
  if (!level) return [];
  const data = await notion(`/databases/${IDS.assignments()}/query`, { method: 'POST', body: JSON.stringify({
    page_size: 100,
    filter: { and: [
      { property: 'Platform', select: { equals: 'notion' } },
      { property: 'Level', multi_select: { contains: level } },
      { property: 'Format', select: { does_not_equal: 'Group' } },
      { property: 'Assigned to', relation: { does_not_contain: studentId } }
    ] },
    sorts: [{ timestamp: 'created_time', direction: 'descending' }]
  }) });
  return data.results.map(p => ({
    id: p.id,
    title: text(p.properties['Assignment Title']) || 'Untitled',
    url: p.url,
    skills: (((p.properties['Skill'] || {}).multi_select) || []).map(o => o.name),
    area: (((p.properties['Area'] || {}).multi_select) || []).map(o => o.name)
  }));
}

async function ideasFor(studentId, ymd) {
  const page = await notion(`/pages/${studentId}`);
  const level = (((page.properties['Level'] || {}).select) || {}).name || '';
  const [book, tracks, notYet] = await Promise.all([
    coursebook(studentId, ymd).catch(() => null),
    tracksFor(page, studentId).catch(() => []),
    notGiven(studentId, level).catch(e => ({ error: e.message }))
  ]);
  return { level, coursebook: book, tracks, notGiven: Array.isArray(notYet) ? notYet : [], errors: Array.isArray(notYet) ? [] : [notYet.error] };
}

module.exports = { ideasFor, coursebookMark };
