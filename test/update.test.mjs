import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import update from '../src/update.js';

const { createUpdates, isNewer, versionOf } = update;
const DAY = 24 * 60 * 60 * 1000;

function setup(answer, current = '1.2.0') {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pdfpp-update-')), 'update.json');
  const t = { asked: 0, time: 1e12, answer, file };
  const make = () =>
    createUpdates({
      current,
      file: () => file,
      now: () => t.time,
      fetch: async () => {
        t.asked += 1;
        if (t.answer instanceof Error) throw t.answer;
        return { ok: !t.answer.status, json: async () => t.answer, ...t.answer };
      },
    });
  return { t, make, u: make() };
}

test('versions are compared as numbers', () => {
  assert.equal(versionOf('v1.2.0'), '1.2.0');
  for (const bad of ['1.2', 'v1.2.0-beta', '', null, 'latest', {}]) assert.equal(versionOf(bad), null);
  assert.ok(isNewer('1.10.0', '1.9.9') && isNewer('2.0.0', '1.99.0') && isNewer('v1.2.1', '1.2.0'));
  assert.ok(!isNewer('1.2.0', '1.2.0') && !isNewer('1.1.9', '1.2.0') && !isNewer(null, '1.2.0'));
});

test('a newer version is told, and asked for once a day', async () => {
  const { t, u, make } = setup({ tag_name: 'v1.3.0' });
  assert.equal(u.notice(), null);
  assert.equal(await u.look(), '1.3.0');
  assert.equal(await u.look(), '1.3.0');
  assert.equal(await make().look(), '1.3.0'); // the next start
  assert.equal(t.asked, 1);
  t.time += DAY;
  await u.look();
  assert.equal(t.asked, 2);
});

test('the same or an older version is not', async () => {
  for (const tag of ['v1.2.0', 'v1.1.0']) assert.equal(await setup({ tag_name: tag }).u.look(), null);
  // updated since: the kept answer is no longer newer
  const { t, u } = setup({ tag_name: 'v1.3.0' });
  await u.look();
  const after = createUpdates({ current: '1.3.0', file: () => t.file, now: () => t.time, fetch: () => assert.fail('asked') });
  assert.equal(await after.look(), null);
});

test('a skipped version stays quiet, the one after it does not', async () => {
  const { t, u, make } = setup({ tag_name: 'v1.3.0' });
  await u.look();
  await u.skip('1.3.0');
  assert.equal(make().notice(), null);
  assert.deepEqual(await u.check(), { latest: '1.3.0', newer: true }); // asked by the person
  t.answer = { tag_name: 'v1.4.0' };
  t.time += DAY;
  assert.equal(await make().look(), '1.4.0');
});

test('turned off, it never asks by itself', async () => {
  const { t, u, make } = setup({ tag_name: 'v1.3.0' });
  await u.setAuto(false);
  assert.equal(await make().look(), null);
  assert.equal(t.asked, 0);
  assert.equal(make().isAuto(), false);
});

test('no answer: quiet by itself, an error when asked for, and tried again', async () => {
  for (const bad of [new Error('offline'), { status: 403 }, { tag_name: 'nightly' }]) {
    const { t, u } = setup(bad);
    assert.equal(await u.look(), null);
    await assert.rejects(u.check());
    t.answer = { tag_name: 'v1.3.0' };
    assert.equal(await u.look(), '1.3.0');
  }
});
