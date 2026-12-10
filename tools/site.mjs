#!/usr/bin/env node
// Web page of the guide, published on GitHub Pages by the CI (job site): GUIDE.md rendered to a single HTML file, with
// its diagrams inlined, the theme and table blocks of site/, and the images of the latest release pinned by digest.
// GUIDE.md stays the only source: this page never holds text of its own beyond its frame.
// Usage: node tools/site.mjs <output folder> [<release compose>]
//   <release compose>: the docker-compose.yml attached to the latest release (digests); without it, the page links to
//   the releases instead.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Marked } from 'marked';
import { version as releaseVersion } from './render-version.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'https://github.com/bowler-hats/runner-ci';
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// Anchor of a heading, from its Markdown text (letters and digits only, so never markup).
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Image references of the release compose: name, version and digest of each image of this repository.
export function releaseImages(compose) {
  return [...compose.matchAll(/(ghcr\.io\/bowler-hats\/[a-z-]+):([0-9.]+)@(sha256:[0-9a-f]{64})/g)]
    .map(([ref, name, version, digest]) => ({ ref, name, version, digest }))
    .filter((x, i, all) => all.findIndex((y) => y.ref === x.ref) === i);
}

// An SVG of docs/, inlined: its own <style> (made for GitHub, which shows it as an image) gives way to the page's theme.
function inlineSvg(path, alt) {
  const svg = read(path).replace(/<style>[\s\S]*?<\/style>\n?/, '').replace(/<svg /, `<svg aria-label="${esc(alt)}" `)
    .replace(/ role="img" aria-label="[^"]*"(?= aria-label)/, ' role="img"');
  return `<figure class="diagram">${svg}</figure>`;
}

// Link and image targets kept as they are: web, mail, in-page and relative; anything else (javascript:, data:...) is dropped.
const safeHref = (href) => /^(https?:\/\/|mailto:|#)/i.test(href) || !/^[^/?#]*:/.test(href);

export function renderPage(guide, { version, images = [] }) {
  const headings = [];
  // Anchors of the page frame, then of each heading, made unique (a repeated heading gets -2, -3...).
  const used = new Set(['top', 'release-h', 'toc-h']);
  const uniqueId = (text) => {
    const base = slug(text) || 'section';
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return id;
  };
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth, text }) {
        const html = this.parser.parseInline(tokens);
        const id = uniqueId(text);
        if (depth === 2) headings.push({ id, html });
        if (depth === 1) return `<h1 id="top">${html}</h1>\n`;
        return `<h${depth} id="${id}">${html}<a class="anchor" href="#${id}" aria-label="Link to this section">#</a></h${depth}>\n`;
      },
      image({ href, text }) {
        if (/^docs\/[a-z-]+\.svg$/.test(href)) return inlineSvg(href, text);
        return safeHref(href) ? `<img src="${esc(href)}" alt="${esc(text)}">` : esc(text);
      },
      // Raw HTML of GUIDE.md is shown as text, never run: the page carries no markup of its own from the guide.
      html({ text }) {
        return /^\s*<!--[\s\S]*-->\s*$/.test(text) ? '' : esc(text);
      },
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens);
        if (!safeHref(href)) return text;
        // Links between files of the repository point to GitHub, where they are read.
        const target = /^[A-Za-z0-9_.-]+\.(md|yml|example)$/.test(href) ? `${REPO}/blob/main/${href}` : href;
        return `<a href="${esc(target)}">${text}</a>`;
      },
    },
  });
  // The generated-block markers are for tools/guide.mjs, not for the reader.
  const body = marked.parse(guide.replace(/<!-- (BEGIN|END) GENERATED: [a-z-]+ -->\n/g, ''));
  const [title, ...rest] = body.split(/(?<=<\/h1>\n)/);
  const release = images.length
    ? `<ul>${images.map((i) => `<li><code>${esc(i.name)}:${esc(i.version)}@${esc(i.digest)}</code></li>`).join('')}</ul>`
    : `<p><a href="${REPO}/releases/latest">Latest release</a>: compose and images pinned by digest.</p>`;
  const css = ['site/themes.css', 'site/sticky-headers.css', 'site/tables.css', 'site/page.css'].map(read).join('\n');
  const js = ['site/sticky-headers.js', 'site/tables.js', 'site/theme-button.js'].map(read).join('\n');
  return `<!doctype html>
<html lang="en" data-pal="blue">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>runner-ci guide</title>
<meta name="description" content="Self-hosted, ephemeral, hardened GitHub Actions runner for private repositories: deployment and maintenance guide.">
<script>${read('site/themes.js')}</script>
<style>
${css}
</style>
</head>
<body>
<header class="bar" data-sticky><div>
<a class="brand" href="#top">runner-ci</a>
<a class="pill" href="${REPO}/releases/tag/v${esc(version)}" target="_blank" rel="noopener">v${esc(version)}</a>
<a class="link" href="${REPO}">Repository</a>
<a class="link" href="${REPO}/blob/main/CHANGELOG.md">Changelog</a>
<button class="theme" type="button" aria-label="Theme: auto">◐</button>
</div></header>
<main>
${title}<div class="cards">
<section class="card release" aria-labelledby="release-h"><h2 id="release-h">Release v${esc(version)}</h2>${release}</section>
<nav class="card toc" aria-labelledby="toc-h"><h2 id="toc-h">Contents</h2><ol>${headings.map((h) => `<li><a href="#${h.id}">${h.html}</a></li>`).join('')}</ol></nav>
</div>
${rest.join('')}</main>
<footer>Generated from <a href="${REPO}/blob/main/GUIDE.md">GUIDE.md</a> at version ${esc(version)}.</footer>
<script>
${js}
</script>
</body>
</html>
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out, compose] = process.argv.slice(2);
  if (!out) throw new Error('usage: node tools/site.mjs <output folder> [<release compose>]');
  const version = releaseVersion(read('CHANGELOG.md'));
  const images = compose ? releaseImages(readFileSync(compose, 'utf8')).filter((i) => i.version === version) : [];
  // A release compose given, but not both images of that version pinned in it: the page would lose its digests silently.
  if (compose && new Set(images.map((i) => i.name)).size !== 2) throw new Error(`${compose}: ${new Set(images.map((i) => i.name)).size} distinct image(s) of ${version} pinned by digest instead of 2`);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'index.html'), renderPage(read('GUIDE.md'), { version, images }));
  console.log(`${join(out, 'index.html')}: version ${version}, ${images.length} image(s) pinned by digest`);
}
