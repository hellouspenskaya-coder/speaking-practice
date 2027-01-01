// Reads payments (Income rows) from Money Flow. Reads only.
// Money Flow is a new database every year; see moneydb.js for the list.
const { queryAll } = require('../set-delivery/notion');

const { moneyDbs } = require('./moneydb');
const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');

async function paymentsSince(since) {
  const out = [], errors = [];
  const { ids, missing } = await moneyDbs();
  for (const year of missing) errors.push(`Money Flow ${year} is not connected to Desk yet: new payments go into the previous year's database.`);
  for (const id of ids) {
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
