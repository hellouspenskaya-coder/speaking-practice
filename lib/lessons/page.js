// Desk (lessons.html): lessons from Google Calendar, Progress rows in Notion, money, reminders.
// Every call needs the page key: header "Authorization: Bearer <LESSONS_KEY>" (or CRON_SECRET if LESSONS_KEY is not set).
// Days:   lessonsDay, lessonsWeek, lessonsStudent, lessonsDesk (one card), lessonsIdeas (suggestions), lessonsFind (search
//         Assignments), lessonsWrite (save a lesson: see write.js), lessonsSave (reminder text, title match, Next note),
//         lessonsSendNow, lessonsSendAgain, lessonsHistory, lessonsTodo / lessonsTodos (To finish later), lessonsMissing, lessonsTest
//         (a reminder to Anna), lessonsCreate / lessonsMove / lessonsCancel (calendar)
// Money:  lessonsMoney, lessonsFillPrice, lessonsPayer, lessonsInvoice, lessonsInvoicePaid, lessonsMailOwed
// Check:  lessonsAddPrice
// Cron:   lessonsRemind (reminders for tomorrow, about 9:00)
const { fetchIcs, eventsBetween } = require('./calendar');
const { loadStudents } = require('./students');
const { titleKey, matchStudent, reminderText, hm, isOffice } = require('./plan');
const { loadChoices, saveTitle, saveLesson, saveExtra } = require('./store');
const { sendEmail } = require('../set-delivery/email');
const config = require('./config.json');
const { progressFor, pool, findProgressDb, schemaOf, rowsSince } = require('./progress');
const { paymentsSince } = require('./money');
const { lessonDesk, saveIdea } = require('./desk');
const { writeLesson, findAssignments, ensurePriceColumn, fillPrices } = require('./write');
const { ideasFor } = require('./ideas');
const { loadSetup, forgetSetup, writePayer, firmNames, payerOn } = require('./setup');
const { buildPots, markInvoiced, markPaid, planMarks, applyMarks } = require('./invoices');
const { balanceFor } = require('./balance');


const gcal = require('./gcal');
// Calendar events: from the Google Calendar API when Desk has access (fresh at once), else from the iCal address (Google refreshes it slowly).
async function calEvents(from, to) {
  if (gcal.canWrite()) { try { return await gcal.listEvents(from, to); } catch (e) { console.error('Calendar API, falling back to iCal:', e.message); } }
  return eventsBetween(await ics(), from, to);
}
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
  const [evs, students, choices] = await Promise.all([calEvents(from, to), loadStudents(), loadChoices()]);
  const lessons = [], unknown = [];
  for (const ev of evs) {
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
      level: s.level || '', to: s.email, office: isOffice(ev, s), zoom: isOffice(ev, s) ? '' : (ev.zoom || s.zoom || ''),
      text: c.text || usual, usualText: usual, custom: !!c.text, skip: !!c.skip, status,
      sendOn: addDays(ymd, -1), late: !!(ev.created && ev.start - ev.created < 86400000), eventId: ev.eventId || '', seriesId: ev.seriesId || '', byDesk: !!ev.byDesk,
      minutes: Math.round((ev.end - ev.start) / 60000)
    });
  }
  for (const l of lessons) { const n = (choices.notes || []).find(x => x.studentId && x.studentId.replace(/-/g, '') === String(l.studentId).replace(/-/g, '') && (x.date || '').slice(0, 10) === ymd); if (n) l.note = { text: n.text, sent: n.sent }; }
  for (const l of lessons) { const t = (choices.todos || []).find(x => x.studentId && x.studentId.replace(/-/g, '') === String(l.studentId).replace(/-/g, '') && (x.date || '').slice(0, 10) === ymd); if (t) l.todo = { pageId: t.pageId, note: t.note }; }
  // Lessons added in Desk that are not in the calendar
  for (const x of choices.extras || []) {
    if (!x.studentId || (x.date || '').slice(0, 10) !== ymd || lessons.some(l => l.studentId === x.studentId)) continue;
    const s = students.find(st => st.id === x.studentId);
    if (!s) continue;
    lessons.push({ manual: true, id: x.key, time: '', studentId: s.id, student: s.name, level: s.level || '', office: /office/i.test(s.type || ''), status: 'none' });
  }
  // Only whether each lesson is already written in Progress; the rest of the card is read when it is opened (lessonsDesk)
  await pool(lessons, 3, async l => {
    try {
      const f = await findProgressDb(l.studentId);
      if (!f.dbId) return;
      const sc = await schemaOf(f.dbId);
      const row = (await rowsSince(f.dbId, sc, ymd)).find(r => r.date === ymd);
      l.written = !!row;
      // homework given (assignments or HT; HT "none" means none on purpose; a late cancel needs none)
      if (row) l.hw = row.assignmentIds.length > 0 || !!row.ht || /^late cancel/i.test(row.title || '');
    } catch (e) { /* the card shows the error when opened */ }
  });
  return { date: ymd, live: true, lessons, unknown, calWrite: gcal.canWrite(), students: students.map(s => ({ id: s.id, name: s.name, level: s.level || '', type: s.type || '', office: /office/i.test(s.type || ''), zoom: !!s.zoom, zoomUrl: s.zoom || '', email: !!s.email, noEmail: !!s.noEmail, page: s.page || '' })).sort((a, b) => a.name.localeCompare(b.name)) };
}

// Lessons in the calendar that are over but have no row in Progress (last `days` days, today included).
async function missingLessons(days) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());
  const from = addDays(today, -days);
  const now = new Date();
  const [evs, students, choices] = await Promise.all([calEvents(vilniusMidnight(from), now), loadStudents(), loadChoices()]);
  const byStudent = new Map();
  for (const ev of evs) {
    if (ev.end > now) continue;
    const m = matchStudent(ev, students, config, choices.titles);
    if (m.ignored || !m.student || m.student.holidays) continue;
    const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(ev.start);
    if (!byStudent.has(m.student.id)) byStudent.set(m.student.id, { s: m.student, lessons: [] });
    byStudent.get(m.student.id).lessons.push({ date: ymd, time: hm(ev.start) });
  }
  const missing = [];
  // one student at a time: this check runs in the background and must leave Notion free for what Anna is doing
  await pool([...byStudent.values()], 1, async ({ s, lessons }) => {
    try {
      const found = await findProgressDb(s.id);
      if (!found.dbId) return;
      const schema = await schemaOf(found.dbId);
      const have = new Set((await rowsSince(found.dbId, schema, from)).map(r => r.date));
      for (const l of lessons) if (!have.has(l.date)) missing.push({ date: l.date, time: l.time, student: s.name });
    } catch (e) { /* the day itself shows the error */ }
  });
  missing.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  return { from, missing };
}

function authorized(req) {
  const secret = process.env.LESSONS_KEY || process.env.CRON_SECRET;
  const given = (req.headers.authorization || '').replace(/^Bearer /, '');
  return !!secret && given === secret;
}

// Rows just marked as paid show as paid in the card that is being sent back.
function showMarks(desk) {
  const mo = desk && desk.money;
  if (!mo) return;
  if (mo.markError) (desk.errors = desk.errors || []).push(mo.markError);
  for (const m of mo.marked || []) for (const r of [...(desk.recent || []), ...(desk.today || [])]) if (r.id === m.rowId) { r.payment = m.method; r.payDate = m.payDate; }
}

// Email body: the text as written, with the Zoom link shown as a Join button and the student's page as a My page button.
function mailHtml(text) {
  const button = (url, label, style) => `<a href="${url}" style="display:inline-block;margin:6px 0;padding:11px 24px;border-radius:10px;font-weight:bold;text-decoration:none;${style}">${label}</a>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#1E2321;">${String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/https:\/\/(?:(?!&quot;|&lt;|&gt;)[^\s<])+/g, url => {
    if (/^https:\/\/[\w.-]*zoom\.us\//i.test(url)) return button(url, 'Join the lesson', 'background:#2D8CFF;color:#ffffff');
    if (/\/my-sets\.html\?/i.test(url)) return button(url, 'Open your page', 'background:#F6F2EA;color:#1E2321;border:1px solid #D9D2C3');
    return `<a href="${url}">${url}</a>`;
  }).replace(/\r?\n/g, '<br>')}</div>`;
}
// Lesson emails say that no answer is expected (they go from an address Anna does not read).
const NO_REPLY = 'No need to reply. If you need me, just message me on WhatsApp or Messenger.';
const lessonHtml = text => mailHtml(text) + `<p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#7A817D;margin:18px 0 0">${NO_REPLY}</p>`;

// One email to a student about their lesson (a move, or a lesson booked less than a day ahead).
async function mailStudent(st, subject, text, lesson) {
  if (!st.email) return '';
  const html = lesson ? lessonHtml(text) : mailHtml(text);
  await sendEmail({ to: st.email, subject, text: lesson ? text + '\n\n' + NO_REPLY : text, html });
  return st.email;
}
const lessonDay = d => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vilnius', weekday: 'long', day: 'numeric', month: 'long' }).format(d);

// Daily at about 9:00 Vilnius (Vercel cron): reminders for tomorrow's lessons.
// Anna gets a short report of what went.
async function remind(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || (req.headers.authorization || '') !== 'Bearer ' + secret) return res.status(401).json({ error: 'Cron only' });
  return res.status(200).json(await runReminders());
}
async function runReminders() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());
  const day = await dayData(addDays(today, 1));
  const sent = [], skipped = [];
  for (const l of day.lessons) {
    if (l.manual) continue;
    if (l.status !== 'ok') { skipped.push(l.student + ' (' + l.status + ')'); continue; }
    if (l.late) { skipped.push(l.student + ' (booked less than a day ahead: got the time when it was booked)'); continue; }
    const html = lessonHtml(l.text);
    try { await sendEmail({ to: l.to, subject: `Reminder: our lesson tomorrow at ${l.time}`, text: l.text + '\n\n' + NO_REPLY, html }); sent.push(l.student + ' ' + l.time + ' → ' + l.to); }
    catch (e) { skipped.push(l.student + ' (failed: ' + e.message + ')'); }
  }
  if (process.env.NOTIFY_EMAIL && sent.length) {
    const text = 'Desk reminders for ' + day.date + '\n\nSent:\n' + (sent.join('\n') || 'none') + '\n\nNot sent:\n' + (skipped.join('\n') || 'none');
    try { await sendEmail({ to: process.env.NOTIFY_EMAIL, subject: 'Desk: ' + sent.length + ' reminder' + (sent.length === 1 ? '' : 's') + ' sent for ' + day.date, text, html: '<pre style="font-family:Arial,Helvetica,sans-serif;font-size:15px">' + text.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) + '</pre>' }); } catch (e) { /* report only */ }
  }
  return { date: day.date, sent, skipped };
}

module.exports = async (req, res) => {
  if (req.query.action === 'lessonsRemind') { try { return await remind(req, res); } catch (e) { return res.status(500).json({ error: e.message }); } }
  if (!authorized(req)) return res.status(401).json({ error: 'Wrong or missing page key' });
  const action = req.query.action;
  try {
    if (action === 'lessonsDay') {
      const ymd = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());
      return res.status(200).json(await dayData(ymd));
    }
    if (action === 'lessonsMoney') {
      const since = /^\d{4}-\d{2}-\d{2}$/.test(req.query.since || '') ? req.query.since : '2026-11-01';
      // test students (Anna Torr, Edmundas N) are left out of money
      const students = (await loadStudents()).filter(x => !/^(anna torr|edmundas n)$/i.test(x.name.trim()));
      const [progress, money] = await Promise.all([progressFor(students, since), paymentsSince(since)]);
      const setup = await loadSetup(true);
      let pots = buildPots(progress, money.payments, setup, students);
      // payments typed straight into Money Flow get marked on the lesson rows too
      try {
        const todayYmd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());
        const marked = await applyMarks(pots.flatMap(p => planMarks(p, todayYmd)));
        if (marked.length) {
          const by = new Map(marked.map(m => [m.rowId, m]));
          for (const pr of progress) for (const r of pr.rows || []) if (by.has(r.id)) { r.payment = by.get(r.id).method; r.payDate = by.get(r.id).payDate; }
          pots = buildPots(progress, money.payments, setup, students);
        }
      } catch (e) { money.errors.push('Marking paid lessons: ' + e.message); }
      const firms = firmNames(setup);
      const payersView = firms.map(f => ({ name: f, how: '', students: students.filter(st => payerOn(setup, st.id, new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date())) === f).map(st => st.name) }));
      // Forecast: lessons in the calendar from now to the end of next month, at each student's last price
      const forecast = {};
      try {
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());
        const [y, mo] = today.split('-').map(Number), endYm = mo >= 11 ? `${y + 1}-${String(mo - 10).padStart(2, '0')}` : `${y}-${String(mo + 2).padStart(2, '0')}`;
        const [evs, choices] = await Promise.all([calEvents(new Date(), vilniusMidnight(endYm + '-01')), loadChoices()]);
        const lastPrice = {};
        for (const pr of progress) for (const r of pr.rows || []) if (r.price != null) lastPrice[pr.studentId] = r.price;
        for (const ev of evs) {
          const m = matchStudent(ev, students, config, choices.titles);
          if (m.ignored || !m.student || m.student.holidays) continue;
          const ym = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(ev.start).slice(0, 7);
          const f = forecast[ym] = forecast[ym] || { lessons: 0, sum: 0, unpriced: 0, noPrice: [] };
          f.lessons++;
          if (lastPrice[m.student.id] != null) f.sum += lastPrice[m.student.id]; else { f.unpriced++; if (!f.noPrice.includes(m.student.name)) f.noPrice.push(m.student.name); }
        }
      } catch (e) { money.errors.push('Forecast: ' + e.message); }
      return res.status(200).json({ since, progress, payments: money.payments, errors: money.errors, payers: payersView, pots, forecast,
        students: students.map(s => ({ id: s.id, name: s.name, type: s.type })) });
    }
    if (action === 'lessonsStudent') {
      // one student's lessons in the calendar, three months back to two months ahead
      const sid = String(req.query.studentId || '');
      if (!sid) return res.status(400).json({ error: 'No student' });
      return res.status(200).json({ lessons: await require('./next').lessonsFor(sid, 3) });
    }
    if (action === 'lessonsWeek') {
      // the week (Monday to Sunday) around a date, calendar only: who, when, where
      const ymd = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());
      const wd = (new Date(ymd + 'T12:00:00Z').getUTCDay() + 6) % 7, mon = addDays(ymd, -wd);
      const [evs, students, choices] = await Promise.all([calEvents(vilniusMidnight(mon), vilniusMidnight(addDays(mon, 7))), loadStudents(), loadChoices()]);
      const out = [];
      for (const ev of evs) {
        const m = matchStudent(ev, students, config, choices.titles);
        if (m.ignored || !m.student) continue;
        out.push({ date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(ev.start), time: hm(ev.start), endTime: hm(ev.end), studentId: m.student.id, student: m.student.name, office: isOffice(ev, m.student) });
      }
      return res.status(200).json({ monday: mon, lessons: out });
    }
    if (action === 'lessonsTodos') {
      const [ch, students] = await Promise.all([loadChoices(), loadStudents()]);
      const nameOf = id => (students.find(x => x.id.replace(/-/g, '') === String(id || '').replace(/-/g, '')) || {}).name || '';
      return res.status(200).json({ todos: (ch.todos || []).map(t => ({ pageId: t.pageId, studentId: t.studentId, student: nameOf(t.studentId), date: (t.date || '').slice(0, 10), note: t.note })).sort((a, b) => a.date.localeCompare(b.date)) });
    }
    if (action === 'lessonsMissing') return res.status(200).json(await missingLessons(31));
    if (action === 'lessonsDesk') {
      // The details of one lesson card: the lesson, earlier lessons, sets, money, notes, the lessons before and after.
      const sid = String(req.query.studentId || ''), ymd = String(req.query.date || '');
      if (!sid || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return res.status(400).json({ error: 'Student and date are needed' });
      const students = await loadStudents();
      const st = students.find(x => x.id === sid) || { id: sid, name: '' };
      // the parts of a card are read side by side (Notion's limit is handled by the retry in notion())
      const [desk, money, firms, all, pays] = await Promise.all([
        lessonDesk(sid, ymd, { name: st.name, students }),
        balanceFor({ id: sid, name: st.name }, students).catch(e => ({ error: e.message })),
        loadSetup().then(firmNames).catch(() => []),
        require('./next').lessonsFor(sid, 3).catch(() => null),
        require('./balance').memberPayments(sid, ymd).catch(() => [])
      ]);
      desk.money = money; desk.firms = firms;
      showMarks(desk);
      // this student's lesson before and after this one, for jumping between them
      if (all) { const prev = all.filter(x => x.date < ymd).pop(), next = all.find(x => x.date > ymd); desk.nav = { prev: prev ? { date: prev.date, time: prev.time } : null, next: next ? { date: next.date, time: next.time } : null }; } else desk.nav = null;
      // money already received from this student on this lesson's day (so it is not entered twice)
      desk.paidOn = pays.filter(p => p.date === ymd).map(p => ({ amount: p.amount, method: p.method || '' }));
      return res.status(200).json({ desk });
    }
    if (action === 'lessonsIdeas') {
      const sid = String(req.query.studentId || ''), ymd = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());
      if (!sid) return res.status(400).json({ error: 'Student is needed' });
      return res.status(200).json(await ideasFor(sid, ymd));
    }
    if (action === 'lessonsHistory') {
      const sid = String(req.query.studentId || ''), q = String(req.query.q || '').trim().slice(0, 60);
      if (!sid || q.length < 2) return res.status(400).json({ error: 'Student and at least two characters are needed' });
      return res.status(200).json(await require('./history').historyFor(sid, q));
    }
    if (action === 'lessonsFind') return res.status(200).json({ items: await findAssignments(req.query.q || '', req.query.studentId || '') });
    if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
    const b = req.body || {};
    if (action === 'lessonsSave') {
      const choices = await loadChoices();
      if (b.type === 'title' && b.titleKey) await saveTitle(choices, String(b.titleKey).toLowerCase(), { studentId: b.studentId || null, notLesson: !!b.notLesson });
      else if (b.type === 'idea' && b.studentId) await saveIdea(String(b.studentId), b.idea);
      else if (b.type === 'lesson' && b.id) await saveLesson(choices, String(b.id), { date: b.date, text: b.text || '', skip: !!b.skip });
      else return res.status(400).json({ error: 'Nothing to save' });
      return res.status(200).json({ ok: true });
    }
    if (action === 'lessonsWrite') {
      const result = await writeLesson(b);
      if (b.idea !== undefined && b.idea !== null) await saveIdea(String(b.studentId), b.idea);
      if (b.manual) { try { await saveExtra(String(b.studentId), String(b.date)); } catch (e) { /* the lesson itself is saved */ } }
      if (b.note !== undefined && b.note !== null) await require('./store').saveNote(String(b.studentId), String(b.date), String(b.note).slice(0, 1500));
      const desk = await lessonDesk(String(b.studentId), String(b.date));
      try { desk.money = await balanceFor({ id: String(b.studentId), name: String(b.studentName || '') }, await loadStudents()); } catch (e) { desk.money = { error: e.message }; }
      try { desk.firms = firmNames(await loadSetup()); } catch (e) { desk.firms = []; }
      showMarks(desk);
      return res.status(200).json({ ok: true, result, desk });
    }
    if (action === 'lessonsAbout') {
      if (!b.studentId || !String(b.text || '').trim()) return res.status(400).json({ error: 'Nothing to add' });
      return res.status(200).json({ about: await require('./desk').addAbout(String(b.studentId), String(b.text).trim()) });
    }
    if (action === 'lessonsTodo') {
      const st = require('./store');
      if (b.done && b.pageId) { await st.clearTodo(String(b.pageId)); return res.status(200).json({ ok: true }); }
      if (!b.studentId || !/^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))) return res.status(400).json({ error: 'Student and date are needed' });
      const r = await st.saveTodo(String(b.studentId), String(b.date), String(b.note || '').slice(0, 300));
      return res.status(200).json({ ok: true, pageId: r.id });
    }
    if (action === 'lessonsSendAgain') {
      if (!b.studentId || !b.setId) return res.status(400).json({ error: 'No student or set' });
      return res.status(200).json(await require('../set-delivery/notion').sendAgain(String(b.studentId), String(b.setId)));
    }
    if (action === 'lessonsSendNow') {
      // Same as the Send Now button in Notion: runs the set delivery now (everyone's To send, and what is due today).
      const send = require('../set-delivery/send');
      if (!process.env.CRON_SECRET) return res.status(400).json({ error: 'CRON_SECRET is not set in Vercel' });
      const out = await new Promise((resolve, reject) => {
        const r = { code: 200, status(c) { this.code = c; return this; }, json(j) { resolve({ code: this.code, body: j }); } };
        send({ headers: { authorization: 'Bearer ' + process.env.CRON_SECRET }, query: {} }, r).catch(reject);
      });
      if (out.code !== 200) return res.status(500).json({ error: out.body.error || 'Delivery failed' });
      const desk = b.studentId ? await lessonDesk(String(b.studentId), String(b.date || ''), { name: b.studentName, students: await loadStudents() }) : null;
      return res.status(200).json({ ok: true, delivery: out.body, desk });
    }
    if (action === 'lessonsAddPrice') {
      // Adds the "Lesson price" column to every active student's Progress database that has none yet.
      const students = await loadStudents(), added = [], failed = [];
      await pool(students, 3, async st => {
        try {
          const found = await findProgressDb(st.id);
          if (!found.dbId) return;
          const schema = await schemaOf(found.dbId);
          if (schema.price) return;
          await ensurePriceColumn(found.dbId, schema);
          added.push(st.name);
        } catch (e) { failed.push(st.name + ': ' + e.message); }
      });
      return res.status(200).json({ ok: true, added, failed });
    }
    if (action === 'lessonsPayer') {
      if (!b.studentId || !/^\d{4}-\d{2}-\d{2}$/.test(b.from || '')) return res.status(400).json({ error: 'Student and date are needed' });
      await writePayer(String(b.studentId), String(b.studentName || ''), String(b.payer || 'self'), b.from);
      const students = await loadStudents();
      const desk = await lessonDesk(String(b.studentId), String(b.date || b.from), { name: b.studentName, students });
      try { desk.money = await balanceFor({ id: String(b.studentId), name: String(b.studentName || '') }, students); } catch (e) { desk.money = { error: e.message }; }
      desk.firms = firmNames(await loadSetup());
      showMarks(desk);
      return res.status(200).json({ ok: true, desk });
    }
    if (action === 'lessonsFillPrice') {
      if (!b.studentId || !(Number(b.price) > 0)) return res.status(400).json({ error: 'Student and a price are needed' });
      return res.status(200).json({ ok: true, ...(await fillPrices(String(b.studentId), Number(b.price), /^\d{4}-\d{2}-\d{2}$/.test(b.since || '') ? b.since : '2026-11-01')) });
    }
    if (action === 'lessonsInvoice') {
      if (!Array.isArray(b.rows) || !b.rows.length) return res.status(400).json({ error: 'No lessons chosen' });
      return res.status(200).json({ ok: true, ...(await markInvoiced(b.rows)) });
    }
    if (action === 'lessonsInvoicePaid') {
      if (!Array.isArray(b.rows) || !b.rows.length || !/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) return res.status(400).json({ error: 'Lessons and a date are needed' });
      const out = await markPaid(b);
      return res.status(200).json({ ok: true, ...out });
    }
    if (action === 'lessonsCreate') {
      const students = await loadStudents();
      const st = students.find(x => x.id === b.studentId);
      if (!st) return res.status(400).json({ error: 'Student not found' });
      const inPast = Date.parse(String(b.date) + 'T' + String(b.time || '00:00') + ':00+02:00') < Date.now();
      if (inPast && b.weekly) return res.status(400).json({ error: 'A lesson that already happened cannot repeat' });
      const date = String(b.date || ''), time = String(b.time || ''), minutes = Math.max(15, Math.min(240, +b.minutes || 60));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: 'Choose the date and the time' });
      const online = b.place !== 'office';
      if (online && !st.zoom) return res.status(400).json({ error: st.name + ' has no Zoom link in Students' });
      const startMs = Date.parse(date + 'T' + time + ':00Z'), endHm = new Date(startMs + minutes * 60000).toISOString().slice(11, 16);
      const endDate = new Date(startMs + minutes * 60000).toISOString().slice(0, 10);
      const ev = {
        summary: st.name + (online ? ' · Zoom' : ' · office'),
        start: { dateTime: date + 'T' + time + ':00', timeZone: 'Europe/Vilnius' },
        end: { dateTime: endDate + 'T' + endHm + ':00', timeZone: 'Europe/Vilnius' },
        location: online ? st.zoom : 'Office',
        description: online ? 'English lesson on Zoom\n' + st.zoom : 'English lesson at the office',
        extendedProperties: { private: { desk: '1', studentId: st.id } }
      };
      if (b.weekly) {
        const until = String(b.until || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || until < date) return res.status(400).json({ error: 'Choose until which date the lesson repeats' });
        const days = (Array.isArray(b.days) ? b.days : []).filter(d => /^(MO|TU|WE|TH|FR|SA|SU)$/.test(d));
        ev.recurrence = ['RRULE:FREQ=WEEKLY;' + (days.length ? 'BYDAY=' + days.join(',') + ';' : '') + 'UNTIL=' + until.replace(/-/g, '') + 'T235959Z'];
      }
      const made = await gcal.createEvent(ev);
      // Booked less than a day ahead: the morning reminder will not come, so the student gets the time (and Zoom link) now
      let mailed = '';
      const startAt = new Date(made.start.dateTime);
      if (startAt - Date.now() < 86400000 && startAt > Date.now()) {
        const first = st.name.split(/\s+/)[0];
        const text = [`Hi ${first}!`, '', `Our next lesson is on ${lessonDay(startAt)} at ${hm(startAt)}${online ? ' on Zoom' : ' at the office'}.`, ...(online ? ['', "Here's the Zoom link:", st.zoom] : []), ...(st.page ? ['', 'Your practice page:', st.page] : []), '', 'See you then!', 'Anna'].join('\n');
        mailed = await mailStudent(st, `Our lesson: ${lessonDay(startAt)}, ${hm(startAt)}`, text, true);
      }
      return res.status(200).json({ ok: true, eventId: made.id, mailed });
    }
    if (action === 'lessonsMove' || action === 'lessonsCancel') {
      const students = await loadStudents();
      const st = students.find(x => x.id === b.studentId);
      if (!st) return res.status(400).json({ error: 'Student not found' });
      if (!b.eventId) return res.status(400).json({ error: 'This lesson has no calendar event id' });
      const following = b.scope === 'following' && b.seriesId;
      const orig = String(b.origDate || '');
      if (following && !/^\d{4}-\d{2}-\d{2}$/.test(orig)) return res.status(400).json({ error: 'The lesson date is missing' });
      if (action === 'lessonsCancel') {
        if (following) await gcal.endSeriesBefore(String(b.seriesId), orig); else await gcal.deleteEvent(String(b.eventId));
        return res.status(200).json({ ok: true });
      }
      const date = String(b.date || ''), time = String(b.time || ''), minutes = Math.max(15, Math.min(240, +b.minutes || 60));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: 'Choose the date and the time' });
      const endAt = new Date(Date.parse(date + 'T' + time + ':00Z') + minutes * 60000).toISOString();
      const when = { start: { dateTime: date + 'T' + time + ':00', timeZone: 'Europe/Vilnius' }, end: { dateTime: endAt.slice(0, 10) + 'T' + endAt.slice(11, 16) + ':00', timeZone: 'Europe/Vilnius' } };
      const ev = following ? await gcal.moveFollowing(String(b.seriesId), orig, when.start, when.end) : await gcal.updateEvent(String(b.eventId), when);
      let mailed = '';
      if (b.notify) {
        const found = ((ev.description || '') + ' ' + (ev.location || '')).match(/https:\/\/[\w.-]*zoom\.us\/[^\s"<>\\)]+/i);
        const office = isOffice({ title: ev.summary || '', description: ev.description || '', location: ev.location || '', zoom: found ? found[0] : '' }, st);
        const zoom = office ? null : [found ? found[0] : st.zoom];
        const start = new Date(ev.start.dateTime), first = st.name.split(/\s+/)[0];
        const text = [`Hi ${first}!`, '', following ? `Our lessons are moving: from ${lessonDay(start)} they are at ${hm(start)}${zoom ? ' on Zoom' : ' at the office'}.` : `Our lesson has moved: it is now on ${lessonDay(start)} at ${hm(start)}${zoom ? ' on Zoom' : ' at the office'}.`, ...(zoom ? ['', "Here's the Zoom link:", zoom[0]] : []), ...(st.page ? ['', 'Your practice page:', st.page] : []), '', 'See you then!', 'Anna'].join('\n');
        mailed = await mailStudent(st, `Our lesson has moved to ${lessonDay(start)}, ${hm(start)}`, text, true);
      }
      return res.status(200).json({ ok: true, mailed });
    }
    if (action === 'lessonsMailOwed') {
      const st = (await loadStudents()).find(x => x.id === b.studentId);
      if (!st) return res.status(400).json({ error: 'Student not found' });
      if (!st.email) return res.status(400).json({ error: st.name + ' has no email in Students' });
      const text = String(b.text || '').trim();
      if (!text) return res.status(400).json({ error: 'Write the message' });
      const mailed = await mailStudent(st, String(b.subject || 'Our lessons').slice(0, 150), text);
      if (Array.isArray(b.rows) && b.rows.length) await markInvoiced(b.rows);
      return res.status(200).json({ ok: true, mailed });
    }
    if (action === 'lessonsTest') {
      if (!process.env.NOTIFY_EMAIL) return res.status(400).json({ error: 'NOTIFY_EMAIL is not set in Vercel' });
      const day = await dayData(String(b.date || ''));
      const l = day.lessons.find(x => x.id === b.id);
      if (!l) return res.status(404).json({ error: 'Lesson not found' });
      const subject = `[Test, would go to ${l.student}] Reminder: our lesson tomorrow at ${l.time}`;
      const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#1E2321"><p style="background:#FFF3C4;padding:8px 12px;border-radius:8px;font-size:14px">Test copy. In real mode this goes to ${l.to || 'the student'}.</p>${lessonHtml(l.text)}</div>`;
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
