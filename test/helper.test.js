'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const { helperCommand, EXE } = require('../src/helper');

const skip = process.platform !== 'win32' || !fs.existsSync(EXE);

test('помощник: чем запускается', () => {
  assert.deepEqual(helperCommand('hook', 'x.ps1', ['5'], true), [EXE, ['hook', '5']]);
  const [file, args] = helperCommand('hook', 'x.ps1', ['5'], false);
  assert.equal(file, 'powershell.exe');
  assert.deepEqual(args.slice(-3), ['-File', 'x.ps1', '5']);
});

// первая строка ответа помощника на заданный ввод
function firstLines(role, args, input, count) {
  return new Promise((resolve, reject) => {
    const p = spawn(EXE, [role, ...args], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error('помощник молчит: ' + JSON.stringify(out))); }, 10000);
    p.stdout.on('data', (d) => {
      out += d;
      const lines = out.split('\n');
      if (lines.length > count) { clearTimeout(timer); p.stdin.end(); p.kill(); resolve(lines.slice(0, count)); }
    });
    p.on('error', reject);
    p.stdin.on('error', () => {});
    if (input) p.stdin.write(input);
  });
}

// «copy» здесь не проверяется нарочно: он послал бы Ctrl+C в то окно, где сейчас работают
test('помощник: роли отвечают теми же строками, что прежние скрипты', { skip }, async () => {
  assert.equal(spawnSync(EXE, ['check']).status, 0);
  assert.equal(spawnSync(EXE, ['nonsense']).status, 2);
  assert.deepEqual(await firstLines('send', [], 'warm\n', 2), ['ready', 'ok']);
  assert.deepEqual(await firstLines('hook', [String(process.pid)], 'keys 1\n', 2), ['ready', 'set 0']);
  const [window] = await firstLines('watch', [String(process.pid)], '', 1);
  assert.match(window, /^\d+\t[^\t]*\t/);
});

test('помощник: не остаётся висеть после программы', { skip }, async () => {
  const exited = (p) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { p.kill(); reject(new Error('помощник не завершился')); }, 5000);
    p.on('exit', () => { clearTimeout(timer); resolve(); });
  });
  const opts = { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true };
  // чтение команд кончается, когда программы больше нет
  for (const [role, args] of [['send', []], ['hook', [String(process.pid)]], ['grab', []]]) {
    const p = spawn(EXE, [role, ...args], opts);
    const done = exited(p);
    p.stdin.end();
    await done;
  }
  // у слежения за окном входа нет: оно само замечает, что программа закрылась
  const owner = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  const watch = spawn(EXE, ['watch', String(owner.pid)], opts);
  const done = exited(watch);
  setTimeout(() => owner.kill(), 500);
  await done;
});
