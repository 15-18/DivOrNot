'use strict';
// DivOrNot: значок в трее, окно настроек поверх игры, горячие клавиши, окно цены у курсора и подписи наград экспедиции поверх игры.
//
// Правила, которым следует программа (по требованиям Grinding Gear Games к сторонним инструментам):
//  - одно нажатие клавиши = одно действие: один Ctrl+C в игре или один снимок экрана. По таймеру игре ничего не шлётся, только смотрится экран (автопоказ, маршрут);
//    (исключения включаются настройками и игре ничего не шлют: автопоказ наград и маршрут экспедиции смотрят на экран сами);
//  - клавиши оценки перехватываются раньше игры (key-hook.js): реагируем только на них, нажатия не записываются;
//  - память игры не читается, в процесс игры ничего не внедряется;
//  - окна не перехватывают клики игры (окно цены не забирает фокус, пока им не начали пользоваться).

const { app, BrowserWindow, Tray, Menu, globalShortcut, clipboard, ClipboardItem, screen, shell, desktopCapturer, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const { Ninja } = require('../src/ninja');
const { Rewards } = require('../src/rewards');
const { sweepTmp, panelRegion } = require('../src/scan');
const { toBmp } = require('../src/bmp');
const { runScript } = require('../src/ocr');
const { readRewards, looksLikeList, rememberLanguage, ocrLanguages } = require('../src/reward-scan');
const { looksLikeItem } = require('../src/item-parser');
const { describe, makeProbe, isExternal } = require('../src/errors');
const Ritual = require('../public/ritual');
const { DropInfo } = require('../src/dropinfo');
const { makeDropPrices } = require('../src/drop-prices');
const { TradeClient } = require('../src/trade-client');
const { TradeData } = require('../src/trade-data');
const { PriceChecker } = require('../src/pricing');
const { Hub } = require('../src/hub');
const { Settings } = require('../src/settings');
const { makeUpdateCheck } = require('../src/update');
const { createServer } = require('../src/server');
const Evaluate = require('../public/evaluate');
const I18n = require('../public/i18n');
const T = I18n.t;
const { ritualCatalog, ritualLabels } = require('../src/ritual-prices');
const { Grabber } = require('../src/grab');
const { RewardPrices } = require('../src/reward-prices');
const { ListMemory } = require('../src/list-memory');
const { AutoScan, RitualAuto, panelLook, partlyHidden, listCheck, ritualCheck, watchClosed, HEIGHT: AUTO_HEIGHT } = require('./auto-scan');
const { ExpeditionRoute } = require('./expedition-route');
const { counterBox, digitsImage, parseCount, HEIGHT: ROUTE_HEIGHT } = require('../src/expedition');
const { ocrFile } = require('../src/ocr');
const { KeySender } = require('./keysender');
const { KeyHook } = require('./key-hook');
const { boxOf, awayTracker, LABEL_W } = require('./cursor-away');
const { GameWatch } = require('./game-watch');
const { copyItemText, saveClipboard } = require('./clipboard-copy');

const PORT = 37411; // постоянный порт, чтобы страницы помнили свои настройки; если занят, берётся свободный
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
// у установленной программы id совпадает с appId установщика: под ним Windows подписывает уведомления и автозапуск
app.setAppUserModelId(app.isPackaged ? 'local.divornot' : 'DivOrNot');

let hubWin = null, popupWin = null, overlayWin = null, tray = null;
let srv = null, services = null, settings = null, keys = null;
let overlayLabels = false; // на экране подписи наград, а не только сообщение
let lastShown = null; // прочитанный список на экране: пересчитывается, когда из трейда приходит цена
const listMemory = new ListMemory(); // строки прокрученного списка, которые уже были видны
let autoScan = null, ritualAuto = null, overlayAuto = false; // подписи на экране появились сами: false | 'list' | 'ritual'
let closeWatch = null, autoList = []; // ждём закрытия окна наград; строки, подписанные автопоказом
let ritualReading = null; // автопоказ читает окно ритуала прямо сейчас
let overlayHidden = false; // подписи на время спрятаны: список закрылся или стал другим
let spare = null; // заранее загруженное окно подписей: по клавише не надо ждать его загрузки
let autoReading = null; // чтение списка автопоказом, которое идёт прямо сейчас
let routeWin = null, routeWinReady = null, route = null, routeDisp = null; // маршрут взрывчатки поверх карты
let quitting = false, popupTimer = null, overlayTimer = null, scanBusy = false, priceBusy = false;
let popupPoint = { x: 100, y: 100 }, popupHeight = 260;
let hotkeys = { price: null, scan: null, menu: null }; // true / false / null (не пытались)
let gameWatch = null;
let keyHook = null;

const POPUP_W = 460;
const HUB_W = 760, HUB_H = 630; // окно настроек: не закрывать игру целиком

function iconImage() {
  const p = path.join(__dirname, '..', 'build', 'icon.png');
  return fs.existsSync(p) ? nativeImage.createFromPath(p) : nativeImage.createEmpty();
}

// ---------- сервисы ----------
function createServices() {
  const dataDir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  sweepTmp(path.join(dataDir, 'tmp')); // остатки от прошлого запуска, если он завершился аварийно
  settings = new Settings(dataDir);
  // Контакт в User-Agent необязателен и берётся только из переменной окружения
  const contact = process.env.POE_HUB_CONTACT;
  const userAgent = `DivOrNot/${app.getVersion()} (personal tool${contact ? `; contact: ${contact}` : ''})`;
  const ninja = new Ninja({ dataDir, userAgent });
  const rewards = new Rewards({ dataDir, userAgent });
  const client = new TradeClient({ userAgent });
  const data = new TradeData({ client, dataDir });
  // отказ сайта по лимиту: в журнал, чтобы потом было видно, какой лимит сработал
  client.onLimit = (l) => fs.appendFile(path.join(dataDir, TIMINGS), `${new Date().toISOString().replace('T', ' ').slice(0, 19)} trade limit: ${l.kind}, wait ${l.retryAfter} s, rules ${l.rules}, state ${l.state}\n`, () => {});
  const localized = new Map(); // язык → справочники этого языка, загружаются при первом предмете на нём
  const dataFor = (lang) => {
    if (!localized.has(lang)) localized.set(lang, new TradeData({ client, dataDir, lang }));
    return localized.get(lang);
  };
  const checker = new PriceChecker({ trade: client, data, dataFor, ninja, getLeague: () => settings.get().league });
  ninja.tradeLeagues = () => (data.raw && data.raw.leagues) || []; // список лиг дополняется лигами трейда
  const dropInfo = new DropInfo({ dataDir, userAgent, isUnique: (n) => !!data.uniques && data.isUnique(n) });
  const dropPrices = makeDropPrices({ ninja, getLeague: () => settings.get().league });
  const probe = makeProbe();
  const hub = new Hub({ checker, dropInfo, dropPrices, probe });
  // время показа окна цены отсчитывается от появления ответа (и после паузы лимита), а не от нажатия клавиши
  hub.on(({ entry }) => { if ((entry.wait || entry.state !== 'busy') && popupWin && popupWin.isVisible()) armPopupTimer(entry.wait ? Math.max(0, entry.wait.until - Date.now()) : 0); });
  const updates = makeUpdateCheck({ repo: require('../package.json').updateRepo, current: app.getVersion(), userAgent });
  // награды, которых нет на poe.ninja (камни умений и часть рун), оцениваются по трейду
  const rewardPrices = new RewardPrices({ trade: client, data, dataDir, rate: (id, league) => checker.currencyToDiv(id, league) });
  rewardPrices.onUpdate(() => redrawList().catch((e) => console.error('reward prices:', e.message)));
  // общий файл этих цен, который GitHub собирает раз в день: с ним они есть сразу, без очереди в трейд
  const sharedPrices = `https://raw.githubusercontent.com/${require('../package.json').updateRepo}/prices/prices.json`;
  const pullPrices = () => rewardPrices.pull(sharedPrices, { userAgent });
  pullPrices();
  setInterval(pullPrices, 6 * 60 * 60 * 1000).unref();
  services = { ninja, rewards, rewardPrices, client, data, dataFor, checker, hub, settings, dataDir, probe, updates };
  // Прогрев в фоне: к первой оценке всё уже загружено
  ninja.get(settings.get().league).catch(() => {});
  data.ready().catch(() => {});
  rewards.get();
  setInterval(() => rewards.get(), 30 * 60 * 1000).unref();
  setInterval(() => data.ready().catch(() => {}), 30 * 60 * 1000).unref();
  // цены обновляются в фоне, чтобы к нажатию клавиши уже были свежими (запрос идёт, только когда срок вышел)
  setInterval(() => ninja.get(settings.get().league).catch(() => {}), 2 * 60 * 1000).unref();
}

// ---------- окна ----------
function webPrefs() {
  return { contextIsolation: true, nodeIntegration: false, sandbox: true };
}

function lockNavigation(win) {
  const origin = `http://127.0.0.1:${srv.port}`;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origin)) e.preventDefault(); });
}

// Окно настроек открывается поверх игры посередине того экрана, где курсор
function showHub() {
  if (!hubWin) return;
  hidePopup();
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = Math.min(HUB_W, wa.width - 40), height = Math.min(HUB_H, wa.height - 40);
  hubWin.setBounds({ x: wa.x + Math.round((wa.width - width) / 2), y: wa.y + Math.round((wa.height - height) / 2), width, height });
  hubWin.show();
  hubWin.setAlwaysOnTop(true, 'screen-saver');
  hubWin.focus();
}

function hideHub() {
  if (hubWin && hubWin.isVisible()) hubWin.hide();
}

function toggleHub() {
  if (hubWin && hubWin.isVisible() && hubWin.isFocused()) hideHub();
  else showHub();
}

// Программа живёт в трее: окно настроек создаётся скрытым и появляется по клавише или значку
function createHubWindow() {
  hubWin = new BrowserWindow({
    width: HUB_W, height: HUB_H, show: false, frame: false, skipTaskbar: true, alwaysOnTop: true, title: 'DivOrNot',
    backgroundColor: '#0f1116', icon: iconImage(), webPreferences: webPrefs(),
  });
  hubWin.removeMenu();
  lockNavigation(hubWin);
  hubWin.loadURL(`http://127.0.0.1:${srv.port}/`);
  hubWin.on('close', (e) => { if (!quitting) { e.preventDefault(); hubWin.hide(); } });
  hubWin.on('blur', hideHub); // щёлкнули по игре или другому окну: настройки убираются
  hubWin.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') { e.preventDefault(); hideHub(); }
  });
}

function createPopupWindow() {
  popupWin = new BrowserWindow({
    width: POPUP_W, height: popupHeight, show: false, frame: false, resizable: false, movable: true, skipTaskbar: true,
    alwaysOnTop: true, focusable: false, hasShadow: true, backgroundColor: '#0f1116', webPreferences: webPrefs(),
  });
  popupWin.setAlwaysOnTop(true, 'screen-saver');
  lockNavigation(popupWin);
  popupWin.loadURL(`http://127.0.0.1:${srv.port}/popup.html`);
}

function placePopup() {
  const disp = screen.getDisplayNearestPoint(popupPoint);
  const wa = disp.workArea;
  const h = Math.min(popupHeight, wa.height - 20);
  let x = popupPoint.x + 24, y = popupPoint.y + 24;
  if (x + POPUP_W > wa.x + wa.width) x = popupPoint.x - POPUP_W - 24; // не помещается справа — слева от курсора
  if (y + h > wa.y + wa.height) y = wa.y + wa.height - h - 8;
  x = Math.max(wa.x, x); y = Math.max(wa.y, y);
  popupWin.setBounds({ x, y, width: POPUP_W, height: h });
}

function armPopupTimer(extraMs = 0) {
  clearTimeout(popupTimer);
  popupTimer = setTimeout(function tick() {
    if (!popupWin || !popupWin.isVisible()) return;
    // Пока цена ещё считается, курсор над окном или в нём что-то вводят, не скрываем
    const latest = services.hub.history[0];
    if (latest && latest.state === 'busy') { popupTimer = setTimeout(tick, 2000); return; }
    const c = screen.getCursorScreenPoint(), b = popupWin.getBounds();
    if (c.x >= b.x && c.x <= b.x + b.width && c.y >= b.y && c.y <= b.y + b.height) { popupTimer = setTimeout(tick, 2000); return; }
    hidePopup();
  }, settings.get().popupSeconds * 1000 + extraMs);
}

function showPopup() {
  // в окне не должна оставаться цена прошлого предмета, пока разбирается новый
  popupWin.webContents.executeJavaScript('window.__loading && window.__loading()').catch(() => {});
  placePopup();
  popupWin.showInactive();
  popupWin.setAlwaysOnTop(true, 'screen-saver');
  armPopupTimer();
}

function hidePopup() {
  clearTimeout(popupTimer);
  if (popupWin && popupWin.isVisible()) { popupWin.setFocusable(false); popupWin.hide(); }
}

// ---------- главная клавиша: предмет под курсором, а если его там нет, награды на экране ----------
async function onPriceHotkey() {
  if (priceBusy) return;
  priceBusy = true;
  try {
    // Обычно перехватчик (key-hook.js) не пускает клавишу в игру вовсе. Если он не работает, D ещё зажата, а у неё в игре своё
    // действие (персонаж идёт к курсору): отпускаем её для игры до всего остального, Ctrl+C пойдёт уже после этого.
    if (!(keyHook && keyHook.active) && keys && keys.release) keys.release(settings.get().priceHotkey);
    popupPoint = screen.getCursorScreenPoint();
    // Ctrl+C должен уйти в игру, а не в открытое окно настроек или в окно цены, где только что вводили число
    const inHub = !!hubWin && hubWin.isVisible();
    const inPopup = !!popupWin && popupWin.isVisible() && popupWin.isFocused();
    if (inPopup) hidePopup();
    if (inHub) hideHub();
    if (inHub || inPopup) await sleep(200);
    const text = await copyItemText({ clipboard, ClipboardItem, copy: () => keys.copy(), sleep });
    if (!looksLikeItem(text)) {
      // под курсором не предмет: значит нужны цены наград (экспедиция или ритуал)
      onScanHotkey().catch((e) => console.error('reward scan:', e));
      return;
    }
    showPopup();
    // цена считается без блокировки клавиши: следующий предмет можно проверить, не дожидаясь этого
    services.hub.check(text, { source: 'hotkey' }).catch((e) => console.error('price check:', e));
  } catch (e) {
    console.error('price hotkey:', e);
  } finally {
    priceBusy = false;
  }
}

// ---------- награды экспедиции по клавише ----------
// Подписи наград убираются, когда курсор уходит от списка (окно наград обычно закрывают, отведя мышь к крестику).
// Экран при этом не читается: смотрим только положение курсора, и только пока подписи на экране.
let cursorWatch = null;
function watchCursorAway(box) {
  stopCursorWatch();
  if (!box) return;
  const away = awayTracker(box);
  away(screen.getCursorScreenPoint());
  cursorWatch = setInterval(() => { if (away(screen.getCursorScreenPoint())) closeOverlay(); }, 150);
}
function stopCursorWatch() {
  if (cursorWatch) { clearInterval(cursorWatch); cursorWatch = null; }
}

function closeOverlay() {
  clearTimeout(overlayTimer);
  stopCursorWatch();
  if (closeWatch) { closeWatch.stop(); closeWatch = null; }
  overlayLabels = false;
  overlayAuto = false;
  overlayHidden = false;
  lastShown = null;
  listMemory.reset();
  if (overlayWin) { try { overlayWin.destroy(); } catch { /* уже закрыто */ } overlayWin = null; }
}

// Убрать подписи с глаз сразу, не дожидаясь решения; вернуть, если они всё же нужны
function hideOverlay() {
  if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible()) { overlayWin.hide(); overlayHidden = true; }
}
function unhideOverlay() {
  if (overlayHidden && overlayWin && !overlayWin.isDestroyed()) overlayWin.showInactive();
  overlayHidden = false;
}

// Сколько заняли этапы: в файл рядом с данными, чтобы по нему можно было понять, где теряется время
const TIMINGS = 'timings.log';
function logTiming(kind, parts) {
  try {
    const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${kind}: ${Object.entries(parts).map(([k, v]) => `${k} ${Math.round(v)} ms`).join(', ')}\n`;
    fs.appendFile(path.join(services.dataDir, TIMINGS), line, () => {});
  } catch { /* журнал не важнее самой работы */ }
}
function trimTimings() {
  try {
    const file = path.join(services.dataDir, TIMINGS);
    if (fs.statSync(file).size > 200 * 1024) fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').slice(-500).join('\n'));
  } catch { /* файла ещё нет */ }
}

function newOverlay(b) {
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height, show: false, frame: false, transparent: true, resizable: false, movable: false,
    skipTaskbar: true, focusable: false, hasShadow: false, alwaysOnTop: true, backgroundColor: '#00000000', webPreferences: webPrefs(),
  });
  win.setIgnoreMouseEvents(true); // клики проходят в игру
  win.setAlwaysOnTop(true, 'screen-saver');
  const ready = win.loadURL(`http://127.0.0.1:${srv.port}/overlay.html`);
  ready.catch(() => {});
  return { win, ready };
}

function prepareOverlay() {
  if (!quitting && (!spare || spare.win.isDestroyed())) spare = newOverlay(screen.getPrimaryDisplay().bounds);
}

async function openOverlay(disp) {
  const next = spare && !spare.win.isDestroyed() ? spare : newOverlay(disp.bounds);
  spare = null;
  overlayWin = next.win;
  overlayWin.setBounds(disp.bounds);
  await next.ready;
  if (overlayWin === next.win) {
    overlayWin.showInactive();
    overlayWin.setBounds(disp.bounds); // на мониторе с другим масштабом размер принимается только у показанного окна
  }
  setTimeout(prepareOverlay, 1000);
}

// подписи строк списка: цена и, если у награды есть ценные руны, их названия
const overlayRows = (rows) => rows.map((r) => ({ ...Evaluate.labelText(r), runes: Evaluate.runeNames(r.runes), x: r.ln.x, y: r.ln.y, w: r.ln.w, h: r.ln.h, name: r.item ? r.item.name : null }));

// Подписи по прочитанному списку с ценами из трейда → { ev, rows }
async function drawList({ read, thr, sf, league, pending }) {
  const ev = Evaluate.run(read.scan.ocrs, read.vocab, { thr, ...services.rewardPrices.options(league) });
  // пока какая-то строка не прочиталась, дороже всех может оказаться она: лучшую не отмечаем
  if (pending && ev.rows.some((r) => !r.item)) for (const r of ev.rows) r.isBest = false;
  const rows = overlayRows(ev.rows);
  const more = pending ? [] : scrolledAway(ev); // в память идут только полные чтения
  if (overlayWin) await overlayWin.webContents.executeJavaScript(`window.__show(${JSON.stringify({ rows, remnant: Evaluate.remnantText(ev.rows), more, scale: sf, pending })})`);
  return rows;
}

// пришла цена из трейда: пересчитываем то, что на экране
async function redrawList() {
  if (lastShown && overlayWin && overlayLabels && overlayAuto !== 'ritual') await drawList(lastShown);
}

// Список прокручивается: если за краем есть награда дороже всех видимых, говорим, где она
function scrolledAway(ev) {
  const seen = listMemory.see(ev.rows.map((r) => ({ key: r.item ? `${r.item.name}×${r.qty}` : `?${r.text}`, total: r.priced ? r.total : null, name: r.item && r.item.name, qty: r.qty, ex: r.ex })));
  return [['above', 'выше дороже: {0}'], ['below', 'ниже дороже: {0}']].filter(([side]) => seen[side])
    .map(([side, text]) => I18n.t(text, `${seen[side].name}${seen[side].qty > 1 ? ` ×${seen[side].qty}` : ''} — ${Evaluate.money(seen[side].total, seen[side].ex)}`));
}

const rewardNames = (lang) => services.rewards.aliases(lang); // названия наград на языке игры

// Узнать в трейде цены наград, которых нет на poe.ninja: сначала те, что на экране, потом остальные из списка наград
function wantPrices(read, snap, league) {
  const onScreen = Evaluate.run(read.scan.ocrs, read.vocab, {}).rows.filter((r) => r.item && !r.priced).map((r) => r.item.english || r.item.name);
  services.rewardPrices.want(league, onScreen);
  wantAllPrices(snap);
}

// Все награды из списка, которых нет на poe.ninja: в конец очереди, камни 20 уровня вперёд
function wantAllPrices(snap) {
  const known = new Set(snap.items.filter((i) => i.value != null).map((i) => i.name));
  const names = services.rewards.get().items.map((e) => e.name).filter((n) => !known.has(n));
  services.rewardPrices.want(snap.league, names.sort((a, b) => /\(Level 20\)$/.test(b) - /\(Level 20\)$/.test(a)), { first: false });
}

// После запуска и пока идёт игра, цены наград узнаются заранее и понемногу: к открытию списка они обычно уже есть
async function prefetchPrices(atStart = false) {
  if (!atStart && (!gameWatch || !gameWatch.game)) return;
  const snap = await services.ninja.current(settings.get().league);
  if (snap.items.length) wantAllPrices(snap);
}

// Снимок в том виде, в каком его читает распознавание: место списка вырезано заранее, картинка целиком делается,
// только если понадобится
const bmpOf = (img) => { const { width, height } = img.getSize(); return toBmp(img.toBitmap(), width, height); };
function pictures(img) {
  const region = panelRegion(img.getSize());
  return {
    img, mime: 'image/bmp', buffer: () => bmpOf(img),
    panel: region ? { buffer: bmpOf(img.crop({ x: region.x, y: region.y, width: region.w, height: region.h })), mime: 'image/bmp' } : null,
  };
}

// подписи наград поверх игры по прочитанному списку → строки подписей. pending: чтение ещё уточняется
async function showRows(read, snap, thr, sf, pending = false) {
  const league = snap.league; // в настройках лига может быть пустой («по умолчанию»), трейду нужно название
  wantPrices(read, snap, league);
  lastShown = { read, thr, sf, league, pending };
  return drawList(lastShown);
}

// test: { buffer, mime } вместо снимка экрана, для проверки без игры
async function onScanHotkey(test) {
  // клавишу нажали, пока автопоказ читает список: дожидаемся его, а не пропускаем нажатие молча
  if (autoReading && await autoReading) return;
  if (ritualReading && !overlayLabels && await ritualReading) return;
  if (scanBusy) {
    if (overlayLabels) closeOverlay(); // цены уже на экране и уточняются: повторное нажатие их убирает
    return;
  }
  let closed = false;
  if (overlayWin) {
    const labels = overlayLabels;
    closeOverlay();
    if (labels) return; // повторное нажатие убирает подписи
    closed = true; // висело только сообщение: убираем его и считаем заново
  }
  scanBusy = true;
  let dismissed = () => false;
  try {
    const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const sf = disp.scaleFactor || 1;
    let image = test;
    if (!image) {
      // окна настроек и цены прошлого предмета не должны попасть на снимок и закрыть собой награды
      const shown = [popupWin, hubWin, routeWin].some((w) => w && w.isVisible());
      hidePopup();
      hideHub();
      hideRoute();
      if (shown || closed) await sleep(250); // даём окнам исчезнуть с экрана
      // Единственный снимок экрана на это нажатие клавиши
      const shot = await screenShot(disp, Math.round(disp.bounds.width * sf), Math.round(disp.bounds.height * sf));
      if (!shot) throw new Error(T('Не удалось сделать снимок экрана'));
      image = pictures(shot);
    } else {
      const img = nativeImage.createFromBuffer(test.buffer);
      if (!img.isEmpty()) image = pictures(img);
    }

    await openOverlay(disp);
    await overlayWin.webContents.executeJavaScript(`window.__status(${JSON.stringify(T('Считаю награды…'))}, false)`);
    const s = settings.get();
    const snap = await services.ninja.current(s.league);
    if (!snap.items.length) throw services.ninja.lastError || new Error(T('Цены ещё загружаются, повтори через несколько секунд'));
    const win = overlayWin;
    const gone = () => overlayWin !== win; // подписи убрали, пока считалось
    dismissed = gone;
    // ритуал узнаётся сразу по картинке: чтение текста заняло бы лишнюю секунду
    let quick = null;
    if (image.img && noList(image.img)) {
      quick = await showRitual(image, null, sf, s, disp, !test, 2).catch((e) => { console.error('ritual:', e.message); return null; });
      if ((quick && quick.shown) || gone()) return;
    }
    const { scan, vocab, lang, grid } = await readRewards({
      ...image, items: snap.items, rewards: services.rewards.get().items, aliases: rewardNames, tmpDir: path.join(services.dataDir, 'tmp'), data: services.data, dataFor: services.dataFor,
      gridInImage: () => (quick ? quick.grid : gridInImage(image)), // уже искали: второй раз не надо
      onEarly: async (part) => { if (!gone()) overlayLabels = (await showRows(part, snap, s.thr, sf, true)).length > 0; },
    });
    if (gone()) return;
    // Окно ритуала узнаётся по своим подписям, а на других языках по сетке; иначе это список наград экспедиции
    if (grid) {
      await showRitual(image, grid, sf, s, disp, !test);
      return;
    }
    const rows = await showRows({ scan, vocab, lang }, snap, s.thr, sf);
    if (gone()) return;
    overlayLabels = rows.length > 0;
    clearTimeout(overlayTimer);
    if (!overlayLabels) overlayTimer = setTimeout(closeOverlay, 6000);
    else {
      const ref = !test && referenceFrame(image.img); // проверочная картинка: окна на экране нет
      keepLabels(ref ? listCheck(ref.frame) : null, disp, boxOf(rows, sf, disp.bounds, LABEL_W), s.overlaySeconds);
    }
  } catch (e) {
    console.error('reward scan:', e.message);
    if (dismissed()) return;
    // ошибка могла случиться ещё на снимке экрана, когда окна подписей нет: показываем всё равно
    if (!overlayWin) await openOverlay(screen.getDisplayNearestPoint(screen.getCursorScreenPoint())).catch(() => {});
    if (overlayWin) {
      const problem = isExternal(e) ? await describe(e, { probe: services.probe }) : null;
      const text = problem ? `${problem.title}\n${problem.sideLabel}. ${problem.text}` : e.message;
      await overlayWin.webContents.executeJavaScript(`window.__status(${JSON.stringify(text)}, true)`).catch(() => {});
      clearTimeout(overlayTimer);
      overlayTimer = setTimeout(closeOverlay, problem ? 10000 : 6000);
    }
  } finally {
    scanBusy = false;
  }
}

async function screenShot(disp, width, height) {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
  const src = sources.find((s) => String(s.display_id) === String(disp.id)) || sources[0];
  return src ? src.thumbnail : null;
}

// ---------- автопоказ цен ----------
const cursorDisplay = () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

// маленькая копия экрана: по ней видно, открыто ли окно наград
const frameOf = (img) => { const { width, height } = img.getSize(); return { bitmap: img.toBitmap(), width, height }; };
// Лёгкий снимок: постоянный помощник копирует экран обычным системным вызовом (около 2 мс процессора против ~100 мс у снимка
// средствами Electron), поэтому автопоказ может смотреть на экран часто и не мешать игре. Не получилось (PowerShell ограничен,
// помощник упал): прежний способ, но тогда смотрим реже, чтобы не нагружать компьютер.
const grabber = process.env.POE2_HUB_NOGRAB ? null : new Grabber();
const PACE_LIGHT = 250, PACE_HEAVY = 700; // мс между взглядами на экран
let grabRetryAt = 0; // после неудачи до этого времени помощник не пробуем
let pacing = null;
function setPace(mode) {
  if (pacing === mode) return;
  pacing = mode;
  for (const w of [autoScan, ritualAuto]) if (w) w.pace(mode === 'light' ? PACE_LIGHT : PACE_HEAVY);
}
// помощник нужен, пока включён автопоказ (или он уже работает); после неудачи минуту не пробуем, потом запустится заново
const grabUsable = () => !!grabber && Date.now() >= grabRetryAt && (grabber.active || !!settings.get().autoScan);
const screenRect = (disp) => { try { return screen.dipToScreenRect(null, disp.bounds); } catch { return disp.bounds; } }; // в точках экрана, не в масштабированных
function grabFailed(e) {
  console.error('screen grab:', e.message);
  grabRetryAt = Date.now() + 60 * 1000;
  setPace('heavy');
}

// Два наблюдателя (список и ритуал) смотрят почти одновременно: снимок для них делается один
let lastSmall = null;
function smallShot(disp = cursorDisplay()) {
  const now = Date.now();
  const light = grabUsable();
  if (lastSmall && lastSmall.id === disp.id && now - lastSmall.at < (light ? 40 : 200)) return lastSmall.frame;
  const viaElectron = () => screenShot(disp, Math.round(AUTO_HEIGHT * disp.bounds.width / disp.bounds.height), AUTO_HEIGHT).then((img) => (img ? frameOf(img) : null));
  let frame;
  if (light) {
    const r = screenRect(disp);
    frame = grabber.frame(r, Math.round(AUTO_HEIGHT * r.width / r.height), AUTO_HEIGHT).then((f) => { setPace('light'); return f; }, (e) => { grabFailed(e); return viaElectron(); });
  } else frame = viaElectron();
  lastSmall = { id: disp.id, at: now, frame };
  frame.catch(() => { if (lastSmall && lastSmall.frame === frame) lastSmall = null; });
  return frame;
}

// Место списка в полном размере, для чтения текста (то же, что даёт pictures(), но без снимка всего экрана). null: помощника нет
async function panelPicture(disp) {
  if (!grabUsable()) return null;
  try {
    const r = screenRect(disp);
    const w = Math.min(r.width, Math.round(r.height * 0.65)), h = Math.round(r.height * 0.85);
    const f = await grabber.frame({ x: r.x, y: r.y, width: w, height: h }, w, h);
    const bmp = toBmp(f.bitmap, w, h);
    return { img: null, mime: 'image/bmp', buffer: () => bmp, panel: { buffer: bmp, mime: 'image/bmp' } };
  } catch (e) {
    grabFailed(e);
    return null;
  }
}

// Такая же копия снимка, с которого читались награды: с ней сравнивается то, что на экране потом
function referenceFrame(img) {
  const { height } = img.getSize();
  return height ? { frame: frameOf(img.resize({ height: AUTO_HEIGHT, quality: 'good' })), scale: AUTO_HEIGHT / height } : null;
}

// Подписи держатся, пока открыто окно наград. Если окно на снимке не опознать, остаются прежние правила:
// по времени и по уходу курсора
function keepLabels(isOpen, disp, box, seconds) {
  clearTimeout(overlayTimer);
  stopCursorWatch();
  if (closeWatch) { closeWatch.stop(); closeWatch = null; }
  unhideOverlay(); // прежнее слежение могло спрятать подписи на первом кадре без окна
  // как и при автопоказе: подписи прячутся с первого кадра без окна, не дожидаясь второго
  if (isOpen) closeWatch = watchClosed({ capture: () => smallShot(disp), isOpen, onClosed: closeOverlay, onMiss: hideOverlay, onBack: unhideOverlay, interval: grabUsable() ? PACE_LIGHT : 500 });
  else { overlayTimer = setTimeout(closeOverlay, seconds * 1000); watchCursorAway(box); }
}

// Список появился: прочитать и подписать. Молча: если это не список, на экране ничего не появляется
async function showList(info = {}) {
  if (scanBusy) return false;
  scanBusy = true;
  const t0 = Date.now();
  let tShot = t0, tFirst = 0;
  try {
    const disp = cursorDisplay();
    const sf = disp.scaleFactor || 1;
    let pic = await panelPicture(disp);
    if (!pic) {
      const shot = await screenShot(disp, Math.round(disp.bounds.width * sf), Math.round(disp.bounds.height * sf));
      pic = shot && pictures(shot);
    }
    tShot = Date.now();
    const s = settings.get();
    const snap = await services.ninja.current(s.league);
    if (!pic || !snap.items.length) return false;
    let early = false; // подписи уже показаны по первым проходам
    const read = await readRewards({
      ...pic, panelOnly: true, items: snap.items, rewards: services.rewards.get().items, aliases: rewardNames, tmpDir: path.join(services.dataDir, 'tmp'), data: services.data, dataFor: services.dataFor,
      // только когда подписей ещё нет: иначе неполное чтение заменило бы полное
      // (спрятанные из-за смены списка прежние подписи тоже заменяются)
      onEarly: async (part) => {
        if ((overlayWin && !overlayHidden) || !looksLikeList(part)) return;
        if (!overlayWin) await openOverlay(disp);
        autoList = await showRows(part, snap, s.thr, sf, true);
        unhideOverlay();
        overlayLabels = early = true;
        overlayAuto = 'list';
        tFirst = Date.now();
      },
    });
    if (!looksLikeList(read)) { if (early) closeOverlay(); return false; }
    const rows = overlayRows(Evaluate.run(read.scan.ocrs, read.vocab, { thr: s.thr }).rows);
    if (!rows.length) return false;
    // всплывающая подсказка закрыла часть списка: прежние подписи полнее
    if (!early && overlayAuto === 'list' && overlayWin && partlyHidden(autoList, rows)) return true;
    autoList = rows;
    if (!overlayWin) await openOverlay(disp);
    await showRows(read, snap, s.thr, sf);
    unhideOverlay();
    clearTimeout(overlayTimer); // подписи держатся, пока открыт список
    stopCursorWatch();
    if (closeWatch) { closeWatch.stop(); closeWatch = null; } // за закрытием следит сам автопоказ
    overlayLabels = true;
    overlayAuto = 'list';
    const end = Date.now();
    logTiming(info.framed ? 'list' : 'list (window frame not recognized)', { wait: info.waited || 0, shot: tShot - t0, 'first labels': tFirst ? tFirst - t0 : 0, 'final labels': end - t0, total: (info.waited || 0) + end - t0 });
    return true;
  } finally {
    scanBusy = false;
  }
}

function applyAutoScan() {
  const on = settings.get().autoScan;
  // помощник запускается вместе с автопоказом (около секунды при первом запуске) и не висит в памяти, пока он выключен
  if (grabber) { if (on) grabber.start().then(() => setPace('light')).catch((e) => grabFailed(e)); else grabber.stop(); }
  for (const watch of [autoScan, ritualAuto]) {
    if (!watch) continue;
    if (on) watch.start();
    else watch.stop();
  }
}

// ---------- маршрут взрывчатки в экспедиции ----------
// Смотрим, только когда впереди игра и на экране нет других наших окон: они закрывают карту
const routeAllowed = () => !!gameWatch && gameWatch.game && !scanBusy && !overlayWin && !(hubWin && hubWin.isVisible());

async function routeShot() {
  const disp = cursorDisplay();
  const img = await screenShot(disp, Math.round(ROUTE_HEIGHT * disp.bounds.width / disp.bounds.height), ROUTE_HEIGHT);
  if (!img) return null;
  const frame = frameOf(img);
  // открыт список наград: карту он закрывает, и номера мешали бы его читать
  if (panelLook(frame.bitmap, frame.width, frame.height).open) return null;
  routeDisp = disp;
  return { data: frame.bitmap, width: frame.width, height: frame.height };
}

// Число зарядов над кнопкой взрывчатки: из маленькой вырезки полного снимка берутся цифры и отдаются на распознавание
async function readCount() {
  const disp = routeDisp || cursorDisplay();
  const sf = disp.scaleFactor || 1;
  const shot = await screenShot(disp, Math.round(disp.bounds.width * sf), Math.round(disp.bounds.height * sf));
  if (!shot) return null;
  const { width, height } = shot.getSize();
  const dir = path.join(services.dataDir, 'tmp');
  try {
    const crop = shot.crop(counterBox(width, height));
    const size = crop.getSize();
    const bitmap = crop.toBitmap();
    fs.mkdirSync(dir, { recursive: true });
    for (const digits of [48, 64, 32]) { // разные размеры не читаются на разных числах
      const image = digitsImage(bitmap, size.width, size.height, { size: digits });
      if (!image) return null;
      // у каждой попытки свой файл: прошлый распознавание может ещё держать открытым
      const file = path.join(dir, `charges-${Date.now()}-${digits}.png`);
      fs.writeFileSync(file, nativeImage.createFromBitmap(image.data, { width: image.width, height: image.height }).toPNG());
      try {
        const res = await ocrFile(file, { scale: 1 });
        const count = parseCount(res.lines.map((l) => l.text).join(' '));
        if (count != null) return count;
      } finally {
        fs.rm(file, { force: true }, () => {}); // занят: уберётся при следующем запуске
      }
    }
    return null;
  } catch (e) {
    console.error('charge counter:', e.message);
    return null;
  }
}

async function showRoute(view) {
  const b = routeDisp.bounds;
  if (!routeWin || routeWin.isDestroyed()) {
    routeWin = new BrowserWindow({
      x: b.x, y: b.y, width: b.width, height: b.height, show: false, frame: false, transparent: true, resizable: false, movable: false,
      skipTaskbar: true, focusable: false, hasShadow: false, alwaysOnTop: true, backgroundColor: '#00000000', webPreferences: webPrefs(),
    });
    routeWin.setIgnoreMouseEvents(true); // клики проходят в игру
    routeWin.setAlwaysOnTop(true, 'screen-saver');
    const win = routeWin;
    routeWinReady = win.loadURL(`http://127.0.0.1:${srv.port}/route.html`).catch((e) => { win.destroy(); throw e; });
  }
  await routeWinReady;
  routeWin.setBounds(b);
  await routeWin.webContents.executeJavaScript(`window.__route(${JSON.stringify({ ...view, scale: b.height / ROUTE_HEIGHT })})`);
  // пока окно готовилось, могли нажать клавишу, свернуть игру или выключить маршрут
  if (route && route.timer && routeAllowed() && !routeWin.isVisible()) routeWin.showInactive();
}

function hideRoute() {
  if (routeWin && !routeWin.isDestroyed() && routeWin.isVisible()) routeWin.hide();
}

function applyRoute() {
  if (!route) return;
  if (settings.get().expeditionRoute) route.start();
  else route.stop();
}

// Сетка окна ритуала по самой картинке (подписи окна на другом языке не читаются)
function gridInImage({ img }) {
  if (!img) return null;
  const { width, height } = img.getSize();
  return width ? Ritual.detectGrid({ data: img.toBitmap(), width, height }) : null; // порядок цветов для поиска линий не важен
}

// Скрытое окно, которое узнаёт предметы по картинкам. Живёт всё время, чтобы не готовить сотни картинок заново.
let scanWin = null, scanWinReady = null;
function recognizer() {
  if (scanWin && !scanWin.isDestroyed()) return scanWinReady;
  scanWin = new BrowserWindow({ show: false, width: 200, height: 100, webPreferences: { ...webPrefs(), backgroundThrottling: false } });
  lockNavigation(scanWin);
  const win = scanWin;
  win.webContents.on('render-process-gone', () => win.destroy()); // в следующий раз создастся заново
  scanWinReady = win.loadURL(`http://127.0.0.1:${srv.port}/overlay.html?recognize`).then(() => win, (e) => { win.destroy(); throw e; });
  return scanWinReady;
}

// Заранее, в фоне: цены уников и их картинки, чтобы по клавише не ждать
async function warmRitual() {
  try {
    const { keys } = await ritualCatalog(services.ninja, settings.get().league);
    if (!keys.length) return;
    const win = await recognizer();
    await win.webContents.executeJavaScript(`window.__prepare(${JSON.stringify(keys)}).then((t) => t.length)`);
  } catch (e) {
    console.error('warm ritual:', e.message);
  }
}

// Какие предметы видны в окне ритуала. candles: сетка считается ритуалом, только если у неё горят свечи
async function recognizeRitual(image, grid, candles = false) {
  const { refs, keys, exDiv } = await ritualCatalog(services.ninja, settings.get().league);
  if (!refs.length) throw new Error(T('Цены ещё загружаются, повтори через несколько секунд'));
  const worker = await recognizer();
  // JPEG в разы меньше и кодируется за миллисекунды, а на сравнение картинок его потери не влияют
  const shot = image.img ? `data:image/jpeg;base64,${image.img.toJPEG(95).toString('base64')}` : `data:${image.mime};base64,${image.buffer.toString('base64')}`;
  const answer = await worker.webContents.executeJavaScript(`window.__recognize(${JSON.stringify({ shot, grid, refs: keys, candles })})`);
  return { answer, refs, exDiv };
}

// Окно ритуала появилось или в нём потрачена дань: посмотреть и подписать. Молча: если это не оно, на экране ничего не
// появляется. → { grid, scale } или null
async function showRitualAuto() {
  // свои окна закрывают часть наград: прочтём, когда их уберут
  if (scanBusy || [popupWin, hubWin].some((w) => w && w.isVisible())) return null;
  scanBusy = true;
  const t0 = Date.now();
  try {
    const disp = cursorDisplay();
    const sf = disp.scaleFactor || 1;
    // прежние подписи (свои или по клавише) стоят поверх предметов и мешали бы их узнать
    const again = overlayLabels && !!overlayWin && overlayWin.isVisible();
    const win = overlayWin;
    if (again) { overlayWin.hide(); await sleep(150); }
    let shot = null;
    try {
      shot = await screenShot(disp, Math.round(disp.bounds.width * sf), Math.round(disp.bounds.height * sf));
      if (!shot) return null;
      const { answer, refs, exDiv } = await recognizeRitual({ img: shot }, null, true);
      if (!answer.grid) return null;
      const out = ritualLabels(answer.found, refs, { exDiv, thr: settings.get().thr });
      const found = { grid: answer.grid, scale: AUTO_HEIGHT / shot.getSize().height, key: JSON.stringify(out.labels.map((l) => [l.name, Math.round(l.x), Math.round(l.y)])) };
      if (again && overlayWin !== win) return found; // подписи убрали клавишей, пока читали: не возвращаем
      if (!out.labels.length) {
        if (!again) return null;
        closeOverlay(); // всё разобрано: старые подписи не нужны
        return found;
      }
      if (!overlayWin) await openOverlay(disp);
      await overlayWin.webContents.executeJavaScript(`window.__showRitual(${JSON.stringify({ ...out, missing: answer.missing, scale: sf })})`);
      logTiming('ritual', { total: Date.now() - t0 });
      clearTimeout(overlayTimer); // подписи держатся, пока открыто окно
      stopCursorWatch();
      if (closeWatch) { closeWatch.stop(); closeWatch = null; } // за закрытием следит сам автопоказ
      unhideOverlay();
      overlayLabels = true;
      overlayAuto = 'ritual';
      return found;
    } finally {
      if (again && overlayWin && !overlayWin.isVisible()) overlayWin.showInactive();
    }
  } finally {
    scanBusy = false;
  }
}

// grid: null — окно распознавания само ищет сетку на картинке. need: при меньшем числе узнанных предметов это не окно
// ритуала, и ничего не показывается. → { shown, grid }: где нашлась сетка
async function showRitual(image, grid, sf, s, disp, live, need = 0) {
  if (!overlayWin) return { shown: false, grid };
  const win = overlayWin;
  const { answer, refs, exDiv } = await recognizeRitual(image, grid);
  const { found, missing } = answer;
  if (overlayWin !== win) return { shown: true, grid: answer.grid }; // подписи убрали, пока считалось
  if (need && (!answer.grid || found.length < need)) return { shown: false, grid: answer.grid };
  grid = answer.grid || grid;
  lastShown = null; // это не список наград: пришедшая из трейда цена не должна перерисовать окно ритуала
  const out = ritualLabels(found, refs, { exDiv, thr: s.thr });
  await overlayWin.webContents.executeJavaScript(`window.__showRitual(${JSON.stringify({ ...out, missing, scale: sf })})`);
  overlayLabels = out.labels.length > 0;
  clearTimeout(overlayTimer);
  if (!overlayLabels) { overlayTimer = setTimeout(closeOverlay, s.overlaySeconds * 1000); return { shown: true, grid }; }
  const ref = live && referenceFrame(image.img);
  keepLabels(ref ? ritualCheck(ref.frame, grid, ref.scale) : null, disp, boxOf(out.labels.map((l) => ({ x: l.x, y: l.y, w: l.width, h: l.height })), sf, disp.bounds), s.overlaySeconds);
  return { shown: true, grid };
}

// Похоже ли, что на экране не список наград: тогда сначала ищется окно ритуала, без чтения текста. Порог мягкий: при
// сомнении сначала читается список (значки рун в нём похожи на сетку ритуала)
function noList(img) {
  const ref = referenceFrame(img);
  return !!ref && !panelLook(ref.frame.bitmap, ref.frame.width, ref.frame.height).stillOpen;
}

// ---------- горячие клавиши ----------
function register(accel, fn) {
  try { return globalShortcut.register(accel, fn); } catch { return false; }
}

function applyHotkeys() {
  globalShortcut.unregisterAll();
  const s = settings.get();
  // запасная клавиша только для наград; если совпадает с главной, отдельно не нужна
  hotkeys = { price: register(s.priceHotkey, onPriceHotkey), scan: s.scanHotkey === s.priceHotkey || register(s.scanHotkey, () => onScanHotkey()), menu: register(s.menuHotkey, toggleHub) };
  // перехватчик берёт клавиши оценки раньше игры; окно настроек открывается обычной клавишей, ей нужен фокус
  if (keyHook) keyHook.set(s.gameOnly, [{ id: 'price', accel: hotkeys.price && s.priceHotkey }, { id: 'scan', accel: hotkeys.scan && s.scanHotkey }]);
  // вне игры клавиши отдаются обратно другим программам (заняты ли они, уже проверено строкой выше)
  if (s.gameOnly && gameWatch && !gameWatch.active) globalShortcut.unregisterAll();
  return hotkeys;
}

// Помощник, следящий за активным окном, нужен при «клавиши только в игре» и для автопоказа
function applyGameWatch() {
  if (!gameWatch) return;
  const s = settings.get();
  if (s.gameOnly || s.autoScan || s.expeditionRoute) gameWatch.start();
  else { gameWatch.stop(); gameWatch.active = true; }
}

// Запуск вместе с Windows: только у установленной программы, из исходников прописывать нечего
function applyAutostart() {
  if (!app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: settings.get().autostart });
}

// ---------- язык интерфейса ----------
function applyLanguage() {
  const before = I18n.lang;
  I18n.setLang(I18n.resolve(process.env.POE2_HUB_LANG || settings.get().lang, app.getLocale()));
  return I18n.lang !== before;
}

// окна перечитываются чуть позже, чтобы страница настроек успела получить ответ на сохранение
function reloadWindows() {
  setTimeout(() => {
    closeOverlay();
    if (spare) { spare.win.destroy(); spare = null; prepareOverlay(); }
    if (scanWin && !scanWin.isDestroyed()) scanWin.destroy();
    if (routeWin && !routeWin.isDestroyed()) routeWin.destroy(); // создастся заново уже на новом языке
    for (const w of [popupWin, hubWin]) if (w && !w.isDestroyed()) w.webContents.reload();
  }, 150);
}

// Первое распознавание в помощнике заметно дольше следующих: проделываем его заранее на пустой картинке
function warmOcr() {
  const dir = path.join(services.dataDir, 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  for (const n of [1, 2]) {
    const file = path.join(dir, `warm-${n}.bmp`);
    fs.writeFileSync(file, toBmp(Buffer.alloc(200 * 60 * 4, 255), 200, 60));
    ocrFile(file, { scale: 2 }).catch(() => {}).finally(() => fs.rm(file, { force: true }, () => {}));
  }
}

// ---------- запуск ----------
const trayMenu = () => Menu.buildFromTemplate([
  { label: T('Открыть настройки: {0}', settings.get().menuHotkey), click: showHub },
  { label: T('Предмет и награды: {0}', settings.get().priceHotkey), enabled: false },
  { label: T('Только награды: {0}', settings.get().scanHotkey), enabled: false },
  { type: 'separator' },
  { label: T('Выход'), click: () => { quitting = true; app.quit(); } },
]);

function buildTray() {
  tray = new Tray(iconImage().resize({ width: 16, height: 16 }));
  tray.setToolTip('DivOrNot');
  tray.setContextMenu(trayMenu());
  tray.on('click', showHub);
}

// Окна при запуске нет, поэтому один раз сказать, где программа и как её открыть
function announce() {
  const s = settings.get();
  const open = hotkeys.menu ? T('{0}: настройки', s.menuHotkey) : T('Настройки: щёлкни по значку в трее');
  const content = s.gameOnly ? T('Настройки: щёлкни по значку в трее. Клавиши действуют в игре') : `${open}. ${T('{0}: цена предмета', s.priceHotkey)}`;
  tray.displayBalloon({ title: T('DivOrNot работает в трее'), content, noSound: true });
}

// При каждом запуске: свежая ли версия. Сообщение только если вышла новая
async function checkVersion() {
  const v = await services.updates.check();
  if (v.state !== 'old' || !tray) return;
  tray.displayBalloon({ title: T('Вышла новая версия {0}', v.latest), content: T('У тебя {0}. Открой настройки, вкладка «О программе».', v.current), noSound: true });
}

app.whenReady().then(async () => {
  createServices();
  applyLanguage(); // до окон и трея, чтобы они сразу были на нужном языке
  // всё для первой оценки готовится заранее: помощники распознавания и названия на языке игры (с прошлого раза)
  const langFile = path.join(services.dataDir, 'reward-lang.txt');
  let gameLang = null;
  try { gameLang = fs.readFileSync(langFile, 'utf8').trim(); } catch { /* ещё ни разу не читали */ }
  gameLang = rememberLanguage(gameLang, (l) => fs.writeFile(langFile, l, () => {}));
  for (const l of new Set([I18n.lang, gameLang])) if (l && l !== 'en') services.dataFor(l).ready().catch(() => {});
  services.rewards.get(); // список наград с рунами обновляется в фоне, если устарел
  if (gameLang && gameLang !== 'en') services.rewards.aliases(gameLang); // и их названия на языке игры
  ocrLanguages().catch(() => {});
  warmOcr(); // оба помощника распознавания: проходы идут парами
  keys = new KeySender();
  keys.start();
  keys.warm();
  keyHook = new KeyHook({ onHit: (id) => (id === 'price' ? onPriceHotkey() : onScanHotkey().catch((e) => console.error('reward scan:', e))) });
  keyHook.start();

  const actions = {
    hotkeyState: () => hotkeys,
    applySettings: async (patch) => { const s = settings.set(patch); if (applyLanguage()) reloadWindows(); applyGameWatch(); applyAutoScan(); applyRoute(); applyAutostart(); const hk = applyHotkeys(); if (tray) tray.setContextMenu(trayMenu()); return { settings: s, hotkeys: hk }; },
    popup: (action, p) => {
      if (!popupWin) return;
      if (action === 'close') hidePopup();
      else if (action === 'resize') { popupHeight = Math.max(120, Math.min(900, Number(p.height) || popupHeight)); if (popupWin.isVisible()) placePopup(); }
      else if (action === 'focus') { popupWin.setFocusable(true); popupWin.focus(); armPopupTimer(); }
    },
    closeHub: hideHub,
    openExternal: (url) => shell.openExternal(url),
  };
  srv = createServer({ services, actions });
  try { await srv.listen(PORT); } catch { await srv.listen(0); }
  setTimeout(warmRitual, 4000);
  trimTimings();
  setInterval(warmRitual, 2 * 60 * 1000).unref();

  createHubWindow();
  createPopupWindow();
  prepareOverlay();
  buildTray();
  applyHotkeys();
  gameWatch = new GameWatch({ onChange: () => { applyHotkeys(); prefetchPrices().catch((e) => console.error('reward prices:', e.message)); } });
  setInterval(() => prefetchPrices().catch((e) => console.error('reward prices:', e.message)), 60 * 1000).unref();
  // и сразу после запуска, не дожидаясь игры: тогда к первой экспедиции собрано больше
  setTimeout(() => prefetchPrices(true).catch((e) => console.error('reward prices:', e.message)), 8000).unref();
  applyGameWatch();
  autoScan = new AutoScan({
    capture: smallShot,
    allowed: () => gameWatch.game,
    interval: grabber ? PACE_LIGHT : PACE_HEAVY,
    hide: hideOverlay,
    show: unhideOverlay,
    onList: (info) => {
      autoReading = showList(info).catch((e) => { console.error('auto scan:', e.message); return false; }).finally(() => { autoReading = null; });
      return autoReading;
    },
    away: () => !gameWatch.active,
    onGone: () => { if (overlayAuto === 'list') closeOverlay(); },
  });
  ritualAuto = new RitualAuto({
    capture: smallShot,
    interval: grabber ? PACE_LIGHT : PACE_HEAVY,
    hide: () => { if (overlayAuto === 'ritual') hideOverlay(); },
    show: unhideOverlay,
    allowed: () => gameWatch.game,
    onOpen: () => {
      ritualReading = showRitualAuto().catch((e) => { console.error('ritual auto:', e.message); return null; }).finally(() => { ritualReading = null; });
      return ritualReading;
    },
    away: () => !gameWatch.active,
    onGone: () => { if (overlayAuto === 'ritual') closeOverlay(); },
  });
  applyAutoScan();
  route = new ExpeditionRoute({ capture: routeShot, readCount, allowed: routeAllowed, show: showRoute, hide: hideRoute });
  applyRoute();
  applyAutostart();
  if (!process.env.POE2_HUB_SELFTEST) {
    announce();
    checkVersion().catch((e) => console.error('version check:', e.message));
  }

  // Самопроверка жмёт настоящий обработчик клавиши, а вместо Ctrl+C в игре кладёт образец в буфер
  const pressPriceKey = async (text) => {
    const real = keys;
    keys = { copy: () => clipboard.writeText(text), stop: () => real.stop() };
    try { await onPriceHotkey(); } finally { keys = real; }
  };
  const keepClipboard = () => saveClipboard(clipboard, ClipboardItem);

  if (process.env.POE2_HUB_SELFTEST) require('./selftest').run({ app, services, srv, clipboard, pressPriceKey, keepClipboard, showPopup, popupWindow: () => popupWin, closeOverlay, hubWindow: () => hubWin, toggleHub, onScanHotkey, overlayWindow: () => overlayWin, hotkeys: () => hotkeys, gameWatch: () => gameWatch, keyHook: () => keyHook, isRegistered: (a) => globalShortcut.isRegistered(a), setPopupPoint: (p) => { popupPoint = p; } });
});

app.on('second-instance', showHub);
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { if (autoScan) autoScan.stop(); if (ritualAuto) ritualAuto.stop(); if (route) route.stop(); globalShortcut.unregisterAll(); if (keys) keys.stop(); if (keyHook) keyHook.stop(); if (grabber) grabber.stop(); if (gameWatch) gameWatch.stop(); if (srv) srv.close(); });
app.on('window-all-closed', () => { /* живём в трее */ });
