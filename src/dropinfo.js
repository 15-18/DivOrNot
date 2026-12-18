'use strict';
const { t: T } = require('../public/i18n');
// «Где выбить» и «что падает с босса по проходке»: данные вики PoE2 (poe2wiki.net, открытый API MediaWiki + Cargo).
// Шансы выпадения: оценки сообщества из таблиц на страницах боссов, официальных цифр игра не публикует.
// Всё кэшируется на диске; при ошибке сети блок просто не показывается, на оценку цены это не влияет.

const fs = require('fs');
const path = require('path');

const API = 'https://www.poe2wiki.net/w/api.php';
const WIKI = 'https://www.poe2wiki.net/wiki/';
const TTL_MS = 3600 * 1000; // вики перечитывается не реже раза в час
const KEY_CLASSES = new Set(['Pinnacle Key', 'Map Fragment', 'Vault Key', 'Trial Coin', 'Inscribed Ultimatum', 'Breachstone']);
// Страницы боссов, которых нет в общей таблице «Pinnacle boss» (это только названия страниц, не данные о дропе)
const EXTRA_BOSSES = ['The King in the Mists', 'The Trialmaster', 'Zarokh, the Temporal', 'Olroth, Origin of the Fall', 'Sevira, Sovereign of Silas'];
// Проходка сама открывает событие с уникальной добычей (отдельного «босса» нет)
const SELF_ENCOUNTER = new Set(['Simulacrum']);
// Проходки в испытания: на странице предмета названо испытание, а не босс в его конце
const TRIAL_BOSS = [['Trial of the Sekhemas', 'Zarokh, the Temporal'], ['Trial of Chaos', 'The Trialmaster']];

const wikiUrl = (title) => WIKI + encodeURIComponent(String(title).replace(/ /g, '_'));

// «File:Prismatic Ring inventory icon.png» → прямой адрес картинки на вики
const wikiImage = (file) => {
  const name = decode(file || '').replace(/^File:/i, '').trim();
  return name ? WIKI + 'Special:FilePath/' + encodeURIComponent(name.replace(/ /g, '_')) : null;
};

const decode = (s) => String(s == null ? '' : s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');

// Убирает содержимое всплывающих карточек (hoverbox__display), оставляя только название предмета
function dropPopups(html) {
  let skip = 0, out = '', last = 0;
  for (const m of html.matchAll(/<(\/?)span\b[^>]*>/gi)) {
    if (!skip) out += html.slice(last, m.index);
    last = m.index + m[0].length;
    if (skip) skip += m[1] ? -1 : 1;
    else if (!m[1] && /hoverbox__display/.test(m[0])) skip = 1;
    else out += m[0];
  }
  return skip ? out : out + html.slice(last);
}

// Вики-разметка и HTML из полей Cargo → обычный текст
function cleanText(s) {
  return dropPopups(decode(decode(s)))
    .replace(/\[\[File:[^\]]*\]\]/gi, '')
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/<br\s*\/?>/gi, '; ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Упрощает вики-текст страницы: ссылки на предметы превращаются в ⟦Название⟧, служебные вставки убираются
function simplify(src) {
  return String(src)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref[^>]*\/>/g, '')
    .replace(/<ref[\s\S]*?<\/ref>/g, '')
    .replace(/\{\{\s*il\s*\|\s*(?:page\s*=\s*)?([^}|]+)[^}]*\}\}/gi, '⟦$1⟧')
    .replace(/\{\{\s*Tooltip\s*\|([^|}]*)\|[^}]*\}\}/gi, '$1')
    .replace(/\{\{\s*c\s*\|[^|}]*\|([^}]*)\}\}/gi, '$1')
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/<\/?del>/gi, '');
}

function dropsSection(wikitext) {
  const s = simplify(wikitext);
  const head = s.match(/^(==+)\s*Drops\s*\1\s*$/mi);
  if (!head) return '';
  const rest = s.slice(head.index + head[0].length);
  // до следующего заголовка того же уровня или выше (подзаголовки внутри остаются)
  const end = rest.search(new RegExp(`^={2,${head[1].length}}[^=]`, 'm'));
  return end < 0 ? rest : rest.slice(0, end);
}

const PCT = /(?:[<>~]\s*)?(?:\?|\d+(?:\.\d+)?(?:\s*-\s*\d+(?:\.\d+)?)?)\s*%(?:\s*\([^)]*%\))?/;

// Шансы выпадения со страницы босса: { drops: Map(название → 'текст шанса'), version, sample }
function parseBossDrops(wikitext) {
  const sec = dropsSection(wikitext);
  const drops = new Map();
  const put = (name, chance) => {
    const n = name.trim();
    if (!drops.has(n) || (!drops.get(n) && chance)) drops.set(n, chance || '');
  };
  const range = sec.match(/drop rates? from\s+version\s+(\d+(?:\.\d+)*[a-z]?)(?:\s*-\s*version\s+(\d+(?:\.\d+)*[a-z]?))?/i);
  const pre = sec.match(/\bPre[- ](\d+(?:\.\d+)+)\s+drop rate/i);
  const version = range ? range[1] + (range[2] ? '–' + range[2] : '') : pre ? T('до {0}', pre[1]) : null;
  let sample = (sec.match(/\bn\s*=\s*(\d+)/i) || [])[1] || null;

  // таблицы
  for (const table of sec.match(/\{\|[\s\S]*?\n\|\}/g) || []) {
    const rows = table.replace(/\|\|/g, '\n|').replace(/!!/g, '\n!').split(/^\|-.*$/m);
    const columns = [];
    for (const row of rows) {
      const cells = [];
      for (const line of row.split('\n')) {
        if (/^\{\||^\|\}|^\|\+/.test(line)) continue;
        if (/^[|!]/.test(line)) cells.push({ head: line[0] === '!', text: line.slice(1).replace(/^[^|⟦]*=[^|⟦]*\|/, '').trim() });
        else if (cells.length) cells[cells.length - 1].text += ' ' + line.trim();
      }
      const at = cells.findIndex((c) => c.text.includes('⟦'));
      if (at < 0) {
        const size = cells.findIndex((c) => /sample size/i.test(c.text));
        if (size >= 0 && !sample) sample = cells.slice(size + 1).map((c) => c.text.match(/\d+/)).filter(Boolean).map((m) => m[0]).join(' / ') || null;
        for (const c of cells) if (c.head && /regular|uber|difficulty|tier|drop rate/i.test(c.text)) columns.push(c.text.replace(/<[^>]+>/g, '').trim());
        continue;
      }
      const names = [...cells[at].text.matchAll(/⟦([^⟧]+)⟧/g)].map((m) => m[1]);
      const values = cells.slice(at + 1).map((c) => c.text);
      const labelled = values.map((v, i) => {
        const m = v.match(PCT);
        if (!m || m[0].includes('?')) return null;
        m[0] = m[0].replace(/\s*\([^)]*\)/, '');
        const label = values.length > 1 ? columns[columns.length - values.length + i] : null;
        return label ? `${label}: ${m[0]}` : m[0];
      }).filter(Boolean);
      for (const n of names) put(n, labelled.join(' · '));
    }
  }

  // списки вне таблиц: «* ⟦Предмет⟧ (35%)»
  const outside = sec.replace(/\{\|[\s\S]*?\n\|\}/g, '');
  for (const line of outside.split('\n')) {
    const item = line.match(/^\*+\s*⟦([^⟧]+)⟧(.*)$/);
    if (item) {
      const found = [...item[2].matchAll(/\(((?:[<>~]\s*)?\d+(?:\.\d+)?(?:\s*-\s*\d+(?:\.\d+)?)?\s*%)\)/g)];
      put(item[1], found.length ? found[found.length - 1][1] : '');
    }
    const always = line.match(/always drops?\s+(?:an?\s+)?⟦([^⟧]+)⟧/i);
    if (always) put(always[1], '100%');
  }
  return { drops, version, sample };
}

// Таблица «Pinnacle boss»: ключ → босс
function parseBossKeys(wikitext) {
  const s = simplify(wikitext);
  const keys = new Map();
  const bosses = new Set();
  for (const table of s.match(/\{\|[\s\S]*?\n\|\}/g) || []) {
    if (!/!!?\s*Boss/i.test(table)) continue;
    for (const row of table.split(/^\|-.*$/m)) {
      const cells = row.replace(/\n(?!\|)/g, ' ').replace(/\|\|/g, '\n|').split('\n').filter((l) => l.startsWith('|') && !l.startsWith('|}')).map((l) => l.slice(1).trim());
      if (cells.length < 3) continue;
      const boss = cells[1].replace(/⟦|⟧/g, '').trim();
      if (!boss || boss === 'n/a') continue;
      bosses.add(boss);
      for (const m of cells[2].matchAll(/⟦([^⟧]+)⟧/g)) keys.set(m[1].trim(), boss);
    }
  }
  return { keys, bosses };
}

// Какие боссы упомянуты на странице ключа как цель («access X», «fight X»). История версий не учитывается.
function bossesOnKeyPage(wikitext, known) {
  const s = simplify(wikitext).split(/^==\s*Version history\s*==/mi)[0];
  const found = [];
  for (const sentence of s.split(/(?<=[.!?])\s+|\n/)) {
    if (/originally|formerly|previously|no longer|changes? in|before version/i.test(sentence)) continue;
    if (!/access|fight|challenge|encounter|entry|confront/i.test(sentence)) continue;
    for (const boss of known) {
      const short = boss.split(',')[0].replace(/^The /, '');
      if (sentence.includes(boss) || sentence.toLowerCase().includes('the ' + short.toLowerCase())) if (!found.includes(boss)) found.push(boss);
    }
  }
  if (!found.length) for (const [trial, boss] of TRIAL_BOSS) if (s.includes(trial)) found.push(boss);
  return found.slice(0, 2);
}

const mentions = (text, boss) => text.includes(boss.includes(',') ? boss.split(',')[0] + ',' : boss);

class DropInfo {
  constructor({ dataDir = null, fetchImpl, userAgent = 'DivOrNot/0.1 (personal tool)', now = Date.now, ttlMs = TTL_MS, spacingMs = 1000, timeoutMs = 8000, isUnique = null } = {}) {
    this.file = dataDir ? path.join(dataDir, 'drop-cache.json') : null;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.userAgent = userAgent;
    this.now = now;
    this.ttlMs = ttlMs;
    this.spacingMs = spacingMs;
    this.timeoutMs = timeoutMs;
    this.isUnique = isUnique;
    this.queue = Promise.resolve();
    this.blockedUntil = 0; // вики попросила подождать (429)
    this.cache = {};
    if (this.file) { try { this.cache = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* кэша нет */ } }
  }

  async _cached(key, load) {
    const c = this.cache[key];
    if (c && this.now() - c.at < this.ttlMs) return c.value;
    try {
      const value = await load();
      this.cache[key] = { at: this.now(), value };
      this._save();
      return value;
    } catch (e) {
      if (c) return c.value; // старые данные лучше, чем никаких
      throw e;
    }
  }

  _save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.cache));
  }

  // Запросы к вики идут по одному, с паузой
  _api(params) {
    const run = async () => {
      if (this.now() < this.blockedUntil) throw new Error('Вики просит подождать');
      const url = API + '?' + new URLSearchParams({ format: 'json', ...params });
      const res = await this.fetch(url, { headers: { 'User-Agent': this.userAgent }, signal: AbortSignal.timeout(this.timeoutMs) });
      if (res.status === 429) {
        const wait = Number(res.headers && res.headers.get('retry-after')) || 60;
        this.blockedUntil = this.now() + wait * 1000;
      }
      if (!res.ok) throw new Error('Вики ответила ' + res.status);
      const json = await res.json();
      if (json.error) throw new Error('Вики: ' + json.error.info);
      if (this.spacingMs) await new Promise((r) => setTimeout(r, this.spacingMs));
      return json;
    };
    const p = this.queue.then(run, run);
    this.queue = p.then(() => {}, () => {});
    return p;
  }

  _item(name) {
    return this._cached('item2:' + name, async () => {
      const j = await this._api({ action: 'cargoquery', tables: 'items', fields: 'items.name,items.class,items.rarity,items.drop_level,items.drop_enabled,items.drop_text,items.inventory_icon', where: `items.name="${name}"`, limit: '5' });
      const rows = (j.cargoquery || []).map((x) => x.title);
      const r = rows.find((x) => x['drop text']) || rows[0];
      if (!r) return null;
      return { class: r.class, rarity: r.rarity, level: r['drop level'] ? Number(r['drop level']) : null, enabled: r['drop enabled'] !== '0', text: r['drop text'] ? cleanText(r['drop text']) : '', icon: wikiImage(r['inventory icon']) };
    });
  }

  // Несколько страниц одним запросом (до 50 названий), чтобы не слать по запросу на каждого босса
  async _loadPages(titles) {
    const missing = titles.filter((t) => { const c = this.cache['page:' + t]; return !c || this.now() - c.at >= this.ttlMs; });
    if (!missing.length) return;
    let j;
    try {
      j = await this._api({ action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: missing.join('|'), redirects: '1' });
    } catch (e) {
      if (missing.every((t) => this.cache['page:' + t])) return; // остаются старые копии
      throw e;
    }
    const q = j.query || {};
    const moved = new Map([...(q.normalized || []), ...(q.redirects || [])].map((r) => [r.from, r.to]));
    const byTitle = new Map(Object.values(q.pages || {}).map((p) => [p.title, p.revisions ? p.revisions[0].slots.main['*'] : '']));
    for (const t of missing) {
      let real = t;
      for (let i = 0; i < 3 && moved.has(real); i++) real = moved.get(real);
      this.cache['page:' + t] = { at: this.now(), value: byTitle.get(real) || '' };
    }
    this._save();
  }

  async _page(title) {
    await this._loadPages([title]);
    const c = this.cache['page:' + title];
    return c ? c.value : '';
  }

  // Все уникальные, у которых в вики указан источник
  _sources() {
    return this._cached('unique-sources', async () => {
      const j = await this._api({ action: 'cargoquery', tables: 'items', fields: 'items.name,items.drop_text', where: 'items.rarity="Unique" AND items.drop_text IS NOT NULL AND items.drop_enabled="1"', limit: '500' });
      const out = {};
      for (const { title } of j.cargoquery || []) out[cleanText(title.name)] = cleanText(title['drop text']);
      return out;
    });
  }

  async _bossKeys() {
    const { keys, bosses } = parseBossKeys(await this._page('Pinnacle boss'));
    const all = [...new Set([...bosses, ...EXTRA_BOSSES])];
    await this._loadPages(all).catch(() => {}); // прогрев: без какой-то страницы остальные всё равно работают
    return { keys, bosses: all };
  }

  // Если на странице ключа цель не названа, ищем страницу босса, где сказано, что к нему ведёт этот предмет
  async _bossesMentioning(name, bosses) {
    for (const boss of bosses) {
      const intro = simplify(await this._page(boss)).split(/^==\s*(?:Drops|Version history)\s*==/mi)[0];
      const hit = intro.split(/(?<=[.!?])\s+|\n/).some((t) => t.includes('⟦' + name + '⟧') && /access|fight|challenge|encounter|entry/i.test(t) && !/originally|formerly|previously|no longer/i.test(t));
      if (hit) return [boss];
    }
    return [];
  }

  async _bossDrops(boss) {
    const parsed = parseBossDrops(await this._page(boss));
    const sources = await this._sources();
    const names = new Set([...parsed.drops.keys()].filter((n) => /Reliquary Key/.test(n) || !this.isUnique || this.isUnique(n)));
    for (const [n, text] of Object.entries(sources)) if (mentions(text, boss)) names.add(n);
    const num = (s) => Number((String(s).match(/\d+(\.\d+)?/) || [-1])[0]);
    const drops = [...names].map((name) => ({ name, chance: parsed.drops.get(name) || '', note: !parsed.drops.has(name) && / using /.test(sources[name] || '') ? T('нужна особая реликвия') : '' })).sort((a, b) => num(b.chance) - num(a.chance) || a.name.localeCompare(b.name));
    return { boss, url: wikiUrl(boss), version: parsed.version, sample: parsed.sample, drops };
  }

  // Главный вход: что знаем о предмете. Возвращает { lines, bosses, url } или null.
  async forItem(item, kind) {
    const gear = kind === 'gear' && item.rarity !== 'Currency';
    const name = gear ? item.baseType || item.name : item.name;
    // имя уходит в запрос к вики: всё подозрительное не отправляем
    if (!name || name.length > 90 || !/^[\p{L}\p{N} '\-,.:()!]+$/u.test(name)) return null;

    const row = await this._item(name);
    const lines = [];
    const out = { lines, bosses: [], url: wikiUrl(name) };
    if (!row) {
      lines.push(T('В вики нет записи об этом предмете.'));
      return this._stamp(out, name, kind);
    }
    out.icon = row.icon || null;
    if (!row.enabled) lines.push(T('Больше не выпадает: остались только экземпляры, уже выпавшие раньше.'));

    try {
      await this._details(out, item, kind, name, row, gear);
    } catch {
      lines.push(T('Остальное из вики сейчас не загрузилось, попробуй позже.'));
    }
    return lines.length || out.bosses.length || out.icon ? this._stamp(out, name, kind) : null;
  }

  // Возраст показанного: самое старое из использованного. Старше срока значит, что вики не ответила и это прежняя копия.
  _stamp(out, name, kind) {
    const used = ['item2:' + name, 'page:Pinnacle boss', ...out.bosses.map((b) => 'page:' + b.boss), ...(out.bosses.length || kind === 'unique' ? ['unique-sources'] : [])];
    const times = used.map((k) => this.cache[k] && this.cache[k].at).filter((t) => t != null);
    out.checkedAt = times.length ? Math.min(...times) : null;
    out.stale = out.checkedAt != null && this.now() - out.checkedAt >= this.ttlMs;
    return out;
  }

  async _details(out, item, kind, name, row, gear) {
    const { lines } = out;
    const { keys, bosses } = await this._bossKeys();
    const isKey = keys.has(name) || KEY_CLASSES.has(row.class);

    if (kind === 'unique') {
      if (row.text) {
        lines.push(T('Источник: {0}', row.text));
        for (const boss of bosses.filter((b) => mentions(row.text, b)).slice(0, 2)) {
          const d = (await this._bossDrops(boss)).drops.find((x) => x.name === name);
          const info = await this._bossDrops(boss);
          lines.push(d && d.chance ? T('Шанс с босса {0}: {1}{2}', boss, d.chance, note(info)) : T('Шанс с босса {0} не опубликован.', boss));
          out.url = wikiUrl(boss);
        }
      } else {
        lines.push(T('Особый источник в вики не указан.'));
        const base = item.baseType && item.baseType !== name ? await this._item(item.baseType) : null;
        if (base && base.level) lines.push(T('База {0} выпадает в зонах от {1} уровня.', item.baseType, base.level));
      }
      return;
    }

    if (gear && !isKey) {
      if (row.level) lines.push(T('База {0}: выпадает в зонах от {1} уровня.', name, row.level));
      if (row.text) lines.push(T('Источник: {0}', row.text));
      if (item.rarity === 'Rare' || item.rarity === 'Magic') lines.push(T('Моды случайны: такую же вещь целенаправленно не нафармить.'));
      return;
    }

    if (row.text) lines.push(T('Источник: {0}', row.text));
    else if (row.level) lines.push(T('Выпадает в зонах от {0} уровня, отдельный источник в вики не указан.', row.level));
    else lines.push(T('Отдельный источник в вики не указан.'));

    // Проходка: что падает с босса
    if (isKey && row.class !== 'Vault Key') {
      let targets = keys.has(name) ? [keys.get(name)] : SELF_ENCOUNTER.has(name) ? [name] : bossesOnKeyPage(await this._page(name), bosses);
      if (!targets.length) targets = await this._bossesMentioning(name, bosses);
      if (row.class === 'Trial Coin' || row.class === 'Inscribed Ultimatum') lines.push(T('Босс есть не в каждом таком испытании: зависит от уровня проходки.'));
      for (const boss of targets) {
        const info = await this._bossDrops(boss);
        if (info.drops.length) out.bosses.push(info);
      }
    }
  }
}

function note(info) {
  const parts = [info.version ? T('версия {0}', info.version) : '', info.sample ? T('выборка {0}', info.sample) : ''].filter(Boolean);
  return parts.length ? T(' (оценка сообщества, {0})', parts.join(', ')) : T(' (оценка сообщества)');
}

module.exports = { DropInfo, parseBossDrops, parseBossKeys, bossesOnKeyPage, cleanText, wikiUrl };
