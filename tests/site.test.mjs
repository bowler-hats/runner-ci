// Web page of the guide (tools/site.mjs): what GUIDE.md may and may not put into the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderPage } from '../tools/site.mjs';

const page = (md) => renderPage(`# Title\n\n${md}\n`, { version: '9.9.9' });

test('page: raw HTML of the guide is shown as text, never run', () => {
  const html = page('<script>alert(1)</script>\n\nText <img src=x onerror=alert(2)> inline.');
  assert.doesNotMatch(html, /<script>alert|<img src=x/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('page: links and images only to web, mail, in-page or relative targets', () => {
  const html = page('[bad](javascript:alert(1)) [data](data:text/html,x) [ok](https://example.org) [rel](GUIDE.md) ![i](javascript:x)');
  assert.doesNotMatch(html, /href="(javascript|data):|src="javascript:/i);
  assert.match(html, /href="https:\/\/example\.org"/);
  assert.match(html, /href="https:\/\/github\.com\/bowler-hats\/runner-ci\/blob\/main\/GUIDE\.md"/);
});

test('page: repeated headings get distinct anchors', () => {
  const html = page('## Notes\n\nx\n\n## Notes\n\ny\n\n## Notes 2\n\n## Top\n\n## Release h');
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, ids.join(' '));
  assert.ok(['notes', 'notes-2', 'notes-2-2', 'top-2', 'release-h-2'].every((id) => ids.includes(id)), ids.join(' '));
});

test('page: the generated-block markers disappear', () => {
  assert.doesNotMatch(page('<!-- BEGIN GENERATED: x -->\nA\n<!-- END GENERATED: x -->'), /GENERATED|&lt;!--/);
});

test('diagrams: a text color never fills a box (GitHub shows the SVG with its own style)', async () => {
  const fs = await import('node:fs');
  for (const f of ['docs/architecture.svg', 'docs/job-routing.svg', 'docs/backup-night.svg']) {
    const svg = fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    const style = svg.match(/<style>([\s\S]*?)<\/style>/)[1];
    const filled = new Set([...style.matchAll(/(?<![\w.])\.([a-z]+)\{[^}]*fill:/g)].map((m) => m[1]));
    for (const [, cls] of svg.matchAll(/<(?:rect|path)[^>]* class="([^"]+)"/g)) {
      const own = cls.split(/\s+/);
      for (const c of own.slice(1)) assert.ok(!filled.has(c), `${f}: class "${c}" of a shape is a bare fill rule`);
    }
  }
});
