// "Complete the story" for any word set, and story-game validation.
// Moved here from api/vocab.js unchanged; api/vocab.js only routes actions.

const { callHaiku, extractJsonObject, wordCount } = require('./shared');


// ---------- optional "Complete the story" for any word set ----------

async function storyBuild(req, res) {
  const { words, level, topic } = req.body || {};
  const list = (Array.isArray(words) ? words : [])
    .map((w) => ({ text: String((w && w.text) || '').trim(), type: (w && w.type) || 'word', definition: String((w && w.definition) || '').trim() }))
    .filter((w) => w.text);
  if (list.length < 4) {
    res.status(400).json({ error: 'Add at least 4 words to the set first.' });
    return;
  }
  const lvl = level || 'B1';
  const given = list.slice(0, 40).map((w) => '- ' + w.text + (w.definition ? ' (' + w.definition + ')' : '')).join('\n');
  const prompt = `Write ONE short story for adult English learners at level ${lvl}. Topic of the word set: ${topic || 'general'}.

WORD LIST:
${given}

Rules:
- 60 to 110 words, simple and clear, a little story with a beginning and an end (a person, a problem, what happens). Natural and neutral, suitable for adults.
- Use between 5 and 8 words from the list. Put each used word in double asterisks, written the way it appears in YOUR sentence, then a vertical bar, then the word exactly as it is written in the list. The word may change its form to fit the sentence (plural, past tense, -ing, -s), but it must be the same word. Examples: "She wanted to **cook|cook** dinner." "He **lingered|linger** at the door." "There were many **deviations|deviation** from the plan."
- Use each marked word only once. Do not use the other list words unmarked.
- The context must make each missing word easy to guess, and different marked words must not fit the same gap.
- Plain text only. No other markdown, no title inside the text.

Reply with STRICT JSON only: {"text":"the story with **form|listword** marked words"}`;

  const allowed = new Set(list.map((w) => w.text.toLowerCase()));
  // the model may write the singular of a plural list word (deviation for deviations): accept a close match
  const inList = (w) => allowed.has(w) || [...allowed].some((a) => a.length >= 4 && w.length >= 4 && (a.startsWith(w) || w.startsWith(a)));
  let text = '';
  let marked = [];
  let lastError = 'The story did not come out right (gaps or length). Try again.';
  // Up to 3 tries: the model sometimes misses a rule (too short, a word marked twice, a word not from the list).
  for (let attempt = 0; attempt < 3; attempt++) {
    let out;
    try {
      out = extractJsonObject(await callHaiku(prompt + (attempt ? '\nIMPORTANT: the previous try broke a rule. Mark 5 to 8 DIFFERENT list words, each exactly once, as **form|listword**, and write 60 to 110 words.' : ''), 1200));
    } catch (err) {
      lastError = 'Could not write the story: ' + err.message;
      continue;
    }
    const raw = String(out.text || '').replace(/[ \t]+/g, ' ').trim();
    const bases = [];
    // **form|listword** -> **form**; the list word is only used to check the choice of word.
    const cleaned = raw.replace(/\*\*(.+?)\*\*/g, (m, inner) => {
      const parts = inner.split('|');
      const form = parts[0].trim();
      const base = (parts[1] || parts[0]).trim().toLowerCase();
      bases.push(base);
      return '**' + form + '**';
    });
    const wc = wordCount(cleaned);
    const unique = new Set(bases);
    if (bases.length < 4 || unique.size !== bases.length || bases.some((w) => !inList(w)) || wc < 40 || wc > 150) {
      lastError = 'The story did not come out right (gaps or length). Try again.';
      continue;
    }
    text = cleaned;
    marked = bases;
    break;
  }
  if (!text) {
    res.status(502).json({ error: lastError });
    return;
  }
  res.status(200).json({ text, gaps: marked.length });
}

// =====================================================================
// STORY GAMES (saved with action "save", kind "storyGame"; played in story-game.html)
// The file holds the compiled Ink story (a JSON string), the scenes, and the words shown as hints.
function validateStoryGame(d) {
  if (!d || d.kind !== 'storyGame') return 'Not a story game.';
  if (typeof d.story !== 'string' || !d.story.trim()) return 'The game has no story.';
  try { JSON.parse(d.story); } catch (e) { return 'The story is not valid Ink JSON.'; }
  if (!Array.isArray(d.scenes) || !d.scenes.length) return 'The game has no scenes.';
  if (!Array.isArray(d.words) || d.words.some(w => !w || !w.text || !w.definition)) return 'Every word needs text and a definition.';
  if (!d.title) return 'The game needs a title.';
  return null;
}

module.exports = { storyBuild, validateStoryGame };
