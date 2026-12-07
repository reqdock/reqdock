'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const {
  launchApp,
  prepareCleanTab,
  pasteIntoReqUrl,
  dragAndDropFile,
  captureDownloadText,
  openImportModalAndConfirmText,
  openImportModalAndUploadFile,
  saveActiveTabToNewCollection
} = require('./helpers/v12-harness');

test.describe('F-20 — Paste Universal & Suporte .http / .rest (E2E)', () => {
  test('E2E-T1-F20-01: paste Chrome Copy as fetch into #reqUrl + Desfazer toast + Send', async () => {
    let received = null;
    const app = await launchApp({
      handler: (req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          received = { method: req.method, url: req.url, headers: req.headers, body };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ received }));
        });
      }
    });
    try {
      const { page, baseUrl } = app;
      await prepareCleanTab(page);
      const fetchSnippet = `fetch("${baseUrl}/orders", {\n  method: "POST",\n  headers: {\n    "Content-Type": "application/json",\n    "X-Client": "web"\n  },\n  body: "{\\"item\\":42}"\n});`;

      await pasteIntoReqUrl(page, fetchSnippet);

      await expect(page.locator('#reqMethod')).toHaveValue('POST');
      await expect(page.locator('#reqUrl')).toHaveValue(`${baseUrl}/orders`);
      const toast = page.locator('#uiToastContainer .ui-toast').filter({ hasText: /Convertido/i }).first();
      await expect(toast).toBeVisible({ timeout: 5000 });

      await toast.getByRole('button', { name: /Desfazer/i }).click();
      await expect(page.locator('#reqUrl')).toHaveValue('');
      await expect(page.locator('#reqMethod')).toHaveValue('GET');

      // Re-paste and send to server
      await pasteIntoReqUrl(page, fetchSnippet);
      await expect(page.locator('#reqMethod')).toHaveValue('POST');
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      expect(received.method).toBe('POST');
      expect(received.url).toBe('/orders');
      expect(received.headers['x-client']).toBe('web');
      expect(JSON.parse(received.body)).toEqual({ item: 42 });
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F20-02: paste PowerShell Invoke-RestMethod / iwr / irm with backticks into #reqUrl', async () => {
    const app = await launchApp();
    try {
      const { page, baseUrl } = app;
      await prepareCleanTab(page);
      const psSnippet = [
        `Invoke-RestMethod -Uri "${baseUrl}/ps" \``,
        `  -Method PUT \``,
        `  -Headers @{"X-Env"="qa"} \``,
        `  -ContentType "application/json" \``,
        `  -Body '{"ok":true}'`
      ].join('\n');

      await pasteIntoReqUrl(page, psSnippet);
      await expect(page.locator('#reqMethod')).toHaveValue('PUT');
      await expect(page.locator('#reqUrl')).toHaveValue(`${baseUrl}/ps`);
      await expect(page.locator('#uiToastContainer .ui-toast').filter({ hasText: /Convertido/i }).first()).toBeVisible({ timeout: 5000 });

      await page.click('button[data-req-tab="headers"]');
      const headerValues = await page.locator('#headersTable input.kv-input').evaluateAll((els) => els.map((e) => e.value));
      expect(headerValues).toContain('X-Env');

      await page.click('button[data-req-tab="body"]');
      await expect(page.locator('#bodyRawInput')).toHaveValue(/"ok":true/);

      // Also test irm short alias on a new clean tab
      await prepareCleanTab(page, { newTab: true });
      await pasteIntoReqUrl(page, `irm -Uri "${baseUrl}/irm" -Method DELETE`);
      await expect(page.locator('#reqMethod')).toHaveValue('DELETE');
      await expect(page.locator('#reqUrl')).toHaveValue(`${baseUrl}/irm`);
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F20-03: paste raw HTTP RFC 7230 message into #reqUrl', async () => {
    const app = await launchApp();
    try {
      const { page, port } = app;
      await prepareCleanTab(page);
      const rawHttp = [
        'POST /v1/pay HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        'Content-Type: application/json',
        'X-Idempotency-Key: idem-99',
        '',
        '{"amount":99}'
      ].join('\r\n');

      await pasteIntoReqUrl(page, rawHttp);
      await expect(page.locator('#reqMethod')).toHaveValue('POST');
      await expect(page.locator('#reqUrl')).toHaveValue(`http://127.0.0.1:${port}/v1/pay`);
      await expect(page.locator('#uiToastContainer .ui-toast').filter({ hasText: /Convertido/i }).first()).toBeVisible({ timeout: 5000 });

      await page.click('button[data-req-tab="body"]');
      await expect(page.locator('#bodyRawInput')).toHaveValue(/99/);
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F20-04: import multi-request .http and drag-and-drop .rest file with @var and ### blocks', async () => {
    let lastPath = '';
    const app = await launchApp({
      handler: (req, res) => {
        lastPath = req.url;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ path: req.url, method: req.method }));
      }
    });
    try {
      const { page, baseUrl, tmpDir } = app;
      const dotHttpContent = [
        '# Service endpoints',
        '// Team onboarding',
        `@baseUrl = ${baseUrl}`,
        '@apiVer = v2',
        '',
        '### List Users',
        'GET {{baseUrl}}/{{apiVer}}/users',
        'Accept: application/json',
        '',
        '### Create User',
        'POST {{baseUrl}}/{{apiVer}}/users',
        'Content-Type: application/json',
        '',
        '{"name":"Alice"}',
        '',
        '### Delete User',
        'DELETE {{baseUrl}}/{{apiVer}}/users/1'
      ].join('\n');

      const httpFile = path.join(tmpDir, 'team-suite.http');
      fs.writeFileSync(httpFile, dotHttpContent, 'utf8');

      await page.click('#btnMenuWorkspace');
      await page.click('#btnOpenImportModal');
      await expect(page.locator('#importModal')).toBeVisible();
      const acceptAttr = await page.locator('#importFileInput').getAttribute('accept');
      expect(acceptAttr).toContain('.http');
      expect(acceptAttr).toContain('.rest');
      await page.click('#btnCloseImportModal');

      await openImportModalAndUploadFile(page, httpFile);
      await expect(page.locator('#collectionsList')).toContainText('List Users', { timeout: 5000 });
      await expect(page.locator('#collectionsList')).toContainText('Create User');
      await expect(page.locator('#collectionsList')).toContainText('Delete User');

      await page.locator('#collectionsList').getByText('List Users').first().click();
      await expect(page.locator('#reqUrl')).toHaveValue('{{baseUrl}}/{{apiVer}}/users');
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      expect(lastPath).toBe('/v2/users');

      // Also verify drag-and-drop .rest file (with @var and 2 ### blocks for unambiguous collection import)
      await dragAndDropFile(page, {
        name: 'smoke.rest',
        content: `@restBase = ${baseUrl}\n\n### Health Check\nGET {{restBase}}/rest-health\n\n### Ready Check\nGET {{restBase}}/rest-ready`,
        mimeType: 'text/plain'
      });
      await expect(page.locator('#collectionsList')).toContainText('Health Check', { timeout: 5000 });
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F20-05: single-request .http paste into #reqUrl populates active tab with Desfazer', async () => {
    const app = await launchApp();
    try {
      const { page, baseUrl } = app;
      await prepareCleanTab(page);
      const singleHttp = `GET ${baseUrl}/health\nX-Probe: 1`;
      await pasteIntoReqUrl(page, singleHttp);

      await expect(page.locator('#reqMethod')).toHaveValue('GET');
      await expect(page.locator('#reqUrl')).toHaveValue(`${baseUrl}/health`);
      const toast = page.locator('#uiToastContainer .ui-toast').filter({ hasText: /Convertido/i }).first();
      await expect(toast).toBeVisible({ timeout: 5000 });
      await expect(toast.getByRole('button', { name: /Desfazer/i })).toBeVisible();
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F20-06: export Request via #codegenLangSelect and Collection via sidebar ⋯ menu as .http', async () => {
    const app = await launchApp();
    try {
      const { page, baseUrl, tmpDir } = app;
      await prepareCleanTab(page, { newTab: true });
      await page.fill('#reqNameInput', 'Get Profile');
      await page.selectOption('#reqMethod', 'POST');
      await page.fill('#reqUrl', `${baseUrl}/profile`);
      await page.click('button[data-req-tab="body"]');
      await page.check('input[name="bodyMode"][value="json"]');
      await page.fill('#bodyRawInput', '{"active":true}');

      // Codegen modal .http option
      await page.click('#btnOpenCodeModal');
      await expect(page.locator('#codeModal')).toBeVisible();
      const httpOpt = page.locator('#codegenLangSelect option').filter({ hasText: /\.http/i }).first();
      const httpVal = await httpOpt.getAttribute('value');
      expect(httpVal).toBeTruthy();
      await page.selectOption('#codegenLangSelect', httpVal);
      await expect(page.locator('#codegenOutputPre')).toContainText(`POST ${baseUrl}/profile`);
      await page.click('#btnCloseCodeModal');

      // Save to a collection and export Collection .http via sidebar ⋯ menu
      await saveActiveTabToNewCollection(page, 'DotHttp Export Col');
      const col = page.locator('.collection-group[data-col-id]')
        .filter({ hasText: 'DotHttp Export Col' })
        .filter({ has: page.locator('button[aria-label^="Mais ações"]') })
        .first();
      await col.locator('button[aria-label^="Mais ações"]').click();
      const popover = col.locator('.cdo-menu-popover:not(.hidden)');
      await expect(popover).toBeVisible();

      const { filename, text } = await captureDownloadText(page, tmpDir, () =>
        popover.getByRole('button', { name: /\.http/i }).click()
      );
      expect(filename).toMatch(/\.http$/i);
      expect(text).toContain('### Get Profile');
      expect(text).toContain(`POST ${baseUrl}/profile`);
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F20-01: malicious fetch(alert(1)) and IIFE JS injection never execute', async () => {
    const app = await launchApp();
    try {
      const { page } = app;
      await prepareCleanTab(page);
      const dialogs = [];
      page.on('dialog', async (d) => {
        dialogs.push(d.message());
        await d.dismiss();
      });

      await pasteIntoReqUrl(page, 'fetch(alert(1))');
      await pasteIntoReqUrl(
        page,
        'fetch("http://127.0.0.1/x", { headers: { x: (() => { window.__pwned = 1; return "1"; })() } })'
      );

      await openImportModalAndConfirmText(page, 'fetch(alert(2))');

      expect(dialogs).toEqual([]);
      const pwned = await page.evaluate(() => window.__pwned);
      expect(pwned).toBeUndefined();
      await expect(page.locator('#reqUrl')).toBeVisible();
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F20-02: raw HTTP Host scheme inference (localhost -> http:// vs external -> https://)', async () => {
    const app = await launchApp();
    try {
      const { page } = app;
      await prepareCleanTab(page);
      await pasteIntoReqUrl(page, 'GET /local-api HTTP/1.1\r\nHost: localhost:3000\r\n\r\n');
      await expect(page.locator('#reqUrl')).toHaveValue('http://localhost:3000/local-api');

      await prepareCleanTab(page, { newTab: true });
      await pasteIntoReqUrl(page, 'POST /v2/items HTTP/1.1\r\nHost: api.example.com\r\nContent-Type: application/json\r\n\r\n{"k":1}');
      await expect(page.locator('#reqMethod')).toHaveValue('POST');
      await expect(page.locator('#reqUrl')).toHaveValue('https://api.example.com/v2/items');
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F20-03: sanitized .http export redacts secret:true variables and sensitive headers', async () => {
    const app = await launchApp();
    try {
      const { page, tmpDir } = app;
      const ovoCollection = JSON.stringify({
        format: 'reqdock/v1',
        type: 'collection',
        collection: {
          name: 'SecretHttpCol',
          variables: [
            { key: 'baseUrl', value: 'https://api.example.com', enabled: true, secret: false },
            { key: 'api_secret', value: 'super-secret-token-999', enabled: true, secret: true }
          ],
          items: [
            {
              name: 'Auth Call',
              method: 'GET',
              url: '{{baseUrl}}/secure?leak=super-secret-token-999',
              headers: [
                { key: 'Authorization', value: 'Bearer raw-bearer-secret', enabled: true },
                { key: 'X-API-Key', value: 'raw-apikey-secret', enabled: true },
                { key: 'Cookie', value: 'sid=raw-cookie-secret', enabled: true },
                { key: 'X-Trace', value: 'safe-trace-value', enabled: true }
              ],
              params: [],
              auth: { type: 'none' },
              body: { mode: 'none' }
            },
            {
              name: 'Bearer Object Call',
              method: 'POST',
              url: '{{baseUrl}}/bearer',
              headers: [],
              params: [],
              auth: { type: 'bearer', token: 'bearer-auth-obj-secret' },
              body: { mode: 'json', raw: '{"secret":"super-secret-token-999"}' }
            }
          ]
        }
      });

      await openImportModalAndConfirmText(page, ovoCollection);
      const col = page.locator('.collection-group[data-col-id]')
        .filter({ hasText: 'SecretHttpCol' })
        .filter({ has: page.locator('button[aria-label^="Mais ações"]') })
        .first();
      await expect(col).toBeVisible({ timeout: 5000 });
      await col.locator('button[aria-label^="Mais ações"]').click();
      const popover = col.locator('.cdo-menu-popover:not(.hidden)');
      const { text } = await captureDownloadText(page, tmpDir, () =>
        popover.getByRole('button', { name: /\.http/i }).click()
      );

      expect(text).toContain('@baseUrl = https://api.example.com');
      expect(text).toContain('@api_secret = ');
      expect(text).toContain('X-Trace: safe-trace-value');
      expect(text).toContain('[REDACTED]');
      expect(text).toContain('[REDACTED_SECRET]');
      expect(text).toContain('Authorization: Bearer [REDACTED]');
      expect(text).not.toContain('super-secret-token-999');
      expect(text).not.toContain('raw-bearer-secret');
      expect(text).not.toContain('raw-apikey-secret');
      expect(text).not.toContain('raw-cookie-secret');
      expect(text).not.toContain('bearer-auth-obj-secret');
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F20-04: .http comments, CRLF, = inside @var values, and invalid import error handling', async () => {
    let seenUrl = '';
    const app = await launchApp({
      handler: (req, res) => {
        seenUrl = req.url;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      }
    });
    try {
      const { page, baseUrl } = app;
      const crlfHttp = [
        '# hash comment',
        '// slash comment',
        `@host = ${baseUrl}`,
        '@query = a=1&b=2',
        '',
        '### EqualsVar',
        'GET {{host}}/search?{{query}}',
        'X-Custom: val=with=equals'
      ].join('\r\n');

      await openImportModalAndConfirmText(page, crlfHttp);
      await expect(page.locator('#collectionsList')).toContainText('EqualsVar', { timeout: 5000 });
      await page.locator('#collectionsList').getByText('EqualsVar').first().click();
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      expect(seenUrl).toBe('/search?a=1&b=2');

      // Invalid/empty import shows error feedback cleanly while keeping #importModal visible
      await openImportModalAndConfirmText(page, '   \n# only comments\n  ');
      await expect(page.locator('#importModal')).toBeVisible();
      await expect(
        page.locator('#statusMessage, #uiToastContainer .ui-toast')
          .filter({ hasText: /inválid|erro|vazio|reconhecid|nenhum|falha/i })
          .first()
      ).toBeVisible({ timeout: 5000 });
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F20-05: dirty-tab alertdialog Cancel opens in new tab vs Confirm Substituir + Desfazer', async () => {
    const app = await launchApp();
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/original`);

      // Paste on dirty tab -> Cancel opens in new tab, original tab preserved
      await pasteIntoReqUrl(page, `fetch("${baseUrl}/new-tab-fetch", { method: "POST" })`);
      const dlg1 = page.getByRole('alertdialog');
      await expect(dlg1).toBeVisible({ timeout: 5000 });
      await dlg1.getByRole('button', { name: /Cancelar/i }).click();

      await expect(page.locator('#reqUrl')).toHaveValue(`${baseUrl}/new-tab-fetch`);
      await expect(page.locator('#requestTabs .req-tab')).toHaveCount(2);

      // Paste again on the 2nd (dirty) tab -> Confirm "Substituir" replaces tab + "Desfazer" restores it
      await pasteIntoReqUrl(page, `fetch("${baseUrl}/replaced-fetch", { method: "DELETE" })`);
      const dlg2 = page.getByRole('alertdialog');
      await expect(dlg2).toBeVisible({ timeout: 5000 });
      await dlg2.getByRole('button', { name: /Substituir/i }).click();

      await expect(page.locator('#reqUrl')).toHaveValue(`${baseUrl}/replaced-fetch`);
      await expect(page.locator('#reqMethod')).toHaveValue('DELETE');
      const toast = page.locator('#uiToastContainer .ui-toast').filter({ hasText: /Convertido/i }).last();
      await expect(toast).toBeVisible({ timeout: 5000 });
      await toast.getByRole('button', { name: /Desfazer/i }).click();
      await expect(page.locator('#reqUrl')).toHaveValue(`${baseUrl}/new-tab-fetch`);
      await expect(page.locator('#reqMethod')).toHaveValue('POST');
    } finally {
      await app.close();
    }
  });
});
