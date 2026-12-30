#!/usr/bin/env node
import { setTimeout } from 'node:timers/promises';

const base = new URL(process.env.TESTFORGE_API || 'http://127.0.0.1:3470');
if (base.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(base.hostname) || base.username || base.password) {
  throw new Error('TESTFORGE_API must point to a local TestForge instance');
}
async function request(path, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(new URL('/api' + path, base), {
    method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000), redirect: 'error'
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || String(response.status));
  return value;
}
async function monitor(project, job) {
  const deadline = Date.now() + 15 * 60 * 1000;
  while (Date.now() < deadline) {
    const data = await request('/projects/' + project);
    const current = data.jobs.find(item => item.id === job.id);
    if (!current) throw new Error('Run is missing');
    if (['completed','failed','cancelled'].includes(current.status)) {
      let results = [];
      if (current.kind === 'api') {
        const studio = await request('/projects/' + project + '/api-studio');
        results = studio.results.filter(item => item.job === job.id);
      } else if (current.outcome) {
        results = [{ ...current.outcome, name: current.kind + ' ' + current.options.path, engine: current.options.engine }];
      } else {
        const final = new Map();
        for (const result of data.results.filter(item => item.job === job.id)) {
          const key = result.test + ':' + result.engine;
          if (!final.has(key)) final.set(key, result);
        }
        results = [...final.values()];
      }
      return { status: current.status, id: current.id, error: current.error, results };
    }
    await setTimeout(400);
  }
  throw new Error('Timed out waiting for the run: ' + job.id);
}

function xml(value) {
  const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, char => escapes[char]);
}
function report(run, format) {
  const failed = result => ['failed', 'awaiting-baseline'].includes(result.status);
  const skipped = result => ['skipped','cancelled'].includes(result.status);
  if (format === 'json') console.log(JSON.stringify(run, null, 2));
  else if (format === 'junit') {
    const results = run.results.length ? run.results : [{ name: 'TestForge job', status: run.status, error: run.error }];
    const cases = results.map(result =>
      `  <testcase name="${xml(result.name)}" classname="${xml(result.engine || 'testforge')}" time="${(result.duration || 0) / 1000}">` +
      (failed(result) ? `<failure message="${xml(result.error || result.status)}"/>` : skipped(result) ? '<skipped/>' : '') + '</testcase>');
    console.log(`<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="TestForge" tests="${results.length}" failures="${results.filter(failed).length}" skipped="${results.filter(skipped).length}">\n${cases.join('\n')}\n</testsuite>`);
  } else {
    for (const result of run.results) console.log(result.status, result.engine || result.method || '', result.name);
    console.log(run.status, run.id, run.error || '');
  }
  if (run.status === 'cancelled') process.exitCode = 3;
  else if (run.status === 'failed') process.exitCode = 2;
  else if (run.results.some(result => failed(result) || skipped(result))) process.exitCode = 1;
}

const args = process.argv.slice(2);
const flags = args.filter(arg => arg.startsWith('--'));
const format = flags.find(flag => flag.startsWith('--format='))?.slice(9) || 'text';
const [command, key, environment, selection, engines] = args.filter(arg => !arg.startsWith('--'));
try {
  if (!['text','json','junit'].includes(format) || flags.some(flag => !flag.startsWith('--format=') && !['--allow-writes','--allow-actions'].includes(flag))) {
    throw new Error('Use --format=text, --format=json or --format=junit');
  }
  if (command === 'projects') {
    for (const project of await request('/projects')) console.log(project.id, project.name);
  } else if (command === 'show' && key) {
    const data = await request('/projects/' + key);
    for (const item of data.environments) console.log('environment', item.id, item.name);
    for (const item of data.tests) console.log(item.approved ? 'approved' : 'draft', item.id, item.name);
    for (const item of (await request('/projects/' + key + '/api-studio')).collections) console.log('collection', item.id, item.name);
  } else if (command === 'run' && key && environment && selection) {
    const job = await request('/projects/' + key + '/runs', {
      environment, tests: selection.split(','), browsers: (engines || 'chromium').split(','), allowActions: flags.includes('--allow-actions')
    });
    report(await monitor(key, job), format);
  } else if (command === 'api' && key && environment && selection) {
    const job = await request('/projects/' + key + '/api-runs', { environment, collection: selection, allowWrites: flags.includes('--allow-writes') });
    report(await monitor(key, job), format);
  } else if (['a11y', 'visual'].includes(command) && key && environment && selection) {
    const job = await request('/projects/' + key + '/quality/' + (command === 'a11y' ? 'accessibility' : 'visual'), {
      environment, path: selection, engine: engines || 'chromium'
    });
    report(await monitor(key, job), format);
  } else if (command === 'cancel' && key) {
    await request('/jobs/' + key + '/cancel', {});
  } else if (command === 'demo') {
    const existing = (await request('/projects')).find(project => project.name === 'TestForge demonstration');
    const project = existing || await request('/projects', { name: 'TestForge demonstration' });
    const state = await request('/projects/' + project.id);
    const target = state.environments.find(item => item.name === 'Local fixture') ||
      await request('/projects/' + project.id + '/environments', {
        name: 'Local fixture', url: 'http://127.0.0.1:3471', authorized: true
      });
    const crawl = await request('/projects/' + project.id + '/discovery', { environment: target.id });
    const run = await monitor(project.id, crawl);
    report(run, 'text');
    if (run.status !== 'completed') throw new Error('Demo discovery did not complete');
    const generated = await request('/projects/' + project.id + '/generate', { job: crawl.id });
    console.log(`Created ${generated.length} drafts in ${project.name}. Review and approve them in the dashboard.`);
  } else {
    console.log('testforge projects | show PROJECT | run PROJECT ENV TEST[,TEST] [BROWSERS] | api PROJECT ENV COLLECTION | a11y|visual PROJECT ENV PATH [BROWSER] | cancel JOB | demo');
    process.exitCode = command ? 2 : 0;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
