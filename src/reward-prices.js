'use strict';
// Цены наград экспедиции, которых нет на poe.ninja (камни умений, часть рун и расплавы), с официального трейда.
// Трейд ограничивает частоту запросов, поэтому: по одному, в фоне, только пока остаётся запас на проверки предметов;
// полученное запоминается на диске. Старая цена показывается сразу и обновляется следом.

const fs = require('fs');
const path = require('path');

const TTL_MS = 3 * 60 * 60 * 1000;
const NONE_TTL_MS = 30 * 60 * 1000; // «никто не продаёт» перепроверяем раньше
// заранее не переспрашиваем то, что есть в общем файле цен: он собирается раз в день (tools/update-prices.js)
const BACKGROUND_TTL_MS = 26 * 60 * 60 * 1000;
const SHARED_MAX = 1024 * 1024; // общий файл цен больше этого не читаем
// Старая цена показывается сразу (иначе после перерыва снова ждать) и тут же обновляется; старше недели не показываем
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const WAIT_MS = 1000; // как часто смотреть, появился ли запас по лимитам
const ERROR_WAIT_MS = 30 * 1000;
// паузы между нашими поисками, чтобы не слать их подряд: для наград на экране и для сбора заранее
const GAP_MS = { urgent: 250, background: 15000 };
const QUIET_MS = 30 * 60 * 1000; // сайт отказал по лимиту: заранее ничего не собираем

const LEVEL_RE = /\s*\(Level (\d+)\)$/;
const split = (name) => { const m = LEVEL_RE.exec(name); return m ? { type: name.slice(0, m.index), level: Number(m[1]) } : { type: name, level: null }; };

const median = (sorted) => { const m = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2; };

class RewardPrices {
  // trade: TradeClient; data: TradeData; rate(currencyId, league) → Promise<Div за единицу | null>
  constructor({ trade, data, rate, dataDir = null, now = Date.now, waitMs = WAIT_MS, gapMs = GAP_MS, backgroundTtlMs = BACKGROUND_TTL_MS, quietMs = QUIET_MS }) {
    Object.assign(this, { trade, data, rate, now, waitMs, gapMs, backgroundTtlMs, quietMs });
    this.askedAt = -Infinity;
    this.quietUntil = 0;
    this.file = dataDir ? path.join(dataDir, 'reward-prices.json') : null;
    this.cache = {}; // лига → название → { value, total, at }
    try { if (this.file) this.cache = JSON.parse(fs.readFileSync(this.file, 'utf8')) || {}; } catch { /* файла ещё нет */ }
    this.queue = []; // { league, name }, первым берётся начало
    this.listeners = [];
    this.timer = null;
    this.busy = false;
    this.pauseUntil = 0;
    this.types = null;
  }

  onUpdate(fn) { this.listeners.push(fn); }

  // тип предмета в трейде: камни отдельно, у них есть уровень
  _types() {
    const raw = this.data.raw;
    if (!raw || !raw.items) return null;
    if (!this.types || this.types.raw !== raw) {
      const gems = new Set(), all = new Set();
      for (const g of raw.items) for (const e of g.entries) { all.add(e.type); if (g.id === 'gem') gems.add(e.type); }
      this.types = { raw, gems, all };
    }
    return this.types;
  }

  // Можно ли узнать цену в трейде. Неогранённые камни без уровня не считаем: выпадет камень неизвестного уровня,
  // а цена самого дешёвого ввела бы в заблуждение
  canPrice(name) {
    const t = this._types();
    if (!t || !name) return false;
    const { type, level } = split(name);
    if (/^Uncut /.test(type) && level == null) return false;
    return t.gems.has(type) || t.all.has(name);
  }

  _entry(league, name) {
    const e = (this.cache[league] || {})[name];
    return e && this.now() - e.at < KEEP_MS ? e : null;
  }

  // «X» без уровня отдельно не спрашиваем, если есть или заказана «X (Level 20)»: почти все лоты камней 20 уровня,
  // и самые дешёвые из любых уровней стоят столько же. Так список умений требует вдвое меньше запросов
  _same(league, name) {
    if (LEVEL_RE.test(name)) return name;
    const top = `${name} (Level 20)`;
    const e = this._entry(league, top);
    return (e && e.value != null) || this.queue.some((q) => q.league === league && q.name === top) ? top : name;
  }

  // urgent: награда на экране; остальные (сбор заранее) устаревают заметно позже
  _fresh(e, urgent) {
    if (!e) return false;
    return this.now() - e.at < (!urgent ? this.backgroundTtlMs : e.value == null ? NONE_TTL_MS : TTL_MS);
  }

  // Подмешать общий файл цен: { leagues: { лига: { название: { value, total, at } } } }. Берётся то, что новее своего.
  // Файл скачан из сети, поэтому принимаются только числа. → сколько цен обновилось
  seed(file) {
    let taken = 0;
    const plain = (k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && k.length <= 80;
    for (const [league, rows] of Object.entries((file && file.leagues) || {}).slice(0, 10)) {
      if (!plain(league) || !rows || typeof rows !== 'object') continue;
      for (const [name, e] of Object.entries(rows).slice(0, 2000)) {
        const value = e && e.value;
        if (!plain(name) || !e || !(value === null || (Number.isFinite(value) && value >= 0)) || !Number.isFinite(e.at) || e.at > this.now() + 60 * 60 * 1000) continue;
        const mine = (this.cache[league] || (this.cache[league] = {}))[name];
        if (mine && mine.at >= e.at) continue;
        this.cache[league][name] = { value, total: Number(e.total) || 0, at: e.at };
        taken++;
      }
    }
    return taken;
  }

  // Скачать общий файл цен. Нет файла или сети: молча остаёмся со своими ценами
  async pull(url, { fetchImpl = fetch, userAgent = 'DivOrNot' } = {}) {
    try {
      const r = await fetchImpl(url, { headers: { 'User-Agent': userAgent, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) return 0;
      const text = await r.text();
      if (text.length > SHARED_MAX) return 0;
      const taken = this.seed(JSON.parse(text));
      if (taken) {
        this._save();
        this.queue = this.queue.filter((q) => !this._fresh((this.cache[q.league] || {})[q.name], q.urgent));
        for (const fn of this.listeners) fn(null);
      }
      return taken;
    } catch (e) {
      console.error('shared prices:', e.message);
      return 0;
    }
  }

  // цена в Div или null (никто не продаёт, ещё не узнавали)
  get(league, name) {
    const e = this._entry(league, this._same(league, name));
    return e ? e.value : null;
  }

  // ждём первую цену этой награды
  pending(league, name) {
    const key = this._same(league, name);
    return !this._entry(league, key) && this.queue.some((q) => q.league === league && q.name === key);
  }

  // то, что нужно Evaluate.run; название на языке игры переводится обратно через english
  options(league) {
    return { price: (item) => this.get(league, item.english || item.name), pending: (item) => this.pending(league, item.english || item.name) };
  }

  // Узнать цены этих наград. first: они сейчас на экране и идут вперёд очереди
  want(league, names, { first = true } = {}) {
    const add = [];
    const asked = new Set(names);
    const keys = [...asked].filter((n) => !asked.has(`${n} (Level 20)`)).map((n) => this._same(league, n));
    for (const name of new Set(keys)) {
      if (!this.canPrice(name) || this._fresh((this.cache[league] || {})[name], first)) continue;
      const at = this.queue.findIndex((q) => q.league === league && q.name === name);
      if (at >= 0) { if (!first) continue; this.queue.splice(at, 1); }
      add.push({ league, name, urgent: first });
    }
    if (first && add.length) {
      this.queue.unshift(...add);
      clearTimeout(this.timer); // не ждём паузу, назначенную для сбора заранее
      this.timer = null;
    } else this.queue.push(...add);
    this._schedule(0);
  }

  _schedule(ms) {
    if (this.timer || this.busy || !this.queue.length) return;
    this.timer = setTimeout(() => { this.timer = null; this._step().catch((e) => console.error('reward prices:', e.message)); }, ms);
    if (this.timer.unref) this.timer.unref();
  }

  async _step() {
    if (this.busy || !this.queue.length) return;
    // лимиты заняты проверками предметов или сайт просил подождать: не встаём в очередь перед ними
    // сначала награды на экране, у которых цены ещё нет; обновление старой цены не должно держать их за собой,
    // и ему спешить некуда: прежняя цена уже показана
    const fresh = this.queue.find((q) => q.urgent && !this._entry(q.league, q.name));
    const job = fresh || this.queue[0];
    const urgent = !!fresh;
    const early = this.askedAt + this.gapMs[urgent ? 'urgent' : 'background'] - this.now();
    if (early > 0) return this._schedule(early);
    if (this.now() < this.pauseUntil || (!urgent && this.now() < this.quietUntil) || !this.trade.spare(urgent)) return this._schedule(this.waitMs);
    this.busy = true;
    this.askedAt = this.now();
    try {
      const entry = await this._ask(job.league, job.name);
      (this.cache[job.league] || (this.cache[job.league] = {}))[job.name] = entry;
      this.queue = this.queue.filter((q) => q.league !== job.league || q.name !== job.name);
      this._save();
      for (const fn of this.listeners) fn(job.name);
    } catch (e) {
      console.error('reward price:', job.name, e.message);
      this.queue = this.queue.filter((q) => q !== job); // в конец: из-за одной награды остальные не ждут
      job.tries = (job.tries || 0) + 1;
      if (job.tries < 3) this.queue.push(job);
      this.pauseUntil = this.now() + Math.max(ERROR_WAIT_MS, (e.retryAfter || 0) * 1000);
      if (e.status === 429) this.quietUntil = this.pauseUntil + this.quietMs;
    } finally {
      this.busy = false;
      this._schedule(this.queue.length ? 50 : 0);
    }
    return undefined;
  }

  async _ask(league, name) {
    const { type, level } = split(name);
    const t = this._types();
    const gem = !!t && t.gems.has(type);
    const query = { status: { option: 'online' }, type: gem ? type : name, stats: [{ type: 'and', filters: [] }] };
    if (gem && level != null) query.filters = { misc_filters: { filters: { gem_level: { min: level } } } };
    const found = await this.trade.search(league, { query, sort: { price: 'asc' } });
    const values = [];
    if (found.result && found.result.length) {
      const lots = (await this.trade.fetchListings(found.result, found.id)).result || [];
      for (const l of lots) {
        const p = l && l.listing && l.listing.price;
        if (!p) continue;
        const unit = await this.rate(p.currency, league);
        if (unit != null) values.push(unit * p.amount);
      }
    }
    values.sort((a, b) => a - b);
    return { value: values.length ? median(values) : null, total: found.total || 0, at: this.now() };
  }

  _save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.cache));
    } catch (e) { console.error('reward prices:', e.message); }
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
  }
}

module.exports = { RewardPrices, split };
