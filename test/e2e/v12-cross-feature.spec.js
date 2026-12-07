'use strict';

const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const {
  launchApp,
  prepareCleanTab,
  pasteIntoReqUrl,
  addAssertionRow,
  addHeaderRow,
  addProfileVariable,
  unlockVaultAndSetSecret,
  openBugReportModalFromMenu,
  getVisibleBugReportModal,
  closeVisibleBugReportModal,
  getDriftBanner,
  expectResponseMetaRegression,
  captureDownloadText,
  readOsClipboard,
  openImportModalAndConfirmText,
  openJwtStudioEditMode,
  setJwtKeyInput,
  signAndApplyJwt
} = require('./helpers/v12-harness');

test.describe('v1.2 Tier 3 — Cross-Feature Pairwise Combinations (E2E)', () => {
  test.describe.configure({ mode: 'serial' });

  test('E2E-T3-01: F-03 + F-02 — Contract Drift banner -> Enviar p/ Bug Report -> PII mask -> .reqdock repro-pack roundtrip', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (step === 1) {
          res.end(JSON.stringify({ id: 1, total: 50, email: 'u@test.com' }));
        } else {
          res.end(JSON.stringify({ id: 1, currency: 'BRL', email: 'u@test.com' }));
        }
      }
    });
    try {
      const { page, baseUrl, tmpDir } = app;
      await page.fill('#reqUrl', `${baseUrl}/drift-bug`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      step = 2;
      await page.click('#btnSend');
      const banner = getDriftBanner(page);
      await expect(banner).toBeVisible({ timeout: 5000 });

      await banner.getByRole('button', { name: /Enviar p\/ Bug Report/i }).click();
      const modal = getVisibleBugReportModal(page);
      await expect(modal).toBeVisible({ timeout: 5000 });
      await modal.getByLabel(/Mascarar PII/i).check();

      const { text: ovoText } = await captureDownloadText(page, tmpDir, () =>
        modal.getByRole('button', { name: /Baixar \.reqdock Reproduzível/i }).click()
      );
      expect(ovoText).not.toContain('u@test.com');

      await closeVisibleBugReportModal(page);
      await page.click('#btnNewTab');
      await openImportModalAndConfirmText(page, ovoText);
      await expect(page.locator('#responseBodyPre')).toContainText('BRL', { timeout: 5000 });
    } finally {
      await app.close();
    }
  });

  test('E2E-T3-02: F-20 + F-14 + F-22 — fetch paste -> Vault HS256 JWT -> + SLA Budget -> server verified & sparkline', async () => {
    let receivedBearer = '';
    const app = await launchApp({
      handler: (req, res) => {
        receivedBearer = req.headers.authorization || '';
        const token = receivedBearer.startsWith('Bearer ') ? receivedBearer.slice(7) : '';
        const [h, p, s] = token.split('.');
        const expected = crypto
          .createHmac('sha256', 'combo-vault-secret')
          .update(`${h}.${p}`)
          .digest('base64')
          .replace(/=/g, '')
          .replace(/\+/g, '-')
          .replace(/\//g, '_');
        if (s !== expected) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ authorized: true }));
      }
    });
    try {
      const { page, baseUrl } = app;
      await prepareCleanTab(page);
      await unlockVaultAndSetSecret(page, {
        password: 'vault-pw',
        key: 'jwt_key',
        value: 'combo-vault-secret'
      });

      await pasteIntoReqUrl(page, `fetch("${baseUrl}/protected", { method: "POST", body: "{\\"ok\\":1}" })`);
      await expect(page.locator('#reqMethod')).toHaveValue('POST');

      const box = await openJwtStudioEditMode(page);
      await box.locator('textarea').nth(1).fill(JSON.stringify({ sub: 'combo-qa' }));
      await box.locator('select').first().selectOption('HS256');
      await setJwtKeyInput(box, '{{vault.jwt_key}}');
      await signAndApplyJwt(page);

      await page.click('button[data-req-tab="tests"]');
      await page.locator('#req-tab-tests').getByRole('button', { name: /\+ SLA Budget/i }).click();

      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expect(page.locator('#responseMeta svg polyline')).toBeVisible({ timeout: 5000 });

      await page.click('button[data-res-tab="tests"]');
      const resItems = page.locator('#responseTestsList .test-result-item');
      await expect(resItems.filter({ hasText: 'timeMs' }).first()).toContainText(/PASS|✓|Passou/i);
      await expect(resItems.filter({ hasText: 'sizeBytes' }).first()).toContainText(/PASS|✓|Passou/i);
      expect(await page.locator('#jwtInspectorBox').innerText()).not.toContain('combo-vault-secret');
    } finally {
      await app.close();
    }
  });

  test('E2E-T3-03: F-22 + F-02 — failed timings.ttfbMs and sizeBytes SLA assertions captured in Markdown bug report', async () => {
    const app = await launchApp({
      handler: (req, res) => {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ payload: 'x'.repeat(180) }));
        }, 120);
      }
    });
    try {
      const { page, electronApp, baseUrl } = app;
      await prepareCleanTab(page);
      await page.fill('#reqUrl', `${baseUrl}/slow-sla`);
      await addAssertionRow(page, { source: 'timings.ttfbMs', operator: '<=', target: '50' });
      await addAssertionRow(page, { source: 'sizeBytes', operator: '<=', target: '10' });

      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      await page.click('button[data-res-tab="tests"]');
      const resItems = page.locator('#responseTestsList .test-result-item');
      await expect(resItems.filter({ hasText: 'timings.ttfbMs' }).first()).toContainText(/FAIL|✕|Falhou/i);
      await expect(resItems.filter({ hasText: 'sizeBytes' }).first()).toContainText(/FAIL|✕|Falhou/i);

      await page.keyboard.press('Control+Shift+B');
      const modal = getVisibleBugReportModal(page);
      await expect(modal).toBeVisible({ timeout: 5000 });
      await modal.getByRole('button', { name: /Copiar Markdown/i }).click();

      await expect.poll(() => readOsClipboard(electronApp), { timeout: 5000 }).toContain('timings.ttfbMs');
      const md = await readOsClipboard(electronApp);
      expect(md).toContain('timings.ttfbMs');
      expect(md).toContain('sizeBytes');
      expect(md).toMatch(/ttfb|waterfall/i);
    } finally {
      await app.close();
    }
  });

  test('E2E-T3-04: F-20 + F-03 — .http import -> info field_added default banner -> .reqdock export/import -> breaking drift', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (step === 1) {
          res.end(JSON.stringify({ id: 1, role: 'user' }));
        } else if (step === 2) {
          res.end(JSON.stringify({ id: 1, role: 'user', mfa: true }));
        } else {
          res.end(JSON.stringify({ id: 1 }));
        }
      }
    });
    try {
      const { page, baseUrl } = app;
      const dotHttp = `@tag = beta\n\n### Get Profile\nGET ${baseUrl}/profile?tag={{tag}}`;
      await openImportModalAndConfirmText(page, dotHttp);
      await expect(page.locator('#collectionsList')).toContainText('Get Profile', { timeout: 5000 });
      await page.locator('#collectionsList').getByText('Get Profile').first().click();

      // Step 1: silent baseline
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expect(getDriftBanner(page)).toHaveCount(0);

      // Step 2: info field_added MUST show banner by default
      step = 2;
      await page.click('#btnSend');
      await expect(getDriftBanner(page)).toBeVisible({ timeout: 5000 });

      // Export single request .reqdock, re-import into fresh tab, and verify breaking drift
      await page.click('#btnOpenCodeModal');
      await expect(page.locator('#codeModal')).toBeVisible();
      await page.selectOption('#codegenLangSelect', 'ovo');
      const ovoJson = await page.locator('#codegenOutputPre').innerText();
      await page.click('#btnCloseCodeModal');

      step = 3;
      await page.click('#btnNewTab');
      await openImportModalAndConfirmText(page, ovoJson);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      const banner3 = getDriftBanner(page);
      await expect(banner3).toBeVisible({ timeout: 5000 });
      await expect(banner3).toContainText(/quebra|Contrato/i);
    } finally {
      await app.close();
    }
  });

  test('E2E-T3-05: F-14 + F-02 — Vault-signed JWT + Profile secret:true never leak into Bug Report', async () => {
    let seenAuthHeader = '';
    const app = await launchApp({
      handler: (req, res) => {
        seenAuthHeader = req.headers.authorization || '';
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: 'auth failure',
          leakedProfile: 'prof-secret-999'
        }));
      }
    });
    try {
      const { page, electronApp, baseUrl, tmpDir } = app;
      await unlockVaultAndSetSecret(page, {
        password: 'pw',
        key: 'jwt_secret',
        value: 'vault-jwt-secret-777'
      });
      await addProfileVariable(page, { key: 'tenant_secret', value: 'prof-secret-999', secret: true });

      await page.fill('#reqUrl', `${baseUrl}/jwt-bug?s={{tenant_secret}}`);
      await addHeaderRow(page, { key: 'X-API-Key', value: 'bug-report-raw-api-key-123' });
      const box = await openJwtStudioEditMode(page);
      await box.locator('textarea').nth(1).fill(JSON.stringify({ sub: 'sec-test' }));
      await box.locator('select').first().selectOption('HS256');
      await setJwtKeyInput(box, '{{vault.jwt_secret}}');
      const signedJwt = await signAndApplyJwt(page);
      expect(signedJwt.split('.')).toHaveLength(3);

      expect(await page.locator('#jwtInspectorBox').innerText()).not.toContain('vault-jwt-secret-777');
      expect(await page.inputValue('#authBearerToken')).not.toContain('vault-jwt-secret-777');

      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('500', { timeout: 10000 });
      expect(seenAuthHeader.startsWith('Bearer ')).toBe(true);

      const modal = await openBugReportModalFromMenu(page);
      await modal.getByRole('button', { name: /Copiar Markdown/i }).click();
      await expect.poll(() => readOsClipboard(electronApp), { timeout: 5000 }).toContain('[REDACTED]');
      const md = await readOsClipboard(electronApp);

      const { text: ovoText } = await captureDownloadText(page, tmpDir, () =>
        modal.getByRole('button', { name: /Baixar \.reqdock Reproduzível/i }).click()
      );

      for (const out of [md, ovoText]) {
        expect(out).not.toContain('prof-secret-999');
        expect(out).not.toContain('vault-jwt-secret-777');
        expect(out).not.toContain('bug-report-raw-api-key-123');
        expect(out).not.toContain(signedJwt);
        expect(out).toContain('[REDACTED]');
        expect(out).toContain('[REDACTED_SECRET]');
      }

      const ovoDoc = JSON.parse(ovoText);
      expect(ovoDoc.request?.auth?.type).toBe('bearer');
      expect(ovoDoc.request?.auth?.token).toBe('[REDACTED]');
      const sentHeaders = ovoDoc.capturedExecution?.sentHeaders || [];
      const xApiKeyHdr = Array.isArray(sentHeaders)
        ? sentHeaders.find((h) => String(h.key || h.name || '').toLowerCase() === 'x-api-key')
        : { value: sentHeaders['x-api-key'] ?? sentHeaders['X-API-Key'] };
      expect(xApiKeyHdr?.value).toBe('[REDACTED]');
      expect(JSON.stringify(sentHeaders)).not.toContain('bug-report-raw-api-key-123');
      expect(JSON.stringify(sentHeaders)).not.toContain('vault-jwt-secret-777');
      expect(JSON.stringify(sentHeaders)).not.toContain(signedJwt);
    } finally {
      await app.close();
    }
  });

  test('E2E-T3-06: F-03 + F-22 — simultaneous latency regression alert and breaking drift banner + SLA fail', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        const delay = step < 4 ? 15 : 220;
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          if (step < 4) {
            res.end(JSON.stringify({ id: step, price: 100 }));
          } else {
            res.end(JSON.stringify({ id: step }));
          }
        }, delay);
      }
    });
    try {
      const { page, baseUrl } = app;
      await prepareCleanTab(page);
      await page.fill('#reqUrl', `${baseUrl}/dual-alert`);
      await addAssertionRow(page, { source: 'timeMs', operator: '<=', target: '150' });

      for (step = 1; step <= 3; step += 1) {
        await page.click('#btnSend');
        await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      }

      step = 4;
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      await expect(page.locator('#responseMeta svg polyline')).toBeVisible();
      await expectResponseMetaRegression(page);
      await expect(getDriftBanner(page)).toBeVisible({ timeout: 5000 });

      await page.click('button[data-res-tab="tests"]');
      const timeItem = page.locator('#responseTestsList .test-result-item').filter({ hasText: 'timeMs' }).first();
      await expect(timeItem).toContainText(/FAIL|✕|Falhou/i);
    } finally {
      await app.close();
    }
  });
});
