// Reads payments (Income rows) from Money Flow. Reads only.
// Money Flow is a new database every year; their ids are listed in LESSONS_MONEY_FLOW_IDS
// (comma-separated), with Money Flow 2026 as the default.
const { queryAll } = require('../set-delivery/notion');

const DBS = () => (process.env.LESSONS_MONEY_FLOW_IDS || '2dd8c84386cd81629c8dc76303804dc4').split(',').map(s => s.trim()).filter(Boolean);
const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');

async function paymentsSince(since) {
  const out = [], errors = [];
  for (const id of DBS()) {
    try {
      const pages = await queryAll(id, { and: [
        { property: 'Paid', date: { on_or_after: since } },
        { property: 'in or out', select: { equals: 'Income' } }
      ] });
      for (const p of pages) {
        const pr = p.properties;
        out.push({
          id: p.id,
          description: text(pr['Payment Description']).trim(),
          amount: (pr['Euro'] || {}).number || 0,
          date: ((pr['Paid'] || {}).date || {}).start ? pr['Paid'].date.start.slice(0, 10) : null,
          method: (((pr['Payment method'] || {}).select) || {}).name || '',
          students: (((pr['🪜 Students table'] || {}).relation) || []).map(r => r.id)
        });
      }
    } catch (e) {
      errors.push(`Money Flow ${id}: ${e.message}`);
    }
  }
  return { payments: out.filter(p => p.date).sort((a, b) => a.date.localeCompare(b.date)), errors };
}

module.exports = { paymentsSince };
