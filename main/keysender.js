'use strict';
// Обёртка над keysend.ps1: один постоянный процесс PowerShell, чтобы нажатие Ctrl+C не ждало его запуска (около полусекунды).
const { spawn } = require('child_process');
const path = require('path');

// Основная клавиша сочетания в виртуальный код Windows: «Ctrl+D» → D, «F7» → F7. Неизвестную возвращает как null.
function vkOf(accel) {
  const key = String(accel || '').split('+').pop().trim().toUpperCase();
  if (/^[A-Z0-9]$/.test(key)) return key.charCodeAt(0);
  if (key === 'SPACE') return 0x20;
  const f = /^F(\d{1,2})$/.exec(key);
  if (f && Number(f[1]) >= 1 && Number(f[1]) <= 24) return 0x70 + Number(f[1]) - 1;
  return null;
}

class KeySender {
  constructor(spawnImpl = spawn) { this.proc = null; this.ready = null; this.waiters = []; this.buf = ''; this.spawn = spawnImpl; }

  start() {
    if (this.proc) return this.ready;
    this.proc = this.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'keysend.ps1')],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.proc.stdout.setEncoding('utf8');
    // если помощник не запустился или сразу завершился, ожидание всё равно заканчивается
    this.ready = new Promise((resolve) => { this._ready = resolve; setTimeout(resolve, 8000).unref(); });
    this.proc.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (line === 'ready') this._ready();
        else if (line === 'ok') { const w = this.waiters.shift(); if (w) w(); }
      }
    });
    const proc = this.proc;
    const gone = () => { if (this.proc === proc) this.proc = null; this._ready(); this.waiters.splice(0).forEach((w) => w()); };
    proc.on('exit', gone);
    proc.on('error', gone);
    proc.stdin.on('error', () => {}); // помощник закрылся в момент записи
    return this.ready;
  }

  // Отправить помощнику команду и дождаться «ok»; команды выполняются по порядку
  async _send(command) {
    await this.start();
    if (!this.proc) return undefined;
    return new Promise((resolve) => {
      const t = setTimeout(resolve, 1500);
      this.waiters.push(() => { clearTimeout(t); resolve(); });
      this.proc.stdin.write(command);
    });
  }

  // Прогреть помощника (ничего игре не отправляет), чтобы первое отпускание клавиши не было медленным
  warm() { return this._send('warm\n'); }

  // Нажать Ctrl+C один раз; промис выполняется, когда нажатие отправлено
  copy() { return this._send('copy\n'); }

  // Отпустить для игры клавишу вызова (D из Ctrl+D). Нужно, только когда перехватчик (key-hook.js) не работает
  release(accel) {
    const vk = vkOf(accel);
    if (!(Number.isInteger(vk) && vk > 0 && vk < 255)) return Promise.resolve();
    return this._send(`up ${vk}\n`);
  }

  stop() { if (this.proc) { try { this.proc.stdin.end(); this.proc.kill(); } catch { /* уже закрыт */ } this.proc = null; } }
}

module.exports = { KeySender, vkOf };
