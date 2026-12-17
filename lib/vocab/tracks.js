// Tracks for set delivery (thin wrappers around lib/set-delivery/notion).
// Moved here from api/vocab.js unchanged; api/vocab.js only routes actions.


async function trackSetsAction(req, res) {
  try {
    const { track } = req.body || {};
    if (!process.env.NOTION_TOKEN || !track) return res.status(200).json({ sets: [] });
    res.status(200).json({ sets: await require('../set-delivery/notion').listTrackSets(track) });
  } catch (err) {
    res.status(200).json({ sets: [], error: err.message });
  }
}

async function createTrackAction(req, res) {
  try {
    if (!process.env.NOTION_TOKEN) { res.status(400).json({ error: 'Notion is not connected.' }); return; }
    const t = await require('../set-delivery/notion').ensureTrack((req.body || {}).name);
    res.status(200).json(t);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

async function listTracksAction(req, res) {
  try {
    if (!process.env.NOTION_TOKEN) return res.status(200).json({ tracks: [] });
    res.status(200).json({ tracks: await require('../set-delivery/notion').listTracks() });
  } catch (err) {
    res.status(200).json({ tracks: [], error: err.message });
  }
}

module.exports = { trackSetsAction, createTrackAction, listTracksAction };
