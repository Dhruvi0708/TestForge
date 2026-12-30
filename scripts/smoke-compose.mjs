import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';

const base = 'http://127.0.0.1:3470';
async function request(path, data, method = data === undefined ? 'GET' : 'POST') {
  const response = await fetch(base + path, {
    method, headers: data === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(5000)
  });
  assert(response.ok, await response.clone().text());
  return path === '/' ? response.text() : response.json();
}

async function waitFor(probe, error, seconds = 45) {
  for (let attempt = 0; attempt < seconds * 4; attempt++) {
    const result = await probe();
    if (result) return result;
    await setTimeout(250);
  }
  throw new Error(error);
}

await waitFor(() => request('/api/health').catch(() => false), 'Compose API did not start');
assert.match(await request('/'), /<title>TestForge<\/title>/);
for (const asset of ['/app.css', '/dashboard.js']) {
  const response = await fetch(base + asset);
  assert(response.ok && (await response.text()).length > 1000);
}
const projectName = 'Compose smoke fixture';
if (process.argv[2] === 'verify') {
  const project = (await request('/api/projects')).find(project => project.name === projectName);
  assert(project);
  const state = await request('/api/projects/' + project.id);
  assert.equal(state.results.filter(result => result.status === 'passed').length, 3);
  console.log('Compose restart preserved the project and three browser results');
} else {
  const project = await request('/api/projects', { name: projectName });
  const root = '/api/projects/' + project.id;
  const environment = await request(root + '/environments', { name: 'Fixture', url: 'http://127.0.0.1:3471', authorized: true });
  const scenario = await request(root + '/tests', { name: 'Fixture smoke', origin: 'manual', steps: [
    { type: 'navigate', path: '/products' }, { type: 'visible', target: { by: 'testId', value: 'product-list' } }
  ] });
  await request('/api/tests/' + scenario.id, { approved: true }, 'PATCH');
  const run = await request(root + '/runs', { environment: environment.id, tests: [scenario.id], browsers: ['chromium','firefox','webkit'] });
  const state = await waitFor(async () => {
    const state = await request(root);
    return state.jobs.some(job => job.id === run.id && ['completed','failed','cancelled'].includes(job.status)) && state;
  }, 'Compose browser fixture did not finish');
  const results = state.results.filter(result => result.job === run.id);
  assert.equal(results.length, 3);
  assert(results.every(result => result.status === 'passed'), JSON.stringify(results));
  console.log('Compose dashboard, fixture and all three browsers passed');
}
