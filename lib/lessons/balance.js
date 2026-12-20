// The money line for a Desk card: the same pot arithmetic as the Money tab (invoices.js buildPots),
// read only for the members of this student's pot. A pot is one student paying for themselves, or a firm
// paying for several (Money setup decides who pays from which date). Reads only.
const { queryAll } = require('../set-delivery/notion');
const { findProgressDb, schemaOf, rowsSince } = require('./progress');
const { loadSetup, potOf, startOf, firmMembers } = require('./setup');
const { buildPots } = require('./invoices');

const MONEY_DBS = () => (process.env.LESSONS_MONEY_FLOW_IDS || '2dd8c84386cd81629c8dc76303804dc4').split(',').map(s => s.trim()).filter(Boolean);
const todayVilnius = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());

async function memberRows(studentId, since) {
  const found = await findProgressDb(studentId);
  if (!found.dbId) return [];
  return rowsSince(found.dbId, await schemaOf(found.dbId), since);
}

async function memberPayments(studentId, since) {
  const out = [];
  for (const db of MONEY_DBS()) {
    const pages = await queryAll(db, { and: [
      { property: '🪜 Students table', relation: { contains: studentId } },
      { property: 'Paid', date: { on_or_after: since } },
      { property: 'in or out', select: { equals: 'Income' } }
    ] });
    for (const p of pages) out.push({ id: p.id, amount: (p.properties['Euro'] || {}).number || 0, date: ((((p.properties['Paid'] || {}).date) || {}).start || '').slice(0, 10),
      students: (((p.properties['🪜 Students table'] || {}).relation) || []).map(r => r.id) });
  }
  return out;
}

async function balanceFor(student, students) {
  const setup = await loadSetup();
  const pot = potOf(setup, student.id, todayVilnius());
  const firm = pot.startsWith('firm:') ? pot.slice(5) : null;
  const start = startOf(setup, pot);
  const memberIds = firm ? firmMembers(setup, firm) : [student.id];
  if (!memberIds.includes(student.id)) memberIds.push(student.id);
  const nameOf = id => (students.find(s => s.id === id) || {}).name || '';
  const progress = [], payments = [], seen = new Set();
  await Promise.all(memberIds.map(async id => {
    const [rows, pays] = await Promise.all([memberRows(id, start.from), memberPayments(id, start.from)]);
    progress.push({ studentId: id, student: nameOf(id), rows });
    for (const p of pays) if (!seen.has(p.id)) { seen.add(p.id); payments.push(p); }
  }));
  const P = buildPots(progress, payments, setup, students).find(x => x.pot === pot) ||
    { lessons: 0, cost: 0, paid: 0, unpriced: 0, balance: start.balance, lastPay: null, members: [] };
  const own = (progress.find(x => x.studentId === student.id) || {}).rows || [];
  const price = (own.slice().reverse().find(r => r.price != null) || {}).price ?? null;
  const memberNames = memberIds.map(nameOf).filter(Boolean);
  return { since: start.from, startSet: start.from !== '2026-11-01' || start.balance !== 0, firm, members: memberNames.length, memberNames,
    lessons: P.lessons, cost: P.cost, paid: P.paid, balance: P.balance, unpriced: P.unpriced, price, lastPay: P.lastPay, payer: firm || 'self' };
}

module.exports = { balanceFor, memberPayments };
