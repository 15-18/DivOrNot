'use strict';
const { t: T } = require('../public/i18n');
// Список всех наград Runeshape Combinations (экспедиция PoE2) с PoE2DB. Сайт стороннего сообщества, не GGG.
// Поведение: список кэшируется на диске, обновляется не чаще раза в TTL (3 часа), по ошибке остаётся последний
// список, страница с неожиданным форматом отвергается (чтобы сломавшаяся вёрстка не затёрла рабочий список).
// При каждом обновлении считается разница с прошлым списком: что добавили и что убрали (например, после патча).

const fs = require('fs');
const path = require('path');

const URL_DEFAULT = 'https://poe2db.tw/us/Runeshape_Combinations';
const MIN_ENTRIES = 200; // на странице сейчас 324; сильно меньше значит, что вёрстка изменилась

const decode = (s) => s
  .replace(/&amp;/g, '&').replace(/&#0*39;|&apos;|&#x27;/g, "'").replace(/&quot;/g, '"')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');

// «Lv70+» → {min:70,max:null}, «Lv65-74» → {min:65,max:74}
function parseTier(tier) {
  const m = /^Lv(\d+)(?:(\+)|-(\d+))?$/.exec(tier);
  if (!m) return { min: null, max: null };
  return { min: Number(m[1]), max: m[3] ? Number(m[3]) : null };
}

const keyOf = (e) => `${e.name}|${e.qty}|${e.tier}`;

// Страница содержит каждую награду два раза (общий список и по вкладкам, в разном порядке): убираем повторы.
function parseRewards(html) {
  const re = /class="default small">(Lv[^<]*)<\/span>/g;
  const seen = new Map();
  let m;
  while ((m = re.exec(html))) {
    const seg = html.slice(Math.max(0, m.index - 2500), m.index);
    const start = seg.lastIndexOf('<div><span');
    const end = seg.lastIndexOf('<span');
    if (start < 0 || end <= start) continue;
    let text = decode(seg.slice(start + 5, end).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    let qty = 1;
    let q;
    if ((q = /\sx(\d+)$/.exec(text))) { qty = Number(q[1]); text = text.slice(0, q.index).trim(); }
    else if ((q = /^(\d+)x\s+(.+)$/.exec(text))) { qty = Number(q[1]); text = q[2]; }
    if (!text) continue;
    const e = { name: text, qty, tier: m[1], ...parseTier(m[1]) };
    seen.set(keyOf(e), e);
  }
  return [...seen.values()];
}

function diff(oldItems, newItems) {
  const o = new Map(oldItems.map((e) => [keyOf(e), e]));
  const n = new Map(newItems.map((e) => [keyOf(e), e]));
  return {
    added: [...n].filter(([k]) => !o.has(k)).map(([, e]) => e),
    removed: [...o].filter(([k]) => !n.has(k)).map(([, e]) => e),
  };
}

class Rewards {
  constructor(o = {}) {
    this.dir = o.dataDir || null;
    this.url = o.url || URL_DEFAULT;
    this.ua = o.userAgent || 'poe2-reward-prices/0.1 (personal tool)';
    this.fetch = o.fetchImpl || fetch;
    this.ttlMs = o.ttlMs ?? 3 * 60 * 60 * 1000;
    this.retryMs = o.retryMs ?? 30 * 60 * 1000; // после ошибки пробуем снова не раньше, чем через это время
    this.now = o.now || Date.now;
    this.cache = this._load();
    this.inflight = null;
  }

  _file() { return path.join(this.dir, 'rewards.json'); }

  _load() {
    const empty = { items: [], fetchedAt: null, checkedAt: null, changes: [], error: null };
    if (!this.dir) return empty;
    try { return { ...empty, ...JSON.parse(fs.readFileSync(this._file(), 'utf8')) }; } catch { return empty; }
  }

  _save() {
    if (!this.dir) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this._file() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.cache));
    fs.renameSync(tmp, this._file());
  }

  _due() {
    const c = this.cache;
    if (!c.items.length) return !c.checkedAt || this.now() - c.checkedAt > this.retryMs;
    const wait = c.error ? this.retryMs : this.ttlMs;
    return this.now() - (c.checkedAt || 0) > wait;
  }

  async refresh() {
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      const c = this.cache;
      c.checkedAt = this.now();
      try {
        const r = await this.fetch(this.url, { headers: { 'User-Agent': this.ua, Accept: 'text/html' }, signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const items = parseRewards(await r.text());
        const tiers = new Set(items.map((e) => e.tier));
        if (items.length < MIN_ENTRIES || tiers.size < 3) {
          throw new Error(T('Страница источника выглядит иначе (найдено наград: {0}), список не обновлён', items.length));
        }
        if (c.items.length) {
          const d = diff(c.items, items);
          if (d.added.length || d.removed.length) {
            c.changes = [{ at: this.now(), added: d.added, removed: d.removed }, ...(c.changes || [])].slice(0, 10);
          }
        }
        c.items = items;
        c.fetchedAt = this.now();
        c.error = null;
      } catch (e) {
        c.error = e.message;
      }
      this._save();
      return this.snapshot();
    })().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  snapshot() {
    const c = this.cache;
    return { items: c.items, fetchedAt: c.fetchedAt, checkedAt: c.checkedAt, error: c.error, changes: c.changes || [], source: this.url };
  }

  // Не ждёт сеть: отдаёт кэш сразу и при необходимости запускает обновление в фоне.
  get() {
    if (this._due()) this.refresh();
    return this.snapshot();
  }
}

module.exports = { Rewards, parseRewards, parseTier, diff };
