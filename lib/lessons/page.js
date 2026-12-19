// Data and buttons for the Lessons page (lessons.html). Test mode: nothing goes to students.
//   GET  /api/delivery?action=lessonsDay&date=YYYY-MM-DD   lessons of that day with their reminders
//   POST /api/delivery?action=lessonsSave                  {type:'title', titleKey, studentId, notLesson} or {type:'lesson', id, date, text, skip}
//   POST /api/delivery?action=lessonsTest                  {date, id}: sends that reminder to Anna (NOTIFY_EMAIL)
//   GET  /api/delivery?action=lessonsMoney&since=YYYY-MM-DD lessons from every Progress database + payments from Money Flow (reads only)
// Every call needs the page key: header "Authorization: Bearer <LESSONS_KEY>" (or CRON_SECRET if LESSONS_KEY is not set).
const { fetchIcs, eventsBetween } = require('./calendar');
const { loadStudents } = require('./students');
const { titleKey, matchStudent, reminderText, hm, isOffice } = require('./plan');
const { loadChoices, saveTitle, saveLesson } = require('./store');
const { sendEmail } = require('../set-delivery/email');
const config = require('./config.json');
const { findProgressDb, schemaOf, rowsSince, progressFor, pool } = require('./progress');
const { paymentsSince } = require('./money');

const LIVE = false; // students get reminders only when this becomes true (a separate step, after testing)

let icsCache = { at: 0, text: '' };
async function ics() {
  if (Date.now() - icsCache.at < 300000 && icsCache.text) return icsCache.text;
  icsCache = { at: Date.now(), text: await fetchIcs() };
  return icsCache.text;
}

// Midnight in Vilnius for a YYYY-MM-DD date (handles summer time).
function vilniusMidnight(ymd) {
  for (const off of ['+02:00', '+03:00']) {
    const d = new Date(`${ymd}T00:00:00${off}`);
    if (new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vilnius', hour: '2-digit', hour12: false }).format(d) === '00') return d;
  }
  return new Date(`${ymd}T00:00:00+02:00`);
}
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const lessonId = ev => `${ev.uid}|${ev.start.toISOString()}`;

async function dayData(ymd) {
  const from = vilniusMidnight(ymd), to = vilniusMidnight(addDays(ymd, 1));
  const [text, students, choices] = await Promise.all([ics(), loadStudents(), loadChoices()]);
  const lessons = [], unknown = [];
  for (const ev of eventsBetween(text, from, to)) {
    const m = matchStudent(ev, students, config, choices.titles);
    if (m.ignored) continue;
    const key = titleKey(ev.title);
    if (!m.student) { if (!unknown.some(u => u.titleKey === key)) unknown.push({ titleKey: key, title: ev.title, time: hm(ev.start) }); continue; }
    const s = m.student, id = lessonId(ev), c = choices.lessons[id] || {};
    const usual = reminderText(ev, s);
    let status = 'ok';
    if (s.holidays) status = 'holiday'; else if (!s.email) status = 'noEmail'; else if (c.skip) status = 'skip';
    lessons.push({
      id, titleKey: key, title: ev.title, time: hm(ev.start), endTime: hm(ev.end), studentId: s.id, student: s.name,
      level: s.level || '', to: s.email, office: isOffice(ev, s), zoom: ev.zoom,
      text: c.text || usual, usualText: usual, custom: !!c.text, skip: !!c.skip, status,
      sendOn: addDays(ymd, -1)
    });
  }
  // Is the lesson already written down in the student's Progress? (reads only)
  await pool(lessons, 3, async l => {
    try {
      const found = await findProgressDb(l.studentId);
      if (!found.dbId) { l.progress = { error: 'No Progress database found' }; return; }
      const schema = await schemaOf(found.dbId);
      const rows = (await rowsSince(found.dbId, schema, ymd)).filter(r => r.date === ymd);
      l.progress = { rows: rows.map(r => ({ title: r.title, payment: r.payment, ht: r.ht, assignments: r.assignments, price: r.price })) };
    } catch (e) { l.progress = { error: e.message }; }
  });
  return { date: ymd, live: LIVE, lessons, unknown, students: students.map(s => ({ id: s.id, name: s.name })).sort((a, b) => a.name.localeCompare(b.name)) };
}

function authorized(req) {
  const secret = process.env.LESSONS_KEY || process.env.CRON_SECRET;
  const given = (req.headers.authorization || '').replace(/^Bearer /, '');
  return !!secret && given === secret;
}

module.exports = async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ error: 'Wrong or missing page key' });
  const action = req.query.action;
  try {
    if (action === 'lessonsDay') {
      const ymd = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());
      return res.status(200).json(await dayData(ymd));
    }
    if (action === 'lessonsMoney') {
      const since = /^\d{4}-\d{2}-\d{2}$/.test(req.query.since || '') ? req.query.since : '2026-11-01';
      const students = await loadStudents();
      const [progress, money] = await Promise.all([progressFor(students, since), paymentsSince(since)]);
      return res.status(200).json({ since, progress, payments: money.payments, errors: money.errors, payers: config.payers || [],
        students: students.map(s => ({ id: s.id, name: s.name, type: s.type })) });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
    const b = req.body || {};
    if (action === 'lessonsSave') {
      const choices = await loadChoices();
      if (b.type === 'title' && b.titleKey) await saveTitle(choices, String(b.titleKey).toLowerCase(), { studentId: b.studentId || null, notLesson: !!b.notLesson });
      else if (b.type === 'lesson' && b.id) await saveLesson(choices, String(b.id), { date: b.date, text: b.text || '', skip: !!b.skip });
      else return res.status(400).json({ error: 'Nothing to save' });
      return res.status(200).json({ ok: true });
    }
    if (action === 'lessonsTest') {
      if (!process.env.NOTIFY_EMAIL) return res.status(400).json({ error: 'NOTIFY_EMAIL is not set in Vercel' });
      const day = await dayData(String(b.date || ''));
      const l = day.lessons.find(x => x.id === b.id);
      if (!l) return res.status(404).json({ error: 'Lesson not found' });
      const subject = `[Test, would go to ${l.student}] Reminder: our lesson tomorrow at ${l.time}`;
      const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#1E2321"><p style="background:#FFF3C4;padding:8px 12px;border-radius:8px;font-size:14px">Test copy. In real mode this goes to ${l.to || 'the student'}.</p><div style="white-space:pre-wrap">${l.text.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])).replace(/(https:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</div></div>`;
      await sendEmail({ to: process.env.NOTIFY_EMAIL, subject, text: l.text, html });
      return res.status(200).json({ ok: true, to: process.env.NOTIFY_EMAIL });
    }
    return res.status(404).json({ error: 'Not found' });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
module.exports.dayData = dayData;
module.exports.vilniusMidnight = vilniusMidnight;
