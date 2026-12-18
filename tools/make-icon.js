'use strict';
// Значок приложения: Divine Orb из build/divine-orb.webp, увеличенный до 256×256 в build/icon.png.
// Картинка предмета принадлежит Grinding Gear Games. Запуск: npm run icon (внутри Electron, он умеет читать webp).
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const build = path.join(__dirname, '..', 'build');

// Выполняется в скрытом окне: обрезает прозрачные поля и растягивает шар на весь значок
async function draw(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const probe = document.createElement('canvas');
  probe.width = img.width;
  probe.height = img.height;
  const pc = probe.getContext('2d');
  pc.drawImage(img, 0, 0);
  const { data } = pc.getImageData(0, 0, img.width, img.height);
  let x0 = img.width, y0 = img.height, x1 = 0, y1 = 0;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (data[(y * img.width + x) * 4 + 3] > 16) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    }
  }
  const w = x1 - x0 + 1, h = y1 - y0 + 1, side = Math.max(w, h);
  const out = document.createElement('canvas');
  out.width = out.height = 256;
  const c = out.getContext('2d');
  c.imageSmoothingQuality = 'high';
  const k = 248 / side;
  c.drawImage(img, x0, y0, w, h, (256 - w * k) / 2, (256 - h * k) / 2, w * k, h * k);
  return out.toDataURL('image/png');
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const src = 'data:image/webp;base64,' + fs.readFileSync(path.join(build, 'divine-orb.webp')).toString('base64');
  const png = await win.webContents.executeJavaScript(`(${draw})(${JSON.stringify(src)})`);
  fs.writeFileSync(path.join(build, 'icon.png'), Buffer.from(png.split(',')[1], 'base64'));
  console.log('icon:', path.join(build, 'icon.png'));
  app.quit();
});
