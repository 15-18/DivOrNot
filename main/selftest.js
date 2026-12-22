'use strict';
// Проверка без игры (POE2_HUB_SELFTEST=<папка>): оценивает образец предмета, показывает окно цены и сохраняет его снимок.
// Приложение остаётся запущенным, чтобы можно было проверить горячие клавиши снаружи.
const fs = require('fs');
const path = require('path');

exports.run = async function run(ctx) {
  const out = process.env.POE2_HUB_SELFTEST;
  fs.mkdirSync(out, { recursive: true });
  const { services } = ctx;
  const log = (o) => fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(o, null, 2));
  const res = { hotkeys: ctx.hotkeys(), port: ctx.srv.port };
  const step = (name) => fs.appendFileSync(path.join(out, 'steps.log'), `${new Date().toISOString()} ${name}\n`); // где остановилось, если зависло
  step('start');
  try {
    await services.data.ready();
    for (let i = 0; i < 90; i++) { const s = await services.ninja.get(''); if (s.items.length > 100) break; await new Promise((r) => setTimeout(r, 1000)); }
    step('prices ready');
    // пример предмета ходит в трейд: при проверке только окна наград он не нужен
    if (!process.env.POE2_HUB_SHOT) {
      const text = fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'selftest-item.txt'), 'utf8');
      ctx.setPopupPoint({ x: 260, y: 160 });
      // весь путь клавиши: буфер обмена, разбор, оценка; заодно проверяется, что буфер возвращается
      const restore = await ctx.keepClipboard();
      await ctx.clipboard.writeText('poe2-hub selftest');
      step('press price key');
      await ctx.pressPriceKey(text);
      res.clipboardRestored = (await ctx.clipboard.readText()) === 'poe2-hub selftest';
      await restore();
      for (let i = 0; i < 120 && (!services.hub.history[0] || services.hub.history[0].state === 'busy'); i++) await new Promise((r) => setTimeout(r, 500));
      const entry = services.hub.history[0] || { state: 'нет записи' };
      step('item ' + entry.state);
      res.entry = { state: entry.state, error: entry.error, name: entry.analysis && entry.analysis.item.name, total: entry.result && entry.result.total, typicalDiv: entry.result && entry.result.typicalDiv };
      await new Promise((r) => setTimeout(r, 2500));
      ctx.popupWindow().showInactive(); // после долгой оценки окно уже спряталось, а скрытое не снимается
      await new Promise((r) => setTimeout(r, 300));
      const img = await ctx.popupWindow().webContents.capturePage();
      fs.writeFileSync(path.join(out, 'popup.png'), img.toPNG());
      step('popup captured');
      res.popupBounds = ctx.popupWindow().getBounds();
      // окно настроек: открывается клавишей, закрывается крестиком и Esc
      const hw = ctx.hubWindow();
      const wait = () => new Promise((r) => setTimeout(r, 500));
      res.hubHiddenAtStart = !hw.isVisible();
      res.keyHook = !!(ctx.keyHook() && ctx.keyHook().active); // перехватчик клавиш поставлен
      ctx.toggleHub();
      await wait();
      res.hubOpens = hw.isVisible();
      fs.writeFileSync(path.join(out, 'hub.png'), (await hw.webContents.capturePage()).toPNG());
      await hw.webContents.executeJavaScript('document.querySelector("nav [data-tab=about]").click()');
      await wait();
      res.tabs = await hw.webContents.executeJavaScript('[...document.querySelectorAll("nav [data-tab]")].filter((b) => !b.hidden).map((b) => b.textContent.trim())');
      res.version = await hw.webContents.executeJavaScript('document.getElementById("verView").innerText');
      fs.writeFileSync(path.join(out, 'about.png'), (await hw.webContents.capturePage()).toPNG());
      await hw.webContents.executeJavaScript('document.getElementById("close").click()');
      await wait();
      res.crossCloses = !hw.isVisible();
      ctx.toggleHub();
      await wait();
      hw.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      await wait();
      res.escCloses = !hw.isVisible();
      // клавиши только в игре: вне игры они свободны, в игре снова заняты
      const gw = ctx.gameWatch();
      const key = services.settings.get().menuHotkey;
      if (gw && services.settings.get().gameOnly) {
        gw.stop(); // помощник не должен менять состояние во время проверки
        gw._set(false);
        res.freeOutsideGame = !ctx.isRegistered(key);
        gw._set(true);
        res.takenInGame = ctx.isRegistered(key);
      }
    }
    // Окно наград по готовой картинке вместо снимка экрана (POE2_HUB_SHOT=<файл>)
    const shot = process.env.POE2_HUB_SHOT;
    if (shot) {
      const press = async () => {
        const t0 = Date.now();
        step('press');
        await ctx.onScanHotkey({ buffer: fs.readFileSync(shot), mime: /\.webp$/i.test(shot) ? 'image/webp' : 'image/png' });
        res.scanMs = Date.now() - t0;
        const ov = ctx.overlayWindow();
        res.overlayText = ov ? await ov.webContents.executeJavaScript('document.getElementById("root").innerText') : null;
        step('labels in ' + res.scanMs + ' ms');
        await new Promise((r) => setTimeout(r, 2000)); // значки валют грузятся после подписей
        // подписи на проверочной картинке убирает и уход настоящего курсора: тогда снимать уже нечего
        if (ov && !ov.isDestroyed()) fs.writeFileSync(path.join(out, 'overlay.png'), (await ov.webContents.capturePage()).toPNG());
      };
      await press();
      // в первый раз картинки уников ещё качаются: дождаться и нажать снова
      if (/ещё загружаются|still loading/.test(res.overlayText || '')) {
        res.firstText = res.overlayText;
        res.firstScanMs = res.scanMs;
        ctx.closeOverlay(); // убрать подписи, не трогая настоящий экран
        await new Promise((r) => setTimeout(r, Number(process.env.POE2_HUB_WAIT) || 150000));
        await press();
      }
    }
  } catch (e) { res.error = e.message; }
  log(res);
};
