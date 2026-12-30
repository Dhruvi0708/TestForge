import Fastify from 'fastify';
import { createReadStream } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { z, ZodError } from 'zod';
import { definition, discoveryOptions, generate, id, localUrl, name, runOptions } from './model.mjs';
import { openStore } from './store.mjs';
import { createWorker } from './worker.mjs';
import { exportScript, report } from './export.mjs';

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

export async function createApp({ directory = resolve(process.env.DATA_DIR || 'data'), port = Number(process.env.PORT || 3470) } = {}) {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024, forceCloseConnections: true });
  const store = openStore(directory);
  const worker = createWorker(store, directory);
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
    if (store.all('job').filter(job => job.status === 'queued').length >= 10) throw bad(409, 'The local queue is full');
    const job = store.transaction(() => {
      const job = store.add('job', project, { ...payload, status: 'queued' });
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
  app.get('/api/projects/:project', request => {
    const project = get('project', request.params.project);
    const jobs = store.list('job', project.id);
    return {
      project, environments: store.list('environment', project.id), tests: store.list('test', project.id),
      suites: store.list('suite', project.id), jobs: jobs.map(({ cases, ...job }) => ({ ...job, caseCount: cases?.length })),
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
  app.post('/api/projects/:project/discovery', request => {
    const project = get('project', request.params.project);
    const { environment, ...options } = discoveryInput.parse(request.body);
    const target = get('environment', environment, project.id);
    return enqueue(project.id, { kind: 'discovery', environment, url: target.url, options });
  });
  app.post('/api/projects/:project/generate', request => {
    const project = get('project', request.params.project);
    const { job: key } = z.object({ job: id }).parse(request.body);
    const job = get('job', key, project.id);
    if (job.kind !== 'discovery' || !terminal.has(job.status)) throw bad(409, 'Select a finished discovery');
    const generated = generate(store.list('page', project.id).filter(page => page.job === job.id));
    const existing = new Set(store.list('test', project.id).filter(test => test.source === key).map(test => test.generatedName));
    return store.transaction(() => generated.filter(test => !existing.has(test.name)).map(test =>
      store.add('test', project.id, { ...test, approved: false, source: key, generatedName: test.name })));
  });
  app.post('/api/projects/:project/tests', request => {
    const project = get('project', request.params.project);
    return store.add('test', project.id, { ...definition.parse(request.body), origin: 'manual', approved: false });
  });
  app.patch('/api/tests/:test', request => {
    const test = get('test', request.params.test);
    const { approved, ...changes } = patchTest.parse(request.body);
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
  app.post('/api/projects/:project/runs', request => {
    const project = get('project', request.params.project);
    const { environment, suite, tests, ...options } = executionInput.parse(request.body);
    const target = get('environment', environment, project.id);
    const keys = suite ? get('suite', suite, project.id).tests : tests;
    if (!keys?.length) throw bad(400, 'Select tests or a non-empty suite');
    const selection = [...new Set(keys)].map(key => get('test', key, project.id));
    if (selection.some(test => !test.approved)) throw bad(409, 'Approve selected tests before running them');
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
  app.get('/api/results/:result/artifacts/:file', (request, reply) => {
    const result = get('result', request.params.result);
    const { file } = request.params;
    if (!['failure.png', 'trace.zip', 'run.webm'].includes(file) || !result.artifacts?.includes(file)) throw bad(404, 'No such artifact');
    return reply.type('application/octet-stream').header('Content-Disposition', `attachment; filename="${file}"`)
      .send(createReadStream(join(directory, 'artifacts', result.id, file)));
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
  await app.listen({ host: process.env.TESTFORGE_CONTAINER === '1' ? '0.0.0.0' : '127.0.0.1', port });
  console.log(`TestForge is running at http://127.0.0.1:${port}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void app.close(); });
}
