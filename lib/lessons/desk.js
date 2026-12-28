// What the Desk shows for one lesson: recent lessons from Progress, what was sent to the student,
// what waits in To send, and the student's "idea" (what to do next). Reads, except saveIdea.
const { notion, recentDeliveries } = require('../set-delivery/notion');
const { findProgressDb, schemaOf, rowsSince } = require('./progress');
const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const titleCache = new Map(); // assignment page id -> { id, title, url, platform, route }
// Where a chosen assignment goes: link sets (practice tools) wait in To send for the email delivery;
// everything else (Notion lessons, Classroom, Twee) is written to the lesson row and Assigned to.
function routeOf(platform, types, skills) {
  // a Notion lesson (or a Classroom one) is given at the lesson; its Type only lists what is inside it
  if (platform === 'notion' || platform === 'GClassroom') return 'lesson';
  // listening sets (Teens Listening and the like) are marked test too, but they go by email
  if (platform === 'practice' && (skills || []).includes('listening')) return 'send';
  if (types.includes('test')) return 'lesson'; // tests are done at the lesson
  if (platform === 'practice' || platform === 'twee' || types.some(t => ['vocpractice', 'text set', 'speaking practice', 'game words', 'story game', 'twee', 'grammar practice'].includes(t))) return 'send';
  return 'lesson';
}
function assignmentFromPage(p) {
  const t = Object.values(p.properties).find(x => x.type === 'title');
  const platform = (((p.properties['Platform'] || {}).select) || {}).name || '';
  const types = (((p.properties['Type'] || {}).multi_select) || []).map(o => o.name);
  const skills = (((p.properties['Skill'] || {}).multi_select) || []).map(o => o.name);
  const grammar = text(p.properties['Grammar']).trim();
  return { id: p.id, title: text(t).trim() || 'Untitled', url: (p.properties['URL'] || {}).url || p.url || '', platform, types, skills, grammar, route: routeOf(platform, types, skills) };
}
// Tests by grammar topic: "either...or / neither...nor" and "<b>either...or.../neither... nor...</b>" are one topic
const topicKey = g => String(g || '').replace(/<[^>]+>/g, ' ').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
let testsCache = null;
async function testsByTopic() {
  if (testsCache) return testsCache;
  const { queryAll, IDS } = require('../set-delivery/notion');
  const rows = await queryAll(IDS.assignments(), { property: 'Type', multi_select: { contains: 'test' } });
  const m = new Map(), all = [];
  for (const p of rows) {
    const a = assignmentFromPage(p), assigned = ((p.properties['Assigned to'] || {}).relation || []).map(r => r.id.replace(/-/g, ''));
    const forLessons = ((p.properties['Test for'] || {}).relation || []).map(r => r.id.replace(/-/g, ''));
    const t = { id: a.id, title: a.title, url: a.url, assigned, forLessons, core: topicKey(a.title.replace(/[·\-–]\s*test\s*$/i, '')) };
    all.push(t); const k = topicKey(a.grammar); if (!k) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(t);
  }
  return (testsCache = { m, all });
}
// the test for a practice set: same Grammar, or else a test whose title (without "· test") starts the set's title
function testFor(tm, n) {
  // a test tied by hand to a Notion lesson ("Test for"): it covers the trainers and grammar inside that lesson
  const nid = String(n.id).replace(/-/g, '');
  const tied = tm.all.find(t => t.forLessons.includes(nid));
  if (tied) return tied;
  const byG = n.grammar ? (tm.m.get(topicKey(n.grammar)) || []).find(t => t.id !== n.id) : null;
  if (byG) return byG;
  const title = topicKey(n.title);
  const pre = tm.all.find(t => t.id !== n.id && t.core.length >= 8 && (title.startsWith(t.core) || t.core.startsWith(title) && title.length >= 8));
  if (pre) return pre;
  // or the words: every main word of the set's title is in the test's ("Present Perfect with how long? for and since"
  // → "Present Perfect: how long (since and for), plus vs Past Simple · test"); the closest such test wins
  const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'with', 'of', 'to', 'in', 'on', 'for', 'plus', 'vs', 'part', 'test', 'clip']);
  const words = t => topicKey(t).split(' ').filter(w => w && !STOP.has(w) && !/^\d+$/.test(w));
  const mine = words(n.title);
  if (mine.length < 3) return null;
  let best = null, bestScore = 0;
  for (const t of tm.all) {
    if (t.id === n.id) continue;
    const tw = new Set(words(t.core));
    if (!mine.every(w => tw.has(w))) continue;
    const score = mine.length / tw.size;
    if (score > bestScore) { best = t; bestScore = score; }
  }
  return best;
}
async function assignmentTitle(id) {
  if (titleCache.has(id)) return titleCache.get(id);
  let v = { id, title: '(no access)', url: '', platform: '', types: [], route: 'lesson' };
  try { v = assignmentFromPage(await notion(`/pages/${id}`)); } catch (e) { /* missing or no access */ }
  titleCache.set(id, v);
  return v;
}

async function lessonDesk(studentId, ymd) {
  const out = { notionUrl: '', idea: '', recent: [], today: [], sent: [], toSend: [], errors: [] };
  const [page, found] = await Promise.all([
    notion(`/pages/${studentId}`).catch(e => { out.errors.push(e.message); return null; }),
    findProgressDb(studentId).catch(e => { out.errors.push(e.message); return {}; })
  ]);
  if (page) {
    out.notionUrl = page.url || '';
    out.idea = text(page.properties['idea']).trim();
    const z = page.properties['Zoom link'];
    out.zoomLink = z ? (z.url || text(z).trim()) : '';
    const ids = ((page.properties['To send'] || {}).relation || []).map(r => r.id).slice(0, 6);
    out.toSend = await Promise.all(ids.map(assignmentTitle));
    out.page = ((page.properties['Page link'] || {}).url) || '';
    // "Notes" toggle on the student's page (family, work…): read next to the subscriptions below
    const aboutP = aboutFor(studentId).catch(() => null);
    // automatic sending: this student's track subscriptions (rhythm, next date, what is left)
    try {
      const { queryAll, IDS } = require('../set-delivery/notion');
      const subs = await queryAll(IDS.subscriptions(), { property: 'Student', relation: { contains: studentId } });
      out.subs = await Promise.all(subs.map(async p => {
        const pr = p.properties, tid = ((pr['Track'] || {}).relation || [])[0]?.id;
        let track = text(pr['Subscription']).trim();
        if (tid) { try { const tp = await notion(`/pages/${tid}`); track = text(Object.values(tp.properties).find(x => x.type === 'title')) || track; } catch (e) { /* keep the subscription title */ } }
        return { track, rhythm: (pr['Rhythm'] || {}).number || 1, days: ((pr['Days'] || {}).multi_select || []).map(o => o.name),
          pause: !!(pr['Pause'] || {}).checkbox, status: ((pr['Status'] || {}).select || {}).name || '', next: ((pr['Next send'] || {}).date || {}).start || '', left: (pr['In queue'] || {}).number ?? null };
      }));
    } catch (e) { out.subs = null; }
    out.about = await aboutP;
  }
  if (found && found.dbId) {
    try {
      const schema = await schemaOf(found.dbId);
      const rows = (await rowsSince(found.dbId, schema, addDays(ymd, -120))).filter(r => r.date <= ymd);
      const pick = rows.slice(-4).reverse();
      for (const [i, r] of pick.entries()) {
        const isToday = r.date === ymd;
        const names = await Promise.all(r.assignmentIds.slice(0, isToday ? 12 : 6).map(assignmentTitle));
        const row = { id: r.id, date: r.date, title: r.title, ht: r.ht, payment: r.payment, payDate: r.payDate, price: r.price,
          assignments: names.map(n => n.title), links: names.map(n => n.url || ''), items: isToday ? names : undefined, more: Math.max(0, r.assignmentIds.length - names.length) };
        // a test on the same grammar as a practice set from this lesson, ready to give
        if (!isToday && names.some(n => !n.types.includes('test'))) {
          try {
            const tm = await testsByTopic(), me = String(studentId).replace(/-/g, ''), had = await require('./write').givenTo(studentId);
            row.tests = names.map(n => { if (n.types.includes('test')) return null; const t = testFor(tm, n); return t ? { id: t.id, title: t.title, url: t.url, given: t.assigned.includes(me) || had.has(t.id.replace(/-/g, '')) } : null; });
          } catch (e) { /* no tests */ }
        }
        (isToday ? out.today : out.recent).push(row);
      }
      out.lastPrice = (rows.slice().reverse().find(r => r.price != null) || {}).price ?? null;
      out.paymentOptions = schema.paymentOptions;
      out.hasPrice = !!schema.price;
    } catch (e) { out.errors.push(e.message); }
  } else if (found) out.errors.push('No Progress database found');
  try {
    out.sent = await recentDeliveries(studentId, addDays(ymd, -90), 30);
    const ticks = await require('../set-delivery/ticks').ticksFor(studentId).catch(() => ({}));
    out.sent.forEach(x => { x.done = !!ticks[x.id]; });
  } catch (e) { out.errors.push(e.message); }
  return out;
}

async function saveIdea(studentId, idea) {
  const rich = String(idea || '').slice(0, 2000);
  return notion(`/pages/${studentId}`, { method: 'PATCH', body: JSON.stringify({ properties: { idea: { rich_text: rich ? [{ type: 'text', text: { content: rich } }] : [] } } }) });
}

const blockText = b => ((b[b.type] || {}).rich_text || []).map(t => t.plain_text).join('');
async function aboutFor(studentId) {
  const top = await notion(`/blocks/${studentId}/children?page_size=100`);
  const tg = top.results.find(b => (b.type === 'toggle' || /^heading_/.test(b.type) && (b[b.type] || {}).is_toggleable) && /^notes?$/i.test(blockText(b).trim()));
  if (!tg) return { blockId: null, lines: [] };
  const kids = await notion(`/blocks/${tg.id}/children?page_size=100`);
  return { blockId: tg.id, lines: kids.results.map(blockText).filter(t => t.trim()) };
}
async function addAbout(studentId, line) {
  let { blockId } = await aboutFor(studentId);
  if (!blockId) {
    const r = await notion(`/blocks/${studentId}/children`, { method: 'PATCH', body: JSON.stringify({ children: [{ type: 'toggle', toggle: { rich_text: [{ type: 'text', text: { content: 'Notes' } }] } }] }) });
    blockId = r.results[0].id;
  }
  await notion(`/blocks/${blockId}/children`, { method: 'PATCH', body: JSON.stringify({ children: [{ type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: String(line).slice(0, 1900) } }] } }] }) });
  return aboutFor(studentId);
}

module.exports = { aboutFor, addAbout, lessonDesk, saveIdea, assignmentTitle, assignmentFromPage, titleCache };
