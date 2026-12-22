'use strict';
// Поток сравнения клеток окна ритуала с картинками предметов (см. ritual-view.js)
importScripts('/ritual.js');
let templates = [];
onmessage = (e) => {
  const m = e.data;
  if (m.templates) templates = m.templates;
  postMessage({ id: m.id, found: Ritual.judge(m.shot, m.grid, templates, m.places) });
};
