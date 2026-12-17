// Saving sets to GitHub and the Notion Assignments database, listing sets, repairing images.
// Moved here from api/vocab.js unchanged; api/vocab.js only routes actions.

const { validateStoryGame } = require('./story');
const { validateGrammarTest } = require('./tests');
const { OWNER, REPO, SITE_ORIGIN } = require('./shared');


async function saveSet(req, res) {
  const { slug, data, track, order } = req.body;
  if (!slug || !data) {
    res.status(400).json({ error: 'Missing slug or data' });
    return;
  }

  const cleanSlug = slug.toString().trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
  if (!cleanSlug) {
    res.status(400).json({ error: 'slug produced an empty filename' });
    return;
  }

  if (data.kind === 'grammarTest') {
    const bad = validateGrammarTest(data);
    if (bad) {
      res.status(400).json({ error: bad });
      return;
    }
  }
  if (data.kind === 'storyGame') {
    const bad = validateStoryGame(data);
    if (bad) {
      res.status(400).json({ error: bad });
      return;
    }
  }

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    res.status(500).json({ error: 'GITHUB_TOKEN is not set in Vercel environment variables' });
    return;
  }

  // Pixabay's image URLs are not permanently stable (they can change or stop
  // working within a day). Bake every image into the saved JSON as base64
  // right now, so this set never depends on an external link staying alive.
  if (Array.isArray(data.items)) {
    await Promise.all(data.items.map(async (item) => {
      if (item.image && typeof item.image === 'string' && item.image.startsWith('http')) {
        const embedded = await fetchAndEmbedImage(item.image);
        item.image = embedded; // null if the fetch failed — degrades gracefully, same as no image
      }
    }));
  }

  const path = `vocab-sets/${cleanSlug}.json`;
  const apiUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${path}`;
  const content = Buffer.from(JSON.stringify(data, null, 2)).toString('base64');

  let sha;
  const existing = await fetch(apiUrl, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' }
  });
  if (existing.ok) {
    const existingData = await existing.json();
    sha = existingData.sha;
  }

  const commitResponse = await fetch(apiUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      message: sha ? `Update vocab set: ${cleanSlug}` : `Add vocab set: ${cleanSlug}`,
      content,
      ...(sha ? { sha } : {})
    })
  });

  if (!commitResponse.ok) {
    const errText = await commitResponse.text();
    res.status(502).json({ error: `GitHub error ${commitResponse.status}: ${errText}` });
    return;
  }

  const trainerLink = data.kind === 'grammarTest'
    ? `/grammar-test.html?set=${cleanSlug}`
    : data.kind === 'storyGame'
      ? `/story-game.html?set=${cleanSlug}`
      : `/vocab-trainer.html?set=${cleanSlug}`;
  const fullLink = `${SITE_ORIGIN}${trainerLink}`;

  // Also file this as a row in the Assignments database — but only the
  // first time this set is published. Re-saving an existing set (fixing
  // pictures, tweaking a definition) reuses the same slug/link, so it
  // would otherwise file a duplicate row under the same name every time.
  let notion = { attempted: false };
  if (sha) {
    // This is a re-save of an existing set, not a not-configured situation —
    // the frontend needs to tell these two apart to avoid showing a
    // "configure Notion" tip when Notion is already working fine.
    notion.reason = 'existing_set';
  } else if (!process.env.NOTION_ASSIGNMENTS_DATABASE_ID || !process.env.NOTION_TOKEN) {
    notion.reason = 'not_configured';
  } else {
    notion.attempted = true;
    try {
      await addToAssignmentsDatabase(data, fullLink, { track, order });
      notion.ok = true;
    } catch (err) {
      // A Notion failure must never lose the set — it's already committed.
      notion.ok = false;
      notion.error = err.message;
    }
  }

  res.status(200).json({
    ok: true,
    path: `/vocab-sets/${cleanSlug}.json`,
    trainerLink,
    notion
  });
}

// Grammar tests are filed in Assignments as "<topic> · test", so they cannot be mistaken
// for a Twee set or word set with the same topic (To send / Sent to pick sets by title).
function testRowTitle(topic) {
  const t = String(topic || '').trim();
  if (!t) return '';
  return /[·\-–]\s*test$/i.test(t) ? t : t + ' · test';
}

async function addToAssignmentsDatabase(data, fullLink, delivery = {}) {
  const dbId = process.env.NOTION_ASSIGNMENTS_DATABASE_ID;

  // Anna wants every vocab practice assignment marked "short", regardless
  // of word count — this tool's exercises are quick regardless of set size.
  const timeRequired = 'short';

  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD

  // Email delivery: optional Track (relation) and Order. Order defaults to "end of the track".
  let trackProps = {};
  if (delivery.track) {
    let order = Number(delivery.order);
    if (delivery.order === undefined || delivery.order === null || delivery.order === '' || Number.isNaN(order)) {
      order = await require('../set-delivery/notion').nextOrder(delivery.track);
    }
    trackProps = { 'Track': { relation: [{ id: delivery.track }] }, 'Order': { number: order } };
  }
  const isTextSet = data.kind === 'textSet';
  const isGrammarTest = data.kind === 'grammarTest';
  const isStoryGame = data.kind === 'storyGame';
  // Practice words made from a story game are a normal vocab set, but marked so they can be told apart in Notion.
  const isGameWords = !!data.fromGame && !isStoryGame;

  const response = await fetch('https://api.notion.com/v1/pages', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      parent: { database_id: dbId },
      properties: {
        'Assignment Title': { title: [{ text: { content: (isGrammarTest ? testRowTitle(data.topic) : data.topic) || 'Untitled set' } }] },
        'Format': { select: { name: 'Individual' } },
        'Platform': { select: { name: 'practice' } },
        'Skill': { multi_select: isGrammarTest ? [{ name: 'grammar' }] : (isTextSet || isStoryGame) ? [{ name: 'reading' }, { name: 'vocabulary' }] : [{ name: 'vocabulary' }] },
        'Type': { multi_select: isStoryGame
          ? [{ name: 'story game' }]
          : [{ name: isGrammarTest ? 'test' : isTextSet ? 'text set' : 'vocpractice' }, ...(isGameWords ? [{ name: 'game words' }] : [])] },
        'Level': { multi_select: [{ name: data.level || 'A1' }] },
        'Time required': { multi_select: [{ name: timeRequired }] },
        'URL': { url: fullLink },
        'created': { date: { start: today } },
        ...trackProps,
        // Area is only filled for text sets; Notion creates a new option
        // automatically the first time a new area name is used.
        ...(isTextSet && data.area ? { 'Area': { multi_select: [{ name: String(data.area).slice(0, 100) }] } } : {}),
        // Grammar tests: the grammar point goes into the Grammar text property.
        ...(isGrammarTest ? { 'Grammar': { rich_text: [{ text: { content: String(data.topic || '').slice(0, 200) } }] } } : {})
      }
    })
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Notion error ${response.status}: ${errText}`);
  }
}

// Downloads an image and returns it as a permanent base64 data URL.
// Returns null on any failure so callers can degrade gracefully (same
// behaviour as an item having no image at all).
async function fetchAndEmbedImage(url) {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const contentType = response.headers.get('content-type') || 'image/jpeg';
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > 600000) return null; // sanity cap (~600KB) so sets don't bloat
    return `data:${contentType};base64,${buffer.toString('base64')}`;
  } catch (err) {
    return null;
  }
}

// Lists every saved set's slug, so a repair pass can process all of them
// without the caller needing to know the filenames in advance.
async function listSets(req, res) {
  const token = process.env.GITHUB_TOKEN;
  const apiUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/vocab-sets`;
  const response = await fetch(apiUrl, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (!response.ok) {
    res.status(502).json({ error: `Could not list sets: ${response.status}` });
    return;
  }
  const files = await response.json();
  const slugs = files
    .filter(f => f.name.endsWith('.json'))
    .map(f => f.name.replace(/\.json$/, ''));
  res.status(200).json({ slugs });
}

// Emergency repair: Pixabay's image URLs are not permanently stable, so any
// set saved before this was fixed may have dead image links. This re-fetches
// (or re-searches and re-fetches) each image and embeds it as permanent
// base64 data, then commits the repaired set back to the repo.
async function repairImages(req, res) {
  const { slug } = req.body;
  if (!slug) {
    res.status(400).json({ error: 'Missing slug' });
    return;
  }
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    res.status(500).json({ error: 'GITHUB_TOKEN is not set' });
    return;
  }
  const pixabayKey = process.env.PIXABAY_API_KEY;

  const path = `vocab-sets/${slug}.json`;
  const apiUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${path}`;
  const existing = await fetch(apiUrl, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' }
  });
  if (!existing.ok) {
    res.status(404).json({ error: `Set not found: ${slug}` });
    return;
  }
  const existingData = await existing.json();
  const sha = existingData.sha;
  const data = JSON.parse(Buffer.from(existingData.content, 'base64').toString('utf-8'));

  const results = [];
  let changed = false;

  await Promise.all((data.items || []).map(async (item) => {
    if (!item.image || item.image.startsWith('data:')) {
      return; // no image, or already permanently embedded — nothing to do
    }
    changed = true;
    // Try the URL exactly as stored first — it may still work.
    let embedded = await fetchAndEmbedImage(item.image);

    // If that failed, re-search Pixabay using whatever the item remembers
    // about how it was found, and try the freshest top result instead.
    if (!embedded && pixabayKey) {
      const query = item.imageQuery || item.imageHint || item.text;
      const imageType = item.type === 'phrase' ? 'photo' : 'vector';
      try {
        let searchRes = await fetch(`https://pixabay.com/api/?key=${pixabayKey}&q=${encodeURIComponent(query)}&image_type=${imageType}&orientation=horizontal&per_page=3&safesearch=true`);
        let searchData = await searchRes.json();
        let hit = (searchData.hits || [])[0];
        if (!hit && imageType === 'vector') {
          searchRes = await fetch(`https://pixabay.com/api/?key=${pixabayKey}&q=${encodeURIComponent(query)}&image_type=photo&orientation=horizontal&per_page=3&safesearch=true`);
          searchData = await searchRes.json();
          hit = (searchData.hits || [])[0];
        }
        if (hit) embedded = await fetchAndEmbedImage(hit.webformatURL);
      } catch (err) { /* leave embedded as null */ }
    }

    if (embedded) {
      item.image = embedded;
      results.push({ text: item.text, status: 'fixed' });
    } else {
      item.image = null;
      results.push({ text: item.text, status: 'could not recover — image removed' });
    }
  }));

  if (!changed) {
    res.status(200).json({ ok: true, slug, skipped: true, results: [] });
    return;
  }

  const newContent = Buffer.from(JSON.stringify(data, null, 2)).toString('base64');
  const commitResponse = await fetch(apiUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ message: `Repair images: ${slug}`, content: newContent, sha })
  });
  if (!commitResponse.ok) {
    const errText = await commitResponse.text();
    res.status(502).json({ error: `GitHub error ${commitResponse.status}: ${errText}` });
    return;
  }

  res.status(200).json({ ok: true, slug, results });
}

module.exports = { saveSet, testRowTitle, addToAssignmentsDatabase, fetchAndEmbedImage, listSets, repairImages };
