'use strict';
const { t: T } = require('../public/i18n');
// Обёртки над PowerShell-скриптами: распознавание текста встроенным OCR Windows (ocr.ps1) и склейка вырезок (stack.ps1).

const { execFile } = require('child_process');
const path = require('path');

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/bmp': 'bmp' };

function httpError(message, status) {
  return Object.assign(new Error(message), { status });
}

// Запускает скрипт из папки src. Аргументы передаются массивом (без оболочки), пути формируем мы сами.
function runScript(name, args, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(httpError(T('Распознавание работает только в Windows'), 501));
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
async function ocrFile(file, { scale = 2, lang = 'en-US', timeoutMs = 60000 } = {}) {
  const s = Math.min(3, Math.max(1, Number(scale) || 2));
  const out = await runScript('ocr.ps1', ['-Path', file, '-Lang', lang, '-Scale', String(s)], timeoutMs);
  try {
    return JSON.parse(out);
  } catch {
    throw httpError(T('Не удалось разобрать ответ распознавания'), 500);
  }
}

module.exports = { ocrFile, runScript, EXT, httpError };
