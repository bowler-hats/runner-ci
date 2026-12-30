// The registers of the projects (`dev/AVANCEMENT.md` and its archive): Markdown tables, one line per item (`| ID | ... |
// status |`), one line per batch (`| Lot | Items | ... | Statut |`). Read the way the maintainers' own progress view reads
// them, so that both say the same thing. Only what the board shows is kept.
const ID = /^[A-Z]{2,4}-[A-Z]?\d+$/;
const FIND = /\b[A-Z]{2,4}-[A-Z]?\d+\b/g;
const RANGE = /\b([A-Z]{2,4})-([A-Z]?)(\d+) à \1-\2(\d+)\b/g;

function tables(text) {
  const out = [];
  let section = '', open = null;
  for (const raw of String(text ?? '').split('\n')) {
    if (raw.startsWith('## ')) section = raw.slice(3).trim();
    const line = raw.trim();
    if (!line.startsWith('|')) { open = null; continue; }
    const cells = line.replace(/^\|+|\|+$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
    if (!open) out.push(open = { section, head: cells.map((c) => c.toLowerCase()), rows: [], first: cells[0] });
    else if (!cells.every((c) => !c || /^:?-+:?$/.test(c))) open.rows.push(cells);
  }
  return out;
}
const ids = (text) => [...new Set(String(text ?? '').replace(RANGE, (all, p, l, a, b) => (Number(b) < Number(a) || b - a > 60 ? all : Array.from({ length: b - a + 1 }, (_, i) => `${p}-${l}${Number(a) + i}`).join(', '))).match(FIND) ?? [])];

// 'closed', 'later', 'waiting' or 'open', from the first words of a status.
export function statusOf(status) {
  const s = String(status ?? '').toLowerCase().trim();
  if (/^(fait|livré|abandonné|fusionné|remplacé|décidé|clos)/.test(s)) return 'closed';
  if (s.startsWith('tranché')) return s.includes('en partie') ? 'open' : 'closed';
  if (/^(veille|conditionnel)/.test(s)) return 'later';
  return s.includes('attente') || s.startsWith('à choisir') ? 'waiting' : 'open';
}
const batchState = (s) => (/^en cours/i.test(s) ? 'run' : /^(fait|abandonné)/i.test(s) ? null : /^(proposé|à cadrer)/i.test(s) ? 'idea' : /^reste/i.test(s) ? 'part' : 'ready');

// The start of a line, readable alone: cut at the first separator past 24 characters, else at a word before 80.
export function shortTitle(text, max = 80) {
  let t = String(text ?? '').replace(/[`*]/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim();
  const cuts = [' : ', ' → ', ' ; ', ' (', ' — '].map((s) => t.indexOf(s, 24)).filter((i) => i >= 0);
  if (cuts.length && Math.min(...cuts) <= max) t = t.slice(0, Math.min(...cuts));
  if (t.length > max) t = `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
  return t;
}

export function readRegister(text, archive = '') {
  const lines = new Map(), batches = [];
  for (const { section, head, rows, first } of tables(text)) {
    const col = (...names) => head.findIndex((h) => names.some((n) => h.startsWith(n)));
    if (first === 'ID') {
      const p = col('p'), who = col('qui'), kind = col('genre'), body = p === 1 ? 2 : 1;
      for (const r of rows) if (ID.test(r[0])) lines.set(r[0], { id: r[0], section: section.toLowerCase(), p: p === 1 ? r[1] : '', text: r[body] ?? '', who: r[who] ?? '', kind: (r[kind] ?? '').toLowerCase(), state: statusOf(r.at(-1)) });
    } else if (first === 'Lot') {
      const items = col('items'), status = col('statut');
      for (const r of rows) { const state = batchState(r[status] ?? ''); if (state) batches.push({ id: r[0], state, items: ids(r[items]) }); }
    }
  }
  for (const { first, rows } of tables(archive)) if (first === 'ID') for (const r of rows) if (ID.test(r[0]) && !lines.has(r[0])) lines.set(r[0], { id: r[0], state: 'closed' });
  const member = new Set(batches.flatMap((b) => b.items));
  const count = { done: 0, todo: 0, later: 0 }, owner = [];
  for (const l of lines.values()) {
    if (l.state === 'closed') { count.done++; continue; }
    const kinds = { 'tâche': 'work', 'décision': 'owner', attente: 'owner', 'plus tard': 'later' };
    let later = l.p === 'V' || l.state === 'later' || /idée|veille|conditionnel/.test(l.section);
    let kind = l.section.includes('décision') ? 'owner' : later ? 'later' : l.section.includes('geste') || l.who === 'R' || l.who === 'R→C' ? 'owner' : 'work';
    if (kinds[l.kind]) { kind = kinds[l.kind]; later = kind === 'later' || l.state === 'later'; }
    if (later && !member.has(l.id)) { count.later++; continue; }
    count.todo++;
    if (kind === 'owner') owner.push({ id: l.id, title: shortTitle(l.text) });
  }
  return { ...count, owner, lots: batches.map((b) => ({ id: b.id, state: b.state, title: shortTitle(lines.get(b.items[0])?.text) })) };
}
