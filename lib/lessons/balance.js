// The money line for a Desk card. A pot is one student paying for themselves, or a firm paying for several
// (Money setup decides who pays from which date). Balance = starting point + payments − lesson prices since then.
// Reads only.
const { queryAll } = require('../set-delivery/notion');
const { findProgressDb, schemaOf, rowsSince } = require('./progress');
const { loadSetup, potOf, startOf, firmMembers } = require('./setup');

const MONEY_DBS = () => (process.env.LESSONS_MONEY_FLOW_IDS || '2dd8c84386cd81629c8dc76303804dc4').split(',').map(s => s.trim()).filter(Boolean);
const todayVilnius = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());

async function memberLessons(studentId, since) {
  const found = await findProgressDb(studentId);
  if (!found.dbId) return { rows: [], lastPrice: null };
  const schema = await schemaOf(found.dbId);
  const rows = await rowsSince(found.dbId, schema, since);
  const lastPrice = (rows.slice().reverse().find(r => r.price != null) || {}).price ?? null;
  return { rows: rows.filter(r => !/not applied/i.test(r.payment)), lastPrice };
}

async function memberPayments(studentId, since) {
  const out = [];
  for (const db of MONEY_DBS()) {
    const pages = await queryAll(db, { and: [
      { property: '🪜 Students table', relation: { contains: studentId } },
      { property: 'Paid', date: { on_or_after: since } },
      { property: 'in or out', select: { equals: 'Income' } }
    ] });
    for (const p of pages) out.push({ id: p.id, amount: (p.properties['Euro'] || {}).number || 0, date: ((((p.properties['Paid'] || {}).date) || {}).start || '').slice(0, 10) });
  }
  return out;
}

async function balanceFor(student, students) {
  const setup = await loadSetup();
  const today = todayVilnius();
  const pot = potOf(setup, student.id, today);
  const firm = pot.startsWith('firm:') ? pot.slice(5) : null;
  const start = startOf(setup, pot);
  const memberIds = firm ? firmMembers(setup, firm) : [student.id];
  if (!memberIds.includes(student.id)) memberIds.push(student.id);
  let lessons = 0, cost = 0, unpriced = 0, paid = 0, price = null, lastPay = null;
  const seen = new Set();
  for (const id of memberIds) {
    const [ls, pays] = await Promise.all([memberLessons(id, start.from), memberPayments(id, start.from)]);
    if (id === student.id) price = ls.lastPrice;
    for (const r of ls.rows) {
      if (potOf(setup, id, r.date) !== pot) continue;
      lessons++;
      const p = r.price != null ? r.price : ls.lastPrice;
      if (r.price == null) unpriced++;
      if (p != null) cost += p;
    }
    for (const p of pays) {
      if (seen.has(p.id) || potOf(setup, id, p.date) !== pot) continue;
      seen.add(p.id); paid += p.amount;
      if (p.date && (!lastPay || p.date > lastPay.date)) lastPay = { date: p.date, amount: p.amount };
    }
  }
  const members = memberIds.map(id => (students.find(s => s.id === id) || {}).name).filter(Boolean);
  return { since: start.from, startSet: start.from !== '2026-11-01' || start.balance !== 0, firm, members: members.length, memberNames: members,
    lessons, cost, paid, balance: start.balance + paid - cost, unpriced, price, lastPay, payer: firm || 'self' };
}

module.exports = { balanceFor, memberLessons, memberPayments };
