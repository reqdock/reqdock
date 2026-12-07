#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createCliRunner, toJUnit } = require('./main/cli-runner');
const { loadDataRows, loadProfile } = require('./main/cli-data');
const { toHtml } = require('./main/cli-report-html');

function usage() {
  return `Uso:
  reqdock run <arquivo.reqdock|pasta-com-.reqdock> [opções]
  reqdock web [--port 3456] [--data-dir <pasta>] [--no-open]   Interface no navegador
  reqdock app [--data-dir <pasta>]                              App desktop (precisa do Electron)

Opções:
  --var KEY=VALUE        Variável extra (repetível)
  --env-file <path>      Arquivo .env simples (KEY=VALUE por linha)
  --data <arquivo>       .csv ou .json; uma iteração por linha
  --profile <nome|id>    Usa as variáveis de um Profile de profiles.json
  --folder <caminho>     Roda só essa pasta (repetível)
  --seed <valor>         Seed determinística para geradores sintéticos
  --contract <spec>      Valida respostas contra OpenAPI (.yaml/.json)
  --report json|junit|html  Formato do relatório (padrão: json)
  --output <path>        Gravar relatório em arquivo
  --stop-on-failure      Para na primeira falha
  --timeout <ms>         Timeout por requisição (padrão: 30000)
  --data-dir <path>      Diretório de dados temporário do runner
  --vault-password-env <VAR>  Nome da variável de ambiente com a master password do cofre
                               (necessário para requests com {{vault.*}}; a senha nunca vai na linha de comando)
`;
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--var') {
      const kv = argv[++i] || '';
      const idx = kv.indexOf('=');
      if (idx > 0) args.var = args.var || {}, args.var[kv.slice(0, idx)] = kv.slice(idx + 1);
    } else if (a === '--env-file') {
      args.envFile = argv[++i];
    } else if (a === '--data') {
      args.data = argv[++i] || '';
    } else if (a === '--profile') {
      args.profile = argv[++i] || '';
    } else if (a === '--folder') {
      args.folders = [...(args.folders || []), argv[++i] || ''];
    } else if (a === '--seed') {
      args.seed = argv[++i];
    } else if (a === '--contract') {
      args.contract = argv[++i];
    } else if (a === '--report') {
      args.report = argv[++i] || 'json';
    } else if (a === '--output') {
      args.output = argv[++i];
    } else if (a === '--stop-on-failure') {
      args.stopOnFailure = true;
    } else if (a === '--timeout') {
      args.timeout = Number(argv[++i]) || 30000;
    } else if (a === '--data-dir') {
      args.dataDir = argv[++i];
    } else if (a === '--vault-password-env') {
      args.vaultPasswordEnv = argv[++i];
    } else if (a === '--port') {
      args.port = argv[++i];
    } else if (a === '--no-open') {
      args.noOpen = true;
    } else if (a === '--help' || a === '-h') {
      args.help = true;
    } else {
      args._.push(a);
    }
  }
  return args;
}

function readEnvFile(filePath) {
  const out = {};
  if (!filePath || !fs.existsSync(filePath)) return out;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx > 0) out[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return out;
}

// Interface: web (navegador) e app (Electron). Dados ficam em ./data da pasta atual.
function setDataDir(args) {
  if (args.dataDir) process.env.REQDOCK_DATA_DIR = path.resolve(args.dataDir);
  else if (!process.env.REQDOCK_DATA_DIR && !process.env.CDO_DATA_DIR) process.env.REQDOCK_DATA_DIR = path.join(process.cwd(), 'data');
}

function runWeb(args) {
  const port = args.port === undefined ? 3456 : Number(args.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    process.stderr.write('Porta inválida. Use um número de 1 a 65535.\n');
    process.exit(1);
  }
  process.env.PORT = String(port);
  setDataDir(args);
  require('./server-fallback');
  if (!args.noOpen) {
    const url = `http://127.0.0.1:${port}`;
    const [cmd, cmdArgs] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    try { require('node:child_process').spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch {}
  }
}

function runApp(args) {
  let electronPath;
  try { electronPath = require('electron'); } catch {
    process.stderr.write('Electron não instalado. Instale com "npm i -g electron" ou baixe o instalador em https://github.com/reqdock/reqdock/releases. Para usar no navegador: reqdock web\n');
    process.exit(1);
  }
  setDataDir(args);
  const child = require('node:child_process').spawn(electronPath, [__dirname], { stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 0));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.help && args._[0] === 'web') return runWeb(args);
  if (!args.help && args._[0] === 'app') return runApp(args);
  if (args.help || args._[0] !== 'run' || !args._[1]) {
    process.stdout.write(usage());
    process.exit(args.help ? 0 : 1);
  }

  const target = path.resolve(args._[1]);
  if (!fs.existsSync(target)) {
    process.stderr.write(`Alvo não encontrado: ${target}\n`);
    process.exit(1);
  }

  let vaultPassword = null;
  if (args.vaultPasswordEnv) {
    vaultPassword = process.env[args.vaultPasswordEnv];
    if (!vaultPassword) {
      process.stderr.write(`Variável de ambiente não definida ou vazia: ${args.vaultPasswordEnv}\n`);
      process.exit(1);
    }
  }

  let dataRows = null;
  let profile = null;
  try {
    if (args.data !== undefined) dataRows = loadDataRows(args.data);
    if (args.profile !== undefined) profile = loadProfile(args.profile, args.dataDir);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(2);
  }
  if (profile?.sshTunnel) process.stderr.write('Aviso: o túnel SSH do Profile não é aberto pela CLI.\n');

  const variables = { ...(profile?.variables || {}), ...readEnvFile(args.envFile), ...(args.var || {}) };
  const runner = createCliRunner({
    dataDir: args.dataDir,
    variables,
    database: profile?.database || null,
    timeoutMs: args.timeout,
    vaultPassword,
    seed: args.seed
  });
  const startedAt = new Date();
  const results = await runner.runFile(target, { stopOnFailure: Boolean(args.stopOnFailure), dataRows, folders: args.folders || [], contractPath: args.contract || null });

  const vaultLocked = results.filter((r) => r.error && (r.error.code === 'VAULT_LOCKED' || r.error.code === 'VAULT_KEY_NOT_FOUND'));
  if (vaultLocked.length > 0) {
    process.stderr.write(
      `${vaultLocked.length} requisição(ões) usam {{vault.*}} mas o cofre está bloqueado ou a chave não existe. ` +
      `Use --vault-password-env <VAR> com a master password do cofre.\n`
    );
  }

  let report;
  if (args.report === 'junit') report = toJUnit(results, path.basename(target));
  else if (args.report === 'html') {
    report = toHtml(results, {
      target: path.basename(target),
      startedAt: startedAt.toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
      profileName: profile?.name || null,
      seed: runner.seed ?? null,
      secrets: profile?.secrets || []
    });
  } else report = JSON.stringify({ target, seed: runner.seed ?? null, results }, null, 2);
  if (args.output) {
    fs.mkdirSync(path.dirname(path.resolve(args.output)), { recursive: true });
    fs.writeFileSync(path.resolve(args.output), report, 'utf8');
  } else {
    process.stdout.write(`${report}\n`);
  }

  process.exit(results.some((r) => !r.ok) ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`${err?.exitCode ? err.message : err?.stack || err}\n`);
  process.exit(err?.exitCode || 1);
});
