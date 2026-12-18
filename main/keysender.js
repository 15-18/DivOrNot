'use strict';
// Обёртка над keysend.ps1: один постоянный процесс PowerShell, чтобы нажатие Ctrl+C не ждало его запуска (около полусекунды).
const { spawn } = require('child_process');
const path = require('path');

class KeySender {
  constructor() { this.proc = null; this.ready = null; this.waiters = []; this.buf = ''; }

  start() {
    if (this.proc) return this.ready;
    this.proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'keysend.ps1')],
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

  // Нажать Ctrl+C один раз; промис выполняется, когда нажатие отправлено
  async copy() {
    await this.start();
    if (!this.proc) return undefined;
    return new Promise((resolve) => {
      const t = setTimeout(resolve, 1500);
      this.waiters.push(() => { clearTimeout(t); resolve(); });
      this.proc.stdin.write('copy\n');
    });
  }

  stop() { if (this.proc) { try { this.proc.stdin.end(); this.proc.kill(); } catch { /* уже закрыт */ } this.proc = null; } }
}

module.exports = { KeySender };
