// Daily lesson reminders. Test mode only for now:
// students get NOTHING; Anna gets one email showing every reminder that would go out for tomorrow's lessons.
// Nothing is written to Notion or the calendar. Setmore and the usual routine keep working as before.
//
// Env: LESSONS_ICAL_URL (secret iCal address of the lesson calendar), NOTION_TOKEN, RESEND_API_KEY,
//      CRON_SECRET, NOTIFY_EMAIL (where the test email goes)
// Manual run: /api/delivery?action=lessons&key=<CRON_SECRET>            (also sends the test email)
//             /api/delivery?action=lessons&key=<CRON_SECRET>&preview=1  (only shows the result here)
const { fetchIcs, eventsBetween } = require('./calendar');
const { loadStudents } = require('./students');
const { planReminders } = require('./plan');
const { sendEmail } = require('../set-delivery/email');
const config = require('./config.json');

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Start and end of tomorrow in Vilnius, as real moments.
function tomorrowRange(now = new Date()) {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date(now.getTime() + 86400000));
  const at = h => { // find the UTC moment that is h:00 in Vilnius on that day (handles summer time)
    for (const off of [2, 3]) { const d = new Date(`${ymd}T${String(h).padStart(2, '0')}:00:00+0${off}:00`); if (new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vilnius', hour: '2-digit', hour12: false }).format(d) === String(h).padStart(2, '0')) return d; }
    return new Date(`${ymd}T${String(h).padStart(2, '0')}:00:00+02:00`);
  };
  return { ymd, from: at(0), to: new Date(at(0).getTime() + 86400000) };
}

function digest(ymd, plan) {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vilnius', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(ymd + 'T12:00:00Z'));
  const subject = `[Test] Lesson reminders for ${day}: ${plan.reminders.length} would go`;
  const lines = [`TEST MODE: nothing was sent to students.`, '', `Lessons on ${day}.`, ''];
  for (const r of plan.reminders) lines.push(`--- ${r.time} ${r.student} (${r.level}) -> ${r.to}`, r.text, '');
  if (plan.skipped.length) lines.push('Would NOT get a reminder:', ...plan.skipped.map(s => `- ${s.time} ${s.student}: ${s.why}`), '');
  if (plan.unknown.length) lines.push('Calendar events not matched to a student:', ...plan.unknown.map(u => `- ${u.time} ${u.title}`), '');
  if (!plan.reminders.length && !plan.skipped.length) lines.push('No lessons found for that day.');
  const text = lines.join('\n');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1E2321;max-width:620px">
<p style="background:#FFF3C4;padding:10px 14px;border-radius:8px;font-weight:600">Test mode: nothing was sent to students.</p>
<h2 style="font-family:Georgia,serif">Lessons on ${esc(day)}</h2>
${plan.reminders.map(r => `<p style="margin:18px 0 6px"><b>${esc(r.time)} ${esc(r.student)}</b> · ${esc(r.level)} · ${r.office ? 'office' : 'online'} · to ${esc(r.to)}</p><pre style="white-space:pre-wrap;background:#F4F4F1;padding:12px;border-radius:8px;font-family:inherit;margin:0">${esc(r.text)}</pre>`).join('')}
${plan.skipped.length ? `<h3>Would not get a reminder</h3><ul>${plan.skipped.map(s => `<li>${esc(s.time)} ${esc(s.student)}: ${esc(s.why)}</li>`).join('')}</ul>` : ''}
${plan.unknown.length ? `<h3>Events not matched to a student</h3><p style="color:#5F6662">Tell Claude which student each is, or that it is not a lesson.</p><ul>${plan.unknown.map(u => `<li>${esc(u.time)} ${esc(u.title)}</li>`).join('')}</ul>` : ''}
${!plan.reminders.length && !plan.skipped.length ? '<p>No lessons found for that day.</p>' : ''}
</div>`;
  return { subject, text, html };
}

module.exports = async (req, res) => {
  const secret = process.env.CRON_SECRET;
  const given = (req.headers.authorization || '').replace(/^Bearer /, '') || (req.query && req.query.key);
  if (!secret || given !== secret) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { ymd, from, to } = tomorrowRange();
    const [ics, students] = await Promise.all([fetchIcs(), loadStudents()]);
    const plan = planReminders(eventsBetween(ics, from, to), students, config);
    const preview = req.query && req.query.preview;
    let emailed = false;
    if (!preview && process.env.NOTIFY_EMAIL) {
      await sendEmail({ to: process.env.NOTIFY_EMAIL, ...digest(ymd, plan) });
      emailed = true;
    }
    return res.status(200).json({ mode: 'test (students get nothing)', day: ymd, testEmailTo: emailed ? process.env.NOTIFY_EMAIL : null, ...plan });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
module.exports.tomorrowRange = tomorrowRange;
module.exports.digest = digest;
