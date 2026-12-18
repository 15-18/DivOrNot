// Общий вид результата оценки предмета: окно у курсора и вкладка хаба.
// PriceView.render(container, entry, { onSearch(id, selection), onOpen(url) })
(function (root) {
  const T = (s, ...a) => root.I18n.t(s, ...a);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function age(iso) {
    if (!iso) return '';
    const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (m < 1) return T('только что');
    if (m < 60) return T('{0} мин', m);
    if (m < 1440) return T('{0} ч', Math.round(m / 60));
    return T('{0} д', Math.round(m / 1440));
  }

  // «только что», «4 мин назад»
  function ago(t) {
    const s = age(t);
    return s === T('только что') || !s ? s : T('{0} назад', s);
  }

  // Картинки берутся только с этих сайтов
  const ART = /^https:\/\/(assets\.poe\.ninja|web\.poecdn\.com|www\.poe2wiki\.net)\//;
  function artBlock(url) {
    return url && ART.test(url) ? `<div class="art"><img src="${esc(url)}" alt=""></div>` : '';
  }

  // «Где выбить» и добыча с босса по проходке (данные вики)
  function dropBlock(d) {
    if (!d || (!d.lines.length && !d.bosses.length)) return '';
    let html = `<div class="where"><div class="wt">${T('Где выбить')}</div>`;
    for (const l of d.lines) html += `<div class="wl">${esc(l)}</div>`;
    for (const b of d.bosses) {
      const basis = [b.version ? T('версия {0}', b.version) : '', b.sample ? T('выборка {0}', b.sample) : ''].filter(Boolean).join(', ');
      html += `<div class="wt boss">${esc(T('Что падает: {0}', b.boss))}</div><table class="loot">` +
        b.drops.map((x) => {
          const row = b.prices && b.prices.rows.find((r) => r.name === x.name);
          const price = !b.prices ? '' : `<td class="n">${row && row.div != null ? esc(root.Evaluate.money(row.div, b.prices.exDiv)) + (row.listings != null && row.listings < 20 ? ` <span class="chip warn" title="${T('Мало предложений: цена неточная')}">${T('мало')}</span>` : '') : '<span class="muted">—</span>'}</td>`;
          return `<tr><td class="u">${esc(x.name)}${x.note ? ` <span class="chip">${esc(x.note)}</span>` : ''}</td><td class="n">${x.chance ? esc(x.chance) : `<span class="muted">${T('шанс неизвестен')}</span>`}</td>${price}</tr>`;
        }).join('') +
        `</table><div class="wn">${T('Шансы: оценки сообщества{0}, не официальные.', basis ? ' (' + esc(basis) + ')' : '')} <a href="#" data-wiki="${esc(b.url)}">${T('Вики')}</a></div>`;
      if (b.prices) html += `<div class="wn">${T('Цены: poe.ninja')}${b.prices.updatedAt ? esc(T(', обновлены {0}', ago(b.prices.updatedAt))) : ''}.</div>`;
    }
    if (d.checkedAt) html += d.stale
      ? `<div class="note">${esc(T('Вики не ответила: показаны данные от {0}.', new Date(d.checkedAt).toLocaleString(root.I18n.locale())))}</div>`
      : `<div class="wn">${esc(T('Вики проверена {0}.', ago(d.checkedAt)))}</div>`;
    html += `<div class="wn">${T('Данные: poe2wiki.net (CC BY-NC-SA 3.0)')}${d.url ? `, <a href="#" data-wiki="${esc(d.url)}">${T('страница предмета')}</a>` : ''}</div></div>`;
    return html;
  }

  // Что случилось, на чьей стороне и что делать
  function problemBlock(p) {
    return `<div class="sum"><div class="${p.side === 'ok' ? 'ok' : 'err'}"><b>${esc(p.title)}</b></div><div style="margin:4px 0"><span class="chip${p.side === 'you' ? ' warn' : ''}">${esc(p.sideLabel)}</span></div><div>${esc(p.text)}</div>` +
      `${p.detail ? `<div class="sub">${esc(p.detail)}</div>` : ''}${p.link ? `<div class="sub"><a href="#" style="color:var(--accent)" data-news="${esc(p.link)}">${T('Новости игры')}</a></div>` : ''}</div>`;
  }

  // Ожидание лимита трейда с отсчётом секунд
  const secondsLeft = (until) => Math.max(0, Math.ceil((until - Date.now()) / 1000));
  function waitBlock(w) {
    const why = T(w.reason === 'ban' ? 'Трейд дал паузу за частые запросы' : 'Притормаживаю, чтобы трейд не дал паузу');
    return `<div class="sum"><div class="big">${T('{0} с', `<span data-until="${esc(w.until)}">${secondsLeft(w.until)}</span>`)}</div><div>${why}</div><div class="sub">${T('Посчитаю сам, как только можно. Нажимать повторно не нужно: если проверишь другой предмет, этот отменится.')}</div></div>`;
  }
  let timer = null;
  function tick() {
    clearInterval(timer);
    timer = setInterval(() => {
      const spans = document.querySelectorAll('[data-until]');
      if (!spans.length) return clearInterval(timer);
      spans.forEach((s) => { s.textContent = secondsLeft(Number(s.dataset.until)); });
    }, 250);
  }

  // Свойства вещи для поиска. Только флажки и числа: они работают и в окне, не забирающем фокус у игры
  const PROP_NAMES = { quality: 'Качество от', sockets: 'Гнёзда от', ilvl: 'Уровень предмета от' };
  function propsBlock(p) {
    const radio = (value, label) => `<label><input type="radio" name="corr" value="${value}" ${p.corrupted === value ? 'checked' : ''}> ${label}</label>`;
    let html = `<div class="sub props-title">${T('Свойства для поиска')}</div>`;
    html += `<div class="prop corr"><span class="t">${T('Осквернённые')}</span>${radio('false', T('нет'))}${radio('true', T('да'))}${radio('any', T('любые'))}</div>`;
    for (const [key, label] of Object.entries(PROP_NAMES)) {
      if (!p[key]) continue;
      html += `<div class="prop"><label class="t"><input type="checkbox" data-prop="${key}" ${p[key].on ? 'checked' : ''}> ${T(label)}</label><input type="number" min="0" step="1" data-prop-min="${key}" value="${esc(p[key].min)}"></div>`;
    }
    return html;
  }

  function render(el, entry, h) {
    h = h || {};
    if (!entry) { el.innerHTML = `<div class="muted">${T('Пока ничего не оценено.')}</div>`; return; }
    // открытие ссылок в объяснении ошибки
    const links = () => el.querySelectorAll('[data-news]').forEach((a2) => a2.addEventListener('click', (e) => { e.preventDefault(); if (h.onOpen) h.onOpen(a2.dataset.news); }));
    if (entry.state === 'error' && !entry.analysis) { el.innerHTML = `<div class="pv">${entry.problem ? problemBlock(entry.problem) : `<div class="err">${esc(entry.error)}</div>`}</div>`; links(); return; }
    const a = entry.analysis;
    const it = a.item;
    const r = entry.result;
    const money = (v) => (r ? root.Evaluate.money(v, r.exDiv) : '—');
    const rar = esc(it.rarity);
    const hasBase = it.name && it.baseType && it.name !== it.baseType;
    const chips = [it.itemClass, it.itemLevel ? 'ilvl ' + it.itemLevel : '', it.quality ? T('качество +{0}%', it.quality) : '', it.stackSize ? T('стопка {0}', it.stackSize.n) : '', it.corrupted ? T('осквернён') : '']
      .filter(Boolean).map((c) => `<span class="chip${c === T('осквернён') ? ' warn' : ''}">${esc(c)}</span>`).join(' ');
    let html = `<div class="pv"><div class="head ${rar}">${artBlock((r && r.icon) || (entry.drop && entry.drop.icon))}<div class="nm ${rar}">${esc(it.name || it.baseType)}</div>${hasBase ? `<div class="base ${rar}">${esc(it.baseType)}</div>` : ''}${(() => { const en = (r && r.englishName) || it.englishName; return en && en !== it.name ? `<div class="sub">${esc(en)}</div>` : ''; })()}<div class="chips">${chips}</div></div>`;

    if (entry.state === 'busy') html += entry.wait ? waitBlock(entry.wait) : `<div class="sum"><span class="spin"></span>${T('Считаю цену…')}<div class="sub">${T('Запросы к трейду идут с паузами, поэтому может занять несколько секунд.')}</div></div>`;
    if (entry.state === 'cancelled') html += `<div class="sum"><div>${T('Отменено: пока ждали лимит трейда, ты проверил другой предмет.')}</div><button data-retry>${T('Посчитать этот')}</button></div>`;
    if (entry.state === 'error') html += entry.problem ? problemBlock(entry.problem) : `<div class="sum err">${esc(entry.error)}</div>`;
    if (r && entry.state === 'done') {
      if (r.source === 'ninja') {
        html += `<div class="sum"><div class="big">${esc(money(r.totalDiv))}</div><div class="sub">${r.stack > 1 ? esc(r.stack) + ' × ' + esc(money(r.unitDiv)) + ' · ' : ''}${T('цена poe.ninja')}${r.pricesAt ? esc(T(', обновлена {0}', ago(r.pricesAt))) : ''}</div></div>`;
        if (r.pricesAt && Date.now() - r.pricesAt > 3600 * 1000) html += `<div class="note">${T('Цена старше часа: poe.ninja не отвечает.')}</div>`;
      } else {
        const have = r.typicalDiv != null;
        html += `<div class="sum">${have ? `<div class="big">${esc(money(r.typicalDiv))}</div><div class="sub">${esc(T('медиана {0} самых дешёвых предложений · от {1} до {2}', r.listings.filter((x) => x.div != null).length, money(r.cheapestDiv), money(r.maxDiv)))}</div>` : `<div class="big" style="color:var(--muted)">${T('нет цены')}</div>`}
          <div class="sub">${T('В трейде найдено:')} <b>${esc(r.total)}</b> · ${esc(T('лига {0}', r.league))}${r.checkedAt ? ' · ' + esc(T('запрошено {0}', ago(r.checkedAt))) : ''}</div></div>`;
        const shown = h.maxRows ? r.listings.slice(0, h.maxRows) : r.listings;
        if (shown.length) {
          html += `<table><thead><tr><th>${T('Цена')}</th><th class="n">≈</th><th class="n">ilvl</th><th class="n">${T('Выставлено')}</th></tr></thead><tbody>` +
            shown.map((l) => `<tr><td>${esc(l.amount)} <img class="cur" src="/icon/${esc(l.currency)}" alt="" title="${esc(l.currencyName)}" onerror="this.replaceWith(document.createTextNode(this.title))" style="height:1.5em;vertical-align:-0.45em"> <span class="muted">${esc(l.currencyName)}</span></td><td class="n">${l.div == null ? '—' : esc(money(l.div))}</td><td class="n">${esc(l.ilvl || '')}</td><td class="n">${esc(age(l.indexed))}</td></tr>`).join('') + '</tbody></table>';
        }
      }
      for (const n of r.notes || []) html += `<div class="note">${esc(n)}</div>`;
    }

    // Что учитывать в поиске: моды (у обычных вещей) и свойства самой вещи; меняется прямо в окне
    const sel = a.selection;
    const hasMods = a.kind === 'gear' && a.mods.some((m) => m.statId);
    const hasProps = !!(sel && sel.props);
    if (sel && (hasMods || hasProps)) {
      html += '<div class="mods">';
      let on = 0;
      if (hasMods) {
        on = sel.mods.filter((s) => s.enabled).length;
        html += `<div class="sub" style="margin-bottom:3px">${T('Моды для поиска')}</div>`;
        html += a.mods.map((m) => {
          const s = sel.mods.find((x) => x.index === m.index);
          const found = !!m.statId;
          return `<label class="mod${found ? '' : ' off'}${found && !s.enabled ? ' off' : ''}"><input type="checkbox" data-mod="${m.index}" ${s && s.enabled ? 'checked' : ''} ${found ? '' : 'disabled'}>
          <span class="t">${esc(m.text)}${m.tag !== 'explicit' ? ` <span class="chip">${esc(m.tag)}</span>` : ''}${found ? '' : ` <span class="chip">${T('нет в трейде')}</span>`}</span>
          ${found && m.values.length ? `<input type="number" step="any" data-min="${m.index}" value="${s && s.min != null ? esc(s.min) : ''}" title="${T('минимум значения')}">` : ''}</label>`;
        }).join('');
      }
      if (hasProps) html += propsBlock(sel.props);
      html += `<div class="row">${hasMods ? `<span class="sub">${T('Достаточно совпадения')}</span><input type="number" min="1" max="${on || 1}" data-count value="${sel.minCount || on || 1}"><span class="sub">${T('из {0}', on)}</span>` : ''}<button class="primary" data-go>${T('Искать')}</button></div></div>`;
    }
    html += dropBlock(entry.drop);
    const url = r && r.searchUrl;
    html += `<div class="row">${url ? `<button data-open>${T('Открыть в трейде')}</button>` : ''}${h.extra || ''}</div></div>`;
    el.innerHTML = html;
    // картинка не загрузилась: место под неё не оставляем
    el.querySelectorAll('.art img').forEach((img) => img.addEventListener('error', () => img.parentElement.remove()));

    const go = el.querySelector('[data-go]');
    if (go) {
      const apply = () => {
        const sel = JSON.parse(JSON.stringify(a.selection));
        el.querySelectorAll('[data-mod]').forEach((c) => { const s = sel.mods.find((x) => x.index === Number(c.dataset.mod)); if (s) s.enabled = c.checked; });
        el.querySelectorAll('[data-min]').forEach((c) => { const s = sel.mods.find((x) => x.index === Number(c.dataset.min)); if (s) s.min = c.value === '' ? null : Number(c.value); });
        const count = el.querySelector('[data-count]');
        if (count) {
          const on2 = sel.mods.filter((s) => s.enabled).length;
          const cnt = Number(count.value) || on2;
          sel.minCount = cnt >= on2 ? null : Math.max(1, cnt);
        }
        if (sel.props) {
          const corr = el.querySelector('input[name="corr"]:checked');
          if (corr) sel.props.corrupted = corr.value;
          el.querySelectorAll('[data-prop]').forEach((c) => { sel.props[c.dataset.prop].on = c.checked; });
          el.querySelectorAll('[data-prop-min]').forEach((c) => { sel.props[c.dataset.propMin].min = c.value === '' ? null : Number(c.value); });
        }
        return sel;
      };
      go.addEventListener('click', () => h.onSearch && h.onSearch(entry.id, apply()));
    }
    el.querySelectorAll('[data-wiki]').forEach((a2) => a2.addEventListener('click', (e) => { e.preventDefault(); if (h.onOpen) h.onOpen(a2.dataset.wiki); }));
    links();
    const retry = el.querySelector('[data-retry]');
    if (retry) retry.addEventListener('click', () => h.onSearch && h.onSearch(entry.id, a.selection || undefined));
    tick();
    const open = el.querySelector('[data-open]');
    if (open) open.addEventListener('click', () => h.onOpen && h.onOpen(url));
  }

  root.PriceView = { render, esc, problemBlock };
})(typeof self !== 'undefined' ? self : this);
