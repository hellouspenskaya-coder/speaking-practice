// The money line for a Desk card: the same pot arithmetic as the Money tab (invoices.js buildPots),
// read only for the members of this student's pot. A pot is one student paying for themselves, or a firm
// paying for several (Money setup decides who pays from which date). Reads only.
const { queryAll } = require('../set-delivery/notion');
const { findProgressDb, schemaOf, rowsSince } = require('./progress');
const { loadSetup, potOf, startOf, firmMembers } = require('./setup');
const { buildPots, planMarks, applyMarks } = require('./invoices');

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
    for (const p of pages) out.push({ id: p.id, amount: (p.properties['Euro'] || {}).number || 0, date: ((((p.properties['Paid'] || {}).date) || {}).start || '').slice(0, 10), method: ((((p.properties['Payment method'] || {}).select) || {}).name || '').replace(/^Paid /, ''),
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
  // payments typed straight into Money Flow get marked on the lesson rows too
  let marked = [], markError = '';
  try { marked = await applyMarks(planMarks(P, todayVilnius())); } catch (e) { markError = 'Could not mark paid lessons in Progress: ' + e.message; }
  const done = new Set(marked.map(m => m.rowId));
  // what Anna can still tell (or invoice), and what is already told and waiting
  const waitingRows = (P.open || []).filter(x => !done.has(x.rowId));
  const waiting = P.balance < -0.01 ? Math.min(-P.balance, waitingRows.reduce((a, x) => a + (Number(x.price) || 0), 0)) : 0;
  const due = [];
  let rest = -P.balance - waiting;
  if (!P.unpriced) for (const x of (P.unbilled || []).filter(x => !done.has(x.rowId)).sort((a, b) => b.date.localeCompare(a.date))) {
    if (rest <= 0.01) break;
    due.unshift({ studentId: x.studentId, rowId: x.rowId, date: x.date, price: x.price });
    rest -= Number(x.price) || 0;
  }
  const own = (progress.find(x => x.studentId === student.id) || {}).rows || [];
  const price = (own.slice().reverse().find(r => r.price != null) || {}).price ?? null;
  const memberNames = memberIds.map(nameOf).filter(Boolean);
  // the lessons the debt is made of: the newest ones whose prices add up to what is owed
  const owedLessons = [];
  if (P.balance < -0.01 && P.items) {
    let left = -P.balance;
    for (const it of P.items.slice().sort((a, b) => b.date.localeCompare(a.date))) {
      if (left <= 0.01) break;
      const pr = Number(it.price) || 0;
      owedLessons.push({ date: it.date, price: pr, student: it.student, part: pr > left + 0.01 ? Math.round(left * 100) / 100 : null });
      left -= pr;
    }
    owedLessons.reverse();
    if (left > 0.01) owedLessons.unshift({ date: start.from, price: Math.round(left * 100) / 100, before: true }); // owed from before Desk counts
  }
  // paid or not, lesson by lesson: the money (start balance + payments) covers the lessons from the oldest on
  const history = [];
  if (P.items) {
    let money = (start.balance || 0) + (P.paid || 0);
    for (const it of P.items.slice().sort((a, b) => a.date.localeCompare(b.date))) {
      const pr = Number(it.price) || 0;
      const st = money >= pr - 0.01 ? 'paid' : money > 0.01 ? 'part' : 'not paid';
      history.push({ date: it.date, price: pr, student: it.student, status: st, covered: st === 'part' ? Math.round(money * 100) / 100 : null });
      money -= pr;
    }
  }
  const pays = payments.filter(p => p.date >= start.from).sort((a, b) => a.date.localeCompare(b.date)).map(p => ({ date: p.date, amount: p.amount, method: p.method || '' }));
  return { history: history.slice(-12), pays: pays.slice(-6), startBalance: start.balance || 0, owedLessons, since: start.from, startSet: start.from !== '2026-11-01' || start.balance !== 0, firm, members: memberNames.length, memberNames,
    lessons: P.lessons, cost: P.cost, paid: P.paid, balance: P.balance, unpriced: P.unpriced, price, lastPay: P.lastPay, payer: firm || 'self',
    due, waiting, invoice: !!firm && !/family/i.test(firm), marked, markError };
}

module.exports = { balanceFor, memberPayments };
