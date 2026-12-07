'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { inferIr, mergeNodes } = require('../../renderer/lib/schema-ir');
const contractDrift = require('../../renderer/lib/contract-drift');
const { MAX_PAYLOAD_BYTES, MAX_DEPTH, diffSchemaIr, diffJsonPayload } = contractDrift;
const ovo = require('../../renderer/lib/serializers/ovo');
const { loadRequests, normalizeRequest } = require('../../main/cli-runner');

describe('contract-drift', () => {
  it('returns empty changes when schemas match or integer satisfies number', () => {
    const base = inferIr({ id: 1, total: 10.5, active: true, tags: ['a'] });
    const curr = inferIr({ id: 2, total: 10, active: false, tags: ['b'] });
    assert.deepEqual(diffSchemaIr(base, curr), []);

    // integer expected receiving float number -> breaking type_changed
    const intBase = inferIr({ count: 5 });
    const floatCurr = inferIr({ count: 5.5 });
    const changes = diffSchemaIr(intBase, floatCurr);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].kind, 'type_changed');
    assert.equal(changes[0].severity, 'breaking');
    assert.equal(changes[0].path, '$.count');
  });

  it('detects nested field_removed, type_changed, became_nullable, and field_added', () => {
    const base = inferIr({
      user: { id: 1, email: 'a@b.com', score: 9.5, bio: 'hi' },
      items: [1, 2]
    });
    const curr = inferIr({
      user: { id: 1, score: 'high', bio: null, role: 'admin' },
      items: { count: 2 }
    });

    const changes = diffSchemaIr(base, curr);
    const byPath = new Map(changes.map((c) => [`${c.kind}:${c.path}`, c]));

    assert.equal(byPath.get('field_removed:$.user.email')?.severity, 'breaking');
    assert.equal(byPath.get('type_changed:$.user.score')?.severity, 'breaking');
    assert.equal(byPath.get('became_nullable:$.user.bio')?.severity, 'breaking');
    assert.equal(byPath.get('field_added:$.user.role')?.severity, 'info');
    assert.equal(byPath.get('type_changed:$.items')?.severity, 'breaking');

    // integer -> string
    const intDrift = diffSchemaIr(inferIr({ n: 1 }), inferIr({ n: 'one' }));
    assert.equal(intDrift[0].kind, 'type_changed');
    assert.equal(intDrift[0].expected, 'integer');
    assert.equal(intDrift[0].actual, 'string');
  });

  it('handles nullable unions and became_nullable union transitions', () => {
    const nullableBase = mergeNodes([inferIr({ name: 'a' }), inferIr({ name: null })]);
    assert.deepEqual(diffSchemaIr(nullableBase, inferIr({ name: 'b' })), []);

    const nonNullBase = inferIr({ name: 'a' });
    const becameNullableUnion = mergeNodes([inferIr({ name: 'a' }), inferIr({ name: null })]);
    const changes = diffSchemaIr(nonNullBase, becameNullableUnion);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].kind, 'became_nullable');
    assert.equal(changes[0].path, '$.name');
  });

  it('handles heterogeneous object arrays and empty arrays', () => {
    // Baseline has optional note field; omitting it in current is NOT breaking
    const base = inferIr([{ id: 1, note: 'ok' }, { id: 2 }]);
    const curr = inferIr([{ id: 3 }, { id: 4 }]);
    assert.deepEqual(diffSchemaIr(base, curr), []);

    // Required baseline field becoming optional inside array -> field_removed (breaking)
    const reqBase = inferIr([{ id: 1, code: 'A' }, { id: 2, code: 'B' }]);
    const optCurr = inferIr([{ id: 3, code: 'C' }, { id: 4 }]);
    const optChanges = diffSchemaIr(reqBase, optCurr);
    assert.equal(optChanges.some((c) => c.kind === 'field_removed' && c.path === '$[].code'), true);

    // Type widening across array items -> type_changed
    const widCurr = inferIr([{ id: 1, code: 'A' }, { id: 2, code: 99 }]);
    const widChanges = diffSchemaIr(reqBase, widCurr);
    assert.equal(widChanges.some((c) => c.kind === 'type_changed' && c.path === '$[].code'), true);

    // Empty arrays skip cleanly without spurious errors
    assert.deepEqual(diffSchemaIr(inferIr({ items: [] }), inferIr({ items: [{ id: 1 }] })), []);
    assert.deepEqual(diffSchemaIr(inferIr({ items: [{ id: 1 }] }), inferIr({ items: [] })), []);
  });

  it('enforces max depth <= 16 and produces deterministic sorted output', () => {
    function buildDeep(levels, leafValue) {
      let obj = leafValue;
      for (let i = levels; i >= 1; i--) {
        obj = { [`k${i}`]: obj };
      }
      return obj;
    }

    // Depth 16 change detected
    const d16a = inferIr(buildDeep(16, 'ok'), 0, 25);
    const d16b = inferIr(buildDeep(16, 123), 0, 25);
    assert.equal(diffSchemaIr(d16a, d16b).length, 1);

    // Depth 18 change ignored
    const d18a = inferIr(buildDeep(18, 'ok'), 0, 25);
    const d18b = inferIr(buildDeep(18, 123), 0, 25);
    assert.deepEqual(diffSchemaIr(d18a, d18b), []);

    // Deterministic regardless of key insertion order
    const base1 = inferIr({ z: 1, a: 'x', m: true });
    const base2 = inferIr({ a: 'x', m: true, z: 1 });
    const curr1 = inferIr({ z: 'str', b: 2 });
    const curr2 = inferIr({ b: 2, z: 'str' });
    assert.deepEqual(diffSchemaIr(base1, curr1), diffSchemaIr(base2, curr2));
  });

  it('skips payloads exceeding MAX_PAYLOAD_BYTES and handles invalid JSON in diffJsonPayload', () => {
    assert.equal(MAX_PAYLOAD_BYTES, 2 * 1024 * 1024);
    assert.equal(MAX_DEPTH, 16);

    const base = inferIr({ ok: true });
    const oversized = '"' + 'a'.repeat(MAX_PAYLOAD_BYTES + 10) + '"';
    const resTooBig = diffJsonPayload(base, oversized);
    assert.equal(resTooBig.skipped, true);
    assert.equal(resTooBig.reason, 'payload_too_large');
    assert.deepEqual(resTooBig.changes, []);

    const resInvalid = diffJsonPayload(base, '{bad');
    assert.equal(resInvalid.skipped, true);
    assert.equal(resInvalid.reason, 'invalid_json');

    const resOk = diffJsonPayload(base, JSON.stringify({ ok: true, extra: 1 }));
    assert.equal(resOk.skipped, false);
    assert.equal(resOk.changes.length, 1);
    assert.equal(resOk.changes[0].kind, 'field_added');
  });

  it('completes 500-key object inference + diff in under 20ms', () => {
    const objA = {};
    const objB = {};
    for (let i = 0; i < 500; i++) {
      objA[`field_${i}`] = i;
      objB[`field_${i}`] = i === 499 ? 'changed' : i;
    }

    const start = performance.now();
    const irA = inferIr(objA);
    const irB = inferIr(objB);
    const changes = diffSchemaIr(irA, irB);
    const elapsed = performance.now() - start;

    assert.equal(changes.length, 1);
    assert.equal(changes[0].path, '$.field_499');
    assert.ok(elapsed < 20, `Expected < 20ms, got ${elapsed.toFixed(2)}ms`);
  });

  it('exposes window.CDO.contractDrift in browser UMD context', () => {
    const schemaIrCode = fs.readFileSync(path.resolve(__dirname, '../../renderer/lib/schema-ir.js'), 'utf8');
    const driftCode = fs.readFileSync(path.resolve(__dirname, '../../renderer/lib/contract-drift.js'), 'utf8');
    const context = { globalThis: {} };
    context.globalThis = context;
    vm.runInNewContext(schemaIrCode, context);
    vm.runInNewContext(driftCode, context);
    assert.equal(typeof context.CDO.contractDrift.diffSchemaIr, 'function');
    assert.equal(typeof context.CDO.contractDrift.diffJsonPayload, 'function');
  });

  it('roundtrips learnedSchemaIr in ovo.js and cli-runner.js with safe null fallback', () => {
    const learned = {
      status: 200,
      updatedAt: '2026-11-28T03:00:00.000Z',
      ir: inferIr({ id: 1, name: 'Ana' })
    };

    // ovo.js serializeRequest / parseRequest
    const serialized = ovo.serializeRequest({ id: 'r1', name: 'Test', method: 'GET', url: 'https://x.test', learnedSchemaIr: learned });
    const parsed = ovo.parseRequest(serialized);
    assert.deepEqual(parsed.learnedSchemaIr, learned);

    // Legacy .reqdock without learnedSchemaIr or invalid non-object values -> null
    const legacySerialized = ovo.serializeRequest({ id: 'r2', name: 'Legacy', method: 'GET', url: 'https://x.test' });
    assert.equal(ovo.parseRequest(legacySerialized).learnedSchemaIr, null);
    assert.equal(ovo.parseRequest(JSON.stringify({ id: 'r3', learnedSchemaIr: 'bad' })).learnedSchemaIr, null);
    assert.equal(ovo.parseRequest(JSON.stringify({ id: 'r4', learnedSchemaIr: [] })).learnedSchemaIr, null);

    // cli-runner.js normalizeRequest and loadRequests
    assert.deepEqual(normalizeRequest({ id: 'n1', learnedSchemaIr: learned }).learnedSchemaIr, learned);
    assert.equal(normalizeRequest({ id: 'n2' }).learnedSchemaIr, null);
    assert.equal(normalizeRequest({ id: 'n3', learnedSchemaIr: ['bad'] }).learnedSchemaIr, null);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-drift-cli-'));
    try {
      const envFile = path.join(tmpDir, 'req.reqdock');
      fs.writeFileSync(
        envFile,
        JSON.stringify({
          format: 'reqdock/v1',
          type: 'request',
          request: { id: 'e1', name: 'Env', method: 'GET', url: 'http://127.0.0.1/ok', learnedSchemaIr: learned }
        })
      );
      const loaded = loadRequests(envFile);
      assert.deepEqual(loaded.requests[0].learnedSchemaIr, learned);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
