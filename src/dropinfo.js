'use strict';
const { t: T } = require('../public/i18n');
// «Где выбить» и «что падает с босса по проходке»: данные базы PoE2DB (poe2db.tw). Программа читает страницу самого
// предмета (кто роняет, с какого уровня, картинка) и страницу босса (список добычи). Шансов выпадения там нет.
// Всё кэшируется на диске; при ошибке сети блок просто не показывается, на оценку цены это не влияет.

const fs = require('fs');
const path = require('path');

const SITE = 'https://poe2db.tw/us/';
const TTL_MS = 3600 * 1000; // страницы перечитываются не реже раза в час
// Какой бой открывает проходка. На страницах самих проходок в PoE2DB это не написано, поэтому соответствие записано
// здесь; добыча босса всегда берётся с его страницы
const ARBITER = 'The Arbiter of Ash', TRIALMASTER = 'The Trialmaster', SEVIRA = 'Sevira, Sovereign of Silas';
const KEY_BOSS = {
  'Breachlord Sac': 'Xesht, We That Are One',
  'Ancient Crisis Fragment': ARBITER, 'Faded Crisis Fragment': ARBITER, 'Weathered Crisis Fragment': ARBITER,
  'Primary Calamity Fragment': ARBITER, 'Secondary Calamity Fragment': ARBITER, 'Tertiary Calamity Fragment': ARBITER,
  'An Audience with the King': 'The King in the Mists',
  'Cowardly Fate': TRIALMASTER, 'Deadly Fate': TRIALMASTER, 'Victorious Fate': TRIALMASTER, 'Inscribed Ultimatum': TRIALMASTER,
  'Djinn Barya': 'Zarokh, the Temporal',
  'Expedition Logbook': 'Olroth, Origin of the Fall',
  "Sevira's First Signet": SEVIRA, "Sevira's Second Signet": SEVIRA, "Sevira's Third Signet": SEVIRA,
};
const TRIAL_CLASSES = new Set(['Trial Coins', 'Inscribed Ultimatum']);
const KEY_CLASSES = new Set(['Pinnacle Keys', 'Map Fragments', 'Expedition Logbook', ...TRIAL_CLASSES]);

// Адрес страницы: апострофы из названия выпадают, пробелы становятся подчёркиваниями
const pageUrl = (name) => SITE + encodeURIComponent(String(name).replace(/['’]/g, '').replace(/ /g, '_'));

const decode = (s) => String(s).replace(/&#0?39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const plain = (html) => decode(String(html).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').replace(/ ([.,])/g, '$1').trim();
const links = (html) => [...String(html).matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].map((m) => plain(m[1])).filter(Boolean);
// значение из карточки «название → значение»
const field = (html, label) => {
  const m = html.match(new RegExp(`<div class="name">${label}\\b(?:(?!</div>)[\\s\\S])*</div>\\s*<div class="value">([\\s\\S]*?)</div>`));
  return m ? plain(m[1]) : null;
};

// Разделы статьи сообщества на странице: [{ title, html }] по заголовкам первого и второго уровня
function articleSections(html) {
  const start = html.indexOf('id="markContent"');
  if (start < 0) return [];
  const end = html.indexOf('<div><hr', start);
  const parts = html.slice(start, end < 0 ? undefined : end).split(/<h[12][^>]*>/i).slice(1);
  return parts.map((p) => {
    const m = p.match(/^([\s\S]*?)<\/h[12]>([\s\S]*)$/i);
    return m ? { title: plain(m[1]), html: m[2] } : { title: '', html: p };
  });
}

// Строки списков раздела «Drops» → [{ name, relic, difficulty, unconfirmed }]
function parseDropList(html) {
  const out = new Map();
  let unconfirmed = 0; // глубина списка под пунктом «Unconfirmed»
  let opening = false;
  for (const token of String(html).split(/(?=<li\b|<ul\b|<\/ul>)/i)) {
    if (/^<\/ul>/i.test(token)) { if (unconfirmed) unconfirmed--; continue; }
    if (/^<ul\b/i.test(token)) { if (unconfirmed || opening) unconfirmed++; opening = false; continue; }
    if (!/^<li\b/i.test(token)) continue;
    const own = token.split(/<\/li>/i)[0];
    if (/^unconfirmed/i.test(plain(own))) { opening = true; continue; }
    const arrow = own.indexOf('→'); // «реликвия → уникальный предмет»
    const name = arrow >= 0 ? plain(own.slice(arrow + 1)) : links(own)[0];
    if (!name || out.has(name)) continue;
    const difficulty = (plain(own).match(/\(Difficulty (\d+)\)/i) || [])[1] || null;
    out.set(name, { name, relic: arrow >= 0 ? links(own.slice(0, arrow))[0] || null : null, difficulty, unconfirmed: unconfirmed > 0 });
  }
  return [...out.values()];
}

// Страница PoE2DB → то, что нужно показать
function parsePage(html) {
  const s = String(html);
  const from = [];
  for (const m of s.matchAll(/<div class="value">((?:(?!<\/div>)[\s\S])*?)Dropped by\s*<\/div>/g)) {
    const named = links(m[1]);
    // источник бывает и без ссылки: «Delirium»
    const names = named.length ? named : [...plain(m[1]).matchAll(/「\s*([^」]+?)\s*」/g)].map((x) => x[1]);
    for (const name of names) if (!from.includes(name)) from.push(name);
  }
  const sections = articleSections(s);
  const acquisition = sections.find((x) => /^(item )?acquisition$/i.test(x.title));
  const drops = sections.find((x) => /^drops$/i.test(x.title));
  const level = Number(field(s, 'DropLevel'));
  const icon = (s.match(/<meta property="og:image" content="(https:\/\/cdn\.poe2db\.tw\/[^"]+)"/) || [])[1] || null;
  return {
    level: level > 0 ? level : null,
    itemClass: field(s, 'Class'),
    from,
    acquisition: acquisition ? plain(acquisition.html.replace(/<\/(p|li)>/gi, ' ')).slice(0, 300) : '',
    drops: drops ? parseDropList(drops.html) : [],
    icon,
  };
}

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
    this.blockedUntil = 0; // сайт попросил подождать (429)
    this.cache = {};
    if (this.file) { try { this.cache = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* кэша нет */ } }
  }

  _save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.cache));
  }

  // Запросы к сайту идут по одному, с паузой. Оборванное соединение пробуется ещё раз
  _get(url) {
    const run = async () => {
      if (this.now() < this.blockedUntil) throw new Error('PoE2DB просит подождать');
      const ask = () => this.fetch(url, { headers: { 'User-Agent': this.userAgent }, signal: AbortSignal.timeout(this.timeoutMs) });
      let res;
      try { res = await ask(); } catch { res = await ask(); }
      if (res.status === 429) {
        const wait = Number(res.headers && res.headers.get('retry-after')) || 60;
        this.blockedUntil = this.now() + wait * 1000;
      }
      if (res.status === 404) return null;
      if (!res.ok) throw new Error('PoE2DB ответил ' + res.status);
      const html = await res.text();
      if (this.spacingMs) await new Promise((r) => setTimeout(r, this.spacingMs));
      return html;
    };
    const p = this.queue.then(run, run);
    this.queue = p.then(() => {}, () => {});
    return p;
  }

  // Разобранная страница предмета или босса; null, если такой страницы нет
  async _page(name) {
    const key = 'p2:' + name;
    const c = this.cache[key];
    if (c && this.now() - c.at < this.ttlMs) return c.value;
    try {
      const html = await this._get(pageUrl(name));
      const value = html == null ? null : parsePage(html);
      this.cache[key] = { at: this.now(), value };
      this._save();
      return value;
    } catch (e) {
      if (c) return c.value; // старые данные лучше, чем никаких
      throw e;
    }
  }

  async _bossDrops(boss) {
    const page = await this._page(boss);
    const list = page ? page.drops : [];
    const drops = list.filter((d) => /Reliquary Key/.test(d.name) || !this.isUnique || this.isUnique(d.name)).map((d) => ({
      name: d.name,
      note: d.relic ? T('с реликвией {0}', d.relic) : d.difficulty ? T('на сложности {0}', d.difficulty) : d.unconfirmed ? T('не подтверждено') : '',
    }));
    return { boss, url: pageUrl(boss), drops };
  }

  // Главный вход: что знаем о предмете. Возвращает { lines, bosses, url } или null.
  async forItem(item, kind) {
    const gear = kind === 'gear' && item.rarity !== 'Currency';
    const name = gear ? item.baseType || item.name : item.name;
    // имя уходит в запрос к сайту: всё подозрительное не отправляем
    if (!name || name.length > 90 || !/^[\p{L}\p{N} '’\-,.:()!]+$/u.test(name)) return null;

    const page = await this._page(name);
    const lines = [];
    const out = { lines, bosses: [], url: pageUrl(name) };
    if (!page) {
      lines.push(T('В PoE2DB нет записи об этом предмете.'));
      return this._stamp(out, name);
    }
    out.icon = page.icon;

    try {
      await this._details(out, item, kind, name, page, gear);
    } catch {
      lines.push(T('Остальное из PoE2DB сейчас не загрузилось, попробуй позже.'));
    }
    return lines.length || out.bosses.length || out.icon ? this._stamp(out, name) : null;
  }

  // Возраст показанного: самое старое из использованного. Старше срока значит, что сайт не ответил и это прежняя копия.
  _stamp(out, name) {
    const times = [name, ...out.bosses.map((b) => b.boss)].map((n) => this.cache['p2:' + n] && this.cache['p2:' + n].at).filter((t) => t != null);
    out.checkedAt = times.length ? Math.min(...times) : null;
    out.stale = out.checkedAt != null && this.now() - out.checkedAt >= this.ttlMs;
    return out;
  }

  async _details(out, item, kind, name, page, gear) {
    const { lines } = out;
    const boss = KEY_BOSS[name];
    const isKey = !!boss || KEY_CLASSES.has(page.itemClass);
    const source = () => {
      if (page.from.length) lines.push(T('Источник: {0}', page.from.join(', ')));
      if (page.acquisition) lines.push(page.acquisition); // пояснение сообщества, на английском
      return page.from.length > 0 || !!page.acquisition;
    };

    if (kind === 'unique') {
      if (!source()) {
        lines.push(T('Особый источник в PoE2DB не указан.'));
        const base = item.baseType && item.baseType !== name ? await this._page(item.baseType) : null;
        if (base && base.level) lines.push(T('База {0} выпадает в зонах от {1} уровня.', item.baseType, base.level));
      }
      return;
    }

    if (gear && !isKey) {
      if (page.level) lines.push(T('База {0}: выпадает в зонах от {1} уровня.', name, page.level));
      source();
      if (item.rarity === 'Rare' || item.rarity === 'Magic') lines.push(T('Моды случайны: такую же вещь целенаправленно не нафармить.'));
      return;
    }

    if (!source()) {
      if (page.level > 1) lines.push(T('Выпадает в зонах от {0} уровня, отдельный источник в PoE2DB не указан.', page.level));
      else lines.push(T('Отдельный источник в PoE2DB не указан.'));
    }

    // Проходка: что падает с босса
    if (!boss) {
      if (isKey) lines.push(T('Списка добычи для этой проходки в PoE2DB нет.'));
      return;
    }
    if (TRIAL_CLASSES.has(page.itemClass)) lines.push(T('Босс есть не в каждом таком испытании: зависит от уровня проходки.'));
    const info = await this._bossDrops(boss);
    if (info.drops.length) out.bosses.push(info);
  }
}

module.exports = { DropInfo, parsePage, parseDropList, pageUrl, KEY_BOSS };
