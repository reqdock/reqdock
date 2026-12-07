'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bugReport = require('../../renderer/lib/bug-report');

function makeSampleTab(overrides = {}) {
  return {
    id: 'tab_1',
    name: 'Criar Pedido',
    folder: 'Orders',
    method: 'POST',
    url: 'https://api.staging.exemplo.com/v1/orders?debug=1',
    params: [{ key: 'debug', value: '1', enabled: true }],
    headers: [
      { key: 'Content-Type', value: 'application/json', enabled: true },
      { key: 'Authorization', value: 'Bearer real_secret_token', enabled: true },
      { key: 'X-API-Key', value: 'key_live_123', enabled: true },
      { key: 'X-Request-Id', value: 'req-001', enabled: true }
    ],
    auth: {
      type: 'bearer',
      token: 'literal_bearer_999',
      username: 'alice',
      password: 'literal_password',
      keyName: 'X-Custom',
      keyValue: 'literal_key_val',
      clientSecret: 'literal_client_secret',
      secretKey: 'literal_secret_key',
      sessionToken: 'literal_session_tok'
    },
    body: {
      mode: 'json',
      raw: '{"orderId":123}',
      urlencoded: [],
      formdata: []
    },
    assertions: [{ source: 'status', operator: '==', target: '200', enabled: true }],
    captures: [],
    preDbQueries: [],
    postDbQueries: [],
    preRequestScript: '',
    postResponseScript: '',
    scriptConsoleLogs: [
      { timestamp: '2026-11-28T03:00:00.000Z', phase: 'post', level: 'ERROR', message: 'Order failed' }
    ],
    lastSentInspector: {
      timestamp: '2026-11-28T02:59:59.000Z',
      method: 'POST',
      resolvedUrl: 'https://api.staging.exemplo.com/v1/orders?debug=1',
      resolvedHeaders: [
        { key: 'Content-Type', value: 'application/json', enabled: true },
        { key: 'Authorization', value: 'Bearer resolved_secret_token', enabled: true },
        { key: 'X-Session-Token', value: 'sess_abc', enabled: true }
      ],
      resolvedBody: { mode: 'json', raw: '{"orderId":123}' }
    },
    response: {
      ok: true,
      status: 500,
      statusText: 'Internal Server Error',
      timeMs: 412,
      timings: { dnsMs: 4, connectMs: 18, tlsMs: 32, ttfbMs: 350, downloadMs: 8, totalMs: 412 },
      sizeBytes: 34,
      headers: {
        'content-type': 'application/json',
        'set-cookie': ['sid=secret_cookie; HttpOnly', 'theme=dark'],
        'x-trace-id': 'trace-77'
      },
      requestSent: {
        method: 'POST',
        url: 'https://api.staging.exemplo.com/v1/orders?debug=1',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer resolved_secret_token'
        },
        body: '{"orderId":123}'
      },
      body: '{"error":"NullPointerException"}'
    },
    testResults: {
      assertions: [
        { source: 'status', operator: '==', target: '200', actual: '500', passed: false },
        { source: 'timeMs', operator: '<', target: '1000', actual: '412', passed: true }
      ],
      captures: [
        { source: 'json.trace', varName: 'traceId', value: 'trace-77', ok: true },
        { source: 'json.token', varName: 'apiToken', value: 'captured_tok', ok: true }
      ]
    },
    ...overrides
  };
}

describe('bug-report (F-02)', () => {
  it('works as a browser UMD script without Buffer or module', () => {
    const escapeCode = fs.readFileSync(path.join(__dirname, '../../renderer/lib/escape.js'), 'utf8');
    const bugReportCode = fs.readFileSync(path.join(__dirname, '../../renderer/lib/bug-report.js'), 'utf8');

    const sandbox = {
      TextEncoder,
      TextDecoder,
      URLSearchParams
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;

    vm.runInNewContext(escapeCode, sandbox);
    vm.runInNewContext(bugReportCode, sandbox);

    assert.equal(typeof sandbox.CDO?.bugReport?.sanitizeExecution, 'function');
    assert.equal(typeof sandbox.CDO?.bugReport?.maskPii, 'function');
    assert.equal(typeof sandbox.CDO?.bugReport?.toMarkdown, 'function');
    assert.equal(typeof sandbox.CDO?.bugReport?.toStandaloneHtml, 'function');
    assert.equal(typeof sandbox.CDO?.bugReport?.toOvoReproJson, 'function');

    // Confirm multi-byte truncation works without Buffer in sandbox
    const pack = sandbox.CDO.bugReport.sanitizeExecution(
      makeSampleTab({ response: { status: 200, body: '🐞'.repeat(20) } }),
      { maxBodyBytes: 40 }
    );
    const bytes = new TextEncoder().encode(pack.capturedExecution.responseBody).length;
    assert.ok(bytes <= 40, `Expected <= 40 bytes, got ${bytes}`);
    assert.ok(!pack.capturedExecution.responseBody.includes('\uFFFD'));
  });

  it('redacts sensitive headers case-insensitively across array and object formats', () => {
    const tab = makeSampleTab({
      headers: [
        { key: 'Authorization', value: 'Bearer x', enabled: true },
        { key: 'Proxy-Authorization', value: 'Basic y', enabled: true },
        { key: 'Cookie', value: 'a=1', enabled: true },
        { key: 'X-API-Key', value: 'k1', enabled: true },
        { key: 'X-Api_Key', value: 'k2', enabled: true },
        { key: 'X-Custom-Token', value: 'tok', enabled: true },
        { key: 'X-Client-Secret', value: 'sec', enabled: true },
        { key: 'X-User-Password', value: 'pwd', enabled: true },
        { key: 'X-Credential-Id', value: 'cred', enabled: true },
        { key: 'X-Session-Id', value: 'sess', enabled: true },
        { key: 'Accept', value: 'application/json', enabled: true }
      ],
      lastSentInspector: null,
      response: {
        status: 200,
        headers: {
          'set-cookie': ['a=1; Secure', 'b=2'],
          'x-session-cookie': 's=1',
          'content-type': 'application/json'
        },
        requestSent: {
          headers: {
            authorization: 'Bearer x',
            cookie: 'a=1',
            'x-session-id': 'sess',
            accept: 'application/json'
          },
          body: ''
        },
        body: '{}'
      }
    });

    const pack = bugReport.sanitizeExecution(tab);
    for (const h of pack.request.headers) {
      if (h.key === 'Accept') assert.equal(h.value, 'application/json');
      else assert.equal(h.value, '[REDACTED]', `Expected ${h.key} redacted`);
    }
    for (const h of pack.capturedExecution.sentHeaders) {
      if (h.key === 'accept') assert.equal(h.value, 'application/json');
      else assert.equal(h.value, '[REDACTED]', `Expected sent header ${h.key} redacted`);
    }
    assert.equal(pack.capturedExecution.responseHeaders['set-cookie'], '[REDACTED]');
    assert.equal(pack.capturedExecution.responseHeaders['x-session-cookie'], '[REDACTED]');
    assert.equal(pack.capturedExecution.responseHeaders['content-type'], 'application/json');
  });

  it('redacts literal auth secrets while preserving {{var}} and {{vault.*}} templates', () => {
    const literalPack = bugReport.sanitizeExecution(makeSampleTab());
    assert.equal(literalPack.request.auth.token, '[REDACTED]');
    assert.equal(literalPack.request.auth.password, '[REDACTED]');
    assert.equal(literalPack.request.auth.keyValue, '[REDACTED]');
    assert.equal(literalPack.request.auth.clientSecret, '[REDACTED]');
    assert.equal(literalPack.request.auth.secretKey, '[REDACTED]');
    assert.equal(literalPack.request.auth.sessionToken, '[REDACTED]');

    const templateTab = makeSampleTab({
      url: 'https://user:s3cr3t@api.exemplo.com/v1',
      auth: {
        type: 'bearer',
        token: '{{vault.jwt_secret}}',
        password: '{{db_pass}}',
        keyValue: '{{api_key}}',
        clientSecret: '{{vault.client_secret}}',
        secretKey: '',
        sessionToken: '{{session_tok}}'
      },
      lastSentInspector: {
        resolvedUrl: 'https://alice:topsecret@api.exemplo.com/v1'
      }
    });

    const tplPack = bugReport.sanitizeExecution(templateTab);
    assert.equal(tplPack.request.auth.token, '{{vault.jwt_secret}}');
    assert.equal(tplPack.request.auth.password, '{{db_pass}}');
    assert.equal(tplPack.request.auth.keyValue, '{{api_key}}');
    assert.equal(tplPack.request.auth.clientSecret, '{{vault.client_secret}}');
    assert.equal(tplPack.request.auth.secretKey, '');
    assert.equal(tplPack.request.auth.sessionToken, '{{session_tok}}');
    assert.equal(tplPack.request.url, 'https://[REDACTED]:[REDACTED]@api.exemplo.com/v1');
    assert.equal(tplPack.capturedExecution.resolvedUrl, 'https://[REDACTED]:[REDACTED]@api.exemplo.com/v1');
  });

  it('replaces secretValues across URL, bodies, non-redacted headers, testResults, and consoleLogs safely', () => {
    const shortSecret = 'sec$1';
    const longSecret = 'sec$1_extended+regex*(chars)?';
    const tab = makeSampleTab({
      url: `https://api.test/v1?k=${longSecret}`,
      params: [{ key: 'k', value: longSecret, enabled: true }],
      headers: [{ key: 'X-Custom', value: `prefix-${shortSecret}`, enabled: true }],
      body: { mode: 'json', raw: `{"s":"${longSecret}"}` },
      lastSentInspector: {
        resolvedUrl: `https://api.test/v1?k=${longSecret}&b=${shortSecret}`,
        resolvedHeaders: [{ key: 'X-Custom', value: `prefix-${shortSecret}`, enabled: true }],
        resolvedBody: { mode: 'json', raw: `{"s":"${longSecret}"}` }
      },
      response: {
        status: 500,
        headers: { 'x-echo': longSecret },
        requestSent: { body: `{"s":"${longSecret}","t":"${shortSecret}"}` },
        body: `Error with ${longSecret} and ${shortSecret}`
      },
      testResults: {
        assertions: [{ source: 'body', operator: 'contains', target: shortSecret, actual: longSecret, passed: false }],
        captures: [{ source: 'json.x', varName: 'echoed', value: longSecret, ok: true }]
      },
      scriptConsoleLogs: [
        { timestamp: 't', phase: 'pre', level: 'INFO', message: `leaked ${longSecret}` }
      ]
    });

    const pack = bugReport.sanitizeExecution(tab, {
      secretValues: [shortSecret, longSecret, '', null]
    });

    const serialized = JSON.stringify(pack);
    assert.ok(!serialized.includes(shortSecret));
    assert.ok(!serialized.includes(longSecret));
    assert.match(pack.capturedExecution.responseBody, /\[REDACTED_SECRET\]/);
    assert.match(pack.capturedExecution.resolvedUrl, /\[REDACTED_SECRET\]/);
    assert.match(pack.capturedExecution.sentBody, /\[REDACTED_SECRET\]/);
    assert.equal(pack.capturedExecution.responseHeaders['x-echo'], '[REDACTED_SECRET]');
    assert.equal(pack.capturedExecution.consoleLogs[0].message, 'leaked [REDACTED_SECRET]');
    assert.equal(pack.capturedExecution.testResults.assertions[0].actual, '[REDACTED_SECRET]');
    assert.equal(pack.capturedExecution.testResults.captures[0].value, '[REDACTED_SECRET]');
    // Sensitive capture varName is always redacted
    const tab2 = makeSampleTab();
    const pack2 = bugReport.sanitizeExecution(tab2);
    assert.equal(pack2.capturedExecution.testResults.captures[1].value, '[REDACTED]');
  });

  it('masks PII only when maskPii=true, respects Luhn validation, and preserves {{...}} tokens', () => {
    const sample = [
      'cpf1=123.456.789-01',
      'cpf2=12345678901',
      'email=qa.user+1@empresa.com.br',
      'numEmail=12345678901@empresa.com',
      'validCard1=4111111111111111',
      'validCard2=4242 4242 4242 4242',
      'validCard3=4111-1111-1111-1111',
      'invalidCard=4111111111111112',
      'zeros=0000000000000000',
      'tpl={{@Login.json.token}}',
      'vault={{vault.12345678901}}'
    ].join(' ');

    // Default maskPii: false leaves PII untouched
    const rawPack = bugReport.sanitizeExecution(makeSampleTab({
      response: { status: 200, body: sample }
    }));
    assert.equal(rawPack.capturedExecution.responseBody, sample);

    const masked = bugReport.maskPii(sample);
    const withoutVaultTpl = masked.replace('{{vault.12345678901}}', '');
    assert.ok(!withoutVaultTpl.includes('123.456.789-01'));
    assert.ok(!withoutVaultTpl.includes('12345678901'));
    assert.ok(!masked.includes('qa.user+1@empresa.com.br'));
    assert.ok(!masked.includes('12345678901@empresa.com'));
    assert.ok(!masked.includes('4111111111111111'));
    assert.ok(!masked.includes('4242 4242 4242 4242'));
    assert.ok(!masked.includes('4111-1111-1111-1111'));
    assert.ok(masked.includes('cpf1=***.***.***-**'));
    assert.ok(masked.includes('cpf2=***.***.***-**'));
    assert.ok(masked.includes('email=***@***.***'));
    assert.ok(masked.includes('numEmail=***@***.***'));
    assert.ok(masked.includes('validCard1=****-****-****-****'));
    assert.ok(masked.includes('validCard2=****-****-****-****'));
    assert.ok(masked.includes('validCard3=****-****-****-****'));
    // Invalid Luhn and all-zeros MUST NOT be masked
    assert.ok(masked.includes('invalidCard=4111111111111112'));
    assert.ok(masked.includes('zeros=0000000000000000'));
    // Template tokens preserved
    assert.ok(masked.includes('tpl={{@Login.json.token}}'));
    assert.ok(masked.includes('vault={{vault.12345678901}}'));
  });

  it('handles UTF-8 multi-byte byte-accurate truncation across 256 KB MD and 2 MB HTML/JSON', () => {
    // Build a ~300 KB body with 4-byte emojis so UTF-8 bytes > 262144 while remaining < 2 MB
    const unit = '🐞éç中'; // 4 + 2 + 2 + 3 = 11 bytes, 5 UTF-16 code units
    const repeats = Math.ceil(300000 / 11);
    const bigBody = unit.repeat(repeats);
    assert.ok(Buffer.byteLength(bigBody, 'utf8') > 262144);
    assert.ok(Buffer.byteLength(bigBody, 'utf8') < 2097152);

    const pack2mb = bugReport.sanitizeExecution(
      makeSampleTab({ response: { status: 500, body: bigBody } }),
      { maxBodyBytes: 2097152 }
    );
    assert.equal(pack2mb.capturedExecution.responseBody, bigBody);

    const md = bugReport.toMarkdown(pack2mb);
    assert.ok(md.includes('...[truncado em 256 KB]'));
    // Extract response body from markdown fenced block
    assert.ok(Buffer.byteLength(md, 'utf8') < Buffer.byteLength(bigBody, 'utf8'));
    assert.ok(!md.includes('\uFFFD'), 'Markdown must not contain UTF-8 replacement chars');

    const html = bugReport.toStandaloneHtml(pack2mb);
    assert.ok(!html.includes('...[truncado em 256 KB]'));
    assert.ok(html.includes('🐞éç中'));

    // Now test > 2 MB cap in HTML & .reqdock
    const over2mb = 'a'.repeat(2200000);
    const hugePack = {
      format: 'reqdock/v1',
      type: 'repro-pack',
      exportedAt: '2026-11-28T00:00:00.000Z',
      environmentLabel: '',
      request: { method: 'GET', url: 'https://api.test' },
      capturedExecution: {
        status: 200,
        responseBody: over2mb,
        sentBody: ''
      }
    };
    const cappedHtml = bugReport.toStandaloneHtml(hugePack);
    assert.ok(cappedHtml.includes('...[truncado em 2 MB]'));
    const cappedOvo = JSON.parse(bugReport.toOvoReproJson(hugePack));
    assert.ok(cappedOvo.capturedExecution.responseBody.includes('...[truncado em 2 MB]'));
    assert.ok(Buffer.byteLength(cappedOvo.capturedExecution.responseBody, 'utf8') <= 2097152);
  });

  it('escapes all fields in toStandaloneHtml against XSS and emits zero <script> tags', () => {
    const xssPayload = '<script>alert(1)</script><img src=x onerror=alert(2)>"\'&';
    const jsUrl = 'javascript:alert(1)';
    const tab = makeSampleTab({
      name: xssPayload,
      url: jsUrl,
      headers: [{ key: `X-${xssPayload}`, value: xssPayload, enabled: true }],
      lastSentInspector: {
        resolvedUrl: jsUrl,
        resolvedHeaders: [{ key: `X-${xssPayload}`, value: xssPayload, enabled: true }],
        resolvedBody: { mode: 'raw', raw: xssPayload }
      },
      response: {
        status: 500,
        statusText: xssPayload,
        headers: { [`x-${xssPayload}`]: xssPayload },
        requestSent: { body: xssPayload },
        body: xssPayload
      },
      testResults: [
        { source: xssPayload, operator: '==', target: xssPayload, actual: xssPayload, passed: false }
      ],
      scriptConsoleLogs: [xssPayload]
    });

    const pack = bugReport.sanitizeExecution(tab, { environmentLabel: xssPayload });
    const html = bugReport.toStandaloneHtml(pack, { userNotes: xssPayload });

    assert.ok(!/<script\b/i.test(html), 'Standalone HTML must contain zero <script> tags');
    assert.ok(!/<[a-z][^>]*\sonerror\s*=/i.test(html), 'Standalone HTML must have no unescaped inline event handlers');
    assert.ok(!/<a\b[^>]*href\s*=\s*["']javascript:/i.test(html), 'Must never put untrusted URL in href');
    assert.ok(html.includes('content="default-src \'none\'; style-src \'unsafe-inline\';"'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'));
  });

  it('renders Markdown with failed assertions at top, Waterfall table, and <details> sections', () => {
    const pack = bugReport.sanitizeExecution(makeSampleTab({
      response: {
        status: 500,
        statusText: 'Internal Server Error',
        timeMs: 412,
        timings: { dnsMs: 4, connectMs: 18, tlsMs: null, ttfbMs: 350, downloadMs: 8, totalMs: 412 },
        headers: { 'content-type': 'application/json' },
        body: '{"err":"boom"}'
      }
    }));

    const md = bugReport.toMarkdown(pack, { userNotes: 'Reproduced on Staging' });
    const failIdx = md.indexOf('## Assertions Falhas');
    const waterfallIdx = md.indexOf('## Waterfall de Latência');
    const detailsIdx = md.indexOf('<details>');
    assert.ok(failIdx !== -1 && waterfallIdx !== -1 && detailsIdx !== -1);
    assert.ok(failIdx < waterfallIdx && waterfallIdx < detailsIdx, 'Failed assertions must appear before waterfall and details');
    assert.ok(md.includes('Reproduced on Staging'));
    assert.ok(md.includes('| 4 ms | 18 ms | — | 350 ms | 8 ms | 412 ms |'));
    assert.ok(md.includes('<summary>Request Enviada (Headers &amp; Body)</summary>'));
    assert.ok(md.includes('<summary>Resposta Recebida (Headers &amp; Body)</summary>'));
    assert.ok(md.includes('<summary>Console Logs (1)</summary>'));

    // Dynamic fencing when body contains triple backticks
    const backtickPack = bugReport.sanitizeExecution(makeSampleTab({
      response: { status: 500, body: 'text with ``` fenced block' }
    }));
    const backtickMd = bugReport.toMarkdown(backtickPack);
    assert.ok(backtickMd.includes('````'), 'Markdown must use longer fence when body contains ```');
  });

  it('handles missing/partial tab data and supports .reqdock repro-pack JSON roundtrip', () => {
    const minimal = bugReport.sanitizeExecution({});
    assert.equal(minimal.format, 'reqdock/v1');
    assert.equal(minimal.type, 'repro-pack');
    assert.equal(minimal.capturedExecution.status, 0);
    assert.deepEqual(minimal.capturedExecution.testResults, { assertions: [], captures: [] });

    const pack = bugReport.sanitizeExecution(makeSampleTab(), { environmentLabel: 'Staging' });
    const jsonText = bugReport.toOvoReproJson(pack);
    const parsed = JSON.parse(jsonText);

    assert.equal(parsed.format, 'reqdock/v1');
    assert.equal(parsed.type, 'repro-pack');
    assert.equal(parsed.environmentLabel, 'Staging');
    assert.equal(parsed.request.method, 'POST');
    assert.equal(parsed.capturedExecution.status, 500);
    assert.equal(parsed.capturedExecution.testResults.assertions.length, 2);
  });

  it('scrubs secrets and PII inside request.assertions, captures, preDbQueries, and postDbQueries', () => {
    const secret = 'db_secret_token_42';
    const tab = makeSampleTab({
      assertions: [
        { source: 'body', operator: 'contains', target: `${secret} qa@empresa.com`, enabled: true }
      ],
      captures: [
        { source: 'json.email', varName: 'userEmail', defaultValue: secret }
      ],
      preDbQueries: [
        { name: 'seed', connectionString: `postgres://admin:${secret}@db.internal/app`, sql: `SELECT * FROM users WHERE email = 'qa@empresa.com' AND tok = '${secret}'` }
      ],
      postDbQueries: [
        `DELETE FROM audit WHERE secret = '${secret}' AND cpf = '123.456.789-01'`
      ]
    });

    const pack = bugReport.sanitizeExecution(tab, {
      secretValues: [secret],
      maskPii: true
    });

    const reqJson = JSON.stringify(pack.request);
    assert.ok(!reqJson.includes(secret), 'Secret must not leak in request.assertions/captures/dbQueries');
    assert.ok(!reqJson.includes('qa@empresa.com'), 'Email PII must be masked in request fields');
    assert.ok(!reqJson.includes('123.456.789-01'), 'CPF PII must be masked in postDbQueries');
    assert.ok(pack.request.assertions[0].target.includes('[REDACTED_SECRET]'));
    assert.ok(pack.request.assertions[0].target.includes('***@***.***'));
    assert.ok(pack.request.preDbQueries[0].connectionString.includes('[REDACTED_SECRET]'));
    assert.ok(pack.request.postDbQueries[0].includes('***.***.***-**'));
  });

  it('completes maskPii in linear time (<100ms) on 200KB+ adversarial inputs without ReDoS and respects card boundaries', () => {
    // 13-digit valid Luhn masked, 20-digit hyphenated number NOT masked
    assert.equal(bugReport.maskPii('card=4000000000006'), 'card=****-****-****-****');
    assert.equal(bugReport.maskPii('id=4111-1111-1111-1111-0000'), 'id=4111-1111-1111-1111-0000');
    assert.equal(bugReport.maskPii('mail=user@a.com.12'), 'mail=***@***.***.12');

    const adversarialInputs = [
      ['200KB a', 'a'.repeat(200000)],
      ['200KB a@', 'a'.repeat(200000) + '@'],
      ['100KB domain dots', 'a@' + 'b.'.repeat(50000) + '!'],
      ['200KB hyphenated digits', '1-2-3-4-'.repeat(25000)],
      ['100KB unclosed {{', '{{'.repeat(50000)],
      ['200KB repeated {{a}}', '{{a}}'.repeat(40000)]
    ];

    for (const [label, input] of adversarialInputs) {
      const start = performance.now();
      const out = bugReport.maskPii(input);
      const elapsed = performance.now() - start;
      assert.equal(typeof out, 'string', `${label} must return string`);
      assert.ok(elapsed < 100, `${label} took ${elapsed.toFixed(2)}ms (expected < 100ms)`);
    }

    const base64Body = Buffer.alloc(192 * 1024, 0x61).toString('base64'); // ~256 KB base64
    const startPack = performance.now();
    const pack = bugReport.sanitizeExecution(
      makeSampleTab({ response: { status: 200, body: base64Body } }),
      { maskPii: true }
    );
    const packElapsed = performance.now() - startPack;
    assert.ok(pack.capturedExecution.responseBody.length > 0);
    assert.ok(packElapsed < 100, `256KB base64 sanitizeExecution took ${packElapsed.toFixed(2)}ms (expected < 100ms)`);
  });

  it('redacts URL-encoded secrets (upper/lower/+) and PII in urlencoded forms without corrupting [REDACTED_SECRET]', () => {
    const secret = 'sec$1/a b+c';
    const upperEnc = encodeURIComponent(secret);
    const lowerEnc = upperEnc.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
    const plusEnc = upperEnc.replace(/%20/g, '+');

    const tab = makeSampleTab({
      url: `https://api.test/v1?k=${upperEnc}&l=${lowerEnc}&p=${plusEnc}`,
      body: {
        mode: 'urlencoded',
        urlencoded: [
          { key: 'token', value: secret, enabled: true },
          { key: 'email', value: 'qa@empresa.com', enabled: true },
          { key: 'tpl', value: 'hello {{my_var}} world', enabled: true },
          { key: 'markerTest', value: 'SECRET', enabled: true }
        ]
      },
      lastSentInspector: null,
      response: {
        status: 500,
        requestSent: { body: '' },
        body: `leaked ${lowerEnc} and SECRET`
      }
    });

    const pack = bugReport.sanitizeExecution(tab, {
      secretValues: [secret, 'SECRET'],
      maskPii: true
    });

    const serialized = JSON.stringify(pack);
    assert.ok(!serialized.includes(secret), 'Raw secret must not leak');
    assert.ok(!serialized.includes(upperEnc), 'Uppercase encoded secret must not leak');
    assert.ok(!serialized.includes(lowerEnc), 'Lowercase encoded secret must not leak');
    assert.ok(!serialized.includes(plusEnc), 'Plus encoded secret must not leak');
    assert.ok(!serialized.includes('qa@empresa.com'), 'Raw email must not leak');
    assert.ok(!serialized.includes('qa%40empresa.com'), 'URL-encoded email must not leak');
    assert.ok(!serialized.includes('[REDACTED_[REDACTED_SECRET]]'), 'Single-pass replacement must not corrupt [REDACTED_SECRET]');
    assert.ok(pack.capturedExecution.sentBody.includes('token=[REDACTED_SECRET]'));
    assert.ok(pack.capturedExecution.sentBody.includes('email=***@***.***'));
    assert.ok(pack.capturedExecution.sentBody.includes('tpl=hello%20{{my_var}}%20world'));
    assert.ok(pack.capturedExecution.sentBody.includes('markerTest=[REDACTED_SECRET]'));
    assert.equal(pack.capturedExecution.responseBody, 'leaked [REDACTED_SECRET] and [REDACTED_SECRET]');
  });

  it('masks valid Luhn cards after hyphenated dates or space-separated numbers while keeping 20-digit IDs unmasked', () => {
    assert.equal(bugReport.maskPii('2026-11-28 4111-1111-1111-1111'), '2026-11-28 ****-****-****-****');
    assert.equal(bugReport.maskPii('2026 4111-1111-1111-1111'), '2026 ****-****-****-****');
    assert.equal(bugReport.maskPii('4111-1111-1111-1111 1234'), '****-****-****-**** 1234');
    assert.equal(bugReport.maskPii('4111-1111-1111-1111-0000'), '4111-1111-1111-1111-0000');

    const altSep200k = '1 2-3 4-'.repeat(25000);
    const start = performance.now();
    const out = bugReport.maskPii(altSep200k);
    const elapsed = performance.now() - start;
    assert.equal(out, altSep200k);
    assert.ok(elapsed < 100, `200KB alternating separators took ${elapsed.toFixed(2)}ms (expected < 100ms)`);
  });

  it('scrubs nested objects/arrays and error/message strings inside capturedExecution.testResults', () => {
    const secret = 'top_secret_999';
    const tab = makeSampleTab({
      testResults: {
        assertions: [
          {
            source: 'json.obj',
            operator: '==',
            target: { key: secret, list: ['qa@empresa.com'] },
            actual: { key: secret, nested: ['123.456.789-01'] },
            error: `Failed ${secret}`,
            message: 'Contact qa@empresa.com',
            passed: false
          }
        ],
        captures: [
          {
            varName: 'payload',
            value: { secretField: secret, email: 'qa@empresa.com', arr: [secret] },
            ok: true
          }
        ]
      }
    });

    const pack = bugReport.sanitizeExecution(tab, {
      secretValues: [secret],
      maskPii: true
    });

    const json = JSON.stringify(pack.capturedExecution.testResults);
    assert.ok(!json.includes(secret), 'Secret must not leak in nested testResults');
    assert.ok(!json.includes('qa@empresa.com'), 'Email must not leak in nested testResults');
    assert.ok(!json.includes('123.456.789-01'), 'CPF must not leak in nested testResults');
    assert.equal(pack.capturedExecution.testResults.assertions[0].target.key, '[REDACTED_SECRET]');
    assert.equal(pack.capturedExecution.testResults.assertions[0].target.list[0], '***@***.***');
    assert.equal(pack.capturedExecution.testResults.assertions[0].actual.nested[0], '***.***.***-**');
    assert.equal(pack.capturedExecution.testResults.assertions[0].error, 'Failed [REDACTED_SECRET]');
    assert.equal(pack.capturedExecution.testResults.assertions[0].message, 'Contact ***@***.***');
    assert.equal(pack.capturedExecution.testResults.captures[0].value.secretField, '[REDACTED_SECRET]');
    assert.equal(pack.capturedExecution.testResults.captures[0].value.email, '***@***.***');
  });

  it('scales linearly (<250ms at 880KB) in encodeUrlComponentPreservingMasks and maskPii on repeated tokens/separators', () => {
    const u220k = '[REDACTED_SECRET]{{x}}'.repeat(10000);
    const t0 = performance.now();
    const pack220k = bugReport.sanitizeExecution(
      makeSampleTab({
        body: { mode: 'urlencoded', urlencoded: [{ key: 'k', value: u220k, enabled: true }] },
        lastSentInspector: null,
        response: { status: 500, requestSent: { body: '' }, body: 'err' }
      }),
      { secretValues: ['SECRET'], maskPii: true, maxBodyBytes: 2097152 }
    );
    const elapsed220k = performance.now() - t0;
    assert.ok(elapsed220k < 100, `220KB urlencoded took ${elapsed220k.toFixed(2)}ms (expected < 100ms)`);
    assert.ok(!pack220k.capturedExecution.sentBody.includes('%5BREDACTED_SECRET%5D'));
    assert.ok(!pack220k.capturedExecution.sentBody.includes('%7B%7Bx%7D%7D'));

    const u880k = '[REDACTED_SECRET]{{x}}'.repeat(40000);
    const t1 = performance.now();
    const pack880k = bugReport.sanitizeExecution(
      makeSampleTab({
        body: { mode: 'urlencoded', urlencoded: [{ key: 'k', value: u880k, enabled: true }] },
        lastSentInspector: null,
        response: { status: 500, requestSent: { body: '' }, body: 'err' }
      }),
      { secretValues: ['SECRET'], maskPii: true, maxBodyBytes: 2097152 }
    );
    const elapsed880k = performance.now() - t1;
    assert.ok(elapsed880k < 250, `880KB urlencoded took ${elapsed880k.toFixed(2)}ms (expected < 250ms)`);
    assert.ok(!pack880k.capturedExecution.sentBody.includes('%5BREDACTED_SECRET%5D'));
    assert.ok(!pack880k.capturedExecution.sentBody.includes('%7B%7Bx%7D%7D'));

    const unclosedTpl = '{{'.repeat(50000);
    const tUnclosed = performance.now();
    const packUnclosed = bugReport.sanitizeExecution(
      makeSampleTab({
        body: { mode: 'urlencoded', urlencoded: [{ key: 'k', value: unclosedTpl, enabled: true }] },
        lastSentInspector: null,
        response: { status: 500, requestSent: { body: '' }, body: 'err' }
      }),
      { maskPii: true, maxBodyBytes: 2097152 }
    );
    const elapsedUnclosed = performance.now() - tUnclosed;
    assert.ok(elapsedUnclosed < 100, `100KB unclosed {{ urlencoded took ${elapsedUnclosed.toFixed(2)}ms (expected < 100ms)`);
    assert.ok(packUnclosed.capturedExecution.sentBody.startsWith('k=%7B%7B'));

    const cards896k = '2026-11-28 4111 1111 1111 1111 '.repeat(28000);
    const t2 = performance.now();
    const maskedCards = bugReport.maskPii(cards896k);
    const elapsedCards = performance.now() - t2;
    assert.ok(elapsedCards < 250, `896KB date+card maskPii took ${elapsedCards.toFixed(2)}ms (expected < 250ms)`);
    assert.ok(!maskedCards.includes('4111 1111 1111 1111'));
    assert.ok(maskedCards.includes('2026-11-28 ****-****-****-****'));

    const alt880k = '1 2-3 4-'.repeat(110000);
    const t3 = performance.now();
    const maskedAlt = bugReport.maskPii(alt880k);
    const elapsedAlt = performance.now() - t3;
    assert.ok(elapsedAlt < 250, `880KB alternating separators took ${elapsedAlt.toFixed(2)}ms (expected < 250ms)`);
    assert.equal(maskedAlt, alt880k);

    const tpl880k = '{{a}}'.repeat(176000);
    const t4 = performance.now();
    const maskedTpl = bugReport.maskPii(tpl880k);
    const elapsedTpl = performance.now() - t4;
    assert.ok(elapsedTpl < 250, `880KB {{a}} took ${elapsedTpl.toFixed(2)}ms (expected < 250ms)`);
    assert.equal(maskedTpl, tpl880k);
  });

  it('masks URL-encoded PII (%40 emails and + cards) in real http-engine requestSent.body and query URLs without throwing on malformed % sequences', () => {
    const sentUrlEncoded = new URLSearchParams([
      ['email', 'qa@empresa.com'],
      ['card', '4111 1111 1111 1111'],
      ['cpf', '123.456.789-01'],
      ['tpl', '{{keep_me}}']
    ]).toString();

    const tab = makeSampleTab({
      url: 'https://api.test/submit?email=qa%40empresa.com&card=4111+1111+1111+1111&bad=%E0%A4%A&pct=100%#frag=qa%40empresa.com',
      body: {
        mode: 'urlencoded',
        urlencoded: [
          { key: 'email', value: 'qa@empresa.com', enabled: true },
          { key: 'card', value: '4111 1111 1111 1111', enabled: true }
        ]
      },
      lastSentInspector: null,
      response: {
        status: 500,
        requestSent: {
          url: 'https://api.test/submit?email=qa%40empresa.com&card=4111+1111+1111+1111&bad=%ZZ',
          body: sentUrlEncoded
        },
        body: 'err'
      }
    });

    const pack = bugReport.sanitizeExecution(tab, { maskPii: true });
    for (const surface of [pack.capturedExecution.sentBody, pack.request.url, pack.capturedExecution.resolvedUrl]) {
      assert.ok(!surface.includes('qa@empresa.com'), `Raw email leaked in ${surface}`);
      assert.ok(!surface.includes('qa%40empresa.com'), `Encoded email leaked in ${surface}`);
      assert.ok(!surface.includes('4111 1111 1111 1111'), `Raw card leaked in ${surface}`);
      assert.ok(!surface.includes('4111+1111+1111+1111'), `Plus-encoded card leaked in ${surface}`);
      assert.ok(!surface.includes('123.456.789-01'), `CPF leaked in ${surface}`);
    }
    assert.ok(pack.capturedExecution.sentBody.includes('***@***.***'));
    assert.ok(pack.capturedExecution.sentBody.includes('****-****-****-****'));
    assert.ok(pack.capturedExecution.sentBody.includes('***.***.***-**'));
    assert.ok(pack.capturedExecution.sentBody.includes('{{keep_me}}'));
    assert.ok(pack.request.url.includes('bad=%E0%A4%A'));
    assert.ok(pack.request.url.includes('pct=100%'));
    assert.ok(pack.request.url.includes('#frag=***@***.***'));
    assert.ok(pack.capturedExecution.resolvedUrl.includes('bad=%ZZ'));

    // Also verify raw mode with urlencoded content-type and lone surrogate safety
    const rawFormPack = bugReport.sanitizeExecution(
      makeSampleTab({
        headers: [{ key: 'Content-Type', value: 'application/x-www-form-urlencoded', enabled: true }],
        body: { mode: 'raw', raw: 'email=qa%40empresa.com&card=4111+1111+1111+1111' },
        urlencoded: [],
        lastSentInspector: null,
        response: { status: 200, requestSent: { body: '' }, body: 'ok' }
      }),
      { maskPii: true }
    );
    assert.ok(!rawFormPack.request.body.raw.includes('qa%40empresa.com'));
    assert.ok(!rawFormPack.request.body.raw.includes('4111+1111+1111+1111'));
    assert.ok(rawFormPack.capturedExecution.sentBody.includes('***@***.***'));
    assert.ok(rawFormPack.capturedExecution.sentBody.includes('****-****-****-****'));

    const loneSurrogatePack = bugReport.sanitizeExecution(
      makeSampleTab({
        body: {
          mode: 'urlencoded',
          urlencoded: [{ key: 'k', value: 'qa@empresa.com\uD800', enabled: true }]
        },
        lastSentInspector: null,
        response: { status: 200, requestSent: { body: '' }, body: 'ok' }
      }),
      { maskPii: true }
    );
    assert.ok(loneSurrogatePack.capturedExecution.sentBody.includes('***@***.***'));
  });

  it('masks space-separated valid Luhn cards after hyphenated dates or numeric prefixes without masking >19-digit IDs', () => {
    assert.equal(bugReport.maskPii('2026-11-28 4111 1111 1111 1111'), '2026-11-28 ****-****-****-****');
    assert.equal(bugReport.maskPii('2026 4111 1111 1111 1111'), '2026 ****-****-****-****');
    assert.equal(bugReport.maskPii('Order 12 4111 1111 1111 1111'), 'Order 12 ****-****-****-****');
    assert.equal(bugReport.maskPii('99 4111 1111 1111 1111'), '99 ****-****-****-****');
    assert.equal(bugReport.maskPii('1-2 4111 1111 1111 1111'), '1-2 ****-****-****-****');
    assert.equal(bugReport.maskPii('2026-11-28 4111-1111-1111-1111'), '2026-11-28 ****-****-****-****');
    assert.equal(bugReport.maskPii('3782 822463 10005'), '****-****-****-****');
    assert.equal(bugReport.maskPii('4000 0000 0000 0000 006'), '****-****-****-****');
    // Boundary negatives that MUST remain unmasked
    assert.equal(bugReport.maskPii('4111 1111 1111 1111 0000'), '4111 1111 1111 1111 0000');
    assert.equal(bugReport.maskPii('4111-1111-1111-1111-0000'), '4111-1111-1111-1111-0000');
    assert.equal(bugReport.maskPii('4111-1111 1111-1111'), '4111-1111 1111-1111');
    assert.equal(bugReport.maskPii('4111-1111-1111-11111234'), '4111-1111-1111-11111234');
  });

  it('preserves {{...}} template tokens adjacent to emails, URLs, and CPFs without corrupting templates or skipping CPF masking', () => {
    assert.equal(bugReport.maskPii('{{token}}qa@empresa.com'), '{{token}}***@***.***');
    assert.equal(bugReport.maskPii('qa@empresa.com{{token}}'), '***@***.***{{token}}');
    assert.equal(bugReport.maskPii('{{token}}123.456.789-01'), '{{token}}***.***.***-**');
    assert.equal(bugReport.maskPii('123.456.789-01{{token}}'), '***.***.***-**{{token}}');
    assert.equal(bugReport.maskPii('https://{{user}}@api.test/v1'), 'https://{{user}}@api.test/v1');
    assert.equal(bugReport.maskPii('{{@Chain.json.field}}'), '{{@Chain.json.field}}');
    assert.equal(bugReport.maskPii('\uE000{{token}}qa@empresa.com\uE001'), '\uE000{{token}}***@***.***\uE001');
    assert.equal(bugReport.maskPii('__OVOTPL_0__ {{a}} 123.456.789-01'), '__OVOTPL_0__ {{a}} ***.***.***-**');
  });

  it('redacts JSON-escaped secrets containing quotes/backslashes/newlines across graphql, json, responseBody, and consoleLogs', () => {
    const secret = 'sec"quote\\slash\nline';
    const jsonEscaped = JSON.stringify(secret).slice(1, -1);

    const tabGraphql = makeSampleTab({
      body: {
        mode: 'graphql',
        graphqlQuery: `query { auth(k: "${jsonEscaped}") }`,
        graphqlVars: JSON.stringify({ token: secret })
      },
      lastSentInspector: null,
      response: {
        status: 500,
        requestSent: { body: '' },
        body: JSON.stringify({ error: secret })
      },
      scriptConsoleLogs: [
        { timestamp: 't', phase: 'post', level: 'ERROR', message: JSON.stringify({ leaked: secret }) }
      ]
    });

    const tabJson = makeSampleTab({
      body: {
        mode: 'json',
        raw: JSON.stringify({ token: secret })
      },
      lastSentInspector: null,
      response: {
        status: 500,
        requestSent: { body: JSON.stringify({ query: 'q', variables: { token: secret } }) },
        body: JSON.stringify({ error: secret })
      },
      scriptConsoleLogs: [
        { timestamp: 't', phase: 'post', level: 'ERROR', message: JSON.stringify({ leaked: secret }) }
      ]
    });

    for (const pack of [
      bugReport.sanitizeExecution(tabGraphql, { secretValues: [secret] }),
      bugReport.sanitizeExecution(tabJson, { secretValues: [secret] })
    ]) {
      const serialized = JSON.stringify(pack);
      assert.ok(!serialized.includes(secret), 'Raw secret must not leak');
      assert.ok(!serialized.includes(jsonEscaped), 'JSON-escaped secret must not leak');
      assert.ok(!serialized.includes('sec\\"quote'), 'Escaped quote fragment must not leak');
      assert.ok(!serialized.includes('quote\\\\slash'), 'Escaped backslash fragment must not leak');
      assert.ok(pack.capturedExecution.sentBody.includes('[REDACTED_SECRET]'));
      assert.ok(pack.capturedExecution.responseBody.includes('[REDACTED_SECRET]'));
      assert.ok(pack.capturedExecution.consoleLogs[0].message.includes('[REDACTED_SECRET]'));
    }
    const gqlPack = bugReport.sanitizeExecution(tabGraphql, { secretValues: [secret] });
    assert.ok(gqlPack.request.body.graphqlVars.includes('[REDACTED_SECRET]'));
  });

  it('scrubs formdata fileName, handles email userinfo in URLs, and guards __proto__ in responseHeaders and consoleLogs', () => {
    const secret = 'file_secret_77';
    const tab = makeSampleTab({
      url: 'https://qa@empresa.com:my_pass@api.test/v1',
      body: {
        mode: 'formdata',
        formdata: [
          {
            key: 'doc',
            type: 'file',
            fileName: `123.456.789-01-${secret}.pdf`,
            fileContentType: `application/${secret}`,
            fileBase64: 'AAAA',
            enabled: true
          }
        ]
      },
      lastSentInspector: {
        resolvedUrl: 'https://{{user}}@api.test/v1'
      },
      response: {
        status: 500,
        headers: JSON.parse('{"__proto__":["qa@empresa.com"],"x-ok":"1"}'),
        requestSent: { body: '' },
        body: 'err'
      },
      scriptConsoleLogs: [
        JSON.parse(`{"__proto__":{"polluted":true},"phase":"folder-${secret}","level":"INFO","message":"ok","extra":"qa@empresa.com"}`)
      ]
    });

    const pack = bugReport.sanitizeExecution(tab, {
      secretValues: [secret, 'my_pass'],
      maskPii: true
    });

    assert.equal(({}).polluted, undefined);
    assert.equal(Object.getPrototypeOf(pack.capturedExecution.responseHeaders), Object.prototype);
    assert.equal(pack.capturedExecution.responseHeaders['x-ok'], '1');
    assert.equal(pack.request.body.formdata[0].fileBase64, undefined);
    assert.ok(!pack.request.body.formdata[0].fileName.includes(secret));
    assert.ok(!pack.request.body.formdata[0].fileName.includes('123.456.789-01'));
    assert.ok(!pack.request.body.formdata[0].fileContentType.includes(secret));
    assert.ok(!pack.capturedExecution.sentBody.includes(secret));
    assert.ok(!pack.capturedExecution.sentBody.includes('123.456.789-01'));
    assert.equal(pack.request.url, 'https://[REDACTED]:[REDACTED]@api.test/v1');
    assert.equal(pack.capturedExecution.resolvedUrl, 'https://{{user}}@api.test/v1');
    assert.ok(!pack.capturedExecution.consoleLogs[0].phase.includes(secret));
    assert.equal(pack.capturedExecution.consoleLogs[0].extra, '***@***.***');
  });

  it('includes wire-injected Authorization from res.requestSent.headers when lastSentInspector.resolvedHeaders omits it or is empty', () => {
    const wireJwt = 'eyJhbGciOiJIUzI1NiJ9.wire_payload.wire_sig_999';

    // Case 1: lastSentInspector.resolvedHeaders omits Authorization while res.requestSent.headers has wire-injected Authorization
    const tabPartialInspector = makeSampleTab({
      headers: [{ key: 'X-Custom', value: 'custom-1', enabled: true }],
      auth: { type: 'bearer', token: wireJwt },
      lastSentInspector: {
        timestamp: '2026-11-28T03:00:00.000Z',
        resolvedUrl: 'https://api.test/v1',
        resolvedHeaders: [
          { key: 'X-Custom', value: 'custom-1', enabled: true },
          { key: 'X-Inspector-Only', value: 'insp-1', enabled: true }
        ]
      },
      response: {
        status: 500,
        headers: { 'content-type': 'application/json' },
        requestSent: {
          headers: {
            'x-custom': 'custom-1',
            'x-wire-only': 'wire-1',
            authorization: `Bearer ${wireJwt}`
          },
          body: ''
        },
        body: '{"error":"fail"}'
      }
    });

    const pack1 = bugReport.sanitizeExecution(tabPartialInspector);
    const authHdr1 = pack1.capturedExecution.sentHeaders.find((h) => h.key.toLowerCase() === 'authorization');
    assert.ok(authHdr1, 'Wire-injected Authorization must be present in sentHeaders');
    assert.equal(authHdr1.value, '[REDACTED]');
    assert.ok(pack1.capturedExecution.sentHeaders.some((h) => h.key.toLowerCase() === 'x-wire-only' && h.value === 'wire-1'));
    assert.ok(pack1.capturedExecution.sentHeaders.some((h) => h.key.toLowerCase() === 'x-inspector-only' && h.value === 'insp-1'));
    assert.ok(!JSON.stringify(pack1).includes(wireJwt), 'Wire JWT must never leak in repro-pack');
    assert.ok(!bugReport.toMarkdown(pack1).includes(wireJwt), 'Wire JWT must never leak in Markdown');
    assert.ok(!bugReport.toStandaloneHtml(pack1).includes(wireJwt), 'Wire JWT must never leak in HTML');

    // Case 2: lastSentInspector.resolvedHeaders is empty [] while res.requestSent.headers has wire-injected Authorization
    const tabEmptyInspector = makeSampleTab({
      headers: [],
      auth: { type: 'bearer', token: wireJwt },
      lastSentInspector: {
        timestamp: '2026-11-28T03:00:00.000Z',
        resolvedUrl: 'https://api.test/v1',
        resolvedHeaders: []
      },
      response: {
        status: 500,
        headers: { 'content-type': 'application/json' },
        requestSent: {
          headers: {
            Authorization: `Bearer ${wireJwt}`,
            'X-Wire-Id': 'w-42'
          },
          body: ''
        },
        body: '{"error":"fail"}'
      }
    });

    const pack2 = bugReport.sanitizeExecution(tabEmptyInspector);
    const authHdr2 = pack2.capturedExecution.sentHeaders.find((h) => h.key.toLowerCase() === 'authorization');
    assert.ok(authHdr2, 'Wire-injected Authorization must not be shadowed by empty resolvedHeaders []');
    assert.equal(authHdr2.value, '[REDACTED]');
    assert.ok(pack2.capturedExecution.sentHeaders.some((h) => h.key === 'X-Wire-Id' && h.value === 'w-42'));
    assert.ok(!JSON.stringify(pack2).includes(wireJwt));
  });
});
