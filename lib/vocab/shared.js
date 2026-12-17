// Helpers used by several vocab actions: Claude calls, JSON extraction, site constants.
// Moved here from api/vocab.js unchanged; api/vocab.js only routes actions.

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

const OWNER = 'hellouspenskaya-coder';
const REPO = 'speaking-practice';
const SITE_ORIGIN = 'https://speaking-practice-ruby.vercel.app';


// ---------- shared helpers ----------

async function callHaiku(prompt, maxTokens) {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: maxTokens || 2000,
      messages: [{ role: 'user', content: prompt }]
    })
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Anthropic error ${response.status}: ${errText}`);
  }

  const data = await response.json();
  return (data.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

function extractJsonObject(raw) {
  let cleaned = String(raw || '').trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/, '')
    .replace(/```\s*$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Could not find a JSON object in the model output');
  return JSON.parse(cleaned.slice(start, end + 1));
}

function wordCount(s) {
  return (String(s).match(/\S+/g) || []).length;
}

// ---------- adaptation of an excerpt to a level ----------

async function callSonnet(prompt, maxTokens) {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: maxTokens || 1200,
      messages: [{ role: 'user', content: prompt }]
    })
  });
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Anthropic error ${response.status}: ${errText}`);
  }
  const data = await response.json();
  return (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

module.exports = { callHaiku, extractJsonObject, wordCount, callSonnet, OWNER, REPO, SITE_ORIGIN };
