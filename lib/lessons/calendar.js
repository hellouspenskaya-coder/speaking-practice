// Reads Anna's lesson calendar from its secret iCal address (env LESSONS_ICAL_URL) and
// returns the events (recurring ones expanded) that start between two moments.
const IcalExpander = require('ical-expander');

const ZOOM_RE = /https:\/\/[\w.-]*zoom\.us\/[^\s"<>\\)]+/i;

async function fetchIcs() {
  const url = process.env.LESSONS_ICAL_URL;
  if (!url) throw new Error('LESSONS_ICAL_URL is not set');
  const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`Calendar ${res.status}`);
  return res.text();
}

// A calendar of several years can hold thousands of events, and parsing all of them takes too long.
// Keep only what can touch the window: events starting near it, and recurring events that have not ended.
const ymdOf = line => ((line.split(':').pop() || '').match(/^(\d{8})/) || [])[1] || '';
const ymd = d => d.toISOString().slice(0, 10).replace(/-/g, '');
function trimIcs(ics, from, to) {
  const lo = ymd(new Date(from.getTime() - 2 * 86400000)), hi = ymd(new Date(to.getTime() + 2 * 86400000));
  const text = ics.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, ''); // unfold long lines
  const start = text.indexOf('BEGIN:VEVENT');
  if (start < 0) return text;
  const head = text.slice(0, start), parts = [];
  const re = /BEGIN:VEVENT\n[\s\S]*?\nEND:VEVENT/g;
  let m;
  while ((m = re.exec(text))) {
    const ev = m[0], lines = ev.split('\n');
    const get = name => lines.find(l => l.startsWith(name + ':') || l.startsWith(name + ';')) || '';
    const rrule = get('RRULE'), d = ymdOf(get('DTSTART')), rid = ymdOf(get('RECURRENCE-ID'));
    let keep;
    if (rrule) { const until = (rrule.match(/UNTIL=(\d{8})/) || [])[1]; keep = d <= hi && (!until || until >= lo); }
    else keep = (d >= lo && d <= hi) || (rid && rid >= lo && rid <= hi);
    if (keep) parts.push(ev);
  }
  return head + parts.join('\n') + '\nEND:VCALENDAR\n';
}

function eventsBetween(ics, from, to) {
  const ex = new IcalExpander({ ics: trimIcs(ics, from, to), maxIterations: 3000 });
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

module.exports = { fetchIcs, eventsBetween, trimIcs };
