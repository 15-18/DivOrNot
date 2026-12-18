'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeUpdateCheck, isNewer } = require('../src/update');

const reply = (status, body) => async () => ({ status, ok: status < 400, json: async () => body });
const check = (fetchImpl, repo = 'owner/poe2-hub') => makeUpdateCheck({ repo, current: '0.1.0', fetchImpl }).check();

test('версии сравниваются по числам, а не по строкам', () => {
  assert.equal(isNewer('0.10.0', '0.9.0'), true);
  assert.equal(isNewer('v0.1.0', '0.1.0'), false);
  assert.equal(isNewer('0.1', '0.1.0'), false);
  assert.equal(isNewer('0.0.9', '0.1.0'), false);
});

test('свежая, устаревшая, без выпусков, сбой и не настроено', async () => {
  assert.equal((await check(reply(200, { tag_name: 'v0.1.0' }))).state, 'latest');
  const old = await check(reply(200, { tag_name: 'v0.2.0' }));
  assert.deepEqual([old.state, old.latest, old.current, old.url], ['old', '0.2.0', '0.1.0', 'https://github.com/owner/poe2-hub/releases']);
  assert.equal((await check(reply(404, {}))).state, 'none');
  assert.equal((await check(reply(403, {}))).state, 'error');
  assert.equal((await check(async () => { throw new Error('fetch failed'); })).error, 'нет связи с GitHub');
  let asked = 0;
  const off = await check(async () => { asked++; }, '');
  assert.deepEqual([off.state, asked], ['off', 0]);
});
