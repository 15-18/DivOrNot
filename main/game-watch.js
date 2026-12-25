'use strict';
// Следит за активным окном (помощник src/helper.cs, запасной fgwatch.ps1) и говорит, можно ли сейчас держать горячие клавиши:
// да, когда активна игра или окно самой программы.
const { spawn } = require('child_process');
const path = require('path');
const { helperCommand } = require('../src/helper');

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
    this.game = false; // активна именно игра, а не окно программы
    this.proc = null;
    this.buf = '';
  }

  start() {
    if (this.proc) return;
    this.proc = this.spawn(...helperCommand('watch', path.join(__dirname, 'fgwatch.ps1'), [String(this.ownPid)]),
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => this.feed(d));
    const proc = this.proc;
    const gone = () => { if (this.proc === proc) { this.proc = null; this.game = false; this._set(true); } };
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
      this.game = isGameWindow(name, title.join('\t'));
      this._set(Number(pid) === this.ownPid || this.game);
    }
  }

  _set(active) {
    if (active === this.active) return;
    this.active = active;
    this.onChange(active);
  }

  stop() { this.game = false; if (this.proc) { const p = this.proc; this.proc = null; try { p.kill(); } catch { /* уже закрыт */ } } }
}

module.exports = { GameWatch, isGameWindow };
