'use strict';
const { t: T } = require('../public/i18n');
// Свежая ли версия: номер программы сравнивается с последним выпуском (release) на GitHub.
// Ничего не скачивает и не устанавливает: новую версию пользователь берёт со страницы выпуска сам.

const TIMEOUT_MS = 15000;
const REPO = /^[\w.-]+\/[\w.-]+$/; // «владелец/репозиторий»

const numbers = (v) => String(v || '').trim().replace(/^v/i, '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);

function isNewer(latest, current) {
  const a = numbers(latest), b = numbers(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return false;
}

const releasesPage = (repo) => `https://github.com/${repo}/releases`;

// state: off (не настроено), none (выпусков нет), latest, old, error
function makeUpdateCheck({ repo, current, userAgent = 'DivOrNot', fetchImpl = (...a) => fetch(...a), now = () => Date.now() }) {
  const name = REPO.test(repo || '') ? repo : '';
  let last = null, running = null;

  async function ask() {
    if (!name) return { state: 'off' };
    let res;
    try {
      res = await fetchImpl(`https://api.github.com/repos/${name}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': userAgent }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      return { state: 'error', error: T('нет связи с GitHub') };
    }
    if (res.status === 404) return { state: 'none' };
    if (res.status === 403 || res.status === 429) return { state: 'error', error: T('GitHub временно ограничил запросы, попробуй позже') };
    if (!res.ok) return { state: 'error', error: T('GitHub ответил HTTP {0}', res.status) };
    let body;
    try { body = await res.json(); } catch { return { state: 'error', error: T('GitHub прислал непонятный ответ') }; }
    const latest = String((body && body.tag_name) || '').replace(/^v/i, '').slice(0, 40);
    if (!latest) return { state: 'none' };
    return { state: isNewer(latest, current) ? 'old' : 'latest', latest };
  }

  return {
    repo: name,
    last: () => last,
    // одновременные проверки (запуск и кнопка) делят один запрос
    check() {
      if (!running) {
        running = ask().then((r) => {
          last = { ...r, current, checkedAt: now(), url: name ? releasesPage(name) : null };
          running = null;
          return last;
        });
      }
      return running;
    },
  };
}

module.exports = { makeUpdateCheck, isNewer, releasesPage };
