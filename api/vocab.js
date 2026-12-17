// All vocabulary-trainer backend actions live in this ONE serverless
// function, because Vercel's Hobby plan allows a maximum of 12 of them
// and this project was already close to that ceiling. Adding a new
// capability here costs nothing; adding a new api/*.js file may break
// the whole deployment.
//
// POST /api/vocab  with { action: "...", ...params }
//   action: "content"   -> Haiku writes definitions/examples/distractors
//   action: "antonyms"  -> Haiku finds opposite pairs within the set
//   action: "audio"     -> Groq Orpheus speaks a sentence
//   action: "images"    -> Pexels returns candidate pictures
//   action: "save"      -> commits the finished set to vocab-sets/*.json
//   action: "textAreas"  -> Area options from the Notion Assignments database
//   action: "textSearch" -> Sonnet + web search finds open-access (CC BY) articles
//   action: "textFetch"  -> reads one article page, returns verbatim excerpt candidates
//   action: "textBuild"  -> Haiku makes highlighted words + reading-skill taps for an excerpt
//   action: "textAdapt"  -> Sonnet rewrites an excerpt for a lower level (teacher reviews it)
//   action: "storyBuild" -> Haiku writes a short gap-fill story from the words of any set
//   action: "imageData" -> downloads one Pixabay picture so the builder can shrink it in the browser before saving
//   action: "testBuild"  -> Sonnet drafts a grammar test (4 parts + teacher's key) from pasted text or a topic
//                           (a grammar test is saved with action "save", kind "grammarTest", and opens in grammar-test.html)
//   (a story game is saved with action "save", kind "storyGame", and opens in story-game.html?set=<slug>;
//    its practice words are a normal vocab set that carries fromGame: "<game slug>")

// The code of each action lives in lib/vocab/ (shared, words, sets, tracks, texts, story, tests);
// this file only routes the action to it.
const { findAntonyms, generateAudio, generateContent, generateGaps, generateQa, imageData, searchImages } = require('../lib/vocab/words');
const { listSets, repairImages, saveSet } = require('../lib/vocab/sets');
const { createTrackAction, listTracksAction, trackSetsAction } = require('../lib/vocab/tracks');
const { pdfFetch, textAdapt, textAreas, textBuild, textFetch, textMoreWords, textOcr, textSearch } = require('../lib/vocab/texts');
const { storyBuild } = require('../lib/vocab/story');
const { testBuild } = require('../lib/vocab/tests');


module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Use POST' });
    return;
  }

  const { action } = req.body || {};

  try {
    if (action === 'content') return await generateContent(req, res);
    if (action === 'antonyms') return await findAntonyms(req, res);
    if (action === 'gaps') return await generateGaps(req, res);
    if (action === 'qa') return await generateQa(req, res);
    if (action === 'audio') return await generateAudio(req, res);
    if (action === 'images') return await searchImages(req, res);
    if (action === 'save') return await saveSet(req, res);
    if (action === 'listSets') return await listSets(req, res);
    if (action === 'repairImages') return await repairImages(req, res);
    if (action === 'textAreas') return await textAreas(req, res);
    if (action === 'tracks') return await listTracksAction(req, res);
    if (action === 'createTrack') return await createTrackAction(req, res);
    if (action === 'trackSets') return await trackSetsAction(req, res);
    if (action === 'textSearch') return await textSearch(req, res);
    if (action === 'textFetch') return await textFetch(req, res);
    if (action === 'pdfFetch') return await pdfFetch(req, res);
    if (action === 'textOcr') return await textOcr(req, res);
    if (action === 'textBuild') return await textBuild(req, res);
    if (action === 'textAdapt') return await textAdapt(req, res);
    if (action === 'textMoreWords') return await textMoreWords(req, res);
    if (action === 'storyBuild') return await storyBuild(req, res);
    if (action === 'testBuild') return await testBuild(req, res);
    if (action === 'imageData') return await imageData(req, res);
    res.status(400).json({ error: `Unknown action: ${action}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
module.exports.config = { maxDuration: 60 };
