import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { createPlayground } from '../src/playground.mjs';
import { fixtureRequest } from '../src/playground-policy.mjs';
import { smokePlayground } from '../scripts/playground-smoke.mjs';

const origin = 'http://127.0.0.1:3497';
async function setup(t, settings = {}) {
  const app = await createPlayground({ publicUrl: origin, browserLaunch: {}, ...settings });
  t.after(() => app.close());
  const send = (url, { method = 'GET', cookie, payload, headers = {} } = {}) => app.inject({
    url, method, payload, headers: { host: new URL(origin).host, origin, ...(cookie ? { cookie } : {}), ...headers }
  });
  const start = async () => {
    const reply = await send('/api/playground/session', { method: 'POST', payload: {} });
    assert.equal(reply.statusCode, 200, reply.body);
    assert.match(reply.headers['set-cookie'], /SameSite=Strict; HttpOnly/);
    return reply.headers['set-cookie'].split(';')[0];
  };
  return { app, send, start };
}

test('live playground runs real fixture workflows end to end through the gateway', { timeout: 60000 }, async t => {
  const { app } = await setup(t);
  await app.listen({ host: '127.0.0.1', port: 3497 });
  const { recording } = await smokePlayground(origin);
  assert.equal(recording.cases.length, 2);
  assert(recording.drafts > 10);
});

test('visitor stores, baseline variants, and sensitive operations are isolated', async t => {
  const { send, start } = await setup(t);
  assert.equal((await send('/api/projects')).statusCode, 401);
  assert.equal((await send('/api/playground/session', { method: 'POST', headers: { origin: 'https://different.example' } })).statusCode, 403);
  const first = await start();
  const second = await start();
  const [{ id: project }] = (await send('/api/projects', { cookie: first })).json();
  const root = '/api/projects/' + project;
  const workspace = (await send(root, { cookie: first })).json();
  const [{ id: environment }] = workspace.environments;
  assert.equal((await send(root, { cookie: second })).statusCode, 404);
  const blocked = [
    ['POST', root + '/environments', { url: 'https://example.test' }],
    ['PUT', '/api/environments/' + environment + '/variables', { TOKEN: 'demo' }],
    ['POST', root + '/recordings', { environment }],
    ['POST', '/api/results/00000000-0000-4000-8000-000000000000/investigation/model', { consent: true }],
    ['POST', root + '/quality/accessibility', { environment, path: '/not-a-fixture-page' }],
    ['POST', root + '/quality/accessibility', { environment, path: '/', engine: 'firefox' }],
    ['POST', root + '/tests', { name: 'Outside', origin: 'manual', steps: [{ type: 'navigate', path: '/not-a-fixture-page' }] }],
    ['POST', root + '/collections', { name: 'Write', requests: [{ name: 'write', method: 'POST', path: '/api/health' }] }],
    ['POST', root + '/collections', { name: 'Headers', requests: [{ name: 'headers', method: 'GET', path: '/api/health', headers: { 'x-custom': 'fixture' } }] }],
    ['POST', root + '/collections', { name: 'Path', requests: [{ name: 'path', method: 'GET', path: '/api/redirect' }] }]
  ];
  for (const [method, path, payload] of blocked) {
    const response = await send(path, { cookie: first, method, payload });
    assert.equal(response.statusCode, 403, path + ' ' + response.body);
  }
  const variant = await send('/api/playground/variant', { method: 'POST', cookie: first, payload: { variant: 'changed' } });
  assert.equal(variant.statusCode, 200);
  assert.equal((await send('/api/playground', { cookie: second })).json().variant, 'baseline');
});

test('admission, rate limits, request size, and expiry are enforced', async t => {
  const { send, start } = await setup(t, { maximumSessions: 1, requestsPerMinute: 1, sessionMs: 700 });
  const first = await start();
  assert.equal((await send('/api/playground/session', { method: 'POST', payload: {} })).statusCode, 429);
  const [{ id }] = (await send('/api/projects', { cookie: first })).json();
  assert.equal((await send('/api/projects', { cookie: first })).statusCode, 429);
  assert.equal((await send('/api/playground/variant', { method: 'POST', cookie: first, payload: { variant: 'x'.repeat(20000) } })).statusCode, 413);
  await setTimeout(1200);
  assert.equal((await send('/api/projects', { cookie: first })).statusCode, 401);
  const next = await start();
  assert.notEqual(next, first);
  assert.equal((await send('/api/projects/' + id, { cookie: next })).statusCode, 404);
});

test('playground bounds queued jobs and stops accepting work at the session quota', { timeout: 30000 }, async t => {
  const { send, start } = await setup(t);
  const cookie = await start();
  const [{ id }] = (await send('/api/projects', { cookie })).json();
  const root = '/api/projects/' + id;
  const [{ id: environment }] = (await send(root, { cookie })).json().environments;
  const discovery = () => send(root + '/discovery', { method: 'POST', cookie, payload: { environment } });
  const first = await discovery();
  assert.equal(first.statusCode, 200);
  const queued = await discovery();
  assert.equal(queued.statusCode, 200);
  assert.equal((await discovery()).statusCode, 409);
  for (const job of [queued.json(), first.json()]) await send('/api/jobs/' + job.id + '/cancel', { method: 'POST', cookie });
  const [{ id: collection }] = (await send(root + '/api-studio', { cookie })).json().collections;
  const queue = () => send(root + '/api-runs', { method: 'POST', cookie, payload: { environment, collection } });
  for (let index = 0; index < 10; index++) {
    const accepted = await queue();
    assert.equal(accepted.statusCode, 200, accepted.body);
    for (let retry = 0; retry < 60; retry++) {
      const { worker } = (await send('/api/health', { cookie })).json();
      if (worker.state === 'idle' && worker.queued === 0) break;
      await setTimeout(50);
    }
  }
  assert.equal((await queue()).statusCode, 429);
});

test('fixture request policy admits only exact read-only paths', () => {
  const fixture = 'http://127.0.0.1:3499';
  assert.equal(fixtureRequest(fixture, fixture + '/api/health?mode=sample', 'GET').pathname, '/api/health');
  for (const [raw, method] of [
    ['https://example.test/products', 'GET'], ['http://127.0.0.1:3480/products', 'GET'],
    [fixture + '/api/redirect', 'GET'], [fixture + '/products', 'POST'],
    [fixture + '/api/health?token=synthetic', 'GET'], [fixture + '/%70roducts', 'GET']
  ]) assert.throws(() => fixtureRequest(fixture, raw, method), /allowlist/);
});
