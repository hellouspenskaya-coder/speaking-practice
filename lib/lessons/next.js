// The student's lessons in the calendar (last month to two months ahead), for their own page (my-sets.html).
// Reads only; the page shows nothing else from the calendar.
const gcal = require('./gcal');
const { loadStudents } = require('./students');
const { loadChoices } = require('./store');
const { matchStudent, hm, isOffice } = require('./plan');
const config = require('./config.json');

const ymdOf = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(d);

async function lessonsFor(studentId, monthsBack = 1) {
  if (!gcal.canWrite()) return [];
  const now = new Date(), today = ymdOf(now);
  const from = new Date(today.slice(0, 7) + '-01T00:00:00Z'); from.setUTCMonth(from.getUTCMonth() - monthsBack);
  const to = new Date(now.getTime() + 62 * 86400000);
  const [evs, students, choices] = await Promise.all([gcal.listEvents(from, to), loadStudents(), loadChoices()]);
  const id = String(studentId).replace(/-/g, ''), out = [];
  for (const ev of evs) {
    const m = matchStudent(ev, students, config, choices.titles);
    if (!m.student || m.student.id.replace(/-/g, '') !== id) continue;
    const office = isOffice(ev, m.student);
    out.push({
      date: ymdOf(ev.start), past: ev.end < now,
      day: new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vilnius', weekday: 'long', day: 'numeric', month: 'long' }).format(ev.start),
      time: hm(ev.start), office, zoom: office ? '' : (ev.zoom || m.student.zoom || '')
    });
  }
  return out;
}

module.exports = { lessonsFor };
