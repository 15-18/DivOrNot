'use strict';
// Чтение списка наград на любом языке игры. Сначала читается место, где стоит список, на языке, который сработал в прошлый раз;
// потом остальные языки, для которых в Windows установлено распознавание текста (с названиями наград из данных трейда).
// Окно ритуала ищется, только если списка нет: значки рун в списке тоже стоят клетками и похожи на его сетку.

const Match = require('../public/match');
const Evaluate = require('../public/evaluate');
const Ritual = require('../public/ritual');
const I18n = require('../public/i18n');
const { scanBuffer } = require('./scan');
const { runScript } = require('./ocr');

// код языка игры → начало тега распознавания Windows
const OCR_TAGS = { ru: 'ru', de: 'de', fr: 'fr', es: 'es', pt: 'pt', ja: 'ja', ko: 'ko', th: 'th', 'cmn-Hant': 'zh-hant' };

let installed = null;
function ocrLanguages() {
  if (!installed) {
    installed = runScript('ocr-langs.ps1', []).then((out) => out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean), () => { installed = null; return []; });
  }
  return installed;
}

// Те же цены и список наград, но с названиями на языке игры (у кого перевод есть в данных трейда или в aliases:
// названия камней и других наград, которых в справочнике валют нет)
function localize(items, rewards, en, loc, aliases = null) {
  const name = (english) => {
    const id = en.currencyId.get(english);
    return (id && loc.currencyName.get(id)) || (aliases && aliases[english]) || null;
  };
  const pick = (list) => list.map((x) => ({ ...x, english: x.name, name: name(x.name) })).filter((x) => x.name);
  return { items: pick(items), rewards: pick(rewards) };
}

// Словарь названий строится заметно дольше, чем читается строка, а по нему же запоминаются разобранные строки. Пока цены и
// список наград те же самые (а значит и сам список цен, см. Ninja.snapshot), словарь берётся готовый
const vocabs = new WeakMap(); // список цен → язык → { rewards, loc, data, value }
function cachedVocab(items, rewards, lang, loc, data, make, aliases = null) {
  let byLang = vocabs.get(items);
  if (!byLang) vocabs.set(items, (byLang = new Map()));
  const c = byLang.get(lang);
  if (c && c.rewards === rewards && c.loc === loc && c.data === data && c.aliases === aliases) return c.value;
  const value = make();
  byLang.set(lang, { rewards, loc, data, aliases, value });
  return value;
}

// Словарь на нужном языке: для чтения списка и чтобы пересчитать уже прочитанный, когда пришли новые цены
async function vocabFor(lang, { items, rewards, data, dataFor, aliases }) {
  if (lang === 'en') return { vocab: cachedVocab(items, rewards, 'en', null, null, () => Evaluate.vocab(items, rewards)), localized: null };
  const loc = dataFor(lang);
  await loaded(data);
  await loaded(loc);
  const names = aliases ? aliases(lang) : null;
  const made = cachedVocab(items, rewards, lang, loc, data, () => { const l = localize(items, rewards, data, loc, names); return { localized: l, vocab: Evaluate.vocab(l.items, l.rewards) }; }, names);
  return made;
}

const hits = (scan, vocab) => Match.recognizeRows(scan.ocrs, vocab.index).filter((r) => r.m).length;
// Две опознанные награды: язык угадан, дальше не ищем. Четыре строки столбиком без опознанных наград тоже список
// (одни умения), но язык тогда выбирается после всех проб: русское распознавание читает и английский список.
const COLUMN = 4;
const better = (a, b) => !b || a.matches > b.matches || (a.matches === b.matches && a.column >= COLUMN && b.column < COLUMN);

// Справочники названий: если они уже есть (хотя бы с диска), не ждём обновления, оно дойдёт в фоне
async function loaded(source) {
  const update = source.ready();
  if (source.raw) { update.catch(() => {}); return; }
  await update;
}

let lastLang = null; // на каком языке список прочитался в прошлый раз
let onLang = () => {};
// lang: запомненный с прошлого запуска; save(lang) вызывается, когда список прочитался на другом.
// → принятый язык или null: из испорченного файла может прийти что угодно
function rememberLanguage(lang, save) {
  lastLang = lang === 'en' || Object.hasOwn(OCR_TAGS, lang) ? lang : null;
  onLang = save || (() => {});
  return lastLang;
}

// Порядок проб: прошлый удачный язык, язык интерфейса, английский, остальные
function order(tags) {
  const available = ['en', ...Object.keys(OCR_TAGS).filter((l) => tags.some((t) => t.toLowerCase().startsWith(OCR_TAGS[l])))];
  return [lastLang, I18n.lang, 'en', ...available].filter((l, i, a) => available.includes(l) && a.indexOf(l) === i);
}

// buffer: картинка или функция, которая её сделает, когда понадобится; panel: заранее вырезанное место списка (левый верхний
// угол картинки, так что координаты те же)
// gridInImage: поиск сетки ритуала по самой картинке (если вызывающий умеет читать её точки)
// onEarly(прочитанное): список уже виден по первым проходам, уточнение ещё идёт
// panelOnly: интересен только список слева (автопоказ): окно ритуала и весь кадр не читаются
// → { scan, vocab, lang, grid, matches, localized }
async function readRewards({ buffer, mime, panel = null, items, rewards, tmpDir, data, dataFor, aliases, gridInImage, onEarly, panelOnly = false, languages = ocrLanguages, scan = scanBuffer }) {
  let made = null;
  const full = () => made || (made = typeof buffer === 'function' ? buffer() : buffer);
  const tags = dataFor ? await languages() : [];
  let best = null;
  let english = []; // строки английского прохода: по ним узнаются подписи окна ритуала

  for (const lang of order(tags)) {
    let v, localized = null, tag;
    try {
      const made = await vocabFor(lang, { items, rewards, data, dataFor, aliases });
      v = made.vocab;
      localized = made.localized;
      if (lang !== 'en') tag = tags.find((t) => t.toLowerCase().startsWith(OCR_TAGS[lang]));
      const early = onEarly && (async (ocrs) => {
        const part = { scan: { ocrs }, vocab: v, lang, grid: null, matches: hits({ ocrs }, v), column: Match.columnSize(ocrs), localized };
        if (part.matches >= 2) await onEarly(part);
      });
      const s = await scan(panel ? panel.buffer : full(), panel ? panel.mime : mime, v, tmpDir, { lang: tag, panel: true, ...(early ? { early } : {}) });
      if (lang === 'en') english = s.ocrs.flatMap((o) => o.lines);
      const found = { scan: s, vocab: v, lang, grid: null, matches: hits(s, v), column: Match.columnSize(s.ocrs), localized };
      if (found.matches >= 2) { if (lastLang !== lang) onLang(lang); lastLang = lang; return found; }
      if (better(found, best)) best = found;
    } catch (e) {
      if (lang === 'en') throw e; // без английского распознавания работать нечем: показываем причину
    }
  }

  if (best.column >= COLUMN || panelOnly) return best;

  // Списка слева нет: ищем окно ритуала (английские подписи, затем сетка на самой картинке)
  const window = Ritual.findGrid(english) || (!best.matches && gridInImage ? await gridInImage() : null);
  if (window) return { ...best, grid: window };

  // Ни списка слева, ни окна ритуала: читаем весь кадр (список мог стоять не на месте)
  const vocab = cachedVocab(items, rewards, 'en', null, null, () => Evaluate.vocab(items, rewards));
  const whole = await scan(full(), mime, vocab, tmpDir);
  const grid = Ritual.findGrid(whole.ocrs.flatMap((o) => o.lines));
  const wholeRead = { scan: whole, vocab, lang: 'en', grid, matches: grid ? 0 : hits(whole, vocab), localized: null };
  return grid || wholeRead.matches > best.matches ? wholeRead : best;
}

// похоже ли прочитанное на список наград (а не на случайный текст на светлом фоне)
const looksLikeList = (read) => !read.grid && (read.matches >= 2 || read.column >= COLUMN);

module.exports = { rememberLanguage, looksLikeList, readRewards, vocabFor, localize, ocrLanguages, OCR_TAGS, forgetLanguage: () => { lastLang = null; } };
