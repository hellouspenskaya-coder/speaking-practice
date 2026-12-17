// Gets a timed transcript of a public YouTube video with Gemini. Input: video/job.json
const fs = require('fs');
const { id } = JSON.parse(fs.readFileSync('video/job.json', 'utf8'));
if (!/^[\w-]{11}$/.test(id)) throw new Error('bad video id');
const models = ['gemini-flash-latest', 'gemini-2.5-flash'];
const body = {
  contents: [{ parts: [
    { file_data: { file_uri: 'https://www.youtube.com/watch?v=' + id } },
    { text: 'Transcribe the speech in this video verbatim, split into sentences. Return a JSON array of {"start": seconds, "end": seconds, "text": sentence}. start and end are numbers in seconds from the beginning of the video, as precise as you can.' }
  ] }],
  generationConfig: { responseMimeType: 'application/json' }
};
(async () => {
  for (let attempt = 0; attempt < 3; attempt++) for (const m of models) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, body: JSON.stringify(body) });
    const j = await r.json();
    try {
      const lines = JSON.parse(j.candidates[0].content.parts.filter(p => p.text && !p.thought).map(p => p.text).join(''));
      fs.writeFileSync(`video/${id}.transcript.json`, JSON.stringify(lines, null, 1));
      return console.log('ok', m, lines.length);
    } catch (e) { console.log(m, r.status, JSON.stringify(j).slice(0, 600)); await new Promise(s => setTimeout(s, 15000)); }
  }
  process.exit(1);
})();
