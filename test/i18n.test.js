const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const I18n = require('../public/i18n');

const root = path.join(__dirname, '..');
const files = ['main', 'src', 'public'].flatMap((d) => fs.readdirSync(path.join(root, d)).filter((f) => /\.(js|html)$/.test(f) && f !== 'i18n.js').map((f) => path.join(root, d, f)));
const unquote = (s) => s.replace(/\\(.)/g, (m, c) => (c === 'n' ? '\n' : c));

test('у каждой переводимой строки есть английский вариант', () => {
  const missing = [];
  let found = 0;
  for (const f of files) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/(?<![\w.])(?:T|I18n\.t)\('((?:[^'\\\n]|\\.)*)'/g)) {
      found++;
      if (I18n.EN[unquote(m[1])] === undefined) missing.push(path.basename(f) + ': ' + m[1]);
    }
  }
  assert.deepEqual(missing, []);
  assert.ok(found > 100, 'переводимые строки найдены: ' + found);
});

test('переведённые тексты страницы настроек есть в словаре', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'hub.html'), 'utf8').split('<script')[0].replace(/<style[\s\S]*?<\/style>/g, '');
  const texts = [...html.matchAll(/>([^<>]+)</g)].map((m) => m[1]).concat([...html.matchAll(/title="([^"]+)"/g)].map((m) => m[1]));
  const missing = texts.map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => /[а-яё]/i.test(s) && s !== 'Русский' && I18n.EN[s] === undefined);
  assert.deepEqual(missing, []);
});

test('в переводе те же подстановки, что и в оригинале', () => {
  const holes = (s) => (s.match(/\{\d\}/g) || []).sort().join();
  for (const [ru, en] of Object.entries(I18n.EN)) assert.equal(holes(en), holes(ru), ru);
});

test('язык берётся из настроек, а «auto» следует за Windows', () => {
  assert.equal(I18n.resolve('en', 'ru'), 'en');
  assert.equal(I18n.resolve('ru', 'en-US'), 'ru');
  assert.equal(I18n.resolve('auto', 'ru-RU'), 'ru');
  assert.equal(I18n.resolve('auto', 'de'), 'en');
  I18n.setLang('en');
  assert.equal(I18n.t('Лига: {0}', 'Standard'), 'League: Standard');
  assert.equal(require('../public/evaluate').labelText({ item: null }).text, 'not found');
  I18n.setLang('ru');
  assert.equal(I18n.t('Лига: {0}', 'Standard'), 'Лига: Standard');
});

test('страницы окон и их скрипты без синтаксических ошибок', () => {
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const scripts = f.endsWith('.html') ? [...src.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]) : f.includes(path.sep + 'public' + path.sep) ? [src] : [];
    for (const code of scripts) assert.doesNotThrow(() => new Function(code), path.basename(f));
  }
});
