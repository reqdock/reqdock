'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadRequests } = require('../../main/cli-runner');

describe('compat: arquivos .ovo legados', () => {
  it('CLI lê pasta com collection.ovo + requests .ovo', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-legacy-'));
    try {
      fs.writeFileSync(path.join(dir, 'collection.ovo'), JSON.stringify({ kind: 'ovo-frito-collection-meta', name: 'Velha', variables: [] }));
      fs.writeFileSync(path.join(dir, 'a.ovo'), JSON.stringify({ kind: 'ovo-frito-request', name: 'a', method: 'GET', url: 'http://x' }));
      const { requests, collection } = loadRequests(dir);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].name, 'a');
      assert.equal(collection?.name, 'Velha');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
