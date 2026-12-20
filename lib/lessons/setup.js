// Money setup (Notion database under Set delivery → Desk): who pays for whom from which date,
// and starting points for balances. Desk writes payer rows when Anna switches "Paid by" on a card.
const { notion, queryAll } = require('../set-delivery/notion');

const DB = () => process.env.LESSONS_MONEY_SETUP_DATABASE_ID || '43c8c84386cd814bafb5ecba912ec5d6';
const START = '2026-11-01'; // default starting point: everyone settled on this date
const SELF = 'self';
const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');
const rich = s => (s ? [{ type: 'text', text: { content: String(s).slice(0, 2000) } }] : []);

let cache = { at: 0, v: null };
async function loadSetup(force) {
  if (!force && cache.v && Date.now() - cache.at < 60000) return cache.v;
  const pages = await queryAll(DB());
  const payers = [], starts = [];
  for (const p of pages) {
    const pr = p.properties, kind = (((pr['Kind'] || {}).select) || {}).name;
    const studentId = (((pr['Student'] || {}).relation) || [])[0]?.id || null;
    const payer = text(pr['Payer']).trim();
    const from = ((((pr['From'] || {}).date) || {}).start || '').slice(0, 10);
    if (kind === 'payer' && studentId && from) payers.push({ studentId, payer: payer || SELF, from });
    if (kind === 'start' && from) {
      const meaning = (((pr['Meaning'] || {}).select) || {}).name || 'settled';
      const amount = (pr['Amount'] || {}).number || 0;
      starts.push({ key: payer && payer.toLowerCase() !== SELF ? 'firm:' + payer : studentId, from, balance: meaning === 'ahead' ? amount : meaning === 'owes' ? -amount : 0 });
    }
  }
  payers.sort((a, b) => a.from.localeCompare(b.from));
  cache = { at: Date.now(), v: { payers, starts } };
  return cache.v;
}
function forgetSetup() { cache = { at: 0, v: null }; }

// Who pays for this student's lesson on this date: a firm name or 'self'.
function payerOn(setup, studentId, ymd) {
  let who = SELF;
  for (const r of setup.payers) if (r.studentId === studentId && r.from <= ymd) who = r.payer;
  return who;
}
// The pot a lesson or payment belongs to: 'firm:<name>' or the student id.
function potOf(setup, studentId, ymd) {
  const p = payerOn(setup, studentId, ymd);
  return p.toLowerCase() === SELF ? studentId : 'firm:' + p;
}
function startOf(setup, pot) {
  const rows = setup.starts.filter(s => s.key === pot).sort((a, b) => a.from.localeCompare(b.from));
  return rows.length ? rows[rows.length - 1] : { key: pot, from: START, balance: 0 };
}
function firmNames(setup) { return [...new Set(setup.payers.map(r => r.payer).filter(p => p.toLowerCase() !== SELF))].sort(); }
function firmMembers(setup, firm) { return [...new Set(setup.payers.filter(r => r.payer === firm).map(r => r.studentId))]; }

async function writePayer(studentId, studentName, payer, from) {
  const who = String(payer || SELF).trim() || SELF;
  await notion('/pages', { method: 'POST', body: JSON.stringify({ parent: { database_id: DB() }, properties: {
    Name: { title: rich(`${studentName || 'Student'} · ${who}`) },
    Kind: { select: { name: 'payer' } },
    Student: { relation: [{ id: studentId }] },
    Payer: { rich_text: rich(who) },
    From: { date: { start: from } }
  } }) });
  forgetSetup();
}

module.exports = { loadSetup, forgetSetup, payerOn, potOf, startOf, firmNames, firmMembers, writePayer, START, SELF };
