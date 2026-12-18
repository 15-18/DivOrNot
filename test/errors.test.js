'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { describe, summary, makeProbe, networkCode, isExternal } = require('../src/errors');
const { TradeClient } = require('../src/trade-client');
const { Hub } = require('../src/hub');

const netError = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
const probeOf = (status) => async () => ['trade', 'ninja', 'wiki', 'rewards'].map((service) => ({ service, ok: status[service] === 200, status: status[service] || 0, code: status[service] ? null : 'ENOTFOUND', ms: 5 }));
const ALL_OK = { trade: 200, ninja: 200, wiki: 200, rewards: 200 };
const failing = (status, body) => new TradeClient({ sleep: async () => {}, fetchImpl: async () => ({ status, ok: false, headers: { get: (k) => (k === 'retry-after' ? '60' : null) }, text: async () => body || '' }) });
const tradeError = (status, body) => failing(status, body).get('data/stats').then(() => null, (e) => e);

test('ошибки сайта: техработы, сбой, лимит, отказ и непринятый запрос различаются', async () => {
  const cases = [[503, '', 'site', /технические работы/], [502, '', 'site', /временно не отвечает/], [500, '<h1>Down for maintenance</h1>', 'site', /технические работы/], [429, '', 'limit', /Слишком много/], [403, '', 'unknown', /отклонил/], [400, '{"error":{"message":"Invalid query"}}', 'app', /не принял/]];
  for (const [status, body, side, title] of cases) {
    const p = await describe(await tradeError(status, body));
    assert.equal(p.side, side, 'HTTP ' + status);
    assert.match(p.title, title);
    assert.match(p.detail, new RegExp('HTTP ' + status));
  }
  assert.match((await describe(await tradeError(429))).text, /60 с/);
});

test('нет связи: «нет интернета» только когда не отвечает никто', async () => {
  const e = Object.assign(netError('ENOTFOUND'), { service: 'trade' });
  assert.equal(networkCode(e), 'ENOTFOUND');
  const off = await describe(e, { probe: probeOf({}) });
  assert.deepEqual([off.side, off.title], ['you', 'Нет интернета на этом компьютере']);
  const one = await describe(e, { probe: probeOf({ ...ALL_OK, trade: 0 }) });
  assert.equal(one.side, 'unknown');
  assert.match(one.text, /Другие сайты отвечают/);
  assert.equal((await describe(Object.assign(netError('CERT_HAS_EXPIRED'), { service: 'ninja' }))).side, 'you');
  const client = new TradeClient({ fetchImpl: async () => { throw netError('ECONNRESET'); } });
  assert.equal(networkCode(await client.get('x').catch((x) => x)), 'ECONNRESET');
  assert.equal(isExternal(new Error('Некорректный JSON')), false);
});

test('проверка связи: общий вывод и кэш ответа', async () => {
  assert.equal(summary(await probeOf(ALL_OK)()).verdict.side, 'ok');
  assert.equal(summary(await probeOf({ ...ALL_OK, trade: 503 })()).verdict.side, 'site');
  assert.equal(summary(await probeOf({})()).verdict.side, 'you');
  let calls = 0;
  const probe = makeProbe({ fetchImpl: async () => { calls++; return { status: 200, text: async () => '' }; } });
  await probe();
  await probe();
  assert.equal(calls, 4);
});

test('хаб отдаёт окну объяснение вместо сырой ошибки', async () => {
  const error = await tradeError(503);
  const hub = new Hub({ checker: { analyze: async () => ({ item: { name: 'x', lang: 'en' }, kind: 'currency', mods: [], lang: 'en' }), price: async () => { throw error; } } });
  const entry = await hub.check('Rarity: Currency\nDivine Orb');
  assert.equal(entry.state, 'error');
  assert.equal(entry.problem.side, 'site');
  assert.equal(entry.error, entry.problem.title);
});

test('хаб: новая проверка отменяет прежнюю, ждущую лимит, и показывает отсчёт', async () => {
  let t = 0, first = true;
  const clock = { now: () => t, sleep: (ms) => new Promise((r) => setImmediate(() => { t += ms; r(); })) };
  const client = new TradeClient({ ...clock, fetchImpl: async () => {
    if (!first) return { status: 200, ok: true, headers: { get: () => null }, text: async () => '{}' };
    first = false;
    return { status: 429, ok: false, headers: { get: (k) => (k === 'retry-after' ? '60' : null) }, text: async () => '' };
  } });
  const checker = { analyze: async () => ({ item: { name: 'x', lang: 'en' }, kind: 'currency', mods: [], lang: 'en' }), price: async (_a, { ctl }) => client.search('L', {}, undefined, ctl) };
  const hub = new Hub({ checker });
  let waited = null;
  const started = new Promise((done) => hub.on(({ entry }) => { if (entry.wait) { waited = entry.wait.reason; done(); } }));
  const a = hub.check('Rarity: Currency\nA');
  await started;
  const b = hub.check('Rarity: Currency\nB');
  assert.deepEqual([(await a).state, (await b).state], ['cancelled', 'done']);
  assert.equal(waited, 'ban');
});

test('лиги трейда и poe.ninja объединяются, лиги без трейда помечены', () => {
  const { mergeLeagues } = require('../src/ninja');
  const ninja = [{ id: 'New', name: 'New' }, { id: 'Old', name: 'Old' }];
  assert.deepEqual(mergeLeagues(ninja, []), ninja);
  const out = mergeLeagues(ninja, [{ id: 'New', text: 'New' }, { id: 'Fresh', text: 'Fresh' }]);
  assert.deepEqual(out.map((l) => [l.id, l.trade]), [['New', true], ['Fresh', true], ['Old', false]]);
});
