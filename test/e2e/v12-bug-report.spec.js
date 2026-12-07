'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const {
  launchApp,
  dragAndDropFile,
  addAssertionRow,
  addHeaderRow,
  addProfileVariable,
  openBugReportModalFromMenu,
  getVisibleBugReportModal,
  getBugReportNotesInput,
  closeVisibleBugReportModal,
  captureDownloadText,
  readOsClipboard,
  openImportModalAndConfirmText,
  openImportModalAndUploadFile,
  verifyHtmlFileNoXss
} = require('./helpers/v12-harness');

test.describe('F-02 — Bug Report Pack Sanitizado (E2E)', () => {
  test.describe.configure({ mode: 'serial' });

  test('E2E-T1-F02-01: open Bug Report modal from response generate menu', async () => {
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'boom', code: 'E_FAIL' }));
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.selectOption('#reqMethod', 'POST');
      await page.fill('#reqUrl', `${baseUrl}/orders`);
      await page.click('button[data-req-tab="body"]');
      await page.check('input[name="bodyMode"][value="json"]');
      await page.fill('#bodyRawInput', '{"orderId":123}');
      await addAssertionRow(page, { source: 'status', operator: '==', target: '200' });

      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('500', { timeout: 10000 });

      const modal = await openBugReportModalFromMenu(page);
      await expect(modal).toBeVisible();
      const notesInput = await getBugReportNotesInput(modal);
      await expect(notesInput).toBeVisible();
      const piiCheckbox = modal.getByLabel(/Mascarar PII/i);
      await expect(piiCheckbox).toBeVisible();
      await expect(piiCheckbox).not.toBeChecked();
      await expect(modal.getByRole('button', { name: /Copiar Markdown/i })).toBeVisible();
      await expect(modal.getByRole('button', { name: /Baixar HTML Offline/i })).toBeVisible();
      await expect(modal.getByRole('button', { name: /Baixar \.reqdock Reproduzível/i })).toBeVisible();
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F02-02: open Bug Report via Ctrl+Shift+B shortcut and Command Palette', async () => {
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/ping`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      await page.keyboard.press('Control+Shift+B');
      const modal = getVisibleBugReportModal(page);
      await expect(modal).toBeVisible({ timeout: 5000 });
      await closeVisibleBugReportModal(page);

      await page.click('#btnOpenCommandPalette');
      await expect(page.locator('#commandPaletteModal')).toBeVisible();
      await page.fill('#commandPaletteInput', 'Bug');
      const item = page.locator('#commandPaletteList .test-result-item').first();
      await expect(item).toBeVisible();
      await item.click();
      await expect(getVisibleBugReportModal(page)).toBeVisible({ timeout: 5000 });
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F02-03: copy sanitized Markdown report with notes, failed assertions and waterfall', async () => {
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'boom' }));
      }
    });
    try {
      const { page, electronApp, baseUrl } = app;
      await page.selectOption('#reqMethod', 'POST');
      await page.fill('#reqUrl', `${baseUrl}/orders`);
      await addAssertionRow(page, { source: 'status', operator: '==', target: '200' });

      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('500', { timeout: 10000 });

      const modal = await openBugReportModalFromMenu(page);
      const notesInput = await getBugReportNotesInput(modal);
      await notesInput.fill('Step 1: POST /orders failed');
      await modal.getByRole('button', { name: /Copiar Markdown/i }).click();

      await expect.poll(() => readOsClipboard(electronApp), { timeout: 5000 }).toContain('Step 1: POST /orders failed');
      const clip = await readOsClipboard(electronApp);
      expect(clip).toContain('Step 1: POST /orders failed');
      expect(clip).toContain('500');
      expect(clip).toContain(`${baseUrl}/orders`);
      expect(clip).toContain('boom');
      expect(clip).toMatch(/<details>/i);
      expect(clip).toMatch(/<summary>/i);
      expect(clip).toMatch(/FAIL[^\n]*`?status`?\s*`?==`?\s*`?200`?/i);
      expect(clip).toMatch(/ttfb|waterfall|download/i);
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F02-04: download single-file offline HTML report', async () => {
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ hello: 'offline' }));
      }
    });
    try {
      const { page, baseUrl, tmpDir } = app;
      await page.fill('#reqUrl', `${baseUrl}/offline-check`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      const modal = await openBugReportModalFromMenu(page);
      const { filename, text } = await captureDownloadText(page, tmpDir, () =>
        modal.getByRole('button', { name: /Baixar HTML Offline/i }).click()
      );

      expect(filename).toMatch(/\.html?$/i);
      expect(text).toMatch(/<!doctype html|<html/i);
      expect(text).toMatch(/<style[\s>]/i);
      expect(text).not.toMatch(/<script\s+src=/i);
      expect(text).toContain('200');
      expect(text).toContain('/offline-check');
      expect(text).toContain('offline');
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F02-05: download .reqdock repro-pack and validate schema + header redaction', async () => {
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(500, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'sid=abc_secret_cookie; HttpOnly'
        });
        res.end(JSON.stringify({ error: 'NullPointerException' }));
      }
    });
    try {
      const { page, baseUrl, tmpDir } = app;
      await page.selectOption('#reqMethod', 'POST');
      await page.fill('#reqUrl', `${baseUrl}/v1/orders`);
      await page.click('button[data-req-tab="body"]');
      await page.check('input[name="bodyMode"][value="json"]');
      await page.fill('#bodyRawInput', '{"orderId":123}');
      await addAssertionRow(page, { source: 'status', operator: '==', target: '200' });

      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('500', { timeout: 10000 });

      const modal = await openBugReportModalFromMenu(page);
      const { filename, text } = await captureDownloadText(page, tmpDir, () =>
        modal.getByRole('button', { name: /Baixar \.reqdock Reproduzível/i }).click()
      );

      expect(filename).toMatch(/\.reqdock(\.json)?$/i);
      const doc = JSON.parse(text);
      expect(doc.format).toBe('reqdock/v1');
      expect(doc.type).toBe('repro-pack');
      expect(doc.request).toBeTruthy();
      expect(doc.capturedExecution).toBeTruthy();
      expect(doc.capturedExecution.resolvedUrl).toContain('/v1/orders');
      expect(doc.capturedExecution.status).toBe(500);
      expect(typeof doc.capturedExecution.timeMs).toBe('number');
      expect(doc.capturedExecution.timings).toBeTruthy();
      expect(doc.capturedExecution.sentBody).toContain('123');
      expect(doc.capturedExecution.responseBody).toContain('NullPointerException');
      expect(Array.isArray(doc.capturedExecution.testResults?.assertions)).toBe(true);
      expect(Array.isArray(doc.capturedExecution.testResults?.captures)).toBe(true);
      expect(doc.capturedExecution.responseHeaders['set-cookie']).toBe('[REDACTED]');
      expect(text).not.toContain('abc_secret_cookie');
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F02-06: import and drag-and-drop .reqdock repro-pack restores request, execution, and re-Send works', async () => {
    let hitCount = 0;
    const app = await launchApp({
      handler: (req, res) => {
        hitCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ recovered: true, hitCount }));
      }
    });
    try {
      const { page, baseUrl, tmpDir } = app;
      const reproPack = {
        format: 'reqdock/v1',
        type: 'repro-pack',
        exportedAt: new Date().toISOString(),
        environmentLabel: 'Staging',
        request: {
          name: 'Checkout Crash',
          method: 'POST',
          url: `${baseUrl}/repro`,
          headers: [{ key: 'X-Trace', value: 'trace-1', enabled: true }],
          params: [],
          auth: { type: 'none' },
          body: { mode: 'json', raw: '{"orderId":999}' },
          assertions: [{ source: 'status', operator: '==', target: '200', enabled: true }],
          captures: []
        },
        capturedExecution: {
          timestamp: new Date().toISOString(),
          resolvedUrl: `${baseUrl}/repro`,
          status: 500,
          statusText: 'Internal Server Error',
          timeMs: 320,
          timings: { dnsMs: 1, connectMs: 2, ttfbMs: 310, downloadMs: 7 },
          sentHeaders: [{ key: 'X-Trace', value: 'trace-1' }],
          sentBody: '{"orderId":999}',
          responseHeaders: { 'content-type': 'application/json' },
          responseBody: '{"error":"NullPointerException"}',
          testResults: [{ source: 'status', operator: '==', target: '200', actual: '500', passed: false }],
          consoleLogs: []
        }
      };

      const reproJson = JSON.stringify(reproPack, null, 2);
      await dragAndDropFile(page, {
        name: 'bug-repro.reqdock',
        content: reproJson,
        mimeType: 'application/json'
      });

      await expect(
        page.locator('#uiToastContainer .ui-toast')
          .filter({ hasText: 'Pacote de bug carregado — clique em Send para reexecutar' })
          .first()
      ).toBeVisible({ timeout: 10000 });
      await expect(page.locator('#reqMethod')).toHaveValue('POST');
      await expect(page.locator('#reqUrl')).toHaveValue(`${baseUrl}/repro`);
      await expect(page.locator('#responseMeta')).toContainText('500');
      await expect(page.locator('#responseBodyPre')).toContainText('NullPointerException');
      await page.click('button[data-res-tab="tests"]');
      await expect(page.locator('#responseTestsList')).toContainText('500');

      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expect(page.locator('#responseBodyPre')).toContainText('recovered');
      expect(hitCount).toBe(1);

      // Also verify #importModal file input upload restores repro-pack
      const reproPath = path.join(tmpDir, 'repro-upload.reqdock');
      fs.writeFileSync(reproPath, reproJson, 'utf8');
      await page.click('#btnNewTab');
      await openImportModalAndUploadFile(page, reproPath);
      await expect(page.locator('#responseMeta')).toContainText('500', { timeout: 10000 });
      await expect(page.locator('#responseBodyPre')).toContainText('NullPointerException');
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F02-01: XSS injection in response body, headers, and notes is escaped in HTML export (0 dialogs)', async () => {
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, {
          'Content-Type': 'text/html',
          'X-Evil-Header': '"><script>window.__xss=1</script>'
        });
        res.end(`<script>alert('xss_body')</script><img src=x onerror=alert('xss_img')>`);
      }
    });
    try {
      const { page, electronApp, baseUrl, tmpDir } = app;
      await page.fill('#reqUrl', `${baseUrl}/xss?q="><script>window.__xss=1</script>`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      const modal = await openBugReportModalFromMenu(page);
      const notesInput = await getBugReportNotesInput(modal);
      await notesInput.fill('Notes "><script>window.__xss=1</script><img src=x onerror=alert(9)>');
      const { filePath, text } = await captureDownloadText(page, tmpDir, () =>
        modal.getByRole('button', { name: /Baixar HTML Offline/i }).click()
      );

      expect(text).toContain('&lt;script&gt;');
      expect(text).toContain('&lt;img src=x onerror=alert(9)&gt;');
      expect(text).toContain('window.__xss=1');
      expect(text).not.toMatch(/<script[\s>]/i);
      expect(text).not.toContain('<img src=x');

      const { dialogs, xssGlobal } = await verifyHtmlFileNoXss(electronApp, filePath);
      expect(dialogs).toEqual([]);
      expect(xssGlobal).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F02-02: secret:true profile variables and sensitive headers are redacted across MD and .reqdock', async () => {
    const app = await launchApp({
      handler: (req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          res.writeHead(500, {
            'Content-Type': 'application/json',
            'Set-Cookie': 'sid=xyz_resp_cookie'
          });
          res.end(JSON.stringify({
            leakedQuery: req.url,
            leakedBody: body,
            echoSecret: 'sk_live_98765'
          }));
        });
      }
    });
    try {
      const { page, electronApp, baseUrl, tmpDir } = app;
      await addProfileVariable(page, { key: 'api_secret', value: 'sk_live_98765', secret: true });

      await page.selectOption('#reqMethod', 'POST');
      await page.fill('#reqUrl', `${baseUrl}/secret-leak?token={{api_secret}}`);
      await page.click('button[data-req-tab="auth"]');
      await page.selectOption('#authType', 'bearer');
      await page.fill('#authBearerToken', '{{api_secret}}');
      await addHeaderRow(page, { key: 'X-API-Key', value: 'raw_key_123' });
      await addHeaderRow(page, { key: 'Cookie', value: 'sid=xyz_req_cookie' });
      await page.click('button[data-req-tab="body"]');
      await page.check('input[name="bodyMode"][value="json"]');
      await page.fill('#bodyRawInput', '{"secret":"{{api_secret}}"}');

      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('500', { timeout: 10000 });

      const modal = await openBugReportModalFromMenu(page);
      await modal.getByRole('button', { name: /Copiar Markdown/i }).click();
      await expect.poll(() => readOsClipboard(electronApp), { timeout: 5000 }).toContain('[REDACTED]');
      const md = await readOsClipboard(electronApp);

      const { text: ovoText } = await captureDownloadText(page, tmpDir, () =>
        modal.getByRole('button', { name: /Baixar \.reqdock Reproduzível/i }).click()
      );

      for (const output of [md, ovoText]) {
        expect(output).not.toContain('sk_live_98765');
        expect(output).not.toContain('raw_key_123');
        expect(output).not.toContain('xyz_req_cookie');
        expect(output).not.toContain('xyz_resp_cookie');
        expect(output).toContain('[REDACTED]');
        expect(output).toContain('[REDACTED_SECRET]');
      }

      const ovoDoc = JSON.parse(ovoText);
      expect(ovoDoc.request.url).toContain('{{api_secret}}');
      expect(ovoDoc.capturedExecution.responseHeaders['set-cookie']).toBe('[REDACTED]');
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F02-03: optional PII masking masks CPF, email, and Luhn-valid cards but ignores non-Luhn numbers', async () => {
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          cpf: '123.456.789-00',
          email: 'qa.user@empresa.com',
          validCard: '4532015112830366',
          nonLuhnId: '4532015112830367'
        }));
      }
    });
    try {
      const { page, electronApp, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/pii`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      const modal = await openBugReportModalFromMenu(page);
      const piiChk = modal.getByLabel(/Mascarar PII/i);
      await expect(piiChk).not.toBeChecked();

      await modal.getByRole('button', { name: /Copiar Markdown/i }).click();
      await expect.poll(() => readOsClipboard(electronApp), { timeout: 5000 }).toContain('qa.user@empresa.com');
      const rawMd = await readOsClipboard(electronApp);
      expect(rawMd).toContain('123.456.789-00');
      expect(rawMd).toContain('qa.user@empresa.com');
      expect(rawMd).toContain('4532015112830366');
      expect(rawMd).toContain('4532015112830367');

      await piiChk.check();
      await modal.getByRole('button', { name: /Copiar Markdown/i }).click();
      await expect.poll(() => readOsClipboard(electronApp), { timeout: 5000 }).toContain('***.***.***-**');
      const maskedMd = await readOsClipboard(electronApp);

      expect(maskedMd).not.toContain('123.456.789-00');
      expect(maskedMd).toContain('***.***.***-**');
      expect(maskedMd).not.toContain('qa.user@empresa.com');
      expect(maskedMd).not.toContain('4532015112830366');
      expect(maskedMd).toContain('4532015112830367');
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F02-04: body truncation boundaries (256 KB Markdown vs 2 MB .reqdock)', async () => {
    let payloadMode = '300k';
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (payloadMode === '300k') {
          const pad = 'A'.repeat(300 * 1024);
          res.end(JSON.stringify({ data: pad, marker: 'END_MARKER_300K' }));
        } else {
          const pad = 'B'.repeat(2200 * 1024);
          res.end(JSON.stringify({ data: pad, marker: 'END_MARKER_2200K' }));
        }
      }
    });
    try {
      const { page, electronApp, baseUrl, tmpDir } = app;
      await page.fill('#reqUrl', `${baseUrl}/large`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 15000 });

      const modal = await openBugReportModalFromMenu(page);
      await modal.getByRole('button', { name: /Copiar Markdown/i }).click();
      await expect.poll(() => readOsClipboard(electronApp), { timeout: 5000 }).toContain('...[truncado em 256 KB]');
      const md = await readOsClipboard(electronApp);
      expect(md).toContain('...[truncado em 256 KB]');
      expect(md).not.toContain('END_MARKER_300K');

      const { text: ovo300k } = await captureDownloadText(page, tmpDir, () =>
        modal.getByRole('button', { name: /Baixar \.reqdock Reproduzível/i }).click()
      );
      expect(ovo300k).toContain('END_MARKER_300K');
      await closeVisibleBugReportModal(page);

      payloadMode = '2.2m';
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 15000 });
      const modal2 = await openBugReportModalFromMenu(page);
      const { text: ovo2m } = await captureDownloadText(page, tmpDir, () =>
        modal2.getByRole('button', { name: /Baixar \.reqdock Reproduzível/i }).click()
      );
      const doc2m = JSON.parse(ovo2m);
      expect(doc2m.capturedExecution.responseBody.length).toBeLessThanOrEqual(2 * 1024 * 1024 + 256);
      expect(ovo2m).not.toContain('END_MARKER_2200K');
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F02-05: Ctrl+Shift+B with no response and invalid .reqdock import fail safely', async () => {
    const app = await launchApp();
    try {
      const { page } = app;
      await page.keyboard.press('Control+Shift+B');
      await expect(
        page.locator('#uiToastContainer .ui-toast, #statusMessage')
          .filter({ hasText: /resposta|response|nenhuma|execute|envie|sem /i })
          .first()
      ).toBeVisible({ timeout: 5000 });
      await expect(getVisibleBugReportModal(page)).toHaveCount(0);

      await openImportModalAndConfirmText(page, '{"format":"reqdock/v1","type":"repro-pack","request":null');
      await expect(page.locator('#importModal')).toBeVisible();
      await expect(
        page.locator('#statusMessage, #uiToastContainer .ui-toast')
          .filter({ hasText: /inválid|erro|reconhecid|falha/i })
          .first()
      ).toBeVisible({ timeout: 5000 });
      await expect(page.locator('#reqUrl')).toBeVisible();
    } finally {
      await app.close();
    }
  });
});
