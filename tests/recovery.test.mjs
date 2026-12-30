import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fixture } from '../fixture/site.mjs';
import { openStore } from '../src/store.mjs';
import { createApp } from '../src/server.mjs';

async function waitFor(probe, message, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await probe();
    if (value) return value;
    await setTimeout(50);
  }
  assert.fail(message);
}

function processHandle(args, env = process.env) {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '', exited = false;
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const exit = once(child, 'exit').then(() => { exited = true; });
  return {
    async expect(marker) {
      await waitFor(() => {
        assert(!exited, output);
        return output.includes(marker);
      }, marker);
    },
    async kill() { if (!exited) child.kill('SIGKILL'); await exit; }
  };
}

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

function checkIntegrity(directory) {
  const db = new DatabaseSync(join(directory, 'testforge.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally { db.close(); }
}

test('forced browser worker termination preserves completed results and resumes queued jobs once', { timeout: 90000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'testforge-kill-'));
  const site = fixture().listen(0, '127.0.0.1');
  await once(site, 'listening');
  const port = await freePort();
  const open = () => processHandle(['src/server.mjs'], { ...process.env, PORT: String(port), DATA_DIR: directory });
  let server = open();
  t.after(async () => {
    await server.kill();
    site.closeAllConnections();
    await new Promise(resolve => site.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await server.expect('TestForge is running');
  const api = async (path, data, method = data === undefined ? 'GET' : 'POST') => {
    const response = await fetch('http://127.0.0.1:' + port + '/api' + path, {
      method, body: data === undefined ? undefined : JSON.stringify(data),
      headers: data === undefined ? undefined : { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000)
    });
    assert(response.ok, await response.clone().text());
    return response.json();
  };
  const project = await api('/projects', { name: 'Recovery' });
  const root = '/projects/' + project.id;
  const environment = await api(root + '/environments', { name: 'Fixture', url: 'http://127.0.0.1:' + site.address().port, authorized: true });
  const cases = [];
  for (const path of ['/products', '/slow', '/signup']) {
    const scenario = await api(root + '/tests', { name: path, origin: 'manual', steps: [{ type: 'navigate', path }] });
    await api('/tests/' + scenario.id, { approved: true }, 'PATCH');
    cases.push(scenario.id);
  }
  const createRun = tests => api(root + '/runs', { tests, environment: environment.id, browsers: ['chromium'], parallel: 1 });
  const first = await createRun(cases);
  const queued = await createRun([cases[0]]);
  const finished = await waitFor(async () => {
    const { results } = await api(root);
    return results.some(result => result.job === first.id && result.test === cases[1] && result.status === 'running') &&
      results.find(result => result.job === first.id && result.test === cases[0] && result.status === 'passed');
  }, 'First result committed and second case running');
  assert.equal((await api(root)).jobs.find(job => job.id === queued.id).status, 'queued');
  assert.throws(() => openStore(directory), /active owner/);
  await server.kill();
  checkIntegrity(directory);
  server = open();
  await server.expect('TestForge is running');
  const recovered = await waitFor(async () => {
    const state = await api(root);
    return state.jobs.some(job => job.id === queued.id && job.status === 'completed') && state;
  }, 'Queued job completed after restart');
  assert.equal(recovered.jobs.find(job => job.id === first.id).status, 'failed');
  const attempts = recovered.results.filter(result => result.job === first.id);
  assert.equal(attempts.length, 3);
  assert.deepEqual(attempts.find(result => result.id === finished.id), finished);
  assert.equal(attempts.filter(result => result.status === 'cancelled').length, 2);
  assert.equal(recovered.results.filter(result => result.job === queued.id).length, 1);
  checkIntegrity(directory);
});

test('restart reconciles interrupted migration, baseline transaction, screenshot, trace and artifact retention', { timeout: 30000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'testforge-crash-points-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function crash(kind, key = '') {
    const child = processHandle(['fixture/crash-checkpoint.mjs', kind, directory, key]);
    try { await child.expect('checkpoint'); }
    finally { await child.kill(); }
  }
  await crash('migration');
  const store = openStore(directory);
  const project = store.add('project', null, { name: 'Crash fixture' });
  const run = store.add('job', project.id, { kind: 'run', status: 'completed' });
  const result = store.add('result', project.id, { job: run.id, status: 'failed', artifacts: ['failure.png'] });
  const visual = store.add('job', project.id, { kind: 'visual', status: 'completed', outcome: { files: ['capture.png'] } });
  store.add('baseline', project.id, { job: visual.id, version: 1 });
  store.close();
  const browserFolder = join(directory, 'artifacts', result.id);
  const visualFolder = join(directory, 'quality', visual.id);
  await mkdir(browserFolder, { recursive: true });
  await mkdir(visualFolder, { recursive: true });
  await writeFile(join(browserFolder, 'failure.png'), 'completed image');
  await writeFile(join(visualFolder, 'capture.png'), 'approved image');
  await crash('baseline', project.id);
  await crash('evidence', result.id);
  await crash('retention', project.id);
  const app = await createApp({ directory });
  try {
    const response = await app.inject({ url: '/api/projects/' + project.id, headers: { host: '127.0.0.1:3470' } });
    assert.equal(response.statusCode, 200, response.body);
    const state = response.json();
    assert.equal(state.results[0].status, 'failed');
    assert.deepEqual(state.results[0].artifacts, []);
    const versions = await app.inject({ url: '/api/projects/' + project.id + '/baselines', headers: { host: '127.0.0.1:3470' } });
    assert.deepEqual(versions.json().map(item => item.version), [1]);
    await stat(join(visualFolder, 'capture.png'));
    assert.deepEqual(await readdir(join(directory, '.pending')), []);
    checkIntegrity(directory);
  } finally { await app.close(); }
});
