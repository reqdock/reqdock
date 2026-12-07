'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseCsv } = require('../renderer/lib/csv');

function loadDataRows(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext !== '.csv' && ext !== '.json') throw new Error('--data aceita apenas .csv ou .json.');
  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  let rows;
  if (ext === '.json') {
    const parsed = JSON.parse(text);
    rows = Array.isArray(parsed) ? parsed : [parsed];
    if (!rows.every((r) => r && typeof r === 'object' && !Array.isArray(r))) {
      throw new Error('--data JSON deve ser um array de objetos.');
    }
  } else {
    rows = parseCsv(text).rows;
  }
  if (rows.length === 0) throw new Error('--data: arquivo sem linhas.');
  const asText = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, asText(v)])));
}

// Só lê profiles.json: a CLI não cria nem altera dados do app.
function loadProfile(nameOrId, dataDir) {
  const dir = path.resolve(dataDir || process.env.REQDOCK_DATA_DIR || process.env.CDO_DATA_DIR || path.join(process.cwd(), 'data'));
  const file = path.join(dir, 'profiles.json');
  const profiles = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  const wanted = String(nameOrId).toLowerCase();
  const found =
    profiles.find((p) => p.id === nameOrId) || profiles.find((p) => String(p.name || '').toLowerCase() === wanted);
  if (!found) {
    throw new Error(`Profile não encontrado: ${nameOrId}. Disponíveis em ${file}: ${profiles.map((p) => p.name).join(', ') || '(nenhum)'}`);
  }
  const active = (found.variables || []).filter((v) => v && v.key && v.enabled !== false);
  return {
    name: found.name,
    variables: Object.fromEntries(active.map((v) => [v.key, String(v.value ?? '')])),
    secrets: active.filter((v) => v.secret && v.value).map((v) => String(v.value)),
    database: found.database?.enabled ? found.database : null,
    sshTunnel: Boolean(found.sshTunnel?.enabled)
  };
}

module.exports = { loadDataRows, loadProfile };
