'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { KeyHook, parseAccel } = require('../main/key-hook');

function fake(written, hits = []) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stdin = new EventEmitter();
  proc.stdin.write = (s) => written.push(s);
  proc.stdin.end = () => {};
  proc.kill = () => {};
  const hook = new KeyHook({ ownPid: 1, onHit: (id) => hits.push(id), spawnImpl: () => proc });
  hook.start();
  return { hook, proc };
}

test('parseAccel: сочетание в модификаторы и код клавиши, незнакомое не берётся', () => {
  assert.deepStrictEqual(parseAccel('Ctrl+D'), { mods: 1, vk: 68 });
  assert.deepStrictEqual(parseAccel('Ctrl+Alt+Shift+Q'), { mods: 7, vk: 81 });
  assert.deepStrictEqual(parseAccel('F8'), { mods: 0, vk: 119 });
  assert.strictEqual(parseAccel('Super+D'), null);
  assert.strictEqual(parseAccel('Ctrl+Tab'), null);
  assert.strictEqual(parseAccel(false), null);
});

test('настройка уходит помощнику, когда он готов; повторы и незанятые клавиши не берутся', () => {
  const written = [];
  const { hook, proc } = fake(written);
  hook.set(true, [{ id: 'price', accel: 'Ctrl+D' }, { id: 'scan', accel: 'Ctrl+D' }]);
  assert.strictEqual(hook.active, false);
  assert.deepStrictEqual(written, []);
  proc.stdout.emit('data', '\uFEFFready\r\n');
  assert.strictEqual(hook.active, true);
  hook.set(false, [{ id: 'price', accel: false }, { id: 'scan', accel: 'F8' }]);
  assert.deepStrictEqual(written, ['keys 1 price:1:68\n', 'keys 0 scan:0:119\n']);
});

test('нажатия передаются по именам; упавший помощник перестаёт считаться рабочим', () => {
  const hits = [];
  const { hook, proc } = fake([], hits);
  proc.stdout.emit('data', 'ready\nhit pr');
  proc.stdout.emit('data', 'ice\nhit scan\n');
  assert.deepStrictEqual(hits, ['price', 'scan']);
  proc.emit('exit');
  assert.strictEqual(hook.active, false);
});
