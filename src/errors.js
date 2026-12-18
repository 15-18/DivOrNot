'use strict';
// Ошибки простыми словами: что случилось, на чьей стороне и что делать.
// Серверы самой игры программа не видит: она судит только по сайтам, которыми пользуется.

const { t: T } = require('../public/i18n');

const SERVICES = {
  trade: { name: 'Трейд PoE', url: 'https://www.pathofexile.com/api/trade2/data/leagues' },
  ninja: { name: 'poe.ninja', url: 'https://poe.ninja/poe2/api/economy/leagues' },
  wiki: { name: 'Вики PoE2', url: 'https://www.poe2wiki.net/api.php?action=query&meta=siteinfo&format=json' },
  rewards: { name: 'PoE2DB (список наград)', url: 'https://poe2db.tw/robots.txt' },
};
const NEWS_URL = 'https://www.pathofexile.com/news';
const SIDES = { site: 'Не у тебя: проблема на сайте', you: 'На твоей стороне', limit: 'Лимит запросов', unknown: 'Причина неясна', app: 'Ошибка программы', ok: 'Всё работает' };

const MAINTENANCE_RE = /maintenance|temporarily unavailable|down for/i;
const CERT_RE = /CERT|SELF_SIGNED|UNABLE_TO_(VERIFY|GET)|ERR_TLS|ERR_SSL/i;
const NET_RE = /^(ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|EPIPE|EPROTO|TIMEOUT|UND_ERR_\w+)$/;

// Код сетевой ошибки из ошибки fetch (она прячет причину в cause), null если это не сбой связи
function networkCode(e) {
  for (let x = e, i = 0; x && i < 4; x = x.cause, i++) {
    if (x.name === 'TimeoutError' || x.name === 'AbortError') return 'TIMEOUT';
    if (typeof x.code === 'string' && (NET_RE.test(x.code) || CERT_RE.test(x.code))) return x.code;
  }
  return e && e.message === 'fetch failed' ? 'ECONNRESET' : null;
}

// Внешняя ли это ошибка (сайт, связь, распознавание), а не наша проверка данных
const isExternal = (e) => !!(e && (e.service || networkCode(e)));

async function probeOne(service, fetchImpl, timeoutMs) {
  const t0 = Date.now();
  try {
    const r = await fetchImpl(SERVICES[service].url, { headers: { 'User-Agent': 'DivOrNot/0.1 (personal tool)' }, signal: AbortSignal.timeout(timeoutMs) });
    const ok = r.status < 400;
    const body = ok ? '' : await r.text().catch(() => '');
    return { service, ok, status: r.status, code: null, maintenance: !ok && MAINTENANCE_RE.test(body), ms: Date.now() - t0 };
  } catch (e) {
    return { service, ok: false, status: 0, code: networkCode(e) || 'ECONNRESET', maintenance: false, ms: Date.now() - t0 };
  }
}

// Проверка связи со всеми сайтами; повторные вызовы в течение cacheMs отдают тот же ответ
function makeProbe({ fetchImpl = (...a) => fetch(...a), timeoutMs = 8000, cacheMs = 20000, now = Date.now } = {}) {
  let last = null, at = -Infinity, running = null;
  return async function probe() {
    if (last && now() - at < cacheMs) return last;
    if (!running) {
      running = Promise.all(Object.keys(SERVICES).map((s) => probeOne(s, fetchImpl, timeoutMs)))
        .then((list) => { last = list; at = now(); return list; })
        .finally(() => { running = null; });
    }
    return running;
  };
}

// Никто не ответил вовсе: значит дело в подключении этого компьютера
const offline = (list) => !!list && list.length > 1 && list.every((r) => !r.status);

const siteName = (service) => T((SERVICES[service] || {}).name || 'Сайт');

function make(side, title, text, detail, link) {
  return { side, sideLabel: T(SIDES[side]), title, text, detail: detail || '', ...(link ? { link } : {}) };
}

function fromStatus(service, status, { maintenance, retryAfter, message } = {}) {
  const name = siteName(service);
  const news = service === 'trade' ? NEWS_URL : undefined;
  const detail = T('Код: {0}', `HTTP ${status}`) + (message ? ' · ' + message : '');
  if (status === 503 || maintenance) return make('site', T('{0}: идут технические работы', name), T('Так бывает, когда выходит патч или перезапускают серверы. С твоей стороны всё в порядке: подожди.') + (news ? T(' Объявления о работах — в новостях игры.') : ''), detail, news);
  if (status >= 500) return make('site', T('{0} временно не отвечает', name), T('Сбой на стороне сайта, обычно проходит за несколько минут. С твоей стороны всё в порядке.'), detail, news);
  if (status === 429) return make('limit', T('Слишком много запросов подряд'), T('{0} просит подождать{1}. С интернетом всё в порядке: просто не нажимай повторно.', name, retryAfter ? T(' {0} с', retryAfter) : ''), detail);
  if (status === 403) return make('unknown', T('{0} отклонил запрос', name), T('Обычно это защита от ботов, она часто срабатывает с VPN. Выключи VPN и повтори через несколько минут.'), detail);
  if (status === 400 || status === 404) return make('app', T('{0} не принял запрос', name), T('Возможно, после патча изменились названия или свойства. Попробуй убрать часть свойств из поиска; если не поможет, это ошибка программы.'), detail);
  return make('unknown', T('{0} ответил неожиданно', name), T('Повтори чуть позже.'), detail);
}

function fromNetwork(service, code, list) {
  const name = siteName(service);
  const detail = T('Код: {0}', code);
  if (CERT_RE.test(code)) return make('you', T('Защищённое соединение не установилось'), T('Проверь дату и время на компьютере. Часто так делает антивирус с проверкой HTTPS или прокси.'), detail);
  if (offline(list)) return make('you', T('Нет интернета на этом компьютере'), T('Не отвечает ни один из сайтов, которыми пользуется программа. Проверь подключение, VPN, прокси и фаервол.'), detail);
  return make('unknown', T('{0}: не удаётся подключиться', name), T(list
    ? 'Другие сайты отвечают, значит интернет есть. Либо этот сайт сейчас лежит, либо его блокирует VPN, провайдер или антивирус.'
    : 'Проверь интернет. Если другие сайты открываются, значит этот сайт лежит или его что-то блокирует.'), detail);
}

// Ошибка → { side, sideLabel, title, text, detail, link? }
async function describe(e, { service, probe } = {}) {
  const svc = (e && e.service) || service;
  const message = String((e && e.message) || e);
  if (svc === 'ocr') return make('you', T('Не сработало распознавание текста Windows'), T('Нажми клавишу ещё раз. Если повторяется, проверь в параметрах Windows, что для английского языка установлено распознавание текста.'), message);
  const code = networkCode(e);
  if (code) return fromNetwork(svc, code, probe ? await probe().catch(() => null) : null);
  const status = (e && e.status) || Number((/HTTP (\d{3})/.exec(message) || [])[1]) || 0;
  if (svc && (status >= 400 || (e && e.maintenance))) return fromStatus(svc, status, { maintenance: e.maintenance, retryAfter: e.retryAfter, message: e.apiMessage });
  return make('app', T('Что-то пошло не так'), message, '');
}

// Общий вывод по проверке связи для вкладки «Состояние»
function summary(list) {
  const rows = list.map((r) => {
    const problem = r.ok ? null : r.status ? fromStatus(r.service, r.status, r) : fromNetwork(r.service, r.code, list);
    return { service: r.service, name: siteName(r.service), ok: r.ok, ms: r.ms, problem };
  });
  const bad = rows.filter((r) => !r.ok);
  let verdict;
  if (!bad.length) verdict = make('ok', T('Все сайты отвечают'), T('С твоей стороны всё в порядке. Если при этом не пускает в саму игру, дело в игровых серверах: их программа не видит, смотри новости игры.'), '', NEWS_URL);
  else if (offline(list)) verdict = bad[0].problem;
  else verdict = (bad.find((r) => r.service === 'trade') || bad[0]).problem;
  return { verdict, rows };
}

module.exports = { describe, summary, makeProbe, networkCode, isExternal, offline, SERVICES, NEWS_URL };
