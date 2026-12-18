'use strict';
// Чтение списка наград на любом языке игры. Сначала английский; если наград не нашлось, пробуются языки,
// для которых в Windows установлено распознавание текста, с названиями наград на этом языке (из данных трейда).

const Match = require('../public/match');
const Evaluate = require('../public/evaluate');
const Ritual = require('../public/ritual');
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

// Те же цены и список наград, но с названиями на языке игры (у кого перевод есть в данных трейда)
function localize(items, rewards, en, loc) {
  const name = (english) => {
    const id = en.currencyId.get(english);
    return (id && loc.currencyName.get(id)) || null;
  };
  const pick = (list) => list.map((x) => ({ ...x, english: x.name, name: name(x.name) })).filter((x) => x.name);
  return { items: pick(items), rewards: pick(rewards) };
}

const hits = (scan, vocab) => Match.recognizeRows(scan.ocrs, vocab.index).filter((r) => r.m).length;

// gridInImage: поиск сетки ритуала по самой картинке (если вызывающий умеет читать её точки): тогда не тратим время на другие языки
// → { scan, vocab, lang, grid, matches, localized }
async function readRewards({ buffer, mime, items, rewards, tmpDir, data, dataFor, gridInImage, languages = ocrLanguages, scan = scanBuffer }) {
  const vocab = Evaluate.vocab(items, rewards);
  const first = await scan(buffer, mime, vocab, tmpDir);
  const grid = Ritual.findGrid(first.ocrs.flatMap((o) => o.lines)); // окно ритуала узнаётся по своим подписям
  let best = { scan: first, vocab, lang: 'en', grid, matches: grid ? 0 : hits(first, vocab), localized: null };
  if (grid || best.matches >= 2) return best;
  if (!best.matches && gridInImage) {
    const seen = gridInImage(buffer);
    if (seen) return { ...best, grid: seen };
  }
  if (!dataFor) return best;

  const tags = await languages();
  for (const [lang, prefix] of Object.entries(OCR_TAGS)) {
    const tag = tags.find((t) => t.toLowerCase().startsWith(prefix));
    if (!tag) continue;
    try {
      const loc = dataFor(lang);
      await data.ready();
      await loc.ready();
      const localized = localize(items, rewards, data, loc);
      const v = Evaluate.vocab(localized.items, localized.rewards);
      const s = await scan(buffer, mime, v, tmpDir, { lang: tag });
      const n = hits(s, v);
      if (n > best.matches) best = { scan: s, vocab: v, lang, grid: null, matches: n, localized };
      if (n >= 2) break;
    } catch { /* этот язык сейчас недоступен: пробуем следующий */ }
  }
  return best;
}

module.exports = { readRewards, localize, ocrLanguages, OCR_TAGS };
