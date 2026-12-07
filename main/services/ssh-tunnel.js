'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { CdoError } = require('../errors');

const CONTROL_OR_SPACE_RE = /[\s\x00-\x1f\x7f]/;

const EC2_INSTANCE_ID_RE = /^i-[0-9a-f]{8,17}$/;
const AWS_REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
// %h = instance ID (validado), %p = porta; profile/região vão por env, nunca na linha.
const SSM_PROXY_COMMAND = 'ProxyCommand=aws ssm start-session --target %h --document-name AWS-StartSSHSession --parameters portNumber=%p';

const ASKPASS_JS = `'use strict';
process.stdout.write(String(process.env.OVO_SSH_PASSPHRASE || ''));
`;

function assertSafeToken(value, fieldName, { required = true } = {}) {
  const str = typeof value === 'string' ? value : '';
  if (!str) {
    if (required) {
      throw new CdoError('SSH_INVALID_CONFIG', `Campo SSH obrigatório ausente: ${fieldName}.`);
    }
    return '';
  }
  if (str.startsWith('-')) {
    throw new CdoError('SSH_INVALID_CONFIG', `Valor inválido em ${fieldName}: não pode iniciar com "-".`);
  }
  if (CONTROL_OR_SPACE_RE.test(str)) {
    throw new CdoError('SSH_INVALID_CONFIG', `Valor inválido em ${fieldName}: espaços ou caracteres de controle não são permitidos.`);
  }
  return str;
}

function assertValidPort(value, fieldName, { allowZero = false } = {}) {
  const num = Number(value);
  const min = allowZero ? 0 : 1;
  if (!Number.isInteger(num) || num < min || num > 65535) {
    throw new CdoError('SSH_INVALID_CONFIG', `Porta inválida em ${fieldName}: esperado inteiro entre ${min} e 65535.`);
  }
  return num;
}

function validateSshConfig(sshTunnel) {
  if (!sshTunnel || typeof sshTunnel !== 'object') {
    throw new CdoError('SSH_INVALID_CONFIG', 'Configuração sshTunnel inválida.');
  }

  const mode = sshTunnel.mode || 'host';
  if (mode !== 'host' && mode !== 'aws_ssm') {
    throw new CdoError('SSH_INVALID_CONFIG', `Modo de bastion inválido: ${mode}.`);
  }
  let bastionHost;
  let awsProfile = '';
  let awsRegion = '';
  if (mode === 'aws_ssm') {
    bastionHost = String(sshTunnel.awsInstanceId || '').trim();
    if (!EC2_INSTANCE_ID_RE.test(bastionHost)) {
      throw new CdoError('SSH_INVALID_CONFIG', 'ID da instância EC2 inválido (ex.: i-0abc1234def567890).');
    }
    awsProfile = assertSafeToken(sshTunnel.awsProfile, 'awsProfile', { required: false });
    awsRegion = String(sshTunnel.awsRegion || '').trim();
    if (awsRegion && !AWS_REGION_RE.test(awsRegion)) {
      throw new CdoError('SSH_INVALID_CONFIG', `Região AWS inválida: ${awsRegion} (ex.: us-east-1).`);
    }
  } else {
    bastionHost = assertSafeToken(sshTunnel.bastionHost, 'bastionHost', { required: true });
  }
  const bastionPort = sshTunnel.bastionPort === undefined || sshTunnel.bastionPort === null || sshTunnel.bastionPort === ''
    ? 22
    : assertValidPort(sshTunnel.bastionPort, 'bastionPort');
  const username = assertSafeToken(sshTunnel.username, 'username', { required: false });
  const privateKeyPath = assertSafeToken(sshTunnel.privateKeyPath, 'privateKeyPath', { required: false });

  const strictHostKey = sshTunnel.strictHostKey === undefined || sshTunnel.strictHostKey === ''
    ? 'accept-new'
    : String(sshTunnel.strictHostKey);
  if (strictHostKey !== 'accept-new' && strictHostKey !== 'yes') {
    throw new CdoError('SSH_INVALID_CONFIG', 'strictHostKey inválido: apenas "accept-new" ou "yes" são permitidos.');
  }

  const authMode = sshTunnel.authMode || 'agent_or_key';
  if (!['agent_or_key', 'key_passphrase', 'password'].includes(authMode)) {
    throw new CdoError('SSH_INVALID_CONFIG', `authMode inválido: ${authMode}.`);
  }

  const rawForwards = Array.isArray(sshTunnel.forwards) ? sshTunnel.forwards : [];
  if (rawForwards.length === 0) {
    throw new CdoError('SSH_INVALID_CONFIG', 'Configure ao menos um encaminhamento de porta (forwards).');
  }

  const forwards = rawForwards.map((fwd, idx) => {
    if (!fwd || typeof fwd !== 'object') {
      throw new CdoError('SSH_INVALID_CONFIG', `Forward #${idx + 1} inválido.`);
    }
    const localPort = assertValidPort(fwd.localPort ?? 0, `forwards[${idx}].localPort`, { allowZero: true });
    const remoteHost = assertSafeToken(fwd.remoteHost, `forwards[${idx}].remoteHost`, { required: true });
    const remotePort = assertValidPort(fwd.remotePort, `forwards[${idx}].remotePort`);
    return {
      id: String(fwd.id || `fwd_${idx + 1}`),
      label: String(fwd.label || ''),
      localPort,
      remoteHost,
      remotePort
    };
  });

  return {
    enabled: Boolean(sshTunnel.enabled),
    mode,
    awsInstanceId: mode === 'aws_ssm' ? bastionHost : '',
    awsProfile,
    awsRegion,
    bastionHost,
    bastionPort,
    username,
    authMode,
    privateKeyPath,
    strictHostKey,
    forwards
  };
}

function buildSshArgs(sshTunnel, { askPassEnabled = false } = {}) {
  const cfg = validateSshConfig(sshTunnel);
  const args = ['-N'];

  for (const fwd of cfg.forwards) {
    args.push('-L', `127.0.0.1:${fwd.localPort}:${fwd.remoteHost}:${fwd.remotePort}`);
  }

  args.push('-p', String(cfg.bastionPort));
  args.push('-o', 'ExitOnForwardFailure=yes');
  args.push('-o', 'ServerAliveInterval=15');
  args.push('-o', 'ServerAliveCountMax=3');
  args.push('-o', `StrictHostKeyChecking=${cfg.strictHostKey}`);

  if (cfg.mode === 'aws_ssm') {
    args.push('-o', SSM_PROXY_COMMAND);
  }

  if (!askPassEnabled) {
    args.push('-o', 'BatchMode=yes');
  }

  if (cfg.privateKeyPath) {
    args.push('-i', cfg.privateKeyPath);
  }

  const target = cfg.username ? `${cfg.username}@${cfg.bastionHost}` : cfg.bastionHost;
  args.push(target);
  return args;
}

function allocateEphemeralPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close((err) => {
        if (err) return reject(err);
        if (!port) return reject(new Error('Falha ao alocar porta efêmera em 127.0.0.1.'));
        resolve(port);
      });
    });
  });
}

function probeLocalPort(port, { timeoutMs = 10000, signal } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };

    if (signal?.aborted) {
      return finish(new Error('Probe cancelado.'));
    }

    const onAbort = () => finish(new Error('Processo SSH encerrou antes de abrir a porta local.'));
    signal?.addEventListener('abort', onAbort, { once: true });

    const attempt = () => {
      if (settled) return;
      if (Date.now() > deadline) {
        signal?.removeEventListener('abort', onAbort);
        return finish(new CdoError('SSH_PROBE_TIMEOUT', `Timeout (${timeoutMs}ms) aguardando porta 127.0.0.1:${port}.`));
      }
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        signal?.removeEventListener('abort', onAbort);
        finish();
      });
      socket.once('error', () => {
        socket.destroy();
        setTimeout(attempt, 100).unref?.();
      });
    };

    attempt();
  });
}

function redactSecret(text, secret) {
  let out = String(text || '');
  if (secret && secret.length >= 2) {
    out = out.split(secret).join('••••');
  }
  return out;
}

function terminateChild(child, killGraceMs = 2000) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null || child.killed) {
      return resolve();
    }
    let done = false;
    let timer = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    child.once('exit', finish);
    try {
      child.kill('SIGTERM');
    } catch {
      return finish();
    }
    timer = setTimeout(() => {
      if (!done) {
        try { child.kill('SIGKILL'); } catch {}
        finish();
      }
    }, killGraceMs);
    timer.unref?.();
  });
}

function createSshTunnelService({
  vault = null,
  broadcast = null,
  baseDir = null,
  spawnFn = spawn,
  probeFn = probeLocalPort,
  probeTimeoutMs = 10000,
  killGraceMs = 2000
} = {}) {
  const activeTunnels = new Map();
  const askpassDir = path.join(baseDir || os.tmpdir(), '.reqdock-ssh-askpass');

  function ensureAskpassWrapper() {
    fs.mkdirSync(askpassDir, { recursive: true });
    try { fs.chmodSync(askpassDir, 0o700); } catch {}
    const jsPath = path.join(askpassDir, 'askpass.js');
    fs.writeFileSync(jsPath, ASKPASS_JS, 'utf8');
    const isWin = process.platform === 'win32';
    const wrapperPath = path.join(askpassDir, isWin ? 'askpass.cmd' : 'askpass.sh');
    const execPath = process.execPath.replace(/"/g, '');
    const content = isWin
      ? `@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${execPath}" "${jsPath}" %*\r\n`
      : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${execPath}" "${jsPath}" "$@"\n`;
    fs.writeFileSync(wrapperPath, content, 'utf8');
    if (!isWin) {
      try { fs.chmodSync(wrapperPath, 0o700); } catch {}
    }
    return wrapperPath;
  }

  function emitChanged(profileId) {
    if (typeof broadcast === 'function') {
      broadcast('pm:ssh:changed', getStatus(profileId));
    }
  }

  function detect() {
    return new Promise((resolve) => {
      let out = '';
      let errOut = '';
      let child;
      try {
        child = spawnFn('ssh', ['-V'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (err) {
        return resolve({ ok: true, available: false, version: null, message: err.message });
      }
      child.stdout?.on('data', (d) => { out += String(d); });
      child.stderr?.on('data', (d) => { errOut += String(d); });
      child.once('error', (err) => {
        resolve({ ok: true, available: false, version: null, message: err.message });
      });
      child.once('exit', (code) => {
        const version = (errOut || out).trim() || null;
        resolve({ ok: true, available: code === 0 && Boolean(version), version });
      });
    });
  }

  async function resolvePassphrase(profileId, cfg) {
    if (!vault || typeof vault.getSecret !== 'function') return '';
    const st = typeof vault.status === 'function' ? vault.status() : { unlocked: true };
    if (!st?.unlocked) {
      if (cfg.authMode === 'key_passphrase' || cfg.authMode === 'password') {
        throw new CdoError('VAULT_LOCKED', 'Cofre bloqueado. Desbloqueie o Cofre para usar a senha/passphrase SSH.');
      }
      return '';
    }
    const res = vault.getSecret(`ssh:${profileId}`);
    if (res && res.ok === true && res.value) {
      return String(res.value);
    }
    return '';
  }

  async function connect(profile) {
    if (!profile || typeof profile !== 'object' || !profile.id) {
      throw new CdoError('SSH_INVALID_CONFIG', 'Profile inválido para conexão SSH.');
    }
    const profileId = String(profile.id);
    const existing = activeTunnels.get(profileId);
    if (existing) {
      return {
        ok: true,
        profileId,
        localPorts: { ...existing.localPorts },
        alreadyConnected: true
      };
    }

    const cfg = validateSshConfig(profile.sshTunnel);
    const resolvedForwards = [];
    const localPorts = {};
    for (const fwd of cfg.forwards) {
      const port = fwd.localPort === 0 ? await allocateEphemeralPort() : fwd.localPort;
      resolvedForwards.push({ ...fwd, localPort: port });
      localPorts[fwd.id] = port;
    }
    const resolvedCfg = { ...cfg, forwards: resolvedForwards };

    const secret = await resolvePassphrase(profileId, resolvedCfg);
    const askPassEnabled = Boolean(secret);
    const args = buildSshArgs(resolvedCfg, { askPassEnabled });

    const env = { ...process.env };
    delete env.SSH_ASKPASS;
    delete env.SSH_ASKPASS_REQUIRE;
    delete env.OVO_SSH_PASSPHRASE;
    if (resolvedCfg.awsProfile) env.AWS_PROFILE = resolvedCfg.awsProfile;
    if (resolvedCfg.awsRegion) env.AWS_REGION = resolvedCfg.awsRegion;
    if (askPassEnabled) {
      env.SSH_ASKPASS = ensureAskpassWrapper();
      env.SSH_ASKPASS_REQUIRE = 'force';
      env.DISPLAY = env.DISPLAY || '1';
      env.ELECTRON_RUN_AS_NODE = '1';
      env.OVO_SSH_PASSPHRASE = secret;
    }

    const child = spawnFn('ssh', args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });

    const logs = [];
    const pushLog = (chunk) => {
      const line = redactSecret(chunk, secret).trim();
      if (line) {
        logs.push(line);
        if (logs.length > 50) logs.shift();
      }
    };
    child.stdout?.on('data', pushLog);
    child.stderr?.on('data', pushLog);

    const abortController = new AbortController();
    let earlyExitError = null;
    const onEarlyExit = (code, sig) => {
      earlyExitError = new CdoError(
        'SSH_CONNECT_FAILED',
        `Processo SSH encerrou (${sig || `exit ${code}`})${logs.length ? `: ${logs[logs.length - 1]}` : '.'}`
      );
      abortController.abort();
    };
    const onChildError = (err) => {
      earlyExitError = new CdoError('SSH_SPAWN_ERROR', `Falha ao iniciar ssh: ${err.message}`);
      abortController.abort();
    };

    child.once('exit', onEarlyExit);
    child.once('error', onChildError);

    try {
      await Promise.all(
        resolvedForwards.map((fwd) =>
          probeFn(fwd.localPort, { timeoutMs: probeTimeoutMs, signal: abortController.signal })
        )
      );
    } catch (err) {
      child.removeListener('exit', onEarlyExit);
      child.removeListener('error', onChildError);
      await terminateChild(child, killGraceMs);
      throw earlyExitError || err;
    }

    child.removeListener('exit', onEarlyExit);
    child.removeListener('error', onChildError);

    const entry = {
      profileId,
      bastionHost: resolvedCfg.bastionHost,
      bastionPort: resolvedCfg.bastionPort,
      localPorts,
      forwards: resolvedForwards,
      connectedAt: new Date().toISOString(),
      logs,
      child
    };
    activeTunnels.set(profileId, entry);

    child.once('exit', () => {
      if (activeTunnels.get(profileId) === entry) {
        activeTunnels.delete(profileId);
        emitChanged(profileId);
      }
    });

    emitChanged(profileId);
    return {
      ok: true,
      profileId,
      localPorts: { ...localPorts }
    };
  }

  async function disconnect(profileId) {
    const id = String(profileId || '');
    const entry = activeTunnels.get(id);
    if (!entry) {
      return { ok: true, profileId: id, disconnected: false };
    }
    activeTunnels.delete(id);
    await terminateChild(entry.child, killGraceMs);
    emitChanged(id);
    return { ok: true, profileId: id, disconnected: true };
  }

  async function stop() {
    const entries = Array.from(activeTunnels.entries());
    activeTunnels.clear();
    await Promise.allSettled(entries.map(([, entry]) => terminateChild(entry.child, killGraceMs)));
    return { ok: true };
  }

  function formatEntry(entry) {
    return {
      connected: true,
      profileId: entry.profileId,
      bastionHost: entry.bastionHost,
      bastionPort: entry.bastionPort,
      localPorts: { ...entry.localPorts },
      forwards: entry.forwards,
      connectedAt: entry.connectedAt,
      logs: [...entry.logs]
    };
  }

  function getStatus(profileId) {
    if (profileId) {
      const entry = activeTunnels.get(String(profileId));
      return entry ? formatEntry(entry) : { connected: false, profileId: String(profileId), localPorts: {} };
    }
    const tunnels = Array.from(activeTunnels.values()).map(formatEntry);
    return {
      connected: tunnels.length > 0,
      tunnels
    };
  }

  function status() {
    const tunnels = Array.from(activeTunnels.values()).map(formatEntry);
    return {
      running: tunnels.length > 0,
      count: tunnels.length,
      tunnels
    };
  }

  async function testConnection(profile) {
    const det = await detect();
    if (!det.available) {
      throw new CdoError('SSH_NOT_FOUND', 'Cliente OpenSSH (ssh) não encontrado no PATH do sistema.');
    }
    const cfg = validateSshConfig(profile?.sshTunnel || profile);
    if (profile?.id && activeTunnels.has(String(profile.id))) {
      return { ok: true, available: true, version: det.version, alreadyConnected: true, bastionHost: cfg.bastionHost };
    }
    if (profile?.id) {
      await connect(profile);
      await disconnect(profile.id);
    }
    return { ok: true, available: true, version: det.version, bastionHost: cfg.bastionHost };
  }

  // Abre o navegador para o login SSO da AWS e espera o CLI terminar.
  async function awsLogin(sshTunnel) {
    const awsProfile = assertSafeToken(sshTunnel?.awsProfile, 'awsProfile', { required: false });
    const args = ['sso', 'login'];
    if (awsProfile) args.push('--profile', awsProfile);
    return new Promise((resolve, reject) => {
      let errOut = '';
      let child;
      try {
        child = spawnFn('aws', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (err) {
        return reject(new CdoError('AWS_CLI_NOT_FOUND', `AWS CLI (aws) não encontrado: ${err.message}`));
      }
      child.stderr?.on('data', (d) => { errOut += String(d); });
      child.once('error', (err) => {
        reject(new CdoError('AWS_CLI_NOT_FOUND', `AWS CLI (aws) não encontrado: ${err.message}`));
      });
      child.once('exit', (code) => {
        if (code === 0) return resolve({ ok: true, awsProfile });
        const last = errOut.trim().split(/\r?\n/).pop() || `exit ${code}`;
        reject(new CdoError('AWS_LOGIN_FAILED', `Login AWS falhou: ${last}`));
      });
    });
  }

  return {
    awsLogin,
    detect,
    connect,
    disconnect,
    stop,
    getStatus,
    status,
    testConnection
  };
}

module.exports = {
  validateSshConfig,
  buildSshArgs,
  createSshTunnelService
};
