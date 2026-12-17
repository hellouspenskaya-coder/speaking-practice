// Text sets: article search, page and PDF reading, OCR, highlighted words, adaptation.
// Moved here from api/vocab.js unchanged; api/vocab.js only routes actions.

const { callHaiku, callSonnet, extractJsonObject, wordCount } = require('./shared');


// =====================================================================
// TEXT SETS: a short, real, openly licensed (CC BY) excerpt with
// highlighted words, plus a few tap questions about how academic text
// works (hedging, reference words, main idea).
//
// Design rule: the model NEVER writes the passage. It only points at
// sentences of a page this server fetched itself, and the server builds
// the passage from those sentences word for word. That removes invented
// quotes and silent rewrites, and keeps the CC BY licence honest.
// =====================================================================

const TEXT_UA = 'Mozilla/5.0 (compatible; EnglishHubTextSets/1.0)';

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^\[/.test(h) || h.includes(':')) return true;
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.)/.test(h)) return true;
  const m = h.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return false;
}

function decodeEntities(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '\u2013', mdash: '\u2014',
    rsquo: '\u2019', lsquo: '\u2018', ldquo: '\u201c', rdquo: '\u201d', hellip: '\u2026', shy: '' };
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return ' '; } })
    .replace(/&#(\d+);/g, (m, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch (e) { return ' '; } })
    .replace(/&([a-z]+);/gi, (m, n) => (n.toLowerCase() in named ? named[n.toLowerCase()] : m));
}

function metaAll(html, name) {
  const out = [];
  const re1 = new RegExp('<meta[^>]+(?:name|property)=["\']' + escapeRegExp(name) + '["\'][^>]*content=["\']([^"\']*)["\']', 'gi');
  const re2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:name|property)=["\']' + escapeRegExp(name) + '["\']', 'gi');
  let m;
  while ((m = re1.exec(html))) out.push(decodeEntities(m[1]).trim());
  while ((m = re2.exec(html))) out.push(decodeEntities(m[1]).trim());
  return out.filter(Boolean);
}

// Removes in-text citations such as (Bowlby, 1969), (Smith et al., 2015),
// (2019) and numbered ones like [12] or [3-5].
function stripCitations(text) {
  return String(text)
    .replace(/\s*\[\s*(?:\d+(?:\s*[-\u2013,;]\s*\d+)*)\s*\]/g, '')
    .replace(/\s*\(([^()]*)\)/g, (m, inner) => {
      const hasYear = /(?:19|20)\d{2}[a-z]?/.test(inner);
      if (!hasYear) return m;
      const onlyYear = /^\s*(?:19|20)\d{2}[a-z]?\s*$/.test(inner);
      const authorYear = /[A-Z][A-Za-z\-']+(?:\s+et al\.?|\s+(?:and|&)\s+[A-Z][A-Za-z\-']+)?,?\s+(?:19|20)\d{2}/.test(inner);
      return (onlyYear || authorYear) ? '' : m;
    })
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function splitSentences(text) {
  const guarded = String(text).replace(/\b(e\.g|i\.e|et al|vs|Fig|Figs|approx|cf|Dr|Mr|Mrs|Ms|Prof|No|U\.S|etc)\./g, (m) => m.replace(/\./g, '\u00a7'));
  return guarded
    .split(/(?<=[.!?])\s+(?=[A-Z\u201c"\u2018'(\[])/)
    .map((p) => p.replace(/\u00a7/g, '.').trim())
    .filter(Boolean);
}

async function fetchArticlePage(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let resp;
  try {
    resp = await fetch(url, {
      headers: { 'User-Agent': TEXT_UA, Accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal: ctrl.signal
    });
  } catch (err) {
    throw new Error('Could not open the page (' + (err.name === 'AbortError' ? 'timed out' : err.message) + ')');
  } finally {
    clearTimeout(timer);
  }
  if (!resp.ok) throw new Error('The page answered with status ' + resp.status);
  const ct = resp.headers.get('content-type') || '';
  if (!/html/i.test(ct)) throw new Error('This link is not a normal web page (a PDF, maybe)');
  let html = await resp.text();
  if (html.length > 3000000) html = html.slice(0, 3000000);

  // Licence: only a plain CC BY licence counts as OK.
  let license = 'unknown';
  let licenseOk = false;
  const lic = html.match(/creativecommons\.org\/licenses\/by\/(\d\.\d)/i);
  if (lic && !/creativecommons\.org\/licenses\/by-n[cd]/i.test(html)) {
    license = 'CC BY ' + lic[1];
    licenseOk = true;
  } else if (/creativecommons\.org\/licenses\/by-/i.test(html)) {
    const other = html.match(/creativecommons\.org\/licenses\/(by-[a-z-]+)\/(\d\.\d)/i);
    license = other ? ('CC ' + other[1].toUpperCase() + ' ' + other[2]) + ' (not plain CC BY)' : 'unknown';
  }

  const title = (metaAll(html, 'citation_title')[0] || metaAll(html, 'og:title')[0]
    || decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [, ''])[1]).trim() || 'Untitled article');
  const authorsAll = metaAll(html, 'citation_author');
  const authors = authorsAll.length > 3 ? authorsAll.slice(0, 3).join(', ') + ' et al.' : authorsAll.join(', ');
  const journal = metaAll(html, 'citation_journal_title')[0] || metaAll(html, 'og:site_name')[0] || '';

  const body = html
    .replace(/<(script|style|noscript|nav|header|footer|aside|figure|figcaption|table|form|button|svg)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<sup\b[\s\S]*?<\/sup>/gi, '');
  const paragraphs = [];
  const seen = new Set();
  const re = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let m;
  const BAD = /(\u00a9|copyright|creative commons|licensee|received:|accepted:|published:|correspondence|conflict of interest|funding|supplementary|data availability|author contributions|doi\.org|https?:\/\/|\bFigure\s*\d|\bFig\.\s*\d|\bTable\s*\d|participants were|were recruited|we recruited|our participants|this study|the present study|our study|\bp\s*[<=]\s*0?\.\d)/i;
  while ((m = re.exec(body)) && paragraphs.length < 60) {
    const raw = decodeEntities(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const clean = stripCitations(raw);
    const wc = wordCount(clean);
    if (wc < 40 || wc > 260) continue;
    if (!/[.?!]["\u201d)]?$/.test(clean)) continue;
    if (BAD.test(clean)) continue;
    const digitTokens = (clean.match(/\S*\d\S*/g) || []).length;
    if (digitTokens / wc > 0.06) continue;
    const sentences = splitSentences(clean);
    if (sentences.length < 2) continue;
    const key = clean.slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    paragraphs.push({ sentences, words: wc });
  }
  return { title, authors, journal, license, licenseOk, paragraphs };
}

async function textAreas(req, res) {
  const fallback = ['psychology', 'culture', 'management', 'exam practice'];
  try {
    if (!process.env.NOTION_TOKEN || !process.env.NOTION_ASSIGNMENTS_DATABASE_ID) {
      res.status(200).json({ areas: fallback, source: 'default' });
      return;
    }
    const r = await fetch('https://api.notion.com/v1/databases/' + process.env.NOTION_ASSIGNMENTS_DATABASE_ID, {
      headers: { Authorization: 'Bearer ' + process.env.NOTION_TOKEN, 'Notion-Version': '2022-06-28' }
    });
    if (!r.ok) throw new Error('Notion ' + r.status);
    const db = await r.json();
    const opts = (((db.properties || {}).Area || {}).multi_select || {}).options || [];
    const names = opts.map((o) => o.name).filter(Boolean);
    res.status(200).json({ areas: names.length ? names : fallback, source: names.length ? 'notion' : 'default' });
  } catch (err) {
    res.status(200).json({ areas: fallback, source: 'default' });
  }
}

async function textSearch(req, res) {
  const { area, topic, level, exclude, openOnly } = req.body || {};
  if (!area && !topic) {
    res.status(400).json({ error: 'Give an area or a topic.' });
    return;
  }
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: 'ANTHROPIC_API_KEY is not set in Vercel.' });
    return;
  }
  const avoid = Array.isArray(exclude) && exclude.length
    ? '\nDo NOT return any of these URLs: ' + exclude.slice(0, 15).join(', ') + '.' : '';
  const prompt = `An English teacher needs a readable source text for an adult ${level || 'B2'} learner.
Field: "${area || ''}"${topic ? `\nTopic: "${topic}"` : ''}

${openOnly
    ? 'Use web search to find 4 DIFFERENT real articles whose full text is freely readable as a normal HTML web page (not a PDF) and is openly licensed under Creative Commons Attribution (CC BY). Good sources: Frontiers journals, PLOS ONE, BMC journals, MDPI journals, and PubMed Central articles with a CC BY licence. Prefer review or conceptual articles with a clear introduction or discussion over dense statistics papers.'
    : 'Use web search to find 5 DIFFERENT real articles on this topic whose full text can be read for free as a normal HTML web page (not a PDF, not behind a paywall or login, not just an abstract). Any reputable source is fine: open-access or subscription journals that show full text, university or institute pages, professional bodies, industry or government reports in HTML, quality magazines. Prefer explanatory, review or discussion-style articles over dense statistics papers.'}
All URLs must be real ones you found via search. Never invent a URL.${avoid}

Reply with STRICT JSON only, no commentary, no markdown fences:
{"candidates":[{"title":"real title","url":"real URL"}]}`;

  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 1500,
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }],
      messages: [{ role: 'user', content: prompt }]
    })
  });
  const data = await resp.json();
  if (!resp.ok) {
    res.status(resp.status).json({ error: (data.error && data.error.message) || 'Anthropic API error (search).' });
    return;
  }
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const parsed = extractJsonObject(text);
  const skip = new Set((exclude || []).map((u) => String(u).replace(/\/$/, '')));
  const out = [];
  (parsed.candidates || []).forEach((c) => {
    try {
      const u = new URL(c.url);
      if (!/^https?:$/.test(u.protocol) || isPrivateHost(u.hostname)) return;
      if (skip.has(u.href.replace(/\/$/, ''))) return;
      out.push({ title: String(c.title || u.hostname), url: u.href });
    } catch (e) { /* ignore bad url */ }
  });
  res.status(200).json({ candidates: out.slice(0, openOnly ? 4 : 5) });
}

function pastedPage(raw) {
  const paragraphs = [];
  const SKIP = /(©|copyright|all rights reserved|https?:\/\/|www\.|doi\b|@|ISSN|\bFigure\s*\d|\bTable\s*\d|^(author contributions?|conflicts? of interest|funding|acknowledg(e)?ments?|supplementary|data availability)\b)/i;
  String(raw || '').slice(0, 80000).split(/\n\s*\n/).forEach((chunk) => {
    const clean = stripCitations(chunk.replace(/\s+/g, ' ').trim());
    const wc = wordCount(clean);
    if (wc < 25 || wc > 260) return;
    if (!/[.?!]["”)]?$/.test(clean)) return;
    if (SKIP.test(clean)) return;
    const digitTokens = (clean.match(/\S*\d\S*/g) || []).length;
    if (digitTokens / wc > 0.06) return;
    const sentences = splitSentences(clean);
    if (sentences.length < 2) return;
    paragraphs.push({ sentences, words: wc });
  });
  return paragraphs;
}

async function textFetch(req, res) {
  const { url, area, topic, level, pasted } = req.body || {};
  const want = Math.max(1, Math.min(10, Number((req.body || {}).count) || 1));
  const askFor = want > 1 ? want + 4 : 5;  // ask for a few extra: some picks fail the checks below
  let u = null;
  let page;
  if (pasted) {
    // Teacher's own text: no fetching, no licence detection. Same excerpt picking.
    page = { title: '', authors: '', journal: '', license: 'not stated', licenseOk: false, paragraphs: pastedPage(pasted) };
    if (!page.paragraphs.length) {
      res.status(422).json({ error: 'Paste at least one paragraph of 25 to 260 words (with a blank line between paragraphs).' });
      return;
    }
  } else {
    try { u = new URL(url); } catch (e) { res.status(400).json({ error: 'That is not a valid link.' }); return; }
    if (!/^https?:$/.test(u.protocol) || isPrivateHost(u.hostname)) {
      res.status(400).json({ error: 'That link cannot be used.' });
      return;
    }
    try {
      page = await fetchArticlePage(u.href);
    } catch (err) {
      res.status(422).json({ error: err.message });
      return;
    }
    if (!page.paragraphs.length) {
      res.status(422).json({ error: 'No readable paragraphs (probably a paywall, an abstract-only page or a page that blocks automatic reading).' });
      return;
    }
  }

  const list = page.paragraphs.slice(0, pasted ? 90 : 40).map((p, i) =>
    `P${i + 1} (${p.words} words): ` + p.sentences.map((s, k) => `[${k + 1}] ${s}`).join(' ')
  ).join('\n\n');
  const prompt = `You are choosing short reading excerpts for an adult ${level || 'B2'} English learner studying: ${area || 'general academic English'}${topic ? ` (topic: ${topic})` : ''}.

Below are numbered paragraphs from one article, each split into numbered sentences. Choose up to ${askFor} excerpts. Each excerpt is 2 to 6 CONSECUTIVE sentences from ONE paragraph, between 65 and 115 words in total (never shorter than 65 words). Always give as many excerpts as you are asked for if the article has enough good paragraphs: the level only decides how technical a passage may be, it is not a reason to return fewer excerpts.

Good excerpts: understandable on their own (no "this study", "our participants", "as shown above", figures or tables), explain an idea or argue a point, contain academic features such as cautious wording (may, appears to, tends to), reference words (which, this, these) and useful subject vocabulary. Prefer introduction and discussion style paragraphs. Avoid methods and statistics. Different excerpts should come from different paragraphs where possible. Put the best excerpt first. For each excerpt also write a short English label of 3 to 6 words naming its idea (for example "what depression is" or "why hedging matters"), no quotation marks.

${list}

Reply with STRICT JSON only: {"picks":[{"p":3,"from":1,"to":3,"label":"short idea label"}]}`;

  let picksRaw;
  try {
    picksRaw = extractJsonObject(await callHaiku(prompt, 2000)).picks || [];
  } catch (err) {
    res.status(502).json({ error: 'Could not choose an excerpt: ' + err.message });
    return;
  }
  const picks = [];
  const seenText = new Set();
  picksRaw.forEach((pk) => {
    const para = page.paragraphs[(Number(pk.p) || 0) - 1];
    if (!para) return;
    const from = Math.max(1, Number(pk.from) || 1);
    const to = Math.min(para.sentences.length, Number(pk.to) || from);
    if (to < from) return;
    const text = para.sentences.slice(from - 1, to).join(' ');
    const wc = wordCount(text);
    if (wc < 60 || wc > 130 || seenText.has(text)) return;
    seenText.add(text);
    const label = String(pk.label || '').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
    picks.push({ text, words: wc, label, p: Number(pk.p) || 0, from, to });
  });
  // Not enough good picks: fill up with plain consecutive sentences from paragraphs not used yet
  // (and from the unused rest of long paragraphs), 65 to 115 words each.
  if (want > 1 && picks.length < want) {
    const taken = new Map();
    picks.forEach((pk) => { const e = taken.get(pk.p) || 0; taken.set(pk.p, Math.max(e, pk.to)); });
    const extra = [];
    page.paragraphs.forEach((para, idx) => {
      let at = (taken.get(idx + 1) || 0); // sentences already used in this paragraph
      while (at < para.sentences.length) {
        let k = at, acc = [];
        while (k < para.sentences.length && wordCount(acc.concat(para.sentences[k]).join(' ')) <= 115) { acc.push(para.sentences[k]); k++; }
        const text = acc.join(' ');
        const wc = wordCount(text);
        if (wc >= 65 && !seenText.has(text)) { seenText.add(text); extra.push({ text, words: wc, label: '', p: idx + 1, from: at + 1, to: k }); }
        if (!acc.length) break;
        at = k;
      }
    });
    // spread the extra picks over the article, then add as many as needed
    const need = want - picks.length;
    const step = extra.length / Math.max(1, need);
    for (let i = 0; i < need && extra.length; i++) picks.push(extra[Math.min(extra.length - 1, Math.floor(i * step))]);
  }
  if (!picks.length) {
    res.status(422).json({ error: 'No suitable excerpt found in this article.' });
    return;
  }
  res.status(200).json({
    article: { title: page.title, url: u ? u.href : '', authors: page.authors, journal: page.journal, license: page.license, licenseOk: page.licenseOk },
    picks: picks.slice(0, want > 1 ? want : 5).map((pk) => ({ text: pk.text, words: pk.words, label: pk.label }))
  });
}

// ---------- PDF by link (returned to the browser, which extracts the text) ----------

async function pdfFetch(req, res) {
  const { url } = req.body || {};
  let u;
  try { u = new URL(url); } catch (e) { res.status(400).json({ error: 'That is not a valid link.' }); return; }
  if (!/^https?:$/.test(u.protocol) || isPrivateHost(u.hostname)) {
    res.status(400).json({ error: 'That link cannot be used.' });
    return;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  let buf;
  try {
    const resp = await fetch(u.href, { headers: { 'User-Agent': TEXT_UA, Accept: 'application/pdf,*/*' }, redirect: 'follow', signal: ctrl.signal });
    if (!resp.ok) throw new Error('The site answered with status ' + resp.status + ' (it may block automatic downloads)');
    const len = Number(resp.headers.get('content-length') || 0);
    if (len > 3200000) throw new Error('This PDF is larger than 3 MB. Download it and load the file instead.');
    buf = Buffer.from(await resp.arrayBuffer());
  } catch (err) {
    const msg = err.name === 'AbortError' ? 'The download timed out' : err.message;
    res.status(422).json({ error: msg + '. You can download the PDF yourself and load the file instead.' });
    return;
  } finally {
    clearTimeout(timer);
  }
  if (buf.length > 3200000) {
    res.status(422).json({ error: 'This PDF is larger than 3 MB. Download it and load the file instead.' });
    return;
  }
  if (buf.slice(0, 5).toString('latin1') !== '%PDF-') {
    res.status(422).json({ error: 'The link did not give a PDF file (maybe a login or a web page).' });
    return;
  }
  res.status(200).json({ base64: buf.toString('base64'), bytes: buf.length });
}

// ---------- text from a photo or screenshot of a page ----------

async function textOcr(req, res) {
  const { image, mediaType } = req.body || {};
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) { res.status(500).json({ error: 'ANTHROPIC_API_KEY is not set in Vercel.' }); return; }
  const mt = ['image/jpeg', 'image/png', 'image/webp'].includes(mediaType) ? mediaType : '';
  if (!mt || typeof image !== 'string' || image.length < 200) { res.status(400).json({ error: 'Send a JPEG, PNG or WebP image.' }); return; }
  if (image.length > 4000000) { res.status(400).json({ error: 'The image is too large. Try a smaller screenshot.' }); return; }
  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 3000,
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: mt, data: image } },
        { type: 'text', text: 'Transcribe the main body text of this page exactly as written, in reading order. Separate paragraphs with one blank line and join the lines of a paragraph into one line. Leave out page numbers, running headers and footers, footnotes, figure captions and any menus or buttons. Do not translate, correct, summarise or comment. If there is no readable text, reply with exactly: NO TEXT' }
      ] }]
    })
  });
  const data = await resp.json();
  if (!resp.ok) { res.status(resp.status).json({ error: (data.error && data.error.message) || 'Anthropic API error (image).' }); return; }
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  if (!text || /^NO TEXT$/i.test(text)) { res.status(422).json({ error: 'No readable text found in this image.' }); return; }
  res.status(200).json({ text });
}

async function textBuild(req, res) {
  const { passage, level, area } = req.body || {};
  const text = String(passage || '').trim();
  const wc = wordCount(text);
  if (wc < 30 || wc > 260) {
    res.status(400).json({ error: 'The passage should be between 30 and 260 words.' });
    return;
  }
  const lvl = level || 'B2';
  const prompt = `You help an English teacher. Below is a short excerpt from a text in the field: ${area || 'general academic English'}. The learner's level is ${lvl}.

EXCERPT:
"""
${text}
"""

Return STRICT JSON only (no markdown fences) with this shape:
{
 "title": "short set title, max 6 words",
 "words": [ {"text":"base form","passageForm":"exact characters as they appear in the excerpt","type":"word or phrase","definition":"..."} ],
 "taps": [ ... ]
}

WORDS: 6 to 9 of the most useful words or fixed expressions for a ${lvl} learner of this field. Mix academic vocabulary (e.g. contribute to, substantial) with field terms. No proper names, no very basic words.
- "passageForm" must be copied EXACTLY from the excerpt (same inflection and spelling).
- "text" is the dictionary form (for a phrase, the base phrase).
- "definition": simple English, max 12 words, easier words than the target, true to the meaning in THIS excerpt, never containing the target word itself.

TAPS: 4 or 5 questions about how the text works. Use only kinds the excerpt supports:
- {"kind":"hedge","sentence":"EXACT sentence from the excerpt with a hedging expression (appears to, may, tends to, suggest, likely...)","strong":"the same sentence rewritten to sound completely certain","explain":"one short sentence naming the hedging words"}  (at most 2)
- {"kind":"reference","sentence":"EXACT sentence from the excerpt containing a reference word","pronoun":"the exact reference word, e.g. which / this / these / it / they","correct":"what it refers to, copied from the excerpt","wrong":["plausible wrong noun phrase from the excerpt","another one"],"explain":"short"}  (at most 2)
- {"kind":"paraphrase","sentence":"EXACT long or complex sentence from the excerpt","correct":"a simpler sentence with the same meaning","wrong":["a sentence with a subtly different meaning","another one"],"explain":"short"}  (at most 1)
- {"kind":"mainIdea","correct":"the main idea in one sentence","wrong":["a plausible but wrong idea","another one"],"explain":"short"}  (exactly 1)
Options must be short (max 20 words).`;

  let out;
  try {
    out = extractJsonObject(await callHaiku(prompt, 3500));
  } catch (err) {
    res.status(502).json({ error: 'Could not generate: ' + err.message });
    return;
  }

  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const sentences = splitSentences(text);
  const findSentence = (s) => {
    const n = norm(s);
    return sentences.find((x) => norm(x) === n) || null;
  };

  const words = [];
  const usedForms = new Set();
  (out.words || []).forEach((w) => {
    const form = norm(w.passageForm);
    if (!form || !w.definition) return;
    const m = text.match(new RegExp('(?<![A-Za-z])' + escapeRegExp(form) + '(?![A-Za-z])', 'i'));
    if (!m) return;
    const actual = m[0];
    if (usedForms.has(actual.toLowerCase())) return;
    usedForms.add(actual.toLowerCase());
    const example = sentences.find((s) => new RegExp('(?<![A-Za-z])' + escapeRegExp(actual) + '(?![A-Za-z])', 'i').test(s)) || '';
    const isPhrase = /\s/.test(actual) || w.type === 'phrase';
    words.push({
      text: norm(w.text) || actual,
      passageForm: actual,
      type: isPhrase ? 'phrase' : 'word',
      definition: norm(w.definition),
      example,
      chunks: isPhrase ? actual.split(/\s+/) : []
    });
  });

  const taps = [];
  (out.taps || []).forEach((t) => {
    const wrong = (Array.isArray(t.wrong) ? t.wrong : []).map(norm).filter(Boolean).slice(0, 2);
    if (t.kind === 'hedge') {
      const sent = findSentence(t.sentence);
      if (!sent || !t.strong) return;
      taps.push({ kind: 'hedge', prompt: 'Which sentence sounds more cautious?', context: null, mark: null, correct: sent, wrong: [norm(t.strong)], explain: norm(t.explain) });
    } else if (t.kind === 'reference') {
      const sent = findSentence(t.sentence);
      const pron = norm(t.pronoun);
      if (!sent || !pron || !t.correct || wrong.length < 2) return;
      if (!new RegExp('(?<![A-Za-z])' + escapeRegExp(pron) + '(?![A-Za-z])', 'i').test(sent)) return;
      taps.push({ kind: 'reference', prompt: 'What does "' + pron + '" refer to?', context: sent, mark: pron, correct: norm(t.correct), wrong, explain: norm(t.explain) });
    } else if (t.kind === 'paraphrase') {
      const sent = findSentence(t.sentence);
      if (!sent || !t.correct || wrong.length < 2) return;
      taps.push({ kind: 'paraphrase', prompt: 'Which sentence means the same?', context: sent, mark: null, correct: norm(t.correct), wrong, explain: norm(t.explain) });
    } else if (t.kind === 'mainIdea') {
      if (!t.correct || wrong.length < 2) return;
      taps.push({ kind: 'mainIdea', prompt: 'What is the main idea of the text?', context: null, mark: null, correct: norm(t.correct), wrong, explain: norm(t.explain) });
    }
  });

  if (!words.length) {
    res.status(502).json({ error: 'No usable words came back. Try again.' });
    return;
  }
  res.status(200).json({ title: norm(out.title) || 'Reading set', words: words.slice(0, 9), taps: taps.slice(0, 5) });
}



// ---------- more word suggestions for an excerpt ----------

async function textMoreWords(req, res) {
  const { passage, level, area, have } = req.body || {};
  const text = String(passage || '').trim();
  const wc = wordCount(text);
  if (wc < 30 || wc > 300) {
    res.status(400).json({ error: 'The passage should be between 30 and 300 words.' });
    return;
  }
  const lvl = level || 'B2';
  const haveList = (Array.isArray(have) ? have : []).map((x) => String(x || '').trim()).filter(Boolean).slice(0, 30);
  const prompt = `You help an English teacher. Below is a short excerpt in the field: ${area || 'general academic English'}. The learner's level is ${lvl}.

EXCERPT:
"""
${text}
"""

ALREADY CHOSEN (do not suggest these again): ${haveList.length ? haveList.join('; ') : 'none'}

Suggest 6 MORE useful words or fixed expressions for a ${lvl} learner from this excerpt: academic vocabulary and field terms, no proper names, no very basic words.
- "passageForm" must be copied EXACTLY from the excerpt (same inflection and spelling).
- "text" is the dictionary form (for a phrase, the base phrase).
- "definition": simple English, max 12 words, easier words than the target, true to the meaning in THIS excerpt, never containing the target word itself.

Reply with STRICT JSON only: {"words":[{"text":"base form","passageForm":"exact characters in the excerpt","type":"word or phrase","definition":"..."}]}`;
  let out;
  try {
    out = extractJsonObject(await callHaiku(prompt, 1500));
  } catch (err) {
    res.status(502).json({ error: 'Could not suggest words: ' + err.message });
    return;
  }
  const norm = (x) => String(x || '').replace(/\s+/g, ' ').trim();
  const sentences = splitSentences(text);
  const taken = new Set(haveList.map((x) => x.toLowerCase()));
  const words = [];
  (out.words || []).forEach((w) => {
    const form = norm(w.passageForm);
    if (!form || !w.definition) return;
    const m = text.match(new RegExp('(?<![A-Za-z])' + escapeRegExp(form) + '(?![A-Za-z])', 'i'));
    if (!m) return;
    const actual = m[0];
    if (taken.has(actual.toLowerCase())) return;
    taken.add(actual.toLowerCase());
    const example = sentences.find((x) => new RegExp('(?<![A-Za-z])' + escapeRegExp(actual) + '(?![A-Za-z])', 'i').test(x)) || '';
    const isPhrase = /\s/.test(actual) || w.type === 'phrase';
    words.push({ text: norm(w.text) || actual, passageForm: actual, type: isPhrase ? 'phrase' : 'word', definition: norm(w.definition), example, chunks: isPhrase ? actual.split(/\s+/) : [] });
  });
  if (!words.length) {
    res.status(502).json({ error: 'No new words came back. Try again.' });
    return;
  }
  res.status(200).json({ words: words.slice(0, 8) });
}

async function textAdapt(req, res) {
  const { passage, level, area } = req.body || {};
  const text = String(passage || '').trim();
  const wc = wordCount(text);
  if (wc < 30 || wc > 260) {
    res.status(400).json({ error: 'The passage should be between 30 and 260 words.' });
    return;
  }
  const lvl = ['A2', 'B1', 'B2', 'C1'].includes(level) ? level : null;
  if (!lvl) {
    res.status(400).json({ error: 'Choose a level: A2, B1, B2 or C1.' });
    return;
  }
  const how = lvl === 'C1'
    ? `- A lighter C1 version: still a demanding academic text, but easier to read than the original. Keep the academic register and the key terms.
- Sentences: about 20 words on average, NEVER more than 30 words. Split sentences that are longer, and untangle stacked subordinate clauses and long participle phrases.
- Replace only the most unusual or overloaded words and noun chains with clearer academic wording. Do not make the vocabulary simpler than B2 where a precise academic word is natural.`
    : lvl === 'A2'
    ? `- This is a real A2 text for an elementary learner, MUCH easier than the original. Use only very common everyday words (about the 1500 most frequent English words) and simple grammar: present simple, past simple, "can", "will", "going to". Avoid passive voice, relative clauses with whose/whom, conditionals and long noun chains.
- Sentences: about 8 words on average, NEVER more than 14 words. One idea per sentence. Split every long sentence.
- Replace difficult, abstract or specialist words with simple ones or a very short plain explanation (for example "money that the government gives to farmers" instead of "subsidies"). Keep only 3 or 4 key subject terms that the learner really needs (for example farm, crop, harvest, price), and make their meaning clear from the sentence around them.
- Numbers and names of places may stay. Keep the text concrete: who does what.`
    : lvl === 'B1'
    ? `- This is a real B1 text, clearly easier than the original. Use mostly everyday CEFR A2-B1 words and simple grammar (active voice where possible, no long noun chains, no stacked clauses).
- Sentences: about 12 words on average, NEVER more than 18 words. One idea per sentence. Split every long sentence.
- Replace specialist jargon, rare, abstract or low-frequency words with common ones or with a short plain explanation (for example "workers who load and unload a ship" instead of "stevedores"). Keep only 3 or 4 key subject terms that the learner really needs, and make their meaning clear from the sentence around them.
- Keep a few useful academic words (for example "contribute to", "factor", "outcome", "tend to") as learning targets.`
    : `- Keep a clearly academic register, but replace unusually rare words and untangle sentences longer than 30 words.
- Do not simplify the grammar more than necessary.`;
  const prompt = (feedback) => `You adapt an authentic text for an adult ${lvl} learner of English. Field: ${area || 'general academic English'}.

ORIGINAL:
"""
${text}
"""

Rewrite it as ONE paragraph of ${lvl === 'A2' ? '45 to 110' : lvl === 'B1' ? '55 to 120' : Math.max(60, Math.round(wc * 0.85)) + ' to ' + Math.min(140, Math.round(wc * 1.2))} words.${lvl === 'B1' || lvl === 'A2' ? '' : ' Do NOT shorten it: keep all the content and the length of the original (the result must have at least 85% of its words); make it easier by splitting and untangling sentences, not by cutting.'}
Rules:
${how}
- Keep the meaning and the main claims. Do not add facts, examples or opinions. You may shorten secondary detail (long lists of examples) to keep the text easy.
- Do NOT add anything that is not in the ORIGINAL: no definitions, no expansions of abbreviations, no explanations, no new examples. If an abbreviation (for example PPE) is not explained in the original, leave it exactly as it is.
- KEEP the author's cautious wording (appear to, may, tends to, suggest, likely ...) and keep the same degree of certainty. Never make a claim stronger or weaker.
- KEEP reference words such as which, this, these, it, they where they make sense, because learners are trained on them.
- No citations, no brackets, no quotation marks around the text, no headings, no commentary.${feedback ? '\n- IMPORTANT: ' + feedback : ''}

Reply with STRICT JSON only: {"text":"the adapted paragraph"}`;

  const sentStats = (t) => {
    const lens = splitSentences(t).map(wordCount);
    return { avg: lens.reduce((x, y) => x + y, 0) / (lens.length || 1), max: Math.max(0, ...lens) };
  };
  const tooHard = (t) => {
    const st = sentStats(t);
    return lvl === 'A2' ? (st.avg > 11 || st.max > 16) : lvl === 'B1' ? (st.avg > 16 || st.max > 22) : lvl === 'C1' ? (st.avg > 24 || st.max > 32) : (st.max > 36);
  };

  let adapted = '';
  try {
    let out = extractJsonObject(await callSonnet(prompt(''), 900));
    adapted = String(out.text || '').replace(/\s+/g, ' ').trim();
    if (tooHard(adapted)) {
      out = extractJsonObject(await callSonnet(prompt('Your previous version was still too hard: its sentences were too long. Make it simpler: split sentences so none is longer than ' + (lvl === 'C1' ? '30' : lvl === 'A2' ? '14' : '18') + ' words, and replace difficult words with clearer ones.'), 900));
      const second = String(out.text || '').replace(/\s+/g, ' ').trim();
      if (second) adapted = second;
    }
  } catch (err) {
    res.status(502).json({ error: 'Could not adapt the text: ' + err.message });
    return;
  }
  const awc = wordCount(adapted);
  if (awc < (lvl === 'A2' ? 35 : lvl === 'B1' ? 40 : Math.max(55, Math.round(wc * 0.7))) || awc > 150 || /[\[\]{}*#]/.test(adapted) || !/[.!?]["\u201d)]?$/.test(adapted)) {
    res.status(502).json({ error: 'The adapted text did not come out right. Try again.' });
    return;
  }
  res.status(200).json({ text: adapted, words: awc });
}

module.exports = { TEXT_UA, escapeRegExp, isPrivateHost, decodeEntities, metaAll, stripCitations, splitSentences, fetchArticlePage, textAreas, textSearch, pastedPage, textFetch, pdfFetch, textOcr, textBuild, textMoreWords, textAdapt };
