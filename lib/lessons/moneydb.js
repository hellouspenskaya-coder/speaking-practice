// Which Money Flow databases to use. There is one per year; all are read, and a payment is written into
// the one of its year. A new database that Desk has not been given access to yet (Notion answers 404)
// is left out, so payments keep going to the latest one it can open. Any other error is thrown:
// silently dropping a year of payments would show people as owing money.
const { notion } = require('../set-delivery/notion');

const BY_YEAR = { 2026: '2dd8c84386cd81629c8dc76303804dc4', 2027: '4488c84386cd8159b5f3eb01098179de' };
const fromEnv = () => (process.env.LESSONS_MONEY_FLOW_IDS || '').split(',').map(s => s.trim()).filter(Boolean);

const seen = new Set(); // opened once: no need to ask again
async function canOpen(id) {
  if (seen.has(id)) return true;
  try { await notion(`/databases/${id}`); seen.add(id); return true; }
  catch (e) { if (/^Notion 404 /.test(e.message)) return false; throw e; }
}

// -> { ids: databases to read, missing: years Desk cannot open yet }
async function moneyDbs() {
  if (fromEnv().length) return { ids: fromEnv(), missing: [] };
  const ids = [], missing = [];
  for (const [year, id] of Object.entries(BY_YEAR)) {
    if (await canOpen(id)) ids.push(id); else missing.push(year);
  }
  return { ids, missing };
}

// The database for a payment made on this date.
async function moneyDbFor(date) {
  if (fromEnv().length) return fromEnv()[0];
  const years = Object.keys(BY_YEAR).map(Number).filter(y => y <= Number(String(date).slice(0, 4))).sort((a, b) => b - a);
  for (const y of years) if (await canOpen(BY_YEAR[y])) return BY_YEAR[y];
  return BY_YEAR[2026];
}

module.exports = { moneyDbs, moneyDbFor };
