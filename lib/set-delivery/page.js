// Student page data: /api/delivery?action=page&s=<student id>&c=<access code>
// Returns ONLY that student's own things: sets, Notion lessons, their own done ticks and lessons in the calendar.
//   &manifest=1                the "Add to Home Screen" manifest for this page
//   POST action=pageTick      {item, title, on}: the student ticks a task as done (or unticks it)
const { studentPageData, notion } = require('./notion');
const { ticksFor, setTick, notionLessons } = require('./ticks');

// "Add to Home Screen": the icon opens this student's own page, full screen, like an app.
function manifest(res, s, c) {
  res.setHeader('Content-Type', 'application/manifest+json');
  return res.status(200).send(JSON.stringify({
    name: 'English with Anna', short_name: 'WeTalk', display: 'browser', background_color: '#F7F5F0', theme_color: '#1F6F5B',
    start_url: '/my-sets.html?s=' + encodeURIComponent(s) + '&c=' + encodeURIComponent(c), scope: '/',
    icons: [{ src: '/icons/app-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icons/app-512.png', sizes: '512x512', type: 'image/png' }, { src: '/icons/app-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }]
  }));
}

async function codeOk(s, c) {
  const page = await notion(`/pages/${s}`);
  const saved = ((page.properties['Access code'] || {}).rich_text || []).map(t => t.plain_text).join('');
  return !!saved && saved === c;
}

// Homework written in HT of the student's lessons (Progress), the last two months; "none" means no homework
async function homeworkFor(studentId) {
  const { findProgressDb, schemaOf, rowsSince } = require('../lessons/progress');
  const f = await findProgressDb(studentId);
  if (!f || !f.dbId) return [];
  const sc = await schemaOf(f.dbId);
  const from = new Date(Date.now() - 62 * 86400000).toISOString().slice(0, 10);
  return (await rowsSince(f.dbId, sc, from)).filter(r => r.ht && r.ht.trim() && !/^none$/i.test(r.ht.trim()))
    .map(r => ({ id: 'ht-' + String(r.id).replace(/-/g, ''), date: r.date, text: r.ht.trim() }));
}

module.exports = async (req, res) => {
  const { s, c } = req.query || {};
  res.setHeader('Cache-Control', 'no-store');
  if (!s || !c) return res.status(400).json({ error: 'Invalid link' });
  try {
    if (req.query.action === 'pageTick') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
      if (!(await codeOk(s, c))) return res.status(403).json({ error: 'Invalid link' });
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      if (!b.item) return res.status(400).json({ error: 'No task' });
      return res.status(200).json({ ok: true, tick: await setTick(s, String(b.item), String(b.title || ''), !!b.on) });
    }
    const data = await studentPageData(s, c);
    if (!data) return res.status(403).json({ error: 'Invalid link' });
    if (req.query.manifest) return manifest(res, s, c);
    const [cal, lessons, ticks, homework] = await Promise.all([
      require('../lessons/next').lessonsFor(s).catch(() => []),
      notionLessons(s).catch(() => []),
      ticksFor(s).catch(() => ({})),
      Promise.resolve([]) // HT is Anna's own notes: not shown to the student
    ]);
    data.homework = homework;
    try { const st = require('../lessons/store'); data.note = st.currentNote((await st.loadChoices()).notes || [], s, new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date())); } catch (e) { data.note = null; }
    data.calendar = cal;
    data.next = cal.find(x => !x.past) || null;
    data.notionLessons = lessons;
    data.ticks = Object.fromEntries(Object.entries(ticks).map(([k, v]) => [k, v.on]));
    return res.status(200).json(data);
  } catch (e) {
    return res.status(404).json({ error: 'Invalid link' });
  }
};
