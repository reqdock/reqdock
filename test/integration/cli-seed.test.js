'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCliRunner } = require('../../main/cli-runner');

describe('CARD-01: CLI --seed reproducibility', () => {
  it('generates identical synthetic payloads across runs with the same seed', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-cli-seed-'));
    const received = [];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();

    const colFile = path.join(tmpDir, 'seed.reqdock');
    fs.writeFileSync(colFile, JSON.stringify({
      type: 'collection',
      collection: {
        name: 'SeedTest',
        items: [
          {
            id: 'r1',
            name: 'Create',
            method: 'POST',
            url: `http://127.0.0.1:${port}/users`,
            body: { mode: 'json', raw: '{"cpf":"{{$randomCPF}}","cel":"{{$randomCelular(mask)}}"}' },
            assertions: [{ enabled: true, source: 'status', operator: '==', target: '200' }]
          }
        ]
      }
    }));

    try {
      const rA = createCliRunner({ dataDir: path.join(tmpDir, 'd1'), seed: 20261205 });
      const rB = createCliRunner({ dataDir: path.join(tmpDir, 'd2'), seed: 20261205 });
      await rA.runFile(colFile);
      await rB.runFile(colFile);
      assert.equal(received.length, 2);
      assert.deepEqual(received[0], received[1]);
      assert.equal(rA.seed, 20261205);
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
