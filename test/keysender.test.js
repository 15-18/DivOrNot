'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { KeySender, vkOf } = require('../main/keysender');

// Подделка PowerShell-помощника: записывает команды и отвечает «ready» и «ok»
function fakeSpawn(commands) {
  return () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stdout.setEncoding = () => {};
    proc.stdin = new EventEmitter();
    proc.stdin.write = (s) => { commands.push(s); setImmediate(() => proc.stdout.emit('data', 'ok\n')); };
    proc.stdin.end = () => {};
    proc.kill = () => {};
    setImmediate(() => proc.stdout.emit('data', 'ready\n'));
    return proc;
  };
}

test('vkOf: основная клавиша сочетания в код Windows', () => {
  assert.strictEqual(vkOf('Ctrl+D'), 0x44);
  assert.strictEqual(vkOf('ctrl+shift+e'), 0x45);
  assert.strictEqual(vkOf('Alt+Q'), 0x51);
  assert.strictEqual(vkOf('F7'), 0x76);
  assert.strictEqual(vkOf('F8'), 0x77);
  assert.strictEqual(vkOf('F1'), 0x70);
  assert.strictEqual(vkOf('F24'), 0x87);
  assert.strictEqual(vkOf('Alt+5'), 0x35);
});

test('vkOf: незнакомая клавиша даёт null, а не выдуманный код', () => {
  assert.strictEqual(vkOf('Ctrl+Tab'), null);
  assert.strictEqual(vkOf('F25'), null);
  assert.strictEqual(vkOf('F0'), null);
  assert.strictEqual(vkOf(''), null);
  assert.strictEqual(vkOf(undefined), null);
});

test('помощнику уходит код клавиши вызова, потом отдельно Ctrl+C, по порядку', async () => {
  const commands = [];
  const ks = new KeySender(fakeSpawn(commands));
  const released = ks.release('Ctrl+D'); // как в обработчике клавиши: не ждём, сразу идёт копирование
  await ks.copy();
  await released;
  await ks.release('F7');
  ks.stop();
  assert.deepStrictEqual(commands, ['up 68\n', 'copy\n', 'up 118\n']);
});

test('прогрев шлёт отдельную команду, настоящих нажатий она не несёт', async () => {
  const commands = [];
  const ks = new KeySender(fakeSpawn(commands));
  await ks.warm();
  ks.stop();
  assert.deepStrictEqual(commands, ['warm\n']);
});

test('без известной клавиши вызова помощнику ничего не уходит', async () => {
  const commands = [];
  const ks = new KeySender(fakeSpawn(commands));
  await ks.release(null);
  await ks.release(undefined);
  await ks.release('Ctrl+Tab');
  await ks.copy();
  ks.stop();
  assert.deepStrictEqual(commands, ['copy\n']);
});