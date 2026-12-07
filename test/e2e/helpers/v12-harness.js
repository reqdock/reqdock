'use strict';

const { expect, _electron: electron } = require('@playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT_DIR = path.join(__dirname, '..', '..', '..');

async function launchApp({ handler, listenAll = false } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-e2e-v12-'));
  let server = null;
  let electronApp = null;
  try {
    server = http.createServer((req, res) => {
      if (typeof handler === 'function') {
        handler(req, res);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });

    await new Promise((resolve) => {
      if (listenAll) {
        server.listen(0, resolve);
      } else {
        server.listen(0, '127.0.0.1', resolve);
      }
    });
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const electronEnv = { ...process.env, REQDOCK_DATA_DIR: tmpDir };
    delete electronEnv.ELECTRON_RUN_AS_NODE;

    electronApp = await electron.launch({
      args: [ROOT_DIR],
      env: electronEnv
    });

    const page = await electronApp.firstWindow();
    await page.waitForSelector('#reqUrl', { timeout: 15000 });
    await page.waitForFunction(() => Boolean(window.CDO?.app?.state), null, { timeout: 15000 });

    const close = async () => {
      try {
        await electronApp.close();
      } finally {
        try {
          server.closeAllConnections?.();
        } catch {}
        await new Promise((resolve) => server.close(resolve));
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    };

    return { electronApp, page, server, port, baseUrl, tmpDir, close };
  } catch (err) {
    if (electronApp) {
      await electronApp.close().catch(() => {});
    }
    if (server) {
      try {
        server.closeAllConnections?.();
      } catch {}
      await new Promise((resolve) => server.close(resolve)).catch(() => {});
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

async function prepareCleanTab(page, { newTab = false } = {}) {
  const isCollectionTab = await page.evaluate(() => Boolean(window.CDO?.app?.getActiveTab?.()?.collectionItemId));
  if (newTab || isCollectionTab) {
    await page.click('#btnNewTab');
  }
  await page.fill('#reqNameInput', '');
  await page.selectOption('#reqMethod', 'GET');
  await page.fill('#reqUrl', '');

  await page.click('button[data-req-tab="body"]');
  const noneRadio = page.locator('input[name="bodyMode"][value="none"]');
  if (!(await noneRadio.isChecked())) {
    await noneRadio.check();
  }

  await page.click('button[data-req-tab="headers"]');
  while ((await page.locator('#headersTable .kv-row').count()) > 0) {
    await page.locator('#headersTable .kv-row button.btn-icon').first().click();
  }

  await page.click('button[data-req-tab="tests"]');
  while ((await page.locator('#assertionsTable .assertion-row').count()) > 0) {
    await page.locator('#assertionsTable .assertion-row button.btn-icon').first().click();
  }
  while ((await page.locator('#capturesTable .kv-row').count()) > 0) {
    await page.locator('#capturesTable .kv-row button.btn-icon').first().click();
  }

  await page.click('button[data-req-tab="params"]');
}

async function pasteIntoReqUrl(page, text, { acceptDirtyDialog = false } = {}) {
  await page.click('#reqUrl');
  await page.evaluate((clipText) => {
    const el = document.getElementById('reqUrl');
    if (!el) throw new Error('#reqUrl not found');
    el.focus();
    const dt = new DataTransfer();
    dt.setData('text/plain', clipText);
    const ev = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: dt
    });
    if (!ev.clipboardData || !ev.clipboardData.getData('text')) {
      Object.defineProperty(ev, 'clipboardData', {
        value: {
          getData: (type) => (String(type || '').includes('text') ? clipText : '')
        }
      });
    }
    el.dispatchEvent(ev);
  }, text);

  if (acceptDirtyDialog) {
    const dlg = page.getByRole('alertdialog');
    const appeared = await dlg.waitFor({ state: 'visible', timeout: 1000 }).then(() => true).catch(() => false);
    if (appeared) {
      await dlg.getByRole('button', { name: /Substituir/i }).click();
    }
  }
}

async function dragAndDropFile(page, { name, content, mimeType = 'text/plain' }) {
  await page.evaluate(({ fileName, fileContent, fileMime }) => {
    const dt = new DataTransfer();
    const file = new File([fileContent], fileName, { type: fileMime });
    dt.items.add(file);
    window.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
    window.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, { fileName: name, fileContent: content, fileMime: mimeType });
}

async function addAssertionRow(page, { source, operator, target }) {
  await page.click('button[data-req-tab="tests"]');
  await page.click('#btnAddAssertion');
  const row = page.locator('#assertionsTable .assertion-row').last();
  await expect(row).toBeVisible();
  await row.locator('input.kv-input').nth(0).fill(source);
  await row.locator('select.select-input').selectOption(operator);
  await row.locator('input.kv-input').nth(1).fill(String(target));
  return row;
}

async function addHeaderRow(page, { key, value }) {
  await page.click('button[data-req-tab="headers"]');
  await page.click('#btnAddHeader');
  const row = page.locator('#headersTable .kv-row').last();
  await expect(row).toBeVisible();
  await row.locator('input.kv-input').nth(0).fill(key);
  await row.locator('input.kv-input').nth(1).fill(value);
  return row;
}

async function addProfileVariable(page, { key, value, secret = false }) {
  await page.click('#btnManageProfile');
  await expect(page.locator('#profileModal')).toBeVisible();
  await page.click('#btnAddEnvVar');
  const row = page.locator('#envVarsTable .env-var-row').last();
  await expect(row).toBeVisible();
  await row.locator('input[placeholder*="Nome da variável"]').fill(key);
  await row.locator('input[placeholder="Valor"]').fill(value);
  const secretCheckbox = row.locator('label input[type="checkbox"]');
  if (secret) {
    await secretCheckbox.check();
  } else if (await secretCheckbox.isChecked()) {
    await secretCheckbox.uncheck();
  }
  await page.click('#btnSaveProfileModal');
  await expect(page.locator('#profileModal')).toBeHidden();
}

async function unlockVaultAndSetSecret(page, { password, key, value }) {
  await page.click('#btnMenuTools');
  await expect(page.locator('#toolsMenuSlot')).toBeVisible();
  await page.click('#btnOpenVaultModal');
  await expect(page.locator('#vaultModal')).toBeVisible();
  await page.fill('#vaultPasswordInput', password);
  await page.click('#btnVaultUnlock');
  await expect(page.locator('#vaultStatus')).toContainText('Desbloqueado', { timeout: 10000 });
  if (key !== undefined && value !== undefined) {
    await page.fill('#vaultKeyInput', key);
    await page.fill('#vaultValueInput', value);
    await page.click('#btnVaultSet');
    await expect(page.locator('#vaultOutputPre')).toContainText('"ok": true', { timeout: 10000 });
  }
  await page.click('#btnCloseVaultModal');
  await expect(page.locator('#vaultModal')).toBeHidden();
}

async function lockVault(page) {
  await page.click('#btnMenuTools');
  await expect(page.locator('#toolsMenuSlot')).toBeVisible();
  await page.click('#btnOpenVaultModal');
  await expect(page.locator('#vaultModal')).toBeVisible();
  await page.click('#btnVaultLock');
  await expect(page.locator('#vaultStatus')).toContainText('Bloqueado', { timeout: 10000 });
  await page.click('#btnCloseVaultModal');
  await expect(page.locator('#vaultModal')).toBeHidden();
}

async function openBugReportModalFromMenu(page) {
  await page.click('#btnMenuResGenerate');
  await expect(page.locator('#resGenerateMenuSlot')).toBeVisible();
  const btn = page.locator('#resGenerateMenuSlot').getByRole('button', { name: /Reportar Bug/i });
  await expect(btn).toBeVisible();
  await btn.click();
  return getVisibleBugReportModal(page);
}

function getVisibleBugReportModal(page) {
  return page.locator('.modal-backdrop:not(.hidden) .modal').filter({
    hasText: /Baixar \.reqdock Reproduzível|Reportar Bug/i
  }).first();
}

async function getBugReportNotesInput(modal) {
  const labeled = modal.getByLabel(/Notas|Passos/i).first();
  if ((await labeled.count()) > 0) {
    return labeled;
  }
  return modal.locator('textarea:not([readonly])').first();
}

async function closeVisibleBugReportModal(page) {
  const modal = getVisibleBugReportModal(page);
  if (await modal.isVisible()) {
    await modal.locator('.modal-header button, button:has-text("✕"), button:has-text("Fechar")').first().click();
    await expect(modal).toBeHidden();
  }
}

function getDriftBanner(page) {
  return page.locator('#res-tab-body > div, #res-tab-body section').filter({
    has: page.getByRole('button', { name: /Aceitar Novo Formato/i })
  }).first();
}

async function isResponseMetaRegressed(page) {
  return page.locator('#responseMeta').evaluate((el) => {
    const text = el.textContent || '';
    const titleText = Array.from(el.querySelectorAll('[title], title'))
      .map((n) => (n.getAttribute && n.getAttribute('title')) || n.textContent || '')
      .join(' ');
    const hasRegEl = Boolean(
      el.querySelector('[data-regression="true"], .perf-regression, .perf-alert, [title*="regress" i]')
    );
    const hasAmberHtml = /#[fF]59[eE]0[bB]|#[dD]97706|rgb\(245,\s*158,\s*11\)/.test(el.innerHTML);
    return hasRegEl || hasAmberHtml || /regress|lento/i.test(`${text} ${titleText}`);
  });
}

async function expectResponseMetaRegression(page) {
  await expect.poll(() => isResponseMetaRegressed(page), { timeout: 5000 }).toBe(true);
}

async function captureDownloadText(page, tmpDir, triggerFn) {
  await page.evaluate(() => {
    window.__cdoCapturedDownload = null;
    if (!window.__cdoBlobMap) window.__cdoBlobMap = new Map();
    if (!window.__cdoDownloadHooked) {
      window.__cdoDownloadHooked = true;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = function (blob) {
        const url = origCreate(blob);
        if (blob && typeof blob.text === 'function') {
          window.__cdoBlobMap.set(url, blob);
        }
        return url;
      };
      const origClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function (...args) {
        if (this.hasAttribute('download') && typeof this.href === 'string' && this.href.startsWith('blob:')) {
          const filename = this.getAttribute('download') || 'download.txt';
          const blob = window.__cdoBlobMap.get(this.href);
          if (blob) {
            blob.text().then((text) => {
              window.__cdoCapturedDownload = { filename, text };
            });
            return;
          }
        }
        return origClick.apply(this, args);
      };
    }
  });
  await triggerFn();
  await page.waitForFunction(() => Boolean(window.__cdoCapturedDownload), { timeout: 15000 });
  const { filename, text } = await page.evaluate(() => {
    const out = window.__cdoCapturedDownload;
    window.__cdoCapturedDownload = null;
    return out;
  });
  const destPath = path.join(tmpDir, `${Date.now()}-${filename}`);
  fs.writeFileSync(destPath, text, 'utf8');
  return { filename, filePath: destPath, text };
}

async function readOsClipboard(electronApp) {
  return electronApp.evaluate(({ clipboard }) => clipboard.readText());
}

async function openImportModalAndConfirmText(page, text) {
  await page.click('#btnMenuWorkspace');
  await expect(page.locator('#workspaceMenuSlot')).toBeVisible();
  await page.click('#btnOpenImportModal');
  await expect(page.locator('#importModal')).toBeVisible();
  await page.fill('#importTextarea', text);
  await page.click('#btnConfirmImport');
}

async function openImportModalAndUploadFile(page, filePath) {
  await page.click('#btnMenuWorkspace');
  await expect(page.locator('#workspaceMenuSlot')).toBeVisible();
  await page.click('#btnOpenImportModal');
  await expect(page.locator('#importModal')).toBeVisible();
  await page.setInputFiles('#importFileInput', filePath);
  await expect(page.locator('#importTextarea')).not.toHaveValue('', { timeout: 10000 });
  await page.click('#btnConfirmImport');
}

async function saveActiveTabToNewCollection(page, collectionName) {
  await page.click('#btnSaveToCollection');
  await expect(page.locator('#saveModal')).toBeVisible();
  await page.fill('#newCollectionNameInput', collectionName);
  await page.click('#btnConfirmSaveCollection');
  await expect(page.locator('#saveModal')).toBeHidden();
}

async function openJwtStudioEditMode(page) {
  await page.click('button[data-req-tab="auth"]');
  await page.selectOption('#authType', 'bearer');

  const directForgeBtn = page.locator('#req-tab-auth').getByRole('button', { name: /Editar|Forjar JWT/i }).first();
  if (!(await directForgeBtn.isVisible().catch(() => false))) {
    const seedJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJzZWVkIn0.c2VlZC1zaWc';
    await page.fill('#authBearerToken', seedJwt);
    await expect(page.locator('#jwtInspectorBox')).toBeVisible({ timeout: 5000 });
  }

  const editBtn = page.locator('#req-tab-auth').getByRole('button', { name: /Editar|Forjar JWT/i }).first();
  if (await editBtn.isVisible().catch(() => false)) {
    const headerTextarea = page.locator('#jwtInspectorBox textarea').first();
    if (!(await headerTextarea.isVisible().catch(() => false))) {
      await editBtn.click();
    }
  }
  await expect(page.locator('#jwtInspectorBox')).toBeVisible();
  await expect(page.locator('#jwtInspectorBox textarea').first()).toBeVisible({ timeout: 5000 });
  return page.locator('#jwtInspectorBox');
}

async function setJwtKeyInput(box, value) {
  const keyTextarea = box.locator('textarea[placeholder*="Chave"], textarea[placeholder*="PEM"], textarea[placeholder*="Segredo"]').first();
  if (await keyTextarea.isVisible().catch(() => false)) {
    await keyTextarea.fill(value);
    return;
  }
  const textareaCount = await box.locator('textarea').count();
  if (textareaCount >= 3) {
    await box.locator('textarea').nth(2).fill(value);
    return;
  }
  const keyInput = box.locator('input[type="password"], input[placeholder*="Segredo"], input[placeholder*="Chave"]').first();
  await keyInput.fill(value);
}

async function signAndApplyJwt(page) {
  const box = page.locator('#jwtInspectorBox');
  const prevToken = await page.inputValue('#authBearerToken');
  await box.getByRole('button', { name: /Assinar e Aplicar/i }).click();
  await expect(page.locator('#authBearerToken')).not.toHaveValue(prevToken, { timeout: 5000 });
  return page.inputValue('#authBearerToken');
}

async function captureJwtFeedbackBaseline(page) {
  return page.evaluate(() => {
    const EXCLUDED_ANCESTOR = 'select, option, optgroup, label, pre, textarea, input, button';
    const WRAPPER_CHILD = 'select, label, pre, textarea, input';
    const SEMANTIC_SELECTOR = [
      '[role="alert"]',
      '[role="status"]',
      '.jwt-error',
      '.jwt-warning',
      '.jwt-none-warning',
      '.jwt-feedback',
      '.error',
      '.json-error-hint',
      '.meta-warn',
      '.badge-err',
      '.badge-warn',
      '.test-badge-fail',
      '#jwtStatusBadge'
    ].join(', ');

    function isVisible(el) {
      if (!el || !el.isConnected) return false;
      if (el.closest('.hidden, [hidden]')) return false;
      const style = window.getComputedStyle(el);
      if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }

    function countMap(items) {
      const map = Object.create(null);
      for (const item of items) {
        map[item] = (map[item] || 0) + 1;
      }
      return map;
    }

    const toasts = Array.from(document.querySelectorAll('#uiToastContainer .ui-toast'))
      .filter(isVisible)
      .map((el) => (el.textContent || '').trim())
      .filter(Boolean);

    const statusEl = document.getElementById('statusMessage');
    const statusMessage = statusEl && isVisible(statusEl) ? (statusEl.textContent || '').trim() : '';

    const badgeEl = document.getElementById('jwtStatusBadge');
    const jwtStatusBadge = badgeEl && isVisible(badgeEl) ? (badgeEl.textContent || '').trim() : '';

    const box = document.getElementById('jwtInspectorBox');
    const semanticTexts = [];
    const leafTexts = [];

    if (box && isVisible(box)) {
      for (const el of box.querySelectorAll(SEMANTIC_SELECTOR)) {
        if (!isVisible(el)) continue;
        if (el.closest(EXCLUDED_ANCESTOR)) continue;
        if (el.querySelector(WRAPPER_CHILD)) continue;
        const txt = (el.textContent || '').trim();
        if (txt) semanticTexts.push(txt);
      }

      for (const el of box.querySelectorAll('*')) {
        if (!isVisible(el)) continue;
        if (el.closest(EXCLUDED_ANCESTOR)) continue;
        if (el.querySelector(WRAPPER_CHILD)) continue;
        const txt = (el.textContent || '').trim();
        if (txt) leafTexts.push(txt);
      }

      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const txt = (node.nodeValue || '').trim();
        const parent = node.parentElement;
        if (!txt || !parent || !isVisible(parent)) continue;
        if (parent.closest(EXCLUDED_ANCESTOR)) continue;
        leafTexts.push(txt);
      }
    }

    return {
      toastCounts: countMap(toasts),
      statusMessage,
      jwtStatusBadge,
      semanticCounts: countMap(semanticTexts),
      leafCounts: countMap(leafTexts)
    };
  });
}

async function expectJwtFeedback(
  page,
  {
    before,
    pattern,
    includeToasts = true,
    includeStatusMessage = true,
    timeout = 5000
  }
) {
  const regexSource = pattern.source;
  const regexFlags = pattern.flags.replace(/g/g, '');

  await expect.poll(async () => {
    const after = await captureJwtFeedbackBaseline(page);
    const re = new RegExp(regexSource, regexFlags);

    if (includeToasts) {
      for (const [txt, count] of Object.entries(after.toastCounts)) {
        if (count > (before.toastCounts[txt] || 0) && re.test(txt)) return true;
      }
    }

    if (includeStatusMessage && after.statusMessage && after.statusMessage !== before.statusMessage && re.test(after.statusMessage)) {
      return true;
    }

    if (after.jwtStatusBadge && after.jwtStatusBadge !== before.jwtStatusBadge && re.test(after.jwtStatusBadge)) {
      return true;
    }

    for (const [txt, count] of Object.entries(after.semanticCounts)) {
      if (count > (before.semanticCounts[txt] || 0) && re.test(txt)) return true;
    }

    for (const [txt, count] of Object.entries(after.leafCounts)) {
      if (count > (before.leafCounts[txt] || 0) && re.test(txt)) return true;
    }

    return false;
  }, { timeout }).toBe(true);
}

async function verifyHtmlFileNoXss(electronApp, htmlFilePath) {
  const dialogs = [];
  let winPage = null;
  try {
    const [createdPage] = await Promise.all([
      electronApp.waitForEvent('window', { timeout: 10000 }),
      electronApp.evaluate(async ({ BrowserWindow }) => {
        const win = new BrowserWindow({ show: false });
        globalThis.__xssTestWin = win;
        await win.loadURL('about:blank');
      })
    ]);
    winPage = createdPage;
    winPage.on('dialog', async (d) => {
      dialogs.push(d.message());
      await d.dismiss();
    });

    await Promise.all([
      winPage.waitForFunction(() => location.protocol === 'file:', null, { timeout: 10000 }),
      electronApp.evaluate(async (_, targetFile) => {
        if (!globalThis.__xssTestWin || globalThis.__xssTestWin.isDestroyed()) {
          throw new Error('XSS test window missing');
        }
        await globalThis.__xssTestWin.loadFile(targetFile);
      }, htmlFilePath)
    ]);
    await winPage.waitForLoadState('load', { timeout: 10000 });
    const xssGlobal = await winPage.evaluate(() => window.__xss);
    return { dialogs, xssGlobal };
  } finally {
    if (winPage && !winPage.isClosed()) {
      await winPage.close().catch(() => {});
    }
    await electronApp.evaluate(() => {
      try {
        if (globalThis.__xssTestWin && !globalThis.__xssTestWin.isDestroyed()) {
          globalThis.__xssTestWin.destroy();
        }
      } catch {}
      delete globalThis.__xssTestWin;
    }).catch(() => {});
  }
}

module.exports = {
  launchApp,
  prepareCleanTab,
  pasteIntoReqUrl,
  dragAndDropFile,
  addAssertionRow,
  addHeaderRow,
  addProfileVariable,
  unlockVaultAndSetSecret,
  lockVault,
  openBugReportModalFromMenu,
  getVisibleBugReportModal,
  getBugReportNotesInput,
  closeVisibleBugReportModal,
  getDriftBanner,
  isResponseMetaRegressed,
  expectResponseMetaRegression,
  captureDownloadText,
  readOsClipboard,
  openImportModalAndConfirmText,
  openImportModalAndUploadFile,
  saveActiveTabToNewCollection,
  openJwtStudioEditMode,
  setJwtKeyInput,
  signAndApplyJwt,
  captureJwtFeedbackBaseline,
  expectJwtFeedback,
  verifyHtmlFileNoXss
};
