'use strict';
const { t: T } = require('../public/i18n');
// Обёртки над PowerShell-скриптами: распознавание текста встроенным OCR Windows (ocr.ps1) и склейка вырезок (stack.ps1).

const { execFile } = require('child_process');
const path = require('path');
const worker = require('./ocr-worker');

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/bmp': 'bmp' };

function httpError(message, status) {
  return Object.assign(new Error(message), { status });
}

// Скрипт из папки src выполняет уже запущенный помощник; если он не работает, запускается отдельный PowerShell
async function runScript(name, args, timeoutMs = 60000) {
  if (process.platform !== 'win32') throw httpError(T('Распознавание работает только в Windows'), 501);
  try {
    return await worker.run(name, args, timeoutMs);
  } catch (e) {
    if (e.worker) return runOnce(name, args, timeoutMs);
    throw Object.assign(httpError(e.message, 500), { service: 'ocr' });
  }
}

// Отдельный запуск. Аргументы передаются массивом (без оболочки), пути формируем мы сами.
function runOnce(name, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const full = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, name), ...args];
    execFile('powershell.exe', full, { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        const first = String(stderr).split(/\r?\n/).find((l) => l.trim());
        return reject(Object.assign(httpError(first || err.message, 500), { service: 'ocr' }));
      }
      resolve(stdout);
    });
  });
}

// Распознаёт файл с увеличением scale. Координаты строк даны в пикселях исходной картинки.
async function ocrFile(file, { scale = 2, lang = 'en-US', region = null, timeoutMs = 60000 } = {}) {
  const s = Math.min(3, Math.max(1, Number(scale) || 2));
  const out = await runScript('ocr.ps1', ['-Path', file, '-Lang', lang, '-Scale', String(s), ...(region ? ['-Region', [region.x, region.y, region.w, region.h].join(',')] : [])], timeoutMs);
  try {
    return JSON.parse(out);
  } catch {
    throw httpError(T('Не удалось разобрать ответ распознавания'), 500);
  }
}

module.exports = { ocrFile, runScript, EXT, httpError };
