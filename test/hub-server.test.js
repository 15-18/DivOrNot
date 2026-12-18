const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createServer } = require('../src/server');
const { Hub } = require('../src/hub');
const { Settings } = require('../src/settings');
const S = require('./fixtures/items');

function fakeChecker() {
  return {
    analyze: async (text) => (text.includes('Rarity') ? { kind: 'currency', item: { name: 'X', baseType: 'X', rarity: 'Currency' }, mods: [], selection: null, text } : null),
    price: async () => ({ source: 'ninja', totalDiv: 1, exDiv: 0.004, listings: [], notes: [] }),
  };
}

async function boot(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubsrv-'));
  const opened = [];
  const hub = new Hub({ checker: fakeChecker() });
  const settings = new Settings(dir);
  const services = { ninja: { get: async () => ({ league: 'L', leagues: ['L'], items: [] }) }, rewards: { get: () => ({ items: [] }) }, hub, settings, data: { fetchedAt: 1, error: null, ready: async () => {}, currencyImage: new Map([['exalted', 'https://web.poecdn.com/gen/image/x/exalted.png'], ['evil', 'https://evil.example/x.png']]) }, dataDir: dir, ...extra };
  const app = createServer({ services, actions: { openExternal: (u) => opened.push(u), hotkeyState: () => ({ price: true, scan: true }) } });
  const port = await app.listen(0);
  return { app, port, opened, hub, settings };
}

// Запрос с произвольными заголовками (fetch не даёт менять Host)
function raw(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('сервер: чужой Host и чужой Origin отклоняются', async () => {
  const { app, port } = await boot();
  try {
    assert.equal((await raw(port, { headers: { Host: 'evil.example' } })).status, 403);
    const post = (origin) => raw(port, { method: 'POST', path: '/api/hub/check', headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify({ text: S.currencyStack }) });
    assert.equal((await post('https://evil.example')).status, 403);
    assert.equal((await post(`http://127.0.0.1:${port}`)).status, 200);
  } finally { app.close(); }
});

test('сервер: POST принимает только JSON, мусор и пустой текст отклоняются', async () => {
  const { app, port } = await boot();
  try {
    const h = { Host: `127.0.0.1:${port}` };
    assert.equal((await raw(port, { method: 'POST', path: '/api/hub/check', headers: { ...h, 'Content-Type': 'text/plain' }, body: 'x' })).status, 415);
    assert.equal((await raw(port, { method: 'POST', path: '/api/hub/check', headers: { ...h, 'Content-Type': 'application/json' }, body: '{oops' })).status, 400);
    assert.equal((await raw(port, { method: 'POST', path: '/api/hub/check', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '  ' }) })).status, 400);
    assert.equal((await raw(port, { method: 'POST', path: '/api/scan', headers: { ...h, 'Content-Type': 'application/json' }, body: '{}' })).status, 415);
  } finally { app.close(); }
});

test('сервер: оценка предмета попадает в историю, не-предмет даёт понятную ошибку', async () => {
  const { app, port, hub } = await boot();
  try {
    const h = { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json' };
    const ok = JSON.parse((await raw(port, { method: 'POST', path: '/api/hub/check', headers: h, body: JSON.stringify({ text: S.currencyStack }) })).body);
    assert.equal(ok.state, 'done');
    assert.equal(ok._analysis, undefined); // служебные поля не уходят в окна
    const bad = JSON.parse((await raw(port, { method: 'POST', path: '/api/hub/check', headers: h, body: JSON.stringify({ text: S.notAnItem }) })).body);
    assert.equal(bad.state, 'error');
    assert.match(bad.error, /не предмет/);
    const state = JSON.parse((await raw(port, { path: '/api/hub/state', headers: { Host: `127.0.0.1:${port}` } })).body);
    assert.equal(state.history.length, 2);
    assert.equal(state.hotkeys.price, true);
    assert.equal(hub.history.length, 2);
  } finally { app.close(); }
});

test('сервер: открыть в браузере можно только страницу трейда', async () => {
  const { app, port, opened } = await boot();
  try {
    const h = { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json' };
    assert.equal((await raw(port, { method: 'POST', path: '/api/hub/open', headers: h, body: JSON.stringify({ url: 'https://evil.example/' }) })).status, 400);
    assert.equal((await raw(port, { method: 'POST', path: '/api/hub/open', headers: h, body: JSON.stringify({ url: 'file:///C:/Windows/System32/calc.exe' }) })).status, 400);
    assert.equal((await raw(port, { method: 'POST', path: '/api/hub/open', headers: h, body: JSON.stringify({ url: 'https://www.pathofexile.com/trade2/search/poe2/L/abc' }) })).status, 200);
    assert.deepEqual(opened, ['https://www.pathofexile.com/trade2/search/poe2/L/abc']);
  } finally { app.close(); }
});

test('сервер: статика только из public, обход каталога невозможен', async () => {
  const { app, port } = await boot();
  try {
    const h = { Host: `127.0.0.1:${port}` };
    assert.equal((await raw(port, { path: '/popup.html', headers: h })).status, 200);
    assert.equal((await raw(port, { path: '/..%2Fpackage.json', headers: h })).status, 404);
    assert.equal((await raw(port, { path: '/../package.json', headers: h })).status, 404);
    assert.equal((await raw(port, { path: '/hub.js', headers: h })).status, 404);
  } finally { app.close(); }
});

test('настройки: проверка значений и устойчивость к BOM', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'set-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), '\uFEFF{"scanHotkey":"F9","popupSeconds":9999,"priceHotkey":"rm -rf /"}');
  const s = new Settings(dir);
  assert.equal(s.get().scanHotkey, 'F9');
  assert.equal(s.get().popupSeconds, 300); // верхняя граница
  assert.equal(s.get().priceHotkey, 'Ctrl+D'); // недопустимая запись отброшена
  assert.equal(s.set({ thr: -5 }).thr, 0);
});

test('иконки валюты: берутся с CDN игры один раз и кэшируются, чужие адреса и мусорные id отклоняются', async () => {
  let fetched = 0;
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const fetchImpl = async (url) => { fetched++; return { ok: true, headers: { get: () => 'image/png' }, arrayBuffer: async () => png }; };
  const { app, port } = await boot({ fetchImpl });
  try {
    const h = { Host: `127.0.0.1:${port}` };
    const a = await raw(port, { path: '/icon/exalted', headers: h });
    assert.equal(a.status, 200);
    const b = await raw(port, { path: '/icon/exalted', headers: h });
    assert.equal(b.status, 200);
    assert.equal(fetched, 1); // второй раз из кэша на диске
    assert.equal((await raw(port, { path: '/icon/evil', headers: h })).status, 404); // не CDN игры
    assert.equal((await raw(port, { path: '/icon/unknown', headers: h })).status, 404);
    assert.equal((await raw(port, { path: '/icon/..%2f..%2fsettings', headers: h })).status, 404);
    assert.equal(fetched, 1);
  } finally { app.close(); }
});
