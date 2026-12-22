'use strict';
// Локальный сервер хаба (только 127.0.0.1): страницы окон, данные для вкладки «Награды экспедиции» и API хаба.
// Защита от чужих сайтов: проверка Host (DNS rebinding) и Origin; изменяющие запросы принимаются только как application/json
// или image/*, такие запросы с чужой страницы потребовали бы preflight и были бы заблокированы браузером.

const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const Evaluate = require('../public/evaluate');
const I18n = require('../public/i18n');
const { Hub } = require('./hub');
const { ICON_HOST } = require('./trade-data');
const { iconKey, ritualCatalog, ritualLabels } = require('./ritual-prices');
const { LANGS } = require('./lang');
const { readRewards } = require('./reward-scan');
const { describe, summary, isExternal, makeProbe } = require('./errors');

// Открывать можно только страницы трейда (на любом языке игры) и PoE2DB
const TRADE_HOSTS = new Set(Object.values(LANGS).map((l) => l.host));
function allowedLink(u, repo) {
  let url;
  try { url = new URL(u); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.host === 'www.pathofexile.com' && url.pathname === '/news') return true;
  if (repo && url.host === 'github.com' && url.pathname === `/${repo}/releases`) return true; // страница новой версии
  return (TRADE_HOSTS.has(url.host) && url.pathname.startsWith('/trade2/')) || (url.host === 'poe2db.tw' && url.pathname.startsWith('/us/'));
}

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp' };
const MAX_IMAGE = 20 * 1024 * 1024;
const MAX_JSON = 256 * 1024;

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// services: { ninja, rewards, hub, settings, data (TradeData), dataDir }
// actions:  { applySettings(patch) → {settings, hotkeys}, hotkeyState() → {...}, popup(action, payload), closeHub(), openExternal(url) }
function createServer({ services, actions = {} }) {
  const { ninja, rewards, hub, settings, data, dataDir } = services;
  const doFetch = services.fetchImpl || ((...a) => fetch(...a));
  const iconDir = path.join(dataDir, 'icons');
  let port = 0;
  let scanBusy = false;
  const probe = services.probe || makeProbe();
  const knownIcons = new Map(); // ключ картинки → адрес (для лиги, выбранной на странице)
  const clients = new Set();

  hub.on((ev) => {
    const msg = `data: ${JSON.stringify({ type: ev.type, entry: Hub.view(ev.entry) })}\n\n`;
    for (const res of clients) res.write(msg);
  });

  const hostOk = (h) => h === `127.0.0.1:${port}` || h === `localhost:${port}`;
  const originOk = (o) => !o || o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}`;

  async function vocabFor(league) {
    const snap = await ninja.get(league);
    return { snap, vocab: Evaluate.vocab(snap.items, rewards.get().items) };
  }

  function staticFile(res, name) {
    const ext = path.extname(name);
    const file = path.join(PUBLIC, name);
    if (!TYPES[ext] || path.dirname(file) !== PUBLIC || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[ext], 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(file));
  }

  // Иконка валюты: берётся с CDN игры один раз и хранится на диске (несколько килобайт на иконку)
  async function icon(res, id) {
    const file = path.join(iconDir, id + '.png');
    let buf = null;
    try { buf = fs.readFileSync(file); } catch { /* ещё не скачана */ }
    if (!buf) {
      await data.ready().catch(() => {});
      const url = data.currencyImage && data.currencyImage.get(id);
      if (!url || !url.startsWith(ICON_HOST + '/')) { res.writeHead(404); return res.end('no icon'); }
      const r = await doFetch(url, { headers: { 'User-Agent': (services.client && services.client.userAgent) || 'DivOrNot' }, signal: AbortSignal.timeout(15000) });
      const type = (r.headers.get('content-type') || '');
      if (!r.ok || !type.startsWith('image/')) { res.writeHead(404); return res.end('no icon'); }
      buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 200 * 1024) { res.writeHead(404); return res.end('too big'); }
      fs.mkdirSync(iconDir, { recursive: true });
      fs.writeFileSync(file, buf);
    }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
    return res.end(buf);
  }

  // Картинка предмета по данным poe.ninja (для узнавания наград ритуала): берётся один раз и хранится на диске
  async function ninjaIcon(res, key) {
    const snap = await ninja.get(settings.get().league);
    const item = knownIcons.has(key) ? { icon: knownIcons.get(key) } : key.startsWith('u-')
      ? ninja.cachedUniques(snap.league).find((i) => i.icon && iconKey(i.icon) === key)
      : (snap.items || []).find((i) => i.slug === key && i.icon);
    if (!item || !/^https:\/\/(assets\.poe\.ninja|web\.poecdn\.com)\//.test(item.icon)) { res.writeHead(404); return res.end('no icon'); }
    const file = path.join(iconDir, 'n-' + crypto.createHash('sha1').update(item.icon).digest('hex'));
    let buf = null;
    try { buf = fs.readFileSync(file); } catch { /* ещё не скачана */ }
    if (!buf) {
      const r = await doFetch(item.icon, { headers: { 'User-Agent': ninja.ua || 'DivOrNot' }, signal: AbortSignal.timeout(15000) }); // зависшая картинка не должна держать оценку
      if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image/')) { res.writeHead(404); return res.end('no icon'); }
      buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 500 * 1024) { res.writeHead(404); return res.end('too big'); }
      fs.mkdirSync(iconDir, { recursive: true });
      fs.writeFileSync(file, buf);
    }
    const webp = buf.slice(8, 12).toString() === 'WEBP';
    res.writeHead(200, { 'Content-Type': webp ? 'image/webp' : 'image/png', 'Cache-Control': 'public, max-age=86400' });
    return res.end(buf);
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!hostOk(req.headers.host)) { res.writeHead(403); return res.end('forbidden'); }
      const url = new URL(req.url, 'http://localhost');
      const p = url.pathname;

      if (req.method === 'GET') {
        if (p === '/') return staticFile(res, 'hub.html');
        // язык интерфейса для страниц окон
        if (p === '/ui-lang.js') { res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store' }); return res.end(`I18n.setLang(${JSON.stringify(I18n.lang)});`); }
        const im = p.match(/^\/icon\/([a-z0-9-]{1,60})$/);
        if (im) return await icon(res, im[1]);
        const ni = p.match(/^\/ninja-icon\/([^/]{1,120})$/);
        if (ni) return await ninjaIcon(res, decodeURIComponent(ni[1]));
        if (p === '/sample.webp') { res.writeHead(200, { 'Content-Type': 'image/webp' }); return res.end(fs.readFileSync(path.join(ROOT, 'samples', 'runeshape-list.webp'))); }
        if (p === '/sample-ritual.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(fs.readFileSync(path.join(ROOT, 'samples', 'ritual.png'))); }
        if (p === '/api/hub/version') {
          const u = services.updates;
          if (!u) return json(res, 200, { state: 'off', current: '' });
          return json(res, 200, (!url.searchParams.has('fresh') && u.last()) || await u.check());
        }
        if (p === '/api/status') return json(res, 200, summary(await probe()));
        if (p === '/api/prices') return json(res, 200, await ninja.get(url.searchParams.get('league') || settings.get().league));
        if (p === '/api/rewards') return json(res, 200, rewards.get());
        if (p === '/api/hub/state') {
          const snap = await ninja.get(settings.get().league).catch(() => null);
          return json(res, 200, {
            settings: settings.get(),
            hotkeys: actions.hotkeyState ? actions.hotkeyState() : {},
            history: hub.history.map(Hub.view),
            leagues: snap ? snap.leagues : [],
            league: snap ? snap.league : '',
            tradeData: { fetchedAt: data.fetchedAt, error: data.error },
          });
        }
        if (p === '/api/hub/events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
          res.write(': connected\n\n');
          clients.add(res);
          req.on('close', () => clients.delete(res));
          return;
        }
        if (/^\/[\w.-]+$/.test(p)) return staticFile(res, p.slice(1));
        res.writeHead(404);
        return res.end('not found');
      }

      if (req.method === 'POST') {
        if (!originOk(req.headers.origin)) { res.writeHead(403); return res.end('forbidden origin'); }
        const mime = String(req.headers['content-type'] || '');

        // Награды экспедиции: картинка → подписи
        if (p === '/api/scan') {
          if (!mime.startsWith('image/')) return json(res, 415, { error: 'Нужна картинка (PNG, JPEG, WebP, BMP)' });
          if (scanBusy) return json(res, 429, { error: 'Распознавание уже идёт, подожди секунду' });
          scanBusy = true;
          try {
            const buffer = await readBody(req, MAX_IMAGE);
            const league = url.searchParams.get('league') || settings.get().league;
            const thr = Number(url.searchParams.get('thr')) || 0;
            const { snap } = await vocabFor(league);
            if (!snap.items.length) return json(res, 503, { error: 'Цены ещё загружаются, повтори через несколько секунд' });
            const read = await readRewards({ buffer, mime, items: snap.items, rewards: rewards.get().items, tmpDir: path.join(dataDir, 'tmp'), data: services.data, dataFor: services.dataFor, aliases: rewards.aliases && ((lang) => rewards.aliases(lang)) });
            const { scan, grid } = read;
            // окно ритуала: названий в нём нет, поэтому предметы по картинкам узнаёт сама страница.
            // Если не прочиталось ни одной награды, страница всё равно ищет сетку ритуала (подписи могли быть на другом языке)
            let ritual;
            if (grid || !read.matches) {
              const cat = await ritualCatalog(ninja, snap.league);
              for (const r of cat.refs) knownIcons.set(r.key, r.icon);
              ritual = { grid, refs: cat.keys };
              if (grid) return json(res, 200, { ...scan, league: snap.league, ritual });
            }
            const trade = services.rewardPrices;
            if (trade) trade.want(snap.league, Evaluate.run(scan.ocrs, read.vocab, {}).rows.filter((r) => r.item && !r.priced).map((r) => r.item.english || r.item.name));
            const ev = Evaluate.run(scan.ocrs, read.vocab, { thr, ...(trade ? trade.options(snap.league) : {}) });
            const rows = ev.rows.map((r) => ({ ...Evaluate.labelText(r), i: r.i, x: r.ln.x, y: r.ln.y, w: r.ln.w, h: r.ln.h, name: r.item ? r.item.name : null }));
            return json(res, 200, { ...scan, league: snap.league, lang: read.lang, localized: read.localized, ritual, result: { rows, bestIndex: ev.bestIndex } });
          } finally {
            scanBusy = false;
          }
        }

        if (!mime.startsWith('application/json')) return json(res, 415, { error: 'Нужен application/json' });
        let body = {};
        try { body = JSON.parse((await readBody(req, MAX_JSON)).toString('utf8') || '{}'); } catch { return json(res, 400, { error: 'Некорректный JSON' }); }

        // Награды ритуала: узнанное страницей → подписи с ценами
        if (p === '/api/ritual-labels') {
          if (!Array.isArray(body.found) || body.found.length > 200) return json(res, 400, { error: 'Некорректный список' });
          const cat = await ritualCatalog(ninja, String(body.league || settings.get().league));
          return json(res, 200, ritualLabels(body.found, cat.refs, { exDiv: cat.exDiv, thr: Number(body.thr) || 0 }));
        }
        if (p === '/api/hub/check') {
          if (typeof body.text !== 'string' || !body.text.trim()) return json(res, 400, { error: 'Пустой текст' });
          const entry = await hub.check(body.text.slice(0, 20000), { source: 'manual' });
          return json(res, 200, Hub.view(entry));
        }
        if (p === '/api/hub/search') {
          const entry = await hub.search(Number(body.id), body.selection);
          return entry ? json(res, 200, Hub.view(entry)) : json(res, 404, { error: 'Запись не найдена' });
        }
        if (p === '/api/hub/settings') {
          const out = actions.applySettings ? await actions.applySettings(body) : { settings: settings.set(body) };
          return json(res, 200, out);
        }
        if (p === '/api/hub/popup') {
          if (actions.popup) actions.popup(String(body.action), body);
          return json(res, 200, { ok: true });
        }
        if (p === '/api/hub/close') {
          if (actions.closeHub) actions.closeHub();
          return json(res, 200, { ok: true });
        }
        if (p === '/api/hub/open') {
          const u = String(body.url || '');
          if (!allowedLink(u, services.updates && services.updates.repo)) return json(res, 400, { error: 'Можно открывать только страницы трейда и PoE2DB' });
          if (actions.openExternal) actions.openExternal(u);
          return json(res, 200, { ok: true });
        }
        res.writeHead(404);
        return res.end('not found');
      }

      res.writeHead(405);
      res.end();
    } catch (e) {
      if (!isExternal(e)) return json(res, e.status || 502, { error: e.message });
      const problem = await describe(e, { probe });
      json(res, 502, { error: `${problem.title}. ${problem.text}`, problem });
    }
  });

  return {
    server,
    listen(wantedPort = 0) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(wantedPort, '127.0.0.1', () => { port = server.address().port; resolve(port); });
      });
    },
    get port() { return port; },
    close() { for (const c of clients) c.end(); server.close(); },
  };
}

module.exports = { createServer };
