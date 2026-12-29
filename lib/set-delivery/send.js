// Daily set delivery. Called by Vercel Cron once a day (or by hand).
//
//   Dry run (default): reads Notion, shows who WOULD get what. Sends nothing, writes nothing.
//   Live: only when the env var SET_DELIVERY_LIVE is exactly "true".
//
// Env: NOTION_TOKEN, NOTION_ASSIGNMENTS_DATABASE_ID, RESEND_API_KEY, CRON_SECRET,
//      SITE_URL (e.g. https://speaking-practice-ruby.vercel.app), SET_DELIVERY_LIVE (optional)
// Manual run in a browser: /api/delivery?action=send&key=<CRON_SECRET>

const crypto = require('crypto');
const { planDelivery } = require('./plan');
const { firstName, loadData, setSentTo, removeFromToSend, addAssignedTo, logDelivery, recentDeliveries, updateSubscription, setAccessCode, notion, fullRelation } = require('./notion');
const { buildEmail, buildAlertEmail, sendEmail } = require('./email');

// Anna gets a hidden copy of every email that announces a new Notion lesson (set LESSON_NOTICE_COPY=off in Vercel to stop)
const copyTo = () => (process.env.LESSON_NOTICE_COPY === 'off' ? '' : process.env.NOTIFY_EMAIL || '');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date()); // YYYY-MM-DD

const esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
function readable(r) {
  const part = (title, list) => list && list.length ? `<h2>${title}</h2><ul>${list.map(x => `<li>${esc(typeof x === 'string' ? x : (x.to || '') + (x.error ? ': ' + x.error : ''))}</li>`).join('')}</ul>` : '';
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sets sent</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:32px auto;padding:0 16px;color:#1E2321}h1{font-size:22px}h2{font-size:16px;margin:18px 0 4px;color:#555}</style>
<h1>${r.sent.length ? 'Sent: ' + r.sent.length + (r.sent.length === 1 ? ' email' : ' emails') : 'Nothing to send right now'}</h1>
${part('Emails went to', r.sent)}${part('On their page only (no email)', r.pageOnly)}${part('New Notion lessons announced', r.newLessons)}${part('Notes sent', r.notes)}${part('Notion lessons: first look (remembered, not announced)', r.lessonsFirstLook)}${r.newsError ? part('Notion lesson check failed', [r.newsError]) : ''}
${part('Not sent', r.notSent)}${part('Failed', r.failed)}${part('Skipped, given before', r.alreadyAssigned)}
<p style="color:#777;margin-top:24px">You can close this tab.</p>`;
}

// A short morning report to Anna: what did not go first, then who got what. Only for the scheduled run
// (Send now shows its result on the screen), and only when something went or was tried.
async function report(r) {
  const to = process.env.NOTIFY_EMAIL;
  if (!to) return;
  const bad = [...r.failed.map(f => `${f.to}: ${f.error}`), ...r.notSent, ...(r.newsError ? ['Notion lesson check: ' + r.newsError] : [])];
  const parts = [['NOT sent', bad], ['Sets emailed', r.sentLines], ['New Notion lessons', r.newLessons], ['Notes', r.notes], ['On their page only (no email)', r.pageOnly]].filter(x => x[1] && x[1].length);
  if (!parts.length) return;
  const text = parts.map(([t, list]) => t + ':\n' + list.join('\n')).join('\n\n');
  const subject = bad.length ? `Desk: ${bad.length} NOT sent this morning` : 'Desk: sent this morning';
  try { await sendEmail({ to, subject, text, html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6">${esc(text).replace(/\n/g, '<br>')}</div>` }); } catch (e) { /* the report is secondary */ }
}

module.exports = async (req, res) => {
  const fromCron = /vercel-cron/i.test(String(req.headers['user-agent'] || ''));
  const secret = process.env.CRON_SECRET;
  const given = (req.headers.authorization || '').replace(/^Bearer /, '') || (req.query && req.query.key);
  if (!secret || given !== secret) return res.status(401).json({ error: 'Unauthorized' });

  const live = process.env.SET_DELIVERY_LIVE === 'true';
  const site = (process.env.SITE_URL || '').replace(/\/$/, '');
  try {
    const data = await loadData();
    const plan = planDelivery({ today: today(), ...data });

    if (!live) {
      return res.status(200).json({
        mode: 'dry-run (nothing sent, nothing written)',
        today: today(),
        wouldSend: plan.emails.map(e => ({ to: e.to, name: e.name, sets: e.items.map(i => `${i.title} [${i.kind}]`) })),
        subscriptionUpdates: plan.updates,
        skipped: plan.skipped
      });
    }

    // New Notion lessons go in the same morning email as the sets (or alone); about 35 s at most for the check.
    const started = Date.now();
    let news = new Map(), baseline = [];
    let newsError = '';
    try { ({ news, baseline } = await require('./lesson-news').findNews(data.students.filter(s => !s.unsubscribed), started + 35000)); } catch (e) { newsError = e.message; }
    const lessonNotes = [];
    // Notes for students written in Desk lesson cards, not emailed yet: they go in this run's email, once
    const plainId = x => String(x || '').replace(/-/g, '');
    const notesBy = new Map(), noteLog = [];
    try {
      const store = require('../lessons/store');
      for (const n of ((await store.loadChoices()).notes || []).filter(n => !n.sent && n.studentId && n.text).sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
        const k = plainId(n.studentId), had = notesBy.get(k);
        notesBy.set(k, { text: had ? had.text + '\n\n' + n.text : n.text, pageIds: [...(had ? had.pageIds : []), n.pageId] });
      }
      notesBy.commit = async k => { const nt = notesBy.get(k); if (!nt) return; for (const id of nt.pageIds) { try { await store.markNoteSent(id); } catch (e) { /* may go again tomorrow */ } } notesBy.delete(k); };
    } catch (e) { /* notes are secondary */ }
    const studentById = new Map(data.students.map(s => [s.id, s]));
    const setById = new Map(data.sets.map(s => [s.id, s]));
    const sent = [], sentLines = [], failed = [];

    for (const email of plan.emails) {
      const student = studentById.get(email.studentId);
      // Guard against two runs at the same time (e.g. a button opened twice): read "Sent to" again just before
      // sending and claim each set for this student first. A second run then finds it already claimed.
      const claimed = [];
      for (const item of email.items) {
        const page = await notion(`/pages/${item.setId}`);
        const fresh = await fullRelation(page, 'Sent to');
        if (fresh.includes(student.id)) continue; // another run already took it
        await setSentTo(item.setId, [...new Set([...fresh, student.id])]);
        claimed.push(item);
      }
      if (!claimed.length) continue;
      email.items = claimed;
      let emailWentOut = false;
      try {
        const isNewCode = !student.accessCode;
        const code = student.accessCode || crypto.randomBytes(9).toString('base64url');
        const q = `s=${encodeURIComponent(student.id)}&c=${encodeURIComponent(code)}`;
        const pageUrl = `${site}/my-sets.html?${q}`;
        if (isNewCode) await setAccessCode(student.id, code, pageUrl); // also saves the link in Notion for Anna
        const unsubscribeUrl = `${site}/api/delivery?action=unsubscribe&${q}`;
        // Gentle reminder of the last few sets from the past two weeks (we do not know whether they were done).
        let earlier = [];
        try {
          const since = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
          const now = new Set(email.items.map(i => i.url));
          earlier = (await recentDeliveries(student.id, since, 6)).filter(d => !now.has(d.url)).slice(0, 3);
        } catch (e) { /* the reminder is optional */ }
        const nw = news.get(student.id), nt = notesBy.get(plainId(student.id));
        const msg = buildEmail({ name: firstName(student.name), items: email.items, pageUrl, unsubscribeUrl, earlier, lessons: nw ? nw.lessons : [], note: nt ? nt.text : '' });
        await sendEmail({ to: email.to, ...msg, unsubscribeUrl, bcc: nw || nt ? copyTo() : '' });
        emailWentOut = true;
        if (nt) { noteLog.push(student.name); await notesBy.commit(plainId(student.id)); }
        if (nw) { news.delete(student.id); lessonNotes.push(student.name + ': ' + nw.lessons.map(l => l.title).join(', ')); try { await nw.commit(); } catch (e) { /* may repeat tomorrow */ } }
        // "Sent to" was already written when the set was claimed above; now log each delivery.
        for (const item of email.items) {
          const set = setById.get(item.setId);
          try { await addAssignedTo(item.setId, student.id); } catch (e) { /* secondary */ }
          try { await logDelivery({ studentId: student.id, set: { ...set, label: item.label }, today: today() }); } catch (e) { /* the email already went out; the log is secondary */ }
        }
        try { await removeFromToSend(student.id, email.items.map(i => i.setId)); } catch (e) { /* secondary */ }
        sent.push(email.to);
        sentLines.push(student.name + ': ' + email.items.map(i => i.title).join(', '));
      } catch (e) {
        failed.push({ to: email.to, error: e.message });
        if (!emailWentOut) { // nothing was sent: give the sets back so tomorrow's run can try again
          for (const item of claimed) {
            try {
              const fresh = await fullRelation(await notion(`/pages/${item.setId}`), 'Sent to');
              await setSentTo(item.setId, fresh.filter(id => id !== student.id));
            } catch (e2) { /* best effort */ }
          }
        }
      }
    }

    // Students with no email (Anna sends them their page by SMS): the sets go on their page, no email.
    const pageOnlyDone = [];
    for (const it of plan.pageOnly || []) {
      const student = studentById.get(it.studentId);
      if (!student) continue;
      try {
        const fresh = await fullRelation(await notion(`/pages/${it.setId}`), 'Sent to');
        if (fresh.includes(student.id)) continue;
        await setSentTo(it.setId, [...new Set([...fresh, student.id])]);
        if (!student.accessCode) {
          const code = crypto.randomBytes(9).toString('base64url');
          await setAccessCode(student.id, code, `${site}/my-sets.html?s=${encodeURIComponent(student.id)}&c=${encodeURIComponent(code)}`);
          student.accessCode = code;
        }
        const set = setById.get(it.setId) || it;
        try { await addAssignedTo(it.setId, student.id); } catch (e) { /* secondary */ }
        try { await logDelivery({ studentId: student.id, set: { ...set, label: it.label }, today: today() }); } catch (e) { /* secondary */ }
        try { await removeFromToSend(student.id, [it.setId]); } catch (e) { /* secondary */ }
        pageOnlyDone.push(student.name + ': ' + it.title);
      } catch (e) { failed.push({ to: student.name, error: 'page only: ' + e.message }); }
    }

    // Students with only new Notion lessons today: a lesson-only email.
    // Students with only new Notion lessons and/or a note today: one email of its own.
    const restIds = [...new Set([...news.keys()].map(plainId).concat([...notesBy.keys()]))];
    const byPlain = new Map(data.students.map(x => [plainId(x.id), x]));
    for (const pid of restIds) {
      const student = byPlain.get(pid);
      if (!student || !student.email || student.unsubscribed) continue;
      const nw = news.get(student.id) || { lessons: [], commit: async () => {} }, nt = notesBy.get(pid);
      if (!nw.lessons.length && !nt) continue;
      try {
        const isNewCode = !student.accessCode;
        const code = student.accessCode || crypto.randomBytes(9).toString('base64url');
        const q = `s=${encodeURIComponent(student.id)}&c=${encodeURIComponent(code)}`;
        const pageUrl = `${site}/my-sets.html?${q}`;
        if (isNewCode) await setAccessCode(student.id, code, pageUrl);
        const unsubscribeUrl = `${site}/api/delivery?action=unsubscribe&${q}`;
        const msg = buildEmail({ name: firstName(student.name), items: [], pageUrl, unsubscribeUrl, lessons: nw.lessons, note: nt ? nt.text : '' });
        await sendEmail({ to: student.email, ...msg, unsubscribeUrl, bcc: copyTo() });
        if (nw.lessons.length) lessonNotes.push(student.name + ': ' + nw.lessons.map(l => l.title).join(', '));
        if (nt) { noteLog.push(student.name); await notesBy.commit(pid); }
        try { await nw.commit(); } catch (e) { /* may repeat tomorrow */ }
      } catch (e) { failed.push({ to: student.email, error: 'lesson notice or note: ' + e.message }); }
    }

    // Sets picked in "To send" that the student already had: drop them from the list too.
    const stale = new Map();
    for (const c of plan.cleanup || []) { if (!stale.has(c.studentId)) stale.set(c.studentId, []); stale.get(c.studentId).push(c.setId); }
    for (const [studentId, setIds] of stale) { try { await removeFromToSend(studentId, setIds); } catch (e) { /* secondary */ } }

    const failedStudents = new Set(failed.map(f => f.to));
    const okSubs = new Set(plan.emails.filter(e => !failedStudents.has(e.to)).flatMap(e => e.items.map(i => i.subscriptionId)).filter(Boolean));
    const subById = new Map(data.subscriptions.map(x => [x.id, x]));
    const alerts = [];
    for (const u of plan.updates) {
      const isSend = !!u.lastSent;
      if (isSend && !okSubs.has(u.subscriptionId)) continue; // don't advance the schedule if the email failed
      await updateSubscription(u);
      // Tell Anna once when a queue becomes short, and once when it is empty.
      const before = subById.get(u.subscriptionId);
      if (before && (u.status === 'Running low' || u.status === 'Finished')) {
        const empty = u.inQueue === 0 && before.inQueue !== 0;
        const low = u.inQueue > 0 && before.status !== 'Running low';
        if (empty || low) alerts.push({ title: before.title || 'A subscription', left: u.inQueue, empty });
      }
    }
    let alerted = false;
    if (alerts.length && process.env.NOTIFY_EMAIL) {
      try { await sendEmail({ to: process.env.NOTIFY_EMAIL, ...buildAlertEmail(alerts) }); alerted = true; } catch (e) { /* the alert is secondary */ }
    }
    const alreadyAssigned = plan.skipped.filter(x => x.reason === 'already assigned earlier').map(x => `${x.student}: ${x.title}`);
    const result = { mode: 'live', sent, sentLines, failed, alreadyAssigned, newLessons: lessonNotes, notes: noteLog, lessonsFirstLook: baseline, newsError, pageOnly: pageOnlyDone, notSent: plan.skipped.filter(x => (x.kind === 'to-send' || x.kind === 'personal') && x.reason !== 'already assigned earlier' && x.student).map(x => `${x.student}: ${x.title || 'a set'} (${x.reason})`), alerts: alerts.length, alertEmailSent: alerted };
    if (fromCron) await report({ ...result, sentLines });
    // opened in a browser (the Send Now button in Notion): a short readable page instead of raw data
    if (String(req.headers.accept || '').includes('text/html')) return res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(readable(result));
    return res.status(200).json(result);
  } catch (e) {
    if (fromCron) await report({ failed: [{ to: 'The whole morning sending', error: e.message }], notSent: [], sentLines: [], newLessons: [], notes: [], pageOnly: [] });
    return res.status(500).json({ error: e.message });
  }
};
