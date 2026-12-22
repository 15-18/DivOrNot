'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  league: '', // пусто = лига по умолчанию с poe.ninja
  priceHotkey: 'Ctrl+D', // оценка предмета под курсором
  scanHotkey: 'F8', // награды экспедиции на экране
  menuHotkey: 'Shift+Space', // открыть и закрыть окно настроек поверх игры
  gameOnly: true, // клавиши действуют только в окне игры (и в окнах самой программы)
  autoScan: true, // показывать цены самому, когда открывается список наград экспедиции или окно ритуала
  expeditionRoute: false, // рисовать маршрут взрывчатки поверх карты экспедиции (бета)
  autostart: false, // запускать вместе с Windows
  lang: 'auto', // язык интерфейса: auto (как в Windows), ru, en
  popupSeconds: 25, // сколько держать окно цены
  overlaySeconds: 15, // сколько держать подписи наград экспедиции
  thr: 0, // порог «не брать» для наград экспедиции, Div
  rev: 2, // какие значения по умолчанию действовали, когда файл сохраняли
};

const HOTKEYS = ['priceHotkey', 'scanHotkey', 'menuHotkey'];
const validHotkey = (v) => typeof v === 'string' && /^[A-Za-z0-9+]{1,40}$/.test(v);

function clean(s) {
  const out = { ...DEFAULTS };
  if (typeof s.league === 'string') out.league = s.league.slice(0, 80);
  for (const k of ['gameOnly', 'autoScan', 'expeditionRoute', 'autostart']) if (typeof s[k] === 'boolean') out[k] = s[k];
  if (['auto', 'ru', 'en'].includes(s.lang)) out.lang = s.lang;
  for (const k of HOTKEYS) if (validHotkey(s[k])) out[k] = s[k];
  for (const [k, lo, hi] of [['popupSeconds', 3, 300], ['overlaySeconds', 3, 120]]) if (Number.isFinite(Number(s[k]))) out[k] = Math.min(hi, Math.max(lo, Math.round(Number(s[k]))));
  if (Number.isFinite(Number(s.thr)) && Number(s.thr) >= 0) out.thr = Number(s.thr);
  return out;
}

// Файл хранит все настройки сразу, и прежнее «выключено по умолчанию» в нём неотличимо от выбранного самим. Поэтому в файле
// старой версии автопоказ один раз включается; выключенный после этого так и остаётся выключенным
function upgrade(saved) {
  if (saved && !(saved.rev >= 2)) delete saved.autoScan;
  return saved;
}

class Settings {
  constructor(dir) {
    this.file = path.join(dir, 'settings.json');
    try { this.value = clean(upgrade(JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')))); } catch { this.value = { ...DEFAULTS }; }
  }
  get() { return { ...this.value }; }
  set(patch) {
    const next = { ...this.value, ...patch };
    for (const k of HOTKEYS) if (!validHotkey(next[k])) next[k] = this.value[k]; // опечатка: остаётся прежняя клавиша
    this.value = clean(next);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.value, null, 2));
    return this.get();
  }
}

module.exports = { Settings, DEFAULTS, clean };
