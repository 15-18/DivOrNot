'use strict';
// Собирает src/helper.cs в src/bin/divornot-helper.exe компилятором .NET Framework, который есть в любой Windows.
// Запускается сам перед npm start, npm test и npm run dist; готовый файл пересобирается, только если исходник новее.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const source = path.join(__dirname, '..', 'src', 'helper.cs');
const out = path.join(__dirname, '..', 'src', 'bin', 'divornot-helper.exe');

function build() {
  if (process.platform !== 'win32') return 'skipped (not Windows)';
  if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(source).mtimeMs) return 'up to date';
  const windir = process.env.WINDIR || 'C:\\Windows';
  const csc = ['Framework64', 'Framework'].map((f) => path.join(windir, 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe')).find((f) => fs.existsSync(f));
  if (!csc) throw new Error('csc.exe of .NET Framework 4 not found');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync(csc, ['/nologo', '/target:winexe', '/optimize+', '/utf8output', '/codepage:65001', `/out:${out}`, source], { stdio: 'inherit' });
  // без фоновой сборки мусора: на один поток и чуть-чуть памяти меньше, а помощнику она не нужна
  fs.writeFileSync(`${out}.config`, '<?xml version="1.0"?>\n<configuration>\n  <startup><supportedRuntime version="v4.0" /></startup>\n  <runtime><gcConcurrent enabled="false" /></runtime>\n</configuration>\n');
  return 'built';
}

console.log(`helper: ${build()}`);
