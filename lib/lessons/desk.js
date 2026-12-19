// What the Desk shows for one lesson: recent lessons from Progress, what was sent to the student,
// what waits in To send, and the student's "idea" (what to do next). Reads, except saveIdea.
const { notion, recentDeliveries } = require('../set-delivery/notion');
const { findProgressDb, schemaOf, rowsSince } = require('./progress');

const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const titleCache = new Map(); // assignment page id -> { title, url }
async function assignmentTitle(id) {
  if (titleCache.has(id)) return titleCache.get(id);
  let v = { title: '(no access)', url: '' };
  try {
    const p = await notion(`/pages/${id}`);
    const t = Object.values(p.properties).find(x => x.type === 'title');
    v = { title: text(t).trim() || 'Untitled', url: (p.properties['URL'] || {}).url || p.url || '' };
  } catch (e) { /* missing or no access */ }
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
        const names = i < 2 ? await Promise.all(r.assignmentIds.slice(0, 4).map(assignmentTitle)) : [];
        const row = { date: r.date, title: r.title, ht: r.ht, payment: r.payment, assignments: names.map(n => n.title), more: Math.max(0, r.assignmentIds.length - names.length) };
        (r.date === ymd ? out.today : out.recent).push(row);
      }
    } catch (e) { out.errors.push(e.message); }
  } else if (found) out.errors.push('No Progress database found');
  try { out.sent = await recentDeliveries(studentId, addDays(ymd, -30), 4); } catch (e) { out.errors.push(e.message); }
  return out;
}

async function saveIdea(studentId, idea) {
  const rich = String(idea || '').slice(0, 2000);
  return notion(`/pages/${studentId}`, { method: 'PATCH', body: JSON.stringify({ properties: { idea: { rich_text: rich ? [{ type: 'text', text: { content: rich } }] : [] } } }) });
}

module.exports = { lessonDesk, saveIdea };
