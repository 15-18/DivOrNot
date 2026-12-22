'use strict';
// Пара постоянно работающих помощников PowerShell (ocr-worker.ps1): запуск PowerShell на каждый шаг распознавания
// занимал больше самого распознавания, особенно при запущенной игре. Два, потому что проходы идут парами.

const { spawn } = require('child_process');
const os = require('os');
const path = require('path');

const SIZE = 2;
const workers = [];
const queue = [];
let nextId = 1;

// ['-Path', 'x', '-Scale', '2'] → { Path: 'x', Scale: '2' }
function toParams(args) {
  const out = {};
  for (let i = 0; i + 1 < args.length; i += 2) out[args[i].slice(1)] = args[i + 1];
  return out;
}

// в stdin уходит только ASCII: так кодировка консоли Windows не портит пути с кириллицей
const ascii = (s) => s.replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

// пока заданий нет, помощник не держит программу (и тесты) от завершения
function hold(worker, on) {
  const method = on ? 'ref' : 'unref';
  for (const x of [worker.proc, worker.proc.stdin, worker.proc.stdout]) if (x && x[method]) x[method]();
}

function start() {
  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'ocr-worker.ps1')],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  // распознавание не должно отнимать процессор у игры: помощник уступает его всем остальным (чуть дольше, зато без рывков в игре)
  try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* не вышло: работает как обычно */ }
  const worker = { proc, job: null, buf: '', dead: false };
  const fail = (err) => {
    if (worker.dead) return;
    worker.dead = true;
    const i = workers.indexOf(worker);
    if (i >= 0) workers.splice(i, 1);
    const job = worker.job;
    worker.job = null;
    if (job) { clearTimeout(job.timer); job.reject(Object.assign(err, { worker: true })); }
    pump();
  };
  proc.on('error', fail);
  proc.on('exit', () => fail(new Error('OCR helper stopped')));
  proc.stdin.on('error', fail);
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    worker.buf += d;
    let i;
    while ((i = worker.buf.indexOf('\n')) >= 0) {
      const line = worker.buf.slice(0, i);
      worker.buf = worker.buf.slice(i + 1);
      let answer;
      try { answer = JSON.parse(line.slice(line.indexOf('{'))); } catch { continue; }
      const job = worker.job;
      if (!job || answer.id !== job.id) continue;
      worker.job = null;
      clearTimeout(job.timer);
      hold(worker, false);
      if (answer.ok) job.resolve(answer.out); else job.reject(new Error(answer.error));
      pump();
    }
  });
  hold(worker, false);
  workers.push(worker);
  return worker;
}

function pump() {
  while (queue.length) {
    let worker = workers.find((w) => !w.job);
    if (!worker) {
      if (workers.length >= SIZE) return;
      worker = start();
    }
    const job = queue.shift();
    worker.job = job;
    hold(worker, true);
    job.timer = setTimeout(() => { try { worker.proc.kill(); } catch { /* уже закрыт */ } }, job.timeoutMs);
    worker.proc.stdin.write(ascii(JSON.stringify({ id: job.id, script: job.script, args: job.params })) + '\n');
  }
}

// → текст, который напечатал скрипт. Ошибка самого помощника помечена worker: true
function run(script, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    queue.push({ id: nextId++, script, params: toParams(args), timeoutMs, resolve, reject, timer: null });
    pump();
  });
}

module.exports = { run, toParams, ascii };
