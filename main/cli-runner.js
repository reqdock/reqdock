'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createStorage } = require('./storage');
const { createCookieJar } = require('./cookie-jar');
const { createHttpEngine } = require('./http-engine');
const { createVault } = require('./vault');
const { createOAuthTokenManager } = require('./oauth-token-manager');
const { createDbEngine } = require('./db-engine');
const { runUserScriptAsync } = require('./script-sandbox');
const ovoSerializer = require('../renderer/lib/serializers/ovo');
const { interpolateString, getByPath } = require('../renderer/lib/interpolate');
const { createSeededRng } = require('../renderer/lib/prng');
const { GENERATOR_MAP } = require('../renderer/lib/generators-br');
const { createPersonaScope } = require('../renderer/lib/persona-br');
const folderInheritance = require('../renderer/lib/folder-inheritance');
const customGeneratorsLib = require('../renderer/lib/custom-generators');
const openapiSyncLib = require('../renderer/lib/openapi-sync');
const { evaluateAssertions, resolveResponseSourceValue } = require('../renderer/lib/assertions');
const { applyScenarioToTabClone } = require('../renderer/lib/scenario-matrix');
const flowEngine = require('../renderer/lib/flow-engine');
const { createGrpcClient } = require('./services/grpc-client');
const { withCollectionBudget } = require('../renderer/lib/perf-budget');

// '.ovo' é o formato legado (antes do ReqDock): continua sendo lido.
const DOC_EXTS = ['.reqdock', '.ovo'];
function isOvoFile(filePath) {
  return DOC_EXTS.includes(path.extname(filePath).toLowerCase());
}
const isMetaFile = (name) => name === 'collection.reqdock' || name === 'collection.ovo';
const isFlowFile = (name) => name.endsWith('.flow.reqdock') || name.endsWith('.flow.ovo');

function normalizeRequest(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    id: r.id,
    name: r.name || 'Sem Nome',
    folder: r.folder || '',
    method: r.method || 'GET',
    url: r.url || '',
    params: Array.isArray(r.params) ? r.params : [],
    headers: Array.isArray(r.headers) ? r.headers : [],
    auth: r.auth || { type: 'none' },
    body: r.body || { mode: 'none' },
    assertions: Array.isArray(r.assertions) ? r.assertions : [],
    captures: Array.isArray(r.captures) ? r.captures : [],
    preDbQueries: Array.isArray(r.preDbQueries) ? r.preDbQueries : [],
    postDbQueries: Array.isArray(r.postDbQueries) ? r.postDbQueries : [],
    preRequestScript: r.preRequestScript || '',
    postResponseScript: r.postResponseScript || '',
    learnedSchemaIr:
      r.learnedSchemaIr && typeof r.learnedSchemaIr === 'object' && !Array.isArray(r.learnedSchemaIr)
        ? r.learnedSchemaIr
        : null,
    scenarios: Array.isArray(r.scenarios) ? r.scenarios : [],
    ...(r.protocol === 'grpc' ? { protocol: 'grpc', grpc: r.grpc || {} } : {})
  };
}

function parseOvoDocument(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = null;
  }
  if ((parsed?.kind === 'reqdock-flow' || parsed?.kind === 'ovo-frito-flow')) return { type: 'flow', flow: parsed };
  if (parsed?.type === 'request' && parsed.request) return { type: 'request', request: normalizeRequest(parsed.request) };
  if (parsed?.type === 'collection' && parsed.collection) return { type: 'collection', collection: parsed.collection };
  return { type: 'request', request: ovoSerializer.parseRequest(rawText) };
}

function loadRequests(targetPath) {
  const resolved = path.resolve(targetPath);
  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    if (!isOvoFile(resolved)) {
      throw new Error('O CLI aceita apenas arquivos .reqdock (ou .ovo legado) ou pastas com collection.reqdock + requests .reqdock.');
    }
    const doc = parseOvoDocument(fs.readFileSync(resolved, 'utf8'));
    if (doc.type === 'flow') {
      const dir = path.dirname(resolved);
      const siblingRequests = [];
      const colFiles = fs.readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && isOvoFile(d.name) && !isMetaFile(d.name) && !isFlowFile(d.name))
        .map((d) => path.join(dir, d.name));
      for (const f of colFiles) {
        try {
          const sib = parseOvoDocument(fs.readFileSync(f, 'utf8'));
          if (sib.type === 'request') siblingRequests.push(sib.request);
          else if (sib.type === 'collection') siblingRequests.push(...(sib.collection?.items || []).map(normalizeRequest));
        } catch {}
      }
      return { requests: siblingRequests, collection: null, flow: doc.flow };
    }
    if (doc.type === 'collection') {
      const items = Array.isArray(doc.collection?.items) ? doc.collection.items.map(normalizeRequest) : [];
      return {
        requests: items,
        collection: {
          variables: doc.collection?.variables || [],
          perfBudget: doc.collection?.perfBudget,
          auth: doc.collection?.auth || { type: 'none' },
          folderAuth: doc.collection?.folderAuth || null,
          folderHeaders: doc.collection?.folderHeaders || null,
          folderAssertions: doc.collection?.folderAssertions || null,
          folderScripts: doc.collection?.folderScripts || null,
          defaultHeaders: doc.collection?.defaultHeaders || null,
          defaultAssertions: doc.collection?.defaultAssertions || null,
          customGenerators: doc.collection?.customGenerators || null
        }
      };
    }
    return { requests: [doc.request], collection: null };
  }

  const metaPath = ['collection.reqdock', 'collection.ovo'].map((n) => path.join(resolved, n)).find((p) => fs.existsSync(p)) || path.join(resolved, 'collection.reqdock');
  let collection = null;
  if (fs.existsSync(metaPath)) {
    const metaRaw = fs.readFileSync(metaPath, 'utf8');
    let metaObj = null;
    try { metaObj = JSON.parse(metaRaw); } catch {}
    if (metaObj?.type === 'collection' && metaObj.collection) {
      collection = {
        variables: Array.isArray(metaObj.collection.variables) ? metaObj.collection.variables : [],
        perfBudget: metaObj.collection.perfBudget,
        auth: metaObj.collection.auth || { type: 'none' },
        folderAuth: metaObj.collection.folderAuth || null,
        folderHeaders: metaObj.collection.folderHeaders || null,
        folderAssertions: metaObj.collection.folderAssertions || null,
        folderScripts: metaObj.collection.folderScripts || null,
        defaultHeaders: metaObj.collection.defaultHeaders || null,
        defaultAssertions: metaObj.collection.defaultAssertions || null,
        customGenerators: metaObj.collection.customGenerators || null
      };
    } else {
      collection = ovoSerializer.parseCollectionMeta(metaRaw);
    }
  }
  const files = fs
    .readdirSync(resolved, { withFileTypes: true })
    .filter((d) => d.isFile() && isOvoFile(d.name) && !isMetaFile(d.name))
    .map((d) => path.join(resolved, d.name))
    .sort((a, b) => a.localeCompare(b, 'pt-BR'));

  const requests = [];
  for (const file of files) {
    try {
      const doc = parseOvoDocument(fs.readFileSync(file, 'utf8'));
      if (doc.type === 'collection') {
        requests.push(...(doc.collection?.items || []).map(normalizeRequest));
      } else {
        requests.push(doc.request);
      }
    } catch (err) {
      requests.push({ id: path.basename(file, path.extname(file)), name: path.basename(file, path.extname(file)), __loadError: err.message });
    }
  }
  return { requests, collection };
}

function createCliRunner({ dataDir, variables = {}, database = null, dbEngine: externalDbEngine = null, timeoutMs = 30000, vaultPassword = null, seed = undefined } = {}) {
  const rng = seed !== undefined && seed !== null && seed !== '' ? createSeededRng(seed) : Math.random;
  const effectiveSeed = typeof rng.seed === 'number' ? rng.seed : null;
  const resolvedDataDir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'reqdock-cli-'));
  const storage = createStorage({ dataDir: resolvedDataDir });
  storage.ensurePortableDataDir();
  const cookieJar = createCookieJar(storage);
  const vault = createVault({ storage });
  if (vaultPassword) {
    const unlockRes = vault.unlock(vaultPassword);
    if (!unlockRes.ok) {
      throw new Error(`Falha ao desbloquear o cofre: ${unlockRes.error || 'master password incorreta'}`);
    }
  }
  const httpEngine = createHttpEngine({ storage, cookieJar, vault });
  const oauthTokenManager = createOAuthTokenManager({ httpEngine, vault });
  httpEngine.setOAuthTokenManager(oauthTokenManager);
  const dbEngine = externalDbEngine || createDbEngine({ dataDir: resolvedDataDir });

  const grpcClient = createGrpcClient({ vault });
  let protoBaseDir = process.cwd();
  const responseCache = new Map();
  let lastResponse = null;

  function variableMap(extra = {}) {
    const map = {};
    for (const [k, v] of Object.entries(variables)) map[k] = v;
    for (const [k, v] of Object.entries(extra)) map[k] = v;
    return map;
  }

  function resolveChainRef(refExpr) {
    const expr = String(refExpr || '').trim().replace(/^@/, '');
    if (!expr) return undefined;
    const dotIdx = expr.indexOf('.');
    if (dotIdx === -1) return undefined;
    const reqRef = expr.slice(0, dotIdx).trim();
    const fieldExpr = expr.slice(dotIdx + 1).trim();
    const target =
      reqRef.toLowerCase() === 'last'
        ? lastResponse
        : Array.from(responseCache.values()).find((r) => String(r.name || '').toLowerCase() === reqRef.toLowerCase()) ||
          Array.from(responseCache.values()).find((r) => String(r.name || '').toLowerCase().includes(reqRef.toLowerCase()));
    if (!target) return undefined;
    let parsed = null;
    try {
      parsed = JSON.parse(target.body || '');
    } catch {}
    return resolveResponseSourceValue(target, parsed, fieldExpr);
  }

  function interpolate(value, vars, extraContext = null) {
    const colCustom = extraContext?.collectionCustomGenerators || {};
    return interpolateString(String(value ?? ''), {
      variables: variableMap(vars),
      generators: { ...GENERATOR_MAP, ...colCustom },
      rng,
      context: extraContext,
      resolveChainRef
    });
  }

  function buildSpec(item, vars = {}, collection = null) {
    const personaScope = createPersonaScope(rng);
    const colCustom = collection?.customGenerators
      ? Object.fromEntries(collection.customGenerators.map((d) => [String(d.token).startsWith('$') ? d.token : `$${d.token}`, customGeneratorsLib.createCustomGeneratorFn(d)]))
      : {};
    const ctx = { personaScope, collectionCustomGenerators: colCustom };
    const effectiveHeaders = folderInheritance.resolveInheritedHeaders(item, collection);
    const effectiveAuth = folderInheritance.resolveInheritedAuth(item, collection);
    const headers = effectiveHeaders
      .filter((h) => h && h.enabled !== false && h.key)
      .map((h) => ({ key: interpolate(h.key, vars, ctx), value: interpolate(h.value, vars, ctx), enabled: true }));
    const body = item.body || {};
    let bodySpec = { mode: 'none' };
    if (body.mode === 'graphql') {
      bodySpec = {
        mode: 'graphql',
        graphqlQuery: interpolate(body.graphqlQuery || '', vars, ctx),
        graphqlVars: interpolate(body.graphqlVars || '{}', vars, ctx)
      };
    } else if (body.mode === 'json' || body.mode === 'raw') {
      bodySpec = { mode: body.mode === 'json' ? 'json' : 'raw', raw: interpolate(body.raw || '', vars, ctx) };
    } else if (body.mode === 'urlencoded') {
      bodySpec = {
        mode: 'urlencoded',
        urlencoded: (body.urlencoded || []).map((u) => ({ key: interpolate(u.key, vars, ctx), value: interpolate(u.value, vars, ctx), enabled: u.enabled !== false }))
      };
    } else if (body.mode === 'formdata') {
      bodySpec = {
        mode: 'formdata',
        formdata: (body.formdata || []).map((f) => ({ ...f, key: interpolate(f.key, vars, ctx), value: interpolate(f.value, vars, ctx) }))
      };
    }

    return {
      method: item.method || 'GET',
      url: interpolate(item.url || '', vars, ctx),
      headers,
      auth: {
        type: effectiveAuth?.type || 'none',
        token: interpolate(effectiveAuth?.token || '', vars, ctx),
        username: interpolate(effectiveAuth?.username || '', vars, ctx),
        password: interpolate(effectiveAuth?.password || '', vars, ctx),
        keyName: interpolate(effectiveAuth?.keyName || '', vars, ctx),
        keyValue: interpolate(effectiveAuth?.keyValue || '', vars, ctx),
        addTo: effectiveAuth?.addTo || 'header',
        autoRefresh: effectiveAuth?.autoRefresh === true,
        grantType: effectiveAuth?.grantType || 'client_credentials',
        tokenUrl: interpolate(effectiveAuth?.tokenUrl || '', vars, ctx),
        clientId: interpolate(effectiveAuth?.clientId || '', vars, ctx),
        clientSecret: interpolate(effectiveAuth?.clientSecret || '', vars, ctx),
        accessKey: interpolate(effectiveAuth?.accessKey || '', vars, ctx),
        secretKey: interpolate(effectiveAuth?.secretKey || '', vars, ctx),
        region: effectiveAuth?.region || 'us-east-1',
        service: effectiveAuth?.service || 'execute-api',
        sessionToken: interpolate(effectiveAuth?.sessionToken || '', vars, ctx)
      },
      body: bodySpec,
      timeoutMs
    };
  }

  function resolveDbParamValue(rawParam, { vars = {}, response = null, parsedJson = null, dbContext = null } = {}) {
    if (rawParam === null || rawParam === undefined) return null;
    if (typeof rawParam === 'number' || typeof rawParam === 'boolean') return rawParam;
    const expr = String(rawParam).trim();
    if (!expr) return '';

    if (expr.startsWith('response.body.')) {
      const subPath = expr.slice('response.body.'.length).replace(/\[(\d+)\]/g, '.$1');
      return getByPath(parsedJson, subPath);
    }
    if (expr === 'response.status') return response?.status;
    if (expr.startsWith('json.') || expr.startsWith('header.') || expr === 'status' || expr === 'body') {
      return resolveResponseSourceValue(response || {}, parsedJson, expr, dbContext);
    }
    if (expr.startsWith('dbResult.') || expr.startsWith('dbResults.')) {
      return resolveResponseSourceValue(response || {}, parsedJson, expr, dbContext);
    }

    const interpolated = interpolate(expr, vars);
    if (/^-?\d+(\.\d+)?$/.test(interpolated) && expr.startsWith('{{') && expr.endsWith('}}')) {
      return Number(interpolated);
    }
    return interpolated;
  }

  function parseDbParams(rawParams, ctx) {
    if (Array.isArray(rawParams)) {
      return rawParams.map((p) => resolveDbParamValue(p, ctx));
    }
    const trimmed = String(rawParams || '').trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsedArr = JSON.parse(trimmed);
        if (Array.isArray(parsedArr)) {
          return parsedArr.map((p) => resolveDbParamValue(p, ctx));
        }
      } catch {
        const inner = trimmed.slice(1, -1).trim();
        if (!inner) return [];
        return inner
          .split(',')
          .map((token) => token.trim().replace(/^['"]|['"]$/g, ''))
          .map((token) => resolveDbParamValue(token, ctx));
      }
    }
    return trimmed
      .split(',')
      .map((token) => token.trim().replace(/^['"]|['"]$/g, ''))
      .map((token) => resolveDbParamValue(token, ctx));
  }

  function applyDeclarativeCaptures(capturesRaw, res, varsObj) {
    if (!capturesRaw) return;
    const entries = [];
    if (Array.isArray(capturesRaw)) {
      for (const c of capturesRaw) {
        if (c && c.enabled !== false && (c.source || c.key) && (c.target || c.value)) {
          entries.push({ path: String(c.source || c.key).trim(), varName: String(c.target || c.value).trim() });
        }
      }
    } else if (typeof capturesRaw === 'string') {
      const parts = capturesRaw.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
      for (const p of parts) {
        const arrowIdx = p.indexOf('->');
        const eqIdx = p.indexOf('=');
        if (arrowIdx !== -1) {
          entries.push({ path: p.slice(0, arrowIdx).trim(), varName: p.slice(arrowIdx + 2).trim() });
        } else if (eqIdx !== -1) {
          entries.push({ varName: p.slice(0, eqIdx).trim(), path: p.slice(eqIdx + 1).trim() });
        }
      }
    }
    for (const { path: rawPath, varName } of entries) {
      if (!rawPath || !varName) continue;
      const normalized = rawPath.replace(/^dbResult\./, '').replace(/\[(\d+)\]/g, '.$1');
      const val = getByPath(res, normalized);
      if (val !== undefined) {
        varsObj[varName] = typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val);
      }
    }
  }

  async function executeDeclarativeQueries(steps, { conn, vars, response = null, parsedJson = null, dbContext }) {
    for (const step of steps || []) {
      if (!step || step.enabled === false || !String(step.query || '').trim()) continue;
      if (!conn || conn.enabled === false) {
        throw new Error('Conexão de banco de dados não configurada para executar query SQL.');
      }
      const sqlText = interpolate(step.query, vars);
      const params = parseDbParams(step.params, { vars, response, parsedJson, dbContext });
      const res = await dbEngine.executeQuery({ connection: conn, query: sqlText, params, timeoutMs });
      if (!res || !res.ok) {
        throw new Error(res?.error || 'Falha ao executar query SQL.');
      }
      const normalized = {
        rows: Array.isArray(res.rows) ? res.rows : [],
        rowCount: Number(res.rowCount ?? (Array.isArray(res.rows) ? res.rows.length : 0)),
        fields: Array.isArray(res.fields) ? res.fields : [],
        command: res.command || 'SQL',
        lastInsertRowid: res.lastInsertRowid ?? null,
        durationMs: res.durationMs || 0
      };
      dbContext.dbResult = normalized;
      dbContext.results.push(normalized);
      if (step.name && String(step.name).trim()) {
        dbContext.dbResults[String(step.name).trim()] = normalized;
      }
      applyDeclarativeCaptures(step.captures, normalized, vars);
    }
  }

  function expandScenarioItems(requests) {
    const out = [];
    for (const item of requests || []) {
      if (item && !item.__loadError && Array.isArray(item.scenarios)) {
        const enabledScenarios = item.scenarios.filter((s) => s && s.enabled !== false);
        if (enabledScenarios.length > 0) {
          for (const scn of enabledScenarios) {
            const { tabClone, overrides, scenarioName } = applyScenarioToTabClone(item, scn);
            tabClone.name = `${item.name || item.url || 'Request'} › ${scenarioName}`;
            tabClone.__scenarioOverrides = overrides;
            tabClone.__scenarioHasExpectedStatus = scn.expectedStatus !== undefined && scn.expectedStatus !== null && String(scn.expectedStatus).trim() !== '';
            out.push(tabClone);
          }
          continue;
        }
      }
      out.push(item);
    }
    return out;
  }

  function collectCliInheritedScripts(item, collection, phase) {
    const out = [];
    const field = phase === 'pre' ? 'preRequestScript' : 'postResponseScript';
    if (collection?.folderScripts) {
      for (const p of folderInheritance.getAncestorFolderPaths(item?.folder)) {
        const code = collection.folderScripts[p]?.[field];
        if (code && code.trim()) out.push(code);
      }
    }
    if (item?.[field] && item[field].trim()) out.push(item[field]);
    return out;
  }

  async function runRequests(requests, { vars = {}, database: runDb = null, stopOnFailure = false, perfBudget = null, collection = null, contractSpec = null } = {}) {
    const runtimeVars = { ...variables, ...vars };
    const activeDb = runDb || database;
    const results = [];
    const expanded = expandScenarioItems(requests);
    for (const item of expanded) {
      const itemVars = item.__scenarioOverrides ? { ...runtimeVars, ...item.__scenarioOverrides } : runtimeVars;
      if (item.__loadError) {
        results.push({ name: item.name, ok: false, error: item.__loadError, status: 0, assertions: [] });
        if (stopOnFailure) break;
        continue;
      }

      const dbContext = { dbResult: null, dbResults: {}, results: [] };
      let preError = null;

      try {
        if (Array.isArray(item.preDbQueries) && item.preDbQueries.length > 0) {
          await executeDeclarativeQueries(item.preDbQueries, {
            conn: activeDb,
            vars: runtimeVars,
            dbContext
          });
        }
        for (const preCode of collectCliInheritedScripts(item, collection, 'pre')) {
          const preScriptRes = await runUserScriptAsync({
            code: preCode,
            phase: 'pre',
            envVars: runtimeVars,
            request: { method: item.method || 'GET', url: item.url || '', headers: item.headers || [], body: item.body?.raw || '' },
            dbExecutor: activeDb
              ? (sql, params) => dbEngine.executeQuery({ connection: activeDb, query: sql, params, timeoutMs })
              : null,
            dbResult: dbContext.dbResult,
            dbResults: dbContext.dbResults
          });
          if (Array.isArray(preScriptRes.envSets)) {
            for (const s of preScriptRes.envSets) {
              if (s && s.key) runtimeVars[s.key] = s.value;
            }
          }
          if (Array.isArray(preScriptRes.dbQueries) && preScriptRes.dbQueries.length > 0) {
            const lastQ = preScriptRes.dbQueries[preScriptRes.dbQueries.length - 1];
            if (lastQ && lastQ.ok) {
              dbContext.dbResult = { rows: lastQ.rowsPreview || [], rowCount: lastQ.rowCount || 0 };
            }
          }
          if (preScriptRes.error) { preError = preScriptRes.error; break; }
        }
      } catch (err) {
        preError = err.message || String(err);
      }

      if (preError) {
        results.push({ name: item.name || item.url, method: item.method || 'GET', url: item.url, status: 0, ok: false, error: preError, assertions: [] });
        if (stopOnFailure) break;
        continue;
      }

      const isGrpc = item.protocol === 'grpc';
      const spec = isGrpc ? buildGrpcSpec(item, itemVars) : buildSpec(item, itemVars, collection);
      const response = isGrpc ? await grpcClient.invoke(spec) : await httpEngine.executeHttpRequest(spec);
      let parsed = null;
      try {
        parsed = JSON.parse(response.body || '');
      } catch {}

      let postError = null;
      const scriptAssertions = [];
      try {
        if (Array.isArray(item.postDbQueries) && item.postDbQueries.length > 0) {
          await executeDeclarativeQueries(item.postDbQueries, {
            conn: activeDb,
            vars: runtimeVars,
            response,
            parsedJson: parsed,
            dbContext
          });
        }
        for (const postCode of collectCliInheritedScripts(item, collection, 'post')) {
          const postScriptRes = await runUserScriptAsync({
            code: postCode,
            phase: 'post',
            envVars: runtimeVars,
            request: { method: spec.method, url: spec.url, headers: spec.headers, body: spec.body?.raw || '' },
            response,
            dbExecutor: activeDb
              ? (sql, params) => dbEngine.executeQuery({ connection: activeDb, query: sql, params, timeoutMs })
              : null,
            dbResult: dbContext.dbResult,
            dbResults: dbContext.dbResults
          });
          if (Array.isArray(postScriptRes.envSets)) {
            for (const s of postScriptRes.envSets) {
              if (s && s.key) runtimeVars[s.key] = s.value;
            }
          }
          if (Array.isArray(postScriptRes.tests)) {
            for (const t of postScriptRes.tests) {
              scriptAssertions.push({
                source: `[pm.test] ${t.name}`,
                operator: 'script',
                target: 'pass',
                actual: t.passed ? 'OK' : t.actual || 'Falhou',
                passed: Boolean(t.passed)
              });
            }
          }
          if (postScriptRes.error) postError = postScriptRes.error;
        }
      } catch (err) {
        postError = err.message || String(err);
      }

      for (const cap of item.captures || []) {
        if (!cap || cap.enabled === false || !cap.key || !cap.value) continue;
        const val = resolveResponseSourceValue(response, parsed, cap.key, dbContext);
        if (val !== undefined) {
          runtimeVars[cap.value.trim()] = typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val);
        }
      }

      const effectiveAssertions = folderInheritance.resolveInheritedAssertions(item, collection);
      const declarativeAssertions = evaluateAssertions(withCollectionBudget(effectiveAssertions, perfBudget), response, parsed, dbContext);
      if (contractSpec) {
        const cRes = openapiSyncLib.validateResponseAgainstOpenApi(contractSpec, {
          method: spec.method,
          url: spec.url,
          status: response.status,
          body: response.body
        });
        if (!cRes.skipped) {
          scriptAssertions.push({
            source: '[OpenAPI --contract]',
            operator: 'schema',
            target: `${spec.method} ${response.status}`,
            actual: cRes.ok ? 'OK' : (cRes.errors || []).join('; '),
            passed: Boolean(cRes.ok)
          });
        }
      }
      const assertions = [...declarativeAssertions, ...scriptAssertions];
      if (postError) {
        assertions.push({
          source: '[Post-request / DB Error]',
          operator: 'error',
          target: 'sem erros',
          actual: postError,
          passed: false
        });
      }
      const allPassed = response.ok && !postError && assertions.every((a) => a.passed);
      const statusInRange = item.__scenarioHasExpectedStatus
        ? true
        : (response.status >= 200 && response.status < 400);
      const record = {
        name: item.name || item.url,
        method: spec.method,
        url: spec.url,
        status: response.status,
        ok: Boolean(response.ok && statusInRange && allPassed),
        timeMs: response.timeMs,
        sizeBytes: response.sizeBytes,
        timings: response.timings,
        error: response.error || postError || null,
        assertions,
        dbResult: dbContext.dbResult
      };
      results.push(record);
      responseCache.set(String(item.name || item.id || record.url).toLowerCase(), { name: item.name || record.url, body: response.body });
      lastResponse = { name: item.name || record.url, body: response.body };
      if (stopOnFailure && !record.ok) break;
    }
    return results;
  }

  // Caminhos relativos do .proto partem da pasta do .reqdock.
  function buildGrpcSpec(item, vars) {
    const cfg = item.grpc || {};
    const absolute = (p) => (p ? path.resolve(protoBaseDir, interpolate(p, vars)) : p);
    return {
      method: 'GRPC',
      url: interpolate(item.url, vars),
      grpc: {
        ...cfg,
        protoPath: absolute(cfg.protoPath),
        includeDirs: (cfg.includeDirs || []).map(absolute),
        metadata: (cfg.metadata || []).map((m) => ({ ...m, value: interpolate(m.value, vars) })),
        message: interpolate(cfg.message || '', vars)
      }
    };
  }

  async function runFlow(flowDoc, { requests = [], vars = {}, database: runDb = null } = {}) {
    const runtimeVars = { ...variables, ...vars };
    const activeDb = runDb || database;
    const reqMap = new Map();
    for (const r of requests || []) {
      if (r && r.id) reqMap.set(r.id, r);
      if (r && r.name) reqMap.set(r.name, r);
    }
    if (Array.isArray(flowDoc?.requests)) {
      for (const r of flowDoc.requests) {
        const nr = normalizeRequest(r);
        if (nr.id) reqMap.set(nr.id, nr);
        if (nr.name) reqMap.set(nr.name, nr);
      }
    }

    const flowRes = await flowEngine.executeFlow(flowDoc, {
      initialVariables: runtimeVars,
      runRequest: async (node, localVars = {}) => {
        const requestId = typeof node === 'string' ? node : (node?.requestId || node?.id);
        const item = reqMap.get(requestId);
        if (!item) throw new Error(`Request não encontrada no fluxo: ${requestId}`);
        const mergedVars = { ...runtimeVars, ...localVars };
        const spec = buildSpec(item, mergedVars);
        const response = await httpEngine.executeHttpRequest(spec);
        let json = null;
        try { json = JSON.parse(response.body || ''); } catch {}
        const assertions = evaluateAssertions(item.assertions || [], response, json, {});
        const ok = Boolean(response.ok && assertions.every((a) => a.passed));
        return { ...response, json, ok, assertions, method: spec.method, url: spec.url };
      },
      runSql: async ({ query, params = [] } = {}) => {
        if (!activeDb) return { ok: false, error: 'Database não configurado', rows: [], rowCount: 0 };
        return await dbEngine.executeQuery({ connection: activeDb, query, params, timeoutMs });
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms))
    });

    const stepResults = (flowRes.results || [])
      .filter((r) => r.type === 'request' || r.type === 'sql_assert')
      .map((r) => ({
        name: r.label || r.nodeId,
        method: r.type === 'sql_assert' ? 'SQL' : (r.output?.method || 'REQ'),
        url: r.output?.url || '',
        status: r.output?.status || 0,
        ok: r.status === 'passed',
        timeMs: r.output?.timeMs || 0,
        error: r.error || null,
        assertions: r.output?.assertions || []
      }));
    return { ...flowRes, results: stepResults };
  }

  async function runFile(targetPath, { dataRows = null, folders = [], contractPath = null, ...options } = {}) {
    let contractSpec = null;
    if (contractPath) {
      contractSpec = openapiSyncLib.parseOpenApiSpec(fs.readFileSync(path.resolve(contractPath), 'utf8'));
    }
    const loaded = loadRequests(targetPath);
    const resolvedTarget = path.resolve(targetPath);
    protoBaseDir = fs.statSync(resolvedTarget).isDirectory() ? resolvedTarget : path.dirname(resolvedTarget);
    if (loaded.flow) {
      if (dataRows || folders.length) process.stderr.write('Aviso: --data e --folder são ignorados em fluxos .flow.reqdock.\n');
      const flowOut = await runFlow(loaded.flow, { ...options, requests: loaded.requests });
      return flowOut.results;
    }
    const { collection } = loaded;
    let { requests } = loaded;
    if (folders.length) {
      const wanted = folders.map((f) => String(f).replace(/^\/+|\/+$/g, ''));
      const available = [...new Set(requests.map((r) => r.folder).filter(Boolean))];
      requests = requests.filter((r) => wanted.some((p) => r.folder === p || String(r.folder || '').startsWith(`${p}/`)));
      if (requests.length === 0) {
        throw Object.assign(new Error(`Nenhuma request em ${wanted.join(', ')}. Pastas: ${available.join(', ') || '(nenhuma)'}`), { exitCode: 2 });
      }
    }
    const collectionVars = {};
    for (const v of collection?.variables || []) {
      if (v && v.enabled !== false && v.key && !v.secret) collectionVars[v.key] = v.value ?? '';
    }
    const iterations = dataRows?.length ? dataRows : [null];
    const all = [];
    for (let i = 0; i < iterations.length; i++) {
      // Chaining de uma iteração não pode vazar para a seguinte.
      responseCache.clear();
      lastResponse = null;
      const out = await runRequests(requests, {
        ...options,
        collection,
        contractSpec,
        perfBudget: collection?.perfBudget,
        vars: { ...collectionVars, ...variables, ...(options.vars || {}), ...(iterations[i] || {}) }
      });
      all.push(...(dataRows ? out.map((r) => ({ ...r, iteration: i + 1 })) : out));
      if (options.stopOnFailure && out.some((r) => !r.ok)) break;
    }
    return all;
  }

  return {
    runFile,
    runRequests,
    runFlow,
    loadRequests,
    interpolate,
    seed: effectiveSeed,
    storage,
    vault,
    oauthTokenManager
  };
}

function toJUnit(results, suiteName = 'reqdock') {
  const cases = results
    .map((r) => {
      const name = `${r.iteration ? `#${r.iteration} ` : ''}${r.method || 'REQ'} ${r.name || r.url || ''}`.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      if (r.ok) return `    <testcase classname="${suiteName}" name="${name}" time="${((r.timeMs || 0) / 1000).toFixed(3)}" />`;
      const msg = (r.error || r.assertions?.find((a) => !a.passed)?.actual || 'failed').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      return `    <testcase classname="${suiteName}" name="${name}" time="${((r.timeMs || 0) / 1000).toFixed(3)}"><failure message="${msg}">${msg}</failure></testcase>`;
    })
    .join('\n');
  const failures = results.filter((r) => !r.ok).length;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${suiteName}" tests="${results.length}" failures="${failures}">\n${cases}\n</testsuite>\n`;
}

module.exports = {
  createCliRunner,
  loadRequests,
  normalizeRequest,
  toJUnit
};
