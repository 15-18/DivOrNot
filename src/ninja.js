'use strict';
// Клиент публичного экономического API poe.ninja для PoE2 с кэшем.
// Правила сайта (https://poe.ninja/docs/api): отвечать кэшируется ~5-10 минут, данные PoE2 обновляются примерно раз в час,
// нужен описательный User-Agent, запросы умеренные. Поэтому: условные запросы по ETag, пауза между запросами,
// не чаще раза в TTL на категорию, а при ошибке отдаётся последний кэш.

const fs = require('fs');
const path = require('path');

const BASE = 'https://poe.ninja/poe2/api/economy';
// Порядок важен: нужные категории грузятся первыми, страница показывает то, что уже загрузилось.
const DEFAULT_TYPES = [
  'Currency', 'Expedition', 'Runes', 'SoulCores', 'Essences', 'Ritual', 'Fragments', 'Idols',
  'UncutGems', 'LineageSupportGems', 'Abyss', 'Delirium', 'Breach', 'Verisium', 'Forgemarks',
];

// Разделы с уникальными предметами; идём по порядку, пока не найдём все нужные названия
const UNIQUE_TYPES = ['UniqueArmours', 'UniqueWeapons', 'UniqueAccessories', 'UniqueJewels', 'UniqueFlasks', 'UniqueCharms', 'UniqueSanctumRelics', 'UniqueTablets'];

// Ответ раздела уникальных предметов → [{ name, base, div, listings, corrupted }]
function parseUniques(json) {
  const core = json.core || {};
  const toDiv = core.primary === 'divine' || !core.primary ? 1 : (core.rates && core.rates.divine) || null;
  return (json.lines || []).map((l) => ({
    name: l.name, base: l.baseType, listings: l.listingCount ?? null, corrupted: !!l.corrupted,
    div: toDiv != null && l.primaryValue != null ? l.primaryValue * toDiv : null,
    ...(l.icon ? { icon: l.icon } : {}), // картинка: по ней уник узнаётся в окне ритуала
  }));
}

const UNIQUE_VERSION = 2; // то же для разделов уникальных предметов
const CATALOG_TYPES = ['UniqueArmours', 'UniqueWeapons', 'UniqueAccessories', 'UniqueJewels', 'UniqueFlasks', 'UniqueCharms']; // то, что может предложить ритуал
const RETRY_MS = 60 * 1000; // пауза перед повторной загрузкой после ошибки
const CACHE_VERSION = 2; // меняется, когда в кэше появляются новые поля

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const prettify = (slug) => slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

function parseOverview(type, json) {
  const meta = new Map();
  for (const i of [...((json.core && json.core.items) || []), ...(json.items || [])]) meta.set(i.id, i);
  const unit = (json.core && json.core.primary) || 'divine';
  return (json.lines || []).map((l) => {
    const m = meta.get(l.id);
    return {
      slug: l.id,
      name: (m && m.name) || prettify(l.id),
      category: type,
      value: l.primaryValue,
      unit,
      volume: l.volumePrimaryValue ?? null,
      change: l.sparkline && l.sparkline.totalChange != null ? l.sparkline.totalChange : null,
      ...(m && m.image ? { icon: new URL(m.image, 'https://assets.poe.ninja').href } : {}), // картинка предмета: по ней узнаются награды ритуала
    };
  });
}

class Ninja {
  constructor(o = {}) {
    this.dir = o.dataDir || null; // null: без записи на диск (для тестов)
    this.ua = o.userAgent || 'poe2-reward-prices/0.1 (personal tool)';
    this.fetch = o.fetchImpl || fetch;
    this.spacingMs = o.spacingMs ?? 1500;
    this.ttlMs = o.ttlMs ?? 10 * 60 * 1000; // столько poe.ninja сам разрешает кэшировать (max-age=600)
    this.failedAt = new Map(); // лига → когда обновление последний раз не удалось
    this.catalogs = new Map(); // лига → идущая сейчас загрузка уников
    this.types = o.types || DEFAULT_TYPES;
    this.now = o.now || Date.now;
    this.cache = this._load();
    this.inflight = new Map();
    this.lastErrors = [];
  }

  _file() {
    return path.join(this.dir, 'cache.json');
  }

  _load() {
    if (!this.dir) return { leagues: null, overview: {} };
    try {
      return JSON.parse(fs.readFileSync(this._file(), 'utf8'));
    } catch {
      return { leagues: null, overview: {} };
    }
  }

  _save() {
    if (!this.dir) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this._file() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.cache));
    fs.renameSync(tmp, this._file());
  }

  async _get(url, etag) {
    const headers = { 'User-Agent': this.ua, Accept: 'application/json' };
    if (etag) headers['If-None-Match'] = etag;
    let r;
    try {
      r = await this.fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    } catch (e) {
      throw this._failed(Object.assign(e, { service: 'ninja' }));
    }
    if (r.ok || r.status === 304) this.lastError = null;
    if (r.status === 304) return { notModified: true };
    if (!r.ok) throw this._failed(Object.assign(new Error(`HTTP ${r.status}`), { status: r.status, service: 'ninja' }));
    return { json: await r.json(), etag: r.headers.get('etag') };
  }

  // последняя ошибка poe.ninja: по ней объясняется, почему цен нет
  _failed(e) {
    this.lastError = e;
    return e;
  }

  async leagues() {
    const c = this.cache.leagues;
    if (c && this.now() - c.ts < this.ttlMs) return c.list;
    try {
      const { json } = await this._get(`${BASE}/leagues`);
      this.cache.leagues = { list: json.map((l) => ({ id: l.id, name: l.name })), ts: this.now() };
      this._save();
    } catch (e) {
      if (!c) throw e; // кэша нет — отдать нечего
    }
    return this.cache.leagues.list;
  }

  // Обновляет устаревшие категории лиги по одной. Свежие категории (моложе TTL) не трогает.
  refresh(league) {
    if (this.inflight.has(league)) return this.inflight.get(league);
    const p = (async () => {
      const errors = [];
      for (const type of this.types) {
        const key = `${league}|${type}`;
        const c = this.cache.overview[key];
        if (c && c.v === CACHE_VERSION && this.now() - c.ts < this.ttlMs) continue;
        try {
          const url = `${BASE}/exchange/current/overview?league=${encodeURIComponent(league)}&type=${type}`;
          const res = await this._get(url, c && c.v === CACHE_VERSION ? c.etag : undefined);
          if (res.notModified && c) c.ts = this.now();
          else this.cache.overview[key] = { items: parseOverview(type, res.json), ts: this.now(), etag: res.etag, v: CACHE_VERSION };
        } catch (e) {
          errors.push(`${type}: ${e.message}`);
        }
        this._save();
        await sleep(this.spacingMs);
      }
      this.lastErrors = errors;
      if (errors.length) this.failedAt.set(league, this.now());
      else this.failedAt.delete(league);
    })().finally(() => this.inflight.delete(league));
    this.inflight.set(league, p);
    return p;
  }

  // Цены уникальных предметов по названиям. Из нескольких вариантов берётся не осквернённый с наибольшим числом
  // предложений; осквернённый только когда другого нет (часть самоцветов падает сразу осквернёнными).
  async uniques(league, names) {
    const wanted = new Set(names);
    const found = new Map();
    found.updatedAt = null; // самое старое время среди просмотренных разделов
    if (!wanted.size) return found;
    for (const type of UNIQUE_TYPES) {
      const c = await this._uniqueSection(league, type);
      if (!c) continue; // раздел не загрузился: цен из него не будет
      found.updatedAt = found.updatedAt == null ? c.ts : Math.min(found.updatedAt, c.ts);
      for (const r of c.rows) {
        if (!wanted.has(r.name) || r.div == null) continue;
        const prev = found.get(r.name);
        const better = !prev || (prev.corrupted && !r.corrupted) || (!!prev.corrupted === r.corrupted && (r.listings || 0) > (prev.listings || 0));
        if (better) found.set(r.name, { div: r.div, listings: r.listings, ...(r.corrupted ? { corrupted: true } : {}) });
      }
      if (found.size === wanted.size) break;
    }
    return found;
  }

  // Раздел уникальных предметов: из кэша, а устаревший сначала перечитывается. При ошибке отдаётся прежний.
  async _uniqueSection(league, type) {
    if (!this.cache.uniques) this.cache.uniques = {};
    const key = `${league}|${type}`;
    let c = this.cache.uniques[key];
    const current = c && c.v === UNIQUE_VERSION;
    if (current && this.now() - c.ts < this.ttlMs) return c;
    try {
      const url = `${BASE}/stash/current/item/overview?league=${encodeURIComponent(league)}&type=${type}`;
      const res = await this._get(url, current ? c.etag : undefined);
      if (res.notModified && c) c.ts = this.now();
      else c = this.cache.uniques[key] = { rows: parseUniques(res.json), ts: this.now(), etag: res.etag, v: UNIQUE_VERSION };
      this._save();
      await sleep(this.spacingMs);
    } catch {
      // остаётся прежний раздел, если он есть
    }
    return c;
  }

  // Все уникальные предметы, которые может предложить ритуал
  uniqueCatalog(league) {
    if (!this.catalogs.has(league)) {
      const p = (async () => {
        for (const type of CATALOG_TYPES) await this._uniqueSection(league, type);
        return { rows: this.cachedUniques(league) };
      })().finally(() => this.catalogs.delete(league));
      this.catalogs.set(league, p);
    }
    return this.catalogs.get(league);
  }

  // То, что уже загружено (без обращения к сети)
  cachedUniques(league) {
    return CATALOG_TYPES.flatMap((type) => (this.cache.uniques && this.cache.uniques[`${league}|${type}`]?.rows) || []);
  }

  snapshot(league) {
    const items = [];
    let oldest = Infinity;
    const missing = [];
    for (const type of this.types) {
      const c = this.cache.overview[`${league}|${type}`];
      if (!c) {
        missing.push(type);
        continue;
      }
      items.push(...c.items);
      if (c.v !== CACHE_VERSION) missing.push(type); // кэш прошлой версии программы: перечитать
      oldest = Math.min(oldest, c.ts);
    }
    return { items, updatedAt: items.length ? oldest : null, missing };
  }

  // Для оценки: устаревшие цены сначала обновляются (ожидание не дольше waitMs) и только потом отдаются.
  // Если обновление недавно не удалось, не ждёт и отдаёт то, что есть: возраст данных виден в окне.
  async current(league, { waitMs = 30000 } = {}) {
    const r = await this.get(league);
    if (!r.refreshing || this.now() - (this.failedAt.get(r.league) ?? -Infinity) < this.ttlMs) return r;
    let timer;
    await Promise.race([this.refresh(r.league).catch(() => {}), new Promise((done) => { timer = setTimeout(done, waitMs); })]);
    clearTimeout(timer);
    return this.get(r.league);
  }

  // Никогда не ждёт сеть для данных: отдаёт кэш и при необходимости запускает обновление в фоне.
  async get(league) {
    const own = await this.leagues();
    const list = mergeLeagues(own, this.tradeLeagues ? this.tradeLeagues() : []);
    const id = list.some((l) => l.id === league) ? league : own[0].id; // по умолчанию текущая лига poe.ninja
    const snap = this.snapshot(id);
    const stale = !snap.items.length || snap.missing.length || this.now() - snap.updatedAt > this.ttlMs;
    const failed = this.now() - (this.failedAt.get(id) ?? -Infinity) < RETRY_MS; // после неудачи не долбим сайт
    if (stale && !failed) this.refresh(id).catch(() => {});
    return { league: id, leagues: list, ...snap, refreshing: this.inflight.has(id), errors: this.lastErrors };
  }
}

// Лиги официального трейда и poe.ninja вместе: новая лига видна, откуда бы она ни пришла раньше.
// trade: false означает, что лиги нет на трейде и вещи в ней не оценить.
function mergeLeagues(ninja, trade) {
  if (!trade || !trade.length) return ninja;
  const onTrade = new Set(trade.map((l) => l.id));
  return [
    ...trade.map((l) => ({ id: l.id, name: l.text || l.id, trade: true })),
    ...ninja.filter((l) => !onTrade.has(l.id)).map((l) => ({ ...l, trade: false })),
  ];
}

module.exports = { Ninja, parseOverview, parseUniques, mergeLeagues, DEFAULT_TYPES };
