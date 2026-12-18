'use strict';
// Конвейер распознавания картинки со списком наград:
//  1) вся картинка читается OCR в двух масштабах (2× и 3×);
//  2) найденные строки вырезаются, увеличиваются (4× и 6×) с повышенным контрастом и читаются отдельно;
//  3) результаты всех проходов отдаются дальше, там лучшее чтение каждой строки выбирается голосованием.
// Все проходы идут параллельно, чтобы ответ приходил быстро.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Match = require('../public/match');
const { ocrFile, runScript, EXT, httpError } = require('./ocr');

const PAD = 12;

// Размер PNG/BMP/JPEG из заголовка файла (без чтения всей картинки). Если не получилось: null.
function readSize(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    if (buf.slice(1, 4).toString() === 'PNG') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (buf.slice(0, 2).toString() === 'BM') return { width: buf.readInt32LE(18), height: Math.abs(buf.readInt32LE(22)) };
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < n) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
    if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP' && buf.slice(12, 16).toString() === 'VP8X') {
      return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    }
  } catch { /* неизвестный формат: берём масштабы по умолчанию */ }
  return null;
}

function slim(ocr) {
  return {
    width: ocr.width,
    height: ocr.height,
    angle: ocr.angle || 0,
    lines: ocr.lines.map((l) => ({ text: l.text, x: l.x, y: l.y, w: l.w, h: l.h })),
  };
}

// Один проход по вырезкам: строки склеиваются в одну картинку, она читается, координаты возвращаются в исходные.
async function cropPass(file, rows, k, W, H, tmpDir, id, lang) {
  const segs = [];
  let yOff = PAD;
  let maxW = 0;
  for (const r of rows) {
    const x = Math.max(0, Math.floor(r.ln.x - 34));
    const y = Math.max(0, Math.floor(r.ln.y - 4));
    const w = Math.min(W - x, Math.ceil(r.ln.w + 44));
    const h = Math.min(H - y, Math.ceil(r.ln.h + 8));
    if (w <= 0 || h <= 0) continue;
    segs.push({ x, y, w, h, yOff });
    yOff += Math.ceil(h * k) + 2 * PAD;
    maxW = Math.max(maxW, Math.ceil(w * k));
  }
  if (!segs.length) return null;
  const segFile = path.join(tmpDir, `${id}-k${k}.json`);
  const outFile = path.join(tmpDir, `${id}-k${k}.png`);
  try {
    fs.writeFileSync(segFile, JSON.stringify(segs));
    await runScript('stack.ps1', ['-Path', file, '-Out', outFile, '-SegFile', segFile, '-K', String(k), '-Pad', String(PAD), '-Width', String(maxW + 2 * PAD), '-Height', String(yOff)]);
    const o = await ocrFile(outFile, { scale: 1, lang });
    const lines = [];
    for (const l of o.lines) {
      const cy = l.y + l.h / 2;
      const s = [...segs].reverse().find((q) => q.yOff - PAD <= cy);
      if (!s) continue;
      lines.push({ text: l.text, x: s.x + (l.x - PAD) / k, y: s.y + (l.y - s.yOff) / k, w: l.w / k, h: l.h / k });
    }
    return { width: W, height: H, lines };
  } finally {
    fs.rmSync(segFile, { force: true });
    fs.rmSync(outFile, { force: true });
  }
}

// vocab нужен, чтобы понять, какие строки найдены и вырезать их для второго прохода.
async function scanFile(file, vocab, tmpDir, { lang } = {}) {
  const t0 = Date.now();
  const id = crypto.randomBytes(6).toString('hex');
  // Размер картинки узнаём из первого прохода, но масштабы нужны заранее: на крупных кадрах (от ~1400 px) текст и так
  // достаточно крупный, а утроение большой картинки самое медленное место. Детали добирают проходы по вырезкам.
  const size = readSize(file);
  const scales = size && size.width >= 1400 ? [1, 2] : [2, 3];
  const [a, b] = await Promise.all(scales.map((scale) => ocrFile(file, { scale, lang })));
  // Проход, в котором движок «выпрямил» наклонный текст, даёт координаты в другой системе: берём его, только если других нет
  let ocrs = [slim(a), slim(b)];
  const straight = ocrs.filter((o) => Math.abs(o.angle) < 0.3);
  if (straight.length) ocrs = straight;
  const rows = Match.recognizeRows(ocrs, vocab.index).filter((r) => r.m);
  if (rows.length) {
    try {
      const crops = await Promise.all([4, 6].map((k) => cropPass(file, rows, k, a.width, a.height, tmpDir, id, lang)));
      ocrs.push(...crops.filter(Boolean));
    } catch {
      // вырезки не получились (например, WebP не читается System.Drawing): работаем по двум полным проходам
    }
  }
  return { width: a.width, height: a.height, ocrs, ms: Date.now() - t0 };
}

// Принимает картинку из запроса: сохраняет во временный файл, обрабатывает и удаляет файл.
async function scanBuffer(buffer, mime, vocab, tmpDir, opts) {
  const ext = EXT[String(mime).split(';')[0].trim().toLowerCase()];
  if (!ext) throw httpError('Поддерживаются PNG, JPEG, WebP и BMP', 415);
  fs.mkdirSync(tmpDir, { recursive: true });
  const file = path.join(tmpDir, `${crypto.randomBytes(8).toString('hex')}.${ext}`);
  fs.writeFileSync(file, buffer);
  try {
    return await scanFile(file, vocab, tmpDir, opts);
  } finally {
    fs.rmSync(file, { force: true }); // снимок экрана на диске живёт только пока идёт распознавание
  }
}

// Удаляет всё во временной папке: так не остаётся снимков, если программу закрыли посреди распознавания
function sweepTmp(tmpDir) {
  try {
    for (const f of fs.readdirSync(tmpDir)) fs.rmSync(path.join(tmpDir, f), { force: true, recursive: true });
  } catch { /* папки ещё нет */ }
}

module.exports = { scanFile, scanBuffer, readSize, sweepTmp };
