'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { validateFlow, executeFlow } = require('../../renderer/lib/flow-engine');

describe('flow-engine', () => {
  it('validates missing requestId and invalid cycles outside foreach', () => {
    const missingReqFlow = {
      kind: 'reqdock-flow',
      version: 1,
      nodes: [{ id: 'n1', type: 'request', requestId: 'req_missing' }],
      edges: []
    };
    const res1 = validateFlow(missingReqFlow, { req_login: { id: 'req_login' } });
    assert.equal(res1.ok, false);
    assert.match(res1.errors[0], /req_missing/);

    const cyclicFlow = {
      kind: 'reqdock-flow',
      version: 1,
      nodes: [
        { id: 'n1', type: 'delay', ms: 0 },
        { id: 'n2', type: 'delay', ms: 0 }
      ],
      edges: [
        { from: 'n1', port: 'out', to: 'n2' },
        { from: 'n2', port: 'out', to: 'n1' }
      ]
    };
    const res2 = validateFlow(cyclicFlow);
    assert.equal(res2.ok, false);
    assert.match(res2.errors[0], /cycle/i);

    const foreachCycleFlow = {
      kind: 'reqdock-flow',
      version: 1,
      nodes: [
        { id: 'f1', type: 'foreach', itemsExpr: '@n1.json.items', itemVar: 'currentItem' },
        { id: 'd1', type: 'delay', ms: 0 }
      ],
      edges: [
        { from: 'f1', port: 'body', to: 'd1' },
        { from: 'd1', port: 'out', to: 'f1' }
      ]
    };
    const res3 = validateFlow(foreachCycleFlow);
    assert.equal(res3.ok, true);
  });

  it('branches correctly on condition true vs false and marks unreached branch skipped', async () => {
    const flow = {
      kind: 'reqdock-flow',
      version: 1,
      nodes: [
        { id: 'n1', type: 'request', requestId: 'req_create' },
        { id: 'cond', type: 'condition', source: '@n1.status', operator: '==', target: '201' },
        { id: 'okNode', type: 'request', requestId: 'req_ok' },
        { id: 'failNode', type: 'request', requestId: 'req_fail' }
      ],
      edges: [
        { from: 'n1', port: 'out', to: 'cond' },
        { from: 'cond', port: 'true', to: 'okNode' },
        { from: 'cond', port: 'false', to: 'failNode' }
      ]
    };

    const executedTrue = [];
    const resTrue = await executeFlow(flow, {
      runRequest: async (node) => {
        executedTrue.push(node.id);
        return { ok: true, status: 201, body: '{}' };
      }
    });
    assert.equal(resTrue.ok, true);
    assert.deepEqual(executedTrue, ['n1', 'okNode']);
    assert.equal(resTrue.nodeStatuses.okNode, 'passed');
    assert.equal(resTrue.nodeStatuses.failNode, 'skipped');

    const executedFalse = [];
    const resFalse = await executeFlow(flow, {
      runRequest: async (node) => {
        executedFalse.push(node.id);
        return { ok: true, status: 400, body: '{}' };
      }
    });
    assert.equal(resFalse.ok, true);
    assert.deepEqual(executedFalse, ['n1', 'failNode']);
    assert.equal(resFalse.nodeStatuses.okNode, 'skipped');
    assert.equal(resFalse.nodeStatuses.failNode, 'passed');
  });

  it('iterates foreach over 3-element array passing {{currentItem}} and {{itemIndex}}', async () => {
    const flow = {
      kind: 'reqdock-flow',
      version: 1,
      nodes: [
        { id: 'n1', type: 'request', requestId: 'req_list' },
        { id: 'loop', type: 'foreach', itemsExpr: '@n1.json.items', itemVar: 'currentItem', maxIterations: 10 },
        {
          id: 'itemReq',
          type: 'request',
          requestId: 'req_item',
          bindings: { payload: 'item={{currentItem}}#{{itemIndex}}' }
        },
        { id: 'after', type: 'delay', ms: 1 }
      ],
      edges: [
        { from: 'n1', port: 'out', to: 'loop' },
        { from: 'loop', port: 'body', to: 'itemReq' },
        { from: 'loop', port: 'out', to: 'after' }
      ]
    };

    const seenPayloads = [];
    const res = await executeFlow(flow, {
      sleep: async () => {},
      runRequest: async (node, vars, helpers) => {
        if (node.id === 'n1') {
          return { ok: true, status: 200, json: { items: ['alpha', 'beta', 'gamma'] } };
        }
        seenPayloads.push(helpers.interpolate('{{currentItem}}:{{itemIndex}}:{{payload}}'));
        return { ok: true, status: 200, json: { ok: true } };
      }
    });

    assert.equal(res.ok, true);
    assert.deepEqual(seenPayloads, [
      'alpha:0:item=alpha#0',
      'beta:1:item=beta#1',
      'gamma:2:item=gamma#2'
    ]);
    assert.equal(res.nodeStatuses.after, 'passed');
  });

  it('enforces maxSteps infinite loop guard', async () => {
    const flow = {
      kind: 'reqdock-flow',
      version: 1,
      nodes: [
        { id: 'n1', type: 'delay', ms: 0 },
        { id: 'n2', type: 'delay', ms: 0 }
      ],
      edges: [
        { from: 'n1', port: 'out', to: 'n2' },
        { from: 'n2', port: 'out', to: 'n1' }
      ]
    };

    const res = await executeFlow(flow, {
      sleep: async () => {},
      maxSteps: 12
    });

    assert.equal(res.ok, false);
    assert.equal(res.stepsExecuted, 12);
    assert.match(res.error, /maxSteps/i);
  });

  it('propagates {{@n1.json.token}} across request bindings and sql_assert', async () => {
    const flow = {
      kind: 'reqdock-flow',
      version: 1,
      nodes: [
        { id: 'n1', type: 'request', requestId: 'req_login' },
        {
          id: 'n2',
          type: 'request',
          requestId: 'req_order',
          bindings: { authHeader: 'Bearer {{@n1.json.token}}' }
        },
        {
          id: 'n3',
          type: 'sql_assert',
          query: 'SELECT status FROM tokens WHERE tok = $1',
          params: ['{{@n1.json.token}}'],
          assertions: [{ source: 'dbResult.rows.0.status', operator: '==', target: 'ACTIVE' }]
        }
      ],
      edges: [
        { from: 'n1', port: 'out', to: 'n2' },
        { from: 'n2', port: 'out', to: 'n3' }
      ]
    };

    let capturedAuth = null;
    let capturedDirect = null;
    let capturedSql = null;

    const res = await executeFlow(flow, {
      runRequest: async (node, vars, helpers) => {
        if (node.id === 'n1') {
          return { ok: true, status: 200, body: '{"token":"tok_xyz_99"}' };
        }
        capturedAuth = vars.authHeader;
        capturedDirect = helpers.interpolate('{{@n1.json.token}}');
        return { ok: true, status: 201, json: { id: 42 } };
      },
      runSql: async ({ query, params }) => {
        capturedSql = { query, params };
        return { ok: true, rows: [{ status: 'ACTIVE' }] };
      }
    });

    assert.equal(res.ok, true);
    assert.equal(capturedAuth, 'Bearer tok_xyz_99');
    assert.equal(capturedDirect, 'tok_xyz_99');
    assert.deepEqual(capturedSql, {
      query: 'SELECT status FROM tokens WHERE tok = $1',
      params: ['tok_xyz_99']
    });
    assert.equal(res.nodeStatuses.n3, 'passed');
  });
});
