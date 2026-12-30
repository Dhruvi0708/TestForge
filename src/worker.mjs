import { join } from 'node:path';
import { discover, recordSession, runCase } from './browser.mjs';
import { executeApi } from './api-testing.mjs';
import { scanAccessibility, visualComparison } from './quality.mjs';
import { comparisonScope, failureSignature, revision } from './insights.mjs';
import { recordFinished } from './recorder.mjs';

export function createWorker(store, directory) {
  let active, shuttingDown = false;
  const finish = (job, status, error) => store.transaction(() => {
    store.update('job', job.id, { status, error, ended: new Date().toISOString() });
    store.event(job.id, 'job-end', { status, error });
  });
  store.transaction(() => {
    for (const job of store.all('job').filter(job => job.status === 'running')) {
      for (const result of store.list('result', job.project).filter(result => result.job === job.id && result.status === 'running')) {
        store.update('result', result.id, { status: 'cancelled', error: 'Worker restarted' });
      }
      finishInterrupted(job);
    }
  });
  function finishInterrupted(job) {
    store.update('job', job.id, { status: 'failed', error: 'Worker restarted during execution', ended: new Date().toISOString() });
    store.event(job.id, 'job-end', { status: 'failed', error: 'Worker restarted during execution' });
  }
  async function execute(job, signal) {
    const event = (type, data) => store.event(job.id, type, data);
    try {
      if (job.kind === 'discovery') {
        await discover(job, signal, event, page => store.add('page', job.project, { ...page, job: job.id, environment: job.environment }));
      } else if (job.kind === 'api') {
        await executeApi(job, signal, outcome => {
          store.add('api-result', job.project, { ...outcome, job: job.id, collection: job.collection });
          event('request-complete', { status: outcome.status, duration: outcome.duration, httpStatus: outcome.httpStatus });
        });
      } else if (job.kind === 'visual' || job.kind === 'accessibility') {
        const started = Date.now();
        const outcome = job.kind === 'visual' ? await visualComparison(job, directory, signal) : await scanAccessibility(job, signal);
        if (!signal.aborted) {
          store.update('job', job.id, { outcome: { ...outcome, duration: Date.now() - started } });
          event('scan-complete', { status: outcome.status });
        }
      } else if (job.kind === 'recording') {
        const steps = await recordSession(job, signal, data => event('step-recorded', data));
        if (steps.length) {
          const draft = store.add('test', job.project, { name: job.options.name, origin: 'observed', steps, approved: false });
          store.update('job', job.id, { draft: draft.id });
        }
      } else {
        const pending = job.cases.slice();
        await Promise.all(Array.from({ length: Math.min(job.options.parallel, pending.length) }, async () => {
          while (pending.length && !signal.aborted) {
            const { test, engine } = pending.shift();
            for (let attempt = 1; attempt <= (job.options.retries || 0) + 1; attempt++) {
              if (signal.aborted) break;
              const result = store.add('result', job.project, { job: job.id, test: test.id, name: test.name, engine, attempt, status: 'running',
                scope: comparisonScope(job, test, engine), revision: revision(test) });
              event('case-start', { result: result.id, name: test.name, engine, attempt });
              const outcome = await runCase(job, test, engine, join(directory, 'artifacts', result.id), signal,
                (type, details) => event(type, { result: result.id, ...details })).catch(() =>
                ({ status: 'failed', error: 'Worker could not record the result', category: 'execution', artifacts: [], duration: 0 }));
              store.update('result', result.id, { ...outcome, signature: outcome.status === 'failed' ? failureSignature(outcome) : undefined,
                steps: test.steps.map(({ value, ...step }) => step) });
              event('case-end', { result: result.id, status: outcome.status, category: outcome.category });
              if (outcome.status !== 'failed') break;
            }
          }
          return;
        }));
        for (const { test, engine } of pending) {
          store.add('result', job.project, { job: job.id, test: test.id, name: test.name, engine, attempt: 1, status: 'cancelled', duration: 0, artifacts: [] });
        }
      }
      finish(job, signal.aborted && signal.reason !== recordFinished ? 'cancelled' : 'completed');
    } catch {
      finish(job, signal.aborted ? 'cancelled' : 'failed', signal.aborted ? undefined : 'Browser worker failed. Ensure the required browsers are installed.');
    }
  }
  function kick() {
    if (active || shuttingDown) return;
    const job = store.all('job').find(job => job.status === 'queued');
    if (!job) return;
    const controller = new AbortController();
    store.transaction(() => {
      store.update('job', job.id, { status: 'running', started: new Date().toISOString() });
      store.event(job.id, 'job-start', { status: 'running' });
    });
    active = { id: job.id, controller, done: execute(job, controller.signal).finally(() => { active = null; kick(); }) };
  }
  kick();
  return {
    kick,
    status: () => ({ state: active ? 'busy' : 'idle', queued: store.all('job').filter(job => job.status === 'queued').length }),
    finishRecording(job) {
      if (active?.id !== job.id || job.kind !== 'recording') return false;
      active.controller.abort(recordFinished);
      return true;
    },
    cancel(job) {
      if (active?.id === job.id) active.controller.abort();
      else if (job.status === 'queued') finish(job, 'cancelled');
    },
    async close() {
      shuttingDown = true;
      active?.controller.abort();
      await active?.done;
    }
  };
}
