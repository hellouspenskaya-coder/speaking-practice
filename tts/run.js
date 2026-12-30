// Turns tts/job.json into mp3 files in job.out. Run by .github/workflows/tts.yml.
// Files that already exist are skipped, so a run that hits a rate limit can simply be repeated.
const fs = require('fs');
const { execFileSync } = require('child_process');
const API = 'https://generativelanguage.googleapis.com/v1beta/';
const KEY = process.env.GEMINI_API_KEY;
if (!KEY) { console.log('::warning::No GEMINI_API_KEY secret yet, nothing generated.'); process.exit(0); }

const job = JSON.parse(fs.readFileSync('tts/job.json', 'utf8'));
fs.mkdirSync(job.out, { recursive: true });
fs.mkdirSync('tts/out', { recursive: true });
const reportFile = 'tts/out/report.json';
const old = fs.existsSync(reportFile) ? JSON.parse(fs.readFileSync(reportFile, 'utf8')) : {};
const report = {};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const save = () => fs.writeFileSync(reportFile, JSON.stringify(report, null, 1));

async function call(path, body, tries = 3) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(API + path, { method: 'POST', headers: { 'x-goog-api-key': KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) return res.json();
    const text = (await res.text()).slice(0, 700);
    const daily = res.status === 429 && /per ?day/i.test(text); // waiting does not help with a daily limit
    if (daily || attempt >= tries || (res.status !== 429 && res.status < 500)) throw Object.assign(new Error(res.status + ' ' + text), { daily });
    await sleep(40000);
  }
}

async function speak(turns, model) {
  const legacy = turns.some(t => t.prompt);
  if (legacy) { // 3.1 preview: prebuilt voices, accent asked for in the prompt
    const names = [...new Map(turns.map(t => [t.speaker, t.voice]))];
    return audioOf(await call('interactions', {
      model,
      input: turns[0].prompt + '\n\n' + turns.map(t => names.length > 1 ? `${t.speaker}: ${t.text}` : t.text).join('\n'),
      response_format: { type: 'audio' },
      generation_config: { speech_config: names.length > 1 ? names.map(([speaker, voice]) => ({ speaker, voice })) : [{ voice: names[0][1] }] }
    }));
  }
  const speakers = [...new Map(turns.map(t => [t.speaker, t.voice]))];
  const multi = speakers.length > 1;
  const data = await call('interactions', {
    model,
    input: [{ type: 'user_input', content: multi
      ? turns.map(t => ({ type: 'text', text: t.text, annotations: [{ type: 'speech_metadata', speaker: t.speaker }] }))
      : [{ type: 'text', text: turns.map(t => t.text).join('\n\n') }] }],
    response_format: { type: 'audio' },
    generation_config: { speech_config: multi ? { speakers: speakers.map(([speaker, voice]) => ({ speaker, voice })) } : [{ voice: speakers[0][1] }] }
  });
  return audioOf(data);
}
function audioOf(data) {
  const audio = (data.steps || []).filter(s => s.type === 'model_output')
    .flatMap(s => s.content || []).filter(c => c.type === 'audio').pop();
  if (!audio) throw new Error('No audio in the answer');
  return Buffer.from(audio.data, 'base64');
}

// Listen back: transcribe the file and compare it with the script.
const words = s => s.toLowerCase().replace(/[’']/g, '').replace(/[^a-zà-ÿ0-9]+/g, ' ').trim().split(' ');
function common(a, b) {
  let row = new Array(b.length + 1).fill(0);
  for (const x of a) { let diag = 0; for (let j = 1; j <= b.length; j++) { const up = row[j]; row[j] = x === b[j - 1] ? diag + 1 : Math.max(up, row[j - 1]); diag = up; } }
  return row[b.length];
}
async function check(file, turns, describe) {
  const data = await call('models/' + job.checkModel + ':generateContent', { contents: [{ parts: [
    { text: 'Write down every word spoken in this recording, in order. Only the words, no labels or comments.' },
    { inline_data: { mime_type: 'audio/mp3', data: fs.readFileSync(file).toString('base64') } }] }] }, 1);
  const heard = data.candidates[0].content.parts.map(p => p.text || '').join(' ');
  const script = words(turns.map(t => t.text).join(' '));
  const got = words(heard);
  const same = common(script, got);
  let voice;
  if (describe) try { // one line on who is speaking, so voices can be chosen without listening
    const d = await call('models/' + job.checkModel + ':generateContent', { contents: [{ parts: [
      { text: 'In one short line: is the speaker male or female, roughly what age, and what accent of English (or foreign accent)?' },
      { inline_data: { mime_type: 'audio/mp3', data: fs.readFileSync(file).toString('base64') } }] }] }, 1);
    voice = d.candidates[0].content.parts.map(p => p.text || '').join(' ').trim();
  } catch (e) { voice = 'describe failed: ' + e.message.slice(0, 100); }
  return { match: +(same / script.length).toFixed(3), extra: got.length - same, heard, ...(voice ? { voice } : {}) };
}

(async () => {
  let checking = true;
  const spent = new Set(); // models that reached their daily limit
  for (const item of job.items) {
    const mp3 = `${job.out}/${item.name}.mp3`;
    const model = item.model || job.model;
    if (!job.force && fs.existsSync(mp3) && old[item.name] && old[item.name].match) { report[item.name] = old[item.name]; save(); continue; }
    if (!fs.existsSync(mp3) && spent.has(model)) continue;
    const entry = report[item.name] = { model };
    try {
      if (job.force || !fs.existsSync(mp3)) {
        const wav = `/tmp/${item.name.replace(/\//g, '_')}.wav`;
        fs.writeFileSync(wav, await speak(item.turns, model));
        const raw = fs.readFileSync(wav).subarray(0, 4).toString() !== 'RIFF'; // 3.1 sends bare 16-bit PCM
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...(raw ? ['-f', 's16le', '-ar', '24000', '-ac', '1'] : []), '-i', wav, '-af',
          'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.2:stop_periods=-1:stop_duration=0.8:stop_threshold=-45dB:stop_silence=0.7,loudnorm=I=-18:TP=-2:LRA=11',
          '-ar', '24000', '-ac', '1', '-b:a', '64k', mp3]);
        await sleep(15000);
      }
      entry.seconds = +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp3]).toString().trim();
      entry.wpm = Math.round(words(item.turns.map(t => t.text).join(' ')).length * 60 / entry.seconds);
      if (checking) try { Object.assign(entry, await check(mp3, item.turns, item.describe)); } catch (e) { entry.checkError = e.message.slice(0, 200); if (e.daily) checking = false; }
    } catch (e) { entry.error = e.message; if (e.daily) spent.add(model); }
    console.log(item.name, JSON.stringify({ ...entry, heard: undefined }));
    save();
  }
})();
