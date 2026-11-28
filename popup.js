'use strict';

const api =
  typeof browser !== 'undefined' && browser.storage
    ? browser
    : typeof chrome !== 'undefined' && chrome.storage
      ? chrome
      : null;

const STORE_KEY = 'amdl';
const PENDING_KEY = 'amdl_pending';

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

function $(id) {
  return document.getElementById(id);
}

function parseNames(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function fmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

async function getState() {
  const data = await api.storage.local.get(STORE_KEY);
  return data[STORE_KEY] || null;
}

async function setState(state) {
  await api.storage.local.set({ [STORE_KEY]: state });
}

async function getPending() {
  const data = await api.storage.local.get(PENDING_KEY);
  return data[PENDING_KEY] || null;
}

async function savePending(names, fileName) {
  try {
    await api.storage.local.set({
      [PENDING_KEY]: { names, fileName, importedAt: Date.now() },
    });
    const check = await getPending();
    if (check && Array.isArray(check.names) && check.names.length === names.length) {
      return true;
    }
    $('message').textContent = 'ATENÇÃO: salvei a lista mas não consegui confirmar.';
    return false;
  } catch (err) {
    $('message').textContent = 'Erro ao salvar a lista: ' + err;
    return false;
  }
}

function init() {
  $('pick').addEventListener('click', openImportPage);
  $('savePaste').addEventListener('click', onSavePaste);
  $('copyLog').addEventListener('click', onCopyLog);
  const drop = $('drop');
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', onDrop);
  $('start').addEventListener('click', onStart);
  $('stop').addEventListener('click', onStop);
  $('clear').addEventListener('click', onClear);
  setInterval(render, 600);
  render();
}

async function openImportPage() {
  try {
    await api.tabs.create({ url: api.runtime.getURL('import.html') });
    window.close();
  } catch (err) {
    $('message').textContent = 'Não consegui abrir a aba de importação: ' + err;
  }
}

async function onSavePaste() {
  $('message').textContent = '';
  const names = parseNames($('paste').value);
  if (!names.length) {
    $('message').textContent = 'Cole pelo menos um nome (um por linha).';
    return;
  }
  const ok = await savePending(names, 'lista colada');
  if (ok) {
    $('paste').value = '';
    $('message').textContent = 'Lista salva e confirmada: ' + names.length + ' nomes.';
  }
  render();
}

async function onDrop(e) {
  e.preventDefault();
  $('drop').classList.remove('over');
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!file) return;

  const current = await getState();
  if (current && current.active) {
    $('message').textContent =
      'Já tem uma execução em andamento. Pare antes de importar outra lista.';
    return;
  }

  try {
    const text = await file.text();
    const names = parseNames(text);
    if (!names.length) {
      $('message').textContent = 'O arquivo não tem nenhum nome válido.';
      return;
    }
    const ok = await savePending(names, file.name);
    if (ok) $('message').textContent = 'Arquivo ' + file.name + ' importado: ' + names.length + ' nomes.';
    render();
  } catch (err) {
    $('message').textContent = 'Não consegui ler o arquivo: ' + err;
  }
}

async function onCopyLog() {
  const state = await getState();
  const lines =
    state && Array.isArray(state.log) && state.log.length
      ? state.log.map((e) => fmtTime(e.ts) + ' ' + e.msg).join('\n')
      : '(sem log)';
  try {
    await navigator.clipboard.writeText(lines);
    $('message').textContent = 'Log copiado (' + lines.split('\n').length + ' linhas).';
  } catch (err) {
    $('diag').textContent = lines;
    $('message').textContent = 'Não consegui copiar automaticamente — selecione o texto do diagnóstico.';
  }
}

async function onStart() {
  $('message').textContent = '';
  const prev = await getState();
  const pending = await getPending();

  let names = null;
  if (pending && pending.names && pending.names.length) {
    names = pending.names;
  } else if (!(prev && prev.queue && prev.queue.length && prev.index < prev.queue.length)) {
    $('message').textContent = 'Importe um arquivo .txt primeiro.';
    return;
  }

  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url || !/^https?:/.test(tab.url)) {
    $('message').textContent = 'Abra o site de downloads numa aba normal e tente de novo.';
    return;
  }
  let url;
  try {
    url = new URL(tab.url);
  } catch (e) {
    $('message').textContent = 'Não consegui ler a URL da aba ativa.';
    return;
  }

  let ping = null;
  try {
    ping = await api.tabs.sendMessage(tab.id, { type: 'amdl_ping' });
  } catch (e) {
    ping = null;
  }
  if (!ping) {
    $('message').textContent =
      'A extensão não está ativa nesta aba. Recarregue a página do site (F5) e tente de novo.';
    return;
  }
  if (!ping.hasSearch) {
    $('message').textContent =
      'Não encontrei o campo de busca nesta página. Abra a página de busca do site e tente de novo.';
    return;
  }

  let state;
  if (names) {
    state = {
      active: true,
      host: url.hostname,
      searchUrl: url.href,
      queue: names,
      index: 0,
      done: [],
      failed: [],
      phase: 'search',
      phaseTs: Date.now(),
      navDone: false,
      driverId: null,
      seguirMissingSince: null,
      searchRetries: 0,
      resultsSeen: [],
      log: [],
      lastError: null,
      startedAt: Date.now(),
    };
  } else {
    state = {
      ...prev,
      active: true,
      host: url.hostname,
      searchUrl: url.href,
      phase: 'search',
      phaseTs: Date.now(),
      navDone: false,
      driverId: null,
      seguirMissingSince: null,
      searchRetries: 0,
      resultsSeen: [],
      lastError: null,
      resumedAt: Date.now(),
    };
  }

  await setState(state);
  if (names) await api.storage.local.remove(PENDING_KEY);
  $('message').textContent = names ? 'Iniciado!' : 'Retomado!';
  render();
}

async function onStop() {
  const state = await getState();
  if (!state) return;
  state.active = false;
  state.stoppedAt = Date.now();
  await setState(state);
  render();
}

async function onClear() {
  await api.storage.local.remove(STORE_KEY);
  await api.storage.local.remove(PENDING_KEY);
  $('paste').value = '';
  $('message').textContent = '';
  render();
}

async function render() {
  const state = await getState();
  const pending = await getPending();
  const running = !!(state && state.active);

  $('start').disabled = running;
  $('stop').disabled = !running;
  $('clear').disabled = running;
  $('pick').disabled = running;
  $('savePaste').disabled = running;

  $('fileInfo').textContent =
    pending && pending.names.length
      ? pending.names.length + ' nomes prontos — ' + (pending.fileName || 'lista')
      : '';

  const failedEl = $('failed');
  failedEl.textContent =
    state && state.failed && state.failed.length && !running
      ? 'Falhas (' + state.failed.length + '): ' + state.failed.join(', ')
      : '';

  const diagEl = $('diag');
  if (state && Array.isArray(state.log) && state.log.length) {
    diagEl.textContent = state.log
      .slice(-15)
      .map((e) => fmtTime(e.ts) + ' ' + e.msg)
      .join('\n');
  } else {
    diagEl.textContent = '—';
  }

  const st = $('status');
  if (!state) {
    st.textContent = 'Nenhuma execução.';
    return;
  }
  const total = state.queue.length;
  const idx = Math.min(state.index + 1, total);

  if (running) {
    st.textContent =
      'Executando ' +
      idx +
      '/' +
      total +
      ' — ' +
      (PHASE_LABELS[state.phase] || state.phase) +
      '\nAtual: ' +
      (state.queue[state.index] || '');
  } else if (state.finishedAt) {
    st.textContent =
      'Concluído: ' +
      state.done.length +
      '/' +
      total +
      ' com sucesso, ' +
      state.failed.length +
      ' falha(s).';
  } else if (state.index > 0 && state.index < total) {
    st.textContent = 'Pausado em ' + idx + '/' + total + '. Clique em Iniciar para continuar.';
  } else if (state.lastError) {
    st.textContent = 'Parado: ' + state.lastError;
  } else {
    st.textContent = 'Pronto.';
  }
}

document.addEventListener('DOMContentLoaded', init);
