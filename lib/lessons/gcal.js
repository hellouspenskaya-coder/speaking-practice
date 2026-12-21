// Google Calendar write access for Desk, through a service account the calendar is shared with.
// Env: GOOGLE_SA_JSON (the whole key file), LESSONS_CALENDAR_ID.
const crypto = require('crypto');

let tok = null;
function sa() {
  const raw = process.env.GOOGLE_SA_JSON;
  if (!raw) throw new Error('GOOGLE_SA_JSON is not set in Vercel');
  let j; try { j = JSON.parse(raw); } catch (e) { throw new Error('GOOGLE_SA_JSON is not valid JSON: paste the whole key file'); }
  if (!j.client_email || !j.private_key) throw new Error('GOOGLE_SA_JSON has no client_email or private_key');
  return j;
}
function calId() {
  const id = (process.env.LESSONS_CALENDAR_ID || '').trim();
  if (!id) throw new Error('LESSONS_CALENDAR_ID is not set in Vercel');
  return id;
}
const b64 = x => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');

async function token() {
  if (tok && tok.exp > Date.now() + 60000) return tok.value;
  const k = sa(), now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' });
  const body = b64({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/calendar', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + body).sign(k.private_key, 'base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + body + '.' + sig }) });
  const j = await r.json();
  if (!r.ok) throw new Error('Google sign-in failed: ' + (j.error_description || j.error || r.status));
  tok = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return tok.value;
}

async function call(method, path, body) {
  const r = await fetch('https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calId()) + path, {
    method, headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 204) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (j.error && j.error.message) || r.status;
    if (r.status === 404) throw new Error('Calendar not found: check LESSONS_CALENDAR_ID and that the calendar is shared with ' + sa().client_email);
    if (r.status === 403) throw new Error('No permission: share the calendar with ' + sa().client_email + ' as "Make changes to events" (' + msg + ')');
    throw new Error('Google Calendar: ' + msg);
  }
  return j;
}

const ZOOM_RE = /https:\/\/[\w.-]*zoom\.us\/[^\s"<>\\)]+/i;
// Events between two moments, recurring ones expanded, in the shape calendar.js gives (uid = iCal UID, so lesson ids stay the same).
async function listEvents(from, to) {
  const out = [];
  let page = '';
  do {
    const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250' });
    if (page) q.set('pageToken', page);
    const j = await call('GET', '/events?' + q);
    for (const e of j.items || []) {
      if (e.status === 'cancelled') continue;
      const start = new Date(e.start.dateTime || e.start.date + 'T00:00:00'), end = new Date(e.end.dateTime || e.end.date + 'T00:00:00');
      const conf = ((e.conferenceData || {}).entryPoints || []).map(x => x.uri || '').join(' ');
      const description = e.description || '', location = e.location || '';
      const zoom = ((description + ' ' + location + ' ' + conf + ' ' + (e.hangoutLink || '')).match(ZOOM_RE) || [])[0] || '';
      out.push({ uid: e.iCalUID, eventId: e.id, seriesId: e.recurringEventId || '', title: (e.summary || '').trim(), start, end, description, location,
        attendees: (e.attendees || []).map(a => (a.email || '').toLowerCase()).filter(Boolean), zoom, created: e.created ? new Date(e.created) : null, byDesk: !!((e.extendedProperties || {}).private || {}).desk });
    }
    page = j.nextPageToken || '';
  } while (page);
  return out;
}
const canWrite = () => !!process.env.GOOGLE_SA_JSON && !!process.env.LESSONS_CALENDAR_ID;

const createEvent = ev => call('POST', '/events', ev);
const updateEvent = (id, ev) => call('PATCH', '/events/' + encodeURIComponent(id), ev);
const getEvent = id => call('GET', '/events/' + encodeURIComponent(id));
const deleteEvent = id => call('DELETE', '/events/' + encodeURIComponent(id) + '?sendUpdates=none');

// Weekly series, "this and the following lessons": the old series ends the day before `fromDate`,
// and (for a move) a new series starts at the new date and time with the same pattern.
const DAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const dayCode = ymd => DAY[new Date(ymd + 'T12:00:00Z').getUTCDay()];
const prevDay = ymd => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
function withUntil(rule, ymd) { return rule.replace(/;?(UNTIL|COUNT)=[^;]*/g, '') + ';UNTIL=' + ymd.replace(/-/g, '') + 'T235959Z'; }
async function endSeriesBefore(seriesId, fromDate) {
  const master = await getEvent(seriesId);
  const first = (master.start.dateTime || master.start.date || '').slice(0, 10);
  if (fromDate <= first) { await deleteEvent(seriesId); return master; }
  const recurrence = (master.recurrence || []).map(r => r.startsWith('RRULE:') ? withUntil(r, prevDay(fromDate)) : r);
  await updateEvent(seriesId, { recurrence });
  return master;
}
async function moveFollowing(seriesId, fromDate, start, end) {
  const master = await endSeriesBefore(seriesId, fromDate);
  const newDay = dayCode(start.dateTime.slice(0, 10)), oldDay = dayCode(fromDate);
  const recurrence = (master.recurrence || []).filter(r => r.startsWith('RRULE:')).map(r => {
    if (newDay === oldDay) return r;
    const m = r.match(/BYDAY=([^;]*)/);
    if (!m) return r;
    const days = m[1].split(',').map(d => d === oldDay ? newDay : d).filter((d, i, a) => a.indexOf(d) === i);
    return r.replace(/BYDAY=[^;]*/, 'BYDAY=' + days.join(','));
  });
  return createEvent({ summary: master.summary, description: master.description, location: master.location,
    extendedProperties: master.extendedProperties, start, end, recurrence });
}

// Creates an event far in the future and deletes it again.
async function selfTest() {
  const ev = await createEvent({ summary: 'Desk access test (deleted automatically)', start: { dateTime: '2030-01-07T08:00:00', timeZone: 'Europe/Vilnius' }, end: { dateTime: '2030-01-07T08:15:00', timeZone: 'Europe/Vilnius' } });
  await deleteEvent(ev.id);
  return { ok: true, account: sa().client_email };
}

module.exports = { listEvents, canWrite, getEvent, endSeriesBefore, moveFollowing, createEvent, updateEvent, deleteEvent, selfTest };
