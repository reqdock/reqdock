'use strict';

const { test, expect } = require('@playwright/test');
const {
  launchApp,
  getDriftBanner,
  openImportModalAndConfirmText
} = require('./helpers/v12-harness');

test.describe('F-03 — Contract Drift Radar (E2E)', () => {
  test('E2E-T1-F03-01: silent baseline capture on first 2xx JSON response', async () => {
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 1, profile: { name: 'Ana', age: 30 } }));
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/users/1`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expect(page.locator('#responseBodyPre')).toContainText('Ana');
      await expect(getDriftBanner(page)).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F03-02: breaking drift (field_removed, type_changed, became_nullable) displays banner above #responseBodyPre', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (step === 1) {
          res.end(JSON.stringify({ id: 1, profile: { name: 'Ana', age: 30 } }));
        } else {
          res.end(JSON.stringify({ id: 'one', profile: { name: null } }));
        }
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/users/1`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      step = 2;
      await page.click('#btnSend');
      await expect(page.locator('#responseBodyPre')).toContainText('one', { timeout: 10000 });

      const banner = getDriftBanner(page);
      await expect(banner).toBeVisible({ timeout: 5000 });
      await expect(banner).toContainText(/Contrato|Drift|quebra/i);
      await expect(banner.getByRole('button', { name: /Ver Detalhes/i })).toBeVisible();
      await expect(banner.getByRole('button', { name: /Aceitar Novo Formato/i })).toBeVisible();
      await expect(banner.getByRole('button', { name: /Enviar p\/ Bug Report/i })).toBeVisible();

      const bannerBox = await banner.boundingBox();
      const bodyBox = await page.locator('#responseBodyPre').boundingBox();
      expect(bannerBox).toBeTruthy();
      expect(bodyBox).toBeTruthy();
      expect(bannerBox.y).toBeLessThan(bodyBox.y);
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F03-03: EXPLICIT OVERRIDE — info (field_added) MUST show banner above #responseBodyPre by default', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (step === 1) {
          res.end(JSON.stringify({ id: 1, name: 'Ana' }));
        } else {
          res.end(JSON.stringify({ id: 1, name: 'Ana', tier: 'gold' }));
        }
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/users/info`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      step = 2;
      await page.click('#btnSend');
      await expect(page.locator('#responseBodyPre')).toContainText('gold', { timeout: 10000 });

      const banner = getDriftBanner(page);
      await expect(banner).toBeVisible({ timeout: 5000 });
      await expect(banner).toContainText(/adiç|field_added|Contrato/i);
      await expect(banner.getByRole('button', { name: /Ver Detalhes/i })).toBeVisible();
      await expect(banner.getByRole('button', { name: /Aceitar Novo Formato/i })).toBeVisible();
      await expect(banner.getByRole('button', { name: /Enviar p\/ Bug Report/i })).toBeVisible();

      const bannerBox = await banner.boundingBox();
      const bodyBox = await page.locator('#responseBodyPre').boundingBox();
      expect(bannerBox.y).toBeLessThan(bodyBox.y);
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F03-04: Ver Detalhes modal lists affected paths, kinds, and expected vs actual', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (step === 1) {
          res.end(JSON.stringify({ id: 1, profile: { name: 'Ana', age: 30 } }));
        } else {
          res.end(JSON.stringify({ id: 'one', profile: { name: null } }));
        }
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/users/details`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      step = 2;
      await page.click('#btnSend');
      const banner = getDriftBanner(page);
      await expect(banner).toBeVisible({ timeout: 5000 });

      await banner.getByRole('button', { name: /Ver Detalhes/i }).click();
      const modal = page.locator('.modal-backdrop:not(.hidden) .modal, .ui-dialog[role="alertdialog"], .ui-dialog[role="dialog"]').filter({
        hasText: /\$\.id|\$\.profile/i
      }).first();
      await expect(modal).toBeVisible({ timeout: 5000 });
      await expect(modal).toContainText('$.id');
      await expect(modal).toContainText('$.profile.age');
      await expect(modal).toContainText('$.profile.name');
      await expect(modal).toContainText(/breaking|quebra/i);
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F03-05: Aceitar Novo Formato updates baseline and clears drift on subsequent identical run', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (step === 1) {
          res.end(JSON.stringify({ id: 1, name: 'Ana' }));
        } else {
          res.end(JSON.stringify({ id: 1, name: 'Ana', tier: 'gold' }));
        }
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/users/accept`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      step = 2;
      await page.click('#btnSend');
      const banner = getDriftBanner(page);
      await expect(banner).toBeVisible({ timeout: 5000 });

      await banner.getByRole('button', { name: /Aceitar Novo Formato/i }).click();
      await expect(banner).toBeHidden({ timeout: 5000 });

      await page.click('#btnSend');
      await expect(page.locator('#responseBodyPre')).toContainText('gold', { timeout: 10000 });
      await expect(getDriftBanner(page)).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test('E2E-T1-F03-06: learnedSchemaIr persists across .reqdock export and import into a new tab', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (step === 1) {
          res.end(JSON.stringify({ id: 1, status: 'ACTIVE', amount: 42 }));
        } else {
          res.end(JSON.stringify({ id: 1, status: 'ACTIVE' }));
        }
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/persist-ir`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      await page.click('#btnOpenCodeModal');
      await expect(page.locator('#codeModal')).toBeVisible();
      await page.selectOption('#codegenLangSelect', 'ovo');
      const ovoJson = await page.locator('#codegenOutputPre').innerText();
      await page.click('#btnCloseCodeModal');

      const exportedDoc = JSON.parse(ovoJson);
      expect(exportedDoc.request?.learnedSchemaIr || exportedDoc.learnedSchemaIr).toBeTruthy();

      step = 2;
      await page.click('#btnNewTab');
      await openImportModalAndConfirmText(page, ovoJson);
      await expect(page.locator('#reqUrl')).toHaveValue(`${baseUrl}/persist-ir`, { timeout: 5000 });

      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      const banner = getDriftBanner(page);
      await expect(banner).toBeVisible({ timeout: 5000 });
      await expect(banner).toContainText(/quebra|Contrato/i);
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F03-01: integer <-> number compatibility vs breaking type_changed', async () => {
    let countValue = 10.5;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ count: countValue }));
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/num-compat`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      // expected number (10.5) -> integer (10) MUST be compatible (0 drift banners)
      countValue = 10;
      await page.click('#btnSend');
      await expect(page.locator('#responseBodyPre')).toContainText('10', { timeout: 10000 });
      await expect(getDriftBanner(page)).toHaveCount(0);

      // expected number -> "ten" string MUST report breaking type_changed
      countValue = 'ten';
      await page.click('#btnSend');
      await expect(page.locator('#responseBodyPre')).toContainText('ten', { timeout: 10000 });
      const bannerAfterString = getDriftBanner(page);
      await expect(bannerAfterString).toBeVisible({ timeout: 5000 });
      await expect(bannerAfterString).toContainText(/quebra|Contrato/i);
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F03-02: non-2xx (500) and non-JSON (text/plain) responses do not overwrite baseline or show drift', async () => {
    let mode = 'baseline';
    const app = await launchApp({
      handler: (req, res) => {
        if (mode === 'baseline') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 1, title: 'ok' }));
        } else if (mode === '500') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'server down' }));
        } else if (mode === 'text') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('plain text response');
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 2, title: 'still-ok' }));
        }
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/guards`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      mode = '500';
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('500', { timeout: 10000 });
      await expect(getDriftBanner(page)).toHaveCount(0);

      mode = 'text';
      await page.click('#btnSend');
      await expect(page.locator('#responseBodyPre')).toContainText('plain text response', { timeout: 10000 });
      await expect(getDriftBanner(page)).toHaveCount(0);

      mode = 'same-schema';
      await page.click('#btnSend');
      await expect(page.locator('#responseBodyPre')).toContainText('still-ok', { timeout: 10000 });
      await expect(getDriftBanner(page)).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F03-03: > 2 MB payload and depth > 16 nested JSON guards keep UI responsive without crashing', async () => {
    let mode = 'baseline';
    const buildDeep = (depth, leafVal = 1) => {
      let obj = { leaf: leafVal };
      for (let i = 0; i < depth; i += 1) {
        obj = { nested: obj };
      }
      return obj;
    };

    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (mode === 'baseline') {
          res.end(JSON.stringify(buildDeep(18, 1)));
        } else if (mode === 'deep-changed') {
          res.end(JSON.stringify(buildDeep(18, 'mutated-beyond-16')));
        } else {
          const bigPad = 'X'.repeat(2200 * 1024);
          res.end(JSON.stringify({ bigPad }));
        }
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/heavy-guard`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 15000 });

      mode = 'deep-changed';
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 15000 });
      await expect(getDriftBanner(page)).toHaveCount(0);
      await expect(page.locator('#reqUrl')).toBeVisible();

      mode = 'over-2mb';
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 20000 });
      await expect(getDriftBanner(page)).toHaveCount(0);
      await expect(page.locator('#reqUrl')).toBeVisible();
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F03-04: heterogeneous arrays and became_nullable drift detection', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (step === 1) {
          res.end(JSON.stringify({
            items: [{ id: 1, label: 'a' }, { id: 2, label: 'b' }],
            owner: { email: 'a@b.com' }
          }));
        } else {
          res.end(JSON.stringify({
            items: [{ id: 1, label: 'a' }, { id: 2, label: null }],
            owner: null
          }));
        }
      }
    });
    try {
      const { page, baseUrl } = app;
      await page.fill('#reqUrl', `${baseUrl}/arrays-null`);
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      step = 2;
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });

      const banner = getDriftBanner(page);
      await expect(banner).toBeVisible({ timeout: 5000 });
      await banner.getByRole('button', { name: /Ver Detalhes/i }).click();
      const modal = page.locator('.modal-backdrop:not(.hidden) .modal, .ui-dialog[role="alertdialog"], .ui-dialog[role="dialog"]').filter({
        hasText: /\$\.owner|\$\.items/i
      }).first();
      await expect(modal).toBeVisible({ timeout: 5000 });
      await expect(modal).toContainText(/nullable|null/i);
    } finally {
      await app.close();
    }
  });

  test('E2E-T2-F03-05: legacy v1.1 .reqdock import without learnedSchemaIr learns baseline and detects subsequent drift', async () => {
    let step = 1;
    const app = await launchApp({
      handler: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (step === 1) {
          res.end(JSON.stringify({ version: '1.1', active: true }));
        } else {
          res.end(JSON.stringify({ version: '1.1' }));
        }
      }
    });
    try {
      const { page, baseUrl } = app;
      const legacyOvo = JSON.stringify({
        format: 'reqdock/v1',
        type: 'request',
        exportedAt: '2026-01-01T00:00:00.000Z',
        request: {
          name: 'Legacy v1.1 Request',
          method: 'GET',
          url: `${baseUrl}/legacy`,
          headers: [],
          params: [],
          auth: { type: 'none' },
          body: { mode: 'none' },
          assertions: [],
          captures: []
        }
      });

      await openImportModalAndConfirmText(page, legacyOvo);
      await expect(page.locator('#reqUrl')).toHaveValue(`${baseUrl}/legacy`, { timeout: 5000 });

      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expect(getDriftBanner(page)).toHaveCount(0);

      step = 2;
      await page.click('#btnSend');
      await expect(page.locator('#responseMeta')).toContainText('200', { timeout: 10000 });
      await expect(getDriftBanner(page)).toBeVisible({ timeout: 5000 });
    } finally {
      await app.close();
    }
  });
});
