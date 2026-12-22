'use strict';
const { t: T } = require('../public/i18n');
// Ядро хаба без привязки к Electron: история оценок, повторный поиск с изменёнными модами, события для окон.
const { looksLikeItem } = require('./item-parser');
const { describe } = require('./errors');

const MAX_HISTORY = 30;

class Hub {
  constructor({ checker, dropInfo = null, dropPrices = null, now = Date.now, probe = null }) {
    this.probe = probe; // проверка связи: отличает «нет интернета» от «сайт лежит»
    this.checker = checker;
    this.dropInfo = dropInfo;
    this.dropPrices = dropPrices;
    this.now = now;
    this.history = [];
    this.listeners = new Set();
    this.seq = 0;
    this.runSeq = 0; // номер последней запущенной оценки: более ранние, ждущие лимит, отменяются
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(entry) { for (const fn of this.listeners) { try { fn({ type: 'entry', entry }); } catch { /* слушатель окна закрылся */ } } }

  get(id) { return this.history.find((e) => e.id === id) || null; }

  _add(entry) {
    this.history.unshift(entry);
    if (this.history.length > MAX_HISTORY) this.history.length = MAX_HISTORY;
    this.emit(entry);
  }

  // Новый предмет (текст из буфера или вставленный вручную)
  async check(text, { source = 'manual' } = {}) {
    if (!looksLikeItem(text)) {
      const entry = { id: ++this.seq, at: this.now(), source, state: 'error', error: T('В буфере не предмет игры. Наведи курсор на предмет и нажми клавишу ещё раз.') };
      this._add(entry);
      return entry;
    }
    let analysis;
    try {
      analysis = await this.checker.analyze(text);
    } catch (e) {
      const problem = await describe(e, { service: 'trade', probe: this.probe });
      const entry = { id: ++this.seq, at: this.now(), source, state: 'error', error: problem.title, problem };
      this._add(entry);
      return entry;
    }
    if (!analysis) {
      const entry = { id: ++this.seq, at: this.now(), source, state: 'error', error: T('Текст не похож на предмет Path of Exile 2.') };
      this._add(entry);
      return entry;
    }
    const entry = { id: ++this.seq, at: this.now(), source, state: 'busy', analysis: strip(analysis), result: null, error: null, _analysis: analysis };
    this._add(entry);
    // «где выбить» ищется по английскому названию: на другом языке оно часто становится известно только из лотов
    const early = !analysis.lang || analysis.lang === 'en';
    if (early) this._addDropInfo(entry, analysis.item);
    await this._run(entry, undefined);
    if (!early) {
      const { item } = analysis;
      const name = (entry.result && entry.result.englishName) || item.englishName;
      const baseType = (entry.result && entry.result.englishBase) || null;
      if (name || baseType) this._addDropInfo(entry, { ...item, name: name || baseType, baseType: baseType || name });
    }
    return entry;
  }

  // «Где выбить» подгружается отдельно и не задерживает цену; если PoE2DB недоступен, блока просто нет
  _addDropInfo(entry, item) {
    if (!this.dropInfo) return;
    Promise.resolve()
      .then(() => this.dropInfo.forItem(item, entry._analysis.kind))
      .then((info) => {
        if (!info) return undefined;
        entry.drop = info;
        this.emit(entry);
        return this._addDropPrices(entry);
      })
      .catch(() => { entry.drop = { lines: [T('Данные о выпадении сейчас недоступны (PoE2DB не ответил).')], bosses: [] }; this.emit(entry); });
  }

  // Цены добычи подставляются после списка, чтобы список не ждал их загрузки
  async _addDropPrices(entry) {
    if (!this.dropPrices) return;
    for (const boss of entry.drop.bosses) {
      try {
        boss.prices = await this.dropPrices(boss);
      } catch {
        continue; // без цен список всё равно виден
      }
      this.emit(entry);
    }
  }

  // Тот же предмет, другие моды/минимумы
  async search(id, selection) {
    const entry = this.get(id);
    if (!entry || !entry._analysis) return null;
    entry.state = 'busy';
    entry.error = null;
    if (selection) entry.analysis.selection = selection;
    this.emit(entry);
    return this._run(entry, selection);
  }

  async _run(entry, selection) {
    entry.problem = null;
    entry.wait = null;
    const run = ++this.runSeq;
    const ctl = {
      isStale: () => run !== this.runSeq,
      onWait: (wait) => { entry.wait = wait; this.emit(entry); },
    };
    try {
      entry.result = await this.checker.price(entry._analysis, { selection, ctl });
      entry.state = 'done';
    } catch (e) {
      if (e.cancelled) entry.state = 'cancelled';
      else {
        entry.state = 'error';
        entry.problem = await describe(e, { service: 'trade', probe: this.probe });
        entry.error = entry.problem.title;
      }
    }
    entry.wait = null;
    entry.doneAt = this.now();
    this.emit(entry);
    return entry;
  }

  // Версия записи для окон (без служебных полей)
  static view(entry) {
    if (!entry) return null;
    const { _analysis, ...rest } = entry;
    return rest;
  }
}

function strip(a) {
  const it = a.item;
  return {
    kind: a.kind,
    lang: a.lang || 'en',
    item: { englishName: it.englishName || null, name: it.name, baseType: it.baseType, rarity: it.rarity, itemClass: it.itemClass, itemLevel: it.itemLevel, quality: it.quality, corrupted: it.corrupted, stackSize: it.stackSize, sockets: it.sockets },
    mods: a.mods,
    selection: a.selection,
  };
}

module.exports = { Hub };
