'use strict';

const http = require('http');
const https = require('https');
const tls = require('tls');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const { isTextual } = require('../renderer/lib/content-sniff');
const { signAwsRequest, parseDigestChallenge, buildDigestAuthorization, randomCnonce } = require('./auth-signers');
const { resolveVaultRefs, maskSecrets } = require('./vault-resolver');
const { resolveInlineFunctions } = require('./inline-functions');

function sanitizeHeaderValue(str) {
  return String(str ?? '').replace(/[\r\n]+/g, ' ').replace(/"/g, "'").trim();
}

function buildMultipartBuffer(formdataRows) {
  const boundary = `----CarteiroBoundary${Date.now().toString(16)}${Math.random().toString(16).slice(2, 8)}`;
  const chunks = [];

  for (const row of formdataRows || []) {
    if (!row || row.enabled === false || !row.key) continue;
    const fieldName = sanitizeHeaderValue(row.key);
    if (row.type === 'file' && row.fileBase64) {
      const fileName = sanitizeHeaderValue(row.fileName || 'upload.bin');
      const contentType = sanitizeHeaderValue(row.fileContentType || 'application/octet-stream');
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\nContent-Type: ${contentType}\r\n\r\n`,
          'utf8'
        )
      );
      chunks.push(Buffer.from(row.fileBase64, 'base64'));
      chunks.push(Buffer.from('\r\n', 'utf8'));
    } else {
      const val = String(row.value ?? '');
      chunks.push(
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"\r\n\r\n${val}\r\n`, 'utf8')
      );
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return { boundary, buffer: Buffer.concat(chunks) };
}

function shouldBypassProxy(hostname, bypassListStr) {
  if (!hostname || !bypassListStr) return false;
  const host = String(hostname).toLowerCase().trim();
  const rules = String(bypassListStr)
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  for (const rule of rules) {
    if (rule === '*' || rule === host) return true;
    if (rule.startsWith('*.') && host.endsWith(rule.slice(1))) return true;
    if (rule.startsWith('.') && (host === rule.slice(1) || host.endsWith(rule))) return true;
  }
  return false;
}

function buildMtlsOptions(mtlsCfg) {
  if (!mtlsCfg || !mtlsCfg.enabled) return {};
  const opts = {};
  if (mtlsCfg.certBase64) {
    const buf = Buffer.from(mtlsCfg.certBase64, 'base64');
    const lower = String(mtlsCfg.fileName || '').toLowerCase();
    if (lower.endsWith('.pfx') || lower.endsWith('.p12')) opts.pfx = buf;
    else opts.cert = buf;
  }
  if (mtlsCfg.pfxPath && fs.existsSync(mtlsCfg.pfxPath)) opts.pfx = fs.readFileSync(mtlsCfg.pfxPath);
  if (mtlsCfg.clientCertPath && fs.existsSync(mtlsCfg.clientCertPath)) opts.cert = fs.readFileSync(mtlsCfg.clientCertPath);
  if (mtlsCfg.clientKeyPath && fs.existsSync(mtlsCfg.clientKeyPath)) opts.key = fs.readFileSync(mtlsCfg.clientKeyPath);
  if (mtlsCfg.caPem) opts.ca = Buffer.from(String(mtlsCfg.caPem), 'utf8');
  else if (mtlsCfg.caPemPath && fs.existsSync(mtlsCfg.caPemPath)) opts.ca = fs.readFileSync(mtlsCfg.caPemPath);
  if (mtlsCfg.passphrase) opts.passphrase = String(mtlsCfg.passphrase);
  return opts;
}

function matchHostOverride(hostname, overrides = []) {
  const target = String(hostname || '').toLowerCase();
  for (const ov of overrides || []) {
    if (!ov || ov.enabled === false || !ov.host || !ov.targetIp) continue;
    if (String(ov.host).trim().toLowerCase() === target) {
      return { targetIp: String(ov.targetIp).trim(), targetPort: ov.targetPort ? Number(ov.targetPort) : null };
    }
  }
  return null;
}

function createHttpEngine({ storage, cookieJar, vault, oauthTokenManager: initialTokenManager }) {
  function resolveNetworkSettings(requestSpec) {
    const storedSettings = storage.readStore('settings') || {};
    const net = {
      ignoreCertErrors: storedSettings.ignoreCertErrors !== undefined ? Boolean(storedSettings.ignoreCertErrors) : false,
      proxy: {
        enabled: false,
        protocol: 'http',
        host: '',
        port: '8080',
        username: '',
        password: '',
        bypass: 'localhost, 127.0.0.1, ::1',
        ...(storedSettings.proxy || {})
      },
      mtls: {
        enabled: false,
        fileName: '',
        certBase64: '',
        passphrase: '',
        ...(storedSettings.mtls || {})
      },
      ...(requestSpec.network || {})
    };
    if (requestSpec.network?.proxy) {
      net.proxy = { ...net.proxy, ...requestSpec.network.proxy };
    }
    if (requestSpec.network?.mtls) {
      net.mtls = { ...net.mtls, ...requestSpec.network.mtls };
    }
    return net;
  }

  let oauthTokenManager = initialTokenManager || null;

  function setOAuthTokenManager(manager) {
    oauthTokenManager = manager || null;
  }

  function oauthErrorResult(error) {
    return {
      ok: false,
      error: error && typeof error === 'object' ? error : { code: 'OAUTH_TOKEN_ERROR', message: String(error || 'Erro OAuth') },
      status: 0,
      statusText: 'OAuth Token Error',
      timeMs: 0,
      sizeBytes: 0,
      headers: {},
      cookies: [],
      body: ''
    };
  }

  function isOAuthManagedAuth(auth) {
    return Boolean(
      auth &&
      auth.type === 'oauth2' &&
      auth.autoRefresh === true &&
      oauthTokenManager &&
      typeof oauthTokenManager.getToken === 'function'
    );
  }

  async function sendWithOAuth(spec, { forceRefresh = false, retried = false } = {}) {
    let effectiveSpec = spec;
    const authCfg = spec.auth;
    const managed = isOAuthManagedAuth(authCfg);
    if (managed) {
      const tokenRes = await oauthTokenManager.getToken(authCfg, { forceRefresh, network: spec.network });
      if (!tokenRes || tokenRes.ok !== true) {
        return oauthErrorResult(tokenRes?.error);
      }
      effectiveSpec = {
        ...spec,
        auth: { ...authCfg, token: tokenRes.accessToken }
      };
    }
    const res = await executeResolvedRequest(effectiveSpec);
    if (managed && !retried && res && res.status === 401 && oauthTokenManager.invalidate) {
      oauthTokenManager.invalidate(authCfg);
      return sendWithOAuth(spec, { forceRefresh: true, retried: true });
    }
    return res;
  }

  async function executeHttpRequest(requestSpec) {
    const vaultResult = resolveVaultRefs(requestSpec, vault);
    if (!vaultResult.ok) {
      return {
        ok: false,
        error: vaultResult.error,
        status: 0,
        statusText: 'Vault Error',
        timeMs: 0,
        sizeBytes: 0,
        headers: {},
        cookies: [],
        body: ''
      };
    }
    let inlineResult;
    try {
      inlineResult = resolveInlineFunctions(vaultResult.spec, {
        vault,
        allowedDir: requestSpec.allowedDir || null
      });
    } catch (err) {
      return {
        ok: false,
        error: { code: err.code || 'INLINE_FUNC_ERROR', message: err.message },
        status: 0,
        statusText: 'Inline Function Error',
        timeMs: 0,
        sizeBytes: 0,
        headers: {},
        cookies: [],
        body: ''
      };
    }
    const res = await sendWithOAuth(inlineResult.spec);
    return maskSecrets(res, [...vaultResult.secrets, ...inlineResult.secrets]);
  }

  function executeResolvedRequest(requestSpec) {
    return new Promise((resolve) => {
      const startTime = process.hrtime.bigint();
      let parsedUrl;
      try {
        let targetUrl = (requestSpec.url || '').trim();
        if (!/^https?:\/\//i.test(targetUrl)) {
          targetUrl = 'http://' + targetUrl;
        }
        parsedUrl = new URL(targetUrl);
      } catch (err) {
        return resolve({
          ok: false,
          error: { code: 'INVALID_URL', message: `URL inválida: ${err.message}` },
          status: 0,
          statusText: 'Invalid URL',
          timeMs: 0,
          sizeBytes: 0,
          headers: {},
          cookies: [],
          body: ''
        });
      }

      const netConfig = resolveNetworkSettings(requestSpec);
      const rejectUnauthorized = !netConfig.ignoreCertErrors;
      const isHttps = parsedUrl.protocol === 'https:';
      const method = (requestSpec.method || 'GET').toUpperCase();
      const timeoutMs = requestSpec.timeoutMs || 30000;
      const elapsedMs = () => Math.round(Number(process.hrtime.bigint() - startTime) / 1e6);
      const timings = { dnsMs: null, connectMs: null, tlsMs: null, ttfbMs: null, downloadMs: null };
      let tlsInfo = null;
      let socketReadyAt = 0;
      let ttfbAt = null;
      const attachSocketTimings = (req) => {
        req.on('socket', (socket) => {
          let lookupAt = null;
          let connectAt = null;
          socket.on('lookup', () => {
            const now = elapsedMs();
            lookupAt = now;
            timings.dnsMs = now;
            if (!socketReadyAt) socketReadyAt = now;
          });
          socket.on('connect', () => {
            const now = elapsedMs();
            connectAt = now;
            timings.connectMs = Math.max(0, now - (lookupAt ?? 0));
            socketReadyAt = now;
          });
          socket.on('secureConnect', () => {
            const now = elapsedMs();
            timings.tlsMs = connectAt === null ? null : Math.max(0, now - connectAt);
            socketReadyAt = now;
            try {
              const peer = typeof socket.getPeerCertificate === 'function' ? socket.getPeerCertificate(false) : null;
              if (peer && peer.raw && typeof crypto.X509Certificate === 'function') {
                const x509 = new crypto.X509Certificate(peer.raw);
                const daysRemaining = Math.floor((new Date(x509.validTo).getTime() - Date.now()) / 86400000);
                tlsInfo = {
                  protocol: typeof socket.getProtocol === 'function' ? socket.getProtocol() : null,
                  cipher: typeof socket.getCipher === 'function' ? socket.getCipher()?.name : null,
                  subject: x509.subject,
                  issuer: x509.issuer,
                  validFrom: x509.validFrom,
                  validTo: x509.validTo,
                  daysRemaining,
                  subjectAltName: x509.subjectAltName || '',
                  fingerprint256: x509.fingerprint256
                };
              }
            } catch {}
          });
        });
      };

      const headers = {};
      if (Array.isArray(requestSpec.headers)) {
        for (const h of requestSpec.headers) {
          if (h && h.enabled !== false && h.key) {
            headers[h.key.trim()] = String(h.value ?? '');
          }
        }
      }

      if (requestSpec.auth) {
        if (requestSpec.auth.type === 'bearer' && requestSpec.auth.token) {
          headers['Authorization'] = `Bearer ${requestSpec.auth.token}`;
        } else if (requestSpec.auth.type === 'basic' && (requestSpec.auth.username || requestSpec.auth.password)) {
          const credentials = Buffer.from(`${requestSpec.auth.username || ''}:${requestSpec.auth.password || ''}`).toString('base64');
          headers['Authorization'] = `Basic ${credentials}`;
        } else if (requestSpec.auth.type === 'apikey' && requestSpec.auth.keyName && requestSpec.auth.keyValue) {
          if (requestSpec.auth.addTo === 'query') {
            parsedUrl.searchParams.set(requestSpec.auth.keyName.trim(), String(requestSpec.auth.keyValue));
          } else {
            headers[requestSpec.auth.keyName.trim()] = String(requestSpec.auth.keyValue);
          }
        } else if (requestSpec.auth.type === 'oauth2' && requestSpec.auth.token) {
          headers['Authorization'] = `Bearer ${requestSpec.auth.token}`;
        } else if (requestSpec.auth.type === 'digest' && requestSpec.auth.digestAuthorization) {
          headers['Authorization'] = String(requestSpec.auth.digestAuthorization);
        }
      }

      const jar = requestSpec.useCookieJar === false ? null : cookieJar;
      if (jar && !Object.keys(headers).some((k) => k.toLowerCase() === 'cookie')) {
        const jarCookieHeader = jar.getHeaderForHost(
          parsedUrl.hostname,
          parsedUrl.pathname || '/',
          parsedUrl.protocol === 'https:'
        );
        if (jarCookieHeader) {
          headers['Cookie'] = jarCookieHeader;
        }
      }

      let bodyBuffer = null;
      let sentBodyPreview = '';
      if (!['GET', 'HEAD'].includes(method) && requestSpec.body) {
        if (requestSpec.body.mode === 'json' || requestSpec.body.mode === 'raw') {
          const rawText = String(requestSpec.body.raw || '');
          sentBodyPreview = rawText;
          bodyBuffer = Buffer.from(rawText, 'utf8');
          if (requestSpec.body.mode === 'json' && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
            headers['Content-Type'] = 'application/json';
          }
        } else if (requestSpec.body.mode === 'graphql') {
          let parsedVars = {};
          if (requestSpec.body.graphqlVars && String(requestSpec.body.graphqlVars).trim()) {
            try {
              parsedVars = JSON.parse(requestSpec.body.graphqlVars);
            } catch {
              parsedVars = requestSpec.body.graphqlVars;
            }
          }
          const gqlPayload = JSON.stringify({
            query: String(requestSpec.body.graphqlQuery || ''),
            variables: parsedVars
          });
          sentBodyPreview = gqlPayload;
          bodyBuffer = Buffer.from(gqlPayload, 'utf8');
          if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
            headers['Content-Type'] = 'application/json';
          }
        } else if (requestSpec.body.mode === 'urlencoded' && Array.isArray(requestSpec.body.urlencoded)) {
          const params = new URLSearchParams();
          for (const item of requestSpec.body.urlencoded) {
            if (item && item.enabled !== false && item.key) {
              params.append(item.key, String(item.value ?? ''));
            }
          }
          sentBodyPreview = params.toString();
          bodyBuffer = Buffer.from(sentBodyPreview, 'utf8');
          if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
            headers['Content-Type'] = 'application/x-www-form-urlencoded';
          }
        } else if (requestSpec.body.mode === 'formdata' && Array.isArray(requestSpec.body.formdata)) {
          const built = buildMultipartBuffer(requestSpec.body.formdata);
          bodyBuffer = built.buffer;
          sentBodyPreview = `[Multipart Form-Data: ${bodyBuffer.length} bytes, boundary=${built.boundary}]`;
          headers['Content-Type'] = `multipart/form-data; boundary=${built.boundary}`;
        }
        if (bodyBuffer) {
          headers['Content-Length'] = bodyBuffer.length;
        }
      }

      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'user-agent')) {
        headers['User-Agent'] = 'ReqDock-Local/1.2.0 (100%-Local-First)';
      }

      if (requestSpec.auth?.type === 'aws_sigv4') {
        signAwsRequest({ method, url: parsedUrl, headers, bodyBuffer, auth: requestSpec.auth });
      }

      const proxyCfg = netConfig.proxy || {};
      const useProxy =
        Boolean(proxyCfg.enabled) &&
        Boolean(String(proxyCfg.host || '').trim()) &&
        !shouldBypassProxy(parsedUrl.hostname, proxyCfg.bypass);

      const proxyHost = String(proxyCfg.host || '').trim().replace(/^https?:\/\//i, '');
      const proxyPort = Number(proxyCfg.port) || 8080;
      const proxyProtocol = String(proxyCfg.protocol || 'http').toLowerCase().startsWith('https') ? 'https:' : 'http:';
      const proxyAuthHeader =
        proxyCfg.username || proxyCfg.password
          ? `Basic ${Buffer.from(`${proxyCfg.username || ''}:${proxyCfg.password || ''}`).toString('base64')}`
          : '';

      const mtlsOptions = buildMtlsOptions(netConfig.mtls);

      const networkMeta = {
        sslVerification: rejectUnauthorized ? 'strict (rejectUnauthorized=true)' : 'ignored (rejectUnauthorized=false)',
        mtlsClientCert: netConfig.mtls?.enabled && netConfig.mtls?.fileName ? netConfig.mtls.fileName : 'none',
        proxy: useProxy ? `${proxyProtocol}//${proxyHost}:${proxyPort}` : 'direct (no proxy)'
      };

      const handleResponse = (res) => {
        ttfbAt = elapsedMs();
        timings.ttfbMs = socketReadyAt ? Math.max(0, ttfbAt - socketReadyAt) : ttfbAt;
        const storedSettings = storage.readStore('settings') || {};
        const authCfg = requestSpec.auth || {};

        // U-23: Controle e inspeção de redirects (301/302/303/307/308)
        const followRedirects = requestSpec.followRedirects !== false;
        const maxRedirects = Number.isFinite(Number(requestSpec.maxRedirects)) ? Math.max(0, Number(requestSpec.maxRedirects)) : 10;
        const prevHops = Array.isArray(requestSpec.__redirectHops) ? requestSpec.__redirectHops : [];
        const isRedirectStatus = [301, 302, 303, 307, 308].includes(res.statusCode);
        const locationHeader = res.headers?.location;
        if (followRedirects && isRedirectStatus && locationHeader) {
          res.resume();
          const hopTimeMs = Math.round(Number(process.hrtime.bigint() - startTime) / 1e6);
          const hop = {
            status: res.statusCode,
            statusText: res.statusMessage || '',
            url: parsedUrl.toString(),
            location: String(locationHeader),
            headers: res.headers || {},
            timeMs: hopTimeMs
          };
          const nextHops = [...prevHops, hop];
          if (prevHops.length >= maxRedirects) {
            return resolve({
              ok: false,
              error: { code: 'MAX_REDIRECTS', message: `Limite máximo de ${maxRedirects} redirects atingido.` },
              status: res.statusCode,
              statusText: res.statusMessage || '',
              timeMs: hopTimeMs,
              sizeBytes: 0,
              headers: res.headers || {},
              cookies: [],
              redirectHops: nextHops,
              body: ''
            });
          }
          let nextUrl;
          try {
            nextUrl = new URL(String(locationHeader), parsedUrl);
          } catch {
            return resolve({
              ok: false,
              error: { code: 'INVALID_REDIRECT_URL', message: `URL de redirect inválida: ${locationHeader}` },
              status: res.statusCode,
              statusText: res.statusMessage || '',
              timeMs: hopTimeMs,
              sizeBytes: 0,
              headers: res.headers || {},
              cookies: [],
              redirectHops: nextHops,
              body: ''
            });
          }
          if (!['http:', 'https:'].includes(nextUrl.protocol)) {
            return resolve({
              ok: false,
              error: { code: 'UNSUPPORTED_REDIRECT_PROTOCOL', message: `Protocolo de redirect não suportado: ${nextUrl.protocol}` },
              status: res.statusCode,
              statusText: res.statusMessage || '',
              timeMs: hopTimeMs,
              sizeBytes: 0,
              headers: res.headers || {},
              cookies: [],
              redirectHops: nextHops,
              body: ''
            });
          }
          const sameOrigin = nextUrl.origin === parsedUrl.origin;
          const nextMethod = (res.statusCode === 303 || ((res.statusCode === 301 || res.statusCode === 302) && method === 'POST')) ? 'GET' : method;
          const nextBody = nextMethod === 'GET' ? { mode: 'none' } : requestSpec.body;
          const nextHeaders = Array.isArray(requestSpec.headers)
            ? requestSpec.headers.filter((h) => sameOrigin || !['authorization', 'cookie'].includes(String(h?.key || '').toLowerCase()))
            : [];
          const nextAuth = sameOrigin ? requestSpec.auth : { type: 'none' };
          return executeResolvedRequest({
            ...requestSpec,
            method: nextMethod,
            url: nextUrl.toString(),
            headers: nextHeaders,
            auth: nextAuth,
            body: nextBody,
            __redirectHops: nextHops
          }).then(resolve);
        }
        if (authCfg.type === 'digest' && !requestSpec.__digestRetried && res.statusCode === 401) {
          const challenge = parseDigestChallenge(res.headers?.['www-authenticate']);
          if (challenge) {
            res.resume();
            res.on('end', () => {
              const uri = parsedUrl.pathname + parsedUrl.search;
              const digestAuthorization = buildDigestAuthorization({
                method,
                uri,
                username: authCfg.username,
                password: authCfg.password,
                challenge,
                cnonce: randomCnonce()
              });
              if (!digestAuthorization) return resolve({
                ok: false,
                error: { code: 'DIGEST_AUTH_ERROR', message: 'Falha ao montar header Digest a partir do desafio 401' },
                status: res.statusCode,
                statusText: res.statusMessage || '',
                timeMs: Math.round(Number(process.hrtime.bigint() - startTime) / 1e6),
                sizeBytes: 0,
                headers: res.headers || {},
                cookies: [],
                body: ''
              });
              executeResolvedRequest({
                ...requestSpec,
                __digestRetried: true,
                auth: { ...authCfg, digestAuthorization }
              }).then(resolve);
            });
            return;
          }
        }
        const maxBytes = Number(requestSpec.maxResponseBytes || storedSettings.maxResponseBytes) || 52428800;
        const chunks = [];
        let totalBytes = 0;
        let truncated = false;

        res.on('data', (chunk) => {
          if (totalBytes + chunk.length > maxBytes) {
            const remaining = Math.max(0, maxBytes - totalBytes);
            if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
            totalBytes = maxBytes;
            truncated = true;
            res.destroy();
            return;
          }
          totalBytes += chunk.length;
          chunks.push(chunk);
        });
        res.on('end', () => {
          const endTime = process.hrtime.bigint();
          const timeMs = Math.round(Number(endTime - startTime) / 1e6);
          timings.downloadMs = ttfbAt === null ? null : Math.max(0, timeMs - ttfbAt);
          const fullBuffer = Buffer.concat(chunks);
          const contentType = String(res.headers?.['content-type'] || '');
          const textual = isTextual(contentType, fullBuffer);
          const bodyEncoding = textual ? 'utf8' : 'base64';
          const bodyText = fullBuffer.toString(bodyEncoding);
          const setCookieRaw = res.headers?.['set-cookie'] || [];
          const newCookies = jar
            ? jar.updateFromResponse(parsedUrl.hostname, Array.isArray(setCookieRaw) ? setCookieRaw : [setCookieRaw])
            : [];

          resolve({
            ok: true,
            status: res.statusCode || 0,
            statusText: res.statusMessage || '',
            timeMs,
            timings: { ...timings, totalMs: timeMs },
            tlsInfo,
            sizeBytes: fullBuffer.length,
            contentType,
            bodyEncoding,
            truncated,
            headers: res.headers || {},
            cookies: newCookies,
            redirectHops: Array.isArray(requestSpec.__redirectHops) ? requestSpec.__redirectHops : [],
            requestSent: {
              method,
              url: parsedUrl.toString(),
              network: networkMeta,
              headers,
              body: sentBodyPreview
            },
            body: bodyText
          });
        });
      };

      const handleError = (err) => {
        const endTime = process.hrtime.bigint();
        const timeMs = Math.round(Number(endTime - startTime) / 1e6);
        resolve({
          ok: false,
          error: { code: err.code || 'NETWORK_ERROR', message: err.message || String(err) },
          status: 0,
          statusText: 'Network / SSL / Proxy Error',
          timeMs,
          timings: { ...timings, totalMs: timeMs },
          sizeBytes: 0,
          headers: {},
          cookies: [],
          requestSent: {
            method,
            url: parsedUrl.toString(),
            network: networkMeta,
            headers,
            body: sentBodyPreview
          },
          body: ''
        });
      };

      if (useProxy && isHttps) {
        const proxyTransport = proxyProtocol === 'https:' ? https : http;
        const targetPort = Number(parsedUrl.port) || 443;
        const connectHeaders = {
          Host: `${parsedUrl.hostname}:${targetPort}`
        };
        if (proxyAuthHeader) {
          connectHeaders['Proxy-Authorization'] = proxyAuthHeader;
        }

        const connectReq = proxyTransport.request({
          host: proxyHost,
          port: proxyPort,
          method: 'CONNECT',
          path: `${parsedUrl.hostname}:${targetPort}`,
          headers: connectHeaders,
          timeout: timeoutMs,
          rejectUnauthorized
        });
        attachSocketTimings(connectReq);

        connectReq.on('connect', (connectRes, socket) => {
          if (connectRes.statusCode !== 200) {
            socket.destroy();
            return handleError(new Error(`Proxy recusou túnel CONNECT com status HTTP ${connectRes.statusCode} ${connectRes.statusMessage || ''}`));
          }
          const tlsSocket = tls.connect({
            socket,
            servername: parsedUrl.hostname,
            rejectUnauthorized,
            ...mtlsOptions
          });

          tlsSocket.on('error', handleError);

          const req = https.request(
            {
              protocol: 'https:',
              hostname: parsedUrl.hostname,
              port: targetPort,
              path: parsedUrl.pathname + parsedUrl.search,
              method,
              headers,
              timeout: timeoutMs,
              rejectUnauthorized,
              ...mtlsOptions,
              createConnection: () => tlsSocket
            },
            handleResponse
          );
          attachSocketTimings(req);

          req.on('timeout', () => req.destroy(new Error('Tempo limite da requisição excedido (Timeout)')));
          req.on('error', handleError);
          if (bodyBuffer && bodyBuffer.length > 0) req.write(bodyBuffer);
          req.end();
        });

        connectReq.on('timeout', () => connectReq.destroy(new Error('Tempo limite de conexão ao Proxy excedido (Timeout)')));
        connectReq.on('error', handleError);
        connectReq.end();
        return;
      }

      if (useProxy && !isHttps) {
        const proxyTransport = proxyProtocol === 'https:' ? https : http;
        const proxyHeaders = { ...headers, Host: parsedUrl.host };
        if (proxyAuthHeader) {
          proxyHeaders['Proxy-Authorization'] = proxyAuthHeader;
        }
        const req = proxyTransport.request(
          {
            host: proxyHost,
            port: proxyPort,
            path: parsedUrl.toString(),
            method,
            headers: proxyHeaders,
            timeout: timeoutMs,
            rejectUnauthorized
          },
          handleResponse
        );
        attachSocketTimings(req);

        req.on('timeout', () => req.destroy(new Error('Tempo limite da requisição via Proxy excedido (Timeout)')));
        req.on('error', handleError);
        if (bodyBuffer && bodyBuffer.length > 0) req.write(bodyBuffer);
        req.end();
        return;
      }

      const transport = isHttps ? https : http;
      const hostOverride = matchHostOverride(parsedUrl.hostname, netConfig.hostOverrides);
      const effectivePort = hostOverride?.targetPort || parsedUrl.port || (isHttps ? 443 : 80);
      if (hostOverride && !Object.keys(headers).some((k) => k.toLowerCase() === 'host')) {
        headers['Host'] = parsedUrl.host;
      }
      const options = {
        protocol: parsedUrl.protocol,
        hostname: parsedUrl.hostname,
        port: effectivePort,
        path: parsedUrl.pathname + parsedUrl.search,
        method,
        headers,
        timeout: timeoutMs,
        rejectUnauthorized,
        ...(isHttps ? { servername: parsedUrl.hostname, ...mtlsOptions } : {}),
        ...(hostOverride
          ? {
              lookup: (_h, opts, cb) => {
                const family = net.isIP(hostOverride.targetIp) === 6 ? 6 : 4;
                if (opts && opts.all) return cb(null, [{ address: hostOverride.targetIp, family }]);
                return cb(null, hostOverride.targetIp, family);
              }
            }
          : {})
      };

      const req = transport.request(options, handleResponse);
      attachSocketTimings(req);
      req.on('timeout', () => {
        req.destroy(new Error('Tempo limite da requisição excedido (Timeout)'));
      });
      req.on('error', handleError);

      if (bodyBuffer && bodyBuffer.length > 0) {
        req.write(bodyBuffer);
      }
      req.end();
    });
  }

  // Para tráfego de terceiros (proxy): sem Cofre, funções inline, OAuth, cookies do app nem redirects.
  function forwardRequest(requestSpec) {
    return executeResolvedRequest({ ...requestSpec, followRedirects: false, useCookieJar: false });
  }

  return {
    executeHttpRequest,
    forwardRequest,
    resolveNetworkSettings,
    setOAuthTokenManager,
    buildMultipartBuffer,
    shouldBypassProxy,
    buildMtlsOptions
  };
}

module.exports = {
  createHttpEngine,
  buildMultipartBuffer,
  shouldBypassProxy,
  buildMtlsOptions
};
