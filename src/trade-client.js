'use strict';
const { t: T } = require('../public/i18n');
// Клиент официального трейда PoE2 (публичный сайт, без авторизации) с соблюдением лимитов.
// Все запросы идут по одному (очередь), перед каждым считаем, не превысим ли лимиты, которые сервер сообщает в заголовках
// X-Rate-Limit-Ip («макс:период:штраф,…»). На 429 ждём Retry-After. Лимиты на поиск жёсткие (около 5 запросов за 10 секунд).

const MAIN_HOST = 'www.pathofexile.com';
const baseUrl = (host) => `https://${host || MAIN_HOST}/api/trade2/`;

// Начальные лимиты до первого ответа сервера (потом берутся из заголовков). Осторожные.
const DEFAULT_RULES = {
  search: [{ max: 5, period: 10 }, { max: 15, period: 60 }, { max: 30, period: 300 }],
  fetch: [{ max: 6, period: 4 }, { max: 12, period: 12 }, { max: 30, period: 300 }],
  data: [{ max: 5, period: 10 }],
};

class TradeError extends Error {
  constructor(message, status, retryAfter) {
    super(message);
    this.service = 'trade';
    this.status = status;
    this.retryAfter = retryAfter || 0;
  }
}

function parseRules(header) {
  if (!header) return null;
  const rules = String(header).split(',').map((p) => p.split(':').map(Number)).filter((a) => a.length >= 2 && a.every(Number.isFinite))
    .map(([max, period]) => ({ max, period }));
  return rules.length ? rules : null;
}

// Кроме лимитов из заголовков сайт отказывает на 10 минут примерно после 30 поисков и лотов вместе за несколько минут
// (так было и на GitHub, и на домашнем компьютере). Фоновые запросы держатся заметно ниже
const BOTH = { periodMs: 300 * 1000, urgent: 22, background: 10 };

// Дольше этого проверка предмета не ждёт, а показывает ошибку; фоновые запросы не ждут паузу дольше BACKGROUND_WAIT_S
const MAX_WAIT_S = 900;
const BACKGROUND_WAIT_S = 15;
const TIMEOUT_MS = 15000; // зависший запрос не должен держать очередь
const TICK_MS = 500; // с таким шагом ждущая проверка смотрит, не отменили ли её

const cancelled = () => Object.assign(new TradeError(T('Отменено: проверяется другой предмет'), 0), { cancelled: true });

class TradeClient {
  constructor({ userAgent, fetchImpl, now = Date.now, sleep, margin = 1 } = {}) {
    this.userAgent = userAgent || 'DivOrNot/0.1 (personal tool)';
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.now = now;
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.margin = margin; // запас: используем на одно обращение меньше лимита
    this.rules = JSON.parse(JSON.stringify(DEFAULT_RULES));
    this.times = { search: [], fetch: [], data: [] };
    this.chain = Promise.resolve();
    this.blockedUntil = 0;
  }

  // Сколько ещё длится пауза, назначенная сайтом, мс
  blockedFor() {
    return Math.max(0, this.blockedUntil - this.now());
  }

  // Есть ли запас по лимитам для фонового запроса (поиск и лоты): проверка предмета не должна из-за него ждать.
  // urgent: цена нужна прямо сейчас (награда на экране): в коротком окне берём всё, что разрешено, в длинных оставляем
  // запас на проверки. Иначе занимаем только треть лимита
  spare(urgent = false) {
    const t = this.now();
    if (t < this.blockedUntil) return false;
    const both = ['search', 'fetch'].reduce((n, kind) => n + this.times[kind].filter((x) => x > t - BOTH.periodMs).length, 0);
    if (both + 2 > (urgent ? BOTH.urgent : BOTH.background)) return false; // узнать цену это поиск и лоты
    return ['search', 'fetch'].every((kind) => this.rules[kind].every((r) =>
      this.times[kind].filter((x) => x > t - r.period * 1000).length < Math.max(1, urgent ? r.max - this.margin - (r.period > 10 ? 3 : 0) : Math.floor(r.max / 3))));
  }

  // Ожидание до срока. ctl (проверка предмета): сообщает окну, сколько ждать, и прекращает ждать, если проверка устарела
  async _wait(ms, reason, ctl) {
    const until = this.now() + ms;
    if (!ctl) return this.sleep(ms);
    if (ctl.isStale && ctl.isStale()) throw cancelled();
    if (ctl.onWait) ctl.onWait({ until, reason });
    while (this.now() < until) {
      await this.sleep(Math.min(TICK_MS, until - this.now()));
      if (ctl.isStale && ctl.isStale()) throw cancelled();
    }
    return undefined;
  }

  // Подождать, пока можно слать запрос вида kind
  async _acquire(kind, ctl) {
    let waited = false;
    for (;;) {
      const t = this.now();
      if (t < this.blockedUntil) {
        const left = this.blockedUntil - t;
        // фоновые запросы не занимают очередь на всё время паузы: за ними стоят проверки предметов
        if (left > (ctl ? MAX_WAIT_S : BACKGROUND_WAIT_S) * 1000) throw new TradeError(T('Трейд просит подождать {0} с (лимит запросов)', Math.ceil(left / 1000)), 429, Math.ceil(left / 1000));
        waited = true;
        await this._wait(left, 'ban', ctl);
        continue;
      }
      let wait = 0;
      for (const r of this.rules[kind]) {
        const allowed = Math.max(1, r.max - this.margin);
        const recent = this.times[kind].filter((x) => x > t - r.period * 1000);
        if (recent.length >= allowed) wait = Math.max(wait, recent[recent.length - allowed] + r.period * 1000 - t + 50);
      }
      if (!wait) break;
      waited = true;
      await this._wait(wait, 'queue', ctl);
    }
    if (waited && ctl && ctl.onWait) ctl.onWait(null); // дождались
    this.times[kind].push(this.now());
    const keep = Math.max(...this.rules[kind].map((r) => r.period)) * 1000;
    this.times[kind] = this.times[kind].filter((x) => x > this.now() - keep);
  }

  _learn(kind, res) {
    const rules = parseRules(res.headers.get('x-rate-limit-ip'));
    if (rules) this.rules[kind] = rules;
    // Состояние на сервере: если там запросов больше, чем мы насчитали (другая программа с того же адреса), добавим недостающие
    const state = res.headers.get('x-rate-limit-ip-state');
    if (state && rules) {
      const t = this.now();
      let shorter = 0; // период предыдущего, более короткого окна
      state.split(',').map((p) => p.split(':').map(Number)).map(([used, period]) => ({ used, period }))
        .filter((w) => Number.isFinite(w.used) && Number.isFinite(w.period)).sort((a, b) => a.period - b.period)
        .forEach(({ used, period }) => {
          const ours = this.times[kind].filter((x) => x > t - period * 1000).length;
          // чего не хватает только в длинном окне, записываем раньше начала короткого: иначе заняли бы и его,
          // и проверка предмета ждала бы впустую
          const at = shorter ? t - shorter * 1000 - 1 : t;
          for (let k = ours; k < used; k++) this.times[kind].push(at);
          shorter = period;
        });
      this.times[kind].sort((a, b) => a - b);
    }
  }

  // Любой запрос: kind = search | fetch | data
  // host — сайт нужного языка; лимиты общие на все (один адрес)
  request(kind, path, { method = 'GET', body, host, ctl } = {}) {
    // пауза уже идёт: отсчёт показывается сразу, даже если впереди в очереди есть другой запрос
    if (ctl && ctl.onWait && this.blockedFor() > 0) ctl.onWait({ until: this.blockedUntil, reason: 'ban' });
    const run = async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        // пока запрос стоял в очереди, проверили другой предмет: новый поиск не начинаем, чтобы не тратить лимит
        if (kind === 'search' && ctl && ctl.isStale && ctl.isStale()) throw cancelled();
        await this._acquire(kind, ctl);
        let res;
        try {
          res = await this.fetch(baseUrl(host) + path, {
            method,
            headers: { 'User-Agent': this.userAgent, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
        } catch (e) {
          throw Object.assign(new TradeError(T('Нет связи с сайтом трейда: {0}', e.message), 0), { cause: e });
        }
        this._learn(kind, res);
        if (res.status === 429) {
          const ra = Number(res.headers.get('retry-after')) || 10;
          this.blockedUntil = this.now() + ra * 1000;
          if (this.onLimit) {
            const h = (name) => res.headers.get(name);
            this.onLimit({ kind, retryAfter: ra, policy: h('x-rate-limit-policy'), rules: h('x-rate-limit-ip'), state: h('x-rate-limit-ip-state') });
          }
          // короткая пауза: ждём и пробуем ещё раз; проверка предмета дожидается и длинной, показывая отсчёт
          if (attempt === 0 && ra <= (ctl ? MAX_WAIT_S : BACKGROUND_WAIT_S)) continue;
          throw new TradeError(T('Трейд просит подождать {0} с (лимит запросов)', ra), 429, ra);
        }
        // сайт изредка отвечает 502/503/504 и тут же работает: повторяем, не больше двух раз
        if (res.status >= 502 && res.status <= 504 && attempt < 2) { await this.sleep(1500 * (attempt + 1)); continue; }
        let text;
        try { text = await res.text(); } catch (e) { throw Object.assign(new TradeError(T('Нет связи с сайтом трейда: {0}', e.message), 0), { cause: e }); }
        if (!res.ok) {
          let msg = '';
          try { const j = JSON.parse(text); msg = (j.error && j.error.message) || ''; } catch { /* не JSON */ }
          if (res.status === 403) msg = msg || T('Сайт отклонил запрос (возможна защита от ботов)');
          throw Object.assign(new TradeError(T('Трейд ответил {0}{1}', res.status, msg ? ': ' + msg : ''), res.status), { apiMessage: msg, maintenance: /maintenance|temporarily unavailable/i.test(msg || text) });
        }
        try { return JSON.parse(text); } catch { throw Object.assign(new TradeError(T('Трейд вернул не JSON'), res.status), { maintenance: /maintenance|temporarily unavailable/i.test(text) }); }
      }
      throw new TradeError(T('Трейд не ответил'), 0);
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }

  get(path, host) { return this.request('data', path, { host }); }
  search(league, query, host, ctl) { return this.request('search', `search/poe2/${encodeURIComponent(league)}`, { method: 'POST', body: query, host, ctl }); }
  fetchListings(ids, queryId, host, ctl) {
    return this.request('fetch', `fetch/${ids.slice(0, 10).join(',')}?query=${encodeURIComponent(queryId)}&realm=poe2`, { host, ctl });
  }
}

module.exports = { TradeClient, TradeError, parseRules, DEFAULT_RULES };
