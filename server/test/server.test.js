'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const PIN = '1234';
const KEY = 'tablet-key';
let proc;
let dir;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missoes-'));
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, PARENT_PIN: PIN, DEVICE_KEY: KEY, DATA_DIR: dir },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + '/api/health')).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('servidor não subiu');
});
after(() => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

const dev = (p, m = 'GET') => fetch(BASE + p, { method: m, headers: { 'x-device-key': KEY } });
const par = (p, m = 'GET', body) => fetch(BASE + p, {
  method: m,
  headers: { 'x-parent-pin': PIN, 'Content-Type': 'application/json' },
  body: body && JSON.stringify(body),
});

test('sem chave não acessa', async () => {
  assert.equal((await fetch(BASE + '/api/state')).status, 401);
});

test('tablet não acessa rotas dos pais', async () => {
  assert.equal((await dev('/api/admin/config')).status, 403);
});

test('fluxo completo: bloqueado até cumprir todas', async () => {
  let s = await (await dev('/api/state')).json();
  assert.equal(s.locked, true);
  assert.equal(s.total, 5);
  for (const t of s.tasks.slice(0, 4)) s = await (await dev(`/api/tasks/${t.id}/done`, 'POST')).json();
  assert.equal(s.done, 4);
  assert.equal(s.locked, true);
  s = await (await dev(`/api/tasks/${s.tasks[4].id}/done`, 'POST')).json();
  assert.equal(s.locked, false);
  // criança não pode desfazer missão já concluída
  s = await (await dev(`/api/tasks/${s.tasks[0].id}/undo`, 'POST')).json();
  assert.equal(s.locked, false);
});

test('aprovação dos pais', async () => {
  await par('/api/admin/reset-day', 'POST');
  await par('/api/admin/settings', 'PUT', { requireApproval: true });
  const { tasks } = await (await dev('/api/state')).json();
  let s;
  for (const t of tasks) s = await (await dev(`/api/tasks/${t.id}/done`, 'POST')).json();
  assert.equal(s.waiting, 5);
  assert.equal(s.locked, true);
  for (const t of tasks) s = await (await par(`/api/admin/tasks/${t.id}/approve`, 'POST')).json();
  assert.equal(s.locked, false);
});

test('override manual e CRUD', async () => {
  let s = await (await par('/api/admin/override', 'POST', { mode: 'locked' })).json();
  assert.equal(s.locked, true);
  const t = await (await par('/api/admin/tasks', 'POST', { title: 'Ler um livro', emoji: '📚', color: '#ffffff', days: [0, 1, 2, 3, 4, 5, 6] })).json();
  assert.ok(t.id);
  s = await (await par('/api/admin/override', 'POST', { mode: 'auto' })).json();
  assert.equal(s.total, 6);
  assert.equal(s.locked, true); // missão nova ainda não cumprida
  await par(`/api/admin/tasks/${t.id}`, 'DELETE');
  s = await (await dev('/api/state')).json();
  assert.equal(s.locked, false);
  assert.ok(fs.existsSync(path.join(dir, 'db.json')));
});
