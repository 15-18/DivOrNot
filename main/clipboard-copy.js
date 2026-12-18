'use strict';
// Текст предмета под курсором: один Ctrl+C в игре, чтение буфера обмена и возврат буфера пользователю.
// С Electron 45 буфер обмена читается и пишется асинхронно: без await вместо строки приходит Promise.

const KEEP = ['text/plain', 'text/html', 'text/rtf', 'image/png']; // что умеем вернуть обратно

// Запоминает содержимое буфера и возвращает функцию, которая кладёт его обратно
async function saveClipboard(clipboard, ClipboardItem) {
  const data = {};
  try {
    for (const item of await clipboard.read()) {
      for (const type of item.types) if (KEEP.includes(type) && !data[type]) data[type] = await item.getType(type);
    }
  } catch { /* прочитать не вышло: восстановим то, что успели */ }
  return async () => {
    try {
      if (Object.keys(data).length) await clipboard.write([new ClipboardItem(data)]);
      else await clipboard.clear();
    } catch (e) {
      console.error('clipboard restore:', e.message);
    }
  };
}

// copy() нажимает Ctrl+C. Пустая строка означает, что под курсором не было предмета.
async function copyItemText({ clipboard, ClipboardItem, copy, sleep, attempts = 25 }) {
  const restore = await saveClipboard(clipboard, ClipboardItem);
  try {
    await clipboard.writeText(''); // по пустому буферу видно, что игра скопировала предмет
    await copy();
    let text = '';
    for (let i = 0; i < attempts && !text; i++) { // до секунды: под нагрузкой игра отвечает не сразу
      await sleep(40);
      text = await clipboard.readText();
    }
    return text;
  } finally {
    await restore();
  }
}

module.exports = { copyItemText, saveClipboard };
