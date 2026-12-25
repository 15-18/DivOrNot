'use strict';
// Собирает в один файл цены наград экспедиции, которых нет на poe.ninja (камни умений, часть рун и расплавов).
// Запускается раз в день на GitHub (.github/workflows/prices.yml); программа скачивает готовый файл и показывает
// цены сразу, не дожидаясь трейда. Запуск вручную: node tools/update-prices.js prices.json [--limit 3]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Rewards } = require('../src/rewards');
const { Ninja } = require('../src/ninja');
const { TradeClient } = require('../src/trade-client');
const { TradeData } = require('../src/trade-data');
const { RewardPrices } = require('../src/reward-prices');
const { money } = require('../public/evaluate');

const DEADLINE_MS = 80 * 60 * 1000;
const GAP_MS = 45 * 1000; // не чаще: сайт отказывает и тогда, когда видимые лимиты не превышены
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Источники иногда не отвечают с первого раза (так сорвался запуск 2026-12-24): ждём и пробуем ещё, причину пишем в журнал
async function retry(what, get, { tries = 3, pauseMs = 90 * 1000 } = {}) {
  for (let i = 1; ; i++) {
    try { return await get(); } catch (e) {
      console.log(`не получено: ${what} (попытка ${i} из ${tries}): ${e.message}`);
      if (i >= tries) throw new Error(`не получено: ${what}: ${e.message}`);
      await sleep(pauseMs);
    }
  }
}

async function main() {
  const [file, flag, count] = process.argv.slice(2);
  if (!file) throw new Error('укажи файл: node tools/update-prices.js prices.json');
  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(file, 'utf8')).leagues || {}; } catch { /* первого файла ещё нет */ }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'divornot-prices-'));
  const userAgent = 'DivOrNot-prices/1.0';
  const rewards = new Rewards({ dataDir, userAgent });
  const list = await retry('список наград', async () => {
    const got = (await rewards.refresh()).items;
    if (!got.length) throw new Error(rewards.snapshot().error || 'пустой список');
    return got;
  });
  const ninja = new Ninja({ dataDir, userAgent });
  const snap = await retry('цены poe.ninja', async () => {
    const got = await ninja.current('', { waitMs: 60000 });
    if (!got.items.length) throw new Error((ninja.lastError && ninja.lastError.message) || 'пусто');
    return got;
  });
  const client = new TradeClient({ userAgent });
  const data = new TradeData({ client, dataDir });
  await retry('справочники трейда', () => data.ready());

  const value = new Map(snap.items.filter((i) => i.value != null).map((i) => [i.name, i.value]));
  const rate = async (id) => (id === 'divine' ? 1 : value.get(data.currencyName.get(id)) ?? null);
  client.onLimit = (l) => console.log(`отказ по лимиту: ${l.kind}, ждать ${l.retryAfter} с, ${l.policy}, лимиты ${l.rules}, израсходовано ${l.state}`);
  // после отказа просто ждём, сколько сказано, и ещё минуту: здесь нет проверок предметов, которым надо уступать
  const prices = new RewardPrices({ trade: client, data, rate, backgroundTtlMs: 0, gapMs: { urgent: GAP_MS, background: GAP_MS }, quietMs: 60 * 1000 });
  prices.seed({ leagues: previous });
  const before = { ...(prices.cache[snap.league] || {}) };

  let names = list.map((e) => e.name).filter((n) => !value.has(n) && prices.canPrice(n));
  // сначала то, чего нет или что спрашивали давнее всего: если запуск не успеет всё, остаток пойдёт первым в следующий
  names.sort((a, b) => ((before[a] && before[a].at) || 0) - ((before[b] && before[b].at) || 0));
  if (flag === '--limit') names = names.slice(0, Number(count) || 1);
  let done = 0, changed = 0;
  prices.onUpdate((name) => {
    const now = prices.cache[snap.league][name];
    done++;
    if (!before[name] || before[name].value !== now.value) changed++;
    console.log(`${name}: ${now.value == null ? 'нет в продаже' : money(now.value, value.get('Exalted Orb'))} (лотов: ${now.total})`);
  });
  prices.want(snap.league, names, { first: false });
  const total = prices.queue.length;
  const until = Date.now() + DEADLINE_MS;
  while ((prices.queue.length || prices.busy) && Date.now() < until) await sleep(1000);
  prices.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });

  console.log(`лига ${snap.league}: спрошено ${done} из ${total}, изменилось ${changed}`);
  // ничего не получено (сайт не пускает с этого адреса): прежний файл не трогаем, запуск считается неудачным
  if (total && !done) throw new Error('трейд не дал ни одной цены');
  fs.writeFileSync(file, JSON.stringify({ version: 1, updatedAt: Date.now(), leagues: { [snap.league]: prices.cache[snap.league] || {} } }, null, 1));
}

main().then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });
