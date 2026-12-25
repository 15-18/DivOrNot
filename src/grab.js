'use strict';
// Лёгкий снимок части экрана для автопоказа. Снимок экрана средствами Electron занимает около 0,15 с и столько же процессорного
// времени каждый раз, а автопоказ смотрит на экран несколько раз в секунду. Постоянно работающий помощник (helper.cs, запасной grab-worker.ps1)
// копирует нужный прямоугольник обычным системным вызовом GDI: около 2 мс процессора вместо ~100. Картинка идёт прямо в память
// программы, на диск не пишется. Если помощник не запустился (например, PowerShell ограничен политикой), остаётся прежний способ.

const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const { helperCommand } = require('./helper');

const START_MS = 20000; // сколько ждать, пока помощник скомпилирует свой код (один раз при запуске)
const FRAME_MS = 4000;

class Grabber {
  // script: свой скрипт PowerShell вместо обычного помощника (для проверок)
  constructor({ script = null } = {}) {
    this.script = script;
    this.proc = null;
    this.ready = null; // Promise, пока помощник запускается или работает
    this.queue = [];
    this.job = null;
    this.nextId = 1;
    this._parse = null;
  }

  get active() { return !!this.proc; }

  // Запускает помощника, если он ещё не работает. → Promise, который выполнится, когда он готов, или отклонится
  start() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const command = this.script ? helperCommand('grab', this.script, [], false) : helperCommand('grab', path.join(__dirname, 'grab-worker.ps1'));
      const proc = spawn(...command, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      this.proc = proc;
      // помощник не должен мешать игре: он уступает процессор всем остальным
      try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* не вышло: работает как обычно */ }
      for (const x of [proc, proc.stdin, proc.stdout]) if (x && x.unref) x.unref(); // помощник не держит программу (и тесты) от завершения
      let head = '', need = 0, id = 0, chunks = [], have = 0, started = false;
      const timer = setTimeout(() => { if (!started) { fail(new Error('grab helper did not start')); try { proc.kill(); } catch { /* уже закрыт */ } } }, START_MS);
      const fail = (err) => {
        clearTimeout(timer);
        if (this.proc === proc) { this.proc = null; this.ready = null; }
        if (!started) reject(err);
        const job = this.job;
        this.job = null;
        if (job) { clearTimeout(job.timer); job.reject(err); }
        for (const q of this.queue.splice(0)) q.reject(err);
      };
      proc.on('error', fail);
      proc.on('exit', () => fail(new Error('grab helper stopped')));
      proc.stdin.on('error', fail);
      const finish = (error, data) => {
        const job = this.job;
        if (!job) return;
        this.job = null;
        clearTimeout(job.timer);
        if (error) job.reject(new Error(error)); else job.resolve(data);
        this._pump();
      };
      proc.stdout.on('data', (chunk) => {
        let buf = chunk;
        while (buf.length) {
          if (need > 0) { // идут точки картинки
            const take = Math.min(need, buf.length);
            chunks.push(buf.subarray(0, take));
            have += take;
            need -= take;
            buf = buf.subarray(take);
            if (need === 0) {
              const data = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, have);
              chunks = []; have = 0;
              if (this.job && String(this.job.id) === String(id)) finish(null, data);
            }
            continue;
          }
          const nl = buf.indexOf(10);
          if (nl < 0) { head += buf.toString('latin1'); break; }
          const line = (head + buf.subarray(0, nl).toString('latin1')).trim();
          head = '';
          buf = buf.subarray(nl + 1);
          const p = line.split(' ');
          if (p[0] === 'R') { started = true; clearTimeout(timer); resolve(); this._pump(); }
          else if (p[0] === 'F') { id = p[1]; need = Number(p[2]) || 0; chunks = []; have = 0; if (!need) finish('empty picture'); }
          else if (p[0] === 'E') { if (this.job && String(this.job.id) === p[1]) finish(p.slice(2).join(' ') || 'grab failed'); }
        }
      });
    });
    this.ready.catch(() => {}); // ошибку увидит тот, кто ждёт снимка
    return this.ready;
  }

  // rect: { x, y, width, height } в точках экрана; → { bitmap: BGRA сверху вниз, width, height } размером dw × dh
  async frame(rect, dw, dh) {
    await this.start();
    return new Promise((resolve, reject) => {
      this.queue.push({ id: this.nextId++, rect, dw, dh, resolve: (bitmap) => resolve({ bitmap, width: dw, height: dh }), reject, timer: null });
      this._pump();
    });
  }

  _pump() {
    if (this.job || !this.proc || !this.queue.length) return;
    const job = this.queue.shift();
    this.job = job;
    const { rect: r, dw, dh } = job;
    job.timer = setTimeout(() => { const err = new Error('grab timed out'); if (this.job === job) { this.job = null; job.reject(err); try { this.proc.kill(); } catch { /* уже закрыт */ } } }, FRAME_MS);
    try {
      this.proc.stdin.write(`G ${job.id} ${Math.round(r.x)} ${Math.round(r.y)} ${Math.round(r.width)} ${Math.round(r.height)} ${dw} ${dh}\n`);
    } catch (e) { clearTimeout(job.timer); this.job = null; job.reject(e); }
  }

  stop() {
    const proc = this.proc;
    this.proc = null;
    this.ready = null;
    if (proc) { try { proc.stdin.end(); proc.kill(); } catch { /* уже закрыт */ } }
  }
}

module.exports = { Grabber };
