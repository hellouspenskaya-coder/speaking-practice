// Gets a timed transcript of a public YouTube video with Gemini. Input: video/job.json
const fs = require('fs');
const job = JSON.parse(fs.readFileSync('video/job.json', 'utf8'));
const { id } = job;
let start = job.start, end = job.end, clip = start != null && end != null;
if (!/^[\w-]{11}$/.test(id)) throw new Error('bad video id');
const models = ['gemini-flash-latest', 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest'];
const mkBody = () => ({
  contents: [{ parts: [
    { file_data: { file_uri: 'https://www.youtube.com/watch?v=' + id }, ...(clip && { video_metadata: { start_offset: start + 's', end_offset: end + 's' } }) },
    { text: 'Transcribe the speech in this video verbatim, split into sentences. Return a JSON array of {"start": "m:ss", "end": "m:ss", "text": sentence}. start and end are strings, minutes and seconds from the beginning of the full video, for example "3:07".' + (clip ? ` Only transcribe the part between ${start} and ${end} seconds of the video.` : '') }
  ] }],
  generationConfig: { responseMimeType: 'application/json' }
});
async function one() {
  const body = mkBody();
  for (let attempt = 0; attempt < 3; attempt++) for (const m of models) {
    let r, j;
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, body: JSON.stringify(body), signal: AbortSignal.timeout(100000) });
      j = await r.json();
    } catch (e) { console.log(m, 'fetch', e.message, e.cause && e.cause.message); continue; }
    try {
      const lines = JSON.parse(j.candidates[0].content.parts.filter(p => p.text && !p.thought).map(p => p.text).join(''));
      const sec = v => String(v).split(':').reduce((a, x) => a * 60 + parseFloat(x), 0);
      lines.forEach(l => { l.start = sec(l.start); l.end = sec(l.end); if (!(l.end >= l.start)) throw new Error('bad time'); });
      if (clip) {
        const rel = lines[0].start < start - 15;
        if (rel) lines.forEach(l => { l.start += start; l.end += start; });
        if (lines.some(l => l.start < start - 15 || l.end > end + 15)) throw new Error('timestamps outside the clip');
      }
      return lines;
    } catch (e) { console.log(m, r.status, JSON.stringify(j).slice(0, 600)); await new Promise(s => setTimeout(s, 15000)); }
  }
  throw new Error('failed');
}
(async () => {
  if (job.windows) {
    const all = [];
    for (const [a, b] of job.windows) { start = a; end = b; clip = true; const l = await one(); l.forEach(x => all.push({ ...x, win: a })); console.log('window', a, b, l.length); }
    return fs.writeFileSync(`video/${id}.windows.json`, JSON.stringify(all, null, 1));
  }
  const lines = await one();
  fs.writeFileSync(`video/${id}.transcript.json`, JSON.stringify(lines, null, 1));
  console.log('ok', lines.length);
})().catch(e => { console.log(e.message); process.exit(1); });
