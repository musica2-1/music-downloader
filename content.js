'use strict';

(() => {
  if (window.__amdlLoaded) return;
  const api =
    typeof browser !== 'undefined' && browser.storage
      ? browser
      : typeof chrome !== 'undefined' && chrome.storage
        ? chrome
        : null;
  if (!api || !api.storage || !api.runtime) return;
  window.__amdlLoaded = true;

  const STORE_KEY = 'amdl';
  const TICK_MS = 500;
  const SEARCH_CLICK_DELAY_MS = 400;
  const RESULTS_RETRY_MS = 8000;
  const MAX_SEARCH_RETRIES = 2;
  const COOLDOWN_MS = 10000;
  const SETTLE_MS = 2000;
  const SEARCH_NAV_GRACE_MS = 3000;
  const SEARCH_STUCK_MS = 90000;
  const RESULTS_TIMEOUT_MS = 30000;
  const FLAC_TIMEOUT_MS = 25000;
  const COMPLETE_TIMEOUT_MS = 300000;
  const SEGUIR_TIMEOUT_MS = 30000;
  const LOG_MAX = 60;

  const PHASE_LABELS = {
    search: 'Preenchendo a busca',
    search_click: 'Clicando em Buscar',
    results: 'Abrindo o primeiro Descargar',
    download: 'Escolhendo FLAC',
    waiting: 'Aguardando a conclusão',
    cooldown: 'Aguardando 10 segundos',
    settle: 'Preparando o próximo',
    done: 'Concluído',
  };

  const TAB_KEY = '__amdl_tab_id';
  let tabId = null;
  try {
    tabId = sessionStorage.getItem(TAB_KEY);
  } catch (e) {}
  if (!tabId) {
    tabId = 't' + Math.random().toString(36).slice(2, 10);
    try {
      sessionStorage.setItem(TAB_KEY, tabId);
    } catch (e) {}
  }

  let state = null;
  let busy = false;
  let logDirty = false;
  let overlay = null;
  let overlayLine = null;
  let overlayName = null;
  let overlayLog = null;

  // ---------------- utilitários ----------------

  function norm(s) {
    return (s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  function visible(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    return parseFloat(cs.opacity || '1') > 0.35;
  }

  function firstVisible(sel, root) {
    for (const el of (root || document).querySelectorAll(sel)) {
      if (visible(el)) return el;
    }
    return null;
  }

  function findElByText(words, selector) {
    const wanted = words.map(norm);
    for (const el of document.querySelectorAll(selector || 'a, button')) {
      const t = norm(el.textContent);
      if (!t) continue;
      if (wanted.every((w) => t.includes(w)) && visible(el)) return el;
    }
    return null;
  }

  function sameUrl(a, b) {
    if (!a || !b) return false;
    return a.split('#')[0] === b.split('#')[0];
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  // ---------------- storage ----------------

  async function loadState() {
    try {
      const data = await api.storage.local.get(STORE_KEY);
      state = data[STORE_KEY] || null;
    } catch (e) {
      state = null;
    }
  }

  async function saveState() {
    try {
      await api.storage.local.set({ [STORE_KEY]: state });
    } catch (e) {}
  }

  function hostMatches() {
    if (!state || !state.host) return false;
    return location.hostname === state.host || location.hostname.endsWith('.' + state.host);
  }

  function log(msg) {
    if (!state) return;
    if (!Array.isArray(state.log)) state.log = [];
    state.log.push({ ts: Date.now(), msg: String(msg) });
    if (state.log.length > LOG_MAX) state.log.splice(0, state.log.length - LOG_MAX);
    logDirty = true;
  }

  // ---------------- localizadores na página ----------------

  function findSearchInput() {
    const inputs = document.querySelectorAll(
      'input[type="text"], input[type="search"], input:not([type])'
    );
    for (const el of inputs) {
      if (el.disabled || el.readOnly) continue;
      if (!visible(el)) continue;
      const ph = norm(
        (el.placeholder || '') + ' ' + (el.getAttribute('aria-label') || '')
      );
      if (
        ph.includes('buscar') ||
        ph.includes('artista') ||
        ph.includes('cancion') ||
        ph.includes('music')
      ) {
        return el;
      }
    }
    const btn = findElByText(['buscar'], 'button');
    if (btn) {
      let scope = btn.parentElement;
      for (let i = 0; scope && i < 4; scope = scope.parentElement, i++) {
        const near = firstVisible(
          'input[type="text"], input[type="search"], input:not([type])',
          scope
        );
        if (near && !near.disabled && !near.readOnly) return near;
      }
    }
    return null;
  }

  function fillInput(input, value) {
    input.focus();
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (desc && desc.set) desc.set.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function findBuscarButtonIn(scope) {
    if (!scope || !scope.querySelectorAll) return null;
    const direct = firstVisible('button[data-hw="buscar"], a[data-hw="buscar"]', scope);
    if (direct) return direct;
    for (const el of scope.querySelectorAll('button, a[role="button"]')) {
      if (visible(el) && norm(el.textContent).includes('buscar')) return el;
    }
    return null;
  }

  function clickSearchButton(input) {
    let btn = null;
    const form = input.closest('form');
    if (form) btn = findBuscarButtonIn(form);
    for (
      let scope = input.parentElement, i = 0;
      !btn && scope && scope !== document.body && i < 6;
      scope = scope.parentElement, i++
    ) {
      btn = findBuscarButtonIn(scope);
    }
    if (btn) {
      btn.click();
      return 'botão junto do campo';
    }
    const globalBtn =
      firstVisible('button[data-hw="buscar"], a[data-hw="buscar"]') ||
      findElByText(['buscar'], 'button, a[role="button"]');
    if (globalBtn) {
      globalBtn.click();
      return 'botão global "Buscar"';
    }
    if (form) {
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.submit();
      return 'submit do formulário';
    }
    for (const type of ['keydown', 'keypress', 'keyup']) {
      input.dispatchEvent(
        new KeyboardEvent(type, {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
        })
      );
    }
    return 'tecla Enter';
  }

  function collectDownloadHrefs() {
    const hrefs = [];
    for (const el of document.querySelectorAll('a[href][class*="btn-download"]')) {
      if (el.href) hrefs.push(el.href);
    }
    return hrefs;
  }

  function pickNewDownloadLink() {
    const seen = new Set(Array.isArray(state.resultsSeen) ? state.resultsSeen : []);
    let anyLink = false;
    let fallback = null;
    for (const el of document.querySelectorAll(
      'a[href][class*="btn-download"], .btn-download'
    )) {
      if (!visible(el)) continue;
      if (el.href) {
        anyLink = true;
        if (!seen.has(el.href)) return el;
      } else if (!fallback && norm(el.textContent).includes('descargar')) {
        fallback = el;
      }
    }
    if (anyLink) return null;
    if (fallback) return fallback;
    return findElByText(['descargar'], 'a, button');
  }

  function scoreFlac(el) {
    const t = norm(el.textContent);
    let s = 0;
    if (t.includes('lossless')) s += 2;
    if (t.includes('recomendado')) s += 1;
    if (el.tagName === 'BUTTON') s += 1;
    if (t.length < 120) s += 1;
    return s;
  }

  function findFlacOption() {
    const cands = [];
    for (const el of document.querySelectorAll('button, a')) {
      const t = norm(el.textContent);
      if (t.includes('flac') && visible(el)) cands.push(el);
    }
    if (!cands.length) return null;
    cands.sort((a, b) => scoreFlac(b) - scoreFlac(a));
    return cands[0];
  }

  function findCompletionIcon() {
    return firstVisible(
      'svg.lucide-circle-check-big, svg[class*="circle-check-big"], [class*="lucide-circle-check-big"]'
    );
  }

  function findSeguirButton() {
    return findElByText(['seguir', 'descargando'], 'button, a');
  }

  // ---------------- máquina de estados ----------------

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      await loadState();
      if (!state || !state.active || !hostMatches()) {
        syncOverlay();
        return;
      }
      if (state.driverId && state.driverId !== tabId) {
        syncOverlay();
        return;
      }
      if (!state.driverId) {
        state.driverId = tabId;
        await saveState();
      }
      await step();
      syncOverlay();
    } catch (e) {
      console.warn('[AutoDL]', e);
    } finally {
      if (logDirty && state) {
        logDirty = false;
        await saveState();
      }
      busy = false;
    }
  }

  async function step() {
    const now = Date.now();
    if (state.index >= state.queue.length) {
      await finish();
      return;
    }
    switch (state.phase) {
      case 'search':
        return stepSearch(now);
      case 'search_click':
        return stepSearchClick(now);
      case 'results':
        return stepResults(now);
      case 'download':
        return stepDownload(now);
      case 'waiting':
        return stepWaiting(now);
      case 'cooldown':
        return stepCooldown(now);
      case 'settle':
        return stepSettle(now);
      default: {
        state.phase = 'search';
        state.phaseTs = now;
        state.navDone = false;
        await saveState();
      }
    }
  }

  async function stepSearch(now) {
    const input = findSearchInput();
    if (input) {
      fillInput(input, state.queue[state.index]);
      log('Preenchi a busca com: ' + state.queue[state.index]);
      state.phase = 'search_click';
      state.phaseTs = now;
      state.searchRetries = 0;
      await saveState();
      return;
    }
    const elapsed = now - state.phaseTs;
    if (elapsed > SEARCH_NAV_GRACE_MS && !state.navDone) {
      if (!sameUrl(location.href, state.searchUrl)) {
        state.navDone = true;
        log('Sem campo de busca aqui; voltando para a URL de busca');
        await saveState();
        location.assign(state.searchUrl);
        return;
      }
    }
    if (elapsed > SEARCH_STUCK_MS) {
      state.active = false;
      state.lastError = 'Campo de busca não encontrado em ' + location.href;
      state.stoppedAt = now;
      log('PARADO: campo de busca não encontrado');
      await saveState();
    }
  }

  async function stepSearchClick(now) {
    if (now - state.phaseTs < SEARCH_CLICK_DELAY_MS) return;
    const input = findSearchInput();
    if (input) {
      state.resultsSeen = collectDownloadHrefs();
      const where = clickSearchButton(input);
      log(
        'Cliquei em Buscar (' +
          where +
          '); ' +
          state.resultsSeen.length +
          ' links antigos ignorados'
      );
    } else {
      log('Campo de busca sumiu antes do clique; seguindo');
    }
    state.phase = 'results';
    state.phaseTs = now;
    await saveState();
  }

  async function stepResults(now) {
    const link = pickNewDownloadLink();
    if (link) {
      const desc = (link.textContent || '').trim().slice(0, 30) || link.href;
      log('Clicando no Descargar: ' + desc);
      link.click();
      state.phase = 'download';
      state.phaseTs = now;
      await saveState();
      return;
    }
    const elapsed = now - state.phaseTs;
    const retries = state.searchRetries || 0;
    if (elapsed > RESULTS_RETRY_MS && retries < MAX_SEARCH_RETRIES) {
      const input = findSearchInput();
      if (input) {
        state.searchRetries = retries + 1;
        state.resultsSeen = collectDownloadHrefs();
        const where = clickSearchButton(input);
        log(
          'Nenhum resultado novo; reclicando Buscar (' +
            state.searchRetries +
            '/' +
            MAX_SEARCH_RETRIES +
            ', ' +
            where +
            ')'
        );
        state.phaseTs = now;
        await saveState();
        return;
      }
    }
    if (elapsed > RESULTS_TIMEOUT_MS) {
      log('TIMEOUT: nenhum "Descargar" novo em ' + Math.round(elapsed / 1000) + 's');
      await advance(false, 'Nenhum botão Descargar encontrado nos resultados');
    }
  }

  async function stepDownload(now) {
    const btn = findFlacOption();
    if (btn) {
      log('Cliquei na opção FLAC');
      btn.click();
      state.phase = 'waiting';
      state.phaseTs = now;
      await saveState();
      return;
    }
    if (now - state.phaseTs > FLAC_TIMEOUT_MS) {
      log('TIMEOUT: opção FLAC não apareceu na página');
      await advance(false, 'Botão FLAC não encontrado na página /download');
    }
  }

  async function stepWaiting(now) {
    if (findCompletionIcon()) {
      log('Conclusão detectada; aguardando 10s');
      state.phase = 'cooldown';
      state.phaseTs = now;
      state.seguirMissingSince = null;
      await saveState();
      return;
    }
    if (now - state.phaseTs > COMPLETE_TIMEOUT_MS) {
      log('TIMEOUT: ícone de conclusão não apareceu');
      await advance(false, 'Ícone de conclusão não apareceu');
    }
  }

  async function stepCooldown(now) {
    if (now - state.phaseTs < COOLDOWN_MS) return;
    const btn = findSeguirButton();
    if (btn) {
      log('Clicando em "Seguir descargando"');
      btn.click();
      await advance(true);
      return;
    }
    if (!state.seguirMissingSince) {
      state.seguirMissingSince = now;
      await saveState();
      return;
    }
    if (now - state.seguirMissingSince > SEGUIR_TIMEOUT_MS) {
      log('"Seguir descargando" não apareceu; seguindo assim mesmo');
      await advance(true);
    }
  }

  async function stepSettle(now) {
    if (now - state.phaseTs < SETTLE_MS) return;
    if (state.index >= state.queue.length) {
      await finish();
      return;
    }
    state.phase = 'search';
    state.phaseTs = now;
    state.navDone = false;
    state.searchRetries = 0;
    await saveState();
  }

  async function advance(success, reason) {
    const name = state.queue[state.index];
    if (success) {
      state.done.push(name);
      log('OK (' + (state.index + 1) + '/' + state.queue.length + '): ' + name);
    } else {
      state.failed.push(name);
      if (reason) state.lastError = reason;
      log(
        'FALHA (' +
          (state.index + 1) +
          '/' +
          state.queue.length +
          '): ' +
          name +
          ' — ' +
          (reason || '')
      );
    }
    state.index += 1;
    state.phase = 'settle';
    state.phaseTs = Date.now();
    state.navDone = false;
    state.seguirMissingSince = null;
    state.resultsSeen = [];
    if (state.index >= state.queue.length) {
      await finish();
      return;
    }
    await saveState();
  }

  async function finish() {
    state.active = false;
    state.phase = 'done';
    state.finishedAt = Date.now();
    log('Execução concluída: ' + state.done.length + ' ok, ' + state.failed.length + ' falha(s)');
    await saveState();
  }

  // ---------------- overlay ----------------

  function ensureOverlay() {
    if (overlay && document.documentElement.contains(overlay)) return;
    overlay = document.createElement('div');
    overlay.id = '__amdl_overlay';
    overlay.style.cssText = [
      'position:fixed',
      'right:14px',
      'bottom:14px',
      'z-index:2147483647',
      'background:rgba(12,12,12,0.94)',
      'color:#ffffff',
      'border:1px solid rgba(255,255,255,0.14)',
      'border-radius:12px',
      'padding:10px 12px',
      'width:280px',
      'font:12px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif',
      'box-shadow:0 10px 30px rgba(0,0,0,0.45)',
    ].join(';');

    const title = document.createElement('div');
    title.textContent = 'Auto Music Downloader v1.1';
    title.style.cssText = 'font-weight:700;margin-bottom:4px;color:rgb(21,161,139)';

    overlayLine = document.createElement('div');
    overlayLine.style.cssText = 'color:#e4e4e7';

    overlayName = document.createElement('div');
    overlayName.style.cssText =
      'margin-top:2px;color:#a1a1aa;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';

    overlayLog = document.createElement('div');
    overlayLog.style.cssText =
      'margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.08);font:10px/1.5 ui-monospace,monospace;color:#71717a;white-space:pre-wrap';

    const btn = document.createElement('button');
    btn.textContent = 'Parar';
    btn.style.cssText =
      'margin-top:8px;background:rgb(21,161,139);color:#fff;border:0;border-radius:8px;padding:5px 10px;font-size:12px;font-weight:700;cursor:pointer';
    btn.addEventListener('click', async () => {
      try {
        const data = await api.storage.local.get(STORE_KEY);
        const s = data[STORE_KEY];
        if (s) {
          s.active = false;
          s.stoppedAt = Date.now();
          await api.storage.local.set({ [STORE_KEY]: s });
        }
      } catch (e) {}
    });

    overlay.append(title, overlayLine, overlayName, overlayLog, btn);
    document.documentElement.appendChild(overlay);
  }

  function hideOverlay() {
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
  }

  function syncOverlay() {
    const show =
      !!state &&
      state.active &&
      hostMatches() &&
      (!state.driverId || state.driverId === tabId);
    if (!show) {
      hideOverlay();
      return;
    }
    ensureOverlay();
    const total = state.queue.length;
    const idx = Math.min(state.index + 1, total);
    overlayLine.textContent =
      idx + '/' + total + ' — ' + (PHASE_LABELS[state.phase] || state.phase);
    overlayName.textContent = state.queue[state.index] || '';
    const lines = (Array.isArray(state.log) ? state.log : [])
      .slice(-3)
      .map((e) => fmtTime(e.ts) + ' ' + e.msg);
    overlayLog.textContent = lines.join('\n');
  }

  // ---------------- mensagens e loop ----------------

  api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'amdl_ping') {
      sendResponse({
        ok: true,
        hasSearch: !!findSearchInput(),
        running: !!(state && state.active),
      });
      return false;
    }
    return undefined;
  });

  setInterval(tick, TICK_MS);
  tick();
})();
