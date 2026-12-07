/* U-03: drag-and-drop de arquivos (.reqdock, .bru, cURL, OpenAPI) na janela. */
(function () {
  'use strict';

  let dragDepth = 0;
  let overlay = null;

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.id = 'fileDropOverlay';
    overlay.classList.add('file-drop-overlay');
    overlay.innerHTML = '<div class="s-fs-lg s-fw-600 s-c-ink s-bg-color-shadow-100 s-p-sm-lg s-r-radius">Solte o arquivo aqui (.reqdock, .bru, .har, cURL, OpenAPI)</div>';
    document.body.appendChild(overlay);
    return overlay;
  }

  function showOverlay() { ensureOverlay().style.display = 'flex'; }
  function hideOverlay() { if (overlay) overlay.style.display = 'none'; dragDepth = 0; }

  function importText(text, fileName) {
    const ta = document.getElementById('importTextarea');
    const btn = document.getElementById('btnConfirmImport');
    if (!ta || !btn) return;
    ta.value = String(text || '');
    // Reutiliza todo o pipeline de importação (ovo, curl, bru, openapi, postman).
    btn.click();
    window.CDO?.toast?.show({ message: `Arquivo "${fileName}" enviado para importação.`, type: 'success' });
  }

  async function handleFiles(files) {
    const file = Array.from(files || []).find((f) => /\.(reqdock|ovo|bru|json|txt|http|rest|har)$/i.test(f.name) || f.type.includes('json') || f.type.includes('text'));
    if (!file) {
      window.CDO?.toast?.show({ message: 'Formato não suportado. Use .reqdock, .bru, .har, .json ou texto cURL.', type: 'warn' });
      return;
    }
    const text = await file.text();
    importText(text, file.name);
  }

  function init() {
    ensureOverlay();

    window.addEventListener('dragenter', (e) => {
      if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; showOverlay(); }
    });
    window.addEventListener('dragleave', () => { if (--dragDepth <= 0) hideOverlay(); });
    window.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    });
    window.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      hideOverlay();
      handleFiles(e.dataTransfer.files);
    });

    // Colar/abrir .reqdock via seletor de arquivo também fica acessível pela paleta.
    const reg = window.CDO?.commands;
    if (reg?.register) {
      try {
        reg.register({
          id: 'action.openFile',
          title: 'Abrir arquivo de Requisição (.reqdock, .bru, cURL, OpenAPI...)',
          category: 'Importação',
          sub: 'Selecionar arquivo do disco',
          run: () => document.getElementById('importFileInput')?.click()
        });
      } catch (err) { console.warn('openFile register:', err.message); }
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  window.CDO = window.CDO || {};
  window.CDO.fileDrop = { importText, handleFiles };
})();
