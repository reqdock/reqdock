'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createCliRunner, toJunit } = (() => {
  const mod = require('../../main/cli-runner');
  return { createCliRunner: mod.createCliRunner, toJunit: mod.toJUnit };
})();

describe('cli-runner scenarios integration (F-13)', () => {
  it('executes 3 scenarios in a single .reqdock request and emits 3 distinct <testcase> entries in JUnit XML', async () => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const payload = JSON.parse(body || '{}');
        if (payload.amount === 150) {
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'APPROVED' }));
        } else if (payload.amount === 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'BAD_REQUEST' }));
        } else {
          res.writeHead(422, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'UNPROCESSABLE' }));
        }
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-cli-scn-'));

    try {
      const colDir = path.join(tmpDir, 'col');
      fs.mkdirSync(colDir, { recursive: true });
      fs.writeFileSync(path.join(colDir, 'collection.reqdock'), JSON.stringify({
        format: 'reqdock/v1',
        type: 'collection',
        name: 'ScenariosSuite',
        variables: []
      }));
      fs.writeFileSync(path.join(colDir, 'pix.reqdock'), JSON.stringify({
        format: 'reqdock/v1',
        type: 'request',
        request: {
          name: 'Criar Pix',
          method: 'POST',
          url: `http://127.0.0.1:${port}/pix`,
          headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
          body: { mode: 'json', raw: '{"amount":{{amount}}}' },
          assertions: [],
          scenarios: [
            {
              id: 's1',
              name: 'Caminho Feliz',
              enabled: true,
              overrides: { amount: '150' },
              expectedStatus: 201,
              extraAssertions: [{ source: 'json.status', operator: '==', target: 'APPROVED', enabled: true }]
            },
            {
              id: 's2',
              name: 'Valor Zero',
              enabled: true,
              overrides: { amount: '0' },
              expectedStatus: 400,
              extraAssertions: []
            },
            {
              id: 's3',
              name: 'Valor Negativo',
              enabled: true,
              overrides: { amount: '-10' },
              expectedStatus: 422,
              extraAssertions: []
            }
          ]
        }
      }));

      const runner = createCliRunner({ dataDir: tmpDir });
      const loaded = runner.loadRequests(colDir);
      const results = await runner.runRequests(loaded.requests);
      assert.equal(results.length, 3);
      assert.ok(results.every((r) => r.ok));

      const xml = toJunit(results, 'ScenariosSuite');
      const matches = xml.match(/<testcase\b/g) || [];
      assert.equal(matches.length, 3);
      assert.ok(xml.includes('Criar Pix › Caminho Feliz'));
      assert.ok(xml.includes('Criar Pix › Valor Zero'));
      assert.ok(xml.includes('Criar Pix › Valor Negativo'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
