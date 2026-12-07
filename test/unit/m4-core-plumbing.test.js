'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');

function loadClassicScriptIntoContext(ctx, relPath) {
  const code = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  vm.runInContext(code, ctx, { filename: relPath });
}

describe('M4 index.html & classic script load order', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');

  it('loads M2/M3 lib scripts after lib/workspace-search.js and before core/state.js and M5 features after core/layout.js', () => {
    const schemaIdx = html.indexOf('<script src="lib/schema-ir.js"></script>');
    const wsIdx = html.indexOf('<script src="lib/workspace-search.js"></script>');
    const bugIdx = html.indexOf('<script src="lib/bug-report.js"></script>');
    const perfIdx = html.indexOf('<script src="lib/perf-trend.js"></script>');
    const driftIdx = html.indexOf('<script src="lib/contract-drift.js"></script>');
    const httpIdx = html.indexOf('<script src="lib/http-formats.js"></script>');
    const stateIdx = html.indexOf('<script src="core/state.js"></script>');
    const layoutIdx = html.indexOf('<script src="core/layout.js"></script>');

    assert.ok(schemaIdx > 0 && wsIdx > schemaIdx);
    assert.ok(bugIdx > wsIdx && bugIdx < stateIdx);
    assert.ok(perfIdx > wsIdx && perfIdx < stateIdx);
    assert.ok(driftIdx > wsIdx && driftIdx < stateIdx);
    assert.ok(httpIdx > wsIdx && httpIdx < stateIdx);

    // M5 UI features must be loaded after core/layout.js
    assert.ok(html.indexOf('<script src="features/bug-report-ui.js"></script>') > layoutIdx);
    assert.ok(html.indexOf('<script src="features/jwt-studio-ui.js"></script>') > layoutIdx);
    assert.ok(html.indexOf('<script src="features/perf-budget-ui.js"></script>') > layoutIdx);
    assert.ok(html.indexOf('<script src="features/contract-drift-ui.js"></script>') > layoutIdx);
  });

  it('updates #importFileInput accept and #codegenLangSelect options while preserving CSP & DOM IDs', () => {
    assert.match(html, /script-src 'self'/);
    assert.match(html, /id="importFileInput"[^>]*accept="[^"]*\.http[^"]*\.rest/);
    assert.match(html, /<select id="codegenLangSelect"[\s\S]*?<option value="http">VS Code \/ JetBrains \(\.http\)<\/option>/);
    for (const id of [
      'reqUrl',
      'jwtInspectorBox',
      'jwtStatusBadge',
      'jwtHeaderPre',
      'jwtPayloadPre',
      'req-tab-tests',
      'assertionsTable',
      'responseMeta',
      'resGenerateMenuSlot',
      'responseBodyPre',
      'importFileInput',
      'codegenLangSelect'
    ]) {
      assert.ok(html.includes(`id="${id}"`), `missing preserved DOM id="${id}"`);
    }
  });

  it('loads M2/M3 libs and core modules together in classic global scope with zero duplicate declaration errors', () => {
    const listeners = {};
    const noopEl = () => ({
      value: '',
      textContent: '',
      innerHTML: '',
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener() {},
      appendChild() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      style: {}
    });
    const sandbox = {
      console,
      setTimeout,
      clearTimeout,
      TextEncoder,
      TextDecoder,
      URL,
      structuredClone,
      localStorage: { getItem: () => null, setItem() {} },
      window: {
        pm: { sdk: { IPC: { invoke: async () => ({}), subscribe() {} } } },
        CDO: {},
        addEventListener(type, fn) {
          listeners[type] = listeners[type] || [];
          listeners[type].push(fn);
        }
      },
      document: {
        readyState: 'complete',
        documentElement: { setAttribute() {} },
        getElementById: noopEl,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: noopEl,
        addEventListener() {}
      },
      IPC: { invoke: async () => ({}) }
    };
    sandbox.globalThis = sandbox;
    sandbox.window.window = sandbox.window;
    const ctx = vm.createContext(sandbox);

    for (const rel of [
      'renderer/lib/hooks.js',
      'renderer/lib/escape.js',
      'renderer/lib/interpolate.js',
      'renderer/lib/schema-ir.js',
      'renderer/lib/bug-report.js',
      'renderer/lib/perf-trend.js',
      'renderer/lib/contract-drift.js',
      'renderer/lib/http-formats.js',
      'renderer/core/state.js',
      'renderer/core/tabs.js',
      'renderer/core/importer.js',
      'renderer/core/exporter.js',
      'renderer/core/executor.js',
      'renderer/core/request-editor.js',
      'renderer/core/sidebar.js'
    ]) {
      loadClassicScriptIntoContext(ctx, rel);
    }

    assert.ok(sandbox.CDO.bugReport);
    assert.ok(sandbox.CDO.perfTrend);
    assert.ok(sandbox.CDO.contractDrift);
    assert.ok(sandbox.CDO.httpFormats);
    assert.ok(sandbox.CDO.core.executor);
    assert.ok(sandbox.CDO.importer);
    assert.ok(sandbox.CDO.exporter);
  });
});

describe('F-22 Renderer Core Sync (executor.js & request-editor.js)', () => {
  const coreState = require('../../renderer/core/state');
  const executor = require('../../renderer/core/executor');

  it('resolves sizeBytes with explicit 0 preservation and UTF-8 body fallback', () => {
    assert.equal(executor.resolveResponseSourceValue(null, null, 'sizeBytes'), undefined);
    assert.equal(executor.resolveResponseSourceValue({ sizeBytes: 0, body: 'abc' }, null, 'sizeBytes'), 0);
    assert.equal(executor.resolveResponseSourceValue({ sizeBytes: 42, body: 'abc' }, null, 'sizeBytes'), 42);
    assert.equal(executor.resolveResponseSourceValue({ body: 'olá' }, null, 'sizeBytes'), 4);
    assert.equal(executor.resolveResponseSourceValue({ body: '' }, null, 'sizeBytes'), 0);
    assert.equal(executor.resolveResponseSourceValue({ body: null }, null, 'sizeBytes'), 0);
  });

  it('resolves timings.* before parsedJson fallback, preserves 0, and maps null/unknown to undefined', () => {
    const response = {
      timings: { dnsMs: 0, connectMs: 4, tlsMs: null, ttfbMs: 25, downloadMs: 2, totalMs: 31 }
    };
    const parsedJson = { timings: { dnsMs: 999, ttfbMs: 999 } };

    assert.equal(executor.resolveResponseSourceValue(response, parsedJson, 'timings.dnsMs'), 0);
    assert.equal(executor.resolveResponseSourceValue(response, parsedJson, 'timings.connectMs'), 4);
    assert.equal(executor.resolveResponseSourceValue(response, parsedJson, 'timings.tlsMs'), undefined);
    assert.equal(executor.resolveResponseSourceValue(response, parsedJson, 'timings.ttfbMs'), 25);
    assert.equal(executor.resolveResponseSourceValue(response, parsedJson, 'timings.downloadMs'), 2);
    assert.equal(executor.resolveResponseSourceValue(response, parsedJson, 'timings.totalMs'), undefined);
    assert.equal(executor.resolveResponseSourceValue(response, parsedJson, 'timings.unknown'), undefined);
  });

  it('evaluates <= and >= with strict finite-number validation (rejects NaN/empty/null/boolean/Infinity)', async () => {
    globalThis.interpolateVariables = (v) => String(v ?? '');
    globalThis.executeDeclarativeDbSteps = async () => ({ assertions: [], captures: [] });

    const tab = {
      assertions: [
        { source: 'sizeBytes', operator: '<=', target: '10', enabled: true },
        { source: 'sizeBytes', operator: '>=', target: '10', enabled: true },
        { source: 'timings.ttfbMs', operator: '>=', target: '15', enabled: true },
        { source: 'timings.tlsMs', operator: '<=', target: '100', enabled: true },
        { source: 'timings.tlsMs', operator: '>=', target: '0', enabled: true },
        { source: 'json.emptyStr', operator: '<=', target: '100', enabled: true },
        { source: 'json.boolFalse', operator: '>=', target: '0', enabled: true },
        { source: 'json.inf', operator: '>', target: '0', enabled: true },
        { source: 'sizeBytes', operator: '<=', target: 'not-a-number', enabled: true }
      ],
      captures: []
    };

    const response = {
      status: 200,
      timeMs: 20,
      sizeBytes: 10,
      timings: { ttfbMs: 15, tlsMs: null },
      body: JSON.stringify({ emptyStr: '', boolFalse: false, inf: Infinity })
    };

    await executor.evaluateAssertionsAndCaptures(tab, response);
    const out = tab.testResults.assertions;
    assert.equal(out.length, 9);
    assert.equal(out[0].passed, true);  // 10 <= 10
    assert.equal(out[1].passed, true);  // 10 >= 10
    assert.equal(out[2].passed, true);  // 15 >= 15
    assert.equal(out[3].passed, false); // undefined <= 100
    assert.equal(out[4].passed, false); // undefined >= 0
    assert.equal(out[5].passed, false); // "" <= 100
    assert.equal(out[6].passed, false); // false >= 0
    assert.equal(out[7].passed, false); // null (from JSON Infinity) > 0
    assert.equal(out[8].passed, false); // 10 <= not-a-number
    assert.ok(coreState.state);
  });

  it('request-editor.js includes >= operator and sizeBytes/timings.ttfbMs source hint', () => {
    const src = fs.readFileSync(path.join(ROOT, 'renderer', 'core', 'request-editor.js'), 'utf8');
    assert.match(src, /\['==', '!=', '<', '<=', '>', '>=', 'contains', 'exists'\]/);
    assert.match(src, /sizeBytes \| timings\.ttfbMs/);
  });
});

describe('F-03 learnedSchemaIr persistence across core modules', () => {
  const coreState = require('../../renderer/core/state');
  const coreTabs = require('../../renderer/core/tabs');
  const coreReqEditor = require('../../renderer/core/request-editor');

  globalThis.uid = coreState.uid;
  globalThis.createBlankTab = coreTabs.createBlankTab;
  globalThis.syncParamsFromUrl = coreReqEditor.syncParamsFromUrl;
  globalThis.syncUrlFromParams = coreReqEditor.syncUrlFromParams;
  globalThis.interpolateVariables = (v) => String(v ?? '');

  const importer = require('../../renderer/core/importer');
  const exporter = require('../../renderer/core/exporter');

  const sampleSchema = {
    status: 200,
    updatedAt: '2026-11-28T03:00:00.000Z',
    ir: { kind: 'object', fields: [{ name: 'id', type: 'integer' }] }
  };

  it('createBlankTab normalizes learnedSchemaIr to plain-object or null', () => {
    const t1 = coreTabs.createBlankTab({ learnedSchemaIr: sampleSchema });
    assert.deepEqual(t1.learnedSchemaIr, sampleSchema);
    assert.notEqual(t1.learnedSchemaIr, sampleSchema);

    const tArr = coreTabs.createBlankTab({ learnedSchemaIr: ['bad'] });
    assert.equal(tArr.learnedSchemaIr, null);

    const tStr = coreTabs.createBlankTab({ learnedSchemaIr: 'bad' });
    assert.equal(tStr.learnedSchemaIr, null);
  });

  it('exporter.generateOvoContent and importer.parseOvoFile roundtrip learnedSchemaIr cleanly', () => {
    const tab = coreTabs.createBlankTab({ name: 'ContractReq', url: 'https://api.test/v1', learnedSchemaIr: sampleSchema });
    const ovoText = exporter.generateOvoContent(tab);
    const parsed = JSON.parse(ovoText);
    assert.deepEqual(parsed.request.learnedSchemaIr, sampleSchema);

    const reimported = importer.parseOvoFile(ovoText);
    assert.equal(reimported.kind, 'request');
    assert.deepEqual(reimported.tab.learnedSchemaIr, sampleSchema);

    // Array or legacy omitted learnedSchemaIr normalizes to null
    const colParsed = importer.parseOvoFile(JSON.stringify({
      format: 'reqdock/v1',
      type: 'collection',
      collection: {
        name: 'C',
        items: [
          { name: 'Valid', learnedSchemaIr: sampleSchema },
          { name: 'Arr', learnedSchemaIr: [1, 2] },
          { name: 'Legacy' }
        ]
      }
    }));
    assert.deepEqual(colParsed.collection.items[0].learnedSchemaIr, sampleSchema);
    assert.equal(colParsed.collection.items[1].learnedSchemaIr, null);
    assert.equal(colParsed.collection.items[2].learnedSchemaIr, null);

    const wsParsed = importer.parseOvoFile(JSON.stringify({
      format: 'reqdock/v1',
      type: 'workspace',
      collections: [{ name: 'W', items: [{ name: 'Bad', learnedSchemaIr: ['x'] }] }]
    }));
    assert.equal(wsParsed.collections[0].items[0].learnedSchemaIr, null);
  });

  it('sidebar.openRequestInTab and syncTabBackToCollectionItem preserve learnedSchemaIr and default to null', async () => {
    const ctx = vm.createContext({
      console,
      structuredClone,
      state: {
        tabs: [],
        activeTabId: null,
        collections: [{ id: 'col_1', items: [{ id: 'req_1', name: 'R1', learnedSchemaIr: sampleSchema }] }],
        collapsedCollections: {},
        collapsedFolders: {},
        settings: {}
      },
      createBlankTab: coreTabs.createBlankTab,
      renderAll() {},
      saveSessionState() {},
      emitAppHook() {},
      schedulePersistStore: async () => {},
      uid: coreState.uid,
      window: { CDO: {} }
    });
    loadClassicScriptIntoContext(ctx, 'renderer/core/sidebar.js');

    ctx.openRequestInTab(ctx.state.collections[0].items[0], 'col_1');
    assert.equal(ctx.state.tabs.length, 1);
    assert.deepEqual(ctx.state.tabs[0].learnedSchemaIr, sampleSchema);

    ctx.state.tabs[0].learnedSchemaIr = ['invalid-array'];
    await ctx.syncTabBackToCollectionItem(ctx.state.tabs[0]);
    assert.equal(ctx.state.collections[0].items[0].learnedSchemaIr, null);
  });
});

describe('F-02 repro-pack import, sanitization & Ctrl+Shift+B shortcut', () => {
  const coreState = require('../../renderer/core/state');
  const coreTabs = require('../../renderer/core/tabs');
  const coreReqEditor = require('../../renderer/core/request-editor');

  globalThis.uid = coreState.uid;
  globalThis.createBlankTab = coreTabs.createBlankTab;
  globalThis.syncParamsFromUrl = coreReqEditor.syncParamsFromUrl;
  globalThis.syncUrlFromParams = coreReqEditor.syncUrlFromParams;
  globalThis.interpolateVariables = (v) => String(v ?? '');

  const importer = require('../../renderer/core/importer');
  const exporter = require('../../renderer/core/exporter');

  it('exporter redacts session headers and requestSent headers in history', () => {
    const headers = exporter.sanitizeHeadersForExport([
      { key: 'X-Session-Id', value: 'sess_123', enabled: true },
      { key: 'Session', value: 'abc', enabled: true },
      { key: 'Accept', value: 'application/json', enabled: true }
    ]);
    assert.equal(headers[0].value, '');
    assert.equal(headers[1].value, '');
    assert.equal(headers[2].value, 'application/json');

    const hist = exporter.sanitizeHistoryForExport([
      {
        headers: [{ key: 'Authorization', value: 'Bearer xyz', enabled: true }],
        requestSent: {
          resolvedHeaders: [{ key: 'X-Session-Token', value: 'secret-sess', enabled: true }],
          headers: { Cookie: 'a=1', Accept: 'application/json' }
        }
      }
    ]);
    assert.equal(hist[0].headers[0].value, '');
    assert.equal(hist[0].requestSent.resolvedHeaders[0].value, '');
    assert.equal(hist[0].requestSent.headers.Cookie, '');
    assert.equal(hist[0].requestSent.headers.Accept, 'application/json');
  });

  it('importer.parseOvoFile imports type repro-pack with array or object testResults and rejects invalid request', () => {
    const invalid = importer.parseOvoFile(JSON.stringify({
      format: 'reqdock/v1',
      type: 'repro-pack',
      request: null
    }));
    assert.equal(invalid, null);

    const reproArrayTests = {
      format: 'reqdock/v1',
      type: 'repro-pack',
      exportedAt: '2026-11-28T03:00:00.000Z',
      environmentLabel: 'Staging',
      request: {
        name: 'Checkout Crash',
        method: 'POST',
        url: 'https://api.test/orders',
        headers: [{ key: 'X-Trace', value: 't1', enabled: true }],
        auth: { type: 'none' },
        body: { mode: 'json', raw: '{"id":1}' }
      },
      capturedExecution: {
        timestamp: '2026-11-28T02:59:50.000Z',
        resolvedUrl: 'https://api.test/orders',
        status: 500,
        statusText: 'Internal Server Error',
        timeMs: 320,
        timings: { dnsMs: 1, connectMs: 2, ttfbMs: 310, downloadMs: 7 },
        sentHeaders: [{ key: 'X-Trace', value: 't1' }],
        sentBody: '{"id":1}',
        responseHeaders: { 'content-type': 'application/json' },
        responseBody: '{"error":"olá"}',
        testResults: [{ source: 'status', operator: '==', target: '200', actual: '500', passed: false }],
        consoleLogs: ['line 1']
      }
    };

    const res = importer.parseOvoFile(JSON.stringify(reproArrayTests));
    assert.equal(res.kind, 'repro-pack');
    assert.equal(res.environmentLabel, 'Staging');
    assert.equal(res.tab.collectionId, null);
    assert.equal(res.tab.collectionItemId, null);
    assert.deepEqual(res.tab.params, []);
    assert.equal(res.tab.response.ok, true);
    assert.equal(res.tab.response.status, 500);
    assert.equal(res.tab.response.sizeBytes, Buffer.byteLength('{"error":"olá"}', 'utf8'));
    assert.equal(res.tab.lastSentInspector.resolvedUrl, 'https://api.test/orders');
    assert.deepEqual(res.tab.testResults, {
      assertions: [{ source: 'status', operator: '==', target: '200', actual: '500', passed: false }],
      captures: []
    });
    assert.equal(res.tab.scriptConsoleLogs.length, 1);
    assert.equal(res.tab.scriptConsoleLogs[0].message, 'line 1');

    // Object shape testResults + status 0
    const reproObjTests = structuredClone(reproArrayTests);
    reproObjTests.capturedExecution.status = 0;
    reproObjTests.capturedExecution.testResults = {
      assertions: [{ source: 'status', operator: '==', target: '200', actual: '0', passed: false }],
      captures: [{ source: 'json.id', varName: 'id', value: '1', ok: true }]
    };
    const res2 = importer.parseOvoFile(JSON.stringify(reproObjTests));
    assert.equal(res2.tab.response.ok, false);
    assert.equal(res2.tab.testResults.assertions.length, 1);
    assert.equal(res2.tab.testResults.captures.length, 1);
  });

  it('keyboard-shortcuts.js binds Ctrl+Shift+B without pre-registering response.bugReport or throwing before M5', () => {
    const keydownListeners = [];
    const warnings = [];
    const sandbox = {
      console: { warn: (...a) => warnings.push(a.join(' ')), error: () => {} },
      navigator: { platform: 'Win32' },
      MutationObserver: class { observe() {} },
      CDO: {
        app: { isElectron: true, state: { settings: { keybindings: {} }, tabs: [] } }
      },
      addEventListener(type, fn) {
        if (type === 'keydown') keydownListeners.push(fn);
      },
      document: {
        readyState: 'complete',
        getElementById: () => null,
        addEventListener() {}
      }
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);

    loadClassicScriptIntoContext(ctx, 'renderer/lib/command-registry.js');
    loadClassicScriptIntoContext(ctx, 'renderer/lib/shortcuts.js');
    loadClassicScriptIntoContext(ctx, 'renderer/features/keyboard-shortcuts.js');

    const reg = sandbox.window.CDO.commands;
    assert.equal(reg.get('response.bugReport'), null);

    // Pressing Ctrl+Shift+B before M5 registers the command must NOT throw
    let prevented = false;
    keydownListeners[0]({
      key: 'B',
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      metaKey: false,
      defaultPrevented: false,
      target: { tagName: 'BODY' },
      preventDefault() { prevented = true; }
    });
    assert.equal(prevented, false);
    assert.ok(warnings.some((w) => w.includes('response.bugReport')));

    // M5 registration must succeed without "duplicate command id"
    let ran = false;
    reg.register({
      id: 'response.bugReport',
      title: '🐞 Reportar Bug (Bug Report Pack)',
      category: 'Resposta',
      defaultKeys: 'Ctrl+Shift+B',
      run: () => { ran = true; }
    });

    keydownListeners[0]({
      key: 'B',
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      metaKey: false,
      defaultPrevented: false,
      target: { tagName: 'INPUT' },
      preventDefault() { prevented = true; }
    });
    assert.equal(ran, true);
    assert.equal(prevented, true);
  });
});

describe('M4 Remediation: .reqdock & .http secret scrubbing and repro-pack normalization', () => {
  const coreState = require('../../renderer/core/state');
  const coreTabs = require('../../renderer/core/tabs');
  const coreReqEditor = require('../../renderer/core/request-editor');

  globalThis.uid = coreState.uid;
  globalThis.createBlankTab = coreTabs.createBlankTab;
  globalThis.syncParamsFromUrl = coreReqEditor.syncParamsFromUrl;
  globalThis.syncUrlFromParams = coreReqEditor.syncUrlFromParams;
  globalThis.interpolateVariables = (v) => String(v ?? '');

  const importer = require('../../renderer/core/importer');
  const exporter = require('../../renderer/core/exporter');

  function makeBlobDomHarness() {
    const downloads = [];
    const prevDoc = globalThis.document;
    const prevBlob = globalThis.Blob;
    const prevUrl = globalThis.URL;

    globalThis.Blob = class MockBlob {
      constructor(parts) {
        this.text = parts.join('');
      }
    };
    globalThis.URL = {
      createObjectURL: (blob) => blob.text,
      revokeObjectURL: () => {}
    };
    globalThis.document = {
      getElementById: () => ({ textContent: '' }),
      createElement: () => ({
        href: '',
        download: '',
        click() {
          downloads.push({ filename: this.download, content: this.href });
        }
      })
    };

    return {
      downloads,
      restore() {
        globalThis.document = prevDoc;
        globalThis.Blob = prevBlob;
        globalThis.URL = prevUrl;
      }
    };
  }

  it('generateOvoContent, exportCollectionAsOvo, and exportWorkspaceAsOvo scrub response headers, cookies, requestSent, and all secret:true vars while preserving {{vault.*}}', () => {
    const prevState = globalThis.state;
    const dom = makeBlobDomHarness();
    try {
      globalThis.state = {
        settings: { theme: 'dark', activeProfileId: '' },
        profiles: [
          {
            id: 'prof_1',
            name: 'Staging',
            variables: [
              { key: 'prof_secret', value: 'PROF_SECRET_999', enabled: true, secret: true },
              { key: 'api_key', value: 'api_key', enabled: true, secret: true }
            ]
          }
        ],
        collections: [
          {
            id: 'col_sec',
            name: 'SecretCol',
            auth: { type: 'bearer', token: 'col-bearer-token' },
            variables: [
              { key: 'col_secret', value: 'COL_SECRET_777', enabled: true, secret: true },
              { key: 'base_url', value: 'https://api.test', enabled: true, secret: false }
            ],
            items: [
              {
                id: 'item_1',
                name: 'Leak Check',
                method: 'POST',
                url: '{{base_url}}/v1?vault={{vault.api_key}}&leak=COL_SECRET_777',
                params: [{ key: 'p', value: 'PROF_SECRET_999', enabled: true }],
                headers: [
                  { key: 'Authorization', value: 'Bearer sk_live_SECRET_999', enabled: true },
                  { key: 'X-Vault', value: '{{vault.api_key}}', enabled: true }
                ],
                auth: { type: 'bearer', token: 'sk_live_SECRET_999' },
                body: { mode: 'json', raw: '{"prof":"PROF_SECRET_999","tpl":"{{col_secret}}"}' },
                history: [
                  {
                    id: 'hist_1',
                    url: 'https://api.test/v1?leak=COL_SECRET_777',
                    resolvedUrl: 'https://api.test/v1?p=PROF_SECRET_999&c=COL_SECRET_777',
                    headers: [{ key: 'Authorization', value: 'Bearer sk_live_SECRET_999', enabled: true }],
                    auth: { type: 'bearer', token: 'sk_live_SECRET_999' },
                    body: { mode: 'json', raw: '{"secret":"PROF_SECRET_999"}' },
                    requestSent: {
                      resolvedUrl: 'https://api.test/v1?p=PROF_SECRET_999',
                      resolvedHeaders: [{ key: 'X-Session-Token', value: 'sess_SECRET_222', enabled: true }],
                      resolvedAuth: { type: 'bearer', token: 'sk_live_SECRET_999' },
                      resolvedBody: { mode: 'json', raw: '{"c":"COL_SECRET_777"}' }
                    },
                    response: {
                      status: 200,
                      headers: {
                        'set-cookie': ['sid=SECRET_COOKIE_111; HttpOnly'],
                        'x-api-key': 'raw-api-key-123',
                        'x-debug-echo': 'PROF_SECRET_999'
                      },
                      cookies: [
                        { name: 'sid', value: 'SECRET_COOKIE_111', raw: 'sid=SECRET_COOKIE_111; HttpOnly', header: 'Set-Cookie: sid=SECRET_COOKIE_111' }
                      ],
                      requestSent: {
                        method: 'POST',
                        url: 'https://api.test/v1?p=PROF_SECRET_999',
                        headers: {
                          Authorization: 'Bearer sk_live_SECRET_999',
                          'X-API-Key': 'raw-api-key-123',
                          'X-Session-Token': 'sess_SECRET_222',
                          Cookie: 'sid=SECRET_COOKIE_111',
                          'X-Plain': 'COL_SECRET_777'
                        },
                        resolvedHeaders: [{ key: 'X-Token', value: 'tok-xyz', enabled: true }],
                        resolvedAuth: { type: 'apikey', keyName: 'X-API-Key', keyValue: 'raw-api-key-123' },
                        body: '{"p":"PROF_SECRET_999","c":"COL_SECRET_777"}'
                      },
                      body: '{"echo":"PROF_SECRET_999","col":"COL_SECRET_777"}'
                    }
                  }
                ]
              }
            ]
          }
        ]
      };

      const col = globalThis.state.collections[0];
      const tab = coreTabs.createBlankTab({
        ...col.items[0],
        collectionId: 'col_sec',
        collectionItemId: 'item_1'
      });

      const tabOvoText = exporter.generateOvoContent(tab);
      exporter.exportCollectionAsOvo(col);
      exporter.exportWorkspaceAsOvo();

      assert.equal(dom.downloads.length, 2);
      const colOvoText = dom.downloads[0].content;
      const wsOvoText = dom.downloads[1].content;

      for (const exportedText of [tabOvoText, colOvoText, wsOvoText]) {
        for (const needle of ['sk_live_SECRET_999', 'COL_SECRET_777', 'PROF_SECRET_999', 'raw-api-key-123', 'SECRET_COOKIE_111', 'sess_SECRET_222']) {
          assert.equal(exportedText.includes(needle), false, `leaked ${needle} in .reqdock export`);
        }
        assert.ok(exportedText.includes('{{vault.api_key}}'), 'must preserve {{vault.*}} template');
        assert.ok(exportedText.includes('{{col_secret}}'), 'must preserve {{var}} template');
      }

      const parsedCol = JSON.parse(colOvoText);
      const h0 = parsedCol.collection.items[0].history[0];
      assert.equal(h0.response.headers['set-cookie'], '[REDACTED]');
      assert.equal(h0.response.headers['x-api-key'], '[REDACTED]');
      assert.equal(h0.response.headers['x-debug-echo'], '[REDACTED_SECRET]');
      assert.equal(h0.response.cookies[0].value, '[REDACTED]');
      assert.equal(h0.response.cookies[0].raw, '[REDACTED]');
      assert.equal(h0.response.cookies[0].header, '[REDACTED]');
      assert.equal(h0.response.requestSent.headers.Authorization, '[REDACTED]');
      assert.equal(h0.response.requestSent.headers['X-API-Key'], '[REDACTED]');
      assert.equal(h0.response.requestSent.headers['X-Session-Token'], '[REDACTED]');
      assert.equal(h0.response.requestSent.headers.Cookie, '[REDACTED]');
      assert.equal(h0.response.requestSent.headers['X-Plain'], '[REDACTED_SECRET]');
    } finally {
      dom.restore();
      globalThis.state = prevState;
    }
  });

  it('generateCodeSnippet(tab, "http") scrubs secret:true from all profiles even when activeProfileId is unset', () => {
    const prevState = globalThis.state;
    try {
      globalThis.state = {
        settings: { activeProfileId: '' },
        profiles: [
          {
            id: 'p_inactive',
            name: 'Prod',
            variables: [{ key: 'prod_secret', value: 'INACTIVE_PROF_SECRET_555', enabled: true, secret: true }]
          }
        ],
        collections: []
      };

      const tab = {
        name: 'Unset Profile DotHttp',
        method: 'POST',
        url: 'https://api.test/items?token=INACTIVE_PROF_SECRET_555',
        params: [],
        headers: [{ key: 'X-Custom', value: 'INACTIVE_PROF_SECRET_555', enabled: true }],
        auth: { type: 'none' },
        body: { mode: 'json', raw: '{"k":"INACTIVE_PROF_SECRET_555"}' }
      };

      const out = exporter.generateCodeSnippet(tab, 'http');
      assert.equal(out.includes('INACTIVE_PROF_SECRET_555'), false);
      assert.ok(out.includes('[REDACTED_SECRET]'));
    } finally {
      globalThis.state = prevState;
    }
  });

  it('importer.parseOvoFile repro-pack normalizes explicit params: undefined and headers: undefined to []', () => {
    const res = importer.parseOvoFile(JSON.stringify({
      format: 'reqdock/v1',
      type: 'repro-pack',
      request: {
        id: 'old_req_id',
        name: 'No Params',
        method: 'GET',
        url: 'https://api.test/ping',
        params: undefined,
        headers: null
      }
    }));

    assert.equal(res.kind, 'repro-pack');
    assert.deepEqual(res.tab.params, []);
    assert.deepEqual(res.tab.headers, []);
    assert.equal(res.tab.collectionId, null);
    assert.equal(res.tab.collectionItemId, null);
  });

  it('redacts URLSearchParams-encoded secrets (including ( ) \' ! ~) across generateOvoContent, exportCollectionAsOvo, and exportWorkspaceAsOvo', () => {
    const prevState = globalThis.state;
    const dom = makeBlobDomHarness();
    try {
      const metaSecret = "a+b[1](x)$.*'!~ ";
      const uspVal = new URLSearchParams({ s: metaSecret }).toString().slice(2);
      const lowerUsp = uspVal.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
      const pct20Usp = uspVal.replace(/\+/g, '%20');

      globalThis.state = {
        settings: { theme: 'dark', activeProfileId: '' },
        profiles: [
          {
            id: 'prof_usp',
            name: 'Prod',
            variables: [{ key: 'meta_sec', value: metaSecret, enabled: true, secret: true }]
          }
        ],
        collections: [
          {
            id: 'col_usp',
            name: 'UspCol',
            variables: [],
            items: [
              {
                id: 'item_usp',
                name: 'USP Leak Check',
                method: 'POST',
                url: `https://api.test/search?s=${uspVal}`,
                params: [{ key: 'q', value: pct20Usp, enabled: true }],
                headers: [],
                auth: { type: 'none' },
                body: { mode: 'raw', raw: `payload=${lowerUsp}` },
                history: [
                  {
                    id: 'h_usp',
                    url: `https://api.test/search?s=${uspVal}`,
                    resolvedUrl: `https://api.test/search?s=${pct20Usp}`,
                    requestSent: {
                      url: `https://api.test/search?s=${uspVal}`,
                      resolvedUrl: `https://api.test/search?s=${lowerUsp}`,
                      body: `s=${uspVal}`
                    },
                    response: {
                      status: 200,
                      requestSent: {
                        url: `https://api.test/search?s=${uspVal}`,
                        body: `s=${uspVal}&alt=${lowerUsp}`
                      },
                      body: `echo=${pct20Usp}`
                    }
                  }
                ]
              }
            ]
          }
        ]
      };

      const col = globalThis.state.collections[0];
      const tab = coreTabs.createBlankTab({ ...col.items[0], collectionId: 'col_usp', collectionItemId: 'item_usp' });

      const tabOvo = exporter.generateOvoContent(tab);
      exporter.exportCollectionAsOvo(col);
      exporter.exportWorkspaceAsOvo();

      for (const exportedText of [tabOvo, dom.downloads[0].content, dom.downloads[1].content]) {
        for (const variant of [uspVal, lowerUsp, pct20Usp, metaSecret]) {
          assert.equal(exportedText.includes(variant), false, `leaked URLSearchParams variant ${variant}`);
        }
      }
    } finally {
      dom.restore();
      globalThis.state = prevState;
    }
  });

  it('sanitizes response.redirectHops and item.baselineResponse in .reqdock exports', () => {
    const prevState = globalThis.state;
    const dom = makeBlobDomHarness();
    try {
      globalThis.state = {
        settings: { theme: 'dark', activeProfileId: '' },
        profiles: [
          {
            id: 'prof_redir',
            name: 'Stage',
            variables: [{ key: 'hop_secret', value: 'SUPER_SECRET_XYZ', enabled: true, secret: true }]
          }
        ],
        collections: [
          {
            id: 'col_redir',
            name: 'RedirCol',
            variables: [],
            items: [
              {
                id: 'item_redir',
                name: 'Redirect Item',
                method: 'GET',
                url: 'https://api.test/start',
                params: [],
                headers: [],
                auth: { type: 'none' },
                body: { mode: 'none' },
                baselineResponse: {
                  status: 302,
                  statusText: 'Found SUPER_SECRET_XYZ',
                  headers: {
                    'set-cookie': ['base_sid=SECRET_BASE; HttpOnly'],
                    authorization: 'Bearer base_tok',
                    'x-echo': 'SUPER_SECRET_XYZ'
                  },
                  cookies: [{ name: 'base_sid', value: 'SECRET_BASE', raw: 'base_sid=SECRET_BASE', header: 'Set-Cookie: base_sid=SECRET_BASE' }],
                  redirectHops: [
                    {
                      status: 302,
                      url: 'https://api.test/base?tok=SUPER_SECRET_XYZ',
                      location: 'https://api.test/base-next?tok=SUPER_SECRET_XYZ',
                      headers: { 'set-cookie': ['base_hop=123'], authorization: 'Bearer base_hop_tok', location: 'https://api.test/base-next?tok=SUPER_SECRET_XYZ' }
                    }
                  ],
                  error: { code: 'MAX_REDIRECTS', message: 'stopped at SUPER_SECRET_XYZ' },
                  body: '{"baseline":"SUPER_SECRET_XYZ"}'
                },
                history: [
                  {
                    id: 'h_redir',
                    url: 'https://api.test/start',
                    response: {
                      status: 200,
                      headers: {},
                      redirectHops: [
                        {
                          status: 302,
                          statusText: 'Redirect SUPER_SECRET_XYZ',
                          url: 'https://api.test/hop1?token=SUPER_SECRET_XYZ',
                          location: 'https://api.test/hop2?token=SUPER_SECRET_XYZ',
                          headers: {
                            'set-cookie': ['hop=123'],
                            authorization: 'Bearer hop_tok',
                            'x-hop-leak': 'SUPER_SECRET_XYZ'
                          },
                          timeMs: 12
                        }
                      ],
                      body: '{"ok":true}'
                    }
                  }
                ]
              }
            ]
          }
        ]
      };

      const col = globalThis.state.collections[0];
      const tab = coreTabs.createBlankTab({ ...col.items[0], collectionId: 'col_redir', collectionItemId: 'item_redir' });
      const tabOvoText = exporter.generateOvoContent(tab);
      exporter.exportCollectionAsOvo(col);
      exporter.exportWorkspaceAsOvo();

      const colOvoText = dom.downloads[0].content;
      const wsOvoText = dom.downloads[1].content;

      for (const exportedText of [tabOvoText, colOvoText, wsOvoText]) {
        for (const needle of ['SUPER_SECRET_XYZ', 'hop=123', 'hop_tok', 'SECRET_BASE', 'base_tok', 'base_hop=123', 'base_hop_tok']) {
          assert.equal(exportedText.includes(needle), false, `leaked ${needle} in redirectHops or baselineResponse`);
        }
      }

      const parsedCol = JSON.parse(colOvoText);
      const item = parsedCol.collection.items[0];
      assert.equal(item.baselineResponse.headers['set-cookie'], '[REDACTED]');
      assert.equal(item.baselineResponse.headers.authorization, '[REDACTED]');
      assert.equal(item.baselineResponse.headers['x-echo'], '[REDACTED_SECRET]');
      assert.equal(item.baselineResponse.cookies[0].value, '[REDACTED]');
      assert.equal(item.baselineResponse.error.code, 'MAX_REDIRECTS');
      assert.equal(item.baselineResponse.error.message, 'stopped at [REDACTED_SECRET]');
      assert.equal(item.baselineResponse.redirectHops[0].headers['set-cookie'], '[REDACTED]');
      assert.equal(item.baselineResponse.redirectHops[0].headers.authorization, '[REDACTED]');
      assert.equal(item.history[0].response.redirectHops[0].headers['set-cookie'], '[REDACTED]');
      assert.equal(item.history[0].response.redirectHops[0].headers.authorization, '[REDACTED]');
      assert.equal(item.history[0].response.redirectHops[0].headers['x-hop-leak'], '[REDACTED_SECRET]');
    } finally {
      dom.restore();
      globalThis.state = prevState;
    }
  });

  it('preserves structural enum fields (body.mode, formdata[].type, auth.type/addTo/grantType) and scrubs shared sibling references via WeakMap', () => {
    const prevState = globalThis.state;
    const dom = makeBlobDomHarness();
    try {
      globalThis.state = {
        settings: { theme: 'dark', activeProfileId: '' },
        profiles: [
          {
            id: 'prof_struct',
            name: 'ShortSecrets',
            variables: [
              { key: 's1', value: 'json', enabled: true, secret: true },
              { key: 's2', value: 'bearer', enabled: true, secret: true },
              { key: 's3', value: 'text', enabled: true, secret: true },
              { key: 's4', value: 'header', enabled: true, secret: true },
              { key: 's5', value: 'authorization_code', enabled: true, secret: true },
              { key: 's6', value: 'SHARED_OBJ_SECRET', enabled: true, secret: true }
            ]
          }
        ],
        collections: []
      };

      const sharedObj = { leaked: 'SHARED_OBJ_SECRET' };
      const tab = coreTabs.createBlankTab({
        name: 'Struct Test',
        method: 'POST',
        url: 'https://api.test/struct',
        auth: { type: 'bearer', token: 'tok', addTo: 'header', grantType: 'authorization_code' },
        body: {
          mode: 'json',
          raw: '{"mode":"json"}',
          urlencoded: [{ key: 'k', value: 'bearer', enabled: true }],
          formdata: [{ key: 'f', value: 'text', type: 'text', fileName: 'json.txt', fileContentType: 'text/plain', enabled: true }]
        },
        history: [
          {
            id: 'h_struct',
            auth: { type: 'bearer', token: 'tok', addTo: 'header', grantType: 'authorization_code' },
            body: { mode: 'json', raw: '{"mode":"json"}' },
            requestSent: {
              resolvedAuth: { type: 'bearer', token: 'tok', addTo: 'header', grantType: 'authorization_code' },
              resolvedBody: { mode: 'json', raw: '{"mode":"json"}' }
            },
            response: {
              status: 200,
              body: { first: sharedObj, second: sharedObj }
            }
          }
        ]
      });

      const ovo = JSON.parse(exporter.generateOvoContent(tab));
      assert.equal(ovo.request.body.mode, 'json');
      assert.equal(ovo.request.body.raw, '{"mode":"[REDACTED_SECRET]"}');
      assert.equal(ovo.request.body.urlencoded[0].value, '[REDACTED_SECRET]');
      assert.equal(ovo.request.body.formdata[0].type, 'text');
      assert.equal(ovo.request.body.formdata[0].value, '[REDACTED_SECRET]');
      assert.equal(ovo.request.body.formdata[0].fileName, '[REDACTED_SECRET].txt');
      assert.equal(ovo.request.auth.type, 'bearer');
      assert.equal(ovo.request.auth.addTo, 'header');
      assert.equal(ovo.request.auth.grantType, 'authorization_code');
      assert.equal(ovo.request.history[0].body.mode, 'json');
      assert.equal(ovo.request.history[0].auth.type, 'bearer');
      assert.equal(ovo.request.history[0].requestSent.resolvedBody.mode, 'json');
      assert.equal(ovo.request.history[0].requestSent.resolvedAuth.type, 'bearer');
      assert.equal(ovo.request.history[0].response.body.first.leaked, '[REDACTED_SECRET]');
      assert.equal(ovo.request.history[0].response.body.second.leaked, '[REDACTED_SECRET]');
    } finally {
      dom.restore();
      globalThis.state = prevState;
    }
  });

  it('redacts secret values containing {{...}} while preserving legitimate {{var}} and {{vault.*}} placeholders', () => {
    const prevState = globalThis.state;
    try {
      globalThis.state = {
        settings: { theme: 'dark', activeProfileId: '' },
        profiles: [
          {
            id: 'prof_tpl',
            name: 'Templates',
            variables: [
              { key: 'tpl_secret', value: 'pre{{mid}}post', enabled: true, secret: true },
              { key: 'tpl_prefix', value: '{{mid}}tail', enabled: true, secret: true },
              { key: 'api_key', value: 'api_key', enabled: true, secret: true },
              { key: 'real', value: 'REAL_SECRET_123', enabled: true, secret: true }
            ]
          }
        ],
        collections: []
      };

      const tab = coreTabs.createBlankTab({
        name: 'Template Secret Test',
        method: 'POST',
        url: 'https://api.test/v1?a=pre{{mid}}post&b={{vault.api_key}}&c={{api_key}}',
        headers: [
          { key: 'X-Mix', value: '{{vault.api_key}}REAL_SECRET_123{{api_key}}', enabled: true },
          { key: 'X-Prefix', value: '{{mid}}tail', enabled: true }
        ],
        body: {
          mode: 'json',
          raw: JSON.stringify({
            secretTpl: 'pre{{mid}}post',
            adj: '{{vault.api_key}}pre{{mid}}post{{api_key}}',
            vaultOnly: '{{vault.api_key}}',
            varOnly: '{{api_key}}',
            encodedTplSecret: new URLSearchParams({ s: 'pre{{mid}}post' }).toString().slice(2)
          })
        }
      });

      const ovoText = exporter.generateOvoContent(tab);
      assert.equal(ovoText.includes('pre{{mid}}post'), false, 'must redact pre{{mid}}post');
      assert.equal(ovoText.includes('{{mid}}tail'), false, 'must redact {{mid}}tail');
      assert.equal(ovoText.includes('REAL_SECRET_123'), false, 'must redact REAL_SECRET_123');
      assert.equal(ovoText.includes('pre%7B%7Bmid%7D%7Dpost'), false, 'must redact encoded pre{{mid}}post');
      assert.ok(ovoText.includes('{{vault.api_key}}'), 'must preserve {{vault.api_key}}');
      assert.ok(ovoText.includes('{{api_key}}'), 'must preserve {{api_key}}');
    } finally {
      globalThis.state = prevState;
    }
  });
});
