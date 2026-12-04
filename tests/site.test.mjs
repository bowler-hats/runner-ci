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
  const ids = [...page('## Notes\n\nx\n\n## Notes\n\ny\n\n## Notes').matchAll(/<h2 id="([^"]+)"/g)].map((m) => m[1]).filter((id) => !id.endsWith('-h'));
  assert.deepEqual(ids, ['notes', 'notes-2', 'notes-3']);
});

test('page: the generated-block markers disappear', () => {
  assert.doesNotMatch(page('<!-- BEGIN GENERATED: x -->\nA\n<!-- END GENERATED: x -->'), /GENERATED|&lt;!--/);
});
