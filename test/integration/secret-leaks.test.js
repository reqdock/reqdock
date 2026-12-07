'use strict';

const http = require('node:http');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHttpEngine } = require('../../main/http-engine');
const { createProxyInterceptor } = require('../../main/services/proxy-interceptor');
const ovo = require('../../renderer/lib/serializers/ovo');

describe('segredos não saem por tráfego externo nem pelos arquivos', () => {
  const seen = [];
  const jar = { getHeaderForHost: () => 'sessao=do-app', updateFromResponse: () => [] };
  const vault = { status: () => ({ unlocked: true }), getSecret: () => ({ ok: true, value: 'SEGREDO' }) };
  const engine = createHttpEngine({ storage: { readStore: () => ({}) }, cookieJar: jar, vault });
  let server;
  let base;

  before(async () => {
    server = http.createServer((req, res) => {
      seen.push({ url: req.url, headers: req.headers });
      if (req.url === '/redir') res.writeHead(302, { Location: '/fim?x={{vault.k}}' });
      res.end('ok');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  it('redirect do servidor não resolve {{vault.*}}', async () => {
    seen.length = 0;
    await engine.executeHttpRequest({ method: 'GET', url: `${base}/redir` });
    assert.equal(seen.length, 2);
    assert.ok(!seen[1].url.includes('SEGREDO'), seen[1].url);
  });

  it('proxy de captura repassa sem resolver, sem cookies do app e sem seguir redirect', async () => {
    seen.length = 0;
    const proxy = createProxyInterceptor({ httpEngine: engine, vault });
    const { port } = await proxy.start({ port: 0 });
    try {
      const status = await new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: `${base}/redir`, headers: { 'x-a': '{{vault.k}}', 'x-b': '{{$totp(vault.k)}}' } }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        }).on('error', reject);
      });
      assert.equal(status, 302);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].headers['x-a'], '{{vault.k}}');
      assert.equal(seen[0].headers['x-b'], '{{$totp(vault.k)}}');
      assert.equal(seen[0].headers.cookie, undefined);
    } finally {
      await proxy.stop();
    }
  });

  it('collection.reqdock não grava tokens da herança, mas mantém referências', () => {
    const text = ovo.serializeCollectionMeta({
      id: 'c',
      name: 'c',
      auth: { type: 'none' },
      folderAuth: { A: { type: 'bearer', token: 'tok-literal' }, B: { type: 'bearer', token: '{{vault.t}}' } },
      folderHeaders: { A: [{ key: 'Authorization', value: 'Bearer hdr-literal' }, { key: 'X-Api-Key', value: '{{vault.k}}' }, { key: 'X-Tenant', value: 'acme' }] },
      defaultHeaders: [{ key: 'Cookie', value: 'cookie-literal' }, { key: 'Authorization', value: 'Bearer {{vault.t}}' }]
    });
    for (const secret of ['tok-literal', 'hdr-literal', 'cookie-literal']) assert.ok(!text.includes(secret), secret);
    for (const kept of ['{{vault.t}}', '{{vault.k}}', 'Bearer {{vault.t}}', 'acme']) assert.ok(text.includes(kept), kept);
  });
});
