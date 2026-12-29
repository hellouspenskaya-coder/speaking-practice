// Thin Notion reader/writer for the set delivery (Notion API 2022-06-28).
const NOTION = 'https://api.notion.com/v1';

const IDS = {
  assignments: () => process.env.NOTION_ASSIGNMENTS_DATABASE_ID,
  subscriptions: () => process.env.NOTION_SUBSCRIPTIONS_DATABASE_ID || '58adf5894cc548ec99fc09207ca11f27',
  students: () => process.env.NOTION_STUDENTS_DATABASE_ID || 'b012840e32fa47d9b159a5b823c5a256',
  tracks: () => process.env.NOTION_TRACKS_DATABASE_ID || '5c17e9816d34447cac8fa058a2d906ec',
  deliveries: () => process.env.NOTION_DELIVERIES_DATABASE_ID || '2de06825f6f4477689586fcd1bc8d3cc'
};

async function notion(path, options = {}, tries = 0) {
  const res = await fetch(NOTION + path, {
    ...options,
    headers: {
      Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json'
    }
  });
  if (res.status === 429 && tries < 7) {
    // Notion allows about 3 requests a second: wait as it asks and try again
    // the random part keeps requests that were refused together from coming back together
    const wait = Math.min(10, Number(res.headers.get('retry-after')) || (tries + 1)) * 1000 + Math.random() * 1000;
    await new Promise(r => setTimeout(r, wait));
    return notion(path, options, tries + 1);
  }
  const data = await res.json();
  if (!res.ok) throw new Error(`Notion ${res.status} on ${path}: ${data.message || JSON.stringify(data)}`);
  return data;
}

async function queryAll(databaseId, filter) {
  const pages = [];
  let cursor;
  do {
    const body = { page_size: 100, ...(filter ? { filter } : {}), ...(cursor ? { start_cursor: cursor } : {}) };
    const data = await notion(`/databases/${databaseId}/query`, { method: 'POST', body: JSON.stringify(body) });
    pages.push(...data.results);
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return pages;
}

// Relations longer than 25 items come back truncated in a page object; fetch the full list.
async function fullRelation(page, propName) {
  const prop = page.properties[propName];
  if (!prop) return [];
  const ids = (prop.relation || []).map(r => r.id);
  if (!prop.has_more) return ids;
  const all = [];
  let cursor;
  do {
    const q = cursor ? `?start_cursor=${cursor}` : '';
    const data = await notion(`/pages/${page.id}/properties/${prop.id}${q}`);
    all.push(...data.results.map(r => r.relation.id));
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return all;
}

const firstName = full => String(full || '').trim().split(/\s+/)[0] || '';
const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');
const date = p => (p && p.date && p.date.start ? p.date.start.slice(0, 10) : null);

function labelFor(types) {
  if (types.includes('text set')) return 'Reading';
  if (types.includes('vocpractice')) return 'Words';
  return 'Set';
}

async function loadData() {
  const [studentPages, subPages, setPages] = await Promise.all([
    queryAll(IDS.students()),
    queryAll(IDS.subscriptions()),
    // only sets that can ever be sent: they have a Track, or are flagged as personal
    queryAll(IDS.assignments(), { or: [
      { property: 'Track', relation: { is_not_empty: true } },
      { property: 'Send by email', checkbox: { equals: true } }
    ] })
  ]);

  const students = [];
  for (const p of studentPages) {
    students.push({
      id: p.id,
      name: text(p.properties['Name']),
      email: (p.properties['Email'] || {}).email || '',
      unsubscribed: !!(p.properties['Unsubscribed'] || {}).checkbox,
      noEmail: !!(p.properties['No email'] || {}).checkbox,
      archived: !!(p.properties['Archived'] || {}).checkbox,
      accessCode: text(p.properties['Access code']),
      toSend: p.properties['To send'] ? await fullRelation(p, 'To send') : []
    });
  }

  const subscriptions = subPages.map(p => ({
    id: p.id,
    studentId: ((p.properties['Student'] || {}).relation || [])[0]?.id,
    trackId: ((p.properties['Track'] || {}).relation || [])[0]?.id,
    rhythm: (p.properties['Rhythm'] || {}).number || 1,
    perSend: (p.properties['Per send'] || {}).number || 1,
    start: date(p.properties['Start']),
    days: ((p.properties['Days'] || {}).multi_select || []).map(o => o.name),
    pause: !!(p.properties['Pause'] || {}).checkbox,
    onHolidays: !!(p.properties['On holidays'] || {}).checkbox,
    lastSent: date(p.properties['Last sent']),
    nextSend: date(p.properties['Next send']),
    status: ((p.properties['Status'] || {}).select || {}).name || null,
    inQueue: (p.properties['In queue'] || {}).number ?? null,
    title: text(p.properties['Subscription'])
  })).filter(s => s.studentId && s.trackId);

  const toSetObject = async p => ({
    id: p.id,
    title: text(p.properties['Assignment Title']) || 'Untitled set',
    url: (p.properties['URL'] || {}).url || '',
    label: labelFor(((p.properties['Type'] || {}).multi_select || []).map(t => t.name)),
    created: p.created_time,
    order: (p.properties['Order'] || {}).number ?? null,
    trackIds: ((p.properties['Track'] || {}).relation || []).map(r => r.id),
    sendByEmail: !!(p.properties['Send by email'] || {}).checkbox,
    assignedTo: await fullRelation(p, 'Assigned to'),
    sentTo: await fullRelation(p, 'Sent to')
  });

  const sets = [];
  for (const p of setPages) sets.push(await toSetObject(p));

  // Sets picked in a student's "To send" may have neither a Track nor Send by email: load those too.
  const known = new Set(sets.map(x => x.id));
  for (const st of students) {
    for (const id of st.toSend) {
      if (known.has(id)) continue;
      known.add(id);
      try { sets.push(await toSetObject(await notion(`/pages/${id}`))); } catch (e) { /* page missing or archived */ }
    }
  }
  return { students, subscriptions, sets };
}

async function setSentTo(setId, studentIds) {
  await notion(`/pages/${setId}`, { method: 'PATCH', body: JSON.stringify({
    properties: { 'Sent to': { relation: studentIds.map(id => ({ id })) } }
  }) });
}

// Mark the student as assigned this set (keeps Anna's "not yet assigned to <student>" views accurate).
async function addAssignedTo(setId, studentId) {
  const page = await notion(`/pages/${setId}`);
  const current = await fullRelation(page, 'Assigned to');
  if (current.includes(studentId)) return;
  await notion(`/pages/${setId}`, { method: 'PATCH', body: JSON.stringify({
    properties: { 'Assigned to': { relation: [...current, studentId].map(id => ({ id })) } }
  }) });
}

// Take sets out of a student's "To send" so the list only shows what is still waiting.
async function removeFromToSend(studentId, setIds) {
  const page = await notion(`/pages/${studentId}`);
  const current = await fullRelation(page, 'To send');
  const rest = current.filter(id => !setIds.includes(id));
  if (rest.length === current.length) return;
  await notion(`/pages/${studentId}`, { method: 'PATCH', body: JSON.stringify({
    properties: { 'To send': { relation: rest.map(id => ({ id })) } }
  }) });
}

// Send a set to a student once more: take them out of the set's "Sent to" and "Assigned to"
// (both make the delivery skip it) and put the set in their "To send". The next sending emails it.
async function sendAgain(studentId, setId) {
  const plainId = x => String(x).replace(/-/g, '');
  const set = await notion(`/pages/${setId}`);
  const props = {};
  for (const name of ['Sent to', 'Assigned to']) {
    if (!set.properties[name]) continue;
    const cur = await fullRelation(set, name);
    const rest = cur.filter(id => plainId(id) !== plainId(studentId));
    if (rest.length !== cur.length) props[name] = { relation: rest.map(id => ({ id })) };
  }
  if (Object.keys(props).length) await notion(`/pages/${setId}`, { method: 'PATCH', body: JSON.stringify({ properties: props }) });
  const st = await notion(`/pages/${studentId}`);
  const ts = await fullRelation(st, 'To send');
  if (!ts.some(id => plainId(id) === plainId(setId)))
    await notion(`/pages/${studentId}`, { method: 'PATCH', body: JSON.stringify({ properties: { 'To send': { relation: [...ts, setId].map(id => ({ id })) } } }) });
  return { ok: true };
}

async function updateSubscription(u) {
  const props = {};
  if (u.inQueue != null) props['In queue'] = { number: u.inQueue };
  if (u.status) props['Status'] = { select: { name: u.status } };
  if (u.lastSent) props['Last sent'] = { date: { start: u.lastSent } };
  if (u.nextSend) props['Next send'] = { date: { start: u.nextSend } };
  if ('nextSetId' in u) props['Next set'] = { relation: u.nextSetId ? [{ id: u.nextSetId }] : [] };
  await notion(`/pages/${u.subscriptionId}`, { method: 'PATCH', body: JSON.stringify({ properties: props }) });
}

async function setAccessCode(studentId, code, pageLink) {
  const properties = { 'Access code': { rich_text: [{ text: { content: code } }] } };
  if (pageLink) properties['Page link'] = { url: pageLink };
  await notion(`/pages/${studentId}`, { method: 'PATCH', body: JSON.stringify({ properties }) });
}

// One row per set emailed to a student: feeds the student page and gives Anna a readable history.
async function logDelivery({ studentId, set, today }) {
  await notion('/pages', { method: 'POST', body: JSON.stringify({
    parent: { database_id: IDS.deliveries() },
    properties: {
      Title: { title: [{ text: { content: set.title } }] },
      Student: { relation: [{ id: studentId }] },
      Set: { relation: [{ id: set.id }] },
      Sent: { date: { start: today } },
      URL: { url: set.url || null },
      Label: { select: { name: set.label || 'Set' } }
    }
  }) });
}

// Everything the student page needs. Returns null when the code does not match.
async function studentPageData(studentId, code) {
  const page = await notion(`/pages/${studentId}`);
  const saved = text(page.properties['Access code']);
  if (!saved || saved !== code) return null;
  const rows = await queryAll(IDS.deliveries(), { property: 'Student', relation: { contains: studentId } });
  const deliveries = rows.map(r => ({
    id: r.id.replace(/-/g, ''),
    title: text(r.properties['Title']),
    url: (r.properties['URL'] || {}).url || '',
    label: ((r.properties['Label'] || {}).select || {}).name || 'Set',
    sent: date(r.properties['Sent'])
  })).filter(d => d.url).sort((a, b) => (a.sent < b.sent ? 1 : a.sent > b.sent ? -1 : 0));
  const z = page.properties['Zoom link'];
  const zoom = z ? (z.url || text(z).trim()) : '';
  return { name: firstName(text(page.properties['Name'])), deliveries, zoom: /^https:\/\/[\w.-]*zoom\.us\//.test(zoom) ? zoom : '' };
}

// Sets emailed to a student in the last `days` days (newest first), for the "from your earlier emails" reminder.
async function recentDeliveries(studentId, since, limit) {
  const rows = await queryAll(IDS.deliveries(), { and: [
    { property: 'Student', relation: { contains: studentId } },
    { property: 'Sent', date: { on_or_after: since } }
  ] });
  return rows.map(r => ({
    id: r.id.replace(/-/g, ''),
    title: text(r.properties['Title']),
    url: (r.properties['URL'] || {}).url || '',
    setId: ((((r.properties['Set'] || {}).relation) || [])[0] || {}).id || '',
    sent: date(r.properties['Sent'])
  })).filter(d => d.url).sort((a, b) => (a.sent < b.sent ? 1 : a.sent > b.sent ? -1 : 0)).slice(0, limit);
}

// Tracks for the builders' dropdown.
async function listTracks() {
  const pages = await queryAll(IDS.tracks());
  return pages.map(p => ({ id: p.id, name: text(p.properties['Name']) })).filter(t => t.name).sort((a, b) => a.name.localeCompare(b.name));
}

// Finds a track by name (ignoring case) or creates it. Returns { id, name, created }.
async function ensureTrack(name) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!clean) throw new Error('Give the track a name.');
  const existing = (await listTracks()).find(t => t.name.toLowerCase() === clean.toLowerCase());
  if (existing) return { id: existing.id, name: existing.name, created: false };
  const page = await notion('/pages', { method: 'POST', body: JSON.stringify({
    parent: { database_id: IDS.tracks() },
    properties: { Name: { title: [{ text: { content: clean } }] } }
  }) });
  return { id: page.id, name: clean, created: true };
}

// Sets already in a track, in queue order (for the builders' "insert after" picker).
async function listTrackSets(trackId) {
  const pages = await queryAll(IDS.assignments(), { property: 'Track', relation: { contains: trackId } });
  return pages.map(p => ({
    title: text(p.properties['Assignment Title']) || 'Untitled set',
    order: (p.properties['Order'] || {}).number ?? null,
    sent: ((p.properties['Sent to'] || {}).relation || []).length,
    created: p.created_time
  })).sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.created.localeCompare(b.created));
}

// Next Order number for a track: highest existing + 10 (gaps of 10 leave room to insert later).
async function nextOrder(trackId) {
  const data = await notion(`/databases/${IDS.assignments()}/query`, { method: 'POST', body: JSON.stringify({
    filter: { property: 'Track', relation: { contains: trackId } },
    sorts: [{ property: 'Order', direction: 'descending' }],
    page_size: 1
  }) });
  const top = data.results[0] && (data.results[0].properties['Order'] || {}).number;
  return (top == null ? 0 : top) + 10;
}

module.exports = { sendAgain, fullRelation, listTrackSets, listTracks, ensureTrack, nextOrder, firstName, logDelivery, studentPageData, recentDeliveries, IDS, notion, queryAll, loadData, setSentTo, removeFromToSend, addAssignedTo, updateSubscription, setAccessCode };
