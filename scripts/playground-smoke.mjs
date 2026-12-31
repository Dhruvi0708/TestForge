import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function smokePlayground(origin) {
  let cookie;
  async function call(path, { method = 'GET', body, status = 200, raw = false, headers = {} } = {}) {
    const response = await fetch(origin + path, {
      method, signal: AbortSignal.timeout(7000), redirect: 'error',
      headers: { ...headers, ...(method !== 'GET' ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (response.status !== status) assert.equal(response.status, status, path + ' ' + await response.text());
    if (path === '/api/playground/session') cookie = response.headers.get('set-cookie')?.split(';')[0];
    return raw ? Buffer.from(await response.arrayBuffer()) : response.json();
  }
  assert.equal((await call('/api/playground')).active, false);
  await call('/api/playground/session', { method: 'POST', body: {} });
  assert(cookie);
  const [project] = await call('/api/projects');
  const root = '/api/projects/' + project.id;
  const state = () => call(root);
  const [fixture] = (await state()).environments;
  const start = (path, options = {}) => call(root + '/' + path, { method: 'POST', body: { environment: fixture.id, ...options } });
  async function wait(job) {
    for (let round = 0; round < 100; round++) {
      const data = await state();
      const completed = data.jobs.find(item => item.id === job.id);
      if (completed?.status === 'completed') return { job: completed, data };
      assert(!['failed', 'cancelled'].includes(completed?.status), JSON.stringify(completed));
      await setTimeout(300);
    }
    assert.fail('Fixture job did not complete');
  }
  await call(root + '/environments', { method: 'POST', body: { url: 'https://example.test' }, status: 403 });
  const discovery = await wait(await start('discovery'));
  const pages = discovery.data.pages.filter(page => page.job === discovery.job.id);
  assert(pages.some(page => page.path === '/missing-help' && page.status === 404));
  const drafts = await call(root + '/generate', { method: 'POST', body: { job: discovery.job.id } });
  const smokeTests = ['/products', '/missing-help'].map(path => drafts.find(test => test.name === 'Availability · ' + path));
  assert(smokeTests.every(Boolean));
  for (const test of smokeTests) await call('/api/tests/' + test.id, { method: 'PATCH', body: { approved: true } });
  const run = await wait(await start('runs', { tests: smokeTests.map(test => test.id), browsers: ['chromium'] }));
  const cases = run.data.results.filter(result => result.job === run.job.id);
  assert.equal(cases.find(result => result.test === smokeTests[0].id).status, 'passed');
  const failure = cases.find(result => result.test === smokeTests[1].id);
  assert.equal(failure.status, 'failed');
  assert.match(failure.error, /404/);
  const events = (await call('/api/jobs/' + run.job.id + '/events')).filter(event => event.payload.result === failure.id);
  assert(events.some(event => event.type === 'case-end'));
  const { collections } = await call(root + '/api-studio');
  const apiJob = await wait(await start('api-runs', { collection: collections[0].id }));
  const responses = (await call(root + '/api-studio')).results.filter(result => result.job === apiJob.job.id);
  assert(responses.some(result => result.httpStatus === 200 && result.status === 'passed'));
  assert(responses.some(result => result.httpStatus === 503 && result.status === 'failed'));
  const a11y = (await wait(await start('quality/accessibility', { path: '/quality-example' }))).job;
  assert(a11y.outcome.violations.some(violation => violation.rule === 'image-alt'));
  const baseline = (await wait(await start('quality/visual', { path: '/quality-example' }))).job;
  await call('/api/jobs/' + baseline.id + '/baseline', { method: 'POST' });
  await call('/api/playground/variant', { method: 'POST', body: { variant: 'changed' } });
  const visual = (await wait(await start('quality/visual', { path: '/quality-example' }))).job;
  assert(visual.outcome.difference > 0);
  const images = {};
  for (const [key, job, file] of [['baseline', baseline, 'capture.png'], ['changed', visual, 'capture.png'], ['diff', visual, 'diff.png']]) {
    images[key] = await call('/api/jobs/' + job.id + '/images/' + file, { raw: true });
    assert.equal(images[key].subarray(1, 4).toString(), 'PNG');
  }
  return {
    images,
    recording: {
      recordedAt: new Date().toISOString(),
      engine: 'Chromium',
      pages: pages.map(({ path, status, elements }) => ({ path, status, elements: elements.length })),
      drafts: drafts.length,
      cases: cases.map(({ name, status, duration, error }) => ({ name, status, duration, error })),
      events: events.map(({ at, type, payload }) => ({ at, type, ...('action' in payload ? { action: payload.action } : {}), ...('status' in payload ? { status: payload.status } : {}) })),
      api: responses.map(({ name, method, httpStatus, status, duration }) => ({ name, method, httpStatus, status, duration })),
      accessibility: a11y.outcome.violations.map(({ rule, impact, help }) => ({ rule, impact, help })),
      visual: { difference: visual.outcome.difference, pixels: visual.outcome.pixels }
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const url = new URL(process.argv[2] || 'http://127.0.0.1:8080');
  const healthy = await fetch(url.origin + '/healthz', { signal: AbortSignal.timeout(4000) });
  assert(healthy.ok);
  await smokePlayground(url.origin);
  console.log('Verified fixture discovery, generation, Chromium runs, evidence, API testing, axe and a real pixel diff.');
}
