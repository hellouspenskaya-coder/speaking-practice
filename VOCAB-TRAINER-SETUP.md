# Vocabulary Trainer — setup

New files added, all self-contained in this repo:

- `vocab-builder.html` — your builder page
- `vocab-trainer.html` — student practice page (link format: `vocab-trainer.html?set=SLUG`)
- `api/vocab.js` — **one** serverless function handling all vocab actions (content, antonyms, audio, images, save)
- `vocab-sets/demo-test.json` — a small hand-made set so you can test the trainer right away, no API keys needed:
  **https://speaking-practice-ruby.vercel.app/vocab-trainer.html?set=demo-test**

## Important: Vercel's function limit

The Hobby (free) plan allows a maximum of **12 serverless functions** per project. This project already had 8 before the vocab trainer, so all vocab backend actions live in a single `api/vocab.js` file, routed by an `action` field in the POST body. Adding a new capability there is free; adding a new `api/*.js` file risks pushing the project over the limit, which makes the **entire deployment fail silently** and leaves the live site stuck on the previous version.

## New environment variables needed in Vercel

Project → Settings → Environment Variables → add these three:

1. **PEXELS_API_KEY** — free, sign up at pexels.com/api, instant key, generous free limit. Powers "Find images" in the builder.
2. **GITHUB_TOKEN** — a *separate* Personal Access Token from the one you gave me for this one-time push. This one needs to be **long-lived** (e.g. 1 year, or no expiration) since the live app uses it every time you click "Generate link" in the builder. Same steps as before (Settings → Developer settings → Fine-grained tokens → repository `speaking-practice` only → Contents: Read and write). Until this is set, the builder's "Generate link" button will show an error — use "Download JSON instead" and upload manually as a fallback in the meantime.
3. Nothing new needed for text-to-speech — it reuses your existing **GROQ_API_KEY**. One extra step: visit console.groq.com/playground, open the Orpheus V1 English model, and accept its model terms once — otherwise the audio action will fail with a permissions error.
4. **NOTION_ASSIGNMENTS_DATABASE_ID** *(optional)* — logs every published set as a row in your "Assignments" database (inside the "Assignment Tracking" page), matching your existing tracker: Assignment Title, Format (Individual), Platform (practice), Skill (vocabulary), Type (vocpractice), Level (from the set), Time required (auto: ≤10 words → short, 11-20 → normal, >20 → huge), URL, and created date. This variable already exists in your Vercel project (shared with Lesson Assembler) — no new setup needed, as long as the Notion integration it uses ("Lesson Assembler") is connected to the "Assignments" database (Notion → database → "..." → Connections). Reuses your existing `NOTION_TOKEN`. If this isn't set, publishing still works — sets just aren't logged in Notion.

## A note on audio and storage

Generated audio is stored as base64 inside each set's JSON, which means it lives in this repo and ships with every deployment. Roughly 20-60 KB per sentence, so a 15-word set with audio is 0.3-0.9 MB. That's fine for dozens of sets; if you ever reach several hundred, deployments will slow down and audio should move to separate storage.

The trainer falls back to the browser's built-in speech synthesis whenever a set has no generated audio, and that costs nothing and takes no space. Generating Orpheus audio is worth it mainly for listening exercises where voice quality matters.

`ANTHROPIC_API_KEY` is already set from your other tools and is reused as-is.

## How it fits together

1. Open `vocab-builder.html`, add words/phrases, generate content/images/audio per item, pick which practice modes are on for this set.
2. Click "Generate link" — this saves the set as `vocab-sets/<topic-slug>.json` in the repo (via the GitHub API) and gives you back one shared link: `vocab-trainer.html?set=<topic-slug>`.
3. That link works for every student — no names, no tracking, no Notion writes. The trainer shuffles a fresh mix of exercises across the word list every time it's opened.
4. After clicking "Generate link", Vercel needs ~30-60 seconds to redeploy before the file is actually live — if the student link 404s immediately, that's why; it resolves itself shortly.

## What to test first

- Open the demo link above directly — checks the trainer engine (all 8 modes, session shuffling) without touching any API.
- Once `PEXELS_API_KEY` is set, try "Find images" in the builder on a real word.
- Once `GITHUB_TOKEN` is set, try the full "Generate link" flow end to end on a small 3-4 word set.

## Known rough edges to expect on first use

- Phrase image search uses `"person " + phrase"` as the query — works fine for concrete things ("person live in a house" → reasonable), less reliable for abstract phrases ("person say sorry"). You may need to hand-pick from fewer/weaker candidates for those, or skip the image.
- The AI-generated distractors and phrase chunks are a starting point — review them before publishing, same as you already do with images.
- No student-side progress is saved anywhere (by design, per what we discussed) — if you want to check comprehension, do it live in the lesson.

## Text sets (reading + highlighted words)

- Builder page: `text-builder.html` (teacher side, all English).
- Student side: the same `vocab-trainer.html?set=SLUG`. A set whose JSON has a `passage` opens with a reading screen
  (highlighted words, tap for the English definition), then the word gallery, then reading-skill taps
  (hedge / reference / paraphrase / main idea), then the usual word practice plus the new `contextGap` mode.
- New backend actions inside `api/vocab.js` (no new function files): `textAreas`, `textSearch`, `textFetch`, `textBuild`.
- Search mode: "Any article that can be read" (default) or "Open-access (CC BY) only". For any other source, paste your own text with a source title (no fetching, no licence detection). When no article can be read, the builder lists the tried links with reasons. Non-open sources need your confirmation tick before publishing.
- Sources: a link to an article or a PDF (the PDF is downloaded by the server and read in the browser), a PDF file from your computer, screenshots or photos of pages (also Ctrl+V), or pasted text. Page numbers, running headers and the reference list are removed from PDFs; images are read by the model, so check rare words.
- Big PDFs: enter "Pages from / to" (up to 60 pages at a time) and press "Read these pages"; a PDF with more than 60 pages is not proposed automatically until you choose the pages. A PDF with up to 60 pages goes straight to the list of excerpts. The source title comes from the PDF, else from its first lines, else from the file name; you can edit it above the list of excerpts.
- Several sets from one source: set "Excerpts to propose" to 2-10. Tick the excerpts you want, press Build; each becomes its own set (tabs 1, 2, 3 …) with words and questions. Publish them together with a shared series name, a short label per set and an optional number (1/6). Each set gets its own link; the Notion cards are created one per set.
- The passage is never written by the model: the server fetches a CC BY article page and builds the excerpt from
  its own sentences, word for word (citations removed). Source, authors and licence are stored in `passage.source`
  and shown under the text.
- Notion: published text sets are logged in Assignments with Type `text set`, Skill `reading` + `vocabulary`,
  Platform `practice`, and Area from the builder.
- `vercel.json` sets `maxDuration: 60` for `api/vocab.js` (safe on both the old 60 s limit and Fluid compute).

### Added later: adaptation and "Complete the story" for any set

- `text-builder.html`: tick "Adapt the wording to the level" (auto-ticked for B1; B1 and B2 only, C1 keeps the original).
  Action `textAdapt` (Sonnet) rewrites the excerpt; the original stays visible under it for comparison.
  Adapted sets carry `passage.source.adaptedFor` and the trainer shows "wording adapted for B1" under the text.
- Text sets end with "Complete the text": the same excerpt with the highlighted words removed (tap a word, tap its gap).
  Switch off per set with the checkbox in the builder (`passage.cloze: false`).
- `vocab-builder.html`: optional "Story at the end" card for ANY set. Action `storyBuild` (Haiku) writes a short story
  from the set's words; gap words are marked **like this** and can be edited. Stored as
  `stories: [{ stories: [{ src: "builder", label, text, gaps }] }]`, i.e. the same structure the irregular verbs sets already use.
- The builder now keeps fields it does not edit (`stories`, `sampleSize`, `passage`, `passageForm`) when an existing set
  is opened with `?set=slug` and saved again. Before, such a re-save silently dropped them.

### "Words" button in the student practice screen

- Top row of every exercise: `Words` (next to `Skip`). It opens a panel IN PLACE of the exercise: the question and the
  answer controls are hidden (`display:none`, not removed), so the panel works as a reminder, not as a place to copy from.
  Score, streak and the queue are untouched; "Back to the exercise" shows the same step again. No limit on how often.
- Panel: tab "Words" (the same cards as the gallery, tap for the detail card) and, for text sets, tab "Text"
  (the passage with tappable highlighted words).
- In the two steps where the text itself gives the answer ("Complete the text" and "Choose the word in context")
  the Text tab is hidden and the word cards do not show their example sentence.
- Not shown in worksheet mode (`&worksheet=1` has its own screen).

### "Complete the story": tap mode for ordinary sets

- If every gap's answer is exactly the word shown in the bank (`a` equals `b`, no `alt`), the story is played by tapping:
  tap a word, then its gap (or the gap first). Two wrong tries on one gap reveal the answer, as in the typed version.
- Stories that need a changed form (irregular verbs: bank `lend`, answer `lent`) stay typed, unchanged.
- No new data fields; builder stories and preposition stories switch to tapping automatically.

## Reading player and going back (trainer)
- The text page reads aloud one sentence at a time: Listen / Pause, "‹ Sentence" and "Sentence ›". Tapping Listen on a word or a sentence again while it is being read stops it. Reading stops when the student leaves the page.
- Every screen is a step in the browser history, so the browser's Back button (and the "‹ Back" button in each exercise) goes to the previous step. From the first exercise it leads to the word overview, and from there "‹ Text" opens the text page. Going back lets the student answer again, but no points are added a second time.

## Editing a published text set
- In the Text Set Builder, open "Edit a published set", paste the set's link (the one students get) and press Open, or open `text-builder.html?set=NAME`. The text, words and questions load; change what you need and press "Save changes". The link stays the same and the Notion card is not changed.
- Everything else saved in the set (stories, audio, extra fields) is kept. The original wording is not stored in the set, so "Adapt" and "Use original wording" are not available for an opened set; edit the text by hand ("Edit text") or generate the words and questions again.
- The email track and its order are chosen when a set is first published and cannot be changed here.

## Question → answer modes (added 2026-10-27)

- Two new modes for phrase items: `questionAnswer` ("Choose the answer": the question is shown and can be played) and
  `questionAnswerListen` ("Listen and answer": the question is only heard, its words appear on request).
- An item takes part when it has `qaAnswer` (the correct reply) and, best, `qaWrong` (2 hand-written wrong replies, none of
  which may also fit the question). Without enough `qaWrong`, other questions' answers are used as wrong options.
- Such items are "specialized": each gets one question→answer step per session, instead of the generic phrase modes.
- Builder: ticking either mode makes the AI pick out the phrases that are questions and write `qaAnswer` plus two `qaWrong`
  (a second AI call removes wrong replies that would also fit). Every phrase card has "Right answer" / "Wrong answers" fields
  (separate the two wrong ones with `|`) for editing; leave them empty for phrases that are not questions. Ticking again only
  fills phrases that have no answer yet. The airport sets (airport-2, -3, -6, -7, -9) were written by hand.

## Printable worksheet (every word set)

The set page has a **Print worksheet** button for every word set. It opens a preview with two buttons: "Print worksheet" (no answers) and "Print worksheet + answers". The answers are always on a separate last page.

Page 1 is the word list (meaning and example; pictures if the set has them; verb forms for verbs). The exercises are built from whatever the set contains: match words and definitions, complete the sentences (the same gap sentences as the context mode), prepositions, word formation, collocations, verb forms table, opposites, missing letters, the story, free writing.

## Verbs and the context mode

For verb items (irregular verbs, confusing verbs) the context mode ("choose the word in context") now joins the rotation next to the verb-form exercises, whenever the item has a gap sentence.

## Several sentences per expression, and rounds (dependent prepositions)

Optional fields, used by the Int 3B Prep sets; sets without them work exactly as before.

- Item `prepositionSentences`: extra "___" sentences for the preposition exercise (the first one stays in `prepositionSentence`). The exercise shows a different one each time, starting from a random one; the printed worksheet lists all of them.
- Item `prepositionAccept`: other prepositions that are also correct ("talk to / with"); they are never offered as wrong options.
- Item `gapExtras`: extra word-gap sentences `[{ s, f, d }]` for the "choose the word" exercise (`s` sentence, `f` the gapped form, `d` the wrong options for that sentence). `gapDistractors` does the same for the first sentence (`gapSentence`/`gapForm`). With `d` the wrong options are exactly those words (two of them are shown), so the preposition stays in the sentence and only the meaning decides.
- Set field `rounds` (1-5): every word gets that many exercises, each time a type it has had least so far (with `mixModes: true` and modes `prepositions` + `contextGap`, a word gets one of each). Default 1.
- The builder keeps these fields when a set is saved again.
- Item `onlyModes`: list of exercise types this word may get (for example a whole question: `["contextGap", "phraseBuilder"]`, so it is not letter-scrambled). Used with `rounds`, a word gets each of them once.
