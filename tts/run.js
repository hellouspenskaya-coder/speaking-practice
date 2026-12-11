// Turns tts/job.json into mp3 files in tts/out. Run by .github/workflows/tts.yml.
const fs = require('fs');
const { execFileSync } = require('child_process');
const API = 'https://generativelanguage.googleapis.com/v1beta/';
const KEY = process.env.GEMINI_API_KEY;
if (!KEY) { console.log('::warning::No GEMINI_API_KEY secret yet, nothing generated.'); process.exit(0); }

const job = JSON.parse(fs.readFileSync('tts/job.json', 'utf8'));
const out = 'tts/out';
fs.mkdirSync(out, { recursive: true });
const report = { samples: [] };

async function call(path, body) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(API + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-goog-api-key': KEY, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.ok) return res.json();
    const text = (await res.text()).slice(0, 600);
    if (attempt >= 4 || (res.status !== 429 && res.status < 500)) throw new Error(res.status + ' ' + text);
    await new Promise(r => setTimeout(r, 30000 * attempt));
  }
}

async function allVoices() {
  const voices = [];
  let token = '';
  do {
    const page = await call('voices?page_size=1000' + (token ? '&page_token=' + encodeURIComponent(token) : ''));
    voices.push(...(page.voices || []));
    token = page.next_page_token || page.nextPageToken || '';
  } while (token);
  return voices;
}

async function speak(model, voice, text) {
  const data = await call('interactions', {
    model,
    input: [{ type: 'user_input', content: [{ type: 'text', text }] }],
    response_format: { type: 'audio' },
    generation_config: { speech_config: [{ voice }] }
  });
  const audio = (data.steps || []).filter(s => s.type === 'model_output')
    .flatMap(s => s.content || []).filter(c => c.type === 'audio').pop();
  if (!audio) throw new Error('No audio in the answer');
  return Buffer.from(audio.data, 'base64');
}

(async () => {
  let voices = [];
  try {
    voices = await allVoices();
    const english = voices.filter(v => /^en/i.test(v.language_code || '') || /german|indian/i.test(v.accent || ''));
    fs.writeFileSync(out + '/voices.json', JSON.stringify(english, null, 1));
  } catch (e) { report.voicesError = e.message; }

  for (const s of job.samples) {
    const entry = { name: s.name };
    try {
      // s.voice wins; otherwise the first library voice whose fields match every pattern in s.match
      const found = s.voice ? { id: s.voice } : voices.find(v =>
        Object.entries(s.match).every(([k, re]) => new RegExp(re, 'i').test(v[k] || '')));
      if (!found) throw new Error('No library voice matches ' + JSON.stringify(s.match));
      Object.assign(entry, { voice: found.id, accent: found.accent, language: found.language_code });
      const wav = out + '/' + s.name + '.wav';
      fs.writeFileSync(wav, await speak(job.model, found.id, s.text));
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', wav, '-ac', '1', '-b:a', '64k', out + '/' + s.name + '.mp3']);
      fs.unlinkSync(wav);
      entry.ok = true;
    } catch (e) { entry.error = e.message; }
    report.samples.push(entry);
    console.log(JSON.stringify(entry));
  }
  fs.writeFileSync(out + '/report.json', JSON.stringify(report, null, 1));
})();
