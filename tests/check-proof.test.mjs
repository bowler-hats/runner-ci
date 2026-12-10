// Temporary: a failing test that must turn the `check` job red; removed before the merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('deliberate failure: the check job must fail', () => assert.fail('deliberate failure'));
