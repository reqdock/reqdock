(function (root, factory) {
  const examples =
    typeof module === 'object' && module.exports ? require('./mock-examples') : root.CDO.mockExamples;
  const api = factory(examples);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CDO = root.CDO || {};
    root.CDO.har = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (mockExamples) {
  'use strict';

  const SENSITIVE_RE = /(authorization|cookie|token|secret|api[-_]?key|password|passwd|credential|session|signature)/i;
  const SKIPPED_HEADERS = new Set(['content-length', 'host', 'connection', 'accept-encoding']);
  const STATIC_TYPES = new Set(['image', 'font', 'stylesheet', 'script', 'media']);
  const STATIC_EXT_RE = /\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|css|m?js|map)$/i;

  function safeUrl(url) {
    try {
      return new URL(url);
    } catch {
      return null;
    }
  }

  // Esvazia valores sensíveis da query sem reencodar o resto da URL.
  function scrubQuery(url) {
    return String(url).replace(/([?&])([^=&#]+)=([^&#]*)/g, (match, sep, key) =>
      SENSITIVE_RE.test(key) ? `${sep}${key}=` : match
    );
  }

  function toBody(postData, keep, count) {
    if (!postData) return { mode: 'none' };
    const mime = String(postData.mimeType || '').toLowerCase();
    const row = (key, value) => {
      const hide = !keep && SENSITIVE_RE.test(key);
      if (hide) count();
      return { key, value: hide ? '' : String(value ?? ''), enabled: true };
    };
    if (mime.includes('x-www-form-urlencoded')) {
      const pairs = postData.params?.length
        ? postData.params.map((p) => [p.name, p.value])
        : [...new URLSearchParams(postData.text || '')];
      return { mode: 'urlencoded', urlencoded: pairs.map(([k, v]) => row(k, v)) };
    }
    if (mime.includes('multipart') && postData.params?.length) {
      return { mode: 'formdata', formdata: postData.params.map((p) => ({ ...row(p.name, p.value), type: 'text' })) };
    }
    let text = String(postData.text || '');
    if (mime.includes('json')) {
      if (!keep) {
        try {
          let hidden = false;
          const clean = JSON.stringify(
            JSON.parse(text),
            (key, value) => {
              if (key && typeof value === 'string' && SENSITIVE_RE.test(key)) {
                hidden = true;
                count();
                return '';
              }
              return value;
            },
            2
          );
          if (hidden) text = clean;
        } catch {}
      }
      return { mode: 'json', raw: text };
    }
    return text ? { mode: 'raw', raw: text } : { mode: 'none' };
  }

  function parseHar(text, { groupByHost = true, skipStatic = true, hostFilter = '', dedupe = true, keepCredentials = false, withExamples = false } = {}) {
    const har = typeof text === 'string' ? JSON.parse(text.replace(/^\uFEFF/, '')) : text;
    const entries = har?.log?.entries;
    if (!Array.isArray(entries)) throw new Error('Arquivo HAR inválido: falta log.entries.');

    const requests = [];
    const seen = new Set();
    let hiddenCount = 0;
    let firstHost = '';
    const count = () => { hiddenCount += 1; };

    for (const entry of entries) {
      const req = entry?.request;
      const url = safeUrl(req?.url);
      if (!url || !/^https?:$/.test(url.protocol)) continue;
      if (skipStatic && (STATIC_TYPES.has(entry._resourceType) || STATIC_EXT_RE.test(url.pathname))) continue;
      if (hostFilter && !url.hostname.includes(hostFilter)) continue;
      const method = String(req.method || 'GET').toUpperCase();
      const key = `${method} ${req.url} ${req.postData?.text || JSON.stringify(req.postData?.params || '')}`;
      if (dedupe && seen.has(key)) continue;
      seen.add(key);
      firstHost = firstHost || url.hostname;

      const headers = (req.headers || [])
        .filter((h) => h?.name && !h.name.startsWith(':') && !SKIPPED_HEADERS.has(h.name.toLowerCase()))
        .map((h) => {
          const hide = !keepCredentials && SENSITIVE_RE.test(h.name);
          if (hide) count();
          return { key: h.name, value: hide ? '' : String(h.value ?? ''), enabled: !hide };
        });

      const spec = {
        name: `${method} ${url.pathname}`,
        folder: groupByHost ? url.hostname : '',
        method,
        url: keepCredentials ? req.url : scrubQuery(req.url),
        headers,
        body: toBody(req.postData, keepCredentials, count)
      };

      if (withExamples && entry.response) {
        const content = entry.response.content || {};
        const built = mockExamples.buildExample(
          {
            status: entry.response.status,
            headers: Object.fromEntries((entry.response.headers || []).filter((h) => !h.name.startsWith(':')).map((h) => [h.name, h.value])),
            body: content.text || '',
            bodyEncoding: content.encoding
          },
          `${entry.response.status} (HAR)`
        );
        if (built.ok) spec.mockExamples = [built.example];
      }
      requests.push(spec);
    }

    const warnings = [];
    if (hiddenCount) warnings.push(`${hiddenCount} credencial(is) removida(s).`);
    return { name: `HAR ${firstHost} (${new Date().toISOString().slice(0, 10)})`, requests, warnings };
  }

  const pairs = (rows) => rows.map(([name, value]) => ({ name: String(name), value: String(value ?? '') }));
  const ms = (v) => (typeof v === 'number' && v >= 0 ? v : -1);

  function toHar(entries, { creator = 'ReqDock', secrets = [] } = {}) {
    const hidden = (name, value) => (SENSITIVE_RE.test(name) ? '' : value);
    const log = {
      version: '1.2',
      creator: { name: creator, version: '1' },
      entries: (entries || []).map((e) => {
        const response = e.response || {};
        const url = scrubQuery(e.resolvedUrl || e.url || '');
        const t = response.timings || {};
        const reqHeaders = (e.headers || []).filter((h) => h && h.key && h.enabled !== false);
        const resHeaders = Object.entries(response.headers || {});
        const body = e.body || {};
        let postData;
        if (body.mode === 'json' || body.mode === 'raw') {
          postData = { mimeType: body.mode === 'json' ? 'application/json' : 'text/plain', text: body.raw || '' };
        } else if (body.mode === 'urlencoded') {
          postData = {
            mimeType: 'application/x-www-form-urlencoded',
            params: pairs((body.urlencoded || []).filter((p) => p.key && p.enabled !== false).map((p) => [p.key, hidden(p.key, p.value)]))
          };
        }
        const content = {
          size: Number(response.sizeBytes) || 0,
          mimeType: String(resHeaders.find(([k]) => k.toLowerCase() === 'content-type')?.[1] || ''),
          text: String(response.body || '')
        };
        if (response.bodyEncoding === 'base64') content.encoding = 'base64';
        const parsedUrl = safeUrl(url);
        return {
          startedDateTime: e.timestamp || new Date().toISOString(),
          time: Number(e.timeMs) || 0,
          request: {
            method: e.method || 'GET',
            url,
            httpVersion: 'HTTP/1.1',
            cookies: [],
            headers: pairs(reqHeaders.map((h) => [h.key, hidden(h.key, h.value)])),
            queryString: pairs(parsedUrl ? [...parsedUrl.searchParams] : []),
            ...(postData ? { postData } : {}),
            headersSize: -1,
            bodySize: -1
          },
          response: {
            status: Number(e.status ?? response.status) || 0,
            statusText: e.statusText || '',
            httpVersion: 'HTTP/1.1',
            cookies: [],
            headers: pairs(resHeaders.map(([k, v]) => [k, hidden(k, Array.isArray(v) ? v.join(', ') : v)])),
            content,
            redirectURL: '',
            headersSize: -1,
            bodySize: -1
          },
          cache: {},
          timings: { dns: ms(t.dnsMs), connect: ms(t.connectMs), ssl: ms(t.tlsMs), send: 0, wait: ms(t.ttfbMs), receive: ms(t.downloadMs) }
        };
      })
    };

    // Valores secretos saem de qualquer string (URL, body, resposta).
    const sorted = [...secrets].filter(Boolean).map(String).sort((a, b) => b.length - a.length);
    return JSON.stringify(
      { log },
      (key, value) => {
        if (typeof value !== 'string') return value;
        return sorted.reduce((out, s) => out.split(s).join('••••').split(encodeURIComponent(s)).join('••••'), value);
      },
      2
    );
  }

  return { parseHar, toHar };
});
