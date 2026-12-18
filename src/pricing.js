'use strict';
const { t: T } = require('../public/i18n');
// Оценка предмета: разбор текста → выбор источника цены → результат для окна.
//   валюта, руны, фрагменты и т.п.  → цена poe.ninja × размер стопки (если нет на ninja — поиск в трейде по названию);
//   уникальные                      → поиск в официальном трейде по названию;
//   рейры, магические, обычные      → поиск в трейде по модам (по умолчанию «хотя бы N из M модов»), моды можно менять в окне.

const { parseItem, resolveBase } = require('./item-parser');
const { detect } = require('./lang');
const Evaluate = require('../public/evaluate');

const GEAR_TAGS = new Set(['explicit', 'fractured', 'desecrated', 'crafted']);
const CACHE_MS = 3 * 60 * 1000;

function median(sorted) {
  if (!sorted.length) return null;
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

// Минимум для фильтра: чуть ниже значения мода, чтобы находились и предметы с соседними роллами
function defaultMin(values) {
  if (!values.length) return null;
  const v = values.length === 1 ? values[0] : values.reduce((a, b) => a + b, 0) / values.length; // для «от # до #» берём среднее
  if (v <= 5) return v;
  return Math.floor(v * 0.9);
}

// Свойства самой вещи, которыми можно сузить поиск: что взять по умолчанию решается здесь, в окне это меняется.
// Осквернение учитывается сразу (цены отличаются), качество и гнёзда по желанию, уровень предмета — у белых баз.
function propsOf(item, kind) {
  const props = { corrupted: item.corrupted ? 'true' : 'false' };
  if (item.quality > 0) props.quality = { on: false, min: item.quality };
  if (item.sockets > 0) props.sockets = { on: false, min: item.sockets };
  if (kind === 'gear' && item.itemLevel) props.ilvl = { on: item.rarity === 'Normal', min: Math.min(item.itemLevel, 82) }; // выше 82 на крафт уже не влияет
  return props;
}

// Выбранные в окне свойства → фильтры запроса
function addProps(filters, props, kind) {
  if (!props) return;
  const add = (group, id, value) => {
    filters[group] = { filters: { ...(filters[group] && filters[group].filters), [id]: value } };
  };
  if (props.corrupted === 'true' || props.corrupted === 'false') add('misc_filters', 'corrupted', { option: props.corrupted });
  const min = (p) => (p && p.on && Number.isFinite(Number(p.min)) && p.min !== null && p.min !== '' ? { min: Number(p.min) } : null);
  if (min(props.quality)) add('type_filters', 'quality', min(props.quality));
  if (min(props.ilvl)) add('type_filters', 'ilvl', min(props.ilvl));
  if (min(props.sockets)) add(kind === 'gem' ? 'misc_filters' : 'equipment_filters', kind === 'gem' ? 'gem_sockets' : 'rune_sockets', min(props.sockets));
}

class PriceChecker {
  // data — английские справочники; dataFor(lang) — справочники на языке игры (сайт трейда того же языка)
  constructor({ trade, data, dataFor = null, ninja, getLeague, now = Date.now }) {
    this.trade = trade;
    this.data = data;
    this.dataFor = dataFor;
    this.ninja = ninja;
    this.getLeague = getLeague;
    this.now = now;
    this.cache = new Map();
  }

  // Сохранённая в настройках лига могла закончиться: тогда берём текущую
  async league() {
    const saved = (this.getLeague && this.getLeague()) || '';
    try {
      return (await this.ninja.get(saved)).league;
    } catch (e) {
      if (saved) return saved; // poe.ninja недоступен, а трейд может работать
      const trade = this.data.raw && this.data.raw.leagues; // текущая лига стоит в списке трейда первой
      if (trade && trade.length) return trade[0].id;
      throw e;
    }
  }

  // Разбор текста и подготовка к оценке (без сетевых запросов к поиску). Возвращает null, если это не предмет.
  async analyze(text) {
    const en = this.data;
    await en.ready();
    const lang = detect(text) || 'en';
    // язык определяется по самому тексту, поэтому настройки «язык» нет и перепутать нечего
    const data = lang !== 'en' && this.dataFor ? this.dataFor(lang) : en;
    if (data !== en) await data.ready();
    let item = parseItem(text);
    if (!item) return null;
    resolveBase(item, data.baseTypes);
    // Незнакомый предмет часто значит, что вышел патч: перечитываем справочники, не дожидаясь срока
    const base = item.baseType || item.name;
    if (base && data.refreshIfOlder && !data.baseTypes.has(base) && await data.refreshIfOlder(10 * 60 * 1000)) {
      item = parseItem(text);
      resolveBase(item, data.baseTypes);
    }
    // В игре можно включить английские названия предметов при другом языке: тогда искать надо по английским
    let names = data;
    if (data !== en && !data.baseTypes.has(item.baseType || item.name)) {
      const probe = resolveBase({ ...item, baseType: item.baseType || item.name }, en.baseTypes);
      if (en.baseTypes.has(probe.baseType) || en.currencyId.has(item.name)) { names = en; item.baseType = probe.baseType; }
    }
    // у валюты английское название известно сразу: id в трейде общий для всех языков
    if (data !== en) {
      const id = names.currencyId.get(item.name);
      if (id && en.currencyName.has(id)) item.englishName = en.currencyName.get(id);
    }
    const kind = this.kindOf(item);
    // Мод может занимать несколько строк (длинный текст переносится): пробуем склеить 4, 3 и 2 строки подряд, потом одну
    const mods = [];
    const src = item.mods;
    for (let i = 0; i < src.length;) {
      let used = 1, mod = src[i], stat = null;
      for (const span of [4, 3, 2]) {
        const part = src.slice(i, i + span);
        if (part.length < span || !part.every((x) => x.tag === src[i].tag)) continue;
        const joined = { ...src[i], text: part.map((x) => x.text).join(' '), template: part.map((x) => x.template).join(' '), values: part.flatMap((x) => x.values) };
        const hit = data.matchMod(joined);
        if (hit) { used = span; mod = joined; stat = hit; break; }
      }
      if (!stat) stat = data.matchMod(mod);
      const values = stat && stat.valueIdx ? stat.valueIdx.map((j) => mod.values[j]) : mod.values;
      mods.push({ index: mods.length, text: mod.text, template: mod.template, values, tag: mod.tag, affix: mod.affix, tier: mod.tier, statId: stat ? stat.id : null, altIds: stat && stat.alts && stat.alts.length > 1 ? stat.alts : null, statText: stat ? stat.text : null, flipped: !!(stat && stat.flipped) });
      i += used;
    }
    let selection = null;
    if (kind === 'gear') {
      const usable = mods.filter((m) => m.statId && GEAR_TAGS.has(m.tag));
      const n = usable.length;
      selection = {
        mods: mods.map((m) => ({ index: m.index, enabled: usable.includes(m), min: defaultMin(m.values) })),
        minCount: n <= 2 ? null : n <= 4 ? n - 1 : n - 2, // null = нужны все выбранные
      };
    }
    if (kind !== 'currency') selection = { mods: [], minCount: null, ...selection, props: propsOf(item, kind) };
    return { item, kind, mods, selection, lang, data, names };
  }

  kindOf(item) {
    if (item.rarity === 'Unique') return 'unique';
    if (item.rarity === 'Currency' || item.stackSize) return 'currency';
    if (item.rarity === 'Gem') return 'gem';
    return 'gear';
  }

  // poe.ninja не обязателен для поиска в трейде: без него нет только курсов и цен валюты
  async ninjaPrice(item, league) {
    let snap;
    try {
      snap = await (this.ninja.current ? this.ninja.current(league) : this.ninja.get(league));
    } catch {
      return { hit: undefined, exDiv: 0, snap: { items: [], updatedAt: null }, down: true };
    }
    const want = item.name.toLowerCase();
    const hit = (snap.items || []).find((i) => i.name.toLowerCase() === want && i.value != null);
    const ex = (snap.items || []).find((i) => i.name === 'Exalted Orb' && i.value > 0);
    return { hit, exDiv: ex ? ex.value : 0, snap };
  }

  async currencyToDiv(currencyId, league) {
    if (currencyId === 'divine') return 1;
    const name = this.data.currencyName.get(currencyId);
    if (!name) return null;
    const { hit } = await this.ninjaPrice({ name }, league);
    return hit ? hit.value : null;
  }

  buildQuery(analysis, selection) {
    const { item, kind } = analysis;
    const names = analysis.names || this.data;
    const data = analysis.data || this.data;
    const query = { status: { option: 'online' }, stats: [{ type: 'and', filters: [] }] };
    const filters = {};
    const unidentified = item.unidentified ? { misc_filters: { filters: { identified: { option: 'false' } } } } : {};
    if (kind === 'unique' && item.unidentified) {
      // имя неопознанного уника неизвестно: в тексте только база
      query.type = item.baseType;
      Object.assign(filters, { type_filters: { filters: { rarity: { option: 'unique' } } } }, unidentified);
    } else if (kind === 'unique') {
      query.name = item.name;
      if (item.baseType) query.type = item.baseType;
    } else if (kind === 'currency' || kind === 'gem') {
      // «Thaumaturgic Flux (Level 18)» в трейде отдельный предмет; уровень срезаем только если такого названия там нет
      query.type = names.baseTypes.has(item.name) ? item.name : item.name.replace(/\s*\(Level \d+\)$/i, '');
      if (item.gemLevel != null && kind === 'gem') filters.misc_filters = { filters: { gem_level: { min: item.gemLevel } } };
    } else {
      const sel = selection || analysis.selection;
      const chosen = sel.mods.filter((s) => s.enabled).map((s) => ({ s, mod: analysis.mods[s.index] })).filter((x) => x.mod.statId);
      const cat = data.categoryFor(item.itemClass);
      // Без модов (белая, неопознанная, всё снято) категория означала бы «самое дешёвое кольцо вообще»: ищется эта база
      const byBase = !chosen.length && !!(data.baseTypes && data.baseTypes.has(item.baseType));
      if (byBase || (!cat && item.baseType)) query.type = item.baseType;
      // уники под те же моды стоят совсем других денег
      filters.type_filters = { filters: { ...(cat && !byBase ? { category: { option: cat } } : {}), rarity: { option: 'nonunique' } } };
      Object.assign(filters, unidentified);
      const filt = (id, s) => ({ id, value: s.min != null ? { min: s.min } : {}, disabled: false });
      // У мода-двойника (локальный и глобальный стат с одним текстом) в режиме «k из n» достаточно добавить оба id:
      // у предмета совпадёт не больше одного. В режиме «все сразу» нужен отдельный блок «хотя бы один из».
      const group = chosen.flatMap(({ s, mod }) => (mod.altIds ? mod.altIds : [mod.statId]).map((id) => filt(id, s)));
      const countMode = sel.minCount && sel.minCount < chosen.length;
      if (countMode) query.stats = [{ type: 'count', value: { min: sel.minCount }, filters: group }];
      else {
        const plain = chosen.filter((x) => !x.mod.altIds).map(({ s, mod }) => filt(mod.statId, s));
        query.stats = [{ type: 'and', filters: plain }];
        for (const { s, mod } of chosen.filter((x) => x.mod.altIds)) query.stats.push({ type: 'count', value: { min: 1 }, filters: mod.altIds.map((id) => filt(id, s)) });
      }
    }
    const chosenProps = selection || analysis.selection;
    addProps(filters, chosenProps && chosenProps.props, kind);
    if (Object.keys(filters).length) query.filters = filters;
    return { query, sort: { price: 'asc' } };
  }

  // Лоты берутся с основного сайта (названия по-английски); если он их не отдал (отдельный сервер региона) — с сайта поиска.
  // → { rows, english }
  async listings(search, host, ctl) {
    if (host) {
      for (let attempt = 0; attempt < 2; attempt++) { // сайт изредка отвечает 502 с первого раза
        try {
          const rows = (await this.trade.fetchListings(search.result, search.id, undefined, ctl)).result;
          if (rows.some(Boolean)) return { rows, english: true };
          break;
        } catch (e) {
          if (e.status === 429 || e.cancelled) throw e;
          if (!(e.status >= 500)) break;
        }
      }
    }
    return { rows: (await this.trade.fetchListings(search.result, search.id, host, ctl)).result, english: !host };
  }

  // Полная оценка. selection необязателен (по умолчанию из analyze).
  // ctl = { isStale, onWait }: ожидание лимита трейда и отмена устаревшей проверки
  async price(analysis, { selection, forceTrade = false, ctl } = {}) {
    const league = await this.league();
    const { item, kind } = analysis;
    const host = analysis.names && analysis.names.host; // сайт трейда на языке названий предмета
    const result = { kind, league, lang: analysis.lang || 'en', name: item.name || item.baseType, englishName: item.englishName || null, englishBase: null, source: null, listings: [], total: 0, exDiv: 0, notes: [] };

    if (kind === 'currency' && !forceTrade) {
      const { hit, exDiv, snap, down } = await this.ninjaPrice({ name: item.englishName || item.name }, league);
      result.exDiv = exDiv;
      result.pricesAt = snap.updatedAt;
      if (hit) {
        const n = item.stackSize ? item.stackSize.n : 1;
        result.source = 'ninja';
        result.icon = hit.icon || null;
        result.unitDiv = hit.value;
        result.stack = n;
        result.totalDiv = hit.value * n;
        result.typicalDiv = result.totalDiv;
        return result;
      }
      result.notes.push(T(down ? 'poe.ninja не отвечает, смотрю в трейде' : 'На poe.ninja этого предмета нет, смотрю в трейде'));
    }

    const q = this.buildQuery(analysis, selection);
    const siteLeague = host && analysis.names.leagueId ? analysis.names.leagueId(league, this.data) : league;
    const key = league + (host || '') + JSON.stringify(q);
    const c = this.cache.get(key);
    let found;
    if (c && this.now() - c.at < CACHE_MS) found = c.value;
    else {
      const s = await this.trade.search(siteLeague, q, host, ctl);
      const got = s.result && s.result.length ? await this.listings(s, host, ctl) : { rows: [], english: true };
      found = { id: s.id, total: s.total || 0, listings: got.rows, english: got.english, at: this.now() };
      this.cache.set(key, { at: this.now(), value: found });
      if (this.cache.size > 50) this.cache.delete(this.cache.keys().next().value);
    }
    result.source = 'trade';
    result.checkedAt = found.at;
    result.total = found.total;
    // лоты запрашиваются у основного сайта, поэтому названия в них английские: по ним ищется «где выбить»
    const first = found.listings.find((l) => l && l.item);
    if (host && first && found.english) {
      if (kind === 'unique') { result.englishName = first.item.name; result.englishBase = first.item.baseType || null; }
      else if (kind !== 'gear') result.englishName = result.englishName || first.item.typeLine;
      else if (q.query.type) result.englishBase = first.item.baseType || null;
    }
    result.icon = listingIcon(found.listings, item, kind);
    result.searchUrl = `https://${host || 'www.pathofexile.com'}/trade2/search/poe2/${encodeURIComponent(siteLeague)}/${found.id}`;
    const { exDiv } = await this.ninjaPrice({ name: 'Exalted Orb' }, league);
    result.exDiv = exDiv;

    const rows = [];
    for (const l of found.listings) {
      const p = l && l.listing && l.listing.price;
      if (!p) continue;
      const unit = await this.currencyToDiv(p.currency, league);
      const div = unit == null ? null : unit * p.amount;
      rows.push({
        amount: p.amount, currency: p.currency, currencyName: this.data.currencyName.get(p.currency) || p.currency,
        div, indexed: l.listing.indexed, ilvl: l.item && l.item.ilvl, account: l.listing.account && l.listing.account.name,
      });
    }
    result.listings = rows;
    const vals = rows.map((r) => r.div).filter((v) => v != null).sort((a, b) => a - b);
    if (vals.length) {
      result.cheapestDiv = vals[0];
      result.typicalDiv = median(vals);
      result.maxDiv = vals[vals.length - 1];
    }
    if (kind === 'gear' && !q.query.stats.some((s) => s.filters.length)) result.notes.push(T('Без модов: это цена такой базы, а не конкретной вещи'));
    if (kind === 'unique' && item.unidentified) result.notes.push(T('Неопознанный уник: цена по всем уникам этой базы, что выпадет — неизвестно'));
    if (!found.total) result.notes.push(T('Ничего не найдено: сними часть модов или уменьши минимумы'));
    else if (found.total < 3) result.notes.push(T('Мало предложений: цена ориентировочная'));
    return result;
  }

  // Для окон: подписи цен в одном виде
  static money(v, exDiv) {
    return Evaluate.money(v, exDiv);
  }
}

// Картинка из лотов: у уника, камня и валюты лоты того же предмета; у обычной вещи годится только лот той же базы
function listingIcon(listings, item, kind) {
  const same = (i) => kind !== 'gear' || (i.baseType && String(item.baseType || '').includes(i.baseType));
  const hit = listings.find((l) => l && l.item && l.item.icon && same(l.item));
  return hit ? hit.item.icon : null;
}

module.exports = { PriceChecker, defaultMin, median, propsOf };
