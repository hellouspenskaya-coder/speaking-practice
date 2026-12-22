// Active students from the Notion Students table, with what the reminders need. Reads only.
const { IDS, queryAll } = require('../set-delivery/notion');

const text = p => (p && (p.title || p.rich_text) || []).map(t => t.plain_text).join('');
const sel = p => ((p && p.select) || {}).name || '';
const box = p => !!(p && p.checkbox);

async function loadStudents() {
  const pages = await queryAll(IDS.students(), { property: 'Archived', checkbox: { equals: false } });
  return pages.map(p => ({
    id: p.id,
    name: text(p.properties['Name']).trim(),
    email: (((p.properties['Email'] || {}).email) || '').trim().toLowerCase(),
    level: sel(p.properties['Level']),
    type: sel(p.properties['Type of interaction']),
    holidays: box(p.properties['Holidays']),
    noEmail: box(p.properties['No email']),
    zoom: (((p.properties['Zoom link'] || {}).url) || '').trim(),
    classroom: (() => { const x = p.properties['Notion page'] || {}; return String(x.url || ((x.rich_text || []).map(t => t.plain_text).join('')) || '').trim(); })(),
    page: (() => { const x = p.properties['Page link'] || {}; return String(x.url || (x.formula && x.formula.string) || ((x.rich_text || []).map(t => t.plain_text).join('')) || '').trim(); })()
  })).filter(s => s.name);
}

module.exports = { loadStudents };
