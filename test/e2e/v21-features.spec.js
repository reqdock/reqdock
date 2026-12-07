'use strict';

const { test, expect, _electron: electron } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

test('telas pós-v2: WebSocket, SSE, .env, filtro, Bulk e modais', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-v21-'));
  const envFile = path.join(dir, 'app.env');
  const server = http.createServer((req, res) => {
    if (req.url === '/sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: evento-sse\n\n');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ items: [{ id: 7 }], url: req.url }));
  });
  // WebSocket mínimo: faz o handshake e manda um frame de texto.
  const sockets = new Set();
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    const accept = crypto.createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.write(Buffer.concat([Buffer.from([0x81, 6]), Buffer.from('ola-ws')]));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  fs.writeFileSync(envFile, `V21_HOST=127.0.0.1:${port}\n`);

  const env = { ...process.env, REQDOCK_DATA_DIR: path.join(dir, 'data') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.waitForFunction(() => window.CDO?.app?.state?.collections?.length > 0 && window.CDO.bulkDataUi);

    // .env vinculado pelo Profile resolve a variável no envio.
    await page.click('#btnManageProfile');
    await page.fill('#profileEnvFilesInput', envFile);
    await page.click('#btnSaveProfileModal');
    await page.waitForFunction(() => Object.values(window.CDO.app.state.runtimeEnvFileVars || {}).some((v) => v.V21_HOST));
    await page.fill('#reqUrl', 'http://{{V21_HOST}}/do-env');
    await page.click('#btnSend');
    await expect(page.locator('#responseBodyPre')).toContainText('/do-env');

    // Mudança no arquivo chega à tela sem reabrir o Profile.
    fs.writeFileSync(envFile, `V21_HOST=127.0.0.1:${port}
V21_NOVO=sim
`);
    await page.waitForFunction(() => Object.values(window.CDO.app.state.runtimeEnvFileVars).some((v) => v.V21_NOVO === 'sim'));

    await page.fill('#jsonQueryInput', '.items[0].id');
    await expect(page.locator('#responseBodyPre')).toHaveText('7');

    const openFromMenu = (id) => page.evaluate((buttonId) => document.getElementById(buttonId).click(), id);

    await openFromMenu('btnOpenWsModal');
    await page.fill('#wsUrlInput', `ws://127.0.0.1:${port}/ws`);
    await page.check('#wsUseMainEngine');
    await page.click('#btnWsConnect');
    await expect(page.locator('#wsLogPre')).toContainText('ola-ws');
    await page.click('#btnWsDisconnect');
    await page.evaluate(() => document.getElementById('wsModal').classList.add('hidden'));

    await openFromMenu('btnOpenSseModal');
    await page.fill('#sseUrlInput', `http://127.0.0.1:${port}/sse`);
    await page.check('#sseUseMainEngine');
    await page.click('#btnSseStart');
    await expect(page.locator('#sseEventsList')).toContainText('evento-sse');
    await page.click('#btnCloseSseModal');

    await openFromMenu('btnOpenBulkData');
    const csv = path.join(dir, 'massa.csv');
    await page.fill('#bdFilePath', csv);
    await page.click('#btnRunBulkExport');
    await expect(page.locator('#bdStatusOut')).toContainText('"written": 100');
    expect(fs.readFileSync(csv, 'utf8').trim().split('\n')).toHaveLength(101);
    await page.click('#btnCloseBulkModal');

    for (const [button, modal] of [
      ['btnOpenCustomGenerators', 'customGeneratorsModal'],
      ['btnOpenCorsDebugger', 'corsDebuggerModal'],
      ['btnOpenApiSync', 'openapiSyncModal']
    ]) {
      await openFromMenu(button);
      await expect(page.locator(`#${modal}`)).toBeVisible();
      await page.evaluate((id) => document.getElementById(id).classList.add('hidden'), modal);
    }
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    sockets.forEach((s) => s.destroy());
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
