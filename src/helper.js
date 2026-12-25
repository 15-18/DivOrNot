'use strict';
// Чем запускать фонового помощника: маленькой программой divornot-helper.exe (src/helper.cs), а если её нет или ей
// не дают запуститься (антивирус, политика), прежним скриптом PowerShell. Протокол у обоих один.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const EXE = path.join(__dirname, 'bin', 'divornot-helper.exe');
let usable = null;

// Проверяется один раз за запуск программы
function helperUsable() {
  if (usable === null) {
    usable = false;
    if (process.platform === 'win32' && !process.env.POE2_HUB_NOHELPER && fs.existsSync(EXE)) {
      try { usable = spawnSync(EXE, ['check'], { timeout: 5000, windowsHide: true }).status === 0; } catch { /* не запустился */ }
    }
  }
  return usable;
}

// → [программа, аргументы] для spawn; role: send, hook, watch или grab
function helperCommand(role, script, args = [], useExe = helperUsable()) {
  if (useExe) return [EXE, [role, ...args]];
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args]];
}

module.exports = { helperCommand, helperUsable, EXE };
