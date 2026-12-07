'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const protobuf = require('protobufjs');
const { createGrpcClient, validateProtoPaths } = require('../../main/services/grpc-client');

const PROTO = path.join(__dirname, '../fixtures/grpc/echo.proto');

const REFLECTION = `
syntax = "proto3";
package grpc.reflection.v1;
service ServerReflection { rpc ServerReflectionInfo(stream Req) returns (stream Res); }
message Req { string host = 1; string file_by_filename = 3; string file_containing_symbol = 4; string list_services = 7; }
message Res { Files file_descriptor_response = 4; List list_services_response = 6; }
message Files { repeated bytes file_descriptor_proto = 1; }
message List { repeated Svc service = 1; }
message Svc { string name = 1; }
`;

describe('grpc client (FUT-11)', () => {
  let server;
  let url;
  const events = [];
  const waiters = [];
  const client = createGrpcClient({
    vault: { status: () => ({ unlocked: true }), getSecret: () => ({ ok: true, value: 'vault-s3cr3t' }) },
    broadcast: (_channel, event) => {
      events.push(event);
      waiters.filter((w) => w.match(event)).forEach((w) => w.resolve(event));
    }
  });
  const waitStatus = (streamId) => new Promise((resolve) => {
    const match = (e) => e.streamId === streamId && e.type === 'status';
    const done = events.find(match);
    if (done) resolve(done);
    else waiters.push({ match, resolve });
  });
  const messages = (streamId) => events.filter((e) => e.streamId === streamId && e.type === 'message').map((e) => e.data.text);
  const spec = (method, message = {}, extra = {}) => ({
    url,
    grpc: { protoPath: PROTO, service: 'echo.Echo', method, message: JSON.stringify(message), ...extra }
  });

  before(async () => {
    const definition = protoLoader.loadSync(PROTO, { keepCase: true, defaults: true });
    server = new grpc.Server();
    server.addService(definition['echo.Echo'], {
      Say: (call, cb) => {
        const md = new grpc.Metadata();
        md.set('x-seen', String(call.metadata.get('x-token')[0] || ''));
        call.sendMetadata(md);
        cb(null, call.request);
      },
      Fail: (_call, cb) => cb({ code: grpc.status.NOT_FOUND, details: 'sumiu' }),
      Slow: (call, cb) => setTimeout(() => cb(null, call.request), 500),
      Server: (call) => {
        for (let i = 0; i < call.request.count; i++) call.write({ text: `n${i}` });
        call.end();
      },
      Client: (call, cb) => {
        const texts = [];
        call.on('data', (d) => texts.push(d.text));
        call.on('end', () => cb(null, { text: texts.join(',') }));
      },
      Bidi: (call) => {
        call.on('data', (d) => call.write(d));
        call.on('end', () => call.end());
      }
    });

    const root = protobuf.parse(REFLECTION, { keepCase: true }).root;
    const reflection = protoLoader.fromJSON(root.toJSON(), { keepCase: true, oneofs: true });
    const files = definition['echo.Msg'].fileDescriptorProtos;
    server.addService(reflection['grpc.reflection.v1.ServerReflection'], {
      ServerReflectionInfo: (call) => {
        call.on('data', (req) => {
          if (req.list_services) call.write({ list_services_response: { service: [{ name: 'echo.Echo' }] } });
          else call.write({ file_descriptor_response: { file_descriptor_proto: files } });
        });
        call.on('end', () => call.end());
      }
    });

    const port = await new Promise((resolve, reject) =>
      server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (err, p) => (err ? reject(err) : resolve(p))));
    url = `grpc://127.0.0.1:${port}`;
  });

  after(async () => {
    await client.stop();
    server.forceShutdown();
  });

  it('lists methods with a sample request', async () => {
    const { services } = await client.loadProto(spec('Say'));
    const say = services[0].methods.find((m) => m.name === 'Say');
    assert.deepEqual(say.sampleRequest, { text: '', count: 0, inner: { tags: [''] } });
  });

  it('unary: metadata arrives, vault is resolved and masked', async () => {
    const res = await client.invoke(spec('Say', { text: '{{vault.k}}' }, { metadata: [{ key: 'X-Token', value: 'abc' }] }));
    assert.equal(res.grpcStatusName, 'OK', JSON.stringify(res));
    assert.equal(res.headers['x-seen'], 'abc');
    assert.ok(!res.body.includes('vault-s3cr3t'));
  });

  it('reports server errors, deadline and bad input', async () => {
    const notFound = await client.invoke(spec('Fail'));
    assert.deepEqual([notFound.ok, notFound.status, notFound.grpcStatusName, notFound.headers['grpc-message']], [true, 500, 'NOT_FOUND', 'sumiu']);
    const slow = await client.invoke(spec('Slow', {}, { deadlineMs: 50 }));
    assert.deepEqual([slow.ok, slow.grpcStatusName], [false, 'DEADLINE_EXCEEDED']);
    assert.equal((await client.invoke({ url: 'http://x', grpc: {} })).error.code, 'GRPC_INVALID_URL');
    assert.equal((await client.invoke(spec('Server'))).error.code, 'GRPC_STREAMING_METHOD');
    assert.throws(() => validateProtoPaths('rel.proto'), /absoluto/);
    assert.throws(() => validateProtoPaths(__filename), /\.proto/);
    assert.throws(() => validateProtoPaths(PROTO, [__dirname]), /dentro/);
  });

  it('server, client and bidi streaming; cancel and stop', async () => {
    await client.streamStart({ ...spec('Server', { count: 3 }), streamId: 's' });
    await waitStatus('s');
    assert.deepEqual(messages('s'), ['n0', 'n1', 'n2']);

    for (const [id, method] of [['c', 'Client'], ['b', 'Bidi']]) {
      await client.streamStart({ ...spec(method), streamId: id });
      await client.streamSend(id, '{"text":"a"}');
      await client.streamSend(id, '{"text":"b"}');
      await client.streamEnd(id);
      assert.equal((await waitStatus(id)).data.name, 'OK');
    }
    assert.deepEqual(messages('c'), ['a,b']);
    assert.deepEqual(messages('b'), ['a', 'b']);

    await client.streamStart({ ...spec('Bidi'), streamId: 'x' });
    await client.streamCancel('x');
    assert.equal((await waitStatus('x')).data.name, 'CANCELLED');
    await assert.rejects(client.streamSend('x', '{}'), /fechado/);
  });

  it('discovers services by reflection and calls them', async () => {
    const cfg = { url, grpc: { useReflection: true, service: 'echo.Echo', method: 'Say', message: '{"text":"r"}' } };
    assert.equal((await client.loadProto(cfg)).services[0].name, 'echo.Echo');
    assert.match((await client.invoke(cfg)).body, /"r"/);
  });

  it('CLI runs a unary request with a proto path relative to the .reqdock', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovo-grpc-'));
    fs.copyFileSync(PROTO, path.join(dir, 'echo.proto'));
    fs.writeFileSync(path.join(dir, 'r.reqdock'), JSON.stringify({
      type: 'request',
      request: {
        name: 'say', protocol: 'grpc', url,
        grpc: { protoPath: 'echo.proto', service: 'echo.Echo', method: 'Say', message: '{"text":"{{who}}"}' },
        assertions: [{ source: 'grpcStatus', operator: '==', target: 'OK' }, { source: 'json.text', operator: '==', target: 'ana' }]
      }
    }));
    const out = await new Promise((resolve) => {
      execFile(process.execPath, [path.join(__dirname, '../../cli.js'), 'run', path.join(dir, 'r.reqdock'), '--var', 'who=ana'], (err, stdout, stderr) =>
        resolve({ code: err ? err.code : 0, stdout, stderr }));
    });
    assert.equal(out.code, 0, out.stderr + out.stdout);
  });
});
