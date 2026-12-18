'use strict';
// DivOrNot: значок в трее, окно настроек поверх игры, горячие клавиши, окно цены у курсора и подписи наград экспедиции поверх игры.
//
// Правила, которым следует программа (по требованиям Grinding Gear Games к сторонним инструментам):
//  - одно нажатие клавиши = одно действие: один Ctrl+C в игре или один снимок экрана; ничего по таймеру;
//  - память игры не читается, в процесс игры ничего не внедряется;
//  - окна не перехватывают клики игры (окно цены не забирает фокус, пока им не начали пользоваться).

const { app, BrowserWindow, Tray, Menu, globalShortcut, clipboard, ClipboardItem, screen, shell, desktopCapturer, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const { Ninja } = require('../src/ninja');
const { Rewards } = require('../src/rewards');
const { sweepTmp } = require('../src/scan');
const { readRewards } = require('../src/reward-scan');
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
const { KeySender } = require('./keysender');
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
let quitting = false, popupTimer = null, overlayTimer = null, scanBusy = false, priceBusy = false;
let popupPoint = { x: 100, y: 100 }, popupHeight = 260;
let hotkeys = { price: null, scan: null, menu: null }; // true / false / null (не пытались)
let gameWatch = null;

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
  services = { ninja, rewards, client, data, dataFor, checker, hub, settings, dataDir, probe, updates };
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
function closeOverlay() {
  clearTimeout(overlayTimer);
  overlayLabels = false;
  if (overlayWin) { try { overlayWin.destroy(); } catch { /* уже закрыто */ } overlayWin = null; }
}

async function openOverlay(disp) {
  const b = disp.bounds;
  overlayWin = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height, show: false, frame: false, transparent: true, resizable: false, movable: false,
    skipTaskbar: true, focusable: false, hasShadow: false, alwaysOnTop: true, backgroundColor: '#00000000', webPreferences: webPrefs(),
  });
  overlayWin.setIgnoreMouseEvents(true); // клики проходят в игру
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  await overlayWin.loadURL(`http://127.0.0.1:${srv.port}/overlay.html`);
  overlayWin.showInactive();
}

// test: { buffer, mime } вместо снимка экрана, для проверки без игры
async function onScanHotkey(test) {
  if (scanBusy) return;
  let closed = false;
  if (overlayWin) {
    const labels = overlayLabels;
    closeOverlay();
    if (labels) return; // повторное нажатие убирает подписи
    closed = true; // висело только сообщение: убираем его и считаем заново
  }
  scanBusy = true;
  try {
    const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const sf = disp.scaleFactor || 1;
    let image = test;
    if (!image) {
      // окна настроек и цены прошлого предмета не должны попасть на снимок и закрыть собой награды
      const shown = [popupWin, hubWin].some((w) => w && w.isVisible());
      hidePopup();
      hideHub();
      if (shown || closed) await sleep(250); // даём окнам исчезнуть с экрана
      // Единственный снимок экрана на это нажатие клавиши
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(disp.bounds.width * sf), height: Math.round(disp.bounds.height * sf) } });
      const src = sources.find((s) => String(s.display_id) === String(disp.id)) || sources[0];
      if (!src) throw new Error(T('Не удалось сделать снимок экрана'));
      image = { buffer: src.thumbnail.toPNG(), mime: 'image/png' };
    }

    await openOverlay(disp);
    await overlayWin.webContents.executeJavaScript(`window.__status(${JSON.stringify(T('Считаю награды…'))}, false)`);
    const s = settings.get();
    const snap = await services.ninja.current(s.league);
    if (!snap.items.length) throw services.ninja.lastError || new Error(T('Цены ещё загружаются, повтори через несколько секунд'));
    const { scan, vocab, grid } = await readRewards({ ...image, items: snap.items, rewards: services.rewards.get().items, tmpDir: path.join(services.dataDir, 'tmp'), data: services.data, dataFor: services.dataFor, gridInImage });
    // Окно ритуала узнаётся по своим подписям, а на других языках по сетке; иначе это список наград экспедиции
    if (grid) {
      await showRitual(image, grid, sf, s);
      return;
    }
    const ev = Evaluate.run(scan.ocrs, vocab, { thr: s.thr });
    const rows = ev.rows.map((r) => ({ ...Evaluate.labelText(r), x: r.ln.x, y: r.ln.y, w: r.ln.w, h: r.ln.h, name: r.item ? r.item.name : null }));
    if (!overlayWin) return;
    await overlayWin.webContents.executeJavaScript(`window.__show(${JSON.stringify({ rows, scale: sf })})`);
    overlayLabels = rows.length > 0;
    clearTimeout(overlayTimer);
    overlayTimer = setTimeout(closeOverlay, overlayLabels ? s.overlaySeconds * 1000 : 6000);
  } catch (e) {
    console.error('reward scan:', e.message);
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

// Сетка окна ритуала по самой картинке (подписи окна на другом языке не читаются)
function gridInImage(buffer) {
  const img = nativeImage.createFromBuffer(buffer);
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
  scanWinReady = win.loadURL(`http://127.0.0.1:${srv.port}/overlay.html`).then(() => win, (e) => { win.destroy(); throw e; });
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

async function showRitual(image, grid, sf, s) {
  if (!overlayWin) return;
  const { refs, keys, exDiv } = await ritualCatalog(services.ninja, settings.get().league);
  if (!refs.length) throw new Error(T('Цены ещё загружаются, повтори через несколько секунд'));
  const worker = await recognizer();
  const shot = `data:${image.mime};base64,${image.buffer.toString('base64')}`;
  const { found, missing } = await worker.webContents.executeJavaScript(`window.__recognize(${JSON.stringify({ shot, grid, refs: keys })})`);
  if (!overlayWin) return;
  const out = ritualLabels(found, refs, { exDiv, thr: s.thr });
  await overlayWin.webContents.executeJavaScript(`window.__showRitual(${JSON.stringify({ ...out, missing, scale: sf })})`);
  overlayLabels = out.labels.length > 0;
  clearTimeout(overlayTimer);
  overlayTimer = setTimeout(closeOverlay, s.overlaySeconds * 1000);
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
  // вне игры клавиши отдаются обратно другим программам (заняты ли они, уже проверено строкой выше)
  if (s.gameOnly && gameWatch && !gameWatch.active) globalShortcut.unregisterAll();
  return hotkeys;
}

// Помощник, следящий за активным окном, нужен только при «клавиши только в игре»
function applyGameWatch() {
  if (!gameWatch) return;
  if (settings.get().gameOnly) gameWatch.start();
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
    if (scanWin && !scanWin.isDestroyed()) scanWin.destroy();
    for (const w of [popupWin, hubWin]) if (w && !w.isDestroyed()) w.webContents.reload();
  }, 150);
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
  keys = new KeySender();
  keys.start();

  const actions = {
    hotkeyState: () => hotkeys,
    applySettings: async (patch) => { const s = settings.set(patch); if (applyLanguage()) reloadWindows(); applyGameWatch(); applyAutostart(); const hk = applyHotkeys(); if (tray) tray.setContextMenu(trayMenu()); return { settings: s, hotkeys: hk }; },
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
  setInterval(warmRitual, 2 * 60 * 1000).unref();

  createHubWindow();
  createPopupWindow();
  buildTray();
  applyHotkeys();
  gameWatch = new GameWatch({ onChange: () => applyHotkeys() });
  applyGameWatch();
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

  if (process.env.POE2_HUB_SELFTEST) require('./selftest').run({ app, services, srv, clipboard, pressPriceKey, keepClipboard, showPopup, popupWindow: () => popupWin, closeOverlay, hubWindow: () => hubWin, toggleHub, onScanHotkey, overlayWindow: () => overlayWin, hotkeys: () => hotkeys, gameWatch: () => gameWatch, isRegistered: (a) => globalShortcut.isRegistered(a), setPopupPoint: (p) => { popupPoint = p; } });
});

app.on('second-instance', showHub);
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { globalShortcut.unregisterAll(); if (keys) keys.stop(); if (gameWatch) gameWatch.stop(); if (srv) srv.close(); });
app.on('window-all-closed', () => { /* живём в трее */ });
