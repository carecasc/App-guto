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
    screenMinutes: 60, // tempo liberado ao cumprir as missões (0 = sem limite)
    bonusMinutes: 15, // tempo ganho a cada rodada do jogo
    maxBonusPerDay: 4, // máximo de rodadas de bônus por dia (0 = sem limite)
    quiz: {
      goal: 5, // acertos necessários
      math: true,
      dictation: true,
      ops: ['+', '-'],
      maxNumber: 10,
      strictAccents: false,
      words: ['casa', 'bola', 'gato', 'pato', 'sapo', 'mesa', 'lua', 'sol', 'dado', 'vaca', 'fada', 'bolo',
        'rato', 'pipa', 'uva', 'leite', 'escola', 'cavalo', 'janela', 'sapato', 'macaco', 'banana', 'boneca', 'peixe', 'flor'],
    },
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
  // time[YYYY-MM-DD] = { freeUntil: ms, bonusCount }
  time: {},
  // quizLog[YYYY-MM-DD] = [{ purpose, correct, wrong, won, at }]
  quizLog: {},
};

function loadDb() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return {
      ...structuredClone(DEFAULT_DB),
      ...raw,
      settings: {
        ...DEFAULT_DB.settings,
        ...(raw.settings || {}),
        quiz: { ...DEFAULT_DB.settings.quiz, ...((raw.settings || {}).quiz || {}) },
      },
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
  for (const k of Object.keys(db.time)) if (k < keep) delete db.time[k];
  for (const k of Object.keys(db.quizLog)) if (k < keep) delete db.quizLog[k];
}

function quizEnabled() {
  const q = db.settings.quiz;
  return (q.math && q.ops.length > 0) || (q.dictation && q.words.length > 0);
}

function computeState() {
  const now = Date.now();
  const day = todayKey();
  const wd = weekday(day);
  const prog = db.progress[day] || {};
  const st = db.settings;
  const tasks = db.tasks
    .filter((t) => !Array.isArray(t.days) || t.days.includes(wd))
    .map((t) => ({ id: t.id, title: t.title, emoji: t.emoji, color: t.color, kind: t.kind || 'normal', status: prog[t.id] || 'todo' }));
  const done = tasks.filter((t) => t.status === 'done').length;
  const allDone = done === tasks.length;
  const override = db.override[day] || null;

  // locked + motivo: 'parent' (bloqueado pelos pais), 'missions' (faltam missões), 'time' (acabou o tempo)
  let locked = false;
  let reason = null;
  let freeUntil = null;
  if (override === 'locked') { locked = true; reason = 'parent'; }
  else if (override === 'unlocked') { locked = false; }
  else if (!allDone) { locked = true; reason = 'missions'; }
  else if (st.screenMinutes > 0) {
    let tm = db.time[day];
    if (!tm) { // começou agora o tempo de tela de hoje
      tm = db.time[day] = { freeUntil: now + st.screenMinutes * 60000, bonusCount: 0 };
      saveDb();
    }
    freeUntil = tm.freeUntil;
    if (now >= freeUntil) { locked = true; reason = 'time'; }
  }
  const bonusUsed = (db.time[day] && db.time[day].bonusCount) || 0;
  const canEarn = reason === 'time' && quizEnabled() && (!st.maxBonusPerDay || bonusUsed < st.maxBonusPerDay);
  const log = db.quizLog[day] || [];

  return {
    day,
    childName: st.childName,
    requireApproval: st.requireApproval,
    resetHour: st.resetHour,
    tasks,
    done,
    total: tasks.length,
    waiting: tasks.filter((t) => t.status === 'waiting').length,
    override,
    locked,
    reason,
    freeUntil,
    screenMinutes: st.screenMinutes,
    bonusMinutes: st.bonusMinutes,
    bonusUsed,
    maxBonusPerDay: st.maxBonusPerDay,
    canEarn,
    quizGoal: st.quiz.goal,
    quizToday: {
      rounds: log.length,
      won: log.filter((l) => l.won).length,
      correct: log.reduce((a, l) => a + l.correct, 0),
      wrong: log.reduce((a, l) => a + l.wrong, 0),
    },
    serverTime: new Date(now).toISOString(),
  };
}

// ---------------------------------------------------------------- jogo de perguntas

const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const sessions = new Map(); // id -> sessão

function normalizeWord(w, strict) {
  let x = String(w || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!strict) x = x.normalize('NFD').replace(/[̀-ͯ]/g, '');
  return x;
}

function makeQuestion(sess) {
  const q = db.settings.quiz;
  const types = [];
  if (q.math && q.ops.length) types.push('math');
  if (q.dictation && q.words.length) types.push('dictation');
  const type = pick(types);
  if (type === 'dictation') {
    let word;
    for (let i = 0; i < 5; i++) { word = pick(q.words); if (!sess.used.has(word)) break; }
    sess.used.add(word);
    return { id: crypto.randomBytes(4).toString('hex'), type, word, answer: word };
  }
  const max = Math.max(2, Math.min(1000, q.maxNumber));
  const op = pick(q.ops);
  let a, b, ans;
  if (op === '+') { a = rnd(0, max); b = rnd(0, max); ans = a + b; }
  else if (op === '-') { a = rnd(0, max); b = rnd(0, a); ans = a - b; }
  else if (op === '×') { const m = Math.min(max, 10); a = rnd(0, m); b = rnd(1, m); ans = a * b; }
  else { const m = Math.min(max, 10); b = rnd(1, m); ans = rnd(0, m); a = b * ans; }
  return { id: crypto.randomBytes(4).toString('hex'), type, text: `${a} ${op} ${b}`, answer: String(ans) };
}

function publicQuestion(q) {
  // a palavra do ditado precisa ir para o tablet (para ele falar), a resposta da conta não
  return q.type === 'dictation' ? { id: q.id, type: q.type, word: q.word } : { id: q.id, type: q.type, text: q.text };
}

function sessionView(sess) {
  return { sessionId: sess.id, purpose: sess.purpose, goal: sess.goal, correctCount: sess.correct, wrong: sess.wrong, question: publicQuestion(sess.current) };
}

function finishSession(sess) {
  const day = todayKey();
  if (sess.purpose === 'task') {
    (db.progress[day] ||= {})[sess.taskId] = 'done';
  } else {
    const tm = (db.time[day] ||= { freeUntil: Date.now(), bonusCount: 0 });
    tm.freeUntil = Math.max(Date.now(), tm.freeUntil) + db.settings.bonusMinutes * 60000;
    tm.bonusCount += 1;
  }
}

function logSession(sess, won) {
  if (sess.logged) return;
  sess.logged = true;
  if (!sess.correct && !sess.wrong) return;
  (db.quizLog[todayKey()] ||= []).push({ purpose: sess.purpose, correct: sess.correct, wrong: sess.wrong, won, at: new Date().toISOString() });
}

setInterval(() => {
  const old = Date.now() - 3600000;
  for (const [id, sess] of sessions) if (sess.created < old) { logSession(sess, false); sessions.delete(id); saveDb(); }
}, 600000).unref();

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
setInterval(() => broadcast(), 5000); // detecta virada do dia e fim do tempo
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 20000);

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
  if (input.kind !== undefined) t.kind = input.kind === 'quiz' ? 'quiz' : 'normal';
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
  t.kind ||= 'normal';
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
    if (task.kind === 'quiz' && !parent) return send(res, 403, { error: 'Essa missão se cumpre jogando!' });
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

  if (m === 'POST' && p === '/api/quiz/start') {
    const body = await readBody(req);
    const state = computeState();
    if (!quizEnabled()) return send(res, 400, { error: 'O jogo está desligado' });
    let purpose;
    let taskId = null;
    if (body.purpose === 'task') {
      const task = state.tasks.find((t) => t.id === body.taskId && t.kind === 'quiz');
      if (!task) return send(res, 404, { error: 'Desafio não encontrado' });
      if (task.status === 'done') return send(res, 409, { error: 'Esse desafio já foi cumprido hoje' });
      purpose = 'task';
      taskId = task.id;
    } else {
      if (!state.canEarn) return send(res, 409, { error: 'Agora não dá para ganhar mais tempo' });
      purpose = 'time';
    }
    const sess = { id: crypto.randomBytes(8).toString('hex'), purpose, taskId, goal: db.settings.quiz.goal, correct: 0, wrong: 0, used: new Set(), created: Date.now() };
    sess.current = makeQuestion(sess);
    sessions.set(sess.id, sess);
    return send(res, 200, sessionView(sess));
  }

  if (m === 'POST' && p === '/api/quiz/answer') {
    const body = await readBody(req);
    const sess = sessions.get(String(body.sessionId || ''));
    if (!sess) return send(res, 404, { error: 'Jogo expirado, comece de novo' });
    const q = sess.current;
    const strict = db.settings.quiz.strictAccents;
    const ok = q.type === 'math'
      ? String(parseInt(String(body.answer).trim(), 10)) === q.answer
      : normalizeWord(body.answer, strict) === normalizeWord(q.answer, strict);
    if (ok) sess.correct += 1; else sess.wrong += 1;
    const finished = sess.correct >= sess.goal;
    const result = { correct: ok, expected: q.type === 'math' ? `${q.text} = ${q.answer}` : q.answer, finished };
    if (finished) {
      finishSession(sess);
      logSession(sess, true);
      sessions.delete(sess.id);
      saveDb();
      broadcast(true);
      return send(res, 200, { ...result, goal: sess.goal, correctCount: sess.correct, wrong: sess.wrong, purpose: sess.purpose, bonusMinutes: db.settings.bonusMinutes, state: computeState() });
    }
    sess.current = makeQuestion(sess);
    return send(res, 200, { ...result, ...sessionView(sess) });
  }

  if (m === 'POST' && p === '/api/quiz/quit') {
    const body = await readBody(req);
    const sess = sessions.get(String(body.sessionId || ''));
    if (sess) { logSession(sess, false); sessions.delete(sess.id); saveDb(); }
    return send(res, 200, { ok: true });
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

  if (m === 'POST' && p === '/api/admin/add-time') {
    const { minutes } = await readBody(req);
    const min = Math.max(-600, Math.min(600, parseInt(minutes, 10) || 0));
    const day = todayKey();
    const tm = (db.time[day] ||= { freeUntil: Date.now(), bonusCount: 0 });
    tm.freeUntil = Math.max(Date.now(), tm.freeUntil) + min * 60000;
    if (min < 0 && tm.freeUntil < Date.now()) tm.freeUntil = Date.now();
    saveDb();
    broadcast(true);
    return send(res, 200, computeState());
  }

  if (m === 'POST' && p === '/api/admin/reset-day') {
    delete db.progress[todayKey()];
    delete db.time[todayKey()];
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
    const int = (v, min, max) => { const n = parseInt(v, 10); return Number.isInteger(n) ? Math.max(min, Math.min(max, n)) : undefined; };
    for (const [k, min, max] of [['screenMinutes', 0, 1440], ['bonusMinutes', 1, 240], ['maxBonusPerDay', 0, 50]]) {
      if (body[k] !== undefined && int(body[k], min, max) !== undefined) s[k] = int(body[k], min, max);
    }
    if (body.quiz && typeof body.quiz === 'object') {
      const q = s.quiz;
      const b = body.quiz;
      if (b.goal !== undefined && int(b.goal, 1, 50) !== undefined) q.goal = int(b.goal, 1, 50);
      if (b.maxNumber !== undefined && int(b.maxNumber, 2, 1000) !== undefined) q.maxNumber = int(b.maxNumber, 2, 1000);
      if (b.math !== undefined) q.math = !!b.math;
      if (b.dictation !== undefined) q.dictation = !!b.dictation;
      if (b.strictAccents !== undefined) q.strictAccents = !!b.strictAccents;
      if (Array.isArray(b.ops)) q.ops = ['+', '-', '×', '÷'].filter((o) => b.ops.includes(o));
      if (Array.isArray(b.words)) {
        q.words = [...new Set(b.words.map((w) => String(w).trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 500);
      }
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
