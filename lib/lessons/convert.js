// One-off: lessons Setmore put in the calendar (from tomorrow on) are made again by Desk, with Desk's names,
// and the Setmore events are removed without any email to guests. Per student, lessons that repeat weekly
// at the same day, time, length and place become one weekly series (weeks off become exceptions);
// any other lesson is made again as a single lesson at the same moment.
const gcal = require('./gcal');
const { loadStudents } = require('./students');
const { loadChoices } = require('./store');
const { matchStudent, isOffice } = require('./plan');
const config = require('./config.json');

const TZ = 'Europe/Vilnius';
const local = d => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(d).map(x => [x.type, x.value])); return { ymd: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour === '24' ? '00' : p.hour}:${p.minute}`, wd: p.weekday }; };
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const CODE = { Mon: 'MO', Tue: 'TU', Wed: 'WE', Thu: 'TH', Fri: 'FR', Sat: 'SA', Sun: 'SU' };
const endOf = (ymd, hm, minutes) => { const t = new Date(Date.parse(ymd + 'T' + hm + ':00Z') + minutes * 60000).toISOString(); return { dateTime: t.slice(0, 10) + 'T' + t.slice(11, 16) + ':00', timeZone: TZ }; };

async function plan() {
  const today = local(new Date()).ymd, from = new Date(addDays(today, 1) + 'T00:00:00+02:00');
  const to = new Date(Date.now() + 400 * 86400000);
  const [evs, students, choices] = await Promise.all([gcal.listEvents(from, to), loadStudents(), loadChoices()]);
  // plus lessons Setmore deleted on its way out (restore.json), when they are not in the calendar again
  let restore = [];
  try { restore = require('./restore.json').events || []; } catch (e) { restore = []; }
  const seen = new Set(evs.map(e => e.title + '|' + e.start.toISOString()));
  for (const r of restore) {
    const start = new Date(r.start), end = new Date(r.end);
    if (start < from || seen.has(r.title + '|' + start.toISOString())) continue;
    evs.push({ eventId: '', title: r.title, start, end, description: '', location: '', zoom: '', attendees: [], byDesk: false });
  }
  const per = new Map(), skipped = [];
  for (const ev of evs) {
    if (ev.byDesk) continue;
    const m = matchStudent(ev, students, config, choices.titles);
    if (m.ignored) continue;
    if (!m.student) { skipped.push(ev.title + ' ' + local(ev.start).ymd); continue; }
    const st = m.student, L = local(ev.start), office = isOffice(ev, st);
    const minutes = Math.round((ev.end - ev.start) / 60000);
    if (!per.has(st.id)) per.set(st.id, { student: st, events: [] });
    per.get(st.id).events.push({ eventId: ev.eventId, ymd: L.ymd, hm: L.hm, wd: L.wd, minutes, office, title: ev.title });
  }
  const out = [];
  for (const { student, events } of per.values()) {
    const groups = new Map();
    for (const e of events) { const k = [e.wd, e.hm, e.minutes, e.office].join('|'); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
    const series = [], singles = [];
    for (const g of groups.values()) {
      g.sort((a, b) => a.ymd.localeCompare(b.ymd));
      if (g.length < 3) { singles.push(...g); continue; }
      const have = new Set(g.map(e => e.ymd)), exdates = [];
      for (let d = g[0].ymd; d <= g[g.length - 1].ymd; d = addDays(d, 7)) if (!have.has(d)) exdates.push(d);
      // weekly with only a few weeks off; otherwise keep them as single lessons
      if (exdates.length > g.length) { singles.push(...g); continue; }
      series.push({ wd: g[0].wd, hm: g[0].hm, minutes: g[0].minutes, office: g[0].office, from: g[0].ymd, until: g[g.length - 1].ymd, count: g.length, exdates, old: g.map(e => e.eventId) });
    }
    singles.sort((a, b) => a.ymd.localeCompare(b.ymd));
    out.push({ studentId: student.id, name: student.name, hasZoom: !!student.zoom, series, singles: singles.map(e => ({ ymd: e.ymd, hm: e.hm, minutes: e.minutes, office: e.office, old: e.eventId })), total: events.length, restored: events.filter(e => !e.eventId).length });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return { from: addDays(today, 1), students: out, skipped };
}

function eventFor(st, office, start, end) {
  const online = !office && !!st.zoom;
  return { summary: st.name + (online ? ' · Zoom' : ' · office'), start, end, location: online ? st.zoom : 'Office',
    description: online ? 'English lesson on Zoom\n' + st.zoom : 'English lesson at the office',
    extendedProperties: { private: { desk: '1', studentId: st.id } } };
}

// Makes Desk's events first; removes the Setmore ones of a student only when all of the student's new ones are made.
async function run(only) {
  const p = await plan(), students = await loadStudents(), done = [], failed = [];
  for (const s of p.students) {
    if (only && !only.includes(s.studentId)) continue;
    const st = students.find(x => x.id === s.studentId);
    try {
      let made = 0;
      for (const se of s.series) {
        const ev = eventFor(st, se.office, { dateTime: se.from + 'T' + se.hm + ':00', timeZone: TZ }, endOf(se.from, se.hm, se.minutes));
        ev.recurrence = ['RRULE:FREQ=WEEKLY;BYDAY=' + CODE[se.wd] + ';UNTIL=' + se.until.replace(/-/g, '') + 'T235959Z',
          ...(se.exdates.length ? ['EXDATE;TZID=' + TZ + ':' + se.exdates.map(d => d.replace(/-/g, '') + 'T' + se.hm.replace(':', '') + '00').join(',')] : [])];
        await gcal.createEvent(ev); made++;
      }
      for (const e of s.singles) { await gcal.createEvent(eventFor(st, e.office, { dateTime: e.ymd + 'T' + e.hm + ':00', timeZone: TZ }, endOf(e.ymd, e.hm, e.minutes))); made++; }
      const old = s.series.flatMap(x => x.old).concat(s.singles.map(x => x.old)).filter(Boolean);
      for (const id of old) await gcal.deleteEvent(id);
      done.push(s.name + ': ' + made + ' made, ' + old.length + ' Setmore lessons removed');
    } catch (e) { failed.push(s.name + ': ' + e.message); }
  }
  return { done, failed };
}

module.exports = { plan, run };
