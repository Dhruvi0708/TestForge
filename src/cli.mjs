#!/usr/bin/env node
import { setTimeout } from 'node:timers/promises';

const base = new URL(process.env.TESTFORGE_API || 'http://127.0.0.1:3470');
if (base.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(base.hostname) || base.username || base.password) {
  throw new Error('TESTFORGE_API must point to a local TestForge instance');
}
async function request(path, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(new URL('/api' + path, base), {
    method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000)
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || String(response.status));
  return value;
}
async function monitor(project, job) {
  while (true) {
    const data = await request('/projects/' + project);
    const current = data.jobs.find(item => item.id === job.id);
    if (['completed','failed','cancelled'].includes(current.status)) {
      const results = data.results.filter(item => item.job === job.id);
      const final = new Map();
      for (const result of results) {
        const key = result.test + ':' + result.engine;
        if (!final.has(key)) final.set(key, result);
      }
      for (const result of final.values()) console.log(result.status, result.engine, result.name);
      console.log(current.status, job.id);
      if (current.status !== 'completed' || [...final.values()].some(result => result.status === 'failed')) process.exitCode = 1;
      return data;
    }
    await setTimeout(400);
  }
}

const [command, key, environment, testIds, engines] = process.argv.slice(2);
try {
  if (command === 'projects') {
    for (const project of await request('/projects')) console.log(project.id, project.name);
  } else if (command === 'show' && key) {
    const data = await request('/projects/' + key);
    for (const item of data.environments) console.log('environment', item.id, item.name);
    for (const item of data.tests) console.log(item.approved ? 'approved' : 'draft', item.id, item.name);
  } else if (command === 'run' && key && environment && testIds) {
    const job = await request('/projects/' + key + '/runs', {
      environment, tests: testIds.split(','), browsers: (engines || 'chromium').split(',')
    });
    console.log('queued', job.id);
    await monitor(key, job);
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
    await monitor(project.id, crawl);
    const generated = await request('/projects/' + project.id + '/generate', { job: crawl.id });
    console.log(`Created ${generated.length} drafts in ${project.name}. Review and approve them in the dashboard.`);
  } else {
    console.log('testforge projects | show PROJECT | run PROJECT ENV TEST[,TEST] [chromium,firefox,webkit] | cancel JOB | demo');
    process.exitCode = command ? 2 : 0;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
