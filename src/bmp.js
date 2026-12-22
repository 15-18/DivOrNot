'use strict';
// Картинка для распознавания без сжатия: PNG снимка экрана занимает треть секунды, а BMP несколько миллисекунд.
// bitmap: точки BGRA сверху вниз → файл BMP
function toBmp(bitmap, width, height) {
  const head = Buffer.alloc(54);
  head.write('BM');
  head.writeUInt32LE(54 + bitmap.length, 2);
  head.writeUInt32LE(54, 10); // где начинаются точки
  head.writeUInt32LE(40, 14);
  head.writeInt32LE(width, 18);
  head.writeInt32LE(-height, 22); // минус: строки идут сверху вниз
  head.writeUInt16LE(1, 26);
  head.writeUInt16LE(32, 28);
  head.writeUInt32LE(bitmap.length, 34);
  return Buffer.concat([head, bitmap]);
}

module.exports = { toBmp };
