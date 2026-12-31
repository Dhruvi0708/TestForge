import Fastify from 'fastify';
import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { z, ZodError } from 'zod';
import { browsers, definition, discoveryOptions, generate, id, localUrl, name, runOptions } from './model.mjs';
import { openStore } from './store.mjs';
import { createWorker } from './worker.mjs';
import { exportScript, exportSuite, report } from './export.mjs';
import { apiVariables, collectionInput } from './api-testing.mjs';
import { scanInput, scanKey, visualInput } from './quality.mjs';
import { historyInsights, investigate, revision } from './insights.mjs';
import { modelConfig, modelEvidence, modelInvestigation } from './investigator.mjs';
import { draftFromInstructions } from './instructions.mjs';
import { evidenceFile, pruneArtifacts } from './artifacts.mjs';
import { allowedCollection, demoLimits, demoRoute, pages as fixturePages } from './playground-policy.mjs';

const projectInput = z.object({ name });
const environmentInput = z.object({ name, url: z.string().max(2048), authorized: z.literal(true) });
const discoveryInput = discoveryOptions.extend({ environment: id });
const executionInput = runOptions.extend({ environment: id, retries: z.number().int().min(0).max(1).default(0), tests: runOptions.shape.tests.optional(), suite: id.optional() });
const suiteInput = z.object({ name, tests: z.array(id).min(1).max(50) });
const patchTest = definition.partial().extend({ approved: z.boolean().optional() });
const terminal = new Set(['completed', 'cancelled', 'failed']);

function bad(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function checkedUrl(input, port) {
  try {
    const url = localUrl(input);
    if (Number(url.port) === port) throw new Error('Choose a site other than TestForge');
    return url.href;
  } catch (error) { throw bad(400, error.message); }
}

export async function createApp({ directory = resolve(process.env.DATA_DIR || 'data'), port = Number(process.env.PORT || 3470), playground } = {}) {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024, forceCloseConnections: true });
  const store = openStore(directory);
  let worker;
  try {
    if (playground) store.transaction(() => {
      const project = store.add('project', null, { name: 'TestForge Live Playground' });
      store.add('environment', project.id, { name: 'Bundled fixture', url: playground.origin + '/', authorized: true });
      store.add('collection', project.id, { name: 'Fixture health and summary', requests: collectionInput.parse({
        name: 'Fixture smoke', requests: [
          { name: 'Health', method: 'GET', path: '/api/health', expect: { status: 200 } },
          { name: 'Summary', method: 'GET', path: '/api/summary', expect: { status: 200 } }
        ]
      }).requests });
    });
    worker = createWorker(store, directory, playground);
  }
  catch (error) { store.close(); throw error; }
  let cleaning = false;
  const streams = new Set();
  app.addHook('preClose', async () => {
    for (const stream of streams) stream.end();
  });
  app.addHook('onClose', async () => { await worker.close(); store.close(); });
  app.addHook('onRequest', async (request, reply) => {
    const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    const host = request.headers.host;
    if (!allowed.has(host)) throw bad(403, 'Use the local TestForge address');
    if (request.headers.origin && request.headers.origin !== `http://${host}`) throw bad(403, 'Cross-origin requests are disabled');
    if (request.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(request.headers['sec-fetch-site'])) {
      throw bad(403, 'Cross-site requests are disabled');
    }
    if (playground && !demoRoute(request.method, request.routeOptions.url)) throw bad(403, 'This operation is not available in the playground');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'");
    reply.header('Cache-Control', 'no-store');
  });
  app.setErrorHandler((error, request, reply) => {
    const validation = error instanceof ZodError;
    const status = validation ? 400 : error.statusCode || 500;
    const message = validation ? 'Invalid input: ' + error.issues.map(issue => issue.path.join('.') || 'body').join(', ') :
      status < 500 ? error.message : 'Local server error';
    reply.code(status).send({ error: message });
  });
  function get(kind, key, project) {
    const record = store.get(kind, id.parse(key));
    if (!record || (project && project !== record.project)) throw bad(404, `No such ${kind}`);
    return record;
  }
  function enqueue(project, payload) {
    const jobs = store.all('job');
    if (playground && jobs.length >= demoLimits.jobs) throw bad(429, 'This playground session has used its job allowance');
    if (jobs.filter(job => job.status === 'queued').length >= (playground ? 1 : 10)) throw bad(409, 'The queue is full');
    const job = store.transaction(() => {
      const job = store.add('job', project, { ...payload, status: 'queued', variant: playground?.variant });
      store.event(job.id, 'queued', { kind: payload.kind });
      return job;
    });
    worker.kick();
    return job;
  }
  function eventsFor(job) {
    const events = [];
    for (let batch = store.events(job); batch.length; batch = store.events(job, batch.at(-1).seq)) events.push(...batch);
    return events;
  }
  function ensureCapacity(project, kind) {
    if (playground && store.list(kind, project).length >= demoLimits[kind + 's']) {
      throw bad(429, 'This playground session has reached its ' + kind + ' limit');
    }
  }
  function checkDemoSteps(steps) {
    if (playground && (steps.length > demoLimits.steps || steps.some(step => step.path && !fixturePages.has(step.path)))) {
      throw bad(403, 'Playground tests are limited to fixture paths and twelve steps');
    }
  }
  function checkCollection(input) {
    return playground ? allowedCollection(input, playground.origin) : input;
  }
  app.get('/api/health', () => ({ api: 'ok', storage: 'ok', worker: worker.status() }));
  app.get('/api/projects', () => store.list('project'));
  app.post('/api/projects', (request, reply) => {
    const input = projectInput.parse(request.body);
    return reply.code(201).send(store.add('project', null, input));
  });
  app.patch('/api/projects/:project', request => {
    const project = get('project', request.params.project);
    return store.update('project', project.id, projectInput.parse(request.body));
  });
  app.post('/api/projects/:project/artifact-cleanup', async request => {
    const project = get('project', request.params.project);
    const { days, confirmed } = z.object({ days: z.number().int().min(1).max(3650), confirmed: z.boolean().default(false) }).parse(request.body);
    if (cleaning) throw bad(409, 'Another cleanup is in progress');
    cleaning = true;
    try { return await pruneArtifacts(store, directory, project.id, days, confirmed); }
    finally { cleaning = false; }
  });
  app.get('/api/projects/:project', request => {
    const project = get('project', request.params.project);
    const jobs = store.list('job', project.id);
    return {
      project, environments: store.list('environment', project.id), tests: store.list('test', project.id),
      suites: store.list('suite', project.id), jobs: jobs.map(({ cases, requests, variables, ...job }) => ({ ...job, caseCount: cases?.length || requests?.length })),
      results: store.list('result', project.id), pages: store.list('page', project.id)
    };
  });
  app.post('/api/projects/:project/environments', request => {
    const project = get('project', request.params.project);
    const input = environmentInput.parse(request.body);
    return store.add('environment', project.id, { ...input, url: checkedUrl(input.url, port) });
  });
  app.put('/api/projects/:project/environments/:environment', request => {
    const project = get('project', request.params.project);
    const environment = get('environment', request.params.environment, project.id);
    const input = environmentInput.parse(request.body);
    return store.update('environment', environment.id, { ...input, url: checkedUrl(input.url, port) });
  });
  app.get('/api/projects/:project/api-studio', request => {
    const project = get('project', request.params.project);
    return { collections: store.list('collection', project.id), results: store.list('api-result', project.id) };
  });
  app.get('/api/projects/:project/insights', request => historyInsights(store.list('result', get('project', request.params.project).id)));
  app.get('/api/results/:result/investigation', request => {
    const result = get('result', request.params.result);
    if (result.status !== 'failed') throw bad(409, 'Investigation requires a failed attempt');
    const events = eventsFor(result.job).filter(event => event.payload.result === result.id);
    return { ...investigate(result, events), provider: playground ? undefined : modelConfig()?.provider };
  });
  app.post('/api/results/:result/investigation/model', async (request, reply) => {
    const result = get('result', request.params.result);
    z.object({ consent: z.literal(true) }).parse(request.body);
    const config = modelConfig();
    if (result.status !== 'failed' || !config) throw bad(409, 'Failed case and server-side model configuration required');
    const events = eventsFor(result.job).filter(event => event.payload.result === result.id);
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    if (reply.raw.destroyed) disconnect();
    else reply.raw.once('close', disconnect);
    try { return await modelInvestigation(config, modelEvidence(result, events), { signal: controller.signal }); }
    catch { throw bad(424, 'Model unavailable. Local evidence and hypotheses are still available.'); }
    finally { reply.raw.off('close', disconnect); }
  });
  app.post('/api/results/:result/approve-locator', request => {
    const result = get('result', request.params.result);
    const { approved } = z.object({ approved: z.literal(true) }).parse(request.body);
    const test = get('test', result.test, result.project);
    const suggestion = result.locatorSuggestion;
    if (!approved || result.status !== 'failed' || !suggestion || result.revision !== revision(test)) {
      throw bad(409, 'Suggestion is unavailable or the saved test has changed');
    }
    const steps = test.steps.map((step, index) => index === suggestion.index ? { ...step, target: suggestion.target } : step);
    definition.parse({ ...test, steps });
    return store.update('test', test.id, { steps, approved: false });
  });
  app.put('/api/environments/:environment/variables', request => {
    const environment = get('environment', request.params.environment);
    return store.update('environment', environment.id, { variables: apiVariables.parse(request.body) });
  });
  app.post('/api/projects/:project/collections', request => {
    const project = get('project', request.params.project);
    ensureCapacity(project.id, 'collection');
    return store.add('collection', project.id, checkCollection(collectionInput.parse(request.body)));
  });
  app.put('/api/collections/:collection', request => {
    const collection = get('collection', request.params.collection);
    return store.update('collection', collection.id, checkCollection(collectionInput.parse(request.body)));
  });
  app.delete('/api/collections/:collection', (request, reply) => {
    const collection = get('collection', request.params.collection);
    store.remove('collection', collection.id);
    return reply.code(204).send();
  });
  app.post('/api/projects/:project/api-runs', request => {
    const project = get('project', request.params.project);
    const input = z.object({ environment: id, collection: id, allowWrites: z.boolean().default(false) }).parse(request.body);
    const target = get('environment', input.environment, project.id);
    const collection = get('collection', input.collection, project.id);
    if (playground && input.allowWrites) throw bad(403, 'Playground API requests are read-only');
    if (!input.allowWrites && collection.requests.some(entry => entry.method !== 'GET')) throw bad(409, 'Authorize write requests for this run');
    const job = enqueue(project.id, {
      kind: 'api', environment: target.id, url: target.url, collection: collection.id,
      requests: collection.requests, variables: target.variables || {}, options: { allowWrites: input.allowWrites }
    });
    return { id: job.id, status: job.status };
  });
  app.post('/api/projects/:project/quality/:kind', request => {
    const project = get('project', request.params.project);
    const kind = z.enum(['visual', 'accessibility']).parse(request.params.kind);
    const { environment, ...options } = (kind === 'visual' ? visualInput : scanInput).parse(request.body);
    const target = get('environment', environment, project.id);
    if (playground) {
      if (!fixturePages.has(options.path) || options.engine !== 'chromium') throw bad(403, 'Choose a fixture path and Chromium');
      if (kind === 'visual') options.viewport = { width: 1024, height: 720 };
    }
    const key = kind === 'visual' ? scanKey(environment, target.url, options) : undefined;
    const baseline = key ? store.list('baseline', project.id).find(baseline => baseline.key === key) : undefined;
    return enqueue(project.id, { kind, environment, url: target.url, options, baseline });
  });
  app.post('/api/projects/:project/recordings', request => {
    const project = get('project', request.params.project);
    const { environment, path, name: title } = scanInput.extend({ name, authorizedActions: z.literal(true) }).parse(request.body);
    const target = get('environment', environment, project.id);
    return enqueue(project.id, { kind: 'recording', environment, url: target.url, options: { path, name: title } });
  });
  app.post('/api/jobs/:job/finish-recording', (request, reply) => {
    const job = get('job', request.params.job);
    if (!worker.finishRecording(job)) throw bad(409, 'Recording is not active');
    return reply.code(202).send({ accepted: true });
  });
  app.get('/api/projects/:project/baselines', request => {
    const project = get('project', request.params.project);
    return store.list('baseline', project.id);
  });
  app.post('/api/jobs/:job/baseline', async request => {
    if (cleaning) throw bad(409, 'Wait for artifact cleanup before approving a baseline');
    const job = get('job', request.params.job);
    if (job.kind !== 'visual' || job.status !== 'completed' || !job.outcome?.files.includes('capture.png')) {
      throw bad(409, 'A completed capture is required');
    }
    if (!await evidenceFile(directory, 'quality', job.id, 'capture.png') || cleaning ||
        !store.get('job', job.id).outcome.files.includes('capture.png')) throw bad(409, 'Capture is unavailable');
    const key = scanKey(job.environment, job.url, job.options);
    return store.transaction(() => {
      const versions = store.list('baseline', job.project).filter(baseline => baseline.key === key);
      return versions.find(baseline => baseline.job === job.id) ||
        store.add('baseline', job.project, { key, job: job.id, path: job.options.path, engine: job.options.engine,
          viewport: job.options.viewport, version: (versions[0]?.version || 0) + 1 });
    });
  });
  app.get('/api/jobs/:job/images/:file', async (request, reply) => {
    const job = get('job', request.params.job);
    const { file } = request.params;
    if (job.kind !== 'visual' || !['capture.png', 'diff.png'].includes(file) || !job.outcome?.files.includes(file)) {
      throw bad(404, 'No such comparison image');
    }
    const path = await evidenceFile(directory, 'quality', job.id, file);
    if (!path) throw bad(404, 'No such comparison image');
    return reply.type('image/png').send(createReadStream(path));
  });
  app.get('/api/jobs/:job/quality-report', (request, reply) => {
    const job = get('job', request.params.job);
    if (!['visual', 'accessibility'].includes(job.kind) || !job.outcome) throw bad(404, 'No quality report available');
    return reply.header('Content-Disposition', 'attachment; filename="testforge-quality.json"').send({
      id: job.id, kind: job.kind, created: job.created, options: job.options, baseline: job.baseline, ...job.outcome
    });
  });
  app.post('/api/projects/:project/discovery', request => {
    const project = get('project', request.params.project);
    const { environment, ...options } = discoveryInput.parse(request.body);
    const target = get('environment', environment, project.id);
    if (playground) {
      options.depth = Math.min(options.depth, 2);
      options.limit = Math.min(options.limit, fixturePages.size);
    }
    return enqueue(project.id, { kind: 'discovery', environment, url: target.url, options });
  });
  app.post('/api/projects/:project/generate', request => {
    const project = get('project', request.params.project);
    const { job: key } = z.object({ job: id }).parse(request.body);
    const job = get('job', key, project.id);
    if (job.kind !== 'discovery' || !terminal.has(job.status)) throw bad(409, 'Select a finished discovery');
    const generated = generate(store.list('page', project.id).filter(page => page.job === job.id));
    const existing = new Set(store.list('test', project.id).filter(test => test.source === key).map(test => test.generatedName));
    const capacity = playground ? Math.max(0, demoLimits.tests - store.list('test', project.id).length) : generated.length;
    return store.transaction(() => generated.filter(test => !existing.has(test.name)).slice(0, capacity).map(test =>
      store.add('test', project.id, { ...test, approved: false, source: key, generatedName: test.name })));
  });
  app.post('/api/projects/:project/tests', request => {
    const project = get('project', request.params.project);
    const input = definition.parse(request.body);
    ensureCapacity(project.id, 'test');
    checkDemoSteps(input.steps);
    return store.add('test', project.id, { ...input, origin: 'manual', approved: false });
  });
  app.post('/api/projects/:project/tests/from-instructions', request => {
    const project = get('project', request.params.project);
    const input = z.object({ name, instructions: z.string().max(6000) }).parse(request.body);
    let test;
    try { test = draftFromInstructions(input.name, input.instructions); }
    catch (error) {
      if (error instanceof ZodError) throw error;
      throw bad(400, error instanceof SyntaxError ? 'Use valid JSON quoting in instruction values' : error.message);
    }
    ensureCapacity(project.id, 'test');
    checkDemoSteps(test.steps);
    return store.add('test', project.id, { ...test, approved: false });
  });
  app.patch('/api/tests/:test', request => {
    const test = get('test', request.params.test);
    const { approved, ...changes } = patchTest.parse(request.body);
    if (changes.steps) checkDemoSteps(changes.steps);
    if (Object.keys(changes).length && approved === true) throw bad(409, 'Save and review the edited test before approval');
    return store.update('test', test.id, { ...changes, approved: approved ?? (Object.keys(changes).length ? false : test.approved) });
  });
  app.delete('/api/tests/:test', (request, reply) => {
    const test = get('test', request.params.test);
    store.transaction(() => {
      for (const suite of store.list('suite', test.project).filter(suite => suite.tests.includes(test.id))) {
        store.update('suite', suite.id, { tests: suite.tests.filter(key => key !== test.id) });
      }
      store.remove('test', test.id);
    });
    return reply.code(204).send();
  });
  app.get('/api/tests/:test/export', (request, reply) => {
    const test = get('test', request.params.test);
    return reply.type('text/plain').header('Content-Disposition', 'attachment; filename="testforge.spec.mjs"').send(exportScript(definition.parse(test)));
  });
  app.post('/api/projects/:project/suites', request => {
    const project = get('project', request.params.project);
    ensureCapacity(project.id, 'suite');
    const input = suiteInput.parse(request.body);
    input.tests.forEach(key => get('test', key, project.id));
    return store.add('suite', project.id, input);
  });
  app.put('/api/suites/:suite', request => {
    const suite = get('suite', request.params.suite);
    const input = suiteInput.parse(request.body);
    input.tests.forEach(key => get('test', key, suite.project));
    return store.update('suite', suite.id, input);
  });
  app.delete('/api/suites/:suite', (request, reply) => {
    store.remove('suite', get('suite', request.params.suite).id);
    return reply.code(204).send();
  });
  app.get('/api/suites/:suite/export', (request, reply) => {
    const suite = get('suite', request.params.suite);
    const { engines, timeout } = z.object({
      engines: z.string().default(browsers.join(',')).transform(value => value.split(',')).pipe(z.array(z.enum(browsers)).min(1).max(3)),
      timeout: z.coerce.number().int().min(2000).max(60000).default(15000)
    }).parse(request.query);
    const tests = [...new Set(suite.tests)].map(key => get('test', key, suite.project));
    if (!tests.length || tests.some(test => !test.approved)) throw bad(409, 'Approve every test in the suite before exporting');
    return reply.type('application/zip').header('Content-Disposition', 'attachment; filename="testforge-suite.zip"')
      .send(exportSuite(tests.map(test => definition.parse(test)), [...new Set(engines)], timeout));
  });
  app.post('/api/projects/:project/runs', request => {
    const project = get('project', request.params.project);
    const { environment, suite, tests, ...options } = executionInput.parse(request.body);
    const target = get('environment', environment, project.id);
    const keys = suite ? get('suite', suite, project.id).tests : tests;
    if (!keys?.length) throw bad(400, 'Select tests or a non-empty suite');
    const selection = [...new Set(keys)].map(key => get('test', key, project.id));
    if (selection.some(test => !test.approved)) throw bad(409, 'Approve selected tests before running them');
    if (playground) {
      if (selection.length > demoLimits.cases || options.browsers.some(engine => engine !== 'chromium') || options.video || options.retries) {
        throw bad(403, 'Choose up to four Chromium tests without video or retries');
      }
      for (const test of selection) checkDemoSteps(test.steps);
      options.parallel = 1;
      options.timeout = Math.min(options.timeout, 7000);
    }
    if (options.allowActions && options.retries) throw bad(400, 'Retries require read-only execution');
    return enqueue(project.id, {
      kind: 'run', environment, url: target.url, options,
      cases: selection.flatMap(test => [...new Set(options.browsers)].map(engine => ({ test, engine })))
    });
  });
  app.post('/api/jobs/:job/rerun', request => {
    const job = get('job', request.params.job);
    if (job.kind !== 'run' || !terminal.has(job.status)) throw bad(409, 'Select a finished test run');
    const latest = new Map();
    for (const result of store.list('result', job.project).filter(result => result.job === job.id)) {
      const key = `${result.test}:${result.engine}`;
      if (!latest.has(key)) latest.set(key, result);
    }
    const cases = job.cases.filter(({ test, engine }) => latest.get(`${test.id}:${engine}`)?.status === 'failed');
    if (!cases.length) throw bad(409, 'There are no failed cases to rerun');
    const { allowActions } = z.object({ allowActions: z.boolean().default(false) }).parse(request.body || {});
    return enqueue(job.project, { kind: 'run', environment: job.environment, url: job.url, options: { ...job.options, allowActions, retries: allowActions ? 0 : job.options.retries }, cases });
  });
  app.post('/api/jobs/:job/cancel', (request, reply) => {
    worker.cancel(get('job', request.params.job));
    return reply.code(202).send({ accepted: true });
  });
  app.get('/api/jobs/:job/events', request => eventsFor(get('job', request.params.job).id));
  app.get('/api/jobs/:job/stream', (request, reply) => {
    const job = get('job', request.params.job);
    if (streams.size >= 20) throw bad(429, 'Too many open event streams');
    let after = Number(request.headers['last-event-id'] || 0);
    if (!Number.isSafeInteger(after) || after < 0) after = 0;
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    streams.add(response);
    const flush = () => {
      if (response.writableLength > 64 * 1024) return response.end();
      const events = store.events(job.id, after);
      for (const event of events) {
        response.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
        after = event.seq;
      }
      if (events.length < 500 && terminal.has(store.get('job', job.id).status)) {
        response.write('event: done\ndata: {}\n\n');
        response.end();
      }
    };
    const timer = setInterval(flush, 350);
    response.on('close', () => { clearInterval(timer); streams.delete(response); });
    flush();
  });
  app.get('/api/results/:result/report', (request, reply) => {
    const result = get('result', request.params.result);
    const job = get('job', result.job);
    const events = eventsFor(job.id).filter(event => event.payload.result === result.id);
    return reply.type('text/plain').header('Content-Disposition', 'attachment; filename="testforge-report.md"').send(report(result, job, events));
  });
  app.get('/api/results/:result/artifacts/:file', async (request, reply) => {
    const result = get('result', request.params.result);
    const { file } = request.params;
    if (!['failure.png', 'trace.zip', 'run.webm'].includes(file) || !result.artifacts?.includes(file)) throw bad(404, 'No such artifact');
    const path = await evidenceFile(directory, 'artifacts', result.id, file);
    if (!path) throw bad(404, 'No such artifact');
    return reply.type('application/octet-stream').header('Content-Disposition', `attachment; filename="${file}"`).send(createReadStream(path));
  });
  for (const [path, file, type] of [
    ['/', 'index.html', 'text/html; charset=utf-8'],
    ['/app.css', 'app.css', 'text/css; charset=utf-8'],
    ['/dashboard.js', 'dashboard.js', 'text/javascript; charset=utf-8']
  ]) {
    app.get(path, (request, reply) => reply.type(type).send(createReadStream(fileURLToPath(new URL('../public/' + file, import.meta.url)))));
  }
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 3470);
  const app = await createApp({ port });
  try { await app.listen({ host: process.env.TESTFORGE_CONTAINER === '1' ? '0.0.0.0' : '127.0.0.1', port }); }
  catch (error) { await app.close(); throw error; }
  console.log(`TestForge is running at http://127.0.0.1:${port}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void app.close(); });
}
