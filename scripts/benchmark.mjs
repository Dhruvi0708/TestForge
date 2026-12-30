import { cpus, platform, release, totalmem } from 'node:os';
import { availableParallelism } from 'node:os';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fixture } from '../fixture/site.mjs';
import { discover, runCase } from '../src/browser.mjs';
import { generate } from '../src/model.mjs';
import { openStore } from '../src/store.mjs';
import { report } from '../src/export.mjs';
import { pruneArtifacts } from '../src/artifacts.mjs';

const require = createRequire(import.meta.url);
const directory = await mkdtemp(join(tmpdir(), 'testforge-benchmark-'));
const site = fixture().listen(0, '127.0.0.1');
await once(site, 'listening');
const job = { url: 'http://127.0.0.1:' + site.address().port, options: { depth: 2, limit: 15, timeout: 15000 } };
const signal = new AbortController().signal;
const store = openStore(directory);
const metrics = {};

async function measure(name, count, work) {
  const samples = [];
  for (let index = 0; index < count; index++) {
    const started = performance.now();
    await work(index);
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  metrics[name] = { samples: count, minMs: +samples[0].toFixed(3),
    medianMs: +samples[Math.floor(count / 2)].toFixed(3), maxMs: +samples.at(-1).toFixed(3) };
}
try {
  let pages, drafts;
  await measure('discovery', 3, async () => {
    pages = [];
    await discover(job, signal, () => {}, page => pages.push(page));
    if (!pages.length) throw new Error('Discovery returned no pages');
  });
  await measure('draftGeneration', 21, () => { drafts = generate(pages); });
  const scenario = { id: 'benchmark', name: 'Fixture product loads', steps: [{ type: 'navigate', path: '/products' }] };
  let caseNumber = 0;
  const execute = async () => {
    const outcome = await runCase(job, scenario, 'chromium', join(directory, 'cases', String(++caseNumber)), signal, () => {});
    if (outcome.status !== 'passed') throw new Error(JSON.stringify(outcome));
  };
  await measure('singleCase', 3, execute);
  await measure('threeConcurrentCases', 3, () => Promise.all([execute(), execute(), execute()]));
  const project = store.add('project', null, { name: 'Benchmark' });
  const history = store.add('job', project.id, { kind: 'run', status: 'completed' });
  store.transaction(() => {
    for (let index = 0; index < 3000; index++) store.add('result', project.id, { job: history.id, name: 'Fixture ' + index, status: 'passed', duration: 80 });
  });
  await measure('databaseHistory', 21, () => store.list('result', project.id));
  const evidence = Array.from({ length: 40 }, () => ({ type: 'step-pass', at: '2026-01-01T00:00:00Z', payload: { index: 0 } }));
  await measure('reportRender', 21, () => report({ name: scenario.name, steps: scenario.steps, status: 'failed' },
    { ...job, cases: [] }, evidence));
  for (let index = 0; index < 24; index++) {
    const result = store.add('result', project.id, { job: history.id, name: 'Retention sample', status: 'failed', artifacts: ['failure.png'] });
    const folder = join(directory, 'artifacts', result.id);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'failure.png'), Buffer.alloc(16384));
  }
  await measure('retentionCleanup', 1, async () => {
    const removed = await pruneArtifacts(store, directory, project.id, 1, true, Date.now() + 172800000);
    if (removed.files !== 24 || removed.failed) throw new Error('Benchmark retention was incomplete');
  });
  console.log(JSON.stringify({
    environment: { os: platform(), osVersion: release(), arch: process.arch, cpu: cpus()[0]?.model,
      logicalCpuAvailable: availableParallelism(), memoryGiB: +(totalmem() / 2 ** 30).toFixed(1),
      node: process.version, playwright: require('playwright/package.json').version },
    dataset: { pages: pages.length, drafts: drafts.length, storedResults: 3000, reportEvents: 40, retainedArtifacts: 24, bytesPerArtifact: 16384 },
    metrics
  }, null, 2));
} finally {
  store.close();
  site.closeAllConnections();
  await new Promise(resolve => site.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
