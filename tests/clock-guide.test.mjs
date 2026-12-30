// The guide's section 8 (clock) says what the code does: the default grace time, the zones, the duplicates rule, the three
// checks, the visibility of the App. These tests keep prose and code from drifting apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readConfig } from '../images/clock/config.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const guide = read('GUIDE.md');
const section = guide.slice(guide.indexOf('## 8. Clock'), guide.indexOf('## What the stack guarantees'));

test('CLOCK_GRACE: the same default, 2 minutes, in the code, the compose, the example and the guide', () => {
  assert.equal(readConfig({ CLOCK_ORG: 'acme' }).grace, 120_000);
  assert.match(read('clock/docker-compose.yml'), /CLOCK_GRACE: \$\{CLOCK_GRACE:-2m\}/);
  assert.match(read('clock/.env.example'), /^# CLOCK_GRACE=2m$/m);
  assert.match(section, /\| `CLOCK_GRACE` \| `2m` \|/);
  assert.match(section, /2 minutes by default; at most half of the gap to the slot before/);
  assert.match(section, /late `schedule` runs of a served slot that this wait lets GitHub create are cancelled/);
});

test('guide: the App is private to the organization; another account needs it public, installed, and listed', () => {
  assert.match(section, /created \*\*private to the organization\*\*: it can only be installed there/);
  assert.doesNotMatch(section, /on any other account of `CLOCK_ACCOUNTS`/);
  assert.doesNotMatch(section, /private to the organization, but it can be installed elsewhere/);
  assert.match(section, /\*\*To serve another account\*\*.*the App must first be made public, because a private App can only be installed on the account that owns it/);
  assert.match(section, /\*\*Advanced\*\* in the left sidebar -> "Danger zone" -> \*\*Make public\*\*/);
  assert.match(section, /install the App on that account.*add the account to `CLOCK_ACCOUNTS`/);
  assert.match(section, /the clock ignores every installation of an account that is not in `CLOCK_ACCOUNTS`/);
});

test('guide: time zones (the rule of GitHub, and the written choice for a doubled time), duplicates rule, late rule, three checks', () => {
  assert.match(section, /`timezone:` with an IANA name/);
  assert.match(section, /advances to the first valid time, as GitHub documents \(a 2:30 schedule advances to 3:00\)/);
  assert.match(section, /exists twice.*not documented by GitHub.*first occurrence only/);
  assert.match(section, /every round for 10 minutes after the grace time of a slot, then every 5 minutes until the next slot/);
  assert.match(section, /two slots in a row went unserved.*second-last slot that is due/);
  assert.doesNotMatch(section, /two of its periods/);
  assert.match(section, /A launch is never retried\*\* on a network error, a timeout or a 5xx/);
  assert.match(section, /`clock-late`: success when nothing is late/);
  assert.match(section, /`clock-uncovered`: success when every scheduled workflow is covered/);
  assert.doesNotMatch(section, /A workflow file changed after a slot is not launched/);
});

test('guide (M-a, M-b): a fourth step sets the clock check once, after the first round; the install address takes the slug', () => {
  assert.match(section, /^4\. \*\*Healthchecks, once \(if you set `CLOCK_HC_PING_KEY`\)\.\*\* The `clock` check does not exist before the clock's first signal: after the first round/m);
  assert.match(section, /set its period and grace time \(for example 5 minutes and 30 minutes/);
  assert.match(section, /apps\/<slug>\/installations\/new/);
  assert.doesNotMatch(section, /apps\/<App name>/);
  assert.match(section, /the clock's page sends you there by itself/);
});

test('guide (N2, M-c, M-d): what -late and -uncovered report, and the known limit of the repeated hour', () => {
  assert.match(section, /the cancel of a duplicate that is refused, which has its own timer: a read that works does not reset it/);
  assert.match(section, /After six launch attempts for the same slot.*gives that slot up.*reported in `-late`.*until such a run appears or the next slot is served/);
  assert.match(section, /cancel of a duplicate that keeps failing/);
  assert.match(section, /Only a `schedule` or a `workflow_dispatch` run on the default branch counts/);
  assert.match(section, /no scheduled workflow seen any more/);
  assert.match(section, /a schedule written in another form than GitHub's documented one/);
  assert.match(section, /a key other than `cron:` and `timezone:` in a `schedule:` item/);
  assert.match(section, /\*\*Known limit:\*\* in that repeated hour.*cancels them if they are still queued or running.*not documented/);
});
