import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelConfig, modelInvestigation } from '../src/investigator.mjs';
import { openStore } from '../src/store.mjs';
import { createApp } from '../src/server.mjs';

test('OpenAI-compatible contract enforces endpoint policy and reads chat completion text', async () => {
  const env = { TESTFORGE_AI_PROVIDER: 'openai-compatible', TESTFORGE_AI_URL: 'https://provider.example/v1/chat/completions', TESTFORGE_AI_MODEL: 'fixture' };
  assert.equal(modelConfig(env), undefined);
  env.TESTFORGE_AI_KEY = 'synthetic-key';
  for (const url of ['http://provider.example/v1/chat/completions', 'file:///tmp/model', 'https://user@provider.example/api']) {
    assert.equal(modelConfig({ ...env, TESTFORGE_AI_URL: url }), undefined);
  }
  const config = modelConfig(env);
  const output = await modelInvestigation(config, { category: 'network' }, { transport: async (url, options) => {
    assert.equal(url.href, env.TESTFORGE_AI_URL);
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-key');
    const data = JSON.parse(options.body);
    assert.equal(data.stream, false);
    assert.deepEqual(JSON.parse(data.messages[1].content), { category: 'network' });
    return Response.json({ object: 'chat.completion', choices: [{ message: { role: 'assistant', content: 'Check the local service.' } }] });
  } });
  assert.equal(output.hypothesis, 'Check the local service.');
});

test('model requests reject invalid, unavailable, redirected, timed-out and cancelled responses', async t => {
  const server = createServer((request, response) => {
    if (request.url === '/slow') return;
    if (request.url === '/redirect') { response.writeHead(302, { Location: '/wrong' }).end(); return; }
    if (request.url === '/wrong') { response.writeHead(404).end('Not found'); return; }
    if (request.url === '/malformed') { response.end('{truncated'); return; }
    response.end('{}');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const config = { provider: 'ollama', model: 'fixture' };
  const call = (path, options) => modelInvestigation({ ...config, endpoint: `http://127.0.0.1:${server.address().port}${path}` }, {}, options);
  for (const path of ['/redirect','/wrong','/malformed','/empty']) await assert.rejects(call(path));
  await assert.rejects(call('/slow', { timeoutMs: 100 }), { name: 'TimeoutError' });
  const controller = new AbortController();
  const pending = call('/slow', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('case investigation retains offline analysis, rejects cross-site access and requires model consent', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'testforge-model-'));
  const store = openStore(directory);
  const project = store.add('project', null, { name: 'Fixture' });
  const job = store.add('job', project.id, { status: 'completed', kind: 'run' });
  const result = store.add('result', project.id, { job: job.id, status: 'failed', category: 'network', duration: 25, engine: 'webkit' });
  store.close();
  const app = await createApp({ directory });
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const url = '/api/results/' + result.id + '/investigation';
  const host = '127.0.0.1:3470';
  const get = headers => app.inject({ url, headers });
  assert.equal((await get({ host: 'example.test:3470' })).statusCode, 403);
  assert.equal((await get({ host, origin: 'https://example.test' })).statusCode, 403);
  assert.equal((await get({ host, 'sec-fetch-site': 'cross-site' })).statusCode, 403);
  const offline = await get({ host });
  assert.equal(offline.json().source, 'local-rules');
  assert(offline.json().hypotheses.length);
  const denied = await app.inject({ method: 'POST', url: url + '/model', headers: { host }, payload: { consent: false } });
  assert.equal(denied.statusCode, 400);
});
