'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const CLI_PATH = path.resolve(__dirname, '../../cli.js');

function runCliAsync(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI_PATH, ...args], { timeout: 15000 }, (error, stdout, stderr) => {
      const code = error && typeof error.code === 'number' ? error.code : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

describe('perf-budget-cli integration', () => {
  let tmpDir;
  let dataDir;
  let server;
  let baseUrl;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-perf-cli-'));
    dataDir = path.join(tmpDir, 'data');

    server = http.createServer((req, res) => {
      if (req.url === '/fast-small') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
        return;
      }
      if (req.url === '/slow') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{"slow":true}');
          }
        }, 120);
        return;
      }
      if (req.url === '/large') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('x'.repeat(2048));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeOvoRequest(filename, reqObj) {
    const filePath = path.join(tmpDir, filename);
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        format: 'reqdock/v1',
        type: 'request',
        request: reqObj
      }),
      'utf8'
    );
    return filePath;
  }

  it('exits 0 when timeMs, sizeBytes, and timings.ttfbMs budgets pass', async () => {
    const file = writeOvoRequest('pass.reqdock', {
      name: 'FastSmall',
      method: 'GET',
      url: `${baseUrl}/fast-small`,
      assertions: [
        { source: 'status', operator: '==', target: '200', enabled: true },
        { source: 'timeMs', operator: '<=', target: '5000', enabled: true },
        { source: 'sizeBytes', operator: '<=', target: '1024', enabled: true },
        { source: 'timings.ttfbMs', operator: '>=', target: '0', enabled: true }
      ]
    });

    const { code, stdout } = await runCliAsync(['run', file, '--data-dir', dataDir, '--report', 'json']);
    assert.equal(code, 0);
    const report = JSON.parse(stdout);
    assert.equal(report.results[0].ok, true);
    assert.equal(report.results[0].assertions.every((a) => a.passed), true);
  });

  it('exits 1 when timeMs <= budget fails', async () => {
    const file = writeOvoRequest('slow-fail.reqdock', {
      name: 'SlowBudgetFail',
      method: 'GET',
      url: `${baseUrl}/slow`,
      assertions: [
        { source: 'status', operator: '==', target: '200', enabled: true },
        { source: 'timeMs', operator: '<=', target: '30', enabled: true }
      ]
    });

    const { code, stdout } = await runCliAsync(['run', file, '--data-dir', dataDir, '--report', 'json']);
    assert.equal(code, 1);
    const report = JSON.parse(stdout);
    assert.equal(report.results[0].ok, false);
    const failed = report.results[0].assertions.find((a) => a.source === 'timeMs');
    assert.equal(failed.passed, false);
  });

  it('exits 1 when sizeBytes <= budget fails', async () => {
    const file = writeOvoRequest('large-fail.reqdock', {
      name: 'LargeBudgetFail',
      method: 'GET',
      url: `${baseUrl}/large`,
      assertions: [
        { source: 'status', operator: '==', target: '200', enabled: true },
        { source: 'sizeBytes', operator: '<=', target: '512', enabled: true }
      ]
    });

    const { code, stdout } = await runCliAsync(['run', file, '--data-dir', dataDir, '--report', 'json']);
    assert.equal(code, 1);
    const report = JSON.parse(stdout);
    assert.equal(report.results[0].ok, false);
    const failed = report.results[0].assertions.find((a) => a.source === 'sizeBytes');
    assert.equal(failed.passed, false);
    assert.equal(failed.actual, '2048');
  });
});
