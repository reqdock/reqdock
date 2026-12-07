
function generateBruContent(tab) {
  if (!tab) return '';
  const methodLower = (tab.method || 'GET').toLowerCase();
  const bodyTag = tab.body?.mode === 'json' ? 'json' : tab.body?.mode === 'raw' ? 'text' : tab.body?.mode === 'urlencoded' ? 'formUrlEncoded' : 'none';
  const authTag = tab.auth?.type === 'bearer' ? 'bearer' : tab.auth?.type === 'basic' ? 'basic' : 'none';

  const lines = [
    `meta {`,
    `  name: ${tab.name || 'Request'}`,
    `  type: http`,
    `  seq: 1`,
    `}`,
    ``,
    `${methodLower} {`,
    `  url: ${tab.url || ''}`,
    `  body: ${bodyTag}`,
    `  auth: ${authTag}`,
    `}`
  ];

  const activeParams = (tab.params || []).filter((p) => p.key);
  if (activeParams.length > 0) {
    lines.push(``, `params:query {`);
    activeParams.forEach((p) => {
      lines.push(`  ${p.enabled === false ? '~' : ''}${p.key}: ${p.value ?? ''}`);
    });
    lines.push(`}`);
  }

  const activeHeaders = (tab.headers || []).filter((h) => h.key);
  if (activeHeaders.length > 0) {
    lines.push(``, `headers {`);
    activeHeaders.forEach((h) => {
      lines.push(`  ${h.enabled === false ? '~' : ''}${h.key}: ${h.value ?? ''}`);
    });
    lines.push(`}`);
  }

  if (tab.auth?.type === 'bearer' && tab.auth.token) {
    lines.push(``, `auth:bearer {`, `  token: ${tab.auth.token}`, `}`);
  }

  if (tab.body?.mode === 'json' && tab.body.raw) {
    lines.push(``, `body:json {`, tab.body.raw, `}`);
  } else if (tab.body?.mode === 'raw' && tab.body.raw) {
    lines.push(``, `body:text {`, tab.body.raw, `}`);
  }

  const activeAsserts = (tab.assertions || []).filter((a) => a.enabled !== false && a.source);
  if (activeAsserts.length > 0) {
    const revOp = { '==': 'eq', '!=': 'neq', '<': 'lt', '<=': 'lte', '>': 'gt', contains: 'contains', exists: 'exists' };
    lines.push(``, `assert {`);
    activeAsserts.forEach((a) => {
      const brSrc = a.source === 'status' ? 'res.status' : a.source.startsWith('json.') ? `res.body.${a.source.slice(5)}` : `res.${a.source}`;
      lines.push(`  ${brSrc}: ${revOp[a.operator] || 'eq'} ${a.target ?? ''}`);
    });
    lines.push(`}`);
  }

  return lines.join('\n');
}


/* ============================================================================
 * Formato Nativo ReqDock (.reqdock) — Exportação e Importação 100% Local
 * ============================================================================ */
function isSecretLikeValue(value) {
  const s = String(value ?? '');
  return s !== '' && !s.startsWith('{{') && !s.startsWith('@');
}


const EXPORTER_SENSITIVE_HEADER_RE = /(authorization|proxy-authorization|cookie|set-cookie|x-api-key|token|secret|api[-_]?key|password|credential|session)/i;


function exporterIsTemplateOnly(value) {
  const s = String(value ?? '').trim();
  return /^\{\{[^}]+\}\}$/.test(s);
}


function exporterAddSecretVariants(set, val) {
  if (typeof val !== 'string' || val.length === 0 || exporterIsTemplateOnly(val)) return;
  set.add(val);
  try {
    const jsonEscaped = JSON.stringify(val).slice(1, -1);
    if (jsonEscaped && jsonEscaped !== val) set.add(jsonEscaped);
  } catch {}
  try {
    const encoded = encodeURIComponent(val);
    if (encoded !== val) {
      set.add(encoded);
      const lowerEncoded = encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
      if (lowerEncoded !== encoded) set.add(lowerEncoded);
      const plusEncoded = encoded.replace(/%20/g, '+');
      if (plusEncoded !== encoded) set.add(plusEncoded);
      const lowerPlus = lowerEncoded.replace(/%20/g, '+');
      if (lowerPlus !== lowerEncoded) set.add(lowerPlus);
    }
  } catch {}
  try {
    if (typeof URLSearchParams === 'function') {
      const uspEncoded = new URLSearchParams({ s: val }).toString().slice(2);
      if (uspEncoded && uspEncoded !== val) {
        set.add(uspEncoded);
        const lowerUsp = uspEncoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
        if (lowerUsp !== uspEncoded) set.add(lowerUsp);
        const pct20Usp = uspEncoded.replace(/\+/g, '%20');
        if (pct20Usp !== uspEncoded) set.add(pct20Usp);
        const lowerPct20Usp = lowerUsp.replace(/\+/g, '%20');
        if (lowerPct20Usp !== lowerUsp) set.add(lowerPct20Usp);
      }
    }
  } catch {}
}


function exporterCompileSecretRegex(secretValues) {
  if (!Array.isArray(secretValues) || secretValues.length === 0) return null;
  const unique = new Set();
  for (const val of secretValues) {
    exporterAddSecretVariants(unique, val);
  }
  if (unique.size === 0) return null;
  const sorted = Array.from(unique).sort((a, b) => b.length - a.length);
  const marker = '[REDACTED_SECRET]';
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const longer = [];
  const shorterOrEqual = [];
  for (const s of sorted) {
    if (!s) continue;
    if (s.length > marker.length) longer.push(escapeRe(s));
    else shorterOrEqual.push(escapeRe(s));
  }
  if (longer.length === 0 && shorterOrEqual.length === 0) return null;
  const parts = [...longer, escapeRe(marker), ...shorterOrEqual];
  return new RegExp(parts.join('|'), 'g');
}


function exporterRedactSecretsInText(value, secretRegex) {
  if (value === null || value === undefined || !secretRegex) return value;
  const s = typeof value === 'string' ? value : String(value);
  if (!s) return s;
  if (!s.includes('{{')) {
    secretRegex.lastIndex = 0;
    return s.replace(secretRegex, '[REDACTED_SECRET]');
  }
  const templateSpans = [];
  const tplRe = /\{\{[^}]+\}\}/g;
  let tm;
  while ((tm = tplRe.exec(s)) !== null) {
    templateSpans.push([tm.index, tm.index + tm[0].length]);
  }
  if (templateSpans.length === 0) {
    secretRegex.lastIndex = 0;
    return s.replace(secretRegex, '[REDACTED_SECRET]');
  }
  secretRegex.lastIndex = 0;
  let out = '';
  let cursor = 0;
  let spanIdx = 0;
  let m;
  while ((m = secretRegex.exec(s)) !== null) {
    if (m[0].length === 0) {
      if (secretRegex.lastIndex >= s.length) break;
      secretRegex.lastIndex++;
      continue;
    }
    const mStart = m.index;
    const mEnd = mStart + m[0].length;
    while (spanIdx < templateSpans.length && templateSpans[spanIdx][1] <= mStart) {
      spanIdx++;
    }
    const inTemplate =
      spanIdx < templateSpans.length &&
      mStart >= templateSpans[spanIdx][0] &&
      mEnd <= templateSpans[spanIdx][1];
    if (inTemplate) continue;
    out += s.slice(cursor, mStart) + '[REDACTED_SECRET]';
    cursor = mEnd;
  }
  if (cursor === 0) return s;
  return out + s.slice(cursor);
}


function exporterScrubDeepStrings(value, secretRegex, seen = new WeakMap()) {
  if (!secretRegex || value === null || value === undefined) return value;
  if (typeof value === 'string') return exporterRedactSecretsInText(value, secretRegex);
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  if (Array.isArray(value)) {
    const outArr = [];
    seen.set(value, outArr);
    for (let i = 0; i < value.length; i++) {
      outArr.push(exporterScrubDeepStrings(value[i], secretRegex, seen));
    }
    return outArr;
  }
  const out = {};
  seen.set(value, out);
  for (const k of Object.keys(value)) {
    out[k] = exporterScrubDeepStrings(value[k], secretRegex, seen);
  }
  return out;
}


function exporterScrubHeaderMap(obj, secretRegex = null, redactedReplacement = '') {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = {};
  for (const k of Object.keys(obj)) {
    if (EXPORTER_SENSITIVE_HEADER_RE.test(k)) {
      out[k] = redactedReplacement;
    } else if (secretRegex) {
      const val = obj[k];
      if (Array.isArray(val)) {
        out[k] = val.map((entry) => (typeof entry === 'string' ? exporterRedactSecretsInText(entry, secretRegex) : entry));
      } else if (typeof val === 'string') {
        out[k] = exporterRedactSecretsInText(val, secretRegex);
      } else {
        out[k] = val;
      }
    } else {
      out[k] = obj[k];
    }
  }
  return out;
}


function exporterCollectOvoSecretValues(extraCollections = []) {
  const values = [];
  const collectFromVars = (vars) => {
    if (!Array.isArray(vars)) return;
    for (const v of vars) {
      if (v?.secret && typeof v.value === 'string' && v.value !== '' && !exporterIsTemplateOnly(v.value)) {
        values.push(v.value);
      }
    }
  };
  if (typeof state !== 'undefined' && state && Array.isArray(state.profiles)) {
    for (const prof of state.profiles) {
      collectFromVars(prof?.variables);
    }
  }
  for (const col of extraCollections) {
    collectFromVars(col?.variables);
  }
  return values;
}


function sanitizeAuthForExport(auth) {
  if (!auth || typeof auth !== 'object') return auth;
  const clean = { ...auth };
  for (const key of ['token', 'password', 'keyValue', 'clientSecret', 'secretKey', 'sessionToken', 'secret', 'accessKey', 'accessToken', 'refreshToken', 'apiKey', 'digestAuthorization']) {
    if (isSecretLikeValue(clean[key])) clean[key] = '';
  }
  return clean;
}


function sanitizeHeadersForExport(headers, secretRegex = null, redactedReplacement = '') {
  return (headers || []).map((h) => {
    if (!h || typeof h !== 'object') return h;
    const key = String(h.key || '');
    if (EXPORTER_SENSITIVE_HEADER_RE.test(key)) {
      return { ...h, value: redactedReplacement };
    }
    if (secretRegex && typeof h.value === 'string') {
      return { ...h, value: exporterRedactSecretsInText(h.value, secretRegex) };
    }
    return h;
  });
}


const EXPORTER_AUTH_STRUCTURAL_KEYS = new Set(['type', 'addTo', 'grantType']);


function exporterSanitizeAuthSecrets(auth, secretRegex) {
  const clean = sanitizeAuthForExport(auth);
  if (!clean || typeof clean !== 'object' || Array.isArray(clean) || !secretRegex) return clean;
  const out = { ...clean };
  for (const k of Object.keys(out)) {
    if (EXPORTER_AUTH_STRUCTURAL_KEYS.has(k)) continue;
    out[k] = exporterScrubDeepStrings(out[k], secretRegex);
  }
  return out;
}


function exporterSanitizeBodyForOvo(body, secretRegex) {
  if (body === null || body === undefined) return { mode: 'none' };
  if (typeof body === 'string') return secretRegex ? exporterRedactSecretsInText(body, secretRegex) : body;
  if (typeof body !== 'object' || Array.isArray(body)) {
    return secretRegex ? exporterScrubDeepStrings(body, secretRegex) : body;
  }
  if (!secretRegex) return body;
  const isRequestBodyShape =
    'mode' in body ||
    'raw' in body ||
    'graphqlQuery' in body ||
    'graphqlVars' in body ||
    'urlencoded' in body ||
    'formdata' in body;
  if (!isRequestBodyShape) {
    return exporterScrubDeepStrings(body, secretRegex);
  }
  const out = { ...body };
  if (out.raw !== undefined) {
    out.raw =
      typeof out.raw === 'string'
        ? exporterRedactSecretsInText(out.raw, secretRegex)
        : exporterScrubDeepStrings(out.raw, secretRegex);
  }
  if (typeof out.graphqlQuery === 'string') {
    out.graphqlQuery = exporterRedactSecretsInText(out.graphqlQuery, secretRegex);
  }
  if (out.graphqlVars !== undefined) {
    out.graphqlVars =
      typeof out.graphqlVars === 'string'
        ? exporterRedactSecretsInText(out.graphqlVars, secretRegex)
        : exporterScrubDeepStrings(out.graphqlVars, secretRegex);
  }
  if (Array.isArray(out.urlencoded)) {
    out.urlencoded = out.urlencoded.map((u) => {
      if (!u || typeof u !== 'object') {
        return typeof u === 'string' ? exporterRedactSecretsInText(u, secretRegex) : u;
      }
      const next = { ...u };
      if (typeof next.key === 'string') next.key = exporterRedactSecretsInText(next.key, secretRegex);
      if (typeof next.value === 'string') next.value = exporterRedactSecretsInText(next.value, secretRegex);
      return next;
    });
  }
  if (Array.isArray(out.formdata)) {
    out.formdata = out.formdata.map((f) => {
      if (!f || typeof f !== 'object') {
        return typeof f === 'string' ? exporterRedactSecretsInText(f, secretRegex) : f;
      }
      const next = { ...f };
      if (typeof next.key === 'string') next.key = exporterRedactSecretsInText(next.key, secretRegex);
      if (typeof next.value === 'string') next.value = exporterRedactSecretsInText(next.value, secretRegex);
      if (typeof next.fileName === 'string') next.fileName = exporterRedactSecretsInText(next.fileName, secretRegex);
      if (typeof next.fileContentType === 'string') {
        next.fileContentType = exporterRedactSecretsInText(next.fileContentType, secretRegex);
      }
      return next;
    });
  }
  return out;
}


function exporterSanitizeParamsForOvo(params, secretRegex) {
  const list = Array.isArray(params) ? params : [];
  if (!secretRegex) return list;
  return list.map((p) => {
    if (!p || typeof p !== 'object') {
      return typeof p === 'string' ? exporterRedactSecretsInText(p, secretRegex) : p;
    }
    const next = { ...p };
    if (typeof next.key === 'string') next.key = exporterRedactSecretsInText(next.key, secretRegex);
    if (typeof next.value === 'string') next.value = exporterRedactSecretsInText(next.value, secretRegex);
    return next;
  });
}


function exporterScrubHeaderContainer(hdrs, secretRegex, replacement) {
  if (Array.isArray(hdrs)) return sanitizeHeadersForExport(hdrs, secretRegex, replacement);
  if (hdrs && typeof hdrs === 'object') return exporterScrubHeaderMap(hdrs, secretRegex, replacement);
  return hdrs;
}


function exporterScrubRequestSent(reqSent, secretRegex, headerReplacement) {
  if (!reqSent || typeof reqSent !== 'object') return reqSent;
  const scrubText = (val) => (secretRegex && typeof val === 'string' ? exporterRedactSecretsInText(val, secretRegex) : val);
  const scrubDeep = (val) => (secretRegex ? exporterScrubDeepStrings(val, secretRegex) : val);
  const out = { ...reqSent };
  if (out.resolvedAuth) out.resolvedAuth = exporterSanitizeAuthSecrets(out.resolvedAuth, secretRegex);
  if (out.resolvedHeaders !== undefined) {
    out.resolvedHeaders = exporterScrubHeaderContainer(out.resolvedHeaders, secretRegex, headerReplacement);
  }
  if (out.headers !== undefined) {
    out.headers = exporterScrubHeaderContainer(out.headers, secretRegex, headerReplacement);
  }
  if (typeof out.url === 'string') out.url = scrubText(out.url);
  if (typeof out.resolvedUrl === 'string') out.resolvedUrl = scrubText(out.resolvedUrl);
  if (out.body !== undefined) {
    out.body = out.body === null ? null : exporterSanitizeBodyForOvo(out.body, secretRegex);
  }
  if (out.resolvedBody !== undefined) {
    out.resolvedBody = out.resolvedBody === null ? null : exporterSanitizeBodyForOvo(out.resolvedBody, secretRegex);
  }
  if (out.network !== undefined) out.network = scrubDeep(out.network);
  return out;
}


function exporterSanitizeResponse(resp, secretRegex) {
  if (!resp || typeof resp !== 'object' || Array.isArray(resp)) return resp;
  const scrubDeep = (val) => (secretRegex ? exporterScrubDeepStrings(val, secretRegex) : val);
  const clean = { ...resp };
  if (clean.headers !== undefined) {
    clean.headers = exporterScrubHeaderContainer(clean.headers, secretRegex, '[REDACTED]');
  }
  if (Array.isArray(clean.cookies)) {
    clean.cookies = clean.cookies.map((c) => {
      if (typeof c === 'string') return '[REDACTED]';
      if (!c || typeof c !== 'object') return c;
      const ck = scrubDeep({ ...c });
      ck.value = '[REDACTED]';
      if (typeof ck.raw === 'string') ck.raw = '[REDACTED]';
      if (typeof ck.header === 'string') ck.header = '[REDACTED]';
      return ck;
    });
  }
  if (Array.isArray(clean.redirectHops)) {
    clean.redirectHops = clean.redirectHops.map((hop) => {
      if (!hop || typeof hop !== 'object' || Array.isArray(hop)) {
        return typeof hop === 'string' && secretRegex ? exporterRedactSecretsInText(hop, secretRegex) : hop;
      }
      const nextHop = { ...hop };
      if (typeof nextHop.url === 'string' && secretRegex) {
        nextHop.url = exporterRedactSecretsInText(nextHop.url, secretRegex);
      }
      if (typeof nextHop.location === 'string' && secretRegex) {
        nextHop.location = exporterRedactSecretsInText(nextHop.location, secretRegex);
      }
      if (typeof nextHop.statusText === 'string' && secretRegex) {
        nextHop.statusText = exporterRedactSecretsInText(nextHop.statusText, secretRegex);
      }
      if (nextHop.headers !== undefined) {
        nextHop.headers = exporterScrubHeaderContainer(nextHop.headers, secretRegex, '[REDACTED]');
      }
      return nextHop;
    });
  }
  if (clean.requestSent && typeof clean.requestSent === 'object') {
    clean.requestSent = exporterScrubRequestSent(clean.requestSent, secretRegex, '[REDACTED]');
  }
  if (typeof clean.statusText === 'string' && secretRegex) {
    clean.statusText = exporterRedactSecretsInText(clean.statusText, secretRegex);
  }
  if (clean.error !== undefined && clean.error !== null && secretRegex) {
    if (typeof clean.error === 'object' && !Array.isArray(clean.error)) {
      const nextErr = { ...clean.error };
      for (const k of Object.keys(nextErr)) {
        if (k === 'code') continue;
        nextErr[k] = exporterScrubDeepStrings(nextErr[k], secretRegex);
      }
      clean.error = nextErr;
    } else {
      clean.error = scrubDeep(clean.error);
    }
  }
  if (clean.body !== undefined) {
    clean.body = scrubDeep(clean.body);
  }
  return clean;
}


function sanitizeHistoryForExport(history, secretValues = []) {
  const secretRegex = exporterCompileSecretRegex(secretValues);
  const scrubText = (val) => (secretRegex && typeof val === 'string' ? exporterRedactSecretsInText(val, secretRegex) : val);
  const scrubDeep = (val) => (secretRegex ? exporterScrubDeepStrings(val, secretRegex) : val);

  return (history || []).map((h) => {
    if (!h || typeof h !== 'object') return h;
    const clean = { ...h };
    if (typeof clean.url === 'string') clean.url = scrubText(clean.url);
    if (typeof clean.resolvedUrl === 'string') clean.resolvedUrl = scrubText(clean.resolvedUrl);
    if (Array.isArray(clean.params)) clean.params = exporterSanitizeParamsForOvo(clean.params, secretRegex);
    if (clean.requestSent && typeof clean.requestSent === 'object') {
      clean.requestSent = exporterScrubRequestSent(clean.requestSent, secretRegex, '');
    }
    if (clean.auth) clean.auth = exporterSanitizeAuthSecrets(clean.auth, secretRegex);
    if (clean.headers) clean.headers = sanitizeHeadersForExport(clean.headers, secretRegex, '');
    if (clean.body !== undefined) {
      clean.body = clean.body === null ? null : exporterSanitizeBodyForOvo(clean.body, secretRegex);
    }
    if (clean.testResults !== undefined && clean.testResults !== null) clean.testResults = scrubDeep(clean.testResults);
    if (clean.response && typeof clean.response === 'object') {
      clean.response = exporterSanitizeResponse(clean.response, secretRegex);
    }
    return clean;
  });
}


function exporterSanitizeGrpc(grpc, secretRegex) {
  const cfg = grpc || {};
  return {
    ...cfg,
    metadata: sanitizeHeadersForExport(cfg.metadata || [], secretRegex, ''),
    message: secretRegex && typeof cfg.message === 'string' ? exporterRedactSecretsInText(cfg.message, secretRegex) : cfg.message
  };
}


function generateOvoContent(tab) {
  if (!tab) return '';
  const linkedCol =
    tab.collectionId && typeof state !== 'undefined' && state && Array.isArray(state.collections)
      ? state.collections.find((c) => c.id === tab.collectionId)
      : null;
  const secretValues = exporterCollectOvoSecretValues(linkedCol ? [linkedCol] : []);
  const secretRegex = exporterCompileSecretRegex(secretValues);
  const cleanUrl = secretRegex ? exporterRedactSecretsInText(tab.url || '', secretRegex) : (tab.url || '');
  const cleanAuth = exporterSanitizeAuthSecrets(tab.auth || { type: 'none' }, secretRegex);
  const ovoDoc = {
    format: 'reqdock/v1',
    type: 'request',
    app: 'ReqDock — 100% Local-First API Client',
    exportedAt: new Date().toISOString(),
    request: {
      name: tab.name || 'Requisição',
      ...(tab.protocol === 'grpc' ? { protocol: 'grpc', grpc: exporterSanitizeGrpc(tab.grpc, secretRegex) } : {}),
      folder: tab.folder || '',
      method: tab.method || 'GET',
      url: cleanUrl,
      params: exporterSanitizeParamsForOvo(tab.params, secretRegex),
      headers: sanitizeHeadersForExport(tab.headers || [], secretRegex, ''),
      auth: cleanAuth,
      body: exporterSanitizeBodyForOvo(tab.body, secretRegex),
      assertions: tab.assertions || [],
      captures: tab.captures || [],
      preDbQueries: Array.isArray(tab.preDbQueries) ? tab.preDbQueries : [],
      postDbQueries: Array.isArray(tab.postDbQueries) ? tab.postDbQueries : [],
      preRequestScript: tab.preRequestScript || '',
      postResponseScript: tab.postResponseScript || '',
      learnedSchemaIr:
        tab.learnedSchemaIr && typeof tab.learnedSchemaIr === 'object' && !Array.isArray(tab.learnedSchemaIr)
          ? tab.learnedSchemaIr
          : null,
      history: sanitizeHistoryForExport(Array.isArray(tab.history) ? tab.history : [], secretValues)
    }
  };
  return JSON.stringify(ovoDoc, null, 2);
}


function exportRequestAsOvo(tab) {
  if (!tab) return;
  const content = generateOvoContent(tab);
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const slug = (tab.name || 'requisicao').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'requisicao';
  a.download = `${slug}.reqdock`;
  a.click();
  URL.revokeObjectURL(a.href);
  document.getElementById('statusMessage').textContent = `Arquivo nativo "${slug}.reqdock" exportado com sucesso!`;
}


function exportCollectionAsOvo(col) {
  if (!col) return;
  const secretValues = exporterCollectOvoSecretValues([col]);
  const secretRegex = exporterCompileSecretRegex(secretValues);
  const ovoCol = {
    format: 'reqdock/v1',
    type: 'collection',
    app: 'ReqDock — 100% Local-First API Client',
    exportedAt: new Date().toISOString(),
    collection: {
      id: col.id,
      name: col.name,
      folders: Array.isArray(col.folders) ? col.folders : [],
      ...(col.perfBudget ? { perfBudget: col.perfBudget } : {}),
      auth: exporterSanitizeAuthSecrets(col.auth || { type: 'none' }, secretRegex),
      variables: (Array.isArray(col.variables) ? col.variables : []).map((v) =>
        v?.secret
          ? { ...v, value: '' }
          : secretRegex && typeof v?.value === 'string'
          ? { ...v, value: exporterRedactSecretsInText(v.value, secretRegex) }
          : v
      ),
      items: (col.items || []).map((it) => ({
        ...it,
        ...(it.protocol === 'grpc' ? { grpc: exporterSanitizeGrpc(it.grpc, secretRegex) } : {}),
        url: secretRegex && typeof it.url === 'string' ? exporterRedactSecretsInText(it.url, secretRegex) : it.url,
        params: Array.isArray(it.params) ? exporterSanitizeParamsForOvo(it.params, secretRegex) : it.params,
        headers: sanitizeHeadersForExport(it.headers || [], secretRegex, ''),
        auth: exporterSanitizeAuthSecrets(it.auth || { type: 'none' }, secretRegex),
        body:
          it.body !== undefined
            ? it.body === null
              ? null
              : exporterSanitizeBodyForOvo(it.body, secretRegex)
            : it.body,
        baselineResponse:
          it.baselineResponse && typeof it.baselineResponse === 'object'
            ? Array.isArray(it.baselineResponse)
              ? exporterScrubDeepStrings(it.baselineResponse, secretRegex)
              : exporterSanitizeResponse(it.baselineResponse, secretRegex)
            : typeof it.baselineResponse === 'string' && secretRegex
            ? exporterRedactSecretsInText(it.baselineResponse, secretRegex)
            : it.baselineResponse,
        learnedSchemaIr:
          it.learnedSchemaIr && typeof it.learnedSchemaIr === 'object' && !Array.isArray(it.learnedSchemaIr)
            ? it.learnedSchemaIr
            : null,
        history: sanitizeHistoryForExport(Array.isArray(it.history) ? it.history : [], secretValues)
      }))
    }
  };
  const blob = new Blob([JSON.stringify(ovoCol, null, 2)], { type: 'application/json;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const slug = (col.name || 'collection').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'collection';
  a.download = `${slug}.reqdock`;
  a.click();
  URL.revokeObjectURL(a.href);
  document.getElementById('statusMessage').textContent = `Collection "${col.name}" exportada no formato nativo "${slug}.reqdock"!`;
}


function exportWorkspaceAsOvo() {
  const cols = Array.isArray(state.collections) ? state.collections : [];
  const secretValues = exporterCollectOvoSecretValues(cols);
  const secretRegex = exporterCompileSecretRegex(secretValues);
  const ovoWorkspace = {
    format: 'reqdock/v1',
    type: 'workspace',
    app: 'ReqDock — 100% Local-First API Client',
    exportedAt: new Date().toISOString(),
    collections: cols.map((col) => ({
      ...col,
      auth: exporterSanitizeAuthSecrets(col.auth || { type: 'none' }, secretRegex),
      variables: (Array.isArray(col.variables) ? col.variables : []).map((v) =>
        v?.secret
          ? { ...v, value: '' }
          : secretRegex && typeof v?.value === 'string'
          ? { ...v, value: exporterRedactSecretsInText(v.value, secretRegex) }
          : v
      ),
      items: (col.items || []).map((it) => ({
        ...it,
        ...(it.protocol === 'grpc' ? { grpc: exporterSanitizeGrpc(it.grpc, secretRegex) } : {}),
        url: secretRegex && typeof it.url === 'string' ? exporterRedactSecretsInText(it.url, secretRegex) : it.url,
        params: Array.isArray(it.params) ? exporterSanitizeParamsForOvo(it.params, secretRegex) : it.params,
        headers: sanitizeHeadersForExport(it.headers || [], secretRegex, ''),
        auth: exporterSanitizeAuthSecrets(it.auth || { type: 'none' }, secretRegex),
        body:
          it.body !== undefined
            ? it.body === null
              ? null
              : exporterSanitizeBodyForOvo(it.body, secretRegex)
            : it.body,
        baselineResponse:
          it.baselineResponse && typeof it.baselineResponse === 'object'
            ? Array.isArray(it.baselineResponse)
              ? exporterScrubDeepStrings(it.baselineResponse, secretRegex)
              : exporterSanitizeResponse(it.baselineResponse, secretRegex)
            : typeof it.baselineResponse === 'string' && secretRegex
            ? exporterRedactSecretsInText(it.baselineResponse, secretRegex)
            : it.baselineResponse,
        learnedSchemaIr:
          it.learnedSchemaIr && typeof it.learnedSchemaIr === 'object' && !Array.isArray(it.learnedSchemaIr)
            ? it.learnedSchemaIr
            : null,
        history: sanitizeHistoryForExport(Array.isArray(it.history) ? it.history : [], secretValues)
      }))
    })),
    profiles: (state.profiles || []).map((profile) => ({
      ...profile,
      database: profile.database ? { ...profile.database, password: '', connectionString: isSecretLikeValue(profile.database.connectionString) ? '' : profile.database.connectionString } : undefined,
      variables: (Array.isArray(profile.variables) ? profile.variables : []).map((v) =>
        v?.secret
          ? { ...v, value: '' }
          : secretRegex && typeof v?.value === 'string'
          ? { ...v, value: exporterRedactSecretsInText(v.value, secretRegex) }
          : v
      )
    })),
    settings: {
      theme: state.settings?.theme || 'dark',
      activeProfileId: state.settings?.activeProfileId || '',
      ignoreCertErrors: state.settings?.ignoreCertErrors ?? false,
      timeoutMs: state.settings?.timeoutMs || 30000
    }
  };
  const blob = new Blob([JSON.stringify(ovoWorkspace, null, 2)], { type: 'application/json;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const dateSlug = new Date().toISOString().slice(0, 10);
  a.download = `reqdock-workspace-${dateSlug}.reqdock`;
  a.click();
  URL.revokeObjectURL(a.href);
  document.getElementById('statusMessage').textContent = `Workspace completo exportado como "reqdock-workspace-${dateSlug}.reqdock"!`;
}


function getExporterHttpFormatsLib() {
  if (typeof globalThis !== 'undefined' && globalThis.CDO?.httpFormats) {
    return globalThis.CDO.httpFormats;
  }
  if (typeof require === 'function') {
    try {
      return require('../lib/http-formats');
    } catch {}
  }
  return null;
}


function collectActiveSecretVarsForDotHttp(colId = null) {
  const vars = [];
  if (typeof state === 'undefined' || !state) return vars;
  if (colId && Array.isArray(state.collections)) {
    const col = state.collections.find((c) => c.id === colId);
    if (col && Array.isArray(col.variables)) {
      for (const v of col.variables) {
        if (v?.secret && v.value) vars.push({ key: v.key, value: v.value, enabled: false, secret: true });
      }
    }
  }
  if (Array.isArray(state.profiles)) {
    for (const prof of state.profiles) {
      if (!prof || !Array.isArray(prof.variables)) continue;
      for (const v of prof.variables) {
        if (v?.secret && v.value) vars.push({ key: v.key, value: v.value, enabled: false, secret: true });
      }
    }
  }
  return vars;
}


function generateDotHttpContent(tab) {
  if (!tab) return '';
  const hf = getExporterHttpFormatsLib();
  if (!hf?.serializeCollectionToDotHttp) return '';
  const effAuth = typeof resolveEffectiveTabAuth === 'function' ? resolveEffectiveTabAuth(tab) : tab.auth;
  const hiddenSecrets = collectActiveSecretVarsForDotHttp(tab.collectionId);
  return hf.serializeCollectionToDotHttp({
    name: tab.name || 'Request',
    variables: hiddenSecrets,
    items: [{ ...tab, auth: effAuth || { type: 'none' } }]
  });
}


function generateCollectionDotHttpContent(col) {
  if (!col) return '';
  const hf = getExporterHttpFormatsLib();
  if (!hf?.serializeCollectionToDotHttp) return '';
  const colVars = Array.isArray(col.variables) ? col.variables : [];
  const hiddenProfileSecrets = collectActiveSecretVarsForDotHttp(null);
  const items = (Array.isArray(col.items) ? col.items : []).map((it) => {
    if (it?.auth?.type === 'inherit' && col.auth && col.auth.type && col.auth.type !== 'none') {
      return { ...it, auth: col.auth };
    }
    return it;
  });
  return hf.serializeCollectionToDotHttp({
    name: col.name || 'Collection',
    variables: [...colVars, ...hiddenProfileSecrets],
    items
  });
}


function exportCollectionAsDotHttp(col) {
  if (!col) return '';
  const content = generateCollectionDotHttpContent(col);
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const slug = (col.name || 'collection').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'collection';
  a.download = `${slug}.http`;
  a.click();
  URL.revokeObjectURL(a.href);
  const statusEl = typeof document !== 'undefined' ? document.getElementById('statusMessage') : null;
  if (statusEl) statusEl.textContent = `Collection "${col.name}" exportada como "${slug}.http"!`;
  return content;
}


/* ============================================================================
 * US-02: Gerador de Snippets de Código (Codegen) + Nativo .reqdock
 * ============================================================================ */
function generateCodeSnippet(tab, lang) {
  if (!tab) return '';
  if (lang === 'ovo') return generateOvoContent(tab);
  if (lang === 'bru') return generateBruContent(tab);
  if (lang === 'http') return generateDotHttpContent(tab);

  const method = (tab.method || 'GET').toUpperCase();
  const url = interpolateVariables(tab.url || 'http://localhost');
  const headersObj = {};

  for (const h of tab.headers || []) {
    if (h && h.enabled !== false && h.key) {
      headersObj[interpolateVariables(h.key.trim())] = interpolateVariables(String(h.value ?? ''));
    }
  }

  const effAuth = resolveEffectiveTabAuth(tab);
  if (effAuth) {
    if ((effAuth.type === 'bearer' || effAuth.type === 'oauth2') && effAuth.token) {
      headersObj['Authorization'] = `Bearer ${interpolateVariables(effAuth.token)}`;
    } else if (effAuth.type === 'basic' && (effAuth.username || effAuth.password)) {
      const b64 = btoa(`${interpolateVariables(effAuth.username || '')}:${interpolateVariables(effAuth.password || '')}`);
      headersObj['Authorization'] = `Basic ${b64}`;
    } else if (effAuth.type === 'apikey' && effAuth.keyName && effAuth.keyValue && effAuth.addTo !== 'query') {
      headersObj[interpolateVariables(effAuth.keyName)] = interpolateVariables(effAuth.keyValue);
    }
  }

  let bodyStr = '';
  if (!['GET', 'HEAD'].includes(method) && tab.body) {
    if (tab.body.mode === 'json' || tab.body.mode === 'raw') {
      bodyStr = interpolateVariables(tab.body.raw || '');
      if (tab.body.mode === 'json' && !Object.keys(headersObj).some((k) => k.toLowerCase() === 'content-type')) {
        headersObj['Content-Type'] = 'application/json';
      }
    } else if (tab.body.mode === 'graphql') {
      let gVars = {};
      try {
        gVars = JSON.parse(interpolateVariables(tab.body.graphqlVars || '{}'));
      } catch {}
      bodyStr = JSON.stringify({ query: interpolateVariables(tab.body.graphqlQuery || ''), variables: gVars }, null, 2);
      if (!Object.keys(headersObj).some((k) => k.toLowerCase() === 'content-type')) {
        headersObj['Content-Type'] = 'application/json';
      }
    } else if (tab.body.mode === 'urlencoded') {
      const sp = new URLSearchParams();
      for (const u of tab.body.urlencoded || []) {
        if (u && u.enabled !== false && u.key) {
          sp.append(interpolateVariables(u.key), interpolateVariables(u.value || ''));
        }
      }
      bodyStr = sp.toString();
      if (!Object.keys(headersObj).some((k) => k.toLowerCase() === 'content-type')) {
        headersObj['Content-Type'] = 'application/x-www-form-urlencoded';
      }
    }
  }

  if (lang === 'curl') {
    const net = ensureNetworkSettings();
    const lines = [`curl -X ${method} "${url}"`];
    if (net.ignoreCertErrors) {
      lines.push(`  --insecure`);
    }
    if (net.proxy?.enabled && net.proxy?.host) {
      const pProto = net.proxy.protocol || 'http';
      const pHost = interpolateVariables(net.proxy.host);
      const pPort = interpolateVariables(String(net.proxy.port || '8080'));
      const pUser = interpolateVariables(net.proxy.username || '');
      const pPass = interpolateVariables(net.proxy.password || '');
      const authPrefix = pUser || pPass ? `${encodeURIComponent(pUser)}:${encodeURIComponent(pPass)}@` : '';
      lines.push(`  -x "${pProto}://${authPrefix}${pHost}:${pPort}"`);
    }
    for (const [k, v] of Object.entries(headersObj)) {
      lines.push(`  -H "${k}: ${v.replace(/"/g, '\\"')}"`);
    }
    if (bodyStr) {
      lines.push(`  -d '${bodyStr.replace(/'/g, "'\\''")}'`);
    }
    return lines.join(' \\\n');
  }

  if (lang === 'fetch') {
    const opts = { method, headers: headersObj };
    if (bodyStr) opts.body = bodyStr;
    return `const response = await fetch(${JSON.stringify(url)}, ${JSON.stringify(opts, null, 2)});\nconst data = await response.json();\nconsole.log(data);`;
  }

  if (lang === 'axios') {
    const cfg = { method: method.toLowerCase(), url, headers: headersObj };
    if (bodyStr) {
      try {
        cfg.data = JSON.parse(bodyStr);
      } catch {
        cfg.data = bodyStr;
      }
    }
    return `const axios = require('axios');\n\nconst response = await axios(${JSON.stringify(cfg, null, 2)});\nconsole.log(response.data);`;
  }

  if (lang === 'python') {
    const lines = [
      `import requests`,
      ``,
      `url = ${JSON.stringify(url)}`,
      `headers = ${JSON.stringify(headersObj, null, 2)}`,
      bodyStr ? `payload = ${JSON.stringify(bodyStr)}` : `payload = None`,
      ``,
      `response = requests.request(${JSON.stringify(method)}, url, headers=headers, data=payload)`,
      `print(response.status_code)`,
      `print(response.text)`
    ];
    return lines.join('\n');
  }

  if (lang === 'powershell') {
    const lines = [`$headers = @{`];
    for (const [k, v] of Object.entries(headersObj)) {
      lines.push(`  "${k}" = "${v.replace(/"/g, '`"')}"`);
    }
    lines.push(`}`);
    let cmd = `Invoke-RestMethod -Uri "${url}" -Method ${method} -Headers $headers`;
    if (bodyStr) {
      lines.push(`$body = @'\n${bodyStr}\n'@`);
      cmd += ` -Body $body`;
    }
    lines.push(cmd);
    return lines.join('\n');
  }

  if (lang === 'go') {
    const bodyArg = bodyStr ? `strings.NewReader(${JSON.stringify(bodyStr)})` : 'nil';
    const lines = [
      `package main`,
      ``,
      `import (`,
      `  "fmt"`,
      `  "io"`,
      `  "net/http"`,
      ...(bodyStr ? [`  "strings"`] : []),
      `)`,
      ``,
      `func main() {`,
      `  req, _ := http.NewRequest(${JSON.stringify(method)}, ${JSON.stringify(url)}, ${bodyArg})`
    ];
    for (const [k, v] of Object.entries(headersObj)) {
      lines.push(`  req.Header.Set(${JSON.stringify(k)}, ${JSON.stringify(v)})`);
    }
    lines.push(
      `  res, err := http.DefaultClient.Do(req)`,
      `  if err != nil { panic(err) }`,
      `  defer res.Body.Close()`,
      `  body, _ := io.ReadAll(res.Body)`,
      `  fmt.Println(res.StatusCode, string(body))`,
      `}`
    );
    return lines.join('\n');
  }

  if (lang === 'java') {
    const pub = bodyStr
      ? `HttpRequest.BodyPublishers.ofString(${JSON.stringify(bodyStr)})`
      : `HttpRequest.BodyPublishers.noBody()`;
    const lines = [
      `import java.net.URI;`,
      `import java.net.http.HttpClient;`,
      `import java.net.http.HttpRequest;`,
      `import java.net.http.HttpResponse;`,
      ``,
      `HttpClient client = HttpClient.newHttpClient();`,
      `HttpRequest request = HttpRequest.newBuilder()`,
      `  .uri(URI.create(${JSON.stringify(url)}))`,
      `  .method(${JSON.stringify(method)}, ${pub})`
    ];
    for (const [k, v] of Object.entries(headersObj)) {
      lines.push(`  .header(${JSON.stringify(k)}, ${JSON.stringify(v)})`);
    }
    lines.push(
      `  .build();`,
      `HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());`,
      `System.out.println(response.statusCode() + "\\n" + response.body());`
    );
    return lines.join('\n');
  }

  if (lang === 'csharp') {
    const lines = [
      `using System.Net.Http;`,
      `using System.Text;`,
      ``,
      `using var client = new HttpClient();`,
      `using var req = new HttpRequestMessage(new HttpMethod(${JSON.stringify(method)}), ${JSON.stringify(url)});`
    ];
    if (bodyStr) {
      const ct = headersObj['Content-Type'] || headersObj['content-type'] || 'application/json';
      lines.push(`req.Content = new StringContent(${JSON.stringify(bodyStr)}, Encoding.UTF8, ${JSON.stringify(ct)});`);
    }
    for (const [k, v] of Object.entries(headersObj)) {
      if (k.toLowerCase() === 'content-type') continue;
      lines.push(`req.Headers.TryAddWithoutValidation(${JSON.stringify(k)}, ${JSON.stringify(v)});`);
    }
    lines.push(
      `var res = await client.SendAsync(req);`,
      `Console.WriteLine((int)res.StatusCode);`,
      `Console.WriteLine(await res.Content.ReadAsStringAsync());`
    );
    return lines.join('\n');
  }

  if (lang === 'php') {
    const headerArr = Object.entries(headersObj)
      .map(([k, v]) => `    ${JSON.stringify(`${k}: ${v}`)}`)
      .join(',\n');
    const lines = [
      `<?php`,
      `$ch = curl_init(${JSON.stringify(url)});`,
      `curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);`,
      `curl_setopt($ch, CURLOPT_CUSTOMREQUEST, ${JSON.stringify(method)});`
    ];
    if (headerArr) {
      lines.push(`curl_setopt($ch, CURLOPT_HTTPHEADER, [\n${headerArr}\n]);`);
    }
    if (bodyStr) {
      lines.push(`curl_setopt($ch, CURLOPT_POSTFIELDS, ${JSON.stringify(bodyStr)});`);
    }
    lines.push(`$response = curl_exec($ch);`, `curl_close($ch);`, `echo $response;`);
    return lines.join('\n');
  }

  if (lang === 'httpie') {
    const parts = [`http ${method} ${JSON.stringify(url)}`];
    for (const [k, v] of Object.entries(headersObj)) {
      parts.push(`  ${JSON.stringify(`${k}:${v}`)}`);
    }
    if (bodyStr) {
      parts.push(`  --raw ${JSON.stringify(bodyStr)}`);
    }
    return parts.join(' \\\n');
  }

  return '';
}


function exportCollectionAsPostmanV21(col) {
  const pmObj = {
    info: {
      _postman_id: generateUuidV4(),
      name: col.name,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
    },
    item: (col.items || []).map((it) => ({
      name: it.name || it.url,
      request: {
        method: it.method || 'GET',
        header: (it.headers || [])
          .filter((h) => h.key)
          .map((h) => ({ key: h.key, value: h.value || '', disabled: h.enabled === false })),
        url: {
          raw: it.url || '',
          query: (it.params || [])
            .filter((p) => p.key)
            .map((p) => ({ key: p.key, value: p.value || '', disabled: p.enabled === false }))
        },
        body:
          it.body?.mode === 'json' || it.body?.mode === 'raw'
            ? {
                mode: 'raw',
                raw: it.body.raw || '',
                options: { raw: { language: it.body.mode === 'json' ? 'json' : 'text' } }
              }
            : it.body?.mode === 'urlencoded'
            ? {
                mode: 'urlencoded',
                urlencoded: (it.body.urlencoded || []).map((u) => ({
                  key: u.key,
                  value: u.value || '',
                  disabled: u.enabled === false
                }))
              }
            : undefined
      }
    }))
  };

  const blob = new Blob([JSON.stringify(pmObj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(col.name || 'collection').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.postman_collection.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

(function (root) {
  const api = {
    generateBruContent,
    isSecretLikeValue,
    sanitizeAuthForExport,
    sanitizeHeadersForExport,
    sanitizeHistoryForExport,
    generateOvoContent,
    exportRequestAsOvo,
    exportCollectionAsOvo,
    exportWorkspaceAsOvo,
    generateDotHttpContent,
    generateCollectionDotHttpContent,
    exportCollectionAsDotHttp,
    generateCodeSnippet,
    exportCollectionAsPostmanV21
  };
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CDO = root.CDO || {};
    root.CDO.exporter = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

