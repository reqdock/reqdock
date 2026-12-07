'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAppContext } = require('../../main/bootstrap');
const { createCliRunner } = require('../../main/cli-runner');
const { generateRootCa, generateLeafCert } = require('../../main/services/local-ca');

describe('Wave 3 integration (CARD-10..14)', () => {
  it('CARD-10 & CARD-13: resolves inline $hmacSha256(vault.*) and virtual /etc/hosts + X.509 tlsInfo', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-w3-'));
    const ctx = createAppContext({ dataDir: tmpDir });
    ctx.vault.unlock('master');
    ctx.vault.setSecret('wh_sec', 'my-hmac-key');

    const ca = generateRootCa('Test Root');
    const leaf = generateLeafCert({ hostname: 'api.corp.internal', caKeyPem: ca.keyPem });
    let seenHost = null;
    let seenSig = null;

    const server = https.createServer({ key: leaf.key, cert: leaf.cert }, (req, res) => {
      seenHost = req.headers.host;
      seenSig = req.headers['x-sig'];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();

    try {
      const res = await ctx.httpEngine.executeHttpRequest({
        method: 'POST',
        url: 'https://api.corp.internal/webhook',
        headers: [{ key: 'X-Sig', value: '{{$hmacSha256(vault.wh_sec, request.body)}}', enabled: true }],
        body: { mode: 'json', raw: '{"hello":"world"}' },
        network: {
          ignoreCertErrors: true,
          hostOverrides: [{ host: 'api.corp.internal', targetIp: '127.0.0.1', targetPort: port, enabled: true }]
        }
      });
      assert.equal(res.ok, true);
      assert.equal(res.status, 200);
      assert.equal(seenHost, 'api.corp.internal');
      const expectedSig = crypto.createHmac('sha256', 'my-hmac-key').update('{"hello":"world"}').digest('hex');
      assert.equal(seenSig, expectedSig);
      assert.ok(res.tlsInfo);
      assert.ok(res.tlsInfo.subject.includes('api.corp.internal'));
      assert.ok(typeof res.tlsInfo.daysRemaining === 'number');
    } finally {
      await ctx.serviceManager.stopAll();
      await new Promise((r) => server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('CARD-11: CLI --contract validates response against OpenAPI YAML', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-oa-cli-'));
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 1, name: 'Ana' }));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();

    const specPath = path.join(tmpDir, 'spec.yaml');
    fs.writeFileSync(specPath, `
openapi: 3.0.3
info:
  title: T
  version: 1.0.0
paths:
  /users:
    get:
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
                required: [id, name]
                properties:
                  id:
                    type: integer
                  name:
                    type: string
`);
    const colPath = path.join(tmpDir, 'col.reqdock');
    fs.writeFileSync(colPath, JSON.stringify({
      type: 'collection',
      collection: {
        name: 'OA',
        items: [{ id: 'r1', name: 'List', method: 'GET', url: `http://127.0.0.1:${port}/users` }]
      }
    }));

    try {
      const runner = createCliRunner({ dataDir: path.join(tmpDir, 'd') });
      const res = await runner.runFile(colPath, { contractPath: specPath });
      assert.equal(res[0].ok, true);
      assert.ok(res[0].assertions.some((a) => a.source === '[OpenAPI --contract]' && a.passed));
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('CARD-12: bulkDataFactory exports CSV with unique values and blocks seed on production profile', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-bulk-'));
    const ctx = createAppContext({ dataDir: tmpDir });
    const outCsv = path.join(tmpDir, 'out.csv');
    try {
      const exp = await ctx.bulkDataFactory.exportToFile({
        filePath: outCsv,
        format: 'csv',
        count: 50,
        seed: 2026,
        columns: [
          { name: 'nome', generator: '{{$persona.nome}}' },
          { name: 'cpf', generator: '{{$persona.cpf}}', unique: true }
        ]
      });
      assert.equal(exp.ok, true);
      assert.equal(exp.written, 50);
      const lines = fs.readFileSync(outCsv, 'utf8').trim().split('\n');
      assert.equal(lines.length, 51);

      await assert.rejects(
        () => ctx.bulkDataFactory.seedTable({ profile: { isProduction: true }, tableName: 'users', columns: [{ name: 'a', generator: '1' }] }),
        (err) => err.code === 'SEED_FORBIDDEN_IN_PROD'
      );
    } finally {
      await ctx.serviceManager.stopAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('CARD-14: main-process SSE client receives events from local server', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-sse-'));
    const events = [];
    const ctx = createAppContext({ dataDir: tmpDir, broadcast: (ch, p) => events.push({ ch, p }) });
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: ping\ndata: {"ok":1}\n\n');
      setTimeout(() => res.end(), 50);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();

    try {
      ctx.realtimeClient.connectSse({ url: `http://127.0.0.1:${port}/events` });
      await new Promise((r) => setTimeout(r, 200));
      const msg = events.find((e) => e.ch === 'pm:sse:event' && e.p.type === 'message');
      assert.ok(msg);
      assert.equal(msg.p.event, 'ping');
      assert.equal(msg.p.data, '{"ok":1}');
    } finally {
      await ctx.serviceManager.stopAll();
      await new Promise((r) => server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
