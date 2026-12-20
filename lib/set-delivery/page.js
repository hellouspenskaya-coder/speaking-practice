// Student page data: /api/delivery?action=page&s=<student id>&c=<access code>
// Returns ONLY that student's own deliveries. Nothing else from Notion is exposed.
const { studentPageData } = require('./notion');

// "Add to Home Screen": the icon opens this student's own page, full screen, like an app.
function manifest(res, s, c, name) {
  res.setHeader('Content-Type', 'application/manifest+json');
  return res.status(200).send(JSON.stringify({
    name: 'English with Anna', short_name: 'English', display: 'standalone', background_color: '#F7F5F0', theme_color: '#1F6F5B',
    start_url: '/my-sets.html?s=' + encodeURIComponent(s) + '&c=' + encodeURIComponent(c), scope: '/',
    icons: [{ src: '/icons/app-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icons/app-512.png', sizes: '512x512', type: 'image/png' }, { src: '/icons/app-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }]
  }));
}

module.exports = async (req, res) => {
  const { s, c } = req.query || {};
  res.setHeader('Cache-Control', 'no-store');
  if (!s || !c) return res.status(400).json({ error: 'Invalid link' });
  try {
    const data = await studentPageData(s, c);
    if (!data) return res.status(403).json({ error: 'Invalid link' });
    if (req.query.manifest) return manifest(res, s, c, data.name);
    try { data.upcoming = await require('../lessons/next').nextLessonFor(s); data.next = data.upcoming[0] || null; } catch (e) { data.next = null; data.upcoming = []; }
    return res.status(200).json(data);
  } catch (e) {
    return res.status(404).json({ error: 'Invalid link' });
  }
};
