(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CDO = root.CDO || {};
    root.CDO.bugReport = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const MAX_MD_BODY_BYTES = 262144; // 256 KB
  const MAX_REPRO_BODY_BYTES = 2097152; // 2 MB

  const SENSITIVE_HEADER_RE = /(authorization|proxy-authorization|cookie|set-cookie|x-api-key|token|secret|api[-_]?key|password|credential|session)/i;
  const SENSITIVE_VAR_RE = /(token|secret|key|pass|credential|auth)/i;
  const SECRET_AUTH_FIELDS = [
    'token',
    'password',
    'keyValue',
    'clientSecret',
    'secretKey',
    'sessionToken',
    'secret',
    'accessToken',
    'refreshToken',
    'apiKey',
    'digestAuthorization'
  ];

  const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }) : null;

  const nodeEscapeHtml = (() => {
    if (typeof require === 'function') {
      try {
        const mod = require('./escape');
        return mod && typeof mod.escapeHtml === 'function' ? mod.escapeHtml : null;
      } catch {
        return null;
      }
    }
    return null;
  })();

  function fallbackEscapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeHtml(value) {
    const fn = (root && root.CDO && root.CDO.escape && root.CDO.escape.escapeHtml) || nodeEscapeHtml || fallbackEscapeHtml;
    return fn(value);
  }

  function utf8ByteLength(str) {
    const s = typeof str === 'string' ? str : String(str ?? '');
    if (textEncoder) {
      return textEncoder.encode(s).length;
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.byteLength(s, 'utf8');
    }
    let bytes = 0;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          bytes += 4;
          i++;
        } else {
          bytes += 3;
        }
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  function formatByteLimitLabel(maxBytes) {
    if (maxBytes === MAX_MD_BODY_BYTES) return '256 KB';
    if (maxBytes === MAX_REPRO_BODY_BYTES) return '2 MB';
    if (maxBytes >= 1048576 && maxBytes % 1048576 === 0) return `${maxBytes / 1048576} MB`;
    if (maxBytes >= 1024 && maxBytes % 1024 === 0) return `${maxBytes / 1024} KB`;
    return `${maxBytes} B`;
  }

  function truncateUtf8Bytes(str, maxBytes, suffix) {
    const s = typeof str === 'string' ? str : String(str ?? '');
    if (!Number.isFinite(maxBytes) || maxBytes < 0) return s;

    const effectiveSuffix = suffix !== undefined
      ? String(suffix)
      : `\n...[truncado em ${formatByteLimitLabel(maxBytes)}]`;

    if (textEncoder && textDecoder) {
      const encoded = textEncoder.encode(s);
      if (encoded.length <= maxBytes) return s;

      const suffixBytes = effectiveSuffix ? textEncoder.encode(effectiveSuffix) : new Uint8Array(0);
      const useSuffix = Boolean(effectiveSuffix) && maxBytes >= suffixBytes.length;
      const budget = useSuffix ? maxBytes - suffixBytes.length : maxBytes;

      let end = Math.min(budget, encoded.length);
      if (end < encoded.length && (encoded[end] & 0xC0) === 0x80) {
        while (end > 0 && (encoded[end] & 0xC0) === 0x80) {
          end--;
        }
      }

      let prefix = textDecoder.decode(encoded.subarray(0, end));
      if (prefix.length > 0) {
        const lastCode = prefix.charCodeAt(prefix.length - 1);
        if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
          prefix = prefix.slice(0, -1);
        }
      }
      return useSuffix ? prefix + effectiveSuffix : prefix;
    }

    if (utf8ByteLength(s) <= maxBytes) return s;
    const suffixLen = effectiveSuffix ? utf8ByteLength(effectiveSuffix) : 0;
    const useSuffix = Boolean(effectiveSuffix) && maxBytes >= suffixLen;
    const budget = useSuffix ? maxBytes - suffixLen : maxBytes;

    let lo = 0;
    let hi = s.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (utf8ByteLength(s.slice(0, mid)) <= budget) lo = mid;
      else hi = mid - 1;
    }
    if (lo > 0) {
      const code = s.charCodeAt(lo - 1);
      if (code >= 0xD800 && code <= 0xDBFF) lo--;
    }
    return useSuffix ? s.slice(0, lo) + effectiveSuffix : s.slice(0, lo);
  }

  function isTemplateRef(value) {
    const s = String(value ?? '').trim();
    return /^\{\{[^}]+\}\}$/.test(s);
  }

  const REDACTED_SECRET_MARKER = '[REDACTED_SECRET]';
  const PRESERVED_MASKS = [
    REDACTED_SECRET_MARKER,
    '***@***.***',
    '****-****-****-****',
    '***.***.***-**'
  ];
  const PRESERVED_ENCODE_TARGETS = ['{{', ...PRESERVED_MASKS];

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function addSecretVariants(unique, val) {
    if (typeof val !== 'string' || val.length === 0) return;
    unique.add(val);
    try {
      const jsonEscaped = JSON.stringify(val).slice(1, -1);
      if (jsonEscaped && jsonEscaped !== val) unique.add(jsonEscaped);
    } catch {
      // Ignore unserializable values
    }
    try {
      const encoded = encodeURIComponent(val);
      if (encoded !== val) {
        unique.add(encoded);
        const lowerEncoded = encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
        if (lowerEncoded !== encoded) unique.add(lowerEncoded);
        const plusEncoded = encoded.replace(/%20/g, '+');
        if (plusEncoded !== encoded) unique.add(plusEncoded);
        const lowerPlusEncoded = lowerEncoded.replace(/%20/g, '+');
        if (lowerPlusEncoded !== lowerEncoded) unique.add(lowerPlusEncoded);
      }
    } catch {
      // Ignore malformed surrogate pairs
    }
  }

  function prepareSecretValues(secretValues) {
    if (!Array.isArray(secretValues)) return [];
    const unique = new Set();
    for (const val of secretValues) {
      addSecretVariants(unique, val);
    }
    return Array.from(unique).sort((a, b) => b.length - a.length);
  }

  function compileSecretRegex(sortedSecrets) {
    if (!sortedSecrets || sortedSecrets.length === 0) return null;
    const longer = [];
    const shorterOrEqual = [];
    for (const s of sortedSecrets) {
      if (!s) continue;
      if (s.length > REDACTED_SECRET_MARKER.length) longer.push(escapeRegExp(s));
      else shorterOrEqual.push(escapeRegExp(s));
    }
    if (longer.length === 0 && shorterOrEqual.length === 0) return null;
    const parts = [...longer, escapeRegExp(REDACTED_SECRET_MARKER), ...shorterOrEqual];
    return new RegExp(parts.join('|'), 'g');
  }

  function replaceSecrets(text, sortedSecretsOrRegex) {
    const s = typeof text === 'string' ? text : String(text ?? '');
    if (!s || !sortedSecretsOrRegex) return s;
    const re = sortedSecretsOrRegex instanceof RegExp
      ? sortedSecretsOrRegex
      : compileSecretRegex(sortedSecretsOrRegex);
    if (!re) return s;
    return s.replace(re, REDACTED_SECRET_MARKER);
  }

  function isValidLuhn(input) {
    const digits = String(input ?? '').replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) return false;
    if (/^0+$/.test(digits)) return false;
    let sum = 0;
    let shouldDouble = false;
    for (let i = digits.length - 1; i >= 0; i--) {
      let d = digits.charCodeAt(i) - 48;
      if (shouldDouble) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
      shouldDouble = !shouldDouble;
    }
    return sum % 10 === 0;
  }

  function isAsciiAlpha(code) {
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  }

  function isAsciiDigit(code) {
    return code >= 48 && code <= 57;
  }

  function isAsciiAlnum(code) {
    return isAsciiAlpha(code) || isAsciiDigit(code);
  }

  function isEmailLocalChar(code) {
    // [a-zA-Z0-9._%+-]
    return isAsciiAlnum(code) || code === 46 || code === 95 || code === 37 || code === 43 || code === 45;
  }

  function isEmailDomainChar(code) {
    // [a-zA-Z0-9.-]
    return isAsciiAlnum(code) || code === 46 || code === 45;
  }

  function maskEmailsLinear(str) {
    if (!str.includes('@')) return str;
    const len = str.length;
    const chunks = [];
    let cursor = 0;
    let searchFrom = 0;

    while (searchFrom < len) {
      const at = str.indexOf('@', searchFrom);
      if (at === -1) break;

      let localStart = at;
      while (localStart > cursor && isEmailLocalChar(str.charCodeAt(localStart - 1))) {
        localStart--;
      }
      if (localStart === at) {
        searchFrom = at + 1;
        continue;
      }

      let domainEnd = at + 1;
      while (domainEnd < len && isEmailDomainChar(str.charCodeAt(domainEnd))) {
        domainEnd++;
      }

      // Find rightmost valid .<alpha{2,}> within [at + 1, domainEnd) in O(domainLength)
      let matchEnd = -1;
      let alphaRun = 0;
      for (let k = domainEnd - 1; k > at + 1; k--) {
        const code = str.charCodeAt(k);
        if (isAsciiAlpha(code)) {
          alphaRun++;
        } else {
          if (code === 46 && alphaRun >= 2) {
            matchEnd = k + 1 + alphaRun;
            break;
          }
          alphaRun = 0;
        }
      }

      if (matchEnd === -1) {
        // No '@' can appear inside [at + 1, domainEnd) since '@' is not a domain char
        searchFrom = domainEnd;
        continue;
      }

      if (localStart > cursor) {
        chunks.push(str.slice(cursor, localStart));
      }
      chunks.push('***@***.***');
      cursor = matchEnd;
      searchFrom = matchEnd;
    }

    if (cursor === 0) return str;
    if (cursor < len) chunks.push(str.slice(cursor));
    return chunks.join('');
  }

  function maskCardsLinear(str) {
    const len = str.length;
    const chunks = [];
    let cursor = 0;
    let i = 0;

    function isLuhnSlice(digitStr) {
      if (digitStr.length < 13 || digitStr.length > 19) return false;
      let nonZero = false;
      let sum = 0;
      let shouldDouble = false;
      for (let k = digitStr.length - 1; k >= 0; k--) {
        const d = digitStr.charCodeAt(k) - 48;
        if (d !== 0) nonZero = true;
        let add = d;
        if (shouldDouble) {
          add *= 2;
          if (add > 9) add -= 9;
        }
        sum += add;
        shouldDouble = !shouldDouble;
      }
      return nonZero && sum % 10 === 0;
    }

    function extractDigits(start, end) {
      let digits = '';
      for (let k = start; k < end; k++) {
        const c = str.charCodeAt(k);
        if (isAsciiDigit(c)) digits += str[k];
      }
      return digits;
    }

    while (i < len) {
      const code = str.charCodeAt(i);
      if (!isAsciiDigit(code)) {
        i++;
        continue;
      }
      if (i > 0 && isAsciiAlnum(str.charCodeAt(i - 1))) {
        while (i < len && isAsciiDigit(str.charCodeAt(i))) i++;
        continue;
      }

      let j = i;
      const simpleStarts = [];
      const simpleEnds = [];
      const simpleLens = [];
      let simpleTotalDigits = 0;

      function flushSimpleBlock(lastEndsWithAlnum) {
        const count = simpleStarts.length;
        if (count === 0) return;
        let remaining = simpleTotalDigits;
        if (!lastEndsWithAlnum && remaining >= 13) {
          for (let s = 0; s < count && remaining >= 13; s++) {
            if (remaining <= 19) {
              const segStart = simpleStarts[s];
              const segEnd = simpleEnds[count - 1];
              if (isLuhnSlice(extractDigits(segStart, segEnd))) {
                if (segStart > cursor) chunks.push(str.slice(cursor, segStart));
                chunks.push('****-****-****-****');
                cursor = segEnd;
                break;
              }
            }
            remaining -= simpleLens[s];
          }
        }
        simpleStarts.length = 0;
        simpleEnds.length = 0;
        simpleLens.length = 0;
        simpleTotalDigits = 0;
      }

      while (j < len) {
        const segStart = j;
        let segDigits = 0;
        let hasHyphen = false;

        while (j < len) {
          while (j < len && isAsciiDigit(str.charCodeAt(j))) {
            segDigits++;
            j++;
          }
          if (j + 1 < len && str.charCodeAt(j) === 45 && isAsciiDigit(str.charCodeAt(j + 1))) {
            hasHyphen = true;
            j++;
          } else {
            break;
          }
        }

        const segEnd = j;
        const nextIsSpaceDigit = (j + 1 < len && str.charCodeAt(j) === 32 && isAsciiDigit(str.charCodeAt(j + 1)));
        const segEndsWithAlnum = !nextIsSpaceDigit && segEnd < len && isAsciiAlnum(str.charCodeAt(segEnd));

        if (hasHyphen || segDigits >= 13) {
          flushSimpleBlock(false);
          if (!segEndsWithAlnum && segDigits >= 13 && segDigits <= 19) {
            if (isLuhnSlice(extractDigits(segStart, segEnd))) {
              if (segStart > cursor) chunks.push(str.slice(cursor, segStart));
              chunks.push('****-****-****-****');
              cursor = segEnd;
            }
          }
        } else {
          simpleStarts.push(segStart);
          simpleEnds.push(segEnd);
          simpleLens.push(segDigits);
          simpleTotalDigits += segDigits;
        }

        if (nextIsSpaceDigit) {
          j++;
        } else {
          flushSimpleBlock(segEndsWithAlnum);
          break;
        }
      }

      i = j;
    }

    if (cursor === 0) return str;
    if (cursor < len) chunks.push(str.slice(cursor));
    return chunks.join('');
  }

  function chooseTemplateSentinel(str) {
    if (!str.includes('\uE000')) return '\uE000';
    const used = new Set();
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c >= 0xE000 && c <= 0xF8FF) used.add(c);
    }
    for (let c = 0xE000; c <= 0xF8FF; c++) {
      if (!used.has(c)) return String.fromCharCode(c);
    }
    let sentinel = '\uE000\uE001';
    while (str.includes(sentinel)) sentinel += '\uE002';
    return sentinel;
  }

  function protectTemplateTokens(str, sentinel) {
    const tokens = [];
    if (!str.includes('{{')) return { text: str, tokens };
    const len = str.length;
    const chunks = [];
    let pos = 0;

    while (pos < len) {
      const open = str.indexOf('{{', pos);
      if (open === -1) break;
      const nextClose = str.indexOf('}', open + 2);
      if (nextClose === -1) break;

      if (nextClose + 1 < len && str[nextClose + 1] === '}' && nextClose > open + 2) {
        if (open > pos) chunks.push(str.slice(pos, open));
        tokens.push(str.slice(open, nextClose + 2));
        chunks.push(sentinel);
        pos = nextClose + 2;
      } else {
        chunks.push(str.slice(pos, nextClose + 1));
        pos = nextClose + 1;
      }
    }

    if (tokens.length === 0) return { text: str, tokens };
    if (pos < len) chunks.push(str.slice(pos));
    return { text: chunks.join(''), tokens };
  }

  function maskPii(text) {
    if (text == null) return '';
    const str = String(text);
    if (!str) return '';

    const sentinel = str.includes('{{') ? chooseTemplateSentinel(str) : '';
    const { text: protectedStr, tokens } = sentinel
      ? protectTemplateTokens(str, sentinel)
      : { text: str, tokens: [] };

    // 1. Emails first so numeric local-parts are masked as emails rather than partial CPFs
    let out = maskEmailsLinear(protectedStr);

    // 2. Valid Luhn 13-19 digit cards (spaces or hyphens allowed between digits)
    out = maskCardsLinear(out);

    // 3. CPFs (11 digits formatted or unformatted)
    out = out.replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '***.***.***-**');

    // Restore protected {{...}} template tokens in O(n) single pass
    if (tokens.length > 0) {
      const restored = [];
      let pos = 0;
      let tokIdx = 0;
      const sLen = sentinel.length;
      while (pos < out.length && tokIdx < tokens.length) {
        const idx = out.indexOf(sentinel, pos);
        if (idx === -1) break;
        if (idx > pos) restored.push(out.slice(pos, idx));
        restored.push(tokens[tokIdx++]);
        pos = idx + sLen;
      }
      if (pos < out.length) restored.push(out.slice(pos));
      out = restored.join('');
    }

    return out;
  }

  function redactUrlUserinfo(url) {
    if (typeof url !== 'string' || !url) return '';
    return url.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/?#]+)/, (full, scheme, authority) => {
      const atIdx = authority.lastIndexOf('@');
      if (atIdx === -1) return full;
      const rawInfo = authority.slice(0, atIdx);
      const hostPart = authority.slice(atIdx + 1);
      const colonIdx = rawInfo.indexOf(':');
      if (colonIdx !== -1) {
        const user = rawInfo.slice(0, colonIdx);
        const pass = rawInfo.slice(colonIdx + 1);
        const cleanUser = isTemplateRef(user) ? user : '[REDACTED]';
        const cleanPass = isTemplateRef(pass) ? pass : '[REDACTED]';
        return `${scheme}${cleanUser}:${cleanPass}@${hostPart}`;
      }
      return `${scheme}${isTemplateRef(rawInfo) ? rawInfo : '[REDACTED]'}@${hostPart}`;
    });
  }

  function makeScrubber(sortedSecrets, shouldMaskPii) {
    const secretRegex = compileSecretRegex(sortedSecrets);
    function scrub(val) {
      if (val == null) return '';
      let out = replaceSecrets(String(val), secretRegex);
      if (shouldMaskPii) out = maskPii(out);
      return out;
    }
    scrub.secretRegex = secretRegex;
    scrub.maskPiiEnabled = Boolean(shouldMaskPii);
    return scrub;
  }

  function sanitizeAuth(auth, scrub) {
    if (!auth || typeof auth !== 'object') return { type: 'none' };
    const clean = { ...auth };
    for (const field of SECRET_AUTH_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(clean, field)) continue;
      const val = clean[field];
      if (val == null || String(val) === '') continue;
      if (isTemplateRef(val)) continue;
      clean[field] = '[REDACTED]';
    }
    if (typeof clean.username === 'string' && clean.username && !isTemplateRef(clean.username)) {
      clean.username = scrub(clean.username);
    }
    return clean;
  }

  function sanitizeHeaderArray(headers, scrub) {
    const out = [];
    if (Array.isArray(headers)) {
      for (const h of headers) {
        if (!h || typeof h !== 'object') continue;
        if (h.enabled === false) continue;
        const key = String(h.key || '').trim();
        if (!key) continue;
        const value = SENSITIVE_HEADER_RE.test(key)
          ? '[REDACTED]'
          : scrub(h.value ?? '');
        out.push({ key, value, ...(h.enabled !== undefined ? { enabled: h.enabled } : {}) });
      }
      return out;
    }
    if (headers && typeof headers === 'object') {
      for (const [rawKey, rawVal] of Object.entries(headers)) {
        const key = String(rawKey || '').trim();
        if (!key) continue;
        if (SENSITIVE_HEADER_RE.test(key)) {
          out.push({ key, value: '[REDACTED]' });
        } else if (Array.isArray(rawVal)) {
          for (const item of rawVal) {
            out.push({ key, value: scrub(item ?? '') });
          }
        } else {
          out.push({ key, value: scrub(rawVal ?? '') });
        }
      }
    }
    return out;
  }

  const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  function sanitizeResponseHeaders(headers, scrub) {
    const out = {};
    const scrubHeaderVal = (key, rawVal) => {
      const lower = key.toLowerCase();
      if (lower === 'location' || lower === 'content-location') {
        return sanitizeUrl(String(rawVal ?? ''), scrub);
      }
      return scrub(rawVal ?? '');
    };
    if (Array.isArray(headers)) {
      for (const h of headers) {
        if (!h || typeof h !== 'object' || h.enabled === false) continue;
        const key = String(h.key || '').trim();
        if (!key || FORBIDDEN_OBJECT_KEYS.has(key)) continue;
        out[key] = SENSITIVE_HEADER_RE.test(key) ? '[REDACTED]' : scrubHeaderVal(key, h.value);
      }
      return out;
    }
    if (!headers || typeof headers !== 'object') return out;
    for (const [rawKey, rawVal] of Object.entries(headers)) {
      const key = String(rawKey || '').trim();
      if (!key || FORBIDDEN_OBJECT_KEYS.has(key)) continue;
      if (SENSITIVE_HEADER_RE.test(key)) {
        out[key] = '[REDACTED]';
      } else if (Array.isArray(rawVal)) {
        out[key] = rawVal.map((item) => scrubHeaderVal(key, item));
      } else {
        out[key] = scrubHeaderVal(key, rawVal);
      }
    }
    return out;
  }

  function safeEncodeURIComponent(str) {
    try {
      return encodeURIComponent(str);
    } catch {
      let sanitized = '';
      for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if (code >= 0xD800 && code <= 0xDBFF) {
          if (i + 1 < str.length) {
            const next = str.charCodeAt(i + 1);
            if (next >= 0xDC00 && next <= 0xDFFF) {
              sanitized += str[i] + str[i + 1];
              i++;
              continue;
            }
          }
          sanitized += '\uFFFD';
        } else if (code >= 0xDC00 && code <= 0xDFFF) {
          sanitized += '\uFFFD';
        } else {
          sanitized += str[i];
        }
      }
      return encodeURIComponent(sanitized);
    }
  }

  function encodeUrlComponentPreservingMasks(value) {
    const str = String(value ?? '');
    if (!str) return '';
    const out = [];
    let pos = 0;
    const len = str.length;
    const nextHits = new Array(PRESERVED_ENCODE_TARGETS.length).fill(-2);
    let noMoreTemplates = false;

    while (pos < len) {
      let nextIdx = -1;
      let bestTarget = -1;

      for (let k = 0; k < PRESERVED_ENCODE_TARGETS.length; k++) {
        if (k === 0 && noMoreTemplates) continue;
        let hit = nextHits[k];
        if (hit === -2 || (hit !== -1 && hit < pos)) {
          hit = str.indexOf(PRESERVED_ENCODE_TARGETS[k], pos);
          nextHits[k] = hit;
        }
        if (hit !== -1 && (nextIdx === -1 || hit < nextIdx)) {
          nextIdx = hit;
          bestTarget = k;
        }
      }

      if (nextIdx === -1) {
        out.push(safeEncodeURIComponent(str.slice(pos)));
        break;
      }

      if (bestTarget === 0) {
        const close = str.indexOf('}', nextIdx + 2);
        if (close === -1) {
          out.push(safeEncodeURIComponent(str.slice(pos, nextIdx + 2)));
          pos = nextIdx + 2;
          noMoreTemplates = true;
          nextHits[0] = -1;
        } else if (close + 1 < len && str[close + 1] === '}' && close > nextIdx + 2) {
          if (nextIdx > pos) out.push(safeEncodeURIComponent(str.slice(pos, nextIdx)));
          out.push(str.slice(nextIdx, close + 2));
          pos = close + 2;
        } else {
          out.push(safeEncodeURIComponent(str.slice(pos, close + 1)));
          pos = close + 1;
        }
      } else {
        const mask = PRESERVED_ENCODE_TARGETS[bestTarget];
        if (nextIdx > pos) out.push(safeEncodeURIComponent(str.slice(pos, nextIdx)));
        out.push(mask);
        pos = nextIdx + mask.length;
      }
    }

    return out.join('');
  }

  function safeDecodeFormComponent(raw, treatPlusAsSpace) {
    const s = typeof raw === 'string' ? raw : String(raw ?? '');
    if (!s) return '';
    const normalized = treatPlusAsSpace ? s.replace(/\+/g, ' ') : s;
    if (!normalized.includes('%')) return normalized;
    try {
      return decodeURIComponent(normalized);
    } catch {
      return normalized.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
        try {
          return decodeURIComponent(seq);
        } catch {
          return seq;
        }
      });
    }
  }

  function scrubUrlEncodedComponent(rawPart, scrub) {
    if (typeof rawPart !== 'string' || !rawPart) return '';
    const secretRegex = scrub && scrub.secretRegex;
    const shouldMaskPii = Boolean(scrub && scrub.maskPiiEnabled);

    const decoded = safeDecodeFormComponent(rawPart, true);
    const decodedRedacted = replaceSecrets(decoded, secretRegex);
    let scrubbed = shouldMaskPii ? maskPii(decodedRedacted) : decodedRedacted;
    let changed = scrubbed !== decoded;

    if (rawPart.includes('+') && secretRegex) {
      const noPlus = safeDecodeFormComponent(rawPart, false);
      const noPlusRedacted = replaceSecrets(noPlus, secretRegex);
      if (noPlusRedacted !== noPlus && noPlusRedacted.replace(/\+/g, ' ') !== decodedRedacted) {
        const candidate = shouldMaskPii ? noPlusRedacted.replace(/\+/g, ' ') : noPlusRedacted;
        scrubbed = shouldMaskPii ? maskPii(candidate) : candidate;
        changed = true;
      }
    }

    if (!changed) {
      if ((rawPart.includes('%7B%7B') || rawPart.includes('%7b%7b')) && /\{\{[^}]+\}\}/.test(decoded)) {
        return encodeUrlComponentPreservingMasks(scrubbed);
      }
      return rawPart;
    }
    return encodeUrlComponentPreservingMasks(scrubbed);
  }

  function scrubUrlEncodedFormString(rawForm, scrub) {
    const s = typeof rawForm === 'string' ? rawForm : String(rawForm ?? '');
    if (!s) return '';
    return s.split('&').map((part) => {
      if (!part) return '';
      const eq = part.indexOf('=');
      if (eq === -1) return scrubUrlEncodedComponent(part, scrub);
      const rawKey = part.slice(0, eq);
      const rawVal = part.slice(eq + 1);
      return `${scrubUrlEncodedComponent(rawKey, scrub)}=${scrubUrlEncodedComponent(rawVal, scrub)}`;
    }).join('&');
  }

  function hasUrlEncodedContentType(headers) {
    if (Array.isArray(headers)) {
      return headers.some((h) => (
        h && typeof h === 'object' && h.enabled !== false &&
        String(h.key || '').trim().toLowerCase() === 'content-type' &&
        String(h.value || '').toLowerCase().includes('application/x-www-form-urlencoded')
      ));
    }
    if (headers && typeof headers === 'object') {
      for (const [k, v] of Object.entries(headers)) {
        if (String(k || '').trim().toLowerCase() === 'content-type') {
          const valStr = Array.isArray(v) ? v.join(';') : String(v ?? '');
          if (valStr.toLowerCase().includes('application/x-www-form-urlencoded')) return true;
        }
      }
    }
    return false;
  }

  function sanitizeUrl(rawUrl, scrub) {
    const u = redactUrlUserinfo(String(rawUrl || ''));
    if (!u) return '';
    const hashIdx = u.indexOf('#');
    const beforeHash = hashIdx === -1 ? u : u.slice(0, hashIdx);
    const rawHash = hashIdx === -1 ? '' : u.slice(hashIdx);
    const qIdx = beforeHash.indexOf('?');

    let scrubbedHash = '';
    if (rawHash) {
      scrubbedHash = rawHash.length > 1
        ? `#${scrubUrlEncodedFormString(rawHash.slice(1), scrub)}`
        : '#';
    }

    if (qIdx === -1) {
      return `${scrub(beforeHash)}${scrubbedHash}`;
    }
    const basePart = beforeHash.slice(0, qIdx);
    const queryPart = beforeHash.slice(qIdx + 1);
    const scrubbedQuery = queryPart ? scrubUrlEncodedFormString(queryPart, scrub) : '';
    return `${scrub(basePart)}?${scrubbedQuery}${scrubbedHash}`;
  }

  function serializeBodyObject(bodyObj, scrub) {
    if (!bodyObj || typeof bodyObj !== 'object') return '';
    const scrubFn = typeof scrub === 'function' ? scrub : (v) => String(v ?? '');
    const mode = bodyObj.mode || 'none';
    if (mode === 'none') return '';
    if (mode === 'json' || mode === 'raw') {
      return typeof bodyObj.raw === 'string' ? bodyObj.raw : (bodyObj.raw == null ? '' : JSON.stringify(bodyObj.raw));
    }
    if (mode === 'graphql') {
      let vars = {};
      if (typeof bodyObj.graphqlVars === 'string' && bodyObj.graphqlVars.trim()) {
        try {
          vars = scrubDeep(JSON.parse(bodyObj.graphqlVars), scrubFn);
        } catch {
          vars = scrubFn(bodyObj.graphqlVars);
        }
      } else if (bodyObj.graphqlVars && typeof bodyObj.graphqlVars === 'object') {
        const cloned = cloneSafe(bodyObj.graphqlVars);
        vars = cloned !== undefined ? scrubDeep(cloned, scrubFn) : {};
      }
      return JSON.stringify({ query: scrubFn(bodyObj.graphqlQuery || ''), variables: vars });
    }
    if (mode === 'urlencoded') {
      const pairs = Array.isArray(bodyObj.urlencoded) ? bodyObj.urlencoded : [];
      const parts = [];
      for (const p of pairs) {
        if (!p || p.enabled === false) continue;
        const cleanKey = scrubFn(p.key ?? '');
        const cleanVal = scrubFn(p.value ?? '');
        parts.push(`${encodeUrlComponentPreservingMasks(cleanKey)}=${encodeUrlComponentPreservingMasks(cleanVal)}`);
      }
      return parts.join('&');
    }
    if (mode === 'formdata') {
      const parts = Array.isArray(bodyObj.formdata) ? bodyObj.formdata : [];
      return parts
        .filter((p) => p && p.enabled !== false)
        .map((p) => (p.type === 'file' ? `${p.key}=[FILE:${p.fileName || 'file'}]` : `${p.key}=${p.value ?? ''}`))
        .join('\n');
    }
    return typeof bodyObj.raw === 'string' ? bodyObj.raw : '';
  }

  function sanitizeRequestBody(body, scrub, isUrlEncodedRaw = false) {
    if (!body || typeof body !== 'object') return { mode: 'none', raw: '', urlencoded: [], formdata: [] };
    const mode = body.mode || 'none';
    const rawStr = typeof body.raw === 'string' ? body.raw : '';
    const clean = {
      mode,
      raw: rawStr
        ? (mode === 'raw' && isUrlEncodedRaw ? scrubUrlEncodedFormString(rawStr, scrub) : scrub(rawStr))
        : ''
    };
    if (body.graphqlQuery !== undefined) clean.graphqlQuery = scrub(body.graphqlQuery ?? '');
    if (body.graphqlVars !== undefined) clean.graphqlVars = scrub(body.graphqlVars ?? '');
    if (Array.isArray(body.urlencoded)) {
      clean.urlencoded = body.urlencoded.map((p) => (
        p && typeof p === 'object'
          ? { ...p, key: scrub(p.key ?? ''), value: scrub(p.value ?? '') }
          : p
      ));
    } else {
      clean.urlencoded = [];
    }
    if (Array.isArray(body.formdata)) {
      clean.formdata = body.formdata.map((p) => {
        if (!p || typeof p !== 'object') return p;
        const copy = { ...p, key: scrub(p.key ?? '') };
        if (copy.type === 'file') {
          delete copy.fileBase64;
          if (copy.fileName !== undefined) copy.fileName = scrub(copy.fileName ?? '');
          if (copy.fileContentType !== undefined) copy.fileContentType = scrub(copy.fileContentType ?? '');
          if (copy.value !== undefined) copy.value = scrub(copy.value ?? '');
        } else {
          copy.value = scrub(p.value ?? '');
          if (copy.fileName !== undefined) copy.fileName = scrub(copy.fileName ?? '');
          if (copy.fileContentType !== undefined) copy.fileContentType = scrub(copy.fileContentType ?? '');
        }
        return copy;
      });
    } else {
      clean.formdata = [];
    }
    return clean;
  }

  function normalizeTimings(timings) {
    if (!timings || typeof timings !== 'object') return null;
    const numOrNull = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
    return {
      dnsMs: numOrNull(timings.dnsMs),
      connectMs: numOrNull(timings.connectMs),
      tlsMs: numOrNull(timings.tlsMs),
      ttfbMs: numOrNull(timings.ttfbMs),
      downloadMs: numOrNull(timings.downloadMs),
      totalMs: numOrNull(timings.totalMs)
    };
  }

  function normalizeTestResults(testResults, scrub) {
    const rawAssertions = Array.isArray(testResults)
      ? testResults
      : (Array.isArray(testResults?.assertions) ? testResults.assertions : []);
    const rawCaptures = Array.isArray(testResults?.captures) ? testResults.captures : [];

    const assertions = rawAssertions
      .filter((a) => a && typeof a === 'object')
      .map((a) => {
        const clean = scrubDeep(cloneSafe(a) || {}, scrub);
        if (a.target !== undefined) clean.target = scrubDeep(cloneSafe(a.target), scrub);
        if (a.actual !== undefined) clean.actual = scrubDeep(cloneSafe(a.actual), scrub);
        if (a.error !== undefined) clean.error = scrubDeep(cloneSafe(a.error), scrub);
        if (a.message !== undefined) clean.message = scrubDeep(cloneSafe(a.message), scrub);
        return clean;
      });

    const captures = rawCaptures
      .filter((c) => c && typeof c === 'object')
      .map((c) => {
        const clean = scrubDeep(cloneSafe(c) || {}, scrub);
        const varName = String(c.varName || c.name || '');
        clean.value = SENSITIVE_VAR_RE.test(varName)
          ? '[REDACTED]'
          : scrubDeep(cloneSafe(c.value), scrub);
        return clean;
      });

    return { assertions, captures };
  }

  function sanitizeConsoleLogs(logs, scrub) {
    if (!Array.isArray(logs)) return [];
    return logs.map((entry) => {
      if (typeof entry === 'string') return scrub(entry);
      if (entry && typeof entry === 'object') {
        const cloned = cloneSafe(entry);
        const clean = cloned && typeof cloned === 'object' ? scrubDeep(cloned, scrub) : {};
        clean.message = scrub(entry.message ?? '');
        if (entry.phase !== undefined) clean.phase = scrub(entry.phase ?? '');
        return clean;
      }
      return scrub(String(entry ?? ''));
    });
  }

  function coerceBodyString(val) {
    if (val == null) return '';
    if (typeof val === 'string') return val;
    if (typeof val === 'object') {
      try {
        return JSON.stringify(val);
      } catch {
        return String(val);
      }
    }
    return String(val);
  }

  function cloneSafe(value) {
    if (value == null || typeof value !== 'object') return value;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return undefined;
    }
  }

  function scrubDeep(value, scrub) {
    if (typeof value === 'string') return scrub(value);
    if (Array.isArray(value)) return value.map((item) => scrubDeep(item, scrub));
    if (value && typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        out[k] = scrubDeep(v, scrub);
      }
      return out;
    }
    return value;
  }

  function sanitizeExecution(tab, opts = {}) {
    const t = tab && typeof tab === 'object' ? tab : {};
    const {
      secretValues = [],
      maskPii: shouldMaskPii = false,
      maxBodyBytes = MAX_MD_BODY_BYTES,
      environmentLabel = '',
      now = () => new Date().toISOString()
    } = opts || {};

    const sortedSecrets = prepareSecretValues(secretValues);
    const scrub = makeScrubber(sortedSecrets, Boolean(shouldMaskPii));
    const res = t.response && typeof t.response === 'object' ? t.response : null;
    const inspector = t.lastSentInspector && typeof t.lastSentInspector === 'object' ? t.lastSentInspector : null;

    const cleanRequestUrl = sanitizeUrl(String(t.url || ''), scrub);
    const cleanParams = Array.isArray(t.params)
      ? t.params.map((p) => (p && typeof p === 'object' ? { ...p, key: scrub(p.key ?? ''), value: scrub(p.value ?? '') } : p))
      : [];

    const hasUrlEncodedHeader =
      hasUrlEncodedContentType(res?.requestSent?.headers) ||
      hasUrlEncodedContentType(inspector?.resolvedHeaders) ||
      hasUrlEncodedContentType(t.headers);

    const request = {
      name: String(t.name || 'Requisição'),
      folder: String(t.folder || ''),
      method: String(t.method || 'GET').toUpperCase(),
      url: cleanRequestUrl,
      params: cleanParams,
      headers: (Array.isArray(t.headers) ? t.headers : []).map((h) => {
        if (!h || typeof h !== 'object') return h;
        const key = String(h.key || '');
        if (SENSITIVE_HEADER_RE.test(key)) {
          return { ...h, value: '[REDACTED]' };
        }
        return { ...h, value: scrub(h.value ?? '') };
      }),
      auth: sanitizeAuth(t.auth, scrub),
      body: sanitizeRequestBody(t.body, scrub, t.body?.mode === 'raw' && hasUrlEncodedHeader),
      assertions: scrubDeep(cloneSafe(Array.isArray(t.assertions) ? t.assertions : []) || [], scrub),
      captures: scrubDeep(cloneSafe(Array.isArray(t.captures) ? t.captures : []) || [], scrub),
      preDbQueries: scrubDeep(cloneSafe(Array.isArray(t.preDbQueries) ? t.preDbQueries : []) || [], scrub),
      postDbQueries: scrubDeep(cloneSafe(Array.isArray(t.postDbQueries) ? t.postDbQueries : []) || [], scrub),
      preRequestScript: typeof t.preRequestScript === 'string' ? scrub(t.preRequestScript) : '',
      postResponseScript: typeof t.postResponseScript === 'string' ? scrub(t.postResponseScript) : ''
    };

    if (t.learnedSchemaIr !== undefined) {
      request.learnedSchemaIr = cloneSafe(t.learnedSchemaIr);
    }

    const rawResolvedUrl = inspector?.resolvedUrl || res?.requestSent?.url || t.url || '';
    const resolvedUrl = sanitizeUrl(String(rawResolvedUrl), scrub);

    const wireSentHeaders = sanitizeHeaderArray(res?.requestSent?.headers, scrub);
    const inspectorSentHeaders = sanitizeHeaderArray(inspector?.resolvedHeaders, scrub);
    let mergedSentHeaders;
    if (wireSentHeaders.length > 0 || inspectorSentHeaders.length > 0) {
      mergedSentHeaders = [...wireSentHeaders];
      const seenHeaderKeys = new Set(wireSentHeaders.map((h) => h.key.toLowerCase()));
      for (const h of inspectorSentHeaders) {
        const lower = h.key.toLowerCase();
        if (!seenHeaderKeys.has(lower)) {
          seenHeaderKeys.add(lower);
          mergedSentHeaders.push(h);
        }
      }
    } else {
      mergedSentHeaders = sanitizeHeaderArray(t.headers, scrub);
    }
    const sentHeaders = mergedSentHeaders.map((h) => ({
      key: h.key,
      value: h.value
    }));

    let rawSentBody = '';
    let sentBodyAlreadyScrubbed = false;
    if (typeof res?.requestSent?.body === 'string' && res.requestSent.body.length > 0) {
      const isUrlEncodedSentBody =
        t.body?.mode === 'urlencoded' ||
        inspector?.resolvedBody?.mode === 'urlencoded' ||
        hasUrlEncodedHeader;
      if (isUrlEncodedSentBody) {
        rawSentBody = scrubUrlEncodedFormString(res.requestSent.body, scrub);
        sentBodyAlreadyScrubbed = true;
      } else {
        rawSentBody = res.requestSent.body;
      }
    } else if (inspector?.resolvedBody && inspector.resolvedBody.mode && inspector.resolvedBody.mode !== 'none') {
      rawSentBody = serializeBodyObject(inspector.resolvedBody, scrub);
      if (inspector.resolvedBody.mode === 'urlencoded') {
        sentBodyAlreadyScrubbed = true;
      } else if (inspector.resolvedBody.mode === 'raw' && hasUrlEncodedHeader) {
        rawSentBody = scrubUrlEncodedFormString(rawSentBody, scrub);
        sentBodyAlreadyScrubbed = true;
      }
    } else if (t.body && t.body.mode && t.body.mode !== 'none') {
      rawSentBody = serializeBodyObject(t.body, scrub);
      if (t.body.mode === 'urlencoded') {
        sentBodyAlreadyScrubbed = true;
      } else if (t.body.mode === 'raw' && hasUrlEncodedHeader) {
        rawSentBody = scrubUrlEncodedFormString(rawSentBody, scrub);
        sentBodyAlreadyScrubbed = true;
      }
    }
    const sentBody = truncateUtf8Bytes(sentBodyAlreadyScrubbed ? rawSentBody : scrub(rawSentBody), maxBodyBytes);

    const responseHeaders = sanitizeResponseHeaders(res?.headers, scrub);
    const rawResponseBody = coerceBodyString(res?.body);
    const responseBody = truncateUtf8Bytes(scrub(rawResponseBody), maxBodyBytes);

    const testResults = normalizeTestResults(t.testResults, scrub);
    const consoleLogs = sanitizeConsoleLogs(t.scriptConsoleLogs || t.consoleLogs || [], scrub);

    return {
      format: 'reqdock/v1',
      type: 'repro-pack',
      exportedAt: typeof now === 'function' ? now() : new Date().toISOString(),
      environmentLabel: String(environmentLabel || ''),
      request,
      capturedExecution: {
        timestamp: inspector?.timestamp || res?.timestamp || (typeof now === 'function' ? now() : new Date().toISOString()),
        resolvedUrl,
        status: res && Number.isFinite(Number(res.status)) ? Number(res.status) : 0,
        statusText: String(res?.statusText || ''),
        timeMs: res && Number.isFinite(Number(res.timeMs)) ? Number(res.timeMs) : 0,
        timings: normalizeTimings(res?.timings),
        sentHeaders,
        sentBody,
        responseHeaders,
        responseBody,
        testResults,
        consoleLogs
      }
    };
  }

  function extractAssertionsList(testResults) {
    if (Array.isArray(testResults)) return testResults;
    if (testResults && Array.isArray(testResults.assertions)) return testResults.assertions;
    return [];
  }

  function extractCapturesList(testResults) {
    if (testResults && Array.isArray(testResults.captures)) return testResults.captures;
    return [];
  }

  function formatHeadersForDisplay(headers) {
    if (Array.isArray(headers)) {
      return headers
        .filter((h) => h && typeof h === 'object' && h.key)
        .map((h) => [String(h.key), String(h.value ?? '')]);
    }
    if (headers && typeof headers === 'object') {
      const pairs = [];
      for (const [k, v] of Object.entries(headers)) {
        if (Array.isArray(v)) {
          for (const item of v) pairs.push([k, String(item ?? '')]);
        } else {
          pairs.push([k, String(v ?? '')]);
        }
      }
      return pairs;
    }
    return [];
  }

  function makeFence(text) {
    const str = String(text ?? '');
    let maxRun = 2;
    const matches = str.match(/`+/g);
    if (matches) {
      for (const m of matches) {
        if (m.length > maxRun) maxRun = m.length;
      }
    }
    return '`'.repeat(maxRun + 1);
  }

  function formatTimingCell(val) {
    return val != null && Number.isFinite(Number(val)) ? `${Number(val)} ms` : '—';
  }

  function formatLogLine(entry) {
    if (typeof entry === 'string') return entry;
    if (!entry || typeof entry !== 'object') return String(entry ?? '');
    const ts = entry.timestamp ? `[${entry.timestamp}] ` : '';
    const lvl = entry.level ? `[${entry.level}] ` : '';
    const phase = entry.phase ? `(${entry.phase}) ` : '';
    return `${ts}${lvl}${phase}${entry.message ?? ''}`;
  }

  function toMarkdown(reproPack, { userNotes = '' } = {}) {
    const pack = reproPack && typeof reproPack === 'object' ? reproPack : {};
    const req = pack.request && typeof pack.request === 'object' ? pack.request : {};
    const exec = pack.capturedExecution && typeof pack.capturedExecution === 'object' ? pack.capturedExecution : {};

    const method = String(req.method || 'GET').toUpperCase();
    const targetUrl = String(exec.resolvedUrl || req.url || '(sem URL)');
    const statusLabel = exec.status ? `${exec.status} ${exec.statusText || ''}`.trim() : 'Erro / Sem resposta';
    const timeLabel = Number.isFinite(Number(exec.timeMs)) ? `${Number(exec.timeMs)} ms` : '—';

    const lines = [];
    lines.push(`# Bug Report: ${method} ${targetUrl}`);
    lines.push('');
    lines.push(`- **Request:** ${req.name || 'Requisição'}`);
    if (pack.environmentLabel) lines.push(`- **Environment:** ${pack.environmentLabel}`);
    lines.push(`- **Timestamp:** ${exec.timestamp || pack.exportedAt || ''}`);
    lines.push(`- **Status:** ${statusLabel}`);
    lines.push(`- **Duração:** ${timeLabel}`);
    lines.push('');

    if (typeof userNotes === 'string' && userNotes.trim()) {
      lines.push('## Notas / Passos Observados');
      lines.push('');
      lines.push(userNotes.trim());
      lines.push('');
    }

    const assertions = extractAssertionsList(exec.testResults);
    const failedAssertions = assertions.filter((a) => a && a.passed === false);
    if (failedAssertions.length > 0) {
      lines.push(`## Assertions Falhas (${failedAssertions.length}/${assertions.length})`);
      lines.push('');
      for (const a of failedAssertions) {
        lines.push(`- **FAIL** \`${a.source ?? ''}\` \`${a.operator ?? ''}\` \`${a.target ?? ''}\` (obtido: \`${a.actual ?? ''}\`)`);
      }
      lines.push('');
    } else if (assertions.length > 0) {
      lines.push(`## Assertions (${assertions.length}/${assertions.length} passaram)`);
      lines.push('');
    }

    const timings = exec.timings;
    if (timings && typeof timings === 'object') {
      lines.push('## Waterfall de Latência');
      lines.push('');
      lines.push('| DNS | TCP Connect | TLS | TTFB | Download | Total |');
      lines.push('| --- | --- | --- | --- | --- | --- |');
      lines.push(`| ${formatTimingCell(timings.dnsMs)} | ${formatTimingCell(timings.connectMs)} | ${formatTimingCell(timings.tlsMs)} | ${formatTimingCell(timings.ttfbMs)} | ${formatTimingCell(timings.downloadMs)} | ${formatTimingCell(timings.totalMs ?? exec.timeMs)} |`);
      lines.push('');
    }

    const sentHeaders = formatHeadersForDisplay(exec.sentHeaders);
    const sentBody = truncateUtf8Bytes(String(exec.sentBody ?? ''), MAX_MD_BODY_BYTES, '\n...[truncado em 256 KB]');
    lines.push('<details>');
    lines.push('<summary>Request Enviada (Headers &amp; Body)</summary>');
    lines.push('');
    if (sentHeaders.length > 0) {
      lines.push('**Headers:**');
      lines.push('');
      for (const [k, v] of sentHeaders) {
        lines.push(`- \`${k}\`: \`${v}\``);
      }
      lines.push('');
    } else {
      lines.push('_Sem headers enviados._');
      lines.push('');
    }
    if (sentBody) {
      const fence = makeFence(sentBody);
      lines.push('**Body:**');
      lines.push('');
      lines.push(`${fence}`);
      lines.push(sentBody);
      lines.push(`${fence}`);
      lines.push('');
    }
    lines.push('</details>');
    lines.push('');

    const respHeaders = formatHeadersForDisplay(exec.responseHeaders);
    const respBody = truncateUtf8Bytes(String(exec.responseBody ?? ''), MAX_MD_BODY_BYTES, '\n...[truncado em 256 KB]');
    lines.push('<details>');
    lines.push('<summary>Resposta Recebida (Headers &amp; Body)</summary>');
    lines.push('');
    if (respHeaders.length > 0) {
      lines.push('**Headers:**');
      lines.push('');
      for (const [k, v] of respHeaders) {
        lines.push(`- \`${k}\`: \`${v}\``);
      }
      lines.push('');
    } else {
      lines.push('_Sem headers de resposta._');
      lines.push('');
    }
    if (respBody) {
      const fence = makeFence(respBody);
      lines.push('**Body:**');
      lines.push('');
      lines.push(`${fence}`);
      lines.push(respBody);
      lines.push(`${fence}`);
      lines.push('');
    }
    lines.push('</details>');

    const consoleLogs = Array.isArray(exec.consoleLogs) ? exec.consoleLogs : [];
    if (consoleLogs.length > 0) {
      lines.push('');
      lines.push('<details>');
      lines.push(`<summary>Console Logs (${consoleLogs.length})</summary>`);
      lines.push('');
      const joinedLogs = consoleLogs.map(formatLogLine).join('\n');
      const fence = makeFence(joinedLogs);
      lines.push(`${fence}text`);
      lines.push(joinedLogs);
      lines.push(`${fence}`);
      lines.push('');
      lines.push('</details>');
    }

    return lines.join('\n');
  }

  function renderHtmlHeadersTable(pairs) {
    if (!pairs || pairs.length === 0) {
      return '<p class="muted">Nenhum header registrado.</p>';
    }
    const rows = pairs.map(([k, v]) => (
      `<tr><th>${escapeHtml(k)}</th><td><code>${escapeHtml(v)}</code></td></tr>`
    )).join('');
    return `<table class="kv-table"><tbody>${rows}</tbody></table>`;
  }

  function toStandaloneHtml(reproPack, { userNotes = '' } = {}) {
    const pack = reproPack && typeof reproPack === 'object' ? reproPack : {};
    const req = pack.request && typeof pack.request === 'object' ? pack.request : {};
    const exec = pack.capturedExecution && typeof pack.capturedExecution === 'object' ? pack.capturedExecution : {};

    const method = String(req.method || 'GET').toUpperCase();
    const targetUrl = String(exec.resolvedUrl || req.url || '(sem URL)');
    const statusNum = Number(exec.status || 0);
    const statusClass = statusNum >= 500 || statusNum === 0
      ? 'status-err'
      : (statusNum >= 400 ? 'status-warn' : 'status-ok');
    const statusText = statusNum ? `${statusNum} ${exec.statusText || ''}`.trim() : 'Sem resposta / Erro';
    const timeMs = Number.isFinite(Number(exec.timeMs)) ? `${Number(exec.timeMs)} ms` : '—';

    const assertions = extractAssertionsList(exec.testResults);
    const failedAssertions = assertions.filter((a) => a && a.passed === false);
    const captures = extractCapturesList(exec.testResults);

    const sentHeaders = formatHeadersForDisplay(exec.sentHeaders);
    const respHeaders = formatHeadersForDisplay(exec.responseHeaders);

    const sentBody = truncateUtf8Bytes(String(exec.sentBody ?? ''), MAX_REPRO_BODY_BYTES, '\n...[truncado em 2 MB]');
    const respBody = truncateUtf8Bytes(String(exec.responseBody ?? ''), MAX_REPRO_BODY_BYTES, '\n...[truncado em 2 MB]');
    const consoleLogs = Array.isArray(exec.consoleLogs) ? exec.consoleLogs : [];

    const notesSection = typeof userNotes === 'string' && userNotes.trim()
      ? `<section class="card"><h2>Notas / Passos Observados</h2><pre class="notes">${escapeHtml(userNotes.trim())}</pre></section>`
      : '';

    const assertionsSection = assertions.length > 0
      ? `<section class="card ${failedAssertions.length > 0 ? 'card-danger' : ''}">
          <h2>Assertions (${failedAssertions.length > 0 ? `${failedAssertions.length} falhas de ${assertions.length}` : `${assertions.length}/${assertions.length} passaram`})</h2>
          <table class="data-table">
            <thead><tr><th>Status</th><th>Origem</th><th>Operador</th><th>Esperado</th><th>Obtido</th></tr></thead>
            <tbody>
              ${assertions.map((a) => {
                const ok = a && a.passed !== false;
                return `<tr class="${ok ? 'row-ok' : 'row-fail'}">
                  <td><span class="pill ${ok ? 'pill-ok' : 'pill-err'}">${ok ? 'PASS' : 'FAIL'}</span></td>
                  <td><code>${escapeHtml(a?.source ?? '')}</code></td>
                  <td><code>${escapeHtml(a?.operator ?? '')}</code></td>
                  <td><code>${escapeHtml(a?.target ?? '')}</code></td>
                  <td><code>${escapeHtml(a?.actual ?? '')}</code></td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </section>`
      : '';

    const timings = exec.timings;
    const timingsSection = timings && typeof timings === 'object'
      ? `<section class="card">
          <h2>Waterfall de Latência</h2>
          <table class="data-table">
            <thead><tr><th>DNS</th><th>TCP Connect</th><th>TLS</th><th>TTFB</th><th>Download</th><th>Total</th></tr></thead>
            <tbody>
              <tr>
                <td>${escapeHtml(formatTimingCell(timings.dnsMs))}</td>
                <td>${escapeHtml(formatTimingCell(timings.connectMs))}</td>
                <td>${escapeHtml(formatTimingCell(timings.tlsMs))}</td>
                <td>${escapeHtml(formatTimingCell(timings.ttfbMs))}</td>
                <td>${escapeHtml(formatTimingCell(timings.downloadMs))}</td>
                <td>${escapeHtml(formatTimingCell(timings.totalMs ?? exec.timeMs))}</td>
              </tr>
            </tbody>
          </table>
        </section>`
      : '';

    const capturesSection = captures.length > 0
      ? `<details class="card">
          <summary>Variáveis Capturadas (${captures.length})</summary>
          <div class="details-body">
            <table class="kv-table"><tbody>
              ${captures.map((c) => `<tr><th>${escapeHtml(c?.varName || c?.name || '')}</th><td><code>${escapeHtml(c?.value ?? '')}</code></td></tr>`).join('')}
            </tbody></table>
          </div>
        </details>`
      : '';

    const logsSection = consoleLogs.length > 0
      ? `<details class="card">
          <summary>Console Logs (${consoleLogs.length})</summary>
          <div class="details-body"><pre class="code-block">${escapeHtml(consoleLogs.map(formatLogLine).join('\n'))}</pre></div>
        </details>`
      : '';

    return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
  <title>Bug Report — ${escapeHtml(method)} ${escapeHtml(targetUrl)}</title>
  <style>
    :root {
      --bg: #f6f8fa;
      --card: #ffffff;
      --border: #d0d7de;
      --text: #1f2328;
      --muted: #656d76;
      --code-bg: #f0f3f6;
      --ok-bg: #dafbe1;
      --ok-fg: #116329;
      --warn-bg: #fff8c5;
      --warn-fg: #7d4e00;
      --err-bg: #ffebe9;
      --err-fg: #a40e26;
      --accent: #0969da;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0d1117;
        --card: #161b22;
        --border: #30363d;
        --text: #e6edf3;
        --muted: #8b949e;
        --code-bg: #0d1117;
        --ok-bg: #122d1e;
        --ok-fg: #3fb950;
        --warn-bg: #2e240e;
        --warn-fg: #d29922;
        --err-bg: #321619;
        --err-fg: #f85149;
        --accent: #58a6ff;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .container { max-width: 1040px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 16px;
    }
    .card-danger { border-color: var(--err-fg); }
    h1 { margin: 0 0 8px 0; font-size: 1.25rem; word-break: break-all; }
    h2 { margin: 0 0 12px 0; font-size: 1rem; }
    h3 { margin: 12px 0 6px 0; font-size: 0.9rem; color: var(--muted); }
    .meta { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; font-size: 0.875rem; color: var(--muted); }
    .pill {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-weight: 600;
      font-size: 0.78rem;
    }
    .method-pill { background: var(--code-bg); color: var(--accent); border: 1px solid var(--border); }
    .status-ok, .pill-ok { background: var(--ok-bg); color: var(--ok-fg); }
    .status-warn { background: var(--warn-bg); color: var(--warn-fg); }
    .status-err, .pill-err { background: var(--err-bg); color: var(--err-fg); }
    table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
    th, td { padding: 6px 8px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
    .kv-table th { width: 220px; color: var(--muted); font-weight: 600; word-break: break-word; }
    .kv-table td { word-break: break-all; }
    .data-table th { color: var(--muted); font-weight: 600; }
    .row-fail td { background: var(--err-bg); }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.82rem; }
    pre.code-block, pre.notes {
      margin: 0;
      padding: 12px;
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.82rem;
    }
    pre.notes { font-family: inherit; }
    details summary { cursor: pointer; font-weight: 600; }
    .details-body { margin-top: 12px; }
    .muted { color: var(--muted); margin: 0; font-size: 0.875rem; }
  </style>
</head>
<body>
  <main class="container">
    <header class="card">
      <h1><span class="pill method-pill">${escapeHtml(method)}</span> ${escapeHtml(targetUrl)}</h1>
      <div class="meta">
        <span><strong>Request:</strong> ${escapeHtml(req.name || 'Requisição')}</span>
        ${pack.environmentLabel ? `<span><strong>Environment:</strong> ${escapeHtml(pack.environmentLabel)}</span>` : ''}
        <span class="pill ${statusClass}">${escapeHtml(statusText)}</span>
        <span><strong>Duração:</strong> ${escapeHtml(timeMs)}</span>
        <span><strong>Timestamp:</strong> ${escapeHtml(exec.timestamp || pack.exportedAt || '')}</span>
      </div>
    </header>
    ${notesSection}
    ${assertionsSection}
    ${timingsSection}
    <details class="card" open>
      <summary>Request Enviada (Headers &amp; Body)</summary>
      <div class="details-body">
        <h3>Headers</h3>
        ${renderHtmlHeadersTable(sentHeaders)}
        <h3>Body</h3>
        ${sentBody ? `<pre class="code-block">${escapeHtml(sentBody)}</pre>` : '<p class="muted">Sem body enviado.</p>'}
      </div>
    </details>
    <details class="card" open>
      <summary>Resposta Recebida (Headers &amp; Body)</summary>
      <div class="details-body">
        <h3>Headers</h3>
        ${renderHtmlHeadersTable(respHeaders)}
        <h3>Body</h3>
        ${respBody ? `<pre class="code-block">${escapeHtml(respBody)}</pre>` : '<p class="muted">Sem body de resposta.</p>'}
      </div>
    </details>
    ${capturesSection}
    ${logsSection}
  </main>
</body>
</html>`;
  }

  function toOvoReproJson(reproPack) {
    const src = reproPack && typeof reproPack === 'object' ? reproPack : {};
    const cloned = cloneSafe(src) || {};
    const out = {
      format: 'reqdock/v1',
      type: 'repro-pack',
      exportedAt: cloned.exportedAt || new Date().toISOString(),
      environmentLabel: String(cloned.environmentLabel || ''),
      request: cloned.request && typeof cloned.request === 'object' ? cloned.request : {},
      capturedExecution: cloned.capturedExecution && typeof cloned.capturedExecution === 'object'
        ? cloned.capturedExecution
        : {}
    };
    if (out.capturedExecution.sentBody != null) {
      out.capturedExecution.sentBody = truncateUtf8Bytes(
        String(out.capturedExecution.sentBody),
        MAX_REPRO_BODY_BYTES,
        '\n...[truncado em 2 MB]'
      );
    }
    if (out.capturedExecution.responseBody != null) {
      out.capturedExecution.responseBody = truncateUtf8Bytes(
        String(out.capturedExecution.responseBody),
        MAX_REPRO_BODY_BYTES,
        '\n...[truncado em 2 MB]'
      );
    }
    return JSON.stringify(out, null, 2);
  }

  return {
    sanitizeExecution,
    maskPii,
    toMarkdown,
    toStandaloneHtml,
    toOvoReproJson,
    isValidLuhn,
    utf8ByteLength,
    truncateUtf8Bytes,
    SENSITIVE_HEADER_RE,
    SECRET_AUTH_FIELDS
  };
});
