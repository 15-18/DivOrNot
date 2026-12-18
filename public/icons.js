// Подставляет иконки валюты вместо «Ex» и «Div» после чисел («11.7 Ex» → «11.7 [иконка]»).
// Следит за изменениями страницы сама, поэтому остальной код ничего про иконки не знает.
// Если иконка не загрузилась, возвращается обычный текст.
(function () {
  const IDS = { Ex: ['exalted', 'Exalted Orb'], Div: ['divine', 'Divine Orb'] };
  const RE = /(\d[\d.,]*\)?)(\s*)(Ex|Div)\b/g;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'OPTION', 'SELECT', 'IMG']);

  function make(unit) {
    const [id, title] = IDS[unit];
    const img = document.createElement('img');
    img.className = 'cur';
    img.src = '/icon/' + id;
    img.alt = unit;
    img.title = title;
    img.onerror = () => img.replaceWith(document.createTextNode(unit));
    return img;
  }

  function process(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentNode && !SKIP.has(n.parentNode.nodeName) && /\d\s*(Ex|Div)\b/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
      const text = n.nodeValue;
      const frag = document.createDocumentFragment();
      let last = 0, m;
      RE.lastIndex = 0;
      while ((m = RE.exec(text))) {
        frag.appendChild(document.createTextNode(text.slice(last, m.index) + m[1] + ' '));
        frag.appendChild(make(m[3]));
        last = m.index + m[0].length;
      }
      frag.appendChild(document.createTextNode(text.slice(last)));
      n.parentNode.replaceChild(frag, n);
    }
  }

  let busy = false;
  function run() {
    if (busy || !document.body) return;
    busy = true;
    try { process(document.body); } finally { busy = false; }
  }
  const obs = new MutationObserver(() => { if (!busy) run(); });
  function start() { run(); obs.observe(document.body, { childList: true, subtree: true, characterData: true }); }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
