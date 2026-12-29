// Money tab: who owes what and what to invoice, by pot (a student paying for themselves, or a firm).
// Reading uses the rows and payments lessonsMoney already loaded; writing happens only on Invoice sent / Paid.
const { notion } = require('../set-delivery/notion');
const { findProgressDb, schemaOf } = require('./progress');
const { potOf, startOf } = require('./setup');

const MONEY_DB = () => (process.env.LESSONS_MONEY_FLOW_IDS || '2dd8c84386cd81629c8dc76303804dc4').split(',')[0].trim();
const rich = s => (s ? [{ type: 'text', text: { content: String(s).slice(0, 2000) } }] : []);
const isUnbilled = p => !p || /^not invoiced$/i.test(p.trim());
const isOpen = p => /^invoiced$/i.test((p || '').trim());

function buildPots(progress, payments, setup, students) {
  const pots = new Map();
  const nameOf = id => (students.find(s => s.id === id) || {}).name || 'Not an active student';
  const potName = pot => pot.startsWith('firm:') ? pot.slice(5) : nameOf(pot);
  const get = pot => {
    if (!pots.has(pot)) { const st = startOf(setup, pot); pots.set(pot, { pot, name: potName(pot), firm: pot.startsWith('firm:'), since: st.from, start: st.balance, lessons: 0, cost: 0, paid: 0, unpriced: 0, lastPay: null, members: new Set(), unbilled: [], open: [], items: [], pays: [] }); }
    return pots.get(pot);
  };
  for (const pr of progress) {
    if (!pr.rows) continue;
    let last = null;
    for (const r of pr.rows) {
      if (r.price != null) last = r.price;
      if (/not applied/i.test(r.payment)) continue;
      const P = get(potOf(setup, pr.studentId, r.date));
      if (r.date < P.since) continue;
      P.members.add(pr.student);
      P.lessons++;
      const price = r.price != null ? r.price : last;
      if (r.price == null) P.unpriced++;
      if (price != null) P.cost += price;
      const item = { studentId: pr.studentId, student: pr.student, rowId: r.id, date: r.date, title: r.title, price: price, priced: r.price != null, payment: r.payment };
      P.items.push(item);
      if (isUnbilled(r.payment)) P.unbilled.push(item);
      else if (isOpen(r.payment)) P.open.push(item);
    }
  }
  for (const p of payments) {
    const sid = p.students[0];
    if (!sid) continue;
    const pot = potOf(setup, sid, p.date);
    if (!pot.startsWith('firm:') && !students.some(s => s.id === sid)) continue; // archived student: income only, no balance
    const P = get(pot);
    if (p.date >= P.since) { P.pays.push(p); P.paid += p.amount; if (!P.lastPay || p.date > P.lastPay.date) P.lastPay = { date: p.date, amount: p.amount, method: p.method || '' }; }
  }
  return [...pots.values()].map(P => ({ ...P, members: [...P.members], balance: P.start + P.paid - P.cost }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function dbFor(studentId) {
  const found = await findProgressDb(studentId);
  if (!found.dbId) throw new Error('No Progress database for a student in this invoice');
  return { dbId: found.dbId, schema: await schemaOf(found.dbId) };
}

// Invoice sent: the rows become "Invoiced"; the last row of each student gets the header (Number, Sum).
async function markInvoiced(rows) {
  const byStudent = new Map();
  for (const r of rows) { if (!byStudent.has(r.studentId)) byStudent.set(r.studentId, []); byStudent.get(r.studentId).push(r); }
  let done = 0;
  for (const [sid, list] of byStudent) {
    const { schema } = await dbFor(sid);
    list.sort((a, b) => a.date.localeCompare(b.date));
    const sum = list.reduce((a, r) => a + (Number(r.price) || 0), 0);
    for (const [i, r] of list.entries()) {
      const props = {};
      if (schema.payment) props[schema.payment] = { select: { name: 'Invoiced' } };
      if (i === list.length - 1) {
        if (schema.number) props[schema.number] = { number: list.length };
        if (schema.sum && schema.sumType === 'number') props[schema.sum] = { number: sum };
      }
      await notion(`/pages/${r.rowId}`, { method: 'PATCH', body: JSON.stringify({ properties: props }) });
      done++;
    }
  }
  return { rows: done };
}

// Paid: the rows get the payment method and date; one Income row in Money Flow linked to everyone in it.
async function markPaid({ name, rows, amount, date, method }) {
  const how = method || 'Paid IV';
  const sids = [...new Set(rows.map(r => r.studentId))];
  for (const sid of sids) {
    const { schema } = await dbFor(sid);
    for (const r of rows.filter(x => x.studentId === sid)) {
      const props = {};
      if (schema.payment) props[schema.payment] = { select: { name: how } };
      if (schema.payDate) props[schema.payDate] = { date: { start: date } };
      await notion(`/pages/${r.rowId}`, { method: 'PATCH', body: JSON.stringify({ properties: props }) });
    }
  }
  let moneyRow = null;
  if (Number(amount) > 0) {
    moneyRow = await notion('/pages', { method: 'POST', body: JSON.stringify({ parent: { database_id: MONEY_DB() }, properties: {
      'Payment Description': { title: rich(`${name || 'Invoice'} · invoice`) },
      Euro: { number: Number(amount) },
      Paid: { date: { start: date } },
      'Payment method': { select: { name: how } },
      'in or out': { select: { name: 'Income' } },
      '🪜 Students table': { relation: sids.map(id => ({ id })) }
    } }) });
  }
  return { rows: rows.length, moneyRow: moneyRow ? moneyRow.id : null };
}

// A payment typed straight into Money Flow: which lessons does it cover that Progress does not show as paid yet?
// The money (start balance + payments, oldest first) covers lessons oldest first, as in the balance itself.
// Only lessons fully covered by a real payment, up to today, whose Payment is empty, Not invoiced or Invoiced.
// The date and method are those of the payment that completed the lesson. Rows are never un-marked.
function planMarks(P, today) {
  if (!P || P.unpriced) return [];
  const pays = (P.pays || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  const out = [];
  let cost = 0;
  for (const it of P.items.slice().sort((a, b) => a.date.localeCompare(b.date))) {
    cost += Number(it.price) || 0;
    if (!(Number(it.price) > 0) || it.date > today) continue;
    if (!(isUnbilled(it.payment) || isOpen(it.payment))) continue;
    if (cost <= P.start + 0.01) continue; // covered by the starting balance: no payment to name
    let money = P.start, by = null;
    for (const p of pays) { money += p.amount; if (money >= cost - 0.01) { by = p; break; } }
    if (!by) continue;
    const m = String(by.method || '').replace(/^Paid /, '');
    if (!m) continue;
    out.push({ studentId: it.studentId, rowId: it.rowId, date: it.date, method: 'Paid ' + m, payDate: by.date });
  }
  return out;
}

async function applyMarks(marks) {
  const done = [];
  for (const m of marks.slice(0, 40)) {
    const { schema } = await dbFor(m.studentId);
    if (!schema.payment) continue;
    const props = { [schema.payment]: { select: { name: m.method } } };
    if (schema.payDate) props[schema.payDate] = { date: { start: m.payDate } };
    await notion(`/pages/${m.rowId}`, { method: 'PATCH', body: JSON.stringify({ properties: props }) });
    done.push(m);
  }
  return done;
}

module.exports = { buildPots, markInvoiced, markPaid, planMarks, applyMarks };
