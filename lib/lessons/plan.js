// Pure logic: which calendar event is which student's lesson, and what reminder would go.
// No network here, so it can be tested and run as a dry run.

const titleKey = t => String(t || '').split(/ for /i)[0].trim().toLowerCase();

function matchStudent(ev, students, config, titles = {}) {
  const key = titleKey(ev.title);
  const chosen = titles[key];
  if (chosen && chosen.notLesson) return { ignored: true };
  if (chosen && chosen.studentId) { const s = students.find(x => x.id === chosen.studentId); if (s) return { student: s }; }
  if ((config.ignore || []).includes(key)) return { ignored: true };
  const alias = (config.aliases || {})[key];
  if (alias) {
    const s = students.find(x => x.name.toLowerCase() === String(alias).toLowerCase());
    if (s) return { student: s };
  }
  let s = students.find(x => x.email && ev.attendees.includes(x.email));
  if (s) return { student: s };
  const t = ev.title.toLowerCase();
  s = students.find(x => t.startsWith(x.name.toLowerCase()));
  if (s) return { student: s };
  const first = t.split(/\s+/)[0];
  const same = students.filter(x => x.name.toLowerCase().split(/\s+/)[0] === first);
  if (same.length === 1) return { student: same[0] };
  return {};
}

// No Zoom link in the event means the student comes to the office.
const isOffice = (ev, s) => !ev.zoom || /office/i.test(ev.title + ' ' + ev.description) || /office/i.test(s.type || '');
const firstName = n => String(n || '').trim().split(/\s+/)[0];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const vilnius = (d, opts) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vilnius', ...opts }).format(d);
const hm = d => vilnius(d, { hour: '2-digit', minute: '2-digit', hour12: false });
const weekday = d => vilnius(d, { weekday: 'long' });

// Reminder text, written to the student's level.
function reminderText(ev, s) {
  const name = firstName(s.name), day = weekday(ev.start), time = hm(ev.start), office = isOffice(ev, s);
  const z = ev.zoom;
  const tier = /^A/i.test(s.level) ? 'easy' : /^C/i.test(s.level) ? 'adv' : 'mid';
  if (tier === 'easy') return [
    `Hello ${name}!`, '', 'We have an English lesson tomorrow.', `Day: ${day}`, `Time: ${time}`,
    `Place: ${office ? 'at the office' : 'on Zoom'}`, ...(office ? [] : ['', 'Click here to join:', z]), '', 'See you!', 'Anna'
  ].join('\n');
  if (tier === 'adv') return [
    `Hi ${name},`, '', `A friendly heads-up that we're meeting tomorrow, ${day}, at ${time}${office ? ' at the office' : ''}.`,
    ...(office ? [] : ['', `Zoom: ${z}`]), '', 'Looking forward to it!', 'Anna'
  ].join('\n');
  return [
    `Hi ${name}!`, '', `Just a quick reminder: our English lesson is tomorrow, ${day}, at ${time} ${office ? 'at the office' : 'on Zoom'}.`,
    ...(office ? [] : ['', "Here's the Zoom link:", z]), '', 'See you there!', 'Anna'
  ].join('\n');
}

// events: tomorrow's events. Returns reminders that would go, the ones skipped (with why), and unknown events.
function planReminders(events, students, config) {
  const reminders = [], skipped = [], unknown = [];
  for (const ev of events) {
    const m = matchStudent(ev, students, config);
    if (m.ignored) continue;
    if (!m.student) { unknown.push({ title: ev.title, time: hm(ev.start) }); continue; }
    const s = m.student, office = isOffice(ev, s);
    const base = { student: s.name, time: hm(ev.start), office };
    if (s.holidays) { skipped.push({ ...base, why: 'on holiday in Notion' }); continue; }
    if (!s.email) { skipped.push({ ...base, why: 'no email in Notion' }); continue; }
    reminders.push({ ...base, to: s.email, level: s.level || '?', subject: `Reminder: our lesson tomorrow at ${hm(ev.start)}`, text: reminderText(ev, s) });
  }
  return { reminders, skipped, unknown };
}

module.exports = { titleKey, matchStudent, reminderText, planReminders, hm, isOffice };
