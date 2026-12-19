// A short money line for the Desk card: lessons since the start date against payments in Money Flow.
// Firm payers (config.json → payers) are one pot shared by their students. Reads only.
const { queryAll } = require('../set-delivery/notion');
const { findProgressDb, schemaOf, rowsSince } = require('./progress');
const config = require('./config.json');

const SINCE = '2026-11-01'; // until starting balances are entered, everything counts from here as "settled"
const MONEY_DBS = () => (process.env.LESSONS_MONEY_FLOW_IDS || '2dd8c84386cd81629c8dc76303804dc4').split(',').map(s => s.trim()).filter(Boolean);

async function memberLessons(studentId) {
  const found = await findProgressDb(studentId);
  if (!found.dbId) return { rows: [], lastPrice: null };
  const schema = await schemaOf(found.dbId);
  const rows = await rowsSince(found.dbId, schema, SINCE);
  const lastPrice = (rows.slice().reverse().find(r => r.price != null) || {}).price ?? null;
  return { rows: rows.filter(r => !/not applied/i.test(r.payment)), lastPrice };
}

async function memberPayments(studentId) {
  const out = [];
  for (const db of MONEY_DBS()) {
    const pages = await queryAll(db, { and: [
      { property: '🪜 Students table', relation: { contains: studentId } },
      { property: 'Paid', date: { on_or_after: SINCE } },
      { property: 'in or out', select: { equals: 'Income' } }
    ] });
    for (const p of pages) out.push({ id: p.id, amount: (p.properties['Euro'] || {}).number || 0, date: (((p.properties['Paid'] || {}).date) || {}).start || null });
  }
  return out;
}

async function balanceFor(student, students) {
  const firm = (config.payers || []).find(f => f.students.some(n => n.toLowerCase() === student.name.toLowerCase()));
  const members = firm ? students.filter(s => firm.students.some(n => n.toLowerCase() === s.name.toLowerCase())) : [student];
  if (!members.some(m => m.id === student.id)) members.push(student);
  let lessons = 0, cost = 0, unpriced = 0, paid = 0;
  const seen = new Set();
  let price = null, lastPay = null;
  for (const m of members) {
    const [ls, pays] = await Promise.all([memberLessons(m.id), memberPayments(m.id)]);
    if (m.id === student.id) price = ls.lastPrice;
    for (const r of ls.rows) {
      lessons++;
      const p = r.price != null ? r.price : ls.lastPrice;
      if (p == null) unpriced++; else cost += p;
    }
    for (const p of pays) if (!seen.has(p.id)) { seen.add(p.id); paid += p.amount; if (p.date && (!lastPay || p.date > lastPay.date)) lastPay = { date: p.date.slice(0, 10), amount: p.amount }; }
  }
  return { since: SINCE, firm: firm ? firm.name : null, members: members.length, lessons, cost, paid, balance: paid - cost, unpriced, price, lastPay, startSet: false };
}

module.exports = { balanceFor };
