// What the Desk shows for one lesson: recent lessons from Progress, what was sent to the student,
// what waits in To send, and the student's "idea" (what to do next). Reads, except saveIdea.
const { notion, recentDeliveries } = require('../set-delivery/notion');
const { findProgressDb, schemaOf, rowsSince } = require('./progress');
const { queryAll } = require('../set-delivery/notion');
const config = require('./config.json');
const COUNT_FROM = '2026-11-01'; // money is counted from here until the starting points are set
const MONEY_DBS = () => (process.env.LESSONS_MONEY_FLOW_IDS || '2dd8c84386cd81629c8dc76303804dc4').split(',').map(x => x.trim()).filter(Boolean);

async function paymentsOf(studentId) {
  const out = [];
  for (const id of MONEY_DBS()) {
    const pages = await queryAll(id, { and: [
      { property: '🪜 Students table', relation: { contains: studentId } },
      { property: 'Paid', date: { on_or_after: COUNT_FROM } },
      { property: 'in or out', select: { equals: 'Income' } }
    ] });
    for (const p of pages) out.push({ amount: (p.properties['Euro'] || {}).number || 0, date: ((p.properties['Paid'] || {}).date || {}).start || '', shared: ((p.properties['🪜 Students table'] || {}).relation || []).length > 1 });
  }
  return out;
}

const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const titleCache = new Map(); // assignment page id -> { id, title, url, platform, route }
// Where a chosen assignment goes: link sets (practice tools) wait in To send for the email delivery;
// everything else (Notion lessons, Classroom, Twee) is written to the lesson row and Assigned to.
function routeOf(platform, types) {
  if (platform === 'practice' || types.some(t => ['vocpractice', 'text set', 'speaking practice', 'game words', 'story game', 'test'].includes(t))) return 'send';
  return 'lesson';
}
function assignmentFromPage(p) {
  const t = Object.values(p.properties).find(x => x.type === 'title');
  const platform = (((p.properties['Platform'] || {}).select) || {}).name || '';
  const types = (((p.properties['Type'] || {}).multi_select) || []).map(o => o.name);
  return { id: p.id, title: text(t).trim() || 'Untitled', url: (p.properties['URL'] || {}).url || p.url || '', platform, types, route: routeOf(platform, types) };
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
    const ids = ((page.properties['To send'] || {}).relation || []).map(r => r.id).slice(0, 6);
    out.toSend = await Promise.all(ids.map(assignmentTitle));
  }
  if (found && found.dbId) {
    try {
      const schema = await schemaOf(found.dbId);
      const rows = (await rowsSince(found.dbId, schema, addDays(ymd, -120))).filter(r => r.date <= ymd);
      const pick = rows.slice(-4).reverse();
      for (const [i, r] of pick.entries()) {
        const isToday = r.date === ymd;
        const names = isToday || i < 2 ? await Promise.all(r.assignmentIds.slice(0, isToday ? 12 : 4).map(assignmentTitle)) : [];
        const row = { id: r.id, date: r.date, title: r.title, ht: r.ht, payment: r.payment, payDate: r.payDate, price: r.price,
          assignments: names.map(n => n.title), items: isToday ? names : undefined, more: Math.max(0, r.assignmentIds.length - names.length) };
        (isToday ? out.today : out.recent).push(row);
      }
      out.lastPrice = (rows.slice().reverse().find(r => r.price != null) || {}).price ?? null;
      // Money, short: lessons since COUNT_FROM, how many are marked paid, what came in Money Flow.
      const counted = rows.filter(r => r.date >= COUNT_FROM && !/not applied/i.test(r.payment));
      const name = (page ? text(page.properties['Name']) : '').trim().toLowerCase();
      const firm = (config.payers || []).find(f => f.students.some(n => n.toLowerCase() === name));
      let pays = [];
      try { pays = await paymentsOf(studentId); } catch (e) { out.errors.push('Money Flow: ' + e.message); }
      const priced = counted.filter(r => r.price != null);
      out.money = {
        from: COUNT_FROM, lessons: counted.length,
        unmarked: counted.filter(r => !r.payment).length, invoiced: counted.filter(r => /^invoiced/i.test(r.payment)).length,
        paid: pays.reduce((a, p) => a + p.amount, 0), payments: pays.length, shared: pays.some(p => p.shared),
        allPriced: counted.length > 0 && priced.length === counted.length, cost: priced.reduce((a, r) => a + r.price, 0),
        firm: firm ? { name: firm.name, how: firm.how } : null
      };
      out.paymentOptions = schema.paymentOptions;
      out.hasPrice = !!schema.price;
    } catch (e) { out.errors.push(e.message); }
  } else if (found) out.errors.push('No Progress database found');
  try { out.sent = await recentDeliveries(studentId, addDays(ymd, -30), 4); } catch (e) { out.errors.push(e.message); }
  return out;
}

async function saveIdea(studentId, idea) {
  const rich = String(idea || '').slice(0, 2000);
  return notion(`/pages/${studentId}`, { method: 'PATCH', body: JSON.stringify({ properties: { idea: { rich_text: rich ? [{ type: 'text', text: { content: rich } }] : [] } } }) });
}

module.exports = { lessonDesk, saveIdea, assignmentTitle, assignmentFromPage, titleCache };
