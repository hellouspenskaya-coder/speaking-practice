// The student's next lesson, for their own page (my-sets.html). Reads only; the page shows nothing else from the calendar.
const gcal = require('./gcal');
const { loadStudents } = require('./students');
const { loadChoices } = require('./store');
const { matchStudent, hm, isOffice } = require('./plan');
const config = require('./config.json');

async function nextLessonFor(studentId) {
  if (!gcal.canWrite()) return null;
  const from = new Date(), to = new Date(Date.now() + 35 * 86400000);
  const [evs, students, choices] = await Promise.all([gcal.listEvents(from, to), loadStudents(), loadChoices()]);
  const id = String(studentId).replace(/-/g, '');
  const out = [];
  for (const ev of evs) {
    if (ev.end < from) continue;
    const m = matchStudent(ev, students, config, choices.titles);
    if (!m.student || m.student.id.replace(/-/g, '') !== id) continue;
    const office = isOffice(ev, m.student);
    out.push({
      day: new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vilnius', weekday: 'long', day: 'numeric', month: 'long' }).format(ev.start),
      time: hm(ev.start), office, zoom: office ? '' : (ev.zoom || m.student.zoom || '')
    });
    if (out.length >= 4) break;
  }
  return out;
}

module.exports = { nextLessonFor };
