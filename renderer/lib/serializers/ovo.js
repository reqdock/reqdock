(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CDO = root.CDO || {};
    root.CDO.serializers = root.CDO.serializers || {};
    root.CDO.serializers.ovo = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function sortKeysDeep(val) {
    if (Array.isArray(val)) return val.map(sortKeysDeep);
    if (val !== null && typeof val === 'object') {
      const out = {};
      for (const k of Object.keys(val).sort()) {
        if (val[k] !== undefined) out[k] = sortKeysDeep(val[k]);
      }
      return out;
    }
    return val;
  }

  const SENSITIVE_KEY = /authorization|cookie|token|secret|passw|api[-_]?key/i;
  // Só uma referência {{...}}, com esquema opcional ("Bearer {{vault.x}}"), pode ir para o disco.
  const ONLY_REF = /^\s*(?:(?:Bearer|Basic|Token)\s+)?\{\{[^{}]+\}\}\s*$/i;
  const safeValue = (value) => (ONLY_REF.test(String(value ?? '')) ? value : '');

  function scrubHeaderRows(rows) {
    if (!Array.isArray(rows)) return rows;
    return rows.map((h) => (h && SENSITIVE_KEY.test(String(h.key || '')) ? { ...h, value: safeValue(h.value) } : h));
  }

  function mapValues(obj, fn) {
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(v)]));
  }

  function scrubAuthFields(auth) {
    if (!auth || typeof auth !== 'object') return auth;
    const out = { ...auth };
    for (const field of ['token', 'password', 'clientSecret', 'keyValue', 'secret', 'accessToken', 'refreshToken', 'apiKey']) {
      if (out[field]) out[field] = safeValue(out[field]);
    }
    return out;
  }

  function serializeRequest(item) {
    const clean = {
      kind: 'reqdock-request',
      version: 1,
      id: item.id,
      name: item.name || 'Sem Nome',
      folder: item.folder || '',
      method: item.method || 'GET',
      url: item.url || '',
      params: item.params || [],
      headers: item.headers || [],
      auth: item.auth || { type: 'none' },
      body: item.body || { mode: 'none' },
      assertions: item.assertions || [],
      captures: item.captures || [],
      preDbQueries: Array.isArray(item.preDbQueries) ? item.preDbQueries : [],
      postDbQueries: Array.isArray(item.postDbQueries) ? item.postDbQueries : [],
      preRequestScript: item.preRequestScript || '',
      postResponseScript: item.postResponseScript || '',
      contract: item.contract || null,
      mockExamples: item.mockExamples || [],
      learnedSchemaIr:
        item.learnedSchemaIr && typeof item.learnedSchemaIr === 'object' && !Array.isArray(item.learnedSchemaIr)
          ? item.learnedSchemaIr
          : null,
      scenarios: Array.isArray(item.scenarios) ? item.scenarios : [],
      pinnedJsonPaths: Array.isArray(item.pinnedJsonPaths) ? item.pinnedJsonPaths : [],
      sqlTimeTravel: item.sqlTimeTravel && typeof item.sqlTimeTravel === 'object' ? item.sqlTimeTravel : null,
      ...(item.protocol === 'grpc' ? { protocol: 'grpc', grpc: item.grpc || {} } : {})
    };
    return JSON.stringify(sortKeysDeep(clean), null, 2) + '\n';
  }

  function parseRequest(rawText) {
    const obj = JSON.parse(rawText);
    if (!obj || typeof obj !== 'object') throw new Error('Arquivo .reqdock inválido');
    return {
      id: obj.id,
      name: obj.name || 'Sem Nome',
      folder: obj.folder || '',
      method: obj.method || 'GET',
      url: obj.url || '',
      params: Array.isArray(obj.params) ? obj.params : [],
      headers: Array.isArray(obj.headers) ? obj.headers : [],
      auth: obj.auth || { type: 'none' },
      body: obj.body || { mode: 'none' },
      assertions: Array.isArray(obj.assertions) ? obj.assertions : [],
      captures: Array.isArray(obj.captures) ? obj.captures : [],
      preDbQueries: Array.isArray(obj.preDbQueries) ? obj.preDbQueries : [],
      postDbQueries: Array.isArray(obj.postDbQueries) ? obj.postDbQueries : [],
      preRequestScript: obj.preRequestScript || '',
      postResponseScript: obj.postResponseScript || '',
      contract: obj.contract || null,
      mockExamples: Array.isArray(obj.mockExamples) ? obj.mockExamples : [],
      learnedSchemaIr:
        obj.learnedSchemaIr && typeof obj.learnedSchemaIr === 'object' && !Array.isArray(obj.learnedSchemaIr)
          ? obj.learnedSchemaIr
          : null,
      scenarios: Array.isArray(obj.scenarios) ? obj.scenarios : [],
      pinnedJsonPaths: Array.isArray(obj.pinnedJsonPaths) ? obj.pinnedJsonPaths : [],
      sqlTimeTravel: obj.sqlTimeTravel && typeof obj.sqlTimeTravel === 'object' ? obj.sqlTimeTravel : null,
      ...(obj.protocol === 'grpc' ? { protocol: 'grpc', grpc: obj.grpc || {} } : {})
    };
  }

  function serializeCollectionMeta(col) {
    const cleanVars = (col.variables || []).map((v) => ({
      key: v.key,
      value: v.secret ? '' : v.value,
      enabled: v.enabled !== false,
      secret: Boolean(v.secret)
    }));
    const clean = {
      kind: 'reqdock-collection-meta',
      version: 1,
      id: col.id,
      name: col.name,
      auth: col.auth || { type: 'none' },
      folders: col.folders || [],
      variables: cleanVars,
      ...(col.perfBudget ? { perfBudget: col.perfBudget } : {}),
      ...(col.folderAuth ? { folderAuth: mapValues(col.folderAuth, scrubAuthFields) } : {}),
      ...(col.folderHeaders ? { folderHeaders: mapValues(col.folderHeaders, scrubHeaderRows) } : {}),
      ...(col.folderAssertions ? { folderAssertions: col.folderAssertions } : {}),
      ...(col.folderScripts ? { folderScripts: col.folderScripts } : {}),
      ...(Array.isArray(col.defaultHeaders) && col.defaultHeaders.length ? { defaultHeaders: scrubHeaderRows(col.defaultHeaders) } : {}),
      ...(Array.isArray(col.defaultAssertions) && col.defaultAssertions.length ? { defaultAssertions: col.defaultAssertions } : {}),
      ...(Array.isArray(col.customGenerators) && col.customGenerators.length ? { customGenerators: col.customGenerators } : {})
    };
    return JSON.stringify(sortKeysDeep(clean), null, 2) + '\n';
  }

  function parseCollectionMeta(rawText) {
    const obj = JSON.parse(rawText);
    if (!obj || typeof obj !== 'object') throw new Error('collection.reqdock inválido');
    return obj;
  }

  return {
    ext: '.reqdock',
    serializeRequest,
    parseRequest,
    serializeCollectionMeta,
    parseCollectionMeta
  };
});
