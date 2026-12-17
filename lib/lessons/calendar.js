// Reads Anna's lesson calendar from its secret iCal address (env LESSONS_ICAL_URL) and
// returns the events (recurring ones expanded) that start between two moments.
const IcalExpander = require('ical-expander');

const ZOOM_RE = /https:\/\/[\w.-]*zoom\.us\/[^\s"<>\\)]+/i;

async function fetchIcs() {
  const url = process.env.LESSONS_ICAL_URL;
  if (!url) throw new Error('LESSONS_ICAL_URL is not set');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Calendar ${res.status}`);
  return res.text();
}

function eventsBetween(ics, from, to) {
  const ex = new IcalExpander({ ics, maxIterations: 2000 });
  const { events, occurrences } = ex.between(from, to);
  const out = [];
  const add = (ev, start, end) => {
    const comp = ev.component;
    if ((comp.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED') return;
    const description = ev.description || '';
    const location = ev.location || '';
    const conf = comp.getAllProperties().map(p => String(p.getFirstValue() || '')).join(' ');
    const zoom = ((description + ' ' + location + ' ' + conf).match(ZOOM_RE) || [])[0] || '';
    const attendees = comp.getAllProperties('attendee')
      .map(p => String(p.getFirstValue() || '').replace(/^mailto:/i, '').trim().toLowerCase())
      .filter(Boolean);
    out.push({ uid: ev.uid, title: (ev.summary || '').trim(), start: start.toJSDate(), end: end.toJSDate(), description, location, attendees, zoom });
  };
  for (const ev of events) add(ev, ev.startDate, ev.endDate);
  for (const o of occurrences) add(o.item, o.startDate, o.endDate);
  return out.sort((a, b) => a.start - b.start);
}

module.exports = { fetchIcs, eventsBetween };
