'use strict';
// Маршрут взрывчатки во время игры: по таймеру берётся уменьшенный кадр, в фоновом потоке по нему считается маршрут,
// а поверх игры рисуются номера зарядов. Только по настройке и только пока активна игра; игре ничего не шлётся.
const { Worker } = require('worker_threads');
const path = require('path');

const createWorker = () => new Worker(path.join(__dirname, '..', 'src', 'expedition-worker.js'));

class ExpeditionRoute {
  // capture() → { data, width, height } (точки BGRA) или null, если сейчас смотреть не на что; readCount() → число
  // зарядов с экрана или null; allowed() → можно ли смотреть; show(view) и hide() рисуют и убирают маршрут
  constructor({ capture, readCount, allowed, show, hide, interval = 600, idleEvery = 2500, countEvery = 3000, worker = createWorker, now = Date.now }) {
    Object.assign(this, { capture, readCount, allowed, show, hide, interval, idleEvery, countEvery, createWorker: worker, now });
    this.timer = null;
    this.worker = null;
    this.busy = false;
    this.generation = 0; // растёт при выключении: ответы, начатые раньше, уже никому не нужны
    this.waiting = new Map();
    this.nextId = 1;
    this.nextCount = 0;
    this.nextLook = 0;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch((e) => console.error('expedition route:', e.message)), this.interval);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.generation++;
    this._drop(new Error('stopped'));
    this.hide();
  }

  _drop(error) {
    const worker = this.worker;
    this.worker = null;
    if (worker) worker.terminate();
    for (const { reject } of this.waiting.values()) reject(error);
    this.waiting.clear();
    this.nextCount = 0;
    this.nextLook = 0;
  }

  _worker() {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    this.worker = worker;
    worker.on('message', (m) => {
      const job = this.waiting.get(m.id);
      if (!job) return;
      this.waiting.delete(m.id);
      if (m.error) job.reject(new Error(m.error)); else job.resolve(m.view);
    });
    // поток упал: собранная карта потеряна, в следующий раз начнётся заново
    const gone = (e) => { if (this.worker === worker) this._drop(e instanceof Error ? e : new Error('route thread stopped')); };
    worker.on('error', gone);
    worker.on('exit', gone);
    if (worker.unref) worker.unref();
    return worker;
  }

  _ask(shot) {
    const id = this.nextId++;
    const worker = this._worker();
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      worker.postMessage({ id, shot });
    });
  }

  async tick() {
    if (this.busy) return;
    if (!this.allowed()) return this.hide();
    if (this.now() < this.nextLook) return;
    this.busy = true;
    const generation = this.generation;
    const stale = () => generation !== this.generation || !this.allowed();
    try {
      const shot = await this.capture();
      if (!shot || stale()) return this.hide();
      const view = await this._ask(shot);
      if (stale()) return this.hide();
      // экспедиции на экране нет: смотрим реже, чтобы не занимать процессор попусту
      this.nextLook = view.visible && view.remnants ? 0 : this.now() + this.idleEvery;
      // пока персонаж бежит, карта едет вместе с ним и номера стояли бы не на месте
      if (view.visible && !view.moving && view.points.length) await this.show(view);
      else this.hide();
      if (view.visible && view.remnants >= 2 && this.now() >= this.nextCount) {
        this.nextCount = this.now() + this.countEvery;
        const count = await this.readCount();
        if (count != null && !stale() && this.worker) this.worker.postMessage({ count });
      }
    } finally {
      this.busy = false;
    }
  }
}

module.exports = { ExpeditionRoute };
