(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CDO = root.CDO || {};
    root.CDO.flowEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VALID_NODE_TYPES = new Set(['request', 'condition', 'foreach', 'delay', 'sql_assert']);
  const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  function toFiniteNumber(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
    if (typeof val === 'string') {
      if (val.trim() === '') return NaN;
      const num = Number(val);
      return Number.isFinite(num) ? num : NaN;
    }
    return NaN;
  }

  function getByPath(obj, pathExpr) {
    if (!obj || !pathExpr) return undefined;
    const parts = String(pathExpr).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
    let current = obj;
    for (const part of parts) {
      if (UNSAFE_KEYS.has(String(part))) return undefined;
      if (current == null || typeof current !== 'object') return undefined;
      current = current[part];
    }
    return current;
  }

  function hasRequest(requestLookup, requestId) {
    if (!requestLookup) return true;
    if (typeof requestLookup === 'function') return Boolean(requestLookup(requestId));
    if (requestLookup instanceof Map) return requestLookup.has(requestId);
    if (typeof requestLookup === 'object') {
      return Object.prototype.hasOwnProperty.call(requestLookup, requestId);
    }
    return true;
  }

  /**
   * Validates a .flow.reqdock document: node/edge integrity, missing requestId
   * (when requestLookup is provided), and invalid cycles outside `foreach`.
   */
  function validateFlow(flowDoc, requestLookup = null) {
    const errors = [];
    if (!flowDoc || typeof flowDoc !== 'object') {
      return { ok: false, errors: ['Flow document must be an object.'] };
    }
    const nodes = Array.isArray(flowDoc.nodes) ? flowDoc.nodes : null;
    const edges = Array.isArray(flowDoc.edges) ? flowDoc.edges : null;
    if (!nodes) errors.push('Flow document missing "nodes" array.');
    if (!edges) errors.push('Flow document missing "edges" array.');
    if (errors.length > 0) return { ok: false, errors };

    const nodeMap = new Map();
    for (const node of nodes) {
      if (!node || typeof node !== 'object' || !node.id) {
        errors.push('Every node must have a non-empty "id".');
        continue;
      }
      if (nodeMap.has(node.id)) {
        errors.push(`Duplicate node id "${node.id}".`);
        continue;
      }
      if (!VALID_NODE_TYPES.has(node.type)) {
        errors.push(`Node "${node.id}" has unsupported type "${node.type}".`);
      }
      if (node.type === 'request') {
        if (!node.requestId) {
          errors.push(`Request node "${node.id}" is missing "requestId".`);
        } else if (requestLookup && !hasRequest(requestLookup, node.requestId)) {
          errors.push(`Request node "${node.id}" references missing requestId "${node.requestId}".`);
        }
      }
      nodeMap.set(node.id, node);
    }

    const adj = new Map();
    for (const id of nodeMap.keys()) adj.set(id, []);
    for (const edge of edges) {
      if (!edge || !edge.from || !edge.to) {
        errors.push('Every edge must have "from" and "to".');
        continue;
      }
      if (!nodeMap.has(edge.from)) {
        errors.push(`Edge references missing source node "${edge.from}".`);
      }
      if (!nodeMap.has(edge.to)) {
        errors.push(`Edge references missing target node "${edge.to}".`);
      }
      if (nodeMap.has(edge.from) && nodeMap.has(edge.to)) {
        adj.get(edge.from).push(edge.to);
      }
    }

    // Detect cycles outside `foreach` nodes using DFS color marking (0=unvisited, 1=visiting, 2=done).
    const state = new Map();
    const stack = [];
    const reportedCycles = new Set();

    function dfs(nodeId) {
      state.set(nodeId, 1);
      stack.push(nodeId);
      for (const nextId of adj.get(nodeId) || []) {
        const nextState = state.get(nextId) || 0;
        if (nextState === 1) {
          const idx = stack.indexOf(nextId);
          const cycleNodes = stack.slice(idx);
          const hasForeach = cycleNodes.some((id) => nodeMap.get(id)?.type === 'foreach');
          if (!hasForeach) {
            const sig = [...cycleNodes].sort().join(',');
            if (!reportedCycles.has(sig)) {
              reportedCycles.add(sig);
              errors.push(`Invalid cycle detected outside foreach: ${cycleNodes.concat(nextId).join(' -> ')}`);
            }
          }
        } else if (nextState === 0) {
          dfs(nextId);
        }
      }
      stack.pop();
      state.set(nodeId, 2);
    }

    for (const id of nodeMap.keys()) {
      if ((state.get(id) || 0) === 0) dfs(id);
    }

    return { ok: errors.length === 0, errors };
  }

  function resolveExpression(expr, scopeVars, nodeOutputs, dbResult = null) {
    if (expr === undefined || expr === null) return undefined;
    const raw = String(expr).trim();
    const key = raw.startsWith('{{') && raw.endsWith('}}') ? raw.slice(2, -2).trim() : raw;
    if (!key || UNSAFE_KEYS.has(key)) return undefined;

    if (key.startsWith('@')) {
      const dotIdx = key.indexOf('.');
      const nodeId = dotIdx === -1 ? key.slice(1) : key.slice(1, dotIdx);
      const rest = dotIdx === -1 ? '' : key.slice(dotIdx + 1);
      const out = nodeOutputs[nodeId];
      if (!out) return undefined;
      if (!rest) return out;
      if (rest === 'status') return out.status;
      if (rest === 'body') return out.body;
      if (rest === 'timeMs') return out.timeMs;
      if (rest === 'json') return out.json;
      if (rest.startsWith('json.')) return getByPath(out.json, rest.slice(5));
      if (rest.startsWith('header.') || rest.startsWith('headers.')) {
        const hName = rest.replace(/^headers?\./, '').toLowerCase();
        const headers = out.headers || {};
        const matchKey = Object.keys(headers).find((k) => k.toLowerCase() === hName);
        return matchKey ? headers[matchKey] : undefined;
      }
      if (rest === 'dbResult') return out.dbResult;
      if (rest.startsWith('dbResult.')) return getByPath(out.dbResult, rest.slice(9));
      return getByPath(out, rest);
    }

    if (dbResult && (key === 'dbResult' || key.startsWith('dbResult.'))) {
      return key === 'dbResult' ? dbResult : getByPath(dbResult, key.slice(9));
    }

    if (Object.prototype.hasOwnProperty.call(scopeVars, key)) {
      return scopeVars[key];
    }
    if (key.includes('.') || key.includes('[')) {
      const resolved = getByPath(scopeVars, key);
      if (resolved !== undefined) return resolved;
    }
    return undefined;
  }

  function interpolateValue(value, scopeVars, nodeOutputs, dbResult = null) {
    if (typeof value === 'string') {
      return value.replace(/\{\{([^}]+)\}\}/g, (match, rawKey) => {
        const resolved = resolveExpression(rawKey, scopeVars, nodeOutputs, dbResult);
        if (resolved === undefined) return match;
        if (typeof resolved === 'object' && resolved !== null) return JSON.stringify(resolved);
        return String(resolved);
      });
    }
    if (Array.isArray(value)) {
      return value.map((item) => interpolateValue(item, scopeVars, nodeOutputs, dbResult));
    }
    if (value && typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = interpolateValue(v, scopeVars, nodeOutputs, dbResult);
      }
      return out;
    }
    return value;
  }

  function evaluateOperator(actual, operator, target) {
    switch (operator) {
      case '==':
        return String(actual) === String(target);
      case '!=':
        return String(actual) !== String(target);
      case 'contains':
        return actual !== undefined && actual !== null && String(actual).includes(String(target));
      case 'exists':
        return actual !== undefined && actual !== null && actual !== '';
      case '>': {
        const a = toFiniteNumber(actual);
        const t = toFiniteNumber(target);
        return !Number.isNaN(a) && !Number.isNaN(t) && a > t;
      }
      case '>=': {
        const a = toFiniteNumber(actual);
        const t = toFiniteNumber(target);
        return !Number.isNaN(a) && !Number.isNaN(t) && a >= t;
      }
      case '<': {
        const a = toFiniteNumber(actual);
        const t = toFiniteNumber(target);
        return !Number.isNaN(a) && !Number.isNaN(t) && a < t;
      }
      case '<=': {
        const a = toFiniteNumber(actual);
        const t = toFiniteNumber(target);
        return !Number.isNaN(a) && !Number.isNaN(t) && a <= t;
      }
      case 'regex': {
        try {
          return actual !== undefined && new RegExp(String(target)).test(String(actual));
        } catch {
          return false;
        }
      }
      default:
        return false;
    }
  }

  function normalizeResponse(rawRes) {
    if (!rawRes || typeof rawRes !== 'object') {
      return { ok: false, status: 0, headers: {}, body: '', json: null, error: 'Empty response' };
    }
    let json = rawRes.json !== undefined ? rawRes.json : null;
    if (json === null && typeof rawRes.body === 'string' && rawRes.body.trim()) {
      try {
        json = JSON.parse(rawRes.body);
      } catch {
        json = null;
      }
    }
    return {
      ...rawRes,
      ok: rawRes.ok !== false,
      json
    };
  }

  /**
   * Executes a flow graph with injected side-effects.
   */
  async function executeFlow(flowDoc, options = {}) {
    const {
      runRequest = async () => ({ ok: true, status: 200, headers: {}, body: '{}' }),
      runSql = async () => ({ ok: true, rows: [] }),
      sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      onNodeEvent = null,
      maxSteps = 500,
      initialVariables = {}
    } = options;

    const nodes = Array.isArray(flowDoc?.nodes) ? flowDoc.nodes : [];
    const edges = Array.isArray(flowDoc?.edges) ? flowDoc.edges : [];

    const nodeMap = new Map();
    const outgoing = new Map();
    const inDegree = new Map();
    const nodeStatuses = {};
    const nodeOutputs = {};
    const results = [];

    for (const n of nodes) {
      if (!n || !n.id) continue;
      nodeMap.set(n.id, n);
      outgoing.set(n.id, []);
      inDegree.set(n.id, 0);
      nodeStatuses[n.id] = 'skipped';
    }

    for (const e of edges) {
      if (!e || !nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
      outgoing.get(e.from).push(e);
      inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
    }

    let stepsExecuted = 0;
    let overallOk = true;
    let fatalError = null;

    function emit(payload) {
      if (typeof onNodeEvent === 'function') {
        try {
          onNodeEvent(payload);
        } catch {
          // Ignore UI listener errors so flow execution stays deterministic.
        }
      }
    }

    async function runNode(nodeId, scopeVars, stopAtNodeId = null) {
      if (stopAtNodeId && nodeId === stopAtNodeId) return;
      const node = nodeMap.get(nodeId);
      if (!node) return;

      if (stepsExecuted >= maxSteps) {
        const err = new Error(`Execution aborted: maxSteps (${maxSteps}) exceeded.`);
        err.code = 'MAX_STEPS_EXCEEDED';
        throw err;
      }

      stepsExecuted += 1;
      const startedAt = Date.now();
      emit({ type: 'node:start', nodeId: node.id, node, status: 'running', step: stepsExecuted });

      const localVars = { ...scopeVars };
      if (node.bindings && typeof node.bindings === 'object') {
        for (const [k, v] of Object.entries(node.bindings)) {
          localVars[k] = interpolateValue(v, scopeVars, nodeOutputs);
        }
      }

      let status = 'passed';
      let errorMsg = null;
      let nextEdges = [];
      let extraStepData = {};

      try {
        if (node.type === 'request') {
          const rawRes = await runRequest(node, localVars, {
            interpolate: (val) => interpolateValue(val, localVars, nodeOutputs),
            nodeOutputs
          });
          const res = normalizeResponse(rawRes);
          nodeOutputs[node.id] = res;
          if (!res.ok) {
            status = 'failed';
            errorMsg = res.error?.message || res.error || `Request failed with status ${res.status}`;
          }
          extraStepData.output = res;
          nextEdges = (outgoing.get(node.id) || []).filter((e) => !e.port || e.port === 'out' || e.port === 'next');
        } else if (node.type === 'condition') {
          const actual = resolveExpression(node.source, localVars, nodeOutputs);
          const target = interpolateValue(node.target, localVars, nodeOutputs);
          const branch = evaluateOperator(actual, node.operator, target);
          nodeOutputs[node.id] = { result: branch, actual, operator: node.operator, target };
          extraStepData.output = nodeOutputs[node.id];
          const wantPort = branch ? 'true' : 'false';
          nextEdges = (outgoing.get(node.id) || []).filter((e) => e.port === wantPort);
        } else if (node.type === 'foreach') {
          let items = resolveExpression(node.itemsExpr, localVars, nodeOutputs);
          if (typeof items === 'string') {
            try {
              items = JSON.parse(items);
            } catch {
              // Keep as non-array to report clear error below.
            }
          }
          if (items === undefined || items === null) items = [];
          if (!Array.isArray(items)) {
            status = 'failed';
            errorMsg = `foreach itemsExpr "${node.itemsExpr}" did not resolve to an array.`;
          } else {
            const itemVar = node.itemVar || 'currentItem';
            const maxIter = Number.isFinite(Number(node.maxIterations)) ? Math.max(0, Number(node.maxIterations)) : 100;
            const limit = Math.min(items.length, maxIter);
            const bodyEdges = (outgoing.get(node.id) || []).filter((e) => e.port === 'body');
            for (let i = 0; i < limit; i += 1) {
              const iterVars = { ...localVars, [itemVar]: items[i], itemIndex: i };
              for (const edge of bodyEdges) {
                await runNode(edge.to, iterVars, node.id);
              }
            }
            nodeOutputs[node.id] = { count: limit, items: items.slice(0, limit) };
            extraStepData.output = nodeOutputs[node.id];
          }
          nextEdges = (outgoing.get(node.id) || []).filter((e) => e.port === 'out' || e.port === 'next' || e.port === 'done');
        } else if (node.type === 'delay') {
          const msVal = interpolateValue(node.ms ?? 0, localVars, nodeOutputs);
          const ms = Math.max(0, Number(msVal) || 0);
          await sleep(ms);
          nodeOutputs[node.id] = { ms };
          extraStepData.output = nodeOutputs[node.id];
          nextEdges = (outgoing.get(node.id) || []).filter((e) => !e.port || e.port === 'out' || e.port === 'next');
        } else if (node.type === 'sql_assert') {
          const query = interpolateValue(node.query || '', localVars, nodeOutputs);
          const params = Array.isArray(node.params)
            ? node.params.map((p) => interpolateValue(p, localVars, nodeOutputs))
            : [];
          const dbResult = await runSql({ query, params, node, vars: localVars });
          nodeOutputs[node.id] = { dbResult };

          const assertionResults = [];
          let allPassed = dbResult && dbResult.ok !== false;
          for (const rule of node.assertions || []) {
            if (!rule || rule.enabled === false) continue;
            const actual = resolveExpression(rule.source, localVars, nodeOutputs, dbResult);
            const target = interpolateValue(rule.target, localVars, nodeOutputs, dbResult);
            const passed = evaluateOperator(actual, rule.operator, target);
            if (!passed) allPassed = false;
            assertionResults.push({
              source: rule.source,
              operator: rule.operator,
              target,
              actual,
              passed
            });
          }
          if (!allPassed) {
            status = 'failed';
            errorMsg = dbResult?.error || 'SQL assertion failed.';
          }
          extraStepData.output = { dbResult };
          extraStepData.assertions = assertionResults;
          nextEdges = (outgoing.get(node.id) || []).filter((e) => !e.port || e.port === 'out' || e.port === 'next');
        } else {
          status = 'failed';
          errorMsg = `Unsupported node type "${node.type}".`;
        }
      } catch (err) {
        if (err && err.code === 'MAX_STEPS_EXCEEDED') throw err;
        status = 'failed';
        errorMsg = err?.message || String(err);
      }

      if (status === 'failed') overallOk = false;
      nodeStatuses[node.id] = status;

      const stepResult = {
        nodeId: node.id,
        type: node.type,
        label: node.label || node.id,
        status,
        durationMs: Date.now() - startedAt,
        ...(errorMsg ? { error: errorMsg } : {}),
        ...extraStepData
      };
      results.push(stepResult);
      emit({ type: 'node:end', nodeId: node.id, node, status, result: stepResult, step: stepsExecuted });

      if (status === 'passed' || node.continueOnError === true) {
        for (const edge of nextEdges) {
          await runNode(edge.to, localVars, stopAtNodeId);
        }
      }
    }

    const roots = nodes.filter((n) => n && n.id && (inDegree.get(n.id) || 0) === 0).map((n) => n.id);
    if (roots.length === 0 && nodes.length > 0 && nodes[0]?.id) {
      roots.push(nodes[0].id);
    }

    try {
      for (const rootId of roots) {
        await runNode(rootId, { ...initialVariables });
      }
    } catch (err) {
      overallOk = false;
      fatalError = err?.message || String(err);
    }

    return {
      ok: overallOk && !fatalError,
      stepsExecuted,
      nodeStatuses,
      results,
      nodeOutputs,
      ...(fatalError ? { error: fatalError } : {})
    };
  }

  return {
    validateFlow,
    executeFlow,
    interpolateValue,
    resolveExpression
  };
});
