'use strict';

const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const {
  launchApp,
  prepareCleanTab,
  pasteIntoReqUrl,
  dragAndDropFile,
  addAssertionRow,
  addHeaderRow,
  addProfileVariable,
  unlockVaultAndSetSecret,
  getVisibleBugReportModal,
  getBugReportNotesInput,
  getDriftBanner,
  expectResponseMetaRegression,
  captureDownloadText,
  readOsClipboard,
  openImportModalAndConfirmText,
  openJwtStudioEditMode,
  setJwtKeyInput,
  signAndApplyJwt,
  verifyHtmlFileNoXss
} = require('./helpers/v12-harness');

test.describe('v1.2 Tier 4 — Real-World End-to-End Scenarios (E2E)', () => {
  test.describe.configure({ mode: 'serial' });

  test('E2E-T4-01: Full QA Incident Discovery -> Triage -> Reproduction across all 5 v1.2 features', async () => {
    test.setTimeout(90000);
    let callNum = 0;
    const app = await launchApp({
      handler: (req, res) => {
        callNum += 1;
        const isRegression = callNum >= 4;
        const delay = isRegression ? 250 : 15;
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          if (!isRegression) {
            res.end(JSON.stringify({ orderId: 10 + callNum, status: 'PAID', total: 99.9 }));
          } else {
            res.end(JSON.stringify({
              orderId: 10 + callNum,
              status: 'PAID',
              warning: 'slow',
              leakedKey: 'qa-signing-key-value',
              cpf: '111.222.333-44',
              xss: '<script>window.__xss=1</script>'
            }));
          }
        }, delay);
      }
    });
    try {
      const { page, electronApp, baseUrl, tmpDir } = app;
      await prepareCleanTab(page);

      // 1. Paste Chrome fetch into #reqUrl
      await pasteIntoReqUrl(
        page,
        `fetch("${baseUrl}/api/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{\\"cart\\":1}" })`
      );
      await expect(page.locator('#reqMethod')).toHaveValue('POST');

      // 2. Unlock Vault, store signing_key, forge HS256 JWT with +1h exp & verify
      await unlockVaultAndSetSecret(page, {
        password: 'qa-master-password',
        key: 'signing_key',
        value: 'qa-signing-key-value'
      });
      await addProfileVariable(page, { key: 'checkout_secret', value: 'qa-signing-key-value', secret: true });

      const box = await openJwtStudioEditMode(page);
      await box.locator('textarea').nth(1).fill(JSON.stringify({ sub: 'qa-lead', scope: 'checkout' }));
      await box.getByRole('button', { name: /\+1h exp/i }).click();
      await box.locator('select').first().selectOption('HS256');
      await setJwtKeyInput(box, '{{vault.signing_key}}');
      await signAndApplyJwt(page);
      await box.getByRole('button', { name: /Verificar Assinatura/i }).click();
      await expect(box).toContainText(/Assinatura Válida/i, { timeout: 5000 });

      // 3. Add + SLA Budget
      await page.click('button[data-req-tab="tests"]');
      await page.locator('#req-tab-tests').getByRole('button', { name: /\+ SLA Budget/i }).click();

      // 4. Send 3 fast baseline requests
      for (let i = 0; i < 3; i += 1) {
        await page.click('#btnSend');
        await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      }
      await expect(page.locator('#responseMeta svg polyline')).toBeVisible();
      await expect(getDriftBanner(page)).toHaveCount(0);

      // 5. 4th call regresses (250ms, breaking field_removed $.total, field_added $.warning, CPF, XSS, secret)
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expectResponseMetaRegression(page);

      const banner = getDriftBanner(page);
      await expect(banner).toBeVisible({ timeout: 5000 });
      await banner.getByRole('button', { name: /Ver Detalhes/i }).click();
      const detailsModal = page.locator('.modal-backdrop:not(.hidden) .modal, .ui-dialog[role="alertdialog"], .ui-dialog[role="dialog"]').filter({
        hasText: /\$\.total/i
      }).first();
      await expect(detailsModal).toBeVisible({ timeout: 5000 });
      await detailsModal.locator('.modal-header button, button:has-text("✕"), button:has-text("Fechar")').first().click();

      // 6. Send to Bug Report, enable PII mask, add XSS notes, download HTML & .reqdock
      await banner.getByRole('button', { name: /Enviar p\/ Bug Report/i }).click();
      const bugModal = getVisibleBugReportModal(page);
      await expect(bugModal).toBeVisible({ timeout: 5000 });
      await bugModal.getByLabel(/Mascarar PII/i).check();
      const notesInput = await getBugReportNotesInput(bugModal);
      await notesInput.fill('Regression triage <img src=x onerror=alert(9)>');

      const { filePath: htmlPath, text: htmlText } = await captureDownloadText(page, tmpDir, () =>
        bugModal.getByRole('button', { name: /Baixar HTML Offline/i }).click()
      );
      expect(htmlText).not.toContain('111.222.333-44');
      expect(htmlText).toContain('***.***.***-**');
      expect(htmlText).not.toContain('qa-signing-key-value');
      expect(htmlText).toContain('[REDACTED_SECRET]');
      expect(htmlText).toContain('&lt;img');

      const { dialogs, xssGlobal } = await verifyHtmlFileNoXss(electronApp, htmlPath);
      expect(dialogs).toEqual([]);
      expect(xssGlobal).toBeUndefined();

      const { text: ovoText } = await captureDownloadText(page, tmpDir, () =>
        bugModal.getByRole('button', { name: /Baixar \.reqdock Reproduzível/i }).click()
      );

      // 7. Drag-and-drop .reqdock repro-pack onto fresh tab and re-Send
      await bugModal.locator('.modal-header button, button:has-text("✕"), button:has-text("Fechar")').first().click();
      await page.click('#btnNewTab');
      await dragAndDropFile(page, { name: 'incident.reqdock', content: ovoText, mimeType: 'application/json' });
      await expect(
        page.locator('#uiToastContainer .ui-toast')
          .filter({ hasText: 'Pacote de bug carregado — clique em Send para reexecutar' })
          .first()
      ).toBeVisible({ timeout: 10000 });
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
    } finally {
      await app.close();
    }
  });

  test('E2E-T4-02: Team .http Collection Onboarding & Safe CI/CD Handoff', async () => {
    test.setTimeout(60000);
    let itemsCall = 0;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (req.url === '/items') {
          itemsCall += 1;
          if (itemsCall === 1) {
            res.end(JSON.stringify({ items: [{ id: 1 }] }));
          } else {
            res.end(JSON.stringify({ items: [{ id: 1 }], nextCursor: 'abc' }));
          }
          return;
        }
        res.end(JSON.stringify({ ok: true }));
      }
    });
    try {
      const { page, baseUrl, tmpDir } = app;
      await addProfileVariable(page, { key: 'team_secret', value: 'ci-secret-xyz', secret: true });

      const dotHttp = [
        `@baseUrl = ${baseUrl}`,
        '',
        '### Auth Ping',
        'POST {{baseUrl}}/auth',
        'Authorization: Bearer {{team_secret}}',
        '',
        '### List Items',
        'GET {{baseUrl}}/items',
        'X-API-Key: raw-ci-key',
        '',
        '### Item Detail',
        'GET {{baseUrl}}/items/1'
      ].join('\n');

      await dragAndDropFile(page, { name: 'team-onboarding.http', content: dotHttp, mimeType: 'text/plain' });
      await expect(page.locator('#collectionsList')).toContainText('List Items', { timeout: 5000 });
      await expect(page.locator('#collectionsList')).toContainText('Auth Ping');
      await expect(page.locator('#collectionsList')).toContainText('Item Detail');

      // Run /items twice: 1st learn -> 2nd info banner shown by default -> accept -> 3rd clean
      await page.locator('#collectionsList').getByText('List Items').first().click();
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expect(getDriftBanner(page)).toHaveCount(0);

      await page.click('#btnSend');
      const banner = getDriftBanner(page);
      await expect(banner).toBeVisible({ timeout: 5000 });
      await banner.getByRole('button', { name: /Aceitar Novo Formato/i }).click();
      await expect(banner).toBeHidden({ timeout: 5000 });

      await page.click('#btnSend');
      await expect(page.locator('#responseBodyPre')).toContainText('nextCursor', { timeout: 10000 });
      await expect(getDriftBanner(page)).toHaveCount(0);

      // Export Collection to .http and .reqdock from sidebar ⋯ menu
      const col = page.locator('.collection-group[data-col-id]')
        .filter({ hasText: 'List Items' })
        .filter({ has: page.locator('button[aria-label^="Mais ações"]') })
        .first();
      await col.locator('button[aria-label^="Mais ações"]').click();
      const { text: exportedHttp } = await captureDownloadText(page, tmpDir, () =>
        col.locator('.cdo-menu-popover:not(.hidden)').getByRole('button', { name: /\.http/i }).click()
      );
      expect(exportedHttp).toContain('### List Items');
      expect(exportedHttp).toContain('[REDACTED]');
      expect(exportedHttp).not.toContain('ci-secret-xyz');
      expect(exportedHttp).not.toContain('raw-ci-key');

      await col.locator('button[aria-label^="Mais ações"]').click();
      const { text: exportedOvo } = await captureDownloadText(page, tmpDir, () =>
        col.locator('.cdo-menu-popover:not(.hidden)').getByRole('button', { name: /Exportar \.reqdock/i }).click()
      );
      expect(exportedOvo).not.toContain('ci-secret-xyz');
      const ovoDoc = JSON.parse(exportedOvo);
      const listItem = (ovoDoc.collection?.items || []).find((i) => i.name === 'List Items');
      expect(listItem?.learnedSchemaIr).toBeTruthy();
    } finally {
      await app.close();
    }
  });

  test('E2E-T4-03: Asymmetric ES256 Auth Lifecycle & Latency Regression Triage', async () => {
    test.setTimeout(60000);
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });

    let callIdx = 0;
    const app = await launchApp({
      handler: (req, res) => {
        callIdx += 1;
        const auth = req.headers.authorization || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
        const parts = token.split('.');
        if (parts.length !== 3 || !parts[2]) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'missing or malformed es256' }));
          return;
        }
        const [h, p, s] = parts;
        const sigBuf = Buffer.from(
          s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4),
          'base64'
        );
        const ok = sigBuf.length === 64 && crypto.verify(
          'sha256',
          Buffer.from(`${h}.${p}`),
          { key: publicKey, dsaEncoding: 'ieee-p1363' },
          sigBuf
        );
        if (!ok) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid es256' }));
          return;
        }
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ callIdx, verified: true }));
        }, callIdx >= 4 ? 230 : 10);
      }
    });
    try {
      const { page, electronApp, baseUrl, tmpDir } = app;
      await prepareCleanTab(page);
      await page.fill('#reqUrl', `${baseUrl}/es256-sla`);
      await addHeaderRow(page, { key: 'X-API-Key', value: 'es256-gateway-secret-456' });

      const box = await openJwtStudioEditMode(page);
      await box.locator('textarea').nth(1).fill(JSON.stringify({ sub: 'svc-gateway' }));
      await box.getByRole('button', { name: /iat\s*=\s*agora/i }).click();
      await box.getByRole('button', { name: /\+1h exp/i }).click();
      await box.locator('select').first().selectOption('ES256');
      await setJwtKeyInput(box, privateKey);
      const signedJwt = await signAndApplyJwt(page);
      expect(signedJwt.split('.')).toHaveLength(3);

      await setJwtKeyInput(box, publicKey);
      await box.getByRole('button', { name: /Verificar Assinatura/i }).click();
      await expect(box).toContainText(/Assinatura Válida/i, { timeout: 5000 });

      await addAssertionRow(page, { source: 'timings.ttfbMs', operator: '<=', target: '100' });

      for (let i = 0; i < 3; i += 1) {
        await page.click('#btnSend');
        await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      }
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expectResponseMetaRegression(page);

      await page.click('button[data-res-tab="tests"]');
      const ttfbItem = page.locator('#responseTestsList .test-result-item').filter({ hasText: 'timings.ttfbMs' }).first();
      await expect(ttfbItem).toContainText(/FAIL|✕|Falhou/i);

      await page.keyboard.press('Control+Shift+B');
      const modal = getVisibleBugReportModal(page);
      await expect(modal).toBeVisible({ timeout: 5000 });
      await modal.getByRole('button', { name: /Copiar Markdown/i }).click();
      await expect.poll(() => readOsClipboard(electronApp), { timeout: 5000 }).toContain('timings.ttfbMs');
      const md = await readOsClipboard(electronApp);
      expect(md).toContain('timings.ttfbMs');
      expect(md).toContain('[REDACTED]');
      expect(md).not.toContain('es256-gateway-secret-456');
      expect(md).not.toContain(signedJwt);

      const { text: ovoText } = await captureDownloadText(page, tmpDir, () =>
        modal.getByRole('button', { name: /Baixar \.reqdock Reproduzível/i }).click()
      );
      const ovoDoc = JSON.parse(ovoText);
      expect(ovoDoc.type).toBe('repro-pack');
      expect(ovoDoc.request?.auth?.type).toBe('bearer');
      expect(ovoDoc.request?.auth?.token).toBe('[REDACTED]');
      expect(ovoText).not.toContain('es256-gateway-secret-456');
      expect(ovoText).not.toContain(signedJwt);
    } finally {
      await app.close();
    }
  });

  test('E2E-T4-04: Microservice Breaking Contract Audit & SLA Gate', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (step === 1) {
          res.end(JSON.stringify({ service: 'billing', amount: 150, metadata: { region: 'sa' } }));
        } else {
          res.end(JSON.stringify({ service: 'billing', amount: '150.00', metadata: null }));
        }
      }
    });
    try {
      const { page, electronApp, baseUrl } = app;
      await prepareCleanTab(page);
      await pasteIntoReqUrl(
        page,
        `Invoke-RestMethod -Uri "${baseUrl}/billing/audit" -Method POST -Body '{"account":7}' -ContentType "application/json"`
      );
      await expect(page.locator('#reqMethod')).toHaveValue('POST');

      await addAssertionRow(page, { source: 'sizeBytes', operator: '<=', target: '500' });
      await addAssertionRow(page, { source: 'timings.ttfbMs', operator: '<=', target: '1000' });

      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expect(getDriftBanner(page)).toHaveCount(0);

      step = 2;
      await page.click('#btnSend');
      const banner = getDriftBanner(page);
      await expect(banner).toBeVisible({ timeout: 5000 });

      await page.click('button[data-res-tab="tests"]');
      const resItems = page.locator('#responseTestsList .test-result-item');
      await expect(resItems.filter({ hasText: 'sizeBytes' }).first()).toContainText(/PASS|✓|Passou/i);
      await expect(resItems.filter({ hasText: 'timings.ttfbMs' }).first()).toContainText(/PASS|✓|Passou/i);

      await page.click('button[data-res-tab="body"]');
      await banner.getByRole('button', { name: /Ver Detalhes/i }).click();
      const detailsModal = page.locator('.modal-backdrop:not(.hidden) .modal, .ui-dialog[role="alertdialog"], .ui-dialog[role="dialog"]').filter({
        hasText: /\$\.amount|\$\.metadata/i
      }).first();
      await expect(detailsModal).toBeVisible({ timeout: 5000 });
      await expect(detailsModal).toContainText('$.amount');
      await expect(detailsModal).toContainText('$.metadata');
      await detailsModal.locator('.modal-header button, button:has-text("✕"), button:has-text("Fechar")').first().click();

      await banner.getByRole('button', { name: /Enviar p\/ Bug Report/i }).click();
      const bugModal = getVisibleBugReportModal(page);
      const notesInput = await getBugReportNotesInput(bugModal);
      await notesInput.fill('Audit detected type_changed & became_nullable');
      await bugModal.getByRole('button', { name: /Copiar Markdown/i }).click();
      await expect.poll(() => readOsClipboard(electronApp), { timeout: 5000 }).toContain('Audit detected type_changed & became_nullable');
      const md = await readOsClipboard(electronApp);
      expect(md).toContain('Audit detected type_changed & became_nullable');
      expect(md).toContain('150.00');
    } finally {
      await app.close();
    }
  });

  test('E2E-T4-05: Legacy v1.1 .reqdock Migration & Mixed-Format Roundtrip', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (step === 1) {
          res.end(JSON.stringify({ id: 10, currency: 'USD' }));
        } else if (step === 2) {
          res.end(JSON.stringify({ id: 10, currency: 'USD', fxRate: 5.1 }));
        } else {
          res.end(JSON.stringify({ id: 10 }));
        }
      }
    });
    try {
      const { page, baseUrl, tmpDir } = app;
      const legacyCol = JSON.stringify({
        format: 'reqdock/v1',
        type: 'collection',
        exportedAt: '2025-12-01T00:00:00.000Z',
        collection: {
          name: 'LegacyMigrationCol',
          variables: [{ key: 'legacyBase', value: baseUrl, enabled: true }],
          items: [
            {
              name: 'Legacy Quote',
              method: 'GET',
              url: '{{legacyBase}}/quote',
              headers: [],
              params: [],
              auth: { type: 'none' },
              body: { mode: 'none' }
            }
          ]
        }
      });

      await openImportModalAndConfirmText(page, legacyCol);
      await expect(page.locator('#collectionsList')).toContainText('Legacy Quote', { timeout: 5000 });
      await page.locator('#collectionsList').getByText('Legacy Quote').first().click();

      // 1st run: silent learn
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expect(getDriftBanner(page)).toHaveCount(0);

      // 2nd run: field_added -> info banner shown by default -> accept
      step = 2;
      await page.click('#btnSend');
      const banner = getDriftBanner(page);
      await expect(banner).toBeVisible({ timeout: 5000 });
      await banner.getByRole('button', { name: /Aceitar Novo Formato/i }).click();

      // Export Collection to .http and .reqdock
      const col = page.locator('.collection-group[data-col-id]')
        .filter({ hasText: 'LegacyMigrationCol' })
        .filter({ has: page.locator('button[aria-label^="Mais ações"]') })
        .first();
      await col.locator('button[aria-label^="Mais ações"]').click();
      const { text: httpText } = await captureDownloadText(page, tmpDir, () =>
        col.locator('.cdo-menu-popover:not(.hidden)').getByRole('button', { name: /\.http/i }).click()
      );
      expect(httpText).toContain('### Legacy Quote');

      await col.locator('button[aria-label^="Mais ações"]').click();
      const { text: ovoText } = await captureDownloadText(page, tmpDir, () =>
        col.locator('.cdo-menu-popover:not(.hidden)').getByRole('button', { name: /Exportar \.reqdock/i }).click()
      );
      const parsedOvo = JSON.parse(ovoText);
      expect(parsedOvo.collection.items[0].learnedSchemaIr).toBeTruthy();

      // Re-import single request .reqdock and detect breaking field_removed on step 3
      const singleReqOvo = JSON.stringify({
        format: 'reqdock/v1',
        type: 'request',
        request: parsedOvo.collection.items[0]
      });
      step = 3;
      await page.click('#btnNewTab');
      await openImportModalAndConfirmText(page, singleReqOvo);
      await page.fill('#reqUrl', `${baseUrl}/quote`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expect(getDriftBanner(page)).toBeVisible({ timeout: 5000 });
    } finally {
      await app.close();
    }
  });
});
