'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv, toCsv } = require('../../renderer/lib/csv');
const { loadDataRows } = require('../../main/cli-data');
const { toHtml } = require('../../main/cli-report-html');

const CLI = path.join(__dirname, '../../cli.js');

describe('CSV e relatório (FUT-02/04)', () => {
  it('parses quotes, newlines, BOM and ";"', () => {
    assert.deepEqual(parseCsv('\uFEFFa,b\r\n"São Paulo, SP","x ""y""\nz"\r\n\r\n').rows, [{ a: 'São Paulo, SP', b: 'x "y"\nz' }]);
    assert.deepEqual(parseCsv(toCsv(['a', 'b'], [['1', '2;3']])).rows, [{ a: '1', b: '2;3' }]);
    assert.throws(() => parseCsv('a,b\n1,2\n3'), /Linha 3/);
  });

  it('rejects bad data files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovo-data-'));
    const file = (name, content) => { const p = path.join(dir, name); fs.writeFileSync(p, content); return p; };
    assert.throws(() => loadDataRows(file('a.json', '[1,2]')), /objetos/);
    assert.throws(() => loadDataRows(file('b.csv', 'a,b\n')), /sem linhas/);
    assert.throws(() => loadDataRows(file('c.txt', 'x')), /apenas/);
  });

  it('html report escapes, has no script and masks secrets', () => {
    const html = toHtml([{ name: '<img onerror=1><script>', url: 'http://x/?k=s3cr3t', ok: false, assertions: [{ source: 'status', operator: '==', target: '200', actual: '500', passed: false }] }], { secrets: ['s3cr3t'] });
    assert.ok(!html.includes('<script'));
    assert.ok(!html.includes('<img'));
    assert.ok(!html.includes('s3cr3t'));
    assert.match(html, /status == 200/);
  });
});

describe('CLI --data/--folder/--profile/budget (FUT-02/04/15)', () => {
  let server;
  let dir;
  const seen = [];

  before(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        seen.push({ url: req.url, auth: req.headers.authorization });
        const user = body ? JSON.parse(body).user : '';
        setTimeout(() => {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ token: `tok-${user}` }));
        }, req.url.startsWith('/slow') ? 300 : 0);
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovo-cli-'));
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(path.join(dir, 'data', 'profiles.json'), JSON.stringify([{ id: 'p1', name: 'Staging', variables: [{ key: 'base', value: base }] }]));
    const item = (name, folder, extra) => ({ name, folder, method: 'GET', ...extra });
    fs.writeFileSync(path.join(dir, 'col.reqdock'), JSON.stringify({
      type: 'collection',
      collection: {
        name: 'c',
        items: [
          item('Login', 'api/users', { method: 'POST', url: '{{base}}/login', body: { mode: 'json', raw: '{"user":"{{user}}"}' } }),
          item('Me', 'api/users', { url: '{{base}}/me', headers: [{ key: 'Authorization', value: 'Bearer {{@Login.json.token}}' }] }),
          item('Orders', 'api/orders', { url: '{{base}}/orders' })
        ]
      }
    }));
    fs.writeFileSync(path.join(dir, 'slow.reqdock'), JSON.stringify({
      type: 'collection',
      collection: { name: 's', perfBudget: { timeMs: 100 }, items: [item('Slow', '', { url: `${base}/slow` })] }
    }));
    fs.writeFileSync(path.join(dir, 'users.csv'), 'user\nana\nbia\ncaio\n');
  });

  after(() => server.close());

  const run = (args) => new Promise((resolve) => {
    execFile(process.execPath, [CLI, 'run', ...args], { cwd: dir }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });

  it('iterates data rows without leaking chaining; --folder and --profile work', async () => {
    seen.length = 0;
    const res = await run(['col.reqdock', '--profile', 'staging', '--folder', 'api/users', '--data', 'users.csv']);
    assert.equal(res.code, 0, res.stderr);
    const { results } = JSON.parse(res.stdout);
    assert.deepEqual(results.map((r) => r.iteration), [1, 1, 2, 2, 3, 3]);
    assert.deepEqual(seen.filter((s) => s.url === '/me').map((s) => s.auth), ['Bearer tok-ana', 'Bearer tok-bia', 'Bearer tok-caio']);
    assert.ok(!seen.some((s) => s.url === '/orders'));
  });

  it('exits 2 on unknown profile or folder', async () => {
    assert.equal((await run(['col.reqdock', '--profile', 'nope'])).code, 2);
    assert.equal((await run(['col.reqdock', '--folder', 'nada'])).code, 2);
  });

  it('collection budget fails the run', async () => {
    const res = await run(['slow.reqdock']);
    assert.equal(res.code, 1, res.stderr);
    assert.equal(JSON.parse(res.stdout).results[0].assertions[0].passed, false);
  });
});
