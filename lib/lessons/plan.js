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
  // same first name, then a short form of the second: "Silvija I" or "Silvija Ing" is "Silvija Ingel", not "Silvija P"
  const second = (t.split(/\s+/)[1] || '').replace(/[^\p{L}]/gu, '');
  if (second && same.length > 1) {
    const by = same.filter(x => (x.name.toLowerCase().split(/\s+/)[1] || '').startsWith(second));
    if (by.length === 1) return { student: by[0] };
  }
  return {};
}

// No Zoom link in the event means the student comes to the office.
// Office or Zoom: what the event itself says first (a Zoom link, "Online", "Office"),
// then the student's Type of interaction; a student with a Zoom link and no type is online.
const isOffice = (ev, s) => {
  const txt = [ev.title, ev.description, ev.location].join(' ');
  if (ev.zoom || /\bonline\b|zoom/i.test(txt)) return false;
  if (/office/i.test(txt)) return true;
  const type = String(s.type || '');
  if (/online/i.test(type)) return false;
  if (/office/i.test(type)) return true;
  return !s.zoom;
};
const firstName = n => String(n || '').trim().split(/\s+/)[0];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const vilnius = (d, opts) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vilnius', ...opts }).format(d);
const hm = d => vilnius(d, { hour: '2-digit', minute: '2-digit', hour12: false });
const weekday = d => vilnius(d, { weekday: 'long' });

// Reminder text, written to the student's level.
function reminderText(ev, s) {
  const name = firstName(s.name), day = weekday(ev.start), time = hm(ev.start), office = isOffice(ev, s);
  const z = ev.zoom || s.zoom || '';
  const tier = /^A/i.test(s.level) ? 'easy' : /^C/i.test(s.level) ? 'adv' : 'mid';
  if (tier === 'easy') return [
    `Hello ${name}!`, '', 'We have an English lesson tomorrow.', `Day: ${day}`, `Time: ${time}`,
    `Place: ${office ? 'at the office' : 'on Zoom'}`, ...(office ? [] : ['', 'Click here to join:', z]), ...(s.page ? ['', 'Your page with homework:', s.page] : []), '', 'See you!', 'Anna'
  ].join('\n');
  if (tier === 'adv') return [
    `Hi ${name},`, '', `A friendly heads-up that we're meeting tomorrow, ${day}, at ${time}${office ? ' at the office' : ''}.`,
    ...(office ? [] : ['', `Zoom: ${z}`]), ...(s.page ? ['', `Your practice page: ${s.page}`] : []), '', 'Looking forward to it!', 'Anna'
  ].join('\n');
  return [
    `Hi ${name}!`, '', `Just a quick reminder: our English lesson is tomorrow, ${day}, at ${time} ${office ? 'at the office' : 'on Zoom'}.`,
    ...(office ? [] : ['', "Here's the Zoom link:", z]), ...(s.page ? ['', 'Your practice page:', s.page] : []), '', 'See you there!', 'Anna'
  ].join('\n');
}

module.exports = { titleKey, matchStudent, reminderText, hm, isOffice };
