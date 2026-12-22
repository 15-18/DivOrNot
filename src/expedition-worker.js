'use strict';
// Поиск значков и расчёт маршрута в отдельном потоке: это доли секунды, и клавиши программы не должны их ждать
const { parentPort } = require('worker_threads');
const { Session } = require('./expedition');

const session = new Session();

parentPort.on('message', (m) => {
  if (m.count != null) return session.setCount(m.count);
  try {
    parentPort.postMessage({ id: m.id, view: session.add(m.shot) });
  } catch (e) {
    parentPort.postMessage({ id: m.id, error: e.message });
  }
});
