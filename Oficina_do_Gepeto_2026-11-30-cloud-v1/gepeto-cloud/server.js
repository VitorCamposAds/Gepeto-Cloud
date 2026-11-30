'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const APP_VERSION = process.env.APP_VERSION || '2026-11-30-cloud-v2';
const STATIC_DIR = path.resolve(process.env.STATIC_DIR || path.join(__dirname, '..', 'alado-web'));
const OUTPUTS_DIR = path.resolve(process.env.OUTPUTS_DIR || path.join(__dirname, '..', 'outputs'));
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const DB_PATH = path.resolve(process.env.DB_PATH || path.join(DATA_DIR, 'gepeto.sqlite'));
const APP_USERNAME = process.env.APP_USERNAME || '';
const APP_PASSWORD = process.env.APP_PASSWORD || '';
let APP_USERS = {};
try { APP_USERS = JSON.parse(process.env.APP_USERS_JSON || '{}'); } catch (_) { throw new Error('APP_USERS_JSON nÃ£o contÃ©m um objeto JSON vÃ¡lido.'); }
if (APP_USERNAME && APP_PASSWORD) APP_USERS[APP_USERNAME] = APP_PASSWORD;
const MAX_BODY_BYTES = 1024 * 1024;
const PRESENCE_TTL_MS = 20_000;

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(STATIC_DIR)) throw new Error(`DiretÃ³rio da aplicaÃ§Ã£o nÃ£o localizado: ${STATIC_DIR}`);

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS scenario4_event_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scenario_version TEXT NOT NULL,
    revision INTEGER NOT NULL,
    command_type TEXT NOT NULL CHECK (command_type IN ('APPLY', 'UNDO', 'RESET')),
    event_id TEXT,
    event_json TEXT,
    actor TEXT NOT NULL,
    authenticated_user TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (scenario_version, revision)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_scenario4_event_id
    ON scenario4_event_log (scenario_version, event_id)
    WHERE event_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS ix_scenario4_event_log_version
    ON scenario4_event_log (scenario_version, revision);
`);

const selectLog = db.prepare(`
  SELECT revision, command_type, event_id, event_json, actor, authenticated_user, created_at
  FROM scenario4_event_log
  WHERE scenario_version = ?
  ORDER BY revision
`);
const selectLastRevision = db.prepare(`
  SELECT COALESCE(MAX(revision), 0) AS revision
  FROM scenario4_event_log
  WHERE scenario_version = ?
`);
const selectEventById = db.prepare(`
  SELECT revision FROM scenario4_event_log
  WHERE scenario_version = ? AND event_id = ?
`);
const insertCommand = db.prepare(`
  INSERT INTO scenario4_event_log
    (scenario_version, revision, command_type, event_id, event_json, actor, authenticated_user)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

const liveSessions = new Map();

function prunePresence() {
  const cutoff = Date.now() - PRESENCE_TTL_MS;
  for (const [sessionId, entry] of liveSessions.entries()) {
    if (entry.updatedAtMs < cutoff) liveSessions.delete(sessionId);
  }
}

function updatePresence(input, authenticatedUser) {
  prunePresence();
  const sessionId = String(input.sessionId || '').trim().slice(0, 100);
  if (!sessionId) throw Object.assign(new Error('Identificador de sessão ausente.'), { statusCode: 400 });
  const scenarioVersion = normalizeScenarioVersion(input.scenarioVersion);
  const now = Date.now();
  const actor = String(input.actor || authenticatedUser || 'Usuário online').trim().slice(0, 120);
  const previous = liveSessions.get(sessionId) || {};
  const hasAction = Boolean(String(input.actionType || '').trim());

  liveSessions.set(sessionId, {
    sessionId,
    scenarioVersion,
    actor,
    authenticatedUser: authenticatedUser || '',
    activeView: input.activeView !== undefined ? String(input.activeView || '').trim().slice(0, 80) : String(previous.activeView || ''),
    biPage: input.biPage !== undefined ? String(input.biPage || '').trim().slice(0, 40) : String(previous.biPage || ''),
    scenarioSelect: input.scenarioSelect !== undefined ? String(input.scenarioSelect || '').trim().slice(0, 80) : String(previous.scenarioSelect || ''),
    campusFilter: String(input.campusFilter || '').trim().slice(0, 120),
    statusFilter: String(input.statusFilter || '').trim().slice(0, 80),
    searchQuery: String(input.searchQuery || '').trim().slice(0, 120),
    draftSlotLabel: String(input.draftSlotLabel || '').trim().slice(0, 240),
    draftProfessorLabel: String(input.draftProfessorLabel || '').trim().slice(0, 160),
    draftValidationStatus: String(input.draftValidationStatus || '').trim().slice(0, 60),
    draftValidationSummary: String(input.draftValidationSummary || '').trim().slice(0, 260),
    actionType: hasAction ? String(input.actionType || '').trim().slice(0, 40) : String(previous.actionType || ''),
    actionSelector: hasAction ? String(input.actionSelector || '').trim().slice(0, 240) : String(previous.actionSelector || ''),
    actionValue: hasAction ? String(input.actionValue ?? '').slice(0, 300) : String(previous.actionValue ?? ''),
    actionAt: hasAction ? Number(input.actionAt || now) : Number(previous.actionAt || 0),
    updatedAtMs: now,
    updatedAt: new Date(now).toISOString(),
  });
  return listPresence(scenarioVersion);
}

function listPresence(scenarioVersion) {
  prunePresence();
  const sessions = [];
  for (const entry of liveSessions.values()) {
    if (entry.scenarioVersion !== scenarioVersion) continue;
    sessions.push({
      sessionId: entry.sessionId,
      actor: entry.actor,
      activeView: entry.activeView || '',
      biPage: entry.biPage || '',
      scenarioSelect: entry.scenarioSelect || '',
      campusFilter: entry.campusFilter,
      statusFilter: entry.statusFilter,
      searchQuery: entry.searchQuery,
      draftSlotLabel: entry.draftSlotLabel,
      draftProfessorLabel: entry.draftProfessorLabel,
      draftValidationStatus: entry.draftValidationStatus,
      draftValidationSummary: entry.draftValidationSummary,
      actionType: entry.actionType || '',
      actionSelector: entry.actionSelector || '',
      actionValue: entry.actionValue || '',
      actionAt: entry.actionAt || 0,
      updatedAt: entry.updatedAt,
    });
  }
  return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function authenticate(request) {
  const configuredUsers = Object.entries(APP_USERS).filter(([username, password]) => username && password);
  if (!configuredUsers.length) return { allowed: true, username: 'acesso-sem-login-configurado' };
  const value = request.headers.authorization || '';
  if (!value.startsWith('Basic ')) return { allowed: false, username: '' };
  let decoded = '';
  try { decoded = Buffer.from(value.slice(6), 'base64').toString('utf8'); } catch (_) { return { allowed: false, username: '' }; }
  const separator = decoded.indexOf(':');
  const username = separator >= 0 ? decoded.slice(0, separator) : '';
  const password = separator >= 0 ? decoded.slice(separator + 1) : '';
  const match = configuredUsers.some(([configuredUsername, configuredPassword]) => safeEqual(username, configuredUsername) && safeEqual(password, configuredPassword));
  return { allowed: match, username };
}

function sendJson(response, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  response.end(body);
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Corpo da requisiÃ§Ã£o excede 1 MB.'), { statusCode: 413 }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (_) { reject(Object.assign(new Error('JSON invÃ¡lido.'), { statusCode: 400 })); }
    });
    request.on('error', reject);
  });
}

function normalizeScenarioVersion(value) {
  const result = String(value || '').trim();
  if (!result || result.length > 180) throw Object.assign(new Error('VersÃ£o do cenÃ¡rio ausente ou invÃ¡lida.'), { statusCode: 400 });
  return result;
}

function parseEvent(row) {
  if (!row.event_json) return null;
  try { return JSON.parse(row.event_json); } catch (_) { return null; }
}

function loadState(scenarioVersion) {
  const rows = selectLog.all(scenarioVersion);
  const events = [];
  const audit = [];
  for (const row of rows) {
    const event = parseEvent(row);
    if (row.command_type === 'APPLY' && event) events.push(event);
    else if (row.command_type === 'UNDO') events.pop();
    else if (row.command_type === 'RESET') events.length = 0;
    audit.push({
      revision: Number(row.revision),
      command: row.command_type,
      eventId: row.event_id || '',
      event,
      actor: row.actor,
      authenticatedUser: row.authenticated_user || '',
      createdAt: row.created_at,
    });
  }
  return {
    scenarioVersion,
    revision: rows.length ? Number(rows[rows.length - 1].revision) : 0,
    events,
    audit: audit.slice(-100).reverse(),
    presence: listPresence(scenarioVersion),
    persistence: 'SQLite central com histÃ³rico append-only',
  };
}

function validateManualEvent(event) {
  if (!event || typeof event !== 'object') throw Object.assign(new Error('Evento de alteraÃ§Ã£o ausente.'), { statusCode: 400 });
  const required = ['id', 'slotId', 'registration', 'professor', 'responsible', 'reason', 'timestamp'];
  for (const field of required) if (!String(event[field] || '').trim()) throw Object.assign(new Error(`Campo obrigatÃ³rio ausente no evento: ${field}.`), { statusCode: 400 });
  if (!['assign', 'replace'].includes(event.operation)) throw Object.assign(new Error('Tipo de alteraÃ§Ã£o invÃ¡lido.'), { statusCode: 400 });
  if (event.operation === 'replace' && !String(event.previousRegistration || '').trim()) throw Object.assign(new Error('A substituiÃ§Ã£o nÃ£o informa a matrÃ­cula anterior.'), { statusCode: 400 });
  if (JSON.stringify(event).length > 200_000) throw Object.assign(new Error('Evento de alteraÃ§Ã£o excede o tamanho permitido.'), { statusCode: 413 });
}

function executeCommand(input, authenticatedUser) {
  const scenarioVersion = normalizeScenarioVersion(input.scenarioVersion);
  const command = String(input.command || '').toUpperCase();
  if (!['APPLY', 'UNDO', 'RESET'].includes(command)) throw Object.assign(new Error('Comando invÃ¡lido.'), { statusCode: 400 });
  const expectedRevision = Number(input.expectedRevision);
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) throw Object.assign(new Error('RevisÃ£o esperada invÃ¡lida.'), { statusCode: 400 });
  const event = command === 'APPLY' ? input.event : null;
  if (event) validateManualEvent(event);
  const actor = String(input.actor || event?.responsible || authenticatedUser || '').trim();
  if (!actor) throw Object.assign(new Error('ResponsÃ¡vel pela alteraÃ§Ã£o nÃ£o informado.'), { statusCode: 400 });

  db.exec('BEGIN IMMEDIATE');
  try {
    const currentRevision = Number(selectLastRevision.get(scenarioVersion).revision);
    if (command === 'APPLY') {
      const duplicate = selectEventById.get(scenarioVersion, String(event.id));
      if (duplicate) {
        db.exec('ROLLBACK');
        return { statusCode: 200, payload: { ...loadState(scenarioVersion), idempotent: true } };
      }
    }
    if (currentRevision !== expectedRevision) {
      db.exec('ROLLBACK');
      return {
        statusCode: 409,
        payload: {
          error: 'A versÃ£o foi alterada por outra pessoa. Os dados mais recentes foram carregados; revise a escolha antes de confirmar novamente.',
          conflict: true,
          state: loadState(scenarioVersion),
        },
      };
    }
    const currentState = loadState(scenarioVersion);
    if (command === 'UNDO' && !currentState.events.length) throw Object.assign(new Error('NÃ£o hÃ¡ alteraÃ§Ã£o ativa para desfazer.'), { statusCode: 409 });
    const nextRevision = currentRevision + 1;
    insertCommand.run(
      scenarioVersion,
      nextRevision,
      command,
      event ? String(event.id) : null,
      event ? JSON.stringify(event) : null,
      actor,
      authenticatedUser || null,
    );
    db.exec('COMMIT');
    return { statusCode: 200, payload: loadState(scenarioVersion) };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    throw error;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel', '.pdf': 'application/pdf', '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
};

function serveConfig(response) {
  const body = Buffer.from(`window.GEPETO_CLOUD_CONFIG=${JSON.stringify({ enabled: true, apiBase: '/api', syncIntervalMs: 3000, version: APP_VERSION })};\n`);
  response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  response.end(body);
}

function serveStatic(request, response, pathname) {
  let relativePath;
  try { relativePath = decodeURIComponent(pathname === '/' ? 'index.html' : pathname.slice(1)); }
  catch (_) { sendJson(response, 400, { error: 'Caminho invÃ¡lido.' }); return; }
  const isOutput=relativePath==='outputs'||relativePath.startsWith('outputs/');
  const root=isOutput?OUTPUTS_DIR:STATIC_DIR;
  if(isOutput)relativePath=relativePath.replace(/^outputs\/?/,'');
  let filePath = path.resolve(root, relativePath||'.');
  if (filePath !== root && !filePath.startsWith(root + path.sep)) { sendJson(response, 403, { error: 'Acesso negado.' }); return; }
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) filePath = path.join(filePath, 'index.html');
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) { sendJson(response, 404, { error: 'Arquivo nÃ£o localizado.' }); return; }

  const stat = fs.statSync(filePath);
  const etag = `W/\"${stat.size}-${Math.floor(stat.mtimeMs)}\"`;
  if (request.headers['if-none-match'] === etag) { response.writeHead(304); response.end(); return; }
  const extension = path.extname(filePath).toLowerCase();
  const compressible = ['.html', '.js', '.css', '.json', '.txt', '.svg'].includes(extension);
  const useGzip = compressible && String(request.headers['accept-encoding'] || '').includes('gzip');
  const headers = {
    'Content-Type': MIME[extension] || 'application/octet-stream',
    'Cache-Control': extension === '.html' ? 'no-cache' : 'public, max-age=3600',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  };
  if (!useGzip) headers['Content-Length'] = stat.size;
  else { headers['Content-Encoding'] = 'gzip'; headers.Vary = 'Accept-Encoding'; }
  response.writeHead(200, headers);
  if (request.method === 'HEAD') { response.end(); return; }
  const stream = fs.createReadStream(filePath);
  stream.on('error', error => { if (!response.headersSent) sendJson(response, 500, { error: error.message }); else response.destroy(error); });
  if (useGzip) stream.pipe(zlib.createGzip({ level: 6 })).pipe(response); else stream.pipe(response);
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (url.pathname === '/api/health') {
      const check = db.prepare('SELECT 1 AS ok').get();
      sendJson(response, 200, { status: check.ok === 1 ? 'ok' : 'erro', app: 'Oficina do Gepeto', version: APP_VERSION, persistence: 'sqlite' });
      return;
    }
    const auth = authenticate(request);
    if (!auth.allowed) {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Oficina do Gepeto"', 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('AutenticaÃ§Ã£o necessÃ¡ria.');
      return;
    }
    if (url.pathname === '/config.js') { serveConfig(response); return; }
    if (url.pathname === '/api/scenario4/events' && request.method === 'GET') {
      sendJson(response, 200, loadState(normalizeScenarioVersion(url.searchParams.get('scenarioVersion'))));
      return;
    }
    if (url.pathname === '/api/scenario4/commands' && request.method === 'POST') {
      const result = executeCommand(await readJson(request), auth.username);
      sendJson(response, result.statusCode, result.payload);
      return;
    }
    if (url.pathname === '/api/scenario4/presence' && request.method === 'POST') {
      const sessions = updatePresence(await readJson(request), auth.username);
      sendJson(response, 200, { presence: sessions });
      return;
    }
    if (url.pathname === '/api/scenario4/audit' && request.method === 'GET') {
      const state = loadState(normalizeScenarioVersion(url.searchParams.get('scenarioVersion')));
      sendJson(response, 200, { scenarioVersion: state.scenarioVersion, revision: state.revision, audit: state.audit });
      return;
    }
    if (url.pathname.startsWith('/api/')) { sendJson(response, 404, { error: 'Rota da API nÃ£o localizada.' }); return; }
    if (!['GET', 'HEAD'].includes(request.method || '')) { sendJson(response, 405, { error: 'MÃ©todo nÃ£o permitido.' }); return; }
    serveStatic(request, response, url.pathname);
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', message: error.message, stack: error.stack }));
    sendJson(response, error.statusCode || 500, { error: error.statusCode ? error.message : 'Erro interno da aplicaÃ§Ã£o.' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(JSON.stringify({
    level: 'info', message: 'Oficina do Gepeto iniciada', url: `http://${HOST}:${PORT}`,
    version: APP_VERSION, staticDir: STATIC_DIR, outputsDir: OUTPUTS_DIR, database: DB_PATH, authentication: Object.keys(APP_USERS).length>0,
  }));
});

function shutdown(signal) {
  console.log(JSON.stringify({ level: 'info', message: 'Encerrando aplicaÃ§Ã£o', signal }));
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = { server, db, loadState, executeCommand };
