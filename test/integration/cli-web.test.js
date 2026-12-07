'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', '..', 'cli.js');

describe('reqdock web', () => {
  it('recusa porta inválida', () => {
    const r = spawnSync(process.execPath, [CLI, 'web', '--port', 'abc'], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Porta inválida/);
  });

  it('--help lista web e app', () => {
    const r = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /reqdock web/);
    assert.match(r.stdout, /reqdock app/);
  });
});
