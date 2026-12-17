// Word sets: definitions and examples, context sentences, Q&A, antonyms, audio, pictures.
// Moved here from api/vocab.js unchanged; api/vocab.js only routes actions.

const { callHaiku } = require('./shared');


function extractJsonArray(raw) {
  let cleaned = raw.trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/, '')
    .replace(/```\s*$/, '');
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start === -1 || end === -1) throw new Error('Could not find JSON array in model output');
  return JSON.parse(cleaned.slice(start, end + 1));
}

// ---------- actions ----------

async function generateContent(req, res) {
  const { items, level } = req.body;
  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: 'items must be a non-empty array' });
    return;
  }
  const cefr = level || 'A1';

  // Chunk large word lists so each individual Haiku call stays small and
  // reliable. A single big request (e.g. 19 words with full B1+ fields)
  // can get truncated mid-response, producing invalid JSON — chunking keeps
  // this safe no matter how large the set grows.
  const CHUNK_SIZE = 6;
  const chunks = [];
  for (let i = 0; i < items.length; i += CHUNK_SIZE) chunks.push(items.slice(i, i + CHUNK_SIZE));

  try {
    const results = await Promise.all(chunks.map(chunk => generateContentChunk(chunk, cefr)));
    res.status(200).json({ items: results.flat() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function generateContentChunk(items, cefr) {
  const isHigherLevel = ['B1', 'B2', 'C1'].includes(cefr);

  const levelGuidance = {
    A1: 'Definitions must be extremely simple (max 8 words), using only the most common everyday words. Example sentences: 3-6 words, simple present tense only.',
    A2: 'Definitions simple and short (max 10 words), everyday vocabulary. Example sentences: 4-8 words, simple tenses (present, past simple, going to).',
    B1: 'Definitions can use everyday natural English, phrased as one full sentence. Example sentences should sound natural, using a range of common tenses and structures a B1 learner is expected to know.',
    B2: 'Definitions in natural, idiomatic English — do not oversimplify, but keep it to one sentence. Example sentences should reflect realistic, everyday use, including more complex clauses where natural.',
    C1: 'Definitions in full natural English, as a good monolingual dictionary\'s single-sentence definition would phrase it — no artificial simplification, but still one sentence. Example sentences should reflect authentic, sophisticated usage, including nuance, register, and collocation.'
  }[cefr] || '';

  const higherLevelFields = `
- "requiresPreposition": true only if this item is a SINGLE VERB (not a phrase) commonly used with ONE specific dependent preposition that learners at this level typically get wrong (e.g. "interested" → "in", "depend" → "on", "arrive" → "at"). Always false for multi-word items that already include their own particle or preposition (e.g. "look after", "give up", "live in a house") — the particle is already visible in the item itself, so this exercise would be redundant.
- "correctPreposition": ONLY if requiresPreposition is true — the single correct preposition, lowercase, one word.
- "prepositionSentence": ONLY if requiresPreposition is true — a natural sentence containing the item, with the preposition replaced by exactly "___" (three underscores). Example for "interested": "She is interested ___ music."
- "wordFamily": an array of 2-4 objects {"form": "...", "pos": "noun|verb|adjective|adverb"} covering the different word-class forms of this item's root (e.g. for "success": success/noun, successful/adjective, successfully/adverb). Only include this if the item genuinely has 2+ distinct common forms; omit entirely otherwise.
- "wordFormationSentence": ONLY if "wordFamily" is included — one natural sentence with a blank (exactly "___") where ONE specific form from wordFamily correctly fits GRAMMATICALLY EXACTLY AS WRITTEN, with no further inflection needed (no added -ed, -s, -ing, etc.). If natural grammar would require inflecting a form (e.g. "succeeded" instead of "succeed"), either add that exact inflected string as its own entry in wordFamily, or rewrite the sentence so the blank needs a form already listed. Double-check before answering: reread the completed sentence with your chosen form substituted in and confirm it is grammatically correct with zero changes to that form.
- "wordFormationAnswer": ONLY if "wordFamily" is included — copy the correct form EXACTLY, character for character, from one of the "form" fields in wordFamily. It must be an exact string match to a wordFamily entry — never a modified, inflected, or conjugated version of one.
- "isCollocation": true only if the item is a fixed collocation with ONE word that learners commonly get wrong by substituting a similar-meaning word (e.g. "make a decision" — learners often wrongly say "do a decision"; "do homework" — learners often wrongly say "make homework"; "take a photo", "have a shower"). false for ordinary free phrases with no well-known confusable substitute.
- "collocationSentence": ONLY if isCollocation is true — a natural sentence containing the full collocation, with ONLY the one confusable word replaced by exactly "___". Example for "make a decision": "It's time to ___ a decision."
- "collocationAnswer": ONLY if isCollocation is true — the single correct word that fills the blank (e.g. "make").
- "collocationDistractors": ONLY if isCollocation is true — an array of exactly 3 other real English words that a learner might plausibly (but wrongly) substitute in that exact blank (e.g. for "make a decision": ["do","take","have"]). Never repeat collocationAnswer.
- "verbSentence": ONLY if isVerb is true — a natural sentence with a blank (exactly "___") that requires ONE specific form of this verb (base, past simple, or past participle — your choice, pick whichever makes the clearest test).
- "verbAnswer": ONLY if isVerb is true — the exact correct form (base form, pastSimple, or pastParticiple as generated above) that fills the blank in verbSentence.`;

  const prompt = `You are creating vocabulary trainer content for ${cefr}-level English learners.

${cefr === 'A1' || cefr === 'A2' ? 'These learners cannot yet build sentences on their own — everything must stay within their level.' : 'These learners can already build sentences and are working on precision, naturalness, and range.'}

Level-specific guidance: ${levelGuidance}

For each item below, decide if it is a single "word" or a multi-word "phrase" (e.g. "live in a house", "as far as I understand"), then produce:
- "definition": a ${cefr}-appropriate definition, per the guidance above. ALWAYS exactly ONE sentence, no matter the level — never a second explanatory clause, never a semicolon-joined addition, never a "used when..." follow-up sentence. If the concept needs more nuance, express it more precisely within that single sentence rather than adding a second one.
- "example": one example sentence, per the guidance above, that contains the item naturally
- "phonetic": IPA transcription (words only; omit for phrases)
- "chunks": for "phrase" items only - the phrase split into its individual words in correct order, as an array of strings. Keep contractions as ONE single token exactly as written — never expand them (e.g. "I don't know" → ["I","don't","know"], NOT ["I","do","not","know"]; "I'm ready" → ["I'm","ready"], not ["I","am","ready"]). The learner needs the natural contracted form, not an expanded rewrite. Always capitalize the first-person pronoun "I" (and contractions starting with it, like "I'm", "I've", "I'd") — never output a lowercase "i". Omit for words.
- "illustrable": true or false. true only if the item names a concrete, physical, drawable thing or action (e.g. "laptop", "run", "umbrella"). false for abstract concepts, feelings, discourse markers, evaluative words, or anything a picture could not unambiguously convey (e.g. "guilty", "as far as I understand", "responsible", "rush hour" as a concept rather than a scene). When in doubt, prefer false — a wrong or misleading picture is worse than no picture.
- "imageHint": ONLY if "illustrable" is true — exactly 2-3 keywords (no commas, no phrases) for finding a clear isolated illustration on a stock image site. For ambiguous words add a disambiguating keyword (e.g. "key" → "door key", "tablet" → "tablet ipad", "glasses" → "glasses eyewear"). Omit this field entirely if "illustrable" is false.
- "isVerb": true only if the item is a single verb in its base form (e.g. "go", "eat", "buy"). false for everything else, including phrases containing a verb. This applies at every level, not just higher ones — beginners need this just as much for rote memorisation of irregular forms.
- "pastSimple": ONLY if isVerb is true — the past simple form (e.g. "went", "ate", "bought" — irregular verbs matter most here, but regular verbs are fine too).
- "pastParticiple": ONLY if isVerb is true — the past participle form (e.g. "gone", "eaten", "bought").
${isHigherLevel ? higherLevelFields : ''}

Items: ${JSON.stringify(items)}

IMPORTANT: keep all string values valid JSON — escape any double quotes or apostrophes-as-quotes inside sentences (prefer avoiding quotation marks inside example/sentence fields entirely).

Respond with ONLY a JSON array, one object per item, in the same order as the input, in this exact shape:
${isHigherLevel
  ? '[{"text":"...","type":"word|phrase","definition":"...","example":"...","phonetic":"...","chunks":["...","..."],"illustrable":true,"imageHint":"...","isVerb":false,"pastSimple":"...","pastParticiple":"...","requiresPreposition":false,"correctPreposition":"...","prepositionSentence":"...","wordFamily":[{"form":"...","pos":"..."}],"wordFormationSentence":"...","wordFormationAnswer":"...","isCollocation":false,"collocationSentence":"...","collocationAnswer":"...","collocationDistractors":["...","...","..."],"verbSentence":"...","verbAnswer":"..."}]'
  : '[{"text":"...","type":"word|phrase","definition":"...","example":"...","phonetic":"...","chunks":["...","..."],"illustrable":true,"imageHint":"...","isVerb":false,"pastSimple":"...","pastParticiple":"..."}]'}
No preamble, no markdown fences, no explanation - JSON only.`;

  const text = await callHaiku(prompt, 3000);
  return extractJsonArray(text);
}

// ---------- "Choose the word in context" sentences ----------
// Optional mode. For every word the model writes one sentence in which the word (in whatever
// form fits: dog -> dogs, write -> wrote) is the only sensible choice among the set's words.
// Step 1 writes the sentences; step 2 checks, for every sentence, which OTHER forms from the
// set would also fit. Those "rivals" are saved with the item and never offered as wrong options.
function escapeRegExpGap(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

async function generateGaps(req, res) {
  const { items, level, known } = req.body;
  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: 'Nothing to write' });
    return;
  }
  const cefr = level || 'A1';
  // items: words that still need a sentence. known: forms of words that already have one (they
  // stay in the list of options the new sentences are checked against, but are not rewritten).
  const knownForms = (Array.isArray(known) ? known : []).map((k) => String(k || '').trim()).filter(Boolean);
  const words = items.map((i) => ({ id: String(i.id), text: String(i.text || '').trim(), type: i.type }));
  try {
    const CHUNK = 10;
    const chunks = [];
    for (let i = 0; i < words.length; i += CHUNK) chunks.push(words.slice(i, i + CHUNK));
    const all = words.map((w) => w.text).concat(knownForms);
    const written = (await Promise.all(chunks.map(async (chunk) => {
      const prompt = `You are writing gap-fill sentences for ${cefr}-level English learners (use only vocabulary and grammar they know).
Learners will see the sentence with ONE blank and must pick the missing word from a list made of the other words of the same set. The set: ${JSON.stringify(all)}.

For each word below write ONE natural sentence that contains it. Rules:
- The word may change form to fit the sentence (plural, -ing, past simple, past participle, third person -s, be -> is/was), or stay as it is. "form" is the exact characters used in the sentence, copied from it. Examples: target "be obsessed with", sentence "My brother is obsessed with football." -> form "is obsessed with"; target "eavesdrop", sentence "She eavesdropped on our talk." -> form "eavesdropped".
- Make the sentence so clear that this word is the ONLY one of the set that fits the blank, both in meaning and in grammar. Give strong context clues; do not use vague sentences like "I like ___".
- Do NOT put any other word of the set in the sentence.
- The form must appear exactly once in the sentence, and be a whole word (or whole phrase for phrases).
- No quotation marks inside the sentence.

Words: ${JSON.stringify(chunk.map((w) => ({ id: w.id, text: w.text, type: w.type })))}

Respond with ONLY a JSON array, one object per word: [{"id":"(copy the id)","text":"(the word)","sentence":"...","form":"..."}] - no preamble, no markdown.`;
      return extractJsonArray(await callHaiku(prompt, 3000));
    }))).flat();

    const byId = new Map(words.map((w) => [w.id, w]));
    const byText = new Map(words.map((w) => [w.text.toLowerCase(), w]));
    const good = [];
    const dropped = [];
    const countForm = (sentence, form) =>
      (sentence.match(new RegExp('(?<![A-Za-z])' + escapeRegExpGap(form) + '(?![A-Za-z])', 'gi')) || []).length;
    const unmatched = [];
    written.forEach((w) => {
      if (!w) return;
      // The model sometimes echoes the word instead of the id; accept either.
      const src = byId.get(String(w.id)) || byText.get(String(w.text || w.word || '').toLowerCase());
      if (!src) { dropped.push('unknown id'); return; }
      const sentence = String(w.sentence || '').trim();
      const form = String(w.form || '').trim();
      if (!sentence) { dropped.push(src.text + ': empty'); return; }
      if (form && countForm(sentence, form) === 1) {
        if (!good.some((g) => g.id === src.id)) good.push({ id: src.id, sentence, form });
      } else {
        // Typical case: the sentence uses "is obsessed with" / "eavesdropped" but "form" holds the base word.
        unmatched.push({ src, sentence, gave: form });
      }
    });
    // Repair pass: ask the model to copy the exact words out of its own sentence.
    if (unmatched.length) {
      try {
        const fixPrompt = `For each item, the sentence contains the target word or phrase, possibly in a changed form (for example "be obsessed with" appears as "is obsessed with", "eavesdrop" as "eavesdropped", "moral judgment" as "moral judgments").
Copy, character for character, the part of the sentence that fills the place of the target - the target in the form used there. It must be a contiguous piece of the sentence. If the target is not in the sentence at all, return an empty string.

Items: ${JSON.stringify(unmatched.map((u) => ({ id: u.src.id, target: u.src.text, sentence: u.sentence })))}

Respond with ONLY a JSON array: [{"id":"...","form":"..."}] - no preamble, no markdown.`;
        const fixed = extractJsonArray(await callHaiku(fixPrompt, 2000));
        unmatched.forEach((u) => {
          const f = fixed.find((x) => x && String(x.id) === u.src.id);
          const form = f ? String(f.form || '').trim() : '';
          if (form && countForm(u.sentence, form) === 1) {
            if (!good.some((g) => g.id === u.src.id)) good.push({ id: u.src.id, sentence: u.sentence, form });
          } else {
            dropped.push(u.src.text + ': "' + (form || u.gave) + '" not found once in "' + u.sentence.slice(0, 60) + '"');
          }
        });
      } catch (e) {
        unmatched.forEach((u) => dropped.push(u.src.text + ': repair failed'));
      }
    }
    const stats = { asked: words.length, written: written.length, valid: good.length, checked: 0, dropped: dropped.slice(0, 8) };
    if (!good.length) {
      res.status(200).json({ gaps: [], stats });
      return;
    }

    // Step 2: which other forms would also fit? (one retry if the reply is unusable)
    const forms = good.map((g) => g.form).concat(knownForms);
    const blank = (g) => g.sentence.replace(new RegExp('(?<![A-Za-z])' + escapeRegExpGap(g.form) + '(?![A-Za-z])', 'i'), '___');
    const checkPrompt = `Here are gap-fill sentences. Each has one blank (___). The options are this list of words/forms: ${JSON.stringify(forms)}.
For EACH sentence, list every option from the list, other than the intended answer, that would ALSO make a grammatically correct and sensible sentence in the blank. Be strict about meaning but think about real learners: if a reasonable person could accept it, list it. If no other option fits, return an empty list.

Sentences:
${good.map((g) => JSON.stringify({ id: g.id, answer: g.form, sentence: blank(g) })).join('\n')}

Respond with ONLY a JSON array with one object per sentence: [{"id":"...","answer":"...","rivals":["...","..."]}] - no preamble, no markdown.`;
    let checks = [];
    for (let attempt = 0; attempt < 2 && !checks.length; attempt++) {
      try { checks = extractJsonArray(await callHaiku(checkPrompt, 3000)); } catch (e) { checks = []; }
    }
    const rivalsFor = (g) => {
      const c = checks.find((x) => x && (String(x.id) === g.id || String(x.answer || '').toLowerCase() === g.form.toLowerCase()));
      if (!c || !Array.isArray(c.rivals)) return null;
      return c.rivals.map((r) => String(r)).filter((r) => forms.some((f) => f.toLowerCase() === r.toLowerCase()) && r.toLowerCase() !== g.form.toLowerCase());
    };
    const gaps = [];
    good.forEach((g) => {
      const rivals = rivalsFor(g);
      // Without the check we cannot promise that only one word fits, so the sentence is not used.
      if (rivals === null) return;
      gaps.push({ id: g.id, gapSentence: g.sentence, gapForm: g.form, gapRivals: rivals });
    });
    stats.checked = gaps.length;
    
    res.status(200).json({ gaps, stats });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ---------- "Question -> choose the answer" ----------
// For items that are questions (or prompts that need a reply): one correct short reply and two wrong
// replies, then a second call that removes any wrong reply that would also be acceptable.
async function generateQa(req, res) {
  const { items, level } = req.body;
  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: 'Nothing to write' });
    return;
  }
  const cefr = level || 'A1';
  const list = items.map((i) => ({ id: String(i.id), text: String(i.text || '').trim() })).filter((i) => i.text);
  try {
    const prompt = `You are writing replies for a "choose the answer" exercise for ${cefr}-level English learners (use only vocabulary and grammar they know).
Below are phrases. Decide for each one whether it is a QUESTION or a request that a person answers with a short reply (for example "Any liquids in your bag?", "What is the purpose of your visit?", "Could you open your suitcase?"). If it is not (a statement, a single word, a label), skip it.
For each question write:
- "qaAnswer": ONE natural, short, correct reply (max 8 words) that a learner could really say.
- "qaWrong": exactly 2 replies that are clearly WRONG for this question: they answer a different question or do not make sense here, but are still real English sentences. Neither may be an acceptable answer to the question, and both must be about the same length and style as the correct one.

Phrases: ${JSON.stringify(list)}

Respond with ONLY a JSON array: [{"id":"...","qaAnswer":"...","qaWrong":["...","..."]}] with entries only for the questions - no preamble, no markdown.`;
    const made = extractJsonArray(await callHaiku(prompt, 3000));
    const byId = new Map(list.map((i) => [i.id, i]));
    const good = [];
    made.forEach((m) => {
      if (!m || !byId.has(String(m.id))) return;
      const ans = String(m.qaAnswer || '').trim();
      const wrong = (Array.isArray(m.qaWrong) ? m.qaWrong : []).map((w) => String(w).trim()).filter((w) => w && w.toLowerCase() !== ans.toLowerCase());
      if (!ans || wrong.length < 1) return;
      good.push({ id: String(m.id), q: byId.get(String(m.id)).text, qaAnswer: ans, qaWrong: wrong.slice(0, 2) });
    });
    let qa = good;
    if (good.length) {
      const checkPrompt = `For each question below, three replies are given as "wrong". For EACH wrong reply decide whether it would ALSO be an acceptable, sensible answer to the question. Be strict: if a reasonable person could answer that way, it counts as acceptable.

Questions: ${good.map((g) => JSON.stringify({ id: g.id, question: g.q, wrong: g.qaWrong })).join('\n')}

Respond with ONLY a JSON array: [{"id":"...","acceptable":["...copy the wrong replies that would also be acceptable..."]}] - one entry per question, empty list if none - no preamble, no markdown.`;
      let checks = [];
      for (let attempt = 0; attempt < 2 && !checks.length; attempt++) {
        try { checks = extractJsonArray(await callHaiku(checkPrompt, 2000)); } catch (e) { checks = []; }
      }
      qa = [];
      good.forEach((g) => {
        const c = checks.find((x) => x && String(x.id) === g.id);
        // Without the check we cannot promise the wrong replies are really wrong, so the question is skipped.
        if (!c || !Array.isArray(c.acceptable)) return;
        const bad = new Set(c.acceptable.map((a) => String(a).toLowerCase()));
        const keep = g.qaWrong.filter((w) => !bad.has(w.toLowerCase()));
        qa.push({ id: g.id, qaAnswer: g.qaAnswer, qaWrong: keep });
      });
    }
    res.status(200).json({ qa, stats: { asked: list.length, questions: good.length, kept: qa.length } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function findAntonyms(req, res) {
  const { words } = req.body;
  if (!Array.isArray(words) || words.length < 2) {
    res.status(400).json({ error: 'words must be an array of at least 2 items' });
    return;
  }

  const prompt = `Here is a list of English vocabulary items: ${JSON.stringify(words)}

Find which of them are opposites (antonyms) of each other. Only pair items that are BOTH in the list above. Only include clear, everyday opposites that a beginner would recognise (like big/small, hot/cold, open/closed). Do not invent words that are not in the list. If there are no clear pairs, return an empty array.

Respond with ONLY a JSON array of pairs, no preamble, no markdown fences:
[["big","small"],["clean","dirty"]]`;

  const text = await callHaiku(prompt, 800);
  const pairs = extractJsonArray(text);

  // Safety net: drop anything referencing a word that isn't in the set.
  const lower = words.map((w) => String(w).toLowerCase());
  const valid = pairs.filter(
    (p) =>
      Array.isArray(p) &&
      p.length === 2 &&
      lower.includes(String(p[0]).toLowerCase()) &&
      lower.includes(String(p[1]).toLowerCase()) &&
      String(p[0]).toLowerCase() !== String(p[1]).toLowerCase()
  );

  res.status(200).json({ pairs: valid });
}

const VOICES = ['autumn', 'diana', 'hannah', 'austin', 'daniel', 'troy'];

async function generateAudio(req, res) {
  const { text, voice } = req.body;
  if (!text || typeof text !== 'string') {
    res.status(400).json({ error: 'Missing text' });
    return;
  }
  const chosenVoice = VOICES.includes(voice) ? voice : 'hannah';

  const response = await fetch('https://api.groq.com/openai/v1/audio/speech', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model: 'canopylabs/orpheus-v1-english',
      voice: chosenVoice,
      input: text,
      response_format: 'wav' // Orpheus returns WAV only
    })
  });

  if (!response.ok) {
    const errText = await response.text();
    res.status(502).json({ error: `Groq TTS error ${response.status}: ${errText}` });
    return;
  }

  const arrayBuffer = await response.arrayBuffer();
  const base64 = Buffer.from(arrayBuffer).toString('base64');
  res.status(200).json({ audio: `data:audio/wav;base64,${base64}` });
}

async function searchImages(req, res) {
  const rawQuery = (req.body.query || '').toString().trim();
  if (!rawQuery) {
    res.status(400).json({ error: 'Missing query' });
    return;
  }

  // Used to auto-append 3 keywords pulled out of the item's own AI-written
  // definition (hoping to disambiguate words like "key" → "door key").
  // In practice a one-sentence dictionary definition of a concrete noun
  // almost always contains its hypernym/category word — "shorts"/"skirt"/
  // "pyjamas" all defined themselves as "a piece of CLOTHING that COVERS/
  // WEARS the TOP/legs..." — and appending that pulled in generic shirts,
  // boots, and jackets for every single garment word, completely invisibly
  // to the teacher (the Image search box only ever showed the bare word).
  // Same failure mode as the topic-blending idea below, just one step
  // removed. Plain word only now; for the rare ambiguous word, the teacher
  // can type extra context into the Image search field herself.
  //
  // Tried blending the lesson topic into every single-word query (e.g.
  // "gate" + "Airport") too, hoping it would help disambiguate. It
  // backfired the same way — "balcony", "hall", "garden" all got swamped
  // by generic "house" results once the topic was added, since Pixabay
  // apparently has far more indexed matches for "house" than for a
  // specific room/feature.
  //
  // Used to prefix bare words with "single" (e.g. "single balcony") to
  // bias toward one object on a plain background rather than a group
  // photo. In practice "single" is a heavily overloaded word in stock
  // photo tagging (Single Sign-On, Single Page App, dating-site content)
  // and appears to have been dragging in unrelated tech/business results
  // for words that have no natural defense against that association.
  const query = rawQuery;

  const apiKey = process.env.PIXABAY_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: 'PIXABAY_API_KEY is not set in Vercel environment variables' });
    return;
  }

  // Always page 1 — Pixabay's own ranking puts its best matches there, and
  // for a word with only a handful of genuinely relevant images (most
  // concrete nouns), page 2+ is already past the good results and into
  // unrelated filler. We used to randomize page 1-3 so repeated clicks of
  // "Find images" would show something different, but that traded away
  // relevance for variety — for a thin-content word like "shorts" it meant
  // regularly skipping the few real matches entirely. Pulling a bigger pool
  // from page 1 and shuffling WHICH of those we show keeps every candidate
  // on-topic while still giving a different 12 each time.
  //
  // Vector illustrations are great for discrete objects (an apple, a key)
  // but a room or place ("kitchen", "classroom") doesn't reduce to one
  // clean icon — vector search still returns SOMETHING (a cutting board, a
  // random house icon), just not an actual kitchen, and since that's a
  // non-empty result the old "only fall back to photo if vector is
  // completely empty" logic never kicked in. Fetching both at once and
  // merging them means an object gets its clean vector options, a
  // room/place still gets real recognizable photos alongside whatever
  // vectors turned up, and either way there are more candidates to choose
  // from.
  const POOL_SIZE = 15;
  const [vectorRes, photoRes] = await Promise.all([
    fetch(`https://pixabay.com/api/?key=${apiKey}&q=${encodeURIComponent(query)}&image_type=vector&orientation=horizontal&per_page=${POOL_SIZE}&page=1&safesearch=true`),
    fetch(`https://pixabay.com/api/?key=${apiKey}&q=${encodeURIComponent(query)}&image_type=photo&orientation=horizontal&per_page=${POOL_SIZE}&page=1&safesearch=true`)
  ]);

  if (!vectorRes.ok && !photoRes.ok) {
    res.status(502).json({ error: `Pixabay error ${vectorRes.status}/${photoRes.status}` });
    return;
  }

  const vectorData = vectorRes.ok ? await vectorRes.json() : { hits: [] };
  const photoData = photoRes.ok ? await photoRes.json() : { hits: [] };
  const hits = [...(vectorData.hits || []), ...(photoData.hits || [])];

  // Fisher-Yates shuffle, then take 12 — same on-topic pool every time, a
  // different-looking set of candidates on each click.
  for (let i = hits.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [hits[i], hits[j]] = [hits[j], hits[i]];
  }
  const shown = hits.slice(0, 12);

  const images = shown.map(h => ({
    thumb: h.previewURL,
    full: h.webformatURL,
    alt: h.tags || query
  }));
  res.status(200).json({ images });
}

// ---------- one picture, for the builder to shrink before saving ----------
// Only Pixabay picture links are accepted (the builder only ever offers those),
// so this cannot be used to fetch anything else.
async function imageData(req, res) {
  const raw = String((req.body && req.body.url) || '');
  let u;
  try { u = new URL(raw); } catch (e) { u = null; }
  if (!u || u.protocol !== 'https:' || !(u.hostname === 'pixabay.com' || u.hostname.endsWith('.pixabay.com'))) {
    res.status(400).json({ error: 'Only Pixabay picture links are allowed.' });
    return;
  }
  const response = await fetch(u.toString());
  if (!response.ok) {
    res.status(502).json({ error: 'Could not download the picture (' + response.status + ').' });
    return;
  }
  const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(type)) {
    res.status(502).json({ error: 'The link is not a picture.' });
    return;
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 3000000) {
    res.status(502).json({ error: 'The picture is too large.' });
    return;
  }
  res.status(200).json({ dataUrl: `data:${type};base64,${buffer.toString('base64')}` });
}

module.exports = { extractJsonArray, generateContent, generateContentChunk, escapeRegExpGap, generateGaps, generateQa, findAntonyms, VOICES, generateAudio, searchImages, imageData };
