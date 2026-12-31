"use strict";
// Wall panel: renders one state object (render), never writes anything. Every value from GitHub goes through esc().
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ms = (t) => (t ? Date.parse(t) : NaN);
const opened = Date.now();                                // the first reading after an opening may take a moment
let linked = true;                                        // false while the stream of the panel is cut (live.js)
let S = null, skew = 0;                                   // skew: the reader's clock against the state's
const now = () => Date.now() - skew;
const dur = (a, b = now()) => { const s = Math.max(0, Math.round((b - a) / 1000)); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")}` : `${Math.floor(s / 3600)} h ${String(Math.floor(s / 60) % 60).padStart(2, "0")}`; };
const ago = (t) => { const m = Math.round((now() - ms(t)) / 60000); return m < 1 ? "à l’instant" : m < 60 ? `il y a ${m} min` : m < 1440 ? `il y a ${Math.floor(m / 60)} h` : `il y a ${Math.floor(m / 1440)} j`; };
// A duration that runs: written by tick() every second, in place, so that nothing around it is redrawn.
const since = (t) => `<span data-since="${esc(t)}"></span>`;
const runClocks = (r) => $$("[data-since]", r).forEach((e) => { e.textContent = dur(ms(e.dataset.since)); });
const many = (n, one, more = one + "s") => `${n} ${n > 1 ? more : one}`;

// Words: the image a job makes is the caller's job name, before " / build" or " / publish" (the organization's shared workflows).
// A caller job with a plain name ("image", "build") names nothing: the image is then the repository's own.
const imageOf = (j) => { const n = (/^(.+?) \/ (build|publish)$/.exec(j.name) || [])[1]; return n ? (/^(images?|build|docker|publish|release)$/i.test(n) ? j.repo : n) : null; };
// The common workflows in plain words; any other name is shown as it is written.
const WORDS = { check: "contrôles", ci: "contrôles", common: "règles communes", publish: "publication", build: "construction", release: "version", verify: "vérification", lint: "relecture du code", site: "site", scan: "recherche de failles" };
const word = (n) => WORDS[n.toLowerCase()] || n;
const jobOf = (j) => { const n = word(j.name.split(" / ")[0]), w = word(j.wf); return imageOf(j) ? `image « ${imageOf(j)} »` : n === w ? w : `${w} · ${n}`; };
const STEPS = [[/^Set up /, "Préparation"], [/^Build every platform/, "Construction de l’image"], [/^Trivy/, "Recherche de failles"], [/^(Push|Publish)/, "Envoi de l’image"], [/^(Post |Complete job)/, "Rangement"], [/^Run actions\/checkout/, "Copie du code"], [/^Scripts at|^Source of|^Paths of/, "Préparation"], [/^QEMU|setup-buildx/, "Préparation de la construction"], [/^Pull request \(read as data\)/, "Lecture de la PR"], [/^Pinned tools/, "Installation des outils"], [/^Run actions\/setup-/, "Installation des outils"], [/login-action/, "Connexion au dépôt d’images"], [/attest/, "Preuve d’origine"], [/upload-artifact|download-artifact/, "Transfert de fichiers"], [/build-push-action/, "Construction de l’image"]];
const stepOf = (s) => { for (const [re, w] of STEPS) if (re.test(s.name)) return w; return s.name.replace(/^Run /, "").replace(/@[0-9a-f]{40}/, "").replace(/ \([^)]*\)$/, "").replace(/^[\w.-]+\/[\w./-]*?([\w.-]+)\/?$/, "$1"); };
// Neighbouring steps that read the same are one step on the panel (four setup steps in a row say nothing more).
const merge = (steps) => steps.reduce((out, s) => { const w = stepOf(s), p = out.at(-1); if (p && p.word === w) { p.end = s.end; p.start ||= s.start; } else out.push({ ...s, word: w }); return out; }, []);
const cur = (j) => { const i = j.steps.findIndex((s) => s.start && !s.end); return i < 0 ? j.steps.filter((s) => s.end).length : i; };
const seg = (j) => `<div class="seg">${j.steps.map((s, i) => `<i class="${s.end ? "d" : i === cur(j) ? "c" : ""}"></i>`).join("")}</div>`;
const where = (j) => j.where;                             // "runner", "builder" or "github"
const ACT = { sign: "Signer", read: "Lire la PR" };
const LOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-label="privé"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

function row(name, j, cls = "", on = true) {
  if (!on) return `<div class="row idle ${S.machines.unread ? "" : "off"} ${cls === "build" ? "build" : "soft"}"><span class="m">${esc(name)}</span><span class="w">${S.machines.unread ? "état inconnu" : "hors ligne"}</span></div>`;
  if (!j) return `<div class="row idle ${cls}"><span class="m">${esc(name)}</span><span class="w">libre</span></div>`;
  const st = j.steps[cur(j)];
  const main = cls === "build" && imageOf(j) ? `Image « ${esc(imageOf(j))} »` : esc(j.repo);
  const sub = cls === "build" && imageOf(j) ? esc(j.repo) : esc(jobOf(j)) + (j.pr ? ` · PR ${j.pr}` : "");
  return `<button class="row run ${cls}" data-k="job:${j.id}" data-repo="${esc(j.repo)}"><span class="m">${esc(name)}</span><span class="w"><b>${main}</b><i>${sub}</i></span><span class="s"><span>${esc(st ? stepOf(st) : j.steps.length ? "Fin du travail" : "Démarrage")}</span>${seg(j)}</span><span class="t" data-since="${esc(j.started)}">${dur(ms(j.started))}</span></button>`;
}
const slots = (l, n) => [...l, ...Array(Math.max(0, n - l.length)).fill(null)];
const cache = {};
const put = (id, html) => { if (cache[id] !== html) { $(id).innerHTML = html; cache[id] = html; } };

// The queue, one form whatever its length: a chip per repository and machine it waits for, since its oldest job; past two,
// a last chip counts the others. A chip of several jobs opens the whole list. Only the name of a repository may shorten.
function chips(wait) {
  const groups = new Map();
  for (const j of [...wait].sort((a, b) => ms(a.created) - ms(b.created))) { const k = `${j.repo} ${where(j)}`; groups.set(k, [...groups.get(k) ?? [], j]); }
  const all = [...groups.values()], shown = all.slice(0, 2), rest = wait.length - shown.flat().length;
  return shown.map((l) => `<button data-k="${l.length > 1 ? "queue:" : `job:${l[0].id}`}" data-repo="${esc(l[0].repo)}"><b>${esc(l[0].repo)}</b><i>${l.length > 1 ? ` × ${l.length}` : ""} → ${where(l[0]) === "github" ? "GitHub" : where(l[0])} · <span data-since="${esc(l[0].created)}"></span></i></button>`).join("") + (rest ? `<button data-k="queue:"><i>+ ${rest}</i></button>` : "");
}

// What is wrong, worst first: what the server found, a stopped service, a missing machine, a job that waits too long.
const LATE = 10 * 60000, ROWS = 24;
function problems(s) {
  const out = [...s.broken], { expected, unread } = s.machines, runners = s.machines.runners.filter(Boolean), builders = s.machines.builders.filter(Boolean);
  for (const v of s.services) if (v.ko) out.push({ what: `${v.name} à l’arrêt`, detail: v.text, stop: true, todo: v.todo, url: v.url });
  if (!unread && runners.length < expected.runners) out.push({ key: "runners", what: `${many(expected.runners - runners.length, "runner")} du ${s.server} hors ligne`, detail: `${runners.length} sur ${expected.runners} en ligne`, stop: !runners.length, todo: "Dans Dockhand, regarder la pile des runners." });
  if (!unread && builders.length < expected.builders) out.push({ what: "Builder hors ligne", detail: "aucune image ne peut se construire", stop: true, todo: "Dans Dockhand, regarder la pile du builder." });
  const late = s.jobs.filter((j) => j.state === "queue" && ms(s.at) - ms(j.created) > LATE);
  for (const g of s.gaps?.list ?? []) if (g.urgent) out.push({ what: g.repo === "organisation" ? g.text.charAt(0).toUpperCase() + g.text.slice(1) : `${g.repo} : ${g.text}`, detail: "écart urgent du contrôle", urgent: true, repo: g.repo, url: g.url });
  if (late.length) out.push({ key: "late", what: "File d’attente trop longue", detail: `${many(late.length, "travail attend", "travaux attendent")} depuis plus de 10 min` });
  const rank = (b) => (b.stop ? 2 : b.alert || b.urgent ? 1 : 0);
  return out.map((b) => ({ ...b, key: b.key ?? [b.what, b.url, b.detail].join("|") })).sort((a, b) => rank(b) - rank(a));
}

// Urgent gaps of the report, or the alerts opened beside it: the foot of the page says what the problems above say.
const CALM = "aucun urgent";
function urgents() {
  const gaps = S.gaps.list.filter((g) => g.urgent).length, alerts = S.broken.filter((b) => b.alert).length;
  return alerts ? many(gaps + alerts, "alerte urgente", "alertes urgentes") : gaps ? `dont ${many(gaps, "urgent")}` : CALM;
}

// The reason beside the verdict holds on two lines. A long one keeps its first clause, after the name of its repository, when
// that clause says enough alone; else it only says whose problem it is. It is never cut inside a clause: the list of
// problems gives it whole.
function brief(b, max = 72) {
  const t = b.what, name = b.repo && t.startsWith(`${b.repo} : `) ? `${b.repo} : ` : "", [head] = t.slice(name.length).split(/ [:;(]|\. /);
  if (t.length <= max) return t;
  if (head.length >= 28 && head.split(" ").length > 3 && name.length + head.length <= max) return name + head;
  return name && name.length < 45 ? `${name}alerte, voir les problèmes` : "Alerte, voir les problèmes";
}

function render(state) {
  delete cache["#verdict"];                               // a lost link wrote its own words there
  S = { ...state, gaps: state.gaps ?? { list: [], total: 0 }, broken: problems(state), jobs: state.jobs.map((j) => ({ ...j, steps: merge(j.steps) })) }; skew = Date.now() - ms(state.now ?? state.at);
  const run = S.jobs.filter((j) => j.state === "run"), wait = S.jobs.filter((j) => j.state === "queue");
  // The verdict read first: a machine or a main branch down slows (warn) or stops (stop) the factory.
  const level = S.broken.some((b) => b.stop) ? "stop" : S.broken.length ? "warn" : "ok";
  $("#name").className = `name ${level}`;
  put("#verdict", { ok: "Tout roule", warn: "Ça gêne", stop: "Bloqué" }[level]);
  if (S.broken.length) $("#name").dataset.k = `bad:${S.broken[0].key}`; else delete $("#name").dataset.k;
  // The reason under the verdict: the worst problem, else why failed pull requests change nothing.
  const failed = S.repos.reduce((n, r) => n + r.prs.filter((p) => p.failed).length, 0);
  put("#why", esc(S.broken.length ? brief(S.broken[0]) : failed ? `${failed} PR à reprendre, rien d’arrêté` : "aucun problème"));
  const R = slots(S.machines.runners, S.machines.expected.runners), B = slots(S.machines.builders, S.machines.expected.builders);
  const num = (v, l, c) => `<div class="num ${v ? "on" : ""}" style="--c:var(--${c})"><b>${v}</b><span>${l}</span></div>`;
  put("#nums", num(S.signatures.length, S.signatures.length > 1 ? "signatures<br>attendues" : "signature<br>attendue", "sign") + num(run.length, run.length > 1 ? "travaux<br>en cours" : "travail<br>en cours", "run") + num(wait.length, "en file<br>d’attente", "queue") + num(S.broken.length, S.broken.length > 1 ? "problèmes" : "problème", level === "stop" ? "bad" : "queue"));
  const color = (n) => S.broken.some((b) => b.repo === n) ? (S.broken.find((b) => b.repo === n).stop ? "bad" : "queue") : S.signatures.some((s) => s.repo === n) ? "sign" : run.some((j) => j.repo === n) ? "run" : wait.some((j) => j.repo === n) ? "queue" : "";
  // Every repository of the organization is listed, always at the same place, the quiet ones toned down. Past ROWS they
  // are folded into one line that counts them and opens their list.
  const quiet = (r) => !color(r.name) && !r.prs.length && !r.unread, fold = S.repos.length > ROWS ? S.repos.filter(quiet) : [];
  put("#count", `${S.repos.length} dont ${new Set(run.map((j) => j.repo)).size} au travail`);
  put("#repos", S.repos.filter((r) => !fold.includes(r)).map((r) => { const c = color(r.name), n = r.prs.length; return `<button class="repo ${c ? "active" : quiet(r) ? "quiet" : ""}" style="--c:var(--${c || "line"})" data-k="repo:${esc(r.name)}" data-repo="${esc(r.name)}">${r.private ? LOCK : "<span></span>"}<span class="n">${esc(r.name)}</span><span class="p">${r.unread ? "non lu" : n ? `${n} PR` : ""}</span></button>`; }).join("") + (fold.length ? `<button class="repo quiet" data-k="quiet:"><span></span><span class="n">+ ${many(fold.length, "dépôt")} au repos</span><span></span></button>` : ""));
  put("#queue", chips(wait) || "<em>vide</em>");
  const at = (list, id) => run.find((j) => j.slot === id && list.includes(id));
  const busy = (l) => l.filter((id) => id && at(l, id)).length;
  const none = `<p class="empty">${S.machines.unread ? "état inconnu : liste illisible" : "aucune machine vue en ligne"}</p>`;
  put("#runners", `<div class="head"><h2>Runners du ${esc(S.server)}</h2><span>${R.length ? `${busy(R)} sur ${R.length} au travail` : ""}</span></div>` + (R.length ? R.map((id, i) => row(`Runner ${i + 1}`, at(R, id), "", !!id)).join("") : none));
  put("#builder", `<div class="head"><h2>Builder du ${esc(S.server)} <small>constructeur d’images</small></h2><span>${B.length ? `${busy(B)} sur ${B.length} au travail` : ""}</span></div>` + (B.length ? B.map((id, i) => row(B.length > 1 ? `Machine ${i + 1}` : "Machine", at(B, id), "build", !!id)).join("") : none));
  const G = run.filter((j) => where(j) === "github");
  put("#github", `<div class="head"><h2>Machines de GitHub</h2><span>${G.length ? `${G.length} au travail` : ""}</span></div>` + (G.length ? `<div class="rows ${G.length > 4 ? "many" : ""} ${G.length > 8 ? "crowd" : ""}">${G.map((j) => row("GitHub", j)).join("")}</div>` : '<p class="empty">au repos</p>'));
  $("#sign").classList.toggle("on", !!S.signatures.length);
  $("#sign").classList.toggle("many", S.signatures.length > 3);
  put("#sign", `<div class="head"><h2>Signatures attendues</h2></div>` + (S.signatures.length ? S.signatures.map((s) => `<div class="sig" data-repo="${esc(s.repo)}"><button class="open" data-k="sign:${esc(s.repo)}:${s.n}"><b>${esc(s.repo)} · PR ${s.n}</b><span class="what">${esc(s.says || s.title)}</span><span class="age">${ago(s.at)}</span></button><a class="go" target="_blank" rel="noreferrer noopener" href="${esc(s.link)}">${ACT[s.act] || "Signer"}</a></div>`).join("") + MORE("signs:") : '<p class="empty">aucune</p>'));
  $("#broken").hidden = !S.broken.length;
  put("#broken", `<div class="head"><h2>Problèmes</h2></div>` + S.broken.map((b) => `<button class="bad ${b.stop ? "" : "soft"}" data-k="bad:${esc(b.key)}" data-repo="${esc(b.repo || "")}"><b>${esc(b.what)}</b><span>${esc(b.detail)}</span></button>`).join("") + MORE("bads:"));
  // Open pull requests whose checks failed: to be taken up again, not a breakdown.
  const F = S.repos.map((r) => [r.name, r.prs.filter((p) => p.failed)]).filter(([, p]) => p.length);
  $("#failed").hidden = !F.length;
  put("#failed", `<div class="head"><h2>PR en échec</h2><span>à reprendre par Claude, rien d’arrêté</span></div>` + F.map(([n, p]) => `<div class="f" data-repo="${esc(n)}"><b>${esc(n)}${p.every((x) => x.bot) ? ` <i>${esc([...new Set(p.map((x) => x.bot))].join(", "))}</i>` : ""}</b><span>${p.map((x) => `<button data-k="pr:${esc(n)}:${x.n}" data-repo="${esc(n)}">${x.n}</button>`).join("")}</span></div>`).join("") + MORE("fails:"));
  put("#out", `<div class="head"><h2>Dernières versions sorties</h2></div>` + S.repos.filter((r) => r.version).sort((a, b) => ms(b.version.at) - ms(a.version.at)).slice(0, 8).map((r) => `<div class="o" data-repo="${esc(r.name)}"><b>${esc(r.name)}</b><span>${esc(r.version.tag)}</span><span>${ago(r.version.at)}</span></div>`).join(""));
  spend();
  const bots = S.repos.flatMap((r) => r.prs.filter((p) => p.bot === "Renovate")), due = S.due.find((d) => d.at), urgent = urgents(), mine = S.projects.filter((p) => p.owner.length), points = mine.reduce((n, p) => n + p.owner.length, 0), going = S.topics.filter((t) => t.prs.some((p) => p.open)).length;
  const foot = (k, name, text, c = "") => `<button class="svc ${c}" data-k="${k}"><b>${name}</b><span>${text}</span></button>`;
  put("#services", S.services.map((s, i) => foot(`svc:${i}`, esc(s.name), esc(s.text), s.ko ? "ko" : "")).join("")
    + (S.gaps.url ? foot("gaps:", "Contrôle", `${many(S.gaps.total ?? S.gaps.list.length, "écart")}, ${urgent}`, urgent === CALM ? "" : "soon") : "")
    + foot("bots:", "Renovate", bots.length ? `${many(bots.length, "PR", "PR")}${bots.some((p) => p.failed) ? `, ${bots.filter((p) => p.failed).length} en échec` : ""}` : "aucune mise à jour")
    + (S.due.length ? foot("due:", "Échéances", due ? `${esc(due.name)} ${when(due)}` : "aucune date connue", due && ms(due.at) < now() ? "ko" : due && left(due) <= SOON ? "soon" : "") : "")
    + foot("topics:", "Claude", going ? `${many(going, "sujet")} en cours` : "aucune PR en cours")
    + (S.projects.length ? foot("mine:", "À décider", points ? many(points, "point") : "rien", points ? "sign" : "") : ""));
  projects();
  fit();
  tick(); if (tipFor) showTip(tipFor); else wires(null);
}

// The panel answers but has read nothing since its start: what is on screen stays, with the reason.
function without(why) { if (S) S.trouble = why; tick(); }

// What the month costs, each line beside its limit. A figure that is missing or old is said in words, without a bar; the
// judge's and the sessions' are estimates (≈), from what their calls used.
const LINK = "non relié", NEAR = .8, OLD = 7 * 36e5, usd = (v) => `${v.toFixed(2)} $`;
function costs() {
  const { github, judge, threads, paused } = S.spending ?? {}, month = new Date(now()).toISOString().slice(0, 7);
  const line = (name, x, about, full) => {
    if (!x) return { name, said: "non lu" };
    if (now() - ms(x.at) > OLD) return { name, said: `pas lu depuis ${ago(x.at).replace("il y a ", "")}` };
    if (x.month !== month) return { name, said: "pas encore lu ce mois" };
    const day = new Date(now()).getUTCDate(), days = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
    const short = x.partial || x.since > `${month}-01`;
    return { name, ...x, short, about: about ? (short ? "au moins ≈ " : "≈ ") : "", pace: day > 6 && !(x.since > `${month}-01`) ? x.used / day * days : null, c: full ? "over" : x.used > 0 && x.used >= NEAR * x.limit ? "soon" : "" };
  };
  return [line(`GitHub${github?.product && (github.product !== "Actions" || github.extra) ? ` (${esc(github.product)})` : ""}, mois`, github, false, github?.used > 0 && github.used >= github.limit), line("Juge de la garde, mois", judge, true, judge?.full), paused ? { name: "Crédit API des fils", said: `en pause depuis le ${paused.slice(8)}/${paused.slice(5, 7)}` } : line("Crédit API des fils, mois", threads, true, threads?.full), plan()];
}
// The plan's week, read by a computer that may be off: past three hours its share is a floor ("au moins"), in grey and
// without a bar; past the reset it says nothing any more. A model close to its own limit is named.
const ASLEEP = 3 * 36e5;
function plan() {
  const x = S.plan, name = "Forfait Claude, semaine", old = x && now() - ms(x.at) > ASLEEP;
  if (!x) return { name, plan: true, said: LINK };
  if (x.resets ? now() >= ms(x.resets) : old) return { name, plan: true, said: x.resets ? "pas lu depuis la remise à zéro" : `pas lu depuis ${ago(x.at).replace("il y a ", "")}` };
  const models = x.models.filter((m) => m.used > x.used && m.used >= 90 && !(m.resets && now() >= ms(m.resets))), top = Math.max(x.used, ...models.map((m) => m.used)), pct = (v) => `${Math.floor(v)} %`;
  const text = [pct(x.used), ...models.map((m) => `${esc(m.name)} ${pct(m.used)}`)].join(", ");
  return { name, ...x, plan: true, old, text, share: top, c: top >= 100 ? "over" : top >= 90 ? "soon" : "" };
}
function spend() {
  $("#spend").hidden = !S.spending && !S.plan;
  if (!S.spending && !S.plan) return;
  const l = costs(), short = l.some((x) => !x.plan && (x.short || x.said && !x.said.startsWith("en pause")));
  put("#spend", `<span class="head"><b>Dépenses et limites</b><span class="calm">${short ? "chiffres incomplets" : l.some((x) => x.c) ? "" : "aucune limite proche"}</span></span>` + l.map((x) => `<span class="sp ${x.c ?? ""}"><b>${x.name}</b><span class="v">${x.said ?? (x.old ? (x.c ? `<b>au moins ${x.text}</b>` : `au moins ${x.text}`) + `, ${ago(x.at)}` : x.plan ? `<b>${x.text}</b>` : `<b>${x.about}${usd(x.used)}</b> sur ${x.limit} $`)}</span>${x.said || x.old ? "" : `<span class="g"><i style="width:${x.share ?? (x.limit ? Math.min(100, 100 * x.used / x.limit) : x.used ? 100 : 0)}%"></i></span>`}</span>`).join(""));
}

// The right column never cuts anything that waits for someone without saying so: what does not fit is counted in a line that opens the whole list.
// The last versions, which wait for nobody, give way first, then failed pull requests, problems, and signatures last.
const MORE = (k) => `<button class="more" data-k="${k}" hidden></button>`;
function fit() {
  $("#spend").classList.toggle("tight", false);
  const col = $("#sign").parentElement, over = () => col.scrollHeight > col.clientHeight + 1;
  const zones = ["#out", "#failed", "#broken", "#sign"].map((z) => [$(z), $$(`${z} :is(.o,.f,.bad,.sig)`), $(`${z} .more`)]);
  for (const [, items, more] of zones) { items.forEach((e) => { e.hidden = false; }); if (more) more.hidden = true; }
  zones[0][0].hidden = !zones[0][1].length;
  const cut = ([zone, items, more], floor) => {
    let n = items.length;
    while (n > floor && over()) { items[--n].hidden = true; if (more) { more.hidden = false; more.textContent = `+ ${many(items.length - n, zone.id === "failed" ? "autre dépôt" : "autre", zone.id === "failed" ? "autres dépôts" : "autres")}`; } }
    if (!n && zone.id === "out") zone.hidden = true;     // the only one shown again above
  };
  cut(zones[0], 0);
  if (over()) $("#spend").classList.toggle("tight", true); // keeps its title and the lines near their limit
  cut(zones[1], 1); cut(zones[2], 2); cut(zones[3], 3); cut(zones[1], 0); cut(zones[2], 1); cut(zones[3], 1);
}

// Second view: where each project stands, read from its register, and what Claude is on, read from the pull requests.
const SOON = 30, noon = (t) => new Date(t).setHours(12, 0, 0, 0), left = (d) => Math.round((noon(ms(d.at)) - noon(now())) / 864e5), day = (t) => new Date(t).toLocaleDateString("fr-FR");
const when = (d) => (left(d) < 0 ? `expiré depuis ${many(-left(d), "jour")}` : left(d) ? `dans ${many(left(d), "jour")}` : "expire aujourd’hui");
const topicState = (t) => { const open = t.prs.filter((p) => p.open); return t.prs.some((p) => S.signatures.some((s) => s.repo === p.repo && s.n === p.n)) ? ["w", "attend une signature"] : t.prs.some((p) => jobsOf(p.repo, p.n).length) ? ["c", "contrôles en cours"] : open.length ? ["q", many(open.length, "PR ouverte", "PR ouvertes")] : ["d", "fusionné"]; };
// The pull request that best names a topic: not one that only keeps the notes.
const topicName = (t) => (t.prs.find((p) => !/^(registre|contexte|passation)\b/i.test(p.title)) || t.prs[0]).title;
const topicRow = (t) => { const [c, w] = topicState(t); return `<a class="st topic ${c}" target="_blank" rel="noreferrer noopener" href="${esc(t.url)}"><span><b>${esc(topicName(t))}</b><i>${w} · ${esc([...new Set(t.prs.map((p) => p.repo))].join(", "))}</i></span><span>${ago(t.at)}</span></a>`; };
// Those going on first, then the finished ones, newest first in each.
const topicsNow = () => [...S.topics].sort((a, b) => b.prs.some((p) => p.open) - a.prs.some((p) => p.open));
const lotsOf = (p, ...st) => p.lots.filter((l) => st.includes(l.state));
// "All done" is never said: a register only tells the lines written on the main branch.
const progress = (p) => (p.unread ? `<b class="unread">registre illisible</b> : ${esc(p.unread)}` : `${many(p.done, "faite")}, ${p.todo ? `${p.todo} à faire` : `aucune ouverte${p.later ? `, ${p.later} pour plus tard` : ""}`}`);
function projects() {
  put("#plans", `<div class="plan th"><span>Projet</span><span>Avancement du registre</span><span>Lots en cours</span><span>À décider</span><span>Terminé en 7 jours</span></div>` + S.projects.map((p) => {
    const run = lotsOf(p, "run"), all = p.done + p.todo || 1;
    return `<button class="plan" data-k="plan:${esc(p.repo)}"><span class="n">${esc(p.name)}</span><span class="bar"><span><i style="width:${p.unread ? 0 : 100 * p.done / all}%"></i></span><em>${progress(p)}</em></span><span class="l">${run.length ? `${esc(run[0].title)}${run.length > 1 ? ` <em>+ ${run.length - 1}</em>` : ""}` : `<em class="none">${p.unread ? "–" : "aucun"}</em>`}</span><span class="o ${p.owner.length ? "on" : ""}">${p.owner.length || (p.told && !p.unread ? "0" : "–")}</span><span class="o">${p.week ?? "–"}</span></button>`;
  }).join("") + (S.projects.length ? "" : '<p class="empty">Aucun registre lisible. À vérifier : le droit « Single file » de l’appli du panneau, en lecture, et sa demande acceptée sur l’installation.</p>'));
  const shown = topicsNow().slice(0, S.topics.length > 9 ? 8 : 9);
  put("#topics", `<div class="head"><h2>Sujets chez Claude</h2><span>depuis 24 h</span></div>` + (shown.length ? shown.map(topicRow).join("") : '<p class="empty">aucun</p>') + (S.topics.length > shown.length ? `<button class="more" data-k="topics:">+ ${many(S.topics.length - shown.length, "autre")}</button>` : ""));
}
function view(v) { document.body.dataset.view = v; if (S) fit(); $$("#views button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.v === v)); hideTip(); try { localStorage.setItem("panel-view", v); } catch { /* private window */ } }

// From each repository at work to its machines, always there: on a wall, nobody hovers. The repository looked at stands out.
// Past four jobs, GitHub's machines share a line per repository, to the head of their zone: one per job would cross the first column.
function wires(repo) {
  const box = $("main").getBoundingClientRect(), many = $("#github .many"), ends = new Map();
  for (const j of S.jobs) if (j.state === "run") { const all = many && where(j) === "github"; ends.set(`${j.repo} ${all || j.id}`, [j.repo, all ? "#github .head" : `.row[data-k="job:${CSS.escape(String(j.id))}"]`]); }
  $("#wires").innerHTML = [...ends.values()].map(([name, end]) => {
    const a = $(`.repo[data-repo="${CSS.escape(name)}"]`), b = $(end); if (!a || !b) return "";
    const p = a.getBoundingClientRect(), q = b.getBoundingClientRect();
    const x1 = p.right - box.left, y1 = p.top + p.height / 2 - box.top, x2 = q.left - box.left, y2 = q.top + q.height / 2 - box.top, m = (x1 + x2) / 2;
    return `<g class="${!repo ? "" : name === repo ? "on" : "off"}"><path d="M${x1} ${y1}C${m} ${y1} ${m} ${y2} ${x2} ${y2}"/><circle cx="${x1}" cy="${y1}" r="3"/><circle cx="${x2}" cy="${y2}" r="3"/></g>`;
  }).join("");
}

// Details: the same content on hover (short) and in the window (full).
const gapsOf = (n) => S.gaps.list.filter((g) => g.repo === n);
const steps = (j) => `<ul>${j.steps.map((s, i) => `<li class="st ${s.end ? "d" : i === cur(j) ? "c" : ""}"><span>${esc(stepOf(s))}</span><span>${s.start ? (s.end ? dur(ms(s.start), ms(s.end)) : since(s.start)) : ""}</span></li>`).join("")}</ul>`;
const gh = (path, text) => `<a target="_blank" rel="noreferrer noopener" href="${esc(path)}">${text}</a>`;
const thread = (p) => (p?.thread ? gh(p.thread, "Fil Claude") : "");
const jobsOf = (repo, n) => S.jobs.filter((j) => j.repo === repo && j.pr === n);
function prState(repo, p) {
  const js = jobsOf(repo, p.n);
  return S.signatures.some((s) => s.repo === repo && s.n === p.n) ? ["w", "attend une signature"] : js.some((j) => j.state === "run") ? ["c", "contrôles en cours"] : js.length ? ["q", "contrôles en file"] : p.failed ? ["q", "contrôle en échec"] : p.draft ? ["", "brouillon"] : ["", "ouverte"];
}
function detail(key, full) {
  const [kind, ...rest] = key.split(":"), id = rest.join(":");
  const wrap = (h, b) => `<div class="d"><h3>${h}</h3>${b}</div>`;
  if (kind === "job") {
    const j = S.jobs.find((x) => String(x.id) === id); if (!j) return null;
    const m = j.state === "queue" ? `attend ${{ runner: `un runner du ${esc(S.server)}`, builder: `le builder du ${esc(S.server)}`, github: "une machine de GitHub" }[where(j)]}` : { runner: `sur un runner du ${esc(S.server)}`, builder: `sur le builder du ${esc(S.server)}`, github: "sur une machine de GitHub" }[where(j)];
    return wrap(`${esc(j.repo)} · ${esc(jobOf(j))}`, `<p>${esc(j.title)}</p><p class="mut">${m}, depuis ${since(j.started || j.created)}${j.pr ? ` · PR ${j.pr}` : ` · branche ${esc(j.branch)}`}</p>` + (full ? steps(j) + `<div class="acts">${gh(j.url, "Journal sur GitHub")}${j.pr ? `<button data-k="pr:${esc(j.repo)}:${j.pr}">PR ${j.pr}</button>${thread(S.repos.find((x) => x.name === j.repo)?.prs.find((x) => x.n === j.pr))}` : ""}<button data-k="repo:${esc(j.repo)}">Tout ${esc(j.repo)}</button></div>` : j.steps.length ? `<p class="mut">étape ${Math.min(cur(j) + 1, j.steps.length)} sur ${j.steps.length} : ${esc(stepOf(j.steps[cur(j)] || j.steps.at(-1)))}</p>` : ""));
  }
  if (kind === "repo") {
    const r = S.repos.find((x) => x.name === id); if (!r) return null;
    if (r.unread) return wrap(esc(id), `<p class="mut">${r.private ? "privé" : "public"}</p><p>Dépôt non lu : ${esc(r.unread)}.</p>` + (full ? `<div class="acts">${gh(`https://github.com/${S.org}/${id}`, "Dépôt sur GitHub")}</div>` : ""));
    const js = S.jobs.filter((j) => j.repo === id), bots = r.prs.filter((p) => p.bot).length;
    const list = r.prs.map((p) => { const [c, t] = prState(id, p); return `<li class="st go2 ${c}" data-k="pr:${esc(id)}:${p.n}" tabindex="0"><span>PR ${p.n} · ${esc(p.title)}</span><span>${t}</span></li>`; }).join("");
    return wrap(esc(id), `<p class="mut">${r.private ? "privé" : "public"}${r.version ? ` · ${esc(r.version.tag)}, ${ago(r.version.at)}` : ""}</p><p>${js.length ? many(js.filter((j) => j.state === "run").length, "travail en cours", "travaux en cours") : "au repos"} · ${r.prs.length ? `${many(r.prs.length, "PR ouverte", "PR ouvertes")}${bots ? ` dont ${bots} d’un robot` : ""}` : "aucune PR ouverte"}${gapsOf(id).length ? ` · ${many(gapsOf(id).length, "écart")} de réglage` : ""}</p>` + (full && list ? `<ul>${list}</ul>` : "") + (full ? `<div class="acts">${gh(`https://github.com/${S.org}/${id}`, "Dépôt sur GitHub")}${gh(`https://github.com/${S.org}/${id}/pulls`, "Ses PR")}${gapsOf(id).length ? `<button data-k="gaps:${esc(id)}">Ses écarts</button>` : ""}</div>` : ""));
  }
  if (kind === "pr") {
    const [n, num] = [rest[0], +rest[1]], p = S.repos.find((x) => x.name === n)?.prs.find((x) => x.n === num); if (!p) return null;
    const js = jobsOf(n, num), sign = S.signatures.find((s) => s.repo === n && s.n === num);
    return wrap(`${esc(n)} · PR ${num}`, `<p>${esc(p.title)}</p><p class="mut">${prState(n, p)[1]}${p.bot ? ` · proposée par ${esc(p.bot)}` : ""}</p>` + (full ? `<ul>${js.map((j) => `<li class="st go2 ${j.state === "run" ? "c" : "q"}" data-k="job:${j.id}" tabindex="0"><span>${esc(jobOf(j))}</span><span>${j.state === "run" ? esc(j.steps[cur(j)] ? stepOf(j.steps[cur(j)]) : "fin du travail") : "en file"}</span></li>`).join("")}</ul><div class="acts">${sign ? `<a class="go" target="_blank" rel="noreferrer noopener" href="${esc(sign.link)}">${ACT[sign.act] || "Signer"}</a>` : ""}${gh(`https://github.com/${S.org}/${n}/pull/${num}`, "PR sur GitHub")}${thread(p)}<button data-k="repo:${esc(n)}">Tout ${esc(n)}</button></div>` : ""));
  }
  if (kind === "sign") {
    const s = S.signatures.find((x) => `${x.repo}:${x.n}` === id); if (!s) return null;
    return wrap(`${esc(s.repo)} · PR ${s.n}`, `<p>${esc(s.says || s.title)}</p>${s.says && s.says !== s.title ? `<p class="mut">${esc(s.title)}</p>` : ""}${s.why && s.why !== s.says ? `<p><b>Raison écrite dans la PR :</b> ${esc(s.why)}</p>` : ""}` + (full ? `<p class="mut">Attend ${ago(s.at).replace("il y a", "depuis")}. ${s.act === "read" ? "L’accord se donne dans le fil Claude de cette PR." : "La signature se fait sur la page d’approbation, avec la clé d’accès."}</p><div class="acts"><a class="go" target="_blank" rel="noreferrer noopener" href="${esc(s.link)}">${ACT[s.act] || "Signer"}</a>${gh(`https://github.com/${S.org}/${s.repo}/pull/${s.n}`, "Lire la PR")}</div>` : ""));
  }
  if (kind === "gaps" && id) return wrap(`Écarts de réglage · ${esc(id)}`, `<ul>${gapsOf(id).map((g) => `<li class="st gap ${g.urgent ? "f" : ""}"><span>${esc(g.text)}</span><span>${/^https:/.test(g.url) ? gh(g.url, "Ouvrir") : ""}</span></li>`).join("")}</ul><div class="acts"><button data-k="gaps:">Tous les écarts</button></div>`);
  if (kind === "gaps") {
    const by = [...new Set(S.gaps.list.map((g) => g.repo))].map((n) => [n, gapsOf(n)]).sort((a, b) => b[1].length - a[1].length);
    return wrap("Contrôle", `<p>${many(S.gaps.total ?? S.gaps.list.length, "écart")} entre les réglages et ce qui est voulu, ${urgents()}.</p><p class="mut">Dernier passage ${ago(S.gaps.at)}.</p>` + (full ? `<ul>${by.map(([n, l]) => `<li class="st go2 ${l.some((g) => g.urgent) ? "f" : "q"}" data-k="gaps:${esc(n)}" tabindex="0"><span>${esc(n)}</span><span>${many(l.length, "écart")}</span></li>`).join("")}</ul><div class="acts">${gh(S.gaps.url, "Ticket sur GitHub")}</div>` : ""));
  }
  if (kind === "spend") {
    if (!S.spending && !S.plan) return null;
    const [g, j, t, f] = costs(), pace = (x) => (x.c === "over" ? "Limite atteinte. " : x.pace ? `À ce rythme, ${x.about}${usd(x.pace)} à la fin du mois. ` : "");
    const say = (x, more) => `<p><b>${x.name}</b> : ${x.said ?? `${x.about}${usd(x.used)} sur ${x.limit} $`}.</p><p class="mut">${x.said ? "" : `${pace(x)}${more}Relevé ${ago(x.at)}.`}</p>`;
    return wrap("Dépenses et limites", say(g, g.extra ? `Hors budget : ${usd(g.extra)}. ` : "") + say(j, `Estimation d’après les jetons de ses avis${j.partial ? ", dont certains n’ont pas pu être lus" : ""}${j.since > `${j.month}-01` ? `, comptés depuis le ${day(j.since)}` : ""}. `) + say(t, `Estimation donnée par chaque appel${t.partial ? ", dont certains sans coût connu" : ""}. `) + (S.plan ? `<p><b>${f.name}</b> : ${f.said ?? (f.old ? "au moins " : "") + f.text}.</p><p class="mut">${f.said ? "" : `${f.resets ? `Remise à zéro ${new Date(f.resets).toLocaleString("fr-FR", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" })}. ` : ""}${f.session && !f.old && now() < ms(f.session.resets) ? `Limite de 5 h : ${Math.floor(f.session.used)} %. ` : ""}`}Relevé ${ago(S.plan.at)}.</p>` : "") + (full ? `<div class="acts">${gh(`https://github.com/organizations/${S.org}/settings/billing`, "Facture GitHub")}${gh("https://platform.claude.com/cost", "Console Claude")}${gh("https://claude.ai/settings/usage", "Forfait Claude")}</div>` : ""));
  }
  if (kind === "bots") {
    const l = S.repos.flatMap((r) => r.prs.filter((p) => p.bot === "Renovate").map((p) => [r.name, p]));
    return wrap("Mises à jour proposées par Renovate", l.length ? `<ul>${l.map(([n, p]) => { const [c, t] = prState(n, p); return `<li class="st go2 ${c}" data-k="pr:${esc(n)}:${p.n}" tabindex="0"><span>${esc(n)} · PR ${p.n} · ${esc(p.title)}</span><span>${t}</span></li>`; }).join("")}</ul>` : "<p>Aucune pour l’instant.</p>");
  }
  if (kind === "due" && id) { const d = S.due.find((x) => x.name === id); return d && wrap(`${d.kind === "domain" ? "Nom de domaine" : "Jeton"} · ${esc(d.name)}`, `<p>${d.at ? `Date d’expiration : ${day(d.at)}, ${when(d)}.` : "Date d’expiration inconnue."}</p>${d.todo ? `<p><b>À faire :</b> ${esc(d.todo)}</p>` : ""}<div class="acts">${d.page ? gh(d.page, "Ouvrir la page") : ""}<button data-k="due:">Toutes les échéances</button></div>`); }
  if (kind === "due") {
    const known = S.due.filter((d) => d.at), rest = S.due.length - known.length;
    return full ? wrap("Échéances", `<ul>${S.due.map((d) => `<li class="st go2 ${d.at && ms(d.at) < now() ? "f" : !d.at || left(d) <= SOON ? "q" : ""}" data-k="due:${esc(d.name)}" tabindex="0"><span>${esc(d.name)} <i>${d.kind === "domain" ? "nom de domaine" : "jeton"}</i></span><span>${d.at ? `${day(d.at)}, ${when(d)}` : "date inconnue"}</span></li>`).join("")}</ul>`) : wrap("Prochaines échéances", known.slice(0, 3).map((d) => `<p>${esc(d.name)} : ${when(d)}</p>`).join("") + (rest ? `<p class="mut">${many(rest, "date inconnue", "dates inconnues")}</p>` : ""));
  }
  if (kind === "topics") return wrap("Sujets chez Claude", `<p>${many(S.topics.filter((t) => t.prs.some((p) => p.open)).length, "sujet")} en cours, ${many(S.topics.filter((t) => !t.prs.some((p) => p.open)).length, "fini")} depuis 24 h.</p><p class="mut">Un sujet se voit dès sa première PR ; les dépôts publics ne nomment pas leur fil.</p>` + (full ? `<div class="list">${topicsNow().map(topicRow).join("")}</div>` : ""));
  if (kind === "mine") {
    const l = S.projects.filter((p) => p.owner.length);
    return wrap("À décider", `<p class="mut">Ce que les registres laissent au propriétaire : une décision ou un geste.</p><ul>${l.map((p) => (full ? p.owner.map((x) => `<li class="st go2 w" data-k="plan:${esc(p.repo)}" tabindex="0"><span>${esc(p.name)} · ${esc(x.title || x.id)}</span><span>${esc(x.title ? x.id : "")}</span></li>`).join("") : `<li class="st w"><span>${esc(p.name)}</span><span>${many(p.owner.length, "point")}</span></li>`)).join("")}</ul>`);
  }
  if (kind === "plan") {
    const p = S.projects.find((x) => x.repo === id); if (!p) return null;
    const lots = (t, c, l) => (l.length ? `<div><h4>${t} <em>${l.length}</em></h4><ul>${l.map((x) => `<li class="st ${c}"><span>${esc(x.id)}${x.title && x.title !== x.id ? ` · ${esc(x.title)}` : ""}</span></li>`).join("")}</ul></div>` : "");
    return wrap(esc(p.name), `<p>${p.unread ? `${progress(p)}.` : `${many(p.done, "ligne faite", "lignes faites")}, ${p.todo} à faire${p.later ? `, ${p.later} pour plus tard` : ""}.`}</p>${p.week === null && !p.unread ? '<p class="mut">Registre suivi depuis moins de 7 jours.</p>' : ""}` + (full ? `<div class="flow">${lots("En cours", "c", lotsOf(p, "run"))}${lots("Commencés, à finir", "q", lotsOf(p, "part"))}${lots("Ensuite", "", lotsOf(p, "ready", "idea"))}${lots("À décider", "w", p.owner)}</div><div class="acts">${gh(p.url, "Registre sur GitHub")}${p.claude ? gh(p.claude, "Projet Claude") : ""}</div>` : p.owner.length ? `<p class="mut">${many(p.owner.length, "ligne attend", "lignes attendent")} une décision</p>` : ""));
  }
  if (kind === "quiet") return wrap("Dépôts au repos", `<ul>${S.repos.filter((r) => !r.prs.length && !r.unread && !S.jobs.some((j) => j.repo === r.name) && !S.signatures.some((s) => s.repo === r.name) && !S.broken.some((b) => b.repo === r.name)).map((r) => `<li class="st go2" data-k="repo:${esc(r.name)}" tabindex="0"><span>${esc(r.name)}</span><span>${r.private ? "privé" : "public"}</span></li>`).join("")}</ul>`);
  if (kind === "queue") return wrap("File d’attente", `<ul>${S.jobs.filter((j) => j.state === "queue").map((j) => `<li class="st"><span>${esc(j.repo)} · ${esc(jobOf(j))}</span><span>${since(j.created)}</span></li>`).join("")}</ul>`);
  if (kind === "signs") return full && wrap("Signatures attendues", `<ul>${S.signatures.map((s) => `<li class="st go2 w" data-k="sign:${esc(s.repo)}:${s.n}" tabindex="0"><span>${esc(s.repo)} · PR ${s.n} · ${esc(s.says || s.title)}</span><a class="go" target="_blank" rel="noreferrer noopener" href="${esc(s.link)}">${ACT[s.act] || "Signer"}</a></li>`).join("")}</ul>`);
  if (kind === "bads") return full && wrap("Problèmes", `<ul>${S.broken.map((b) => `<li class="st go2 ${b.stop ? "f" : "q"}" data-k="bad:${esc(b.key)}" tabindex="0"><span>${esc(b.what)} <i>${esc(b.detail)}</i></span><span></span></li>`).join("")}</ul>`);
  if (kind === "fails") return full && wrap("PR en échec", `<ul>${S.repos.flatMap((r) => r.prs.filter((p) => p.failed).map((p) => `<li class="st go2 q" data-k="pr:${esc(r.name)}:${p.n}" tabindex="0"><span>${esc(r.name)} · PR ${p.n} · ${esc(p.title)}</span><span></span></li>`)).join("")}</ul>`);
  if (kind === "bad") { const b = S.broken.find((x) => x.key === id); return b && wrap(esc(b.what), `<p>${esc(b.detail)}</p>${b.why ? `<p>${esc(b.why)}</p>` : ""}${b.todo ? `<p><b>À faire :</b> ${esc(b.todo)}</p>` : ""}` + (full && b.url ? `<div class="acts">${gh(b.url, /^https:\/\/github\.com\//.test(b.url) ? "Voir sur GitHub" : "Ouvrir la page")}</div>` : "")); }
  if (kind === "svc") { const s = S.services[+id]; return s && wrap(esc(s.name), `<p>${esc(s.role)}</p><p class="mut">${esc(s.text)}</p>` + (full && s.url ? `<div class="acts">${gh(s.url, "Voir sur GitHub")}</div>` : "")); }
  return null;
}
let tipFor = null, touch = false;
const focusRepo = (n) => { $$("[data-repo]").forEach((e) => e.classList.toggle("dimmed", !!n && e.dataset.repo !== n)); wires(n); };
function showTip(el) {
  const html = document.contains(el) && detail(el.dataset.k, false), tip = $("#tip");
  if (!html) return hideTip();
  tipFor = el; tip.innerHTML = html; runClocks(tip); tip.className = el.matches(".repo") ? "col" : ""; tip.hidden = false; focusRepo(el.dataset.repo);
  const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect(), g = 10, W = innerWidth, H = innerHeight;
  // Beside the item, never on it: right, left, below, above. A repository's card stays in its column, over the toned down
  // ones: its machines, lit up on the right, stay in sight.
  const y = Math.min(Math.max(g, r.top + r.height / 2 - t.height / 2), H - t.height - g), x = Math.min(Math.max(g, r.left), W - t.width - g);
  const under = r.bottom + g / 2 + t.height < H ? r.bottom + g / 2 : r.top - g / 2 - t.height;
  const [l, o] = el.matches(".repo") ? [x, under] : r.right + g + t.width < W ? [r.right + g, y] : r.left - g - t.width > 0 ? [r.left - g - t.width, y] : r.bottom + g + t.height < H ? [x, r.bottom + g] : [x, r.top - g - t.height];
  tip.style.left = `${l}px`; tip.style.top = `${o}px`;
}
function hideTip() { tipFor = null; $("#tip").hidden = true; if (S) focusRepo(null); }
// An open window follows what it shows, and says when it is over; the place of the keyboard and of the reading is kept.
const OVER = { job: "Travail terminé", pr: "PR fermée ou fusionnée", sign: "Signature plus attendue", bad: "Problème disparu" };
function follow() {
  const box = $("dialog"), key = box.dataset.k, h = detail(key, true) ?? `<div class="d"><h3>${OVER[key.split(":")[0]] ?? "Plus rien à montrer"}</h3><p>Ce qui était affiché ici vient de sortir du panneau.</p></div>`;
  if (h === cache.dlg) return;
  const items = () => $$("a,button,[tabindex]", $("#body")), at = items().indexOf(document.activeElement), top = box.scrollTop;
  $("#body").innerHTML = h; cache.dlg = h; box.scrollTop = top;
  if (at >= 0) (items()[at] ?? $(".x")).focus();
}
function open(key) { const h = detail(key, true); if (!h) return; hideTip(); $("#body").innerHTML = h; cache.dlg = h; runClocks($("#body")); $("dialog").dataset.k = key; if (!$("dialog").open) $("dialog").showModal(); }
addEventListener("pointerdown", (e) => { touch = e.pointerType !== "mouse"; }, true);
document.addEventListener("pointerover", (e) => { if (e.pointerType !== "mouse" || $("dialog").open) return; const el = e.target.closest("[data-k]"); if (el && el.tagName !== "DIALOG") { if (el !== tipFor) showTip(el); } else if (tipFor) hideTip(); });
document.addEventListener("focusin", (e) => { if (touch || !e.target.matches(":focus-visible") || $("dialog").open) return; const el = e.target.closest("[data-k]"); if (el) showTip(el); else if (tipFor) hideTip(); });
document.addEventListener("click", (e) => { if (e.target === $("dialog") || e.target.closest(".x")) return $("dialog").close(); const el = e.target.closest("[data-k]"); if (el && el.tagName !== "DIALOG" && !e.target.closest("a")) open(el.dataset.k); });
document.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("li[data-k]")) open(e.target.dataset.k); });
addEventListener("resize", () => { if (S) { fit(); hideTip(); } });
function tick() {
  if (!S) return;
  const s = Math.round((now() - ms(S.at)) / 1000), lost = s > Math.max(30, 2 * (S.every || 0) + 15) && Date.now() - opened > 30000;
  document.body.classList.toggle("lost", lost);
  if (lost) { $("#name").className = "name stop"; delete $("#name").dataset.k; put("#verdict", "Plus de nouvelles"); put("#why", esc(!linked ? "le panneau ne répond plus" : S.trouble || "ce qui est affiché date")); }
  $("#fresh").className = `fresh${lost ? " lost" : ""}`;
  $("#fresh").innerHTML = `<b>${lost ? "Plus de nouvelles" : "En direct"}</b>${lost ? "depuis" : "lu il y a"} ${dur(0, s * 1000)}`;
  if ($("dialog").open) follow();
  runClocks();
}
setInterval(tick, 1000);
const THEMES = ["auto", "light", "dark"], ICON = { auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>', light: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>', dark: '<path d="M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z"/>' };
function theme(t) { if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; const b = $("#theme"); b.dataset.t = t; b.setAttribute("aria-label", { auto: "Thème automatique", light: "Thème clair", dark: "Thème sombre" }[t]); b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">${ICON[t]}</svg>`; try { localStorage.setItem("theme", t); } catch { /* private window */ } }
$$("#views button").forEach((b) => { b.onclick = () => view(b.dataset.v); });
try { view(localStorage.getItem("panel-view") === "plans" ? "plans" : "now"); } catch { view("now"); }
$("#theme").onclick = () => theme(THEMES[(THEMES.indexOf($("#theme").dataset.t) + 1) % 3]);
try { theme(THEMES.includes(localStorage.getItem("theme")) ? localStorage.getItem("theme") : "auto"); } catch { theme("auto"); }
