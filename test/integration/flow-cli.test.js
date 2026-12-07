'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createCliRunner, toJUnit } = require('../../main/cli-runner');
const { createDbEngine } = require('../../main/db-engine');

describe('flow-cli integration (F-09)', () => {
  it('executes a real .flow.reqdock file against local HTTP server and SQLite :memory: and produces JUnit XML', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdo-flowcli-'));
    const dbEngine = createDbEngine({ dataDir: tmpDir });
    const conn = { enabled: true, client: 'sqlite', filename: ':memory:' };

    await dbEngine.executeQuery({
      connection: conn,
      query: 'CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT)',
      params: []
    });
    await dbEngine.executeQuery({
      connection: conn,
      query: "INSERT INTO orders (id, status) VALUES (77, 'CREATED')",
      params: []
    });

    const server = http.createServer((req, res) => {
      if (req.url === '/login') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'tok-abc' }));
        return;
      }
      if (req.url === '/orders') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 77 }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
      const flowDoc = {
        kind: 'reqdock-flow',
        version: 1,
        id: 'flow_test',
        name: 'CheckoutFlow',
        requests: [
          {
            id: 'req_login',
            name: 'Login',
            method: 'POST',
            url: `http://127.0.0.1:${port}/login`,
            assertions: [{ source: 'status', operator: '==', target: '200', enabled: true }]
          },
          {
            id: 'req_order',
            name: 'CreateOrder',
            method: 'POST',
            url: `http://127.0.0.1:${port}/orders`,
            headers: [{ key: 'Authorization', value: 'Bearer {{token}}', enabled: true }],
            assertions: [{ source: 'status', operator: '==', target: '201', enabled: true }]
          }
        ],
        nodes: [
          { id: 'n1', type: 'request', requestId: 'req_login', label: '1. Login' },
          { id: 'n2', type: 'request', requestId: 'req_order', label: '2. Criar Pedido', bindings: { token: '{{@n1.json.access_token}}' } },
          { id: 'n3', type: 'condition', label: 'Status == 201?', source: '@n2.status', operator: '==', target: '201' },
          {
            id: 'n4',
            type: 'sql_assert',
            label: 'Conferir DB',
            query: 'SELECT status FROM orders WHERE id = $1',
            params: ['{{@n2.json.id}}'],
            assertions: [{ source: 'dbResult.rows[0].status', operator: '==', target: 'CREATED' }]
          }
        ],
        edges: [
          { from: 'n1', port: 'out', to: 'n2' },
          { from: 'n2', port: 'out', to: 'n3' },
          { from: 'n3', port: 'true', to: 'n4' }
        ]
      };

      const flowFile = path.join(tmpDir, 'checkout.flow.reqdock');
      fs.writeFileSync(flowFile, JSON.stringify(flowDoc, null, 2));

      const runner = createCliRunner({ dataDir: tmpDir, database: conn, dbEngine });
      const results = await runner.runFile(flowFile);
      assert.equal(results.length, 3);
      assert.ok(results.every((r) => r.ok));

      const xml = toJUnit(results, 'CheckoutFlow');
      assert.ok(xml.includes('1. Login'));
      assert.ok(xml.includes('2. Criar Pedido'));
      assert.ok(xml.includes('Conferir DB'));
    } finally {
      dbEngine.closeAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
