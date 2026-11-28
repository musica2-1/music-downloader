'use strict';

const api =
  typeof browser !== 'undefined' && browser.storage
    ? browser
    : typeof chrome !== 'undefined' && chrome.storage
      ? chrome
      : null;

const PENDING_KEY = 'amdl_pending';

function $(id) {
  return document.getElementById(id);
}

function parseNames(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function setStatus(text, kind) {
  const el = $('status');
  el.textContent = text;
  el.className = kind || '';
}

async function showCurrent() {
  const data = await api.storage.local.get(PENDING_KEY);
  const pending = data[PENDING_KEY];
  const el = $('existing');
  if (pending && pending.names && pending.names.length) {
    el.textContent =
      'Lista atual: ' +
      pending.names.length +
      ' nomes (' +
      (pending.fileName || 'lista') +
      '). Importar de novo substitui esta lista.';
  } else {
    el.textContent = '';
  }
}

async function handleFile(file) {
  setStatus('Lendo arquivo ' + file.name + '...', '');
  let names;
  try {
    const text = await file.text();
    names = parseNames(text);
  } catch (err) {
    setStatus('Não consegui ler o arquivo: ' + err, 'err');
    return;
  }
  if (!names.length) {
    setStatus('O arquivo não tem nenhum nome (linhas vazias foram ignoradas).', 'err');
    return;
  }

  try {
    await api.storage.local.set({
      [PENDING_KEY]: { names, fileName: file.name, importedAt: Date.now() },
    });
  } catch (err) {
    setStatus('Erro ao salvar na extensão: ' + err, 'err');
    return;
  }

  const data = await api.storage.local.get(PENDING_KEY);
  const check = data[PENDING_KEY];
  const confirmed = check && Array.isArray(check.names) && check.names.length === names.length;

  if (confirmed) {
    setStatus(
      names.length +
        ' nomes importados de ' +
        file.name +
        ' — confirmado. Volte para a aba do site e clique em Iniciar no popup da extensão.',
      'ok'
    );
  } else {
    setStatus(
      'ATENÇÃO: o salvamento não foi confirmado. Tente de novo ou cole a lista direto no popup da extensão.',
      'err'
    );
  }

  const result = $('result');
  result.textContent = '';
  const link = document.createElement('a');
  link.className = 'closeLink';
  link.textContent = 'fechar esta aba';
  link.addEventListener('click', (e) => {
    e.preventDefault();
    window.close();
  });
  result.appendChild(link);

  showCurrent();
}

function init() {
  setStatus('Página de importação pronta. Escolha o arquivo .txt.', '');
  $('pick').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', (e) => {
    if (e.target.files[0]) handleFile(e.target.files[0]);
  });
  const drop = $('drop');
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
  });
  showCurrent();
}

document.addEventListener('DOMContentLoaded', init);
