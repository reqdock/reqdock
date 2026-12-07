'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCliRunner } = require('../../main/cli-runner');
const { createEnvWatcher } = require('../../main/services/env-watcher');
const { handleEvalGeneratorJs } = require('../../main/ipc/scripts');

describe('Wave 2 integration (CARD-05, CARD-06, CARD-07)', () => {
  it('CARD-07: evaluates custom JS generator in isolated vm sandbox with seed', () => {
    const res = handleEvalGeneratorJs({
      code: '(rng, args) => `${args[0] || "ID"}-${Math.floor(rng() * 1000)}`',
      args: ['PED'],
      seed: 123,
      count: 3
    });
    assert.equal(res.ok, true);
    assert.equal(res.samples.length, 3);
    assert.match(res.samples[0], /^PED-\d+$/);

    const blocked = handleEvalGeneratorJs({ code: '() => process.env.PATH' });
    assert.equal(blocked.ok, false);
  });

  it('CARD-05: env-watcher reads and reloads .env changes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-env-'));
    const envPath = path.join(tmpDir, '.env');
    fs.writeFileSync(envPath, 'TOKEN=abc1\n');
    const events = [];
    const watcher = createEnvWatcher({ broadcast: (ch, p) => events.push({ ch, p }) });
    try {
      const init = watcher.watchProfile('p1', [envPath]);
      assert.equal(init.ok, true);
      assert.equal(init.vars.TOKEN, 'abc1');
      // O fs.watch do macOS demora a armar e a avisar: regrava e espera até 5 s.
      let changed;
      for (let i = 0; i < 20 && !changed; i++) {
        fs.writeFileSync(envPath, 'TOKEN=abc2\n');
        await new Promise((r) => setTimeout(r, 250));
        changed = events.find((e) => e.ch === 'pm:envfile:changed' && e.p.vars.TOKEN === 'abc2');
      }
      assert.ok(changed);
      assert.equal(changed.p.vars.TOKEN, 'abc2');
    } finally {
      watcher.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('CARD-06: CLI runner applies folderAuth, folderHeaders, folderAssertions, and folderScripts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-cli-fold-'));
    let seenHeaders = null;
    const server = http.createServer((req, res) => {
      seenHeaders = req.headers;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();

    const colFile = path.join(tmpDir, 'col.reqdock');
    fs.writeFileSync(colFile, JSON.stringify({
      type: 'collection',
      collection: {
        name: 'InheritedCol',
        folderAuth: { Pix: { type: 'bearer', token: 'folder-secret-tok' } },
        folderHeaders: { Pix: [{ key: 'X-Tenant', value: 'br-01', enabled: true }] },
        folderAssertions: { Pix: [{ enabled: true, source: 'json.ok', operator: '==', target: 'true' }] },
        folderScripts: { Pix: { preRequestScript: 'pm.environment.set("dyn_tag", "from-folder");' } },
        items: [
          {
            id: 'r1',
            name: 'Pay',
            folder: 'Pix',
            method: 'GET',
            url: `http://127.0.0.1:${port}/pay?tag={{dyn_tag}}`,
            auth: { type: 'inherit' }
          }
        ]
      }
    }));

    try {
      const runner = createCliRunner({ dataDir: path.join(tmpDir, 'd') });
      const results = await runner.runFile(colFile);
      assert.equal(results.length, 1);
      assert.equal(results[0].ok, true);
      assert.equal(seenHeaders.authorization, 'Bearer folder-secret-tok');
      assert.equal(seenHeaders['x-tenant'], 'br-01');
      assert.ok(results[0].url.includes('tag=from-folder'));
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
