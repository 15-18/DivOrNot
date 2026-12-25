'use strict';
// Управляет помощником (src/helper.cs, запасной keyhook.ps1), который забирает клавиши оценки раньше игры (иначе персонаж идёт за буквой D).
// Обычные горячие клавиши остаются зарегистрированными: если помощник не работает, срабатывают они.
const { spawn } = require('child_process');
const path = require('path');
const { vkOf } = require('./keysender');
const { helperCommand } = require('../src/helper');

const MODS = { ctrl: 1, control: 1, commandorcontrol: 1, cmdorctrl: 1, alt: 2, shift: 4 };

// «Ctrl+D» → { mods: 1, vk: 68 }; незнакомое сочетание даёт null и остаётся обычной горячей клавишей
function parseAccel(accel) {
  const parts = String(accel || '').split('+').map((s) => s.trim()).filter(Boolean);
  const vk = vkOf(accel);
  if (vk === null) return null;
  let mods = 0;
  for (const p of parts.slice(0, -1)) {
    const m = MODS[p.toLowerCase()];
    if (!m) return null;
    mods |= m;
  }
  return { mods, vk };
}

class KeyHook {
  constructor({ ownPid = process.pid, onHit = () => {}, spawnImpl = spawn } = {}) {
    this.ownPid = ownPid;
    this.onHit = onHit;
    this.spawn = spawnImpl;
    this.proc = null;
    this.active = false; // true, когда помощник поставил перехватчик
    this.command = '';
    this.buf = '';
  }

  start() {
    if (this.proc) return;
    this.proc = this.spawn(...helperCommand('hook', path.join(__dirname, 'keyhook.ps1'), [String(this.ownPid)]),
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => this.feed(d));
    const proc = this.proc;
    const gone = () => { if (this.proc === proc) { this.proc = null; this.active = false; } };
    proc.on('exit', gone);
    proc.on('error', gone);
    proc.stdin.on('error', () => {}); // помощник закрылся в момент записи
  }

  // keys: [{ id, accel }]; одна и та же клавиша берётся один раз, первой по списку
  set(gameOnly, keys) {
    const seen = new Set();
    const specs = [];
    for (const { id, accel } of keys) {
      const k = parseAccel(accel);
      if (!k || seen.has(`${k.mods}:${k.vk}`)) continue;
      seen.add(`${k.mods}:${k.vk}`);
      specs.push(`${id}:${k.mods}:${k.vk}`);
    }
    this.command = `keys ${gameOnly ? 1 : 0}${specs.map((s) => ' ' + s).join('')}\n`;
    if (this.active) this.proc.stdin.write(this.command);
  }

  feed(data) {
    this.buf += data;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/^\uFEFF/, '').trim();
      this.buf = this.buf.slice(i + 1);
      if (line === 'ready') { this.active = true; if (this.command) this.proc.stdin.write(this.command); }
      else if (line.startsWith('hit ')) this.onHit(line.slice(4));
    }
  }

  stop() {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = null;
    this.active = false;
    try { p.stdin.end(); p.kill(); } catch { /* уже закрыт */ }
  }
}

module.exports = { KeyHook, parseAccel };
