// The registers of the projects (`dev/AVANCEMENT.md` and its archive): Markdown tables, one line per item (`| ID | ... |
// status |`), one line per batch (`| Lot | Items | ... | Statut |`), columns found by their name. Only what the board shows is kept.
const ID = /^[A-Z]{2,4}-[A-Z]?\d+$/;
// A line that opens on an id, wherever it is: in a table, a broken table or a list.
const LINE = /^\s*(\||[-*+]\s|\d+[.)]\s)\s*[*~`[]*[A-Z]{2,4}-[A-Z]?\d+/;
// Who does it, read by its first word: Claude (C, a thread) or, any other name, the owner.
const OWNER = /^(?!(claude|c|fil)(?![a-zà-ÿ])|[—–-])\S/i;
// A status that says the line is to be decided, whoever holds it.
const DECIDE = /^à (décider|trancher)/i;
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

// How many lines of a text are items that its tables did not give.
const missed = (text, read) => String(text ?? '').split('\n').filter((l) => LINE.test(l)).length - read;
const some = (n, of = '') => `${n} ligne${n > 1 ? 's' : ''}${of} non reconnue${n > 1 ? 's' : ''}`;

// `unread`: why the counts cannot be trusted, else null. A register read wrong must never look finished: every line that
// opens on an id has to come from a table that was read, in the register and in its archive (null: not found).
export function readRegister(text, archive) {
  const lines = new Map(), batches = [];
  let known = false, odd = 0, read = 0, told = false;
  for (const { section, head, rows, first } of tables(text)) {
    const col = (...names) => head.findIndex((h) => names.some((n) => h.startsWith(n)));
    if (first === 'ID') {
      const p = head.findIndex((h) => /^(p|prio|priorité)$/.test(h)), who = col('qui', 'exécutant'), kind = col('genre'), named = col('ligne', 'item'), body = named > 0 ? named : p === 1 ? 2 : 1, status = col('statut');
      known = true; told ||= who >= 0 || kind >= 0 || section.toLowerCase().includes('décision');
      for (const r of rows) if (!ID.test(r[0])) { if (!LINE.test(`|${r[0]}`)) odd++; } else {
        const said = r[status] ?? r.at(-1);
        read++; told ||= DECIDE.test(said);
        lines.set(r[0], { id: r[0], section: section.toLowerCase(), p: r[p] ?? '', text: r[body] ?? '', who: r[who] ?? '', kind: (r[kind] ?? '').toLowerCase(), state: statusOf(said), decide: DECIDE.test(said) });
      }
    } else if (first === 'Lot') {
      const items = col('items'), status = col('statut');
      for (const r of rows) { const state = batchState(r[status] ?? ''); if (state) batches.push({ id: r[0], state, items: ids(r[items]) }); }
    }
  }
  let kept = 0, shelf = false;
  for (const { first, rows } of tables(archive)) if (first === 'ID') for (const r of (shelf = true, rows)) if (ID.test(r[0])) { kept++; if (!lines.has(r[0])) lines.set(r[0], { id: r[0], state: 'closed' }); }
  odd += missed(text, read);
  const gap = missed(archive, kept);
  const unread = !known ? 'forme non reconnue' : odd ? some(odd) : archive === null ? 'archive non trouvée' : archive?.trim() && !shelf ? 'archive non reconnue' : gap ? some(gap, ' de l’archive') : null;
  const member = new Set(batches.flatMap((b) => b.items));
  const count = { done: 0, todo: 0, later: 0 }, owner = [];
  for (const l of lines.values()) {
    if (l.state === 'closed') { count.done++; continue; }
    const kinds = { 'tâche': 'work', 'décision': 'owner', attente: 'owner', 'plus tard': 'later' };
    let later = l.p === 'V' || l.state === 'later' || /idée|veille|conditionnel/.test(l.section);
    let kind = l.section.includes('décision') ? 'owner' : later ? 'later' : l.section.includes('geste') || OWNER.test(l.who) || l.decide ? 'owner' : 'work';
    if (kinds[l.kind]) { kind = kinds[l.kind]; later = kind === 'later' || l.state === 'later'; }
    if (later && !member.has(l.id)) { count.later++; continue; }
    count.todo++;
    if (kind === 'owner') owner.push({ id: l.id, title: shortTitle(l.text) });
  }
  if (unread) return { ...count, told, unread, owner: [], lots: [] };
  // `told`: the register says who does what; without it, nothing to decide is not "nothing" but "not said".
  return { ...count, told, unread, owner, lots: batches.map((b) => ({ id: b.id, state: b.state, title: shortTitle(lines.get(b.items[0])?.text) })) };
}
