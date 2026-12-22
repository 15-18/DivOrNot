'use strict';
// Окно списка наград узнаётся по кусочкам его рамки: это картинка самой игры, поэтому не зависит ни от языка, ни от того,
// что в списке, ни от яркости (сравнивается рисунок, а не цвет). Цвет пергамента (auto-scan.js) путается с бежевой землёй
// и остаётся запасным способом: на случай, если у кого-то игра рисует окно иначе.
// Кусочки сняты с копии экрана высотой 270 точек (серые, по байту на точку); x, y: где они стоят на такой копии.

const SIZE_HEIGHT = 270; // только для копии этой высоты
const REACH = 3; // на столько точек кусочек может стоять в стороне
const MATCH = 0.75; // совпадение рисунка от -1 до 1: на чужих кадрах выходило до 0.65, на списке от 0.83
const NEEDED = 2; // стольких кусочков хватает: остальные может закрывать подсказка

const PATCHES = [
  // низ страницы
  { x: 64, y: 172, size: 24, data: 'Ozk7P0RDQD4+P0NGR0dHSEhKS0pKTE1NOzk/RUdIREE/QENGRkdGSElNUE9NTk9RPj5FRURHSElIRkVFREVHSk1QUlJOTlFTP0JGRkZJSkxNSUZDQUJGSUxPUVFNTlJUQUVHRkdJSUtNS0tIRURGSUtPUVFQTk9RREdHRkdKS0xLS01OTEpJSEhMT1FPTk9PQ0ZGR0hKS0xKS0xQT05MS0pLTk5OTlBTQUVGSEpNT09OT1BQUFBSUlBQUU5KSkxPSEhJTU9QU1NSU1NTVFVXV1lTSlJNTU5ONzg4Ozw8PTs6PD5AQEFFR0tBNkE9P0FDJykuMC8xNDQzNDQ2ODg4ODc3NzUyMC4wJCUmJycoLC0sKyopKCkqKikpLC4vLi0vHh0dHyEmKCYkIyIeHRwdHRweIyYnKCgqGhkbHiEjIR4cGxoZFxYXGBYWGRoaGBYWFBMTFBYXFRMREhQREhEREw8PEBAPDxARGRgYGhwdGxoXGRoWFhYXFxYWGBgYGRoaHhwbHB0bGRgUFhgWFhcVExQTFBUVFhYWHRoWFhYUExUSEBQSERUUEBUWFBUWFRUWIR0YGhsVFxwXExcVFBkXExgeHBscGhkYHR8eHh0ZGx8cFhkYGB0dFhYbGx8cGBYVGRwfHhgaHR0bGxkZHB8dGRkdHR8fHhsYHBscHRsdHRoaHB4cICIdFx0kJB8eHR4dGhsiJCEcHRwdGhYXGhwYGB4fISUrKyIjHR4wODUtMi8mKBkZJyIlICMsOERSTElZ' },
  // низ у правого угла
  { x: 104, y: 172, size: 16, data: 'Tk5NTExMTExNTk1OT09OTVZTU1RUVFRWV1hYV1ZUUk9SUlRWVlZWV1hXV1dWUU5MUVBRUlNWWVdWVFJVUk5NS1RPTk5TVlhVUlBQUFBQT05OTU5PU1ZVUU5MTU9PTk1NRElKSk1NSklLSk1UUU1NT0RKT1NWWFhbX1tVWVtXUlBVWF9iY2RkanBrZmdnaGtmTE5SU1JSUlZcXl5eXGBnYjMxMzIwLy4wMC4tKyosKyo2MzIyMC4vLiwpKSgnKCcpOzo5ODY1NTMxMTIwLCouMScoJiQfHBsaGhocGxoaHR8XFxUTExQTExMSEhMSExMVFhgWFRQUFBQUFBQVFBMSFA==' },
  // правый верхний край
  { x: 132, y: 24, size: 16, data: 'gnt1dH6Rj42IgWhTQRwNGXt5eHuHkI2Ognd7eT4UDhlxc3d0bnBzcWJliYZSDg0XdHmBcWNjbGtmbnp4XxEED3F0fHVrV2RkZGp2eFkRCA54dm52ZlZnZmBnc39gEgYOb3Vyh3NddXdicH6IaRgDDmRyiYN3anl+bWyDgFsXCQxubIJ3Yl5scHt8gnZUFQsKbmtyc2JXamlzcoBwVBgJCm1pa2xhUnFybXB3cmEmCQxqaGtrWEtlbmlmb3h8LQULV1lZW1FKX2BYYm13ZhkHC3d1cXVpWGRsYWFudlQTBwqopaexclZiYmBfcnhPEgcIrqukn3BUXV1dY399Qw4HCA==' },
  // левый край
  { x: 4, y: 112, size: 16, data: 'Fw4XJygnJytEdoeaipKNnBcNFignJicsRHOCi3l/gYIWDhYnJyYoLT5tfqVwcmWBFw8WKCcnKC5AbXqgoopwjRYOFycmJyktQmp0maprlJ0WDRcnJiYpLDZobH6GeoiPFQwWJigoKispUF1ZV1ZRWRUMFSYpKSkrLycmOT42aDwTCxMlKSkqKjNIVISUZr5uEgsUJCopKidFhIyfnpmeqBEMEyUpJykmQ32Quq1+r8wPDBMlJiUpKDt5k5yIcK27Dw4UJiUjKilBd4GUd2SWmA8OFSYkIiorQnV6a3p/i58QDxYmJCQqKUBxgIB4cYSaEhEYJyQlKypAbnyRdXRzag==' },
].map((p) => {
  const t = Float64Array.from(Buffer.from(p.data, 'base64'));
  const mean = t.reduce((s, v) => s + v, 0) / t.length;
  let norm = 0;
  for (let i = 0; i < t.length; i++) { t[i] -= mean; norm += t[i] * t[i]; }
  return { x: p.x, y: p.y, size: p.size, t, norm: Math.sqrt(norm) };
});

// Есть ли на копии экрана (BGRA) этот кусочек около своего места
function found({ bitmap, width, height }, { x, y, size, t, norm }) {
  const n = size * size, seen = new Float64Array(n);
  // сначала ровно на месте, потом всё дальше: обычно хватает первой же проверки
  for (const dy of OFFSETS) {
    for (const dx of OFFSETS) {
      const left = x + dx, top = y + dy;
      if (left < 0 || top < 0 || left + size > width || top + size > height) continue;
      let sum = 0, squares = 0, dot = 0;
      for (let j = 0, i = 0; j < size; j++) {
        for (let k = ((top + j) * width + left) * 4, end = k + size * 4; k < end; k += 4, i++) {
          const v = seen[i] = (bitmap[k] + bitmap[k + 1] + bitmap[k + 2]) / 3;
          sum += v; squares += v * v; dot += v * t[i];
        }
      }
      const spread = squares - (sum * sum) / n;
      if (spread > n && dot >= MATCH * norm * Math.sqrt(spread)) return true; // ровное место не в счёт
    }
  }
  return false;
}

const OFFSETS = [0];
for (let d = 1; d <= REACH; d++) OFFSETS.push(-d, d);

// frame: { bitmap, width, height }. → true, если на нём рамка окна списка
function listFramed(frame) {
  if (!frame || frame.height !== SIZE_HEIGHT) return false;
  let hits = 0;
  for (let i = 0; i < PATCHES.length; i++) {
    if (found(frame, PATCHES[i]) && ++hits >= NEEDED) return true;
    if (hits + PATCHES.length - 1 - i < NEEDED) return false;
  }
  return false;
}

module.exports = { listFramed, PATCHES, MATCH, NEEDED };
