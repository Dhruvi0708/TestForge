import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fixture } from '../fixture/site.mjs';
import { createApp } from '../src/server.mjs';
import { unzipSync } from 'fflate';
import { modelEvidence, modelInvestigation } from '../src/investigator.mjs';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { attachRecorder } from '../src/recorder.mjs';

async function setup(t, options, port) {
  const directory = await mkdtemp(join(tmpdir(), 'testforge-studio-'));
  const site = fixture(options).listen(0, '127.0.0.1');
  await once(site, 'listening');
  let app = await createApp({ directory, port });
  if (port) await app.listen({ port, host: '127.0.0.1' });
  t.after(async () => {
    await app.close();
    site.closeAllConnections();
    await new Promise(resolve => site.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const request = (method, url, payload) => app.inject({ method, url, payload, headers: { host: '127.0.0.1:' + (port || 3470) } });
  const json = async (method, url, payload) => {
    const response = await request(method, url, payload);
    assert(response.statusCode < 300, response.body);
    return response.json();
  };
  const project = await json('POST', '/api/projects', { name: 'Studio' });
  const root = '/api/projects/' + project.id;
  const url = 'http://127.0.0.1:' + site.address().port;
  const environment = (await json('POST', root + '/environments', { name: 'Fixture', url, authorized: true })).id;
  return {
    root, request, json, environment, url, site, directory,
    async wait(job) {
      for (let index = 0; index < 300; index++) {
        const { jobs } = await json('GET', root);
        const current = jobs.find(item => item.id === job.id);
        if (['completed', 'failed', 'cancelled'].includes(current?.status)) return current;
        await setTimeout(100);
      }
      assert.fail('Job did not finish');
    },
    async reopen() { await app.close(); app = await createApp({ directory }); }
  };
}

test('API Studio persists collection results, gates writes, masks secrets, and blocks redirects', async t => {
  const { root, environment, request, json, site, wait, reopen } = await setup(t);
  const marker = 'synthetic-fixture-secret';
  process.env.TESTFORGE_SECRET_STUDIO_TEST = marker;
  t.after(() => { delete process.env.TESTFORGE_SECRET_STUDIO_TEST; });
  let liveRequests = 0;
  site.on('request', request => { if (request.url.startsWith('/api/health')) liveRequests++; });
  await json('PUT', '/api/environments/' + environment + '/variables', {
    SESSION_TOKEN: { kind: 'secret', value: 'TESTFORGE_SECRET_STUDIO_TEST' },
    MODE: { kind: 'value', value: 'demo' }
  });
  const schema = { type: 'object', required: ['ok', 'method', 'query', 'token', 'input'],
    properties: { ok: { type: 'boolean' }, method: { type: 'string' }, query: { type: 'string' }, token: { type: 'string' }, input: { type: 'object' } } };
  const mutations = ['POST', 'PUT', 'PATCH', 'DELETE'].map(method => ({
    name: method, method, path: '/api/health', query: { mode: '{{MODE}}' }, body: { demo: 'yes' },
    headers: { Authorization: 'Bearer {{SESSION_TOKEN}}' }, expect: { status: 200, maxMs: 4000, schema }
  }));
  const get = { name: 'GET', method: 'GET', path: '/api/health', expect: { status: 200 } };
  const redirect = { ...get, name: 'Redirect', path: '/api/redirect', expect: { status: 302 } };
  const wrongSchema = { ...get, name: 'Bad schema', expect: { status: 200, schema: { type: 'array' } } };
  const collection = await json('POST', root + '/collections', { name: 'Smoke', requests: [...mutations, get, redirect, wrongSchema] });
  const denied = await request('POST', root + '/api-runs', { environment, collection: collection.id });
  assert.equal(denied.statusCode, 409);
  assert.equal(liveRequests, 0);
  const unsafe = await request('PUT', '/api/collections/' + collection.id, { name: 'Invalid', requests: [
    { ...mutations[0], headers: { Authorization: marker } }
  ] });
  assert.equal(unsafe.statusCode, 400);
  assert(!unsafe.body.includes(marker));
  const run = await json('POST', root + '/api-runs', { environment, collection: collection.id, allowWrites: true });
  assert.equal((await wait(run)).status, 'completed');
  assert.equal(liveRequests, 6);
  await reopen();
  const history = await json('GET', root + '/api-studio');
  assert.equal(history.collections.length, 1);
  assert.equal(history.results.filter(result => result.status === 'passed').length, 5);
  assert(history.results.find(result => result.name === 'Redirect').checks.some(check => !check.passed && check.name === 'Redirect blocked'));
  assert(history.results.find(result => result.name === 'Bad schema').checks.some(check => !check.passed));
  assert(!JSON.stringify(history).includes(marker));
  const slow = await json('POST', root + '/collections', { name: 'Cancel', requests: [{ ...get, path: '/slow' }, get] });
  const started = new Promise(resolve => {
    const listener = request => {
      if (request.url !== '/slow') return;
      site.off('request', listener);
      resolve();
    };
    site.on('request', listener);
  });
  const pending = await json('POST', root + '/api-runs', { environment, collection: slow.id });
  await Promise.race([started, setTimeout(4000, undefined, { ref: false }).then(() => assert.fail('Slow request did not start'))]);
  await json('POST', '/api/jobs/' + pending.id + '/cancel');
  assert.equal((await wait(pending)).status, 'cancelled');
  const cancelled = (await json('GET', root + '/api-studio')).results.filter(result => result.job === pending.id);
  assert.deepEqual(cancelled.map(result => result.status), ['cancelled']);
});

test('visual baselines are versioned and axe reports real fixture violations', { timeout: 90000 }, async t => {
  let color = 'navy';
  const { root, environment, request, json, wait, reopen } = await setup(t, { visualColor: () => color });
  const options = { environment, path: '/quality-example', maxDifference: 0.2 };
  const scan = async kind => wait(await json('POST', root + '/quality/' + kind, options));
  const initial = await scan('visual');
  assert.equal(initial.outcome?.status, 'awaiting-baseline', JSON.stringify(initial));
  assert.equal((await json('POST', '/api/jobs/' + initial.id + '/baseline')).version, 1);
  const unchanged = await scan('visual');
  assert.equal(unchanged.outcome?.status, 'passed', JSON.stringify(unchanged));
  assert.equal(unchanged.outcome.difference, 0);
  color = 'orange';
  const regression = await scan('visual');
  assert.equal(regression.outcome?.status, 'failed', JSON.stringify(regression));
  assert(regression.outcome.difference > 5);
  assert.equal(regression.baseline.job, initial.id);
  const diff = await request('GET', '/api/jobs/' + regression.id + '/images/diff.png');
  assert.equal(diff.rawPayload.subarray(1, 4).toString(), 'PNG');
  const report = await json('GET', '/api/jobs/' + regression.id + '/quality-report');
  assert.equal(report.pixels, regression.outcome.pixels);
  assert.equal((await json('POST', '/api/jobs/' + regression.id + '/baseline')).version, 2);
  assert.equal((await json('POST', '/api/jobs/' + regression.id + '/baseline')).version, 2);
  const a11y = await scan('accessibility');
  const issue = a11y.outcome?.violations.find(issue => issue.rule === 'image-alt');
  assert(issue?.impact && issue.help && issue.nodes.length, JSON.stringify(a11y));
  const redirected = await wait(await json('POST', root + '/quality/accessibility', { environment, path: '/api/redirect' }));
  assert.equal(redirected.status, 'failed');
  await reopen();
  const versions = await json('GET', root + '/baselines');
  assert.deepEqual(versions.map(version => version.version), [2, 1]);
});

test('approved suite ZIP runs unchanged in configured browsers', { timeout: 90000 }, async t => {
  const { root, request, json, url, directory } = await setup(t);
  const basic = { type: 'navigate', path: '/products' };
  const tests = await Promise.all([
    json('POST', root + '/tests', { name: 'Product loads', origin: 'manual', steps: [basic] }),
    json('POST', root + '/tests/from-instructions', { name: 'Product list is visible',
      instructions: 'Visit /products\nExpect URL /products\nWait for testid "product-list"' })
  ]);
  const suite = await json('POST', root + '/suites', { name: 'Product suite', tests: tests.map(test => test.id) });
  const exportPath = '/api/suites/' + suite.id + '/export?engines=chromium,firefox&timeout=12000';
  assert.equal((await request('GET', exportPath)).statusCode, 409);
  await Promise.all(tests.map(test => json('PATCH', '/api/tests/' + test.id, { approved: true })));
  const archive = await request('GET', exportPath);
  assert.equal(archive.statusCode, 200, archive.body);
  const entries = unzipSync(archive.rawPayload);
  const extracted = join(directory, 'export');
  await mkdir(extracted);
  for (const file of ['fixture.spec.mjs', 'playwright.config.mjs', 'package.json', 'README.md']) {
    assert(entries[file]);
    await writeFile(join(extracted, file), entries[file]);
  }
  await symlink(resolve('node_modules'), join(extracted, 'node_modules'), 'junction');
  const { stdout } = await promisify(execFile)(process.execPath, [
    resolve('node_modules/@playwright/test/cli.js'), 'test', '--config', join(extracted, 'playwright.config.mjs'), '--workers', '2'
  ], { cwd: extracted, env: { ...process.env, TESTFORGE_URL: url }, timeout: 60000 });
  assert.match(stdout, /4 passed/);
});

test('failure memory and locator review retain real evidence and never repair a failed attempt', { timeout: 90000 }, async t => {
  let buttonName = 'Save changes now';
  const { root, environment, json, request, wait } = await setup(t, { buttonName: () => buttonName });
  const scenario = await json('POST', root + '/tests', {
    name: 'Save control', origin: 'manual', steps: [
      { type: 'navigate', path: '/quality-example' },
      { type: 'visible', target: { by: 'role', role: 'button', value: 'Save changes' } }
    ]
  });
  await json('PATCH', '/api/tests/' + scenario.id, { approved: true });
  const run = async () => {
    const job = await wait(await json('POST', root + '/runs', { environment, tests: [scenario.id], browsers: ['chromium'] }));
    return (await json('GET', root)).results.find(item => item.job === job.id);
  };
  const failed = await run();
  assert.equal(failed.status, 'failed', JSON.stringify(failed));
  assert.deepEqual(failed.locatorSuggestion?.target, { by: 'role', role: 'button', value: 'Save changes now' });
  assert((await json('GET', '/api/results/' + failed.id + '/investigation')).observations.some(item => item.includes('step was 2')));
  assert.equal((await json('GET', root + '/insights')).trends.length, 0);
  buttonName = 'Save changes';
  assert.equal((await run()).status, 'passed');
  buttonName = 'Save changes now';
  const later = await run();
  const insights = await json('GET', root + '/insights');
  assert.deepEqual(insights.trends.map(({ passed, failed, inconsistent, regression }) => ({ passed, failed, inconsistent, regression })),
    [{ passed: 1, failed: 2, inconsistent: true, regression: true }]);
  assert.equal(insights.recurring[0].count, 2);
  assert.equal((await json('GET', root)).tests[0].steps[1].target.value, 'Save changes');
  const approved = await json('POST', '/api/results/' + later.id + '/approve-locator', { approved: true });
  assert.equal(approved.steps[1].target.value, 'Save changes now');
  assert.equal(approved.approved, false);
  assert.equal((await request('POST', '/api/results/' + later.id + '/approve-locator', { approved: true })).statusCode, 409);
  assert.equal((await json('GET', root)).results.find(item => item.id === failed.id).status, 'failed');
});

test('optional model receives only allowlisted diagnostic metadata', async t => {
  let prompt;
  const model = createServer(async (request, response) => {
    let input = '';
    for await (const chunk of request) input += chunk;
    prompt = JSON.parse(input);
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"message":{"content":"Check the fixture service."}}');
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  t.after(() => { model.closeAllConnections(); model.close(); });
  const evidence = modelEvidence({ engine: 'chromium', category: 'network', duration: 30,
    failedStep: { type: 'navigate', path: '/private-path' }, error: 'not for providers' }, [
    { type: 'network', payload: { status: 503, url: '/private-path', authorization: 'token-value' } }
  ]);
  const output = await modelInvestigation({ provider: 'ollama', endpoint: 'http://127.0.0.1:' + model.address().port, model: 'fixture' }, evidence);
  assert.equal(output.hypothesis, 'Check the fixture service.');
  assert.equal(JSON.parse(prompt.messages[1].content).httpStatuses[0], 503);
  assert(!JSON.stringify(prompt).match(/private-path|not for providers|token-value/));
});

test('CLI emits machine-readable reports and exits nonzero when a quality gate fails', async t => {
  const port = 3492;
  const { root, environment, json } = await setup(t, undefined, port);
  const options = { cwd: resolve('.'), env: { ...process.env, TESTFORGE_API: 'http://127.0.0.1:' + port }, timeout: 20000 };
  const invoke = (...args) => promisify(execFile)(process.execPath, ['src/cli.mjs', 'api', root.split('/').at(-1), environment, ...args], options);
  const request = { name: 'Health & readiness', method: 'GET', path: '/api/health', expect: { status: 200 } };
  const healthy = await json('POST', root + '/collections', { name: 'Healthy', requests: [request] });
  const { stdout } = await invoke(healthy.id, '--format=json');
  assert.equal(JSON.parse(stdout).results[0].status, 'passed');
  const gate = await json('POST', root + '/collections', { name: 'Failing gate', requests: [{ ...request, expect: { status: 201 } }] });
  await assert.rejects(invoke(gate.id, '--format=junit'), error => {
    assert.equal(error.code, 1);
    assert.match(error.stdout, /failures="1"/);
    assert.match(error.stdout, /Health &amp; readiness/);
    return true;
  });
});

test('recorder captures real trusted fixture interactions and drops sensitive fields', { timeout: 30000 }, async t => {
  const { url, root, environment, request } = await setup(t);
  const denied = await request('POST', root + '/recordings', { environment, name: 'Recorder', path: '/login', authorizedActions: false });
  assert.equal(denied.statusCode, 400);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const snapshot = await attachRecorder(page, new URL(url), () => {});
  await page.goto(url + '/login');
  await page.getByLabel('Email').fill('private@example.test');
  await page.getByLabel('Password').fill('must-not-be-recorded');
  await page.getByRole('link', { name: 'Use signup' }).click();
  await page.getByLabel('Display name').fill('Synthetic name');
  await page.getByLabel('Age').focus();
  const steps = snapshot();
  assert(steps.some(step => step.type === 'click' && step.target.value === 'Use signup'), JSON.stringify(steps));
  assert(steps.some(step => step.type === 'navigate' && step.path === '/signup'));
  assert(steps.some(step => step.type === 'fill' && step.value === 'Synthetic name'));
  assert(!JSON.stringify(steps).match(/private@example|must-not-be-recorded/));
});

test('headed recording worker saves a draft and replays it', { skip: process.env.TESTFORGE_VERIFY_HEADED !== '1', timeout: 60000 }, async t => {
  const { root, environment, json, wait } = await setup(t);
  const session = await json('POST', root + '/recordings', {
    environment, name: 'Recorded products', path: '/products', authorizedActions: true
  });
  let observed = false;
  for (let index = 0; index < 80; index++) {
    const events = await json('GET', '/api/jobs/' + session.id + '/events');
    if (events.some(event => event.type === 'step-recorded')) { observed = true; break; }
    assert(!events.some(event => event.type === 'job-end'), JSON.stringify(events));
    await setTimeout(150);
  }
  assert(observed, 'The headed recorder did not observe navigation');
  await json('POST', '/api/jobs/' + session.id + '/finish-recording');
  const completed = await wait(session);
  assert.equal(completed.status, 'completed');
  const draft = (await json('GET', root)).tests.find(test => test.id === completed.draft);
  assert.deepEqual(draft.steps, [{ type: 'navigate', path: '/products' }]);
  assert.equal(draft.approved, false);
  await json('PATCH', '/api/tests/' + draft.id, { approved: true });
  const run = await wait(await json('POST', root + '/runs', { environment, tests: [draft.id], browsers: ['chromium'] }));
  assert.equal((await json('GET', root)).results.find(result => result.job === run.id).status, 'passed');
});
