import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { strFromU8, unzipSync } from 'fflate';
import { fixture } from '../fixture/site.mjs';
import { createApp } from '../src/server.mjs';

test('local fixture workflow, cross-browser evidence, cancellation and restart', { timeout: 180000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'testforge-'));
  const site = fixture().listen(0, '127.0.0.1');
  await once(site, 'listening');
  let app = await createApp({ directory });
  t.after(async () => {
    await app.close();
    site.closeAllConnections();
    await new Promise(resolve => site.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const request = (method, url, payload, headers = {}) => app.inject({
    method, url, payload, headers: { host: '127.0.0.1:3470', ...headers }
  });
  const get = url => request('GET', url).then(response => {
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  });
  async function post(url, value) {
    const response = await request('POST', url, value);
    assert(response.statusCode < 300, response.body);
    return response.json();
  }
  const project = await post('/api/projects', { name: 'Fixture workflow' });
  const root = '/api/projects/' + project.id;
  const target = 'http://127.0.0.1:' + site.address().port;
  assert.equal((await request('GET', '/api/health', undefined, { host: 'external.test' })).statusCode, 403);
  assert.equal((await request('POST', root + '/environments', { name: 'Remote', url: 'https://example.test', authorized: true })).statusCode, 400);
  const environment = await post(root + '/environments', { name: 'Fixture', url: target, authorized: true });
  async function wait(job, status) {
    const end = Date.now() + 80000;
    while (Date.now() < end) {
      const state = await get(root);
      const current = state.jobs.find(item => item.id === job.id);
      if (['completed','failed','cancelled'].includes(current.status)) {
        assert.equal(current.status, status, current.error || JSON.stringify(current));
        return state;
      }
      await setTimeout(100);
    }
    assert.fail('Job did not finish');
  }
  const discovery = await post(root + '/discovery', { environment: environment.id, depth: 2, limit: 10 });
  const discovered = await wait(discovery, 'completed');
  assert(discovered.pages.some(page => page.path === '/missing-help' && page.status === 404), JSON.stringify(discovered.pages));
  assert(discovered.pages.some(page => page.path === '/signup' && page.elements.some(element => element.required)));
  assert(discovered.pages.some(page => page.path === '/products' && page.elements.some(element => element.target?.value === 'Signup shortcut')));
  const drafts = await post(root + '/generate', { job: discovery.id });
  const good = drafts.find(test => test.name === 'Availability · /products');
  const broken = drafts.find(test => test.name === 'Availability · /missing-help');
  const consoleTest = drafts.find(test => test.name === 'Console · /dashboard');
  const networkTest = drafts.find(test => test.name === 'Network · /dashboard');
  const expected = [good, broken, consoleTest, networkTest];
  assert(expected.every(Boolean));
  assert.equal((await request('POST', root + '/runs', { environment: environment.id, browsers: ['chromium'], tests: [good.id] })).statusCode, 409);
  for (const test of expected) assert.equal((await request('PATCH', '/api/tests/' + test.id, { approved: true })).statusCode, 200);
  const suite = await post(root + '/suites', { name: 'Smoke', tests: expected.map(item => item.id) });
  const run = await post(root + '/runs', { environment: environment.id, suite: suite.id, browsers: ['chromium','firefox','webkit'], parallel: 3, timeout: 20000 });
  const state = await wait(run, 'completed');
  for (const engine of ['chromium','firefox','webkit']) {
    const results = state.results.filter(item => item.engine === engine && item.job === run.id);
    assert.equal(results.find(item => item.test === good.id)?.status, 'passed', JSON.stringify(results));
    const missing = results.find(item => item.test === broken.id);
    assert.match(missing.error, /HTTP 404/);
    assert(missing.artifacts.includes('failure.png'), JSON.stringify(missing));
    assert(missing.artifacts.includes('trace.zip'), JSON.stringify(missing));
    assert.equal(results.find(item => item.test === consoleTest.id)?.category, 'console');
    assert.equal(results.find(item => item.test === networkTest.id)?.category, 'network');
  }
  const failure = state.results.find(item => item.test === broken.id);
  const report = await request('GET', '/api/results/' + failure.id + '/report');
  assert.match(report.body, /Execution timeline[\s\S]*step-start/);
  const artifact = await request('GET', '/api/results/' + failure.id + '/artifacts/failure.png');
  assert.equal(artifact.rawPayload.subarray(1, 4).toString(), 'PNG');
  const trace = await request('GET', '/api/results/' + failure.id + '/artifacts/trace.zip');
  const traceFiles = Object.entries(unzipSync(trace.rawPayload));
  assert(traceFiles.length && traceFiles.every(([file]) => file.endsWith('.trace')));
  const traceEvents = traceFiles.flatMap(([, content]) => strFromU8(content).trim().split('\n').map(JSON.parse));
  assert(traceEvents.some(event => event.type === 'before'));
  assert(traceEvents.every(event => !event.params || !Object.keys(event.params).length));
  assert.match((await request('GET', '/api/tests/' + good.id + '/export')).body, /@playwright\/test/);
  const form = drafts.find(test => test.name === 'Lower boundary · /signup · Age');
  assert(form, JSON.stringify(drafts.filter(test => test.name.startsWith('Lower boundary'))));
  await request('PATCH', '/api/tests/' + form.id, { approved: true });
  const readOnly = await post(root + '/runs', { environment: environment.id, tests: [form.id], browsers: ['chromium'] });
  assert.equal((await wait(readOnly, 'completed')).results.find(item => item.job === readOnly.id)?.status, 'skipped');
  const writable = await post(root + '/runs', {
    environment: environment.id, tests: [form.id], browsers: ['chromium'], allowActions: true, video: true
  });
  const formResult = (await wait(writable, 'completed')).results.find(item => item.job === writable.id);
  assert.equal(formResult.status, 'passed', JSON.stringify(formResult));
  assert(formResult.artifacts.some(file => file.endsWith('.webm')));
  const rerun = await post('/api/jobs/' + run.id + '/rerun', {});
  const rerunState = await wait(rerun, 'completed');
  assert.equal(rerunState.results.filter(item => item.job === rerun.id).length, 9);
  assert(rerunState.results.filter(item => item.job === rerun.id).every(item => item.status === 'failed'));
  const slow = await post(root + '/environments', { name: 'Slow fixture', url: target + '/slow', authorized: true });
  const cancellation = await post(root + '/discovery', { environment: slow.id });
  await post('/api/jobs/' + cancellation.id + '/cancel', {});
  await wait(cancellation, 'cancelled');
  await app.close();
  app = await createApp({ directory });
  const persisted = await get(root);
  assert.equal(persisted.suites.length, 1);
  assert.equal(persisted.results.filter(item => item.job === run.id).length, 12);
});
