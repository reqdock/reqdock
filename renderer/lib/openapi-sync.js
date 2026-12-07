(function (root, factory) {
  const yamlLib = typeof require === 'function' ? require('./yaml-lite') : root.CDO?.yamlLite;
  const jsonSchemaLib = typeof require === 'function' ? require('./json-schema') : root.CDO?.jsonSchema;
  const api = factory(yamlLib, jsonSchemaLib);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CDO = root.CDO || {};
    root.CDO.openapiSync = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (yamlLib, jsonSchemaLib) {
  'use strict';

  function parseOpenApiSpec(rawText) {
    const s = String(rawText || '').trim();
    if (!s) throw new Error('Spec OpenAPI vazia.');
    if (s.startsWith('{')) return JSON.parse(s);
    if (!yamlLib?.parseYaml) throw new Error('Parser YAML indisponível.');
    return yamlLib.parseYaml(s);
  }

  function normalizeRouteKey(method, urlOrPath) {
    let p = String(urlOrPath || '').split('?')[0];
    try {
      if (/^https?:\/\//i.test(p)) p = new URL(p).pathname;
      else p = p.replace(/^\{\{[^}]+\}\}/, '');
    } catch {}
    p = p.replace(/:([A-Za-z0-9_]+)/g, '{$1}').replace(/\/+$/, '') || '/';
    return `${String(method || 'GET').toUpperCase()} ${p}`;
  }

  function sampleFromSchema(schema, spec, depth = 0) {
    if (!schema || depth > 4) return {};
    if (schema.$ref && typeof schema.$ref === 'string') {
      const parts = schema.$ref.replace(/^#\//, '').split('/');
      let cur = spec;
      for (const p of parts) cur = cur?.[p];
      if (cur) return sampleFromSchema(cur, spec, depth + 1);
    }
    if (schema.example !== undefined) return schema.example;
    if (schema.default !== undefined) return schema.default;
    if (schema.type === 'object' || schema.properties) {
      const o = {};
      for (const [k, v] of Object.entries(schema.properties || {})) o[k] = sampleFromSchema(v, spec, depth + 1);
      return o;
    }
    if (schema.type === 'array') return [sampleFromSchema(schema.items || { type: 'string' }, spec, depth + 1)];
    if (schema.type === 'integer' || schema.type === 'number') return 1;
    if (schema.type === 'boolean') return true;
    return 'string';
  }

  function extractSpecOperations(spec) {
    const baseUrl = (spec.servers?.[0]?.url || '{{base_url}}').replace(/\/$/, '');
    const ops = [];
    for (const [routePath, pathObj] of Object.entries(spec.paths || {})) {
      if (!pathObj || typeof pathObj !== 'object') continue;
      for (const m of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options']) {
        const op = pathObj[m];
        if (!op) continue;
        const key = normalizeRouteKey(m, routePath);
        const jsonMedia = op.requestBody?.content?.['application/json'];
        const sampleBody = jsonMedia?.schema ? JSON.stringify(sampleFromSchema(jsonMedia.schema, spec), null, 2) : '';
        ops.push({
          key,
          method: m.toUpperCase(),
          routePath,
          url: `${baseUrl}${routePath}`,
          name: op.summary || op.operationId || `${m.toUpperCase()} ${routePath}`,
          folder: Array.isArray(op.tags) && op.tags[0] ? op.tags[0] : '',
          body: sampleBody ? { mode: 'json', raw: sampleBody } : { mode: 'none', raw: '' }
        });
      }
    }
    return ops;
  }

  function planOpenApiSync(existingCollection, spec) {
    const items = Array.isArray(existingCollection?.items) ? existingCollection.items : [];
    const existingByKey = new Map(items.map((it) => [normalizeRouteKey(it.method, it.url), it]));
    const specOps = extractSpecOperations(spec);
    const specByKey = new Map(specOps.map((o) => [o.key, o]));

    const added = specOps.filter((o) => !existingByKey.has(o.key));
    const updated = specOps.filter((o) => existingByKey.has(o.key)).map((o) => ({ op: o, existing: existingByKey.get(o.key) }));
    const orphaned = items.filter((it) => !specByKey.has(normalizeRouteKey(it.method, it.url)));
    return { added, updated, orphaned };
  }

  function applyOpenApiSync(existingCollection, plan, { removeOrphans = false } = {}) {
    const col = structuredClone(existingCollection || { id: 'col_openapi', name: 'OpenAPI', items: [] });
    const orphanIds = new Set((plan.orphaned || []).map((o) => o.id));
    let items = Array.isArray(col.items) ? col.items : [];
    if (removeOrphans) items = items.filter((it) => !orphanIds.has(it.id));

    for (const { op, existing } of plan.updated || []) {
      const target = items.find((it) => it.id === existing.id);
      if (!target) continue;
      target.url = op.url;
      target.name = op.name || target.name;
      if (!target.body?.raw && op.body?.raw) target.body = op.body;
      // Preserva assertions, captures, scripts, scenarios e dbSteps!
    }
    for (const op of plan.added || []) {
      items.push({
        id: `req_${Math.random().toString(36).slice(2, 10)}`,
        name: op.name,
        folder: op.folder,
        method: op.method,
        url: op.url,
        params: [],
        headers: [{ key: 'Accept', value: 'application/json', enabled: true }],
        auth: { type: 'inherit' },
        body: op.body,
        assertions: [],
        captures: []
      });
    }
    col.items = items;
    return col;
  }

  function exportCollectionToOpenApi(collection, { format = 'yaml' } = {}) {
    const paths = {};
    for (const item of collection?.items || []) {
      let routePath = '/';
      try {
        const raw = String(item.url || '/').replace(/^\{\{[^}]+\}\}/, 'http://placeholder.local');
        routePath = new URL(raw).pathname;
      } catch {
        routePath = String(item.url || '/').split('?')[0];
      }
      routePath = routePath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
      paths[routePath] = paths[routePath] || {};
      const m = String(item.method || 'GET').toLowerCase();
      paths[routePath][m] = {
        summary: item.name || `${item.method} ${routePath}`,
        ...(item.folder ? { tags: [item.folder] } : {}),
        responses: { '200': { description: 'OK' } }
      };
    }
    const doc = {
      openapi: '3.0.3',
      info: { title: collection?.name || 'ReqDock API', version: '1.0.0' },
      paths
    };
    if (format === 'json') return JSON.stringify(doc, null, 2);
    return yamlLib?.stringifyYaml ? yamlLib.stringifyYaml(doc) : JSON.stringify(doc, null, 2);
  }

  function resolveRef(schema, spec) {
    if (!schema || !schema.$ref) return schema;
    const parts = schema.$ref.replace(/^#\//, '').split('/');
    let cur = spec;
    for (const p of parts) cur = cur?.[p];
    return cur || schema;
  }

  function validateResponseAgainstOpenApi(spec, { method = 'GET', url = '', status = 200, body = '' } = {}) {
    const targetNorm = normalizeRouteKey(method, url);
    const [targetMethod, targetPath] = targetNorm.split(' ');
    let matchedOp = null;
    for (const [routePath, pathObj] of Object.entries(spec?.paths || {})) {
      const regexStr = '^' + routePath.replace(/\{[^}]+\}/g, '[^/]+').replace(/\/+$/, '') + '$';
      const re = new RegExp(regexStr || '^/$');
      if (re.test(targetPath === '/' ? '' : targetPath) || routePath === targetPath) {
        matchedOp = pathObj?.[targetMethod.toLowerCase()];
        if (matchedOp) break;
      }
    }
    if (!matchedOp) return { ok: true, skipped: true, reason: 'Operação não listada na spec OpenAPI.' };
    const respSpec = matchedOp.responses?.[String(status)] || matchedOp.responses?.default;
    if (!respSpec) {
      return { ok: false, errors: [`Status ${status} não documentado na spec OpenAPI para ${targetNorm}.`] };
    }
    const rawSchema = respSpec.content?.['application/json']?.schema;
    if (!rawSchema || !jsonSchemaLib?.validateJsonSchema) return { ok: true };
    let parsed;
    try { parsed = JSON.parse(body || ''); } catch {
      return { ok: false, errors: ['Corpo da resposta não é JSON válido para validar contra OpenAPI.'] };
    }
    const resolved = resolveRef(rawSchema, spec);
    const res = jsonSchemaLib.validateJsonSchema(parsed, resolved);
    return { ok: Boolean(res?.valid), errors: res?.errors || [] };
  }

  return {
    parseOpenApiSpec,
    normalizeRouteKey,
    planOpenApiSync,
    applyOpenApiSync,
    exportCollectionToOpenApi,
    validateResponseAgainstOpenApi
  };
});
