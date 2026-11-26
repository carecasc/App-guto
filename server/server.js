// Missões do Guto — servidor
// Sem dependências externas: apenas Node.js (>= 18).
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'db.json');
const PARENT_PIN = process.env.PARENT_PIN || '';
const DEVICE_KEY = process.env.DEVICE_KEY || '';
const TZ = process.env.TZ_APP || process.env.TZ || 'America/Sao_Paulo';
const PUBLIC_DIR = path.join(__dirname, 'public');

if (!PARENT_PIN || !DEVICE_KEY) {
  console.error('ERRO: defina as variáveis de ambiente PARENT_PIN e DEVICE_KEY.');
  process.exit(1);
}

// ---------------------------------------------------------------- dados

const DEFAULT_DB = {
  settings: {
    childName: 'Guto',
    requireApproval: false,
    resetHour: 4, // o "dia" vira às 04:00 (horário local)
  },
  tasks: [
    { id: 't1', title: 'Escovar os dentes e lavar o rosto', emoji: '🪥', color: '#dbeafe', days: [0, 1, 2, 3, 4, 5, 6] },
    { id: 't2', title: 'Tomar café da manhã', emoji: '🥞', color: '#fef3c7', days: [0, 1, 2, 3, 4, 5, 6] },
    { id: 't3', title: 'Brincar', emoji: '🧩', color: '#dcfce7', days: [0, 1, 2, 3, 4, 5, 6] },
    { id: 't4', title: 'Almoçar', emoji: '🍛', color: '#ffedd5', days: [0, 1, 2, 3, 4, 5, 6] },
    { id: 't5', title: 'Tomar banho', emoji: '🛁', color: '#ede9fe', days: [0, 1, 2, 3, 4, 5, 6] },
  ],
  // progress[YYYY-MM-DD][taskId] = 'waiting' | 'done'
  progress: {},
  // override[YYYY-MM-DD] = 'locked' | 'unlocked'  (vale só para aquele dia)
  override: {},
};

function loadDb() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return {
      ...structuredClone(DEFAULT_DB),
      ...raw,
      settings: { ...DEFAULT_DB.settings, ...(raw.settings || {}) },
    };
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('Falha ao ler db.json, usando padrão:', e.message);
    return structuredClone(DEFAULT_DB);
  }
}

let db = loadDb();

function saveDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

// ---------------------------------------------------------------- dia / estado

function localParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false,
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24 };
}

// Dia "lógico": antes da hora de virada, ainda conta como o dia anterior.
function todayKey() {
  const p = localParts();
  let dt = new Date(Date.UTC(p.y, p.m - 1, p.d));
  if (p.h < db.settings.resetHour) dt = new Date(dt.getTime() - 86400000);
  return dt.toISOString().slice(0, 10);
}

function weekday(dayKey) {
  return new Date(dayKey + 'T12:00:00Z').getUTCDay();
}

function pruneOld() {
  const keep = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
  for (const k of Object.keys(db.progress)) if (k < keep) delete db.progress[k];
  for (const k of Object.keys(db.override)) if (k < keep) delete db.override[k];
}

function computeState() {
  const day = todayKey();
  const wd = weekday(day);
  const prog = db.progress[day] || {};
  const tasks = db.tasks
    .filter((t) => !Array.isArray(t.days) || t.days.includes(wd))
    .map((t) => ({ id: t.id, title: t.title, emoji: t.emoji, color: t.color, status: prog[t.id] || 'todo' }));
  const done = tasks.filter((t) => t.status === 'done').length;
  const allDone = done === tasks.length;
  const override = db.override[day] || null;
  let locked;
  if (override === 'locked') locked = true;
  else if (override === 'unlocked') locked = false;
  else locked = !allDone;
  return {
    day,
    childName: db.settings.childName,
    requireApproval: db.settings.requireApproval,
    resetHour: db.settings.resetHour,
    tasks,
    done,
    total: tasks.length,
    waiting: tasks.filter((t) => t.status === 'waiting').length,
    override,
    locked,
    serverTime: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------- tempo real (SSE)

const clients = new Set();
let lastBroadcast = '';

function broadcast(force = false) {
  const state = computeState();
  const json = JSON.stringify(state);
  if (!force && json.replace(/"serverTime":"[^"]+"/, '') === lastBroadcast) return;
  lastBroadcast = json.replace(/"serverTime":"[^"]+"/, '');
  for (const res of clients) res.write(`event: state\ndata: ${json}\n\n`);
}

// Detecta virada de dia e mantém conexões vivas.
setInterval(() => {
  broadcast();
  for (const res of clients) res.write(': ping\n\n');
}, 20000);

// ---------------------------------------------------------------- autenticação

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

const failures = new Map(); // ip -> { count, until }
function ipOf(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
}
function isBlocked(req) {
  const f = failures.get(ipOf(req));
  return f && f.until > Date.now();
}
function noteFailure(req) {
  const ip = ipOf(req);
  const f = failures.get(ip) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= 5) { f.until = Date.now() + 60000 * Math.min(30, f.count - 4); }
  failures.set(ip, f);
}

function isParent(req, url) {
  const pin = req.headers['x-parent-pin'] || url.searchParams.get('pin');
  return !!pin && safeEqual(pin, PARENT_PIN);
}
function isDevice(req, url) {
  const key = req.headers['x-device-key'] || url.searchParams.get('key');
  return !!key && safeEqual(key, DEVICE_KEY);
}

// ---------------------------------------------------------------- utilitários HTTP

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 100_000) { reject(new Error('corpo muito grande')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('JSON inválido')); }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function serveStatic(res, file) {
  const full = path.join(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR)) return send(res, 404, 'não encontrado');
  fs.readFile(full, (err, buf) => {
    if (err) return send(res, 404, 'não encontrado');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

// ---------------------------------------------------------------- validação

function cleanTask(input, existing = {}) {
  const t = { ...existing };
  if (input.title !== undefined) t.title = String(input.title).trim().slice(0, 80);
  if (input.emoji !== undefined) t.emoji = String(input.emoji).trim().slice(0, 16) || '⭐';
  if (input.color !== undefined) t.color = /^#[0-9a-fA-F]{6}$/.test(input.color) ? input.color : '#e0f2fe';
  if (input.days !== undefined) {
    t.days = Array.isArray(input.days)
      ? [...new Set(input.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
      : [0, 1, 2, 3, 4, 5, 6];
  }
  if (!t.title) throw new Error('A missão precisa de um nome');
  t.emoji ||= '⭐';
  t.color ||= '#e0f2fe';
  t.days ||= [0, 1, 2, 3, 4, 5, 6];
  return t;
}

// ---------------------------------------------------------------- rotas

async function handleApi(req, res, url) {
  const p = url.pathname;
  const m = req.method;

  if (p === '/api/health') return send(res, 200, { ok: true });

  if (isBlocked(req)) return send(res, 429, { error: 'Muitas tentativas. Aguarde um pouco.' });

  const parent = isParent(req, url);
  const device = parent || isDevice(req, url);
  if (!device) { noteFailure(req); return send(res, 401, { error: 'Não autorizado' }); }

  // ----- dispositivo (tablet) e pais
  if (m === 'GET' && p === '/api/state') return send(res, 200, computeState());

  if (m === 'GET' && p === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    res.write(`event: state\ndata: ${JSON.stringify(computeState())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  let mm;
  if (m === 'POST' && (mm = p.match(/^\/api\/tasks\/([\w-]+)\/done$/))) {
    const state = computeState();
    const task = state.tasks.find((t) => t.id === mm[1]);
    if (!task) return send(res, 404, { error: 'Missão não encontrada' });
    if (task.status === 'todo') {
      const prog = (db.progress[state.day] ||= {});
      prog[task.id] = db.settings.requireApproval && !parent ? 'waiting' : 'done';
      pruneOld();
      saveDb();
      broadcast(true);
    }
    return send(res, 200, computeState());
  }

  if (m === 'POST' && (mm = p.match(/^\/api\/tasks\/([\w-]+)\/undo$/))) {
    const day = todayKey();
    const prog = db.progress[day] || {};
    // a criança só pode desfazer o que ainda está esperando aprovação
    if (prog[mm[1]] && (parent || prog[mm[1]] === 'waiting')) {
      delete prog[mm[1]];
      saveDb();
      broadcast(true);
    }
    return send(res, 200, computeState());
  }

  // ----- somente pais
  if (!parent) {
    if (p.startsWith('/api/admin/')) noteFailure(req);
    return send(res, 403, { error: 'Somente os pais podem fazer isso' });
  }

  if (m === 'GET' && p === '/api/admin/config') {
    return send(res, 200, { settings: db.settings, tasks: db.tasks, state: computeState() });
  }

  if (m === 'POST' && (mm = p.match(/^\/api\/admin\/tasks\/([\w-]+)\/(approve|reject)$/))) {
    const day = todayKey();
    const prog = (db.progress[day] ||= {});
    if (mm[2] === 'approve') prog[mm[1]] = 'done';
    else delete prog[mm[1]];
    saveDb();
    broadcast(true);
    return send(res, 200, computeState());
  }

  if (m === 'POST' && p === '/api/admin/tasks') {
    const body = await readBody(req);
    const t = cleanTask(body);
    t.id = 't' + crypto.randomBytes(4).toString('hex');
    db.tasks.push(t);
    saveDb();
    broadcast(true);
    return send(res, 201, t);
  }

  if (m === 'PUT' && (mm = p.match(/^\/api\/admin\/tasks\/([\w-]+)$/))) {
    const i = db.tasks.findIndex((t) => t.id === mm[1]);
    if (i < 0) return send(res, 404, { error: 'Missão não encontrada' });
    db.tasks[i] = cleanTask(await readBody(req), db.tasks[i]);
    saveDb();
    broadcast(true);
    return send(res, 200, db.tasks[i]);
  }

  if (m === 'DELETE' && (mm = p.match(/^\/api\/admin\/tasks\/([\w-]+)$/))) {
    db.tasks = db.tasks.filter((t) => t.id !== mm[1]);
    saveDb();
    broadcast(true);
    return send(res, 200, { ok: true });
  }

  if (m === 'POST' && p === '/api/admin/reorder') {
    const { ids } = await readBody(req);
    if (!Array.isArray(ids)) return send(res, 400, { error: 'ids obrigatório' });
    const byId = new Map(db.tasks.map((t) => [t.id, t]));
    const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
    for (const t of db.tasks) if (!ids.includes(t.id)) ordered.push(t);
    db.tasks = ordered;
    saveDb();
    broadcast(true);
    return send(res, 200, { ok: true });
  }

  if (m === 'POST' && p === '/api/admin/override') {
    const { mode } = await readBody(req); // 'locked' | 'unlocked' | 'auto'
    const day = todayKey();
    if (mode === 'locked' || mode === 'unlocked') db.override[day] = mode;
    else delete db.override[day];
    saveDb();
    broadcast(true);
    return send(res, 200, computeState());
  }

  if (m === 'POST' && p === '/api/admin/reset-day') {
    delete db.progress[todayKey()];
    saveDb();
    broadcast(true);
    return send(res, 200, computeState());
  }

  if (m === 'PUT' && p === '/api/admin/settings') {
    const body = await readBody(req);
    const s = db.settings;
    if (body.childName !== undefined) s.childName = String(body.childName).trim().slice(0, 40) || 'Guto';
    if (body.requireApproval !== undefined) s.requireApproval = !!body.requireApproval;
    if (body.resetHour !== undefined) {
      const h = Number(body.resetHour);
      if (Number.isInteger(h) && h >= 0 && h <= 23) s.resetHour = h;
    }
    saveDb();
    broadcast(true);
    return send(res, 200, s);
  }

  return send(res, 404, { error: 'Rota não encontrada' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (url.pathname === '/' || url.pathname === '/pais') return serveStatic(res, 'parent.html');
    if (url.pathname === '/kid' || url.pathname === '/crianca') return serveStatic(res, 'kid.html');
    return serveStatic(res, url.pathname.slice(1));
  } catch (e) {
    send(res, 400, { error: e.message || 'Erro' });
  }
});

server.listen(PORT, () => {
  console.log(`Missões rodando na porta ${PORT} (fuso ${TZ}, dia atual ${todayKey()})`);
});
