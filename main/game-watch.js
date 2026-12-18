'use strict';
// Следит за активным окном (fgwatch.ps1) и говорит, можно ли сейчас держать горячие клавиши:
// да, когда активна игра или окно самой программы.
const { spawn } = require('child_process');
const path = require('path');

// PathOfExile.exe, PathOfExileSteam.exe, …_x64.exe; заголовок «Path of Exile 2» отличает вторую часть от первой.
// Через GeForce NOW заголовок начинается так же.
function isGameWindow(processName, title) {
  return /^(PathOfExile|GeForceNOW)/i.test(String(processName || '')) && /^Path of Exile 2(\b|$)/i.test(String(title || ''));
}

class GameWatch {
  // onChange(active) вызывается только при смене; пока помощник не ответил или не работает, клавиши действуют
  constructor({ ownPid = process.pid, onChange = () => {}, spawnImpl = spawn } = {}) {
    this.ownPid = ownPid;
    this.onChange = onChange;
    this.spawn = spawnImpl;
    this.active = true;
    this.proc = null;
    this.buf = '';
  }

  start() {
    if (this.proc) return;
    this.proc = this.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'fgwatch.ps1'), String(this.ownPid)],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => this.feed(d));
    const proc = this.proc;
    const gone = () => { if (this.proc === proc) { this.proc = null; this._set(true); } };
    proc.on('exit', gone);
    proc.on('error', gone);
  }

  feed(data) {
    this.buf += data;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '').replace(/^\uFEFF/, '');
      this.buf = this.buf.slice(i + 1);
      const [pid, name, ...title] = line.split('\t');
      if (name === undefined) continue;
      this._set(Number(pid) === this.ownPid || isGameWindow(name, title.join('\t')));
    }
  }

  _set(active) {
    if (active === this.active) return;
    this.active = active;
    this.onChange(active);
  }

  stop() { if (this.proc) { const p = this.proc; this.proc = null; try { p.kill(); } catch { /* уже закрыт */ } } }
}

module.exports = { GameWatch, isGameWindow };
