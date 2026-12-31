import { discover, recordSession, runCase } from './browser.mjs';
import { executeApi } from './api-testing.mjs';
import { scanAccessibility, visualComparison } from './quality.mjs';
import { comparisonScope, failureSignature, revision } from './insights.mjs';
import { recordFinished } from './recorder.mjs';
import { recoverEvidence, stageEvidence } from './artifacts.mjs';
import { demoLimits } from './playground-policy.mjs';

export function createWorker(store, directory, playground) {
  let active, shuttingDown = false;
  recoverEvidence(store, directory);
  function closeCases(job, reason) {
    if (job.kind !== 'run') return;
    const attempts = store.list('result', job.project).filter(result => result.job === job.id);
    const started = new Set(attempts.map(result => result.test + ':' + result.engine));
    for (const result of attempts.filter(result => result.status === 'running')) {
      store.update('result', result.id, { status: 'cancelled', error: reason, artifacts: [] });
      store.event(job.id, 'case-end', { result: result.id, status: 'cancelled' });
    }
    for (const { test, engine } of job.cases.filter(({ test, engine }) => !started.has(test.id + ':' + engine))) {
      store.add('result', job.project, { job: job.id, test: test.id, name: test.name, engine, attempt: 1,
        status: 'cancelled', error: reason, duration: 0, artifacts: [] });
    }
  }
  const finish = (job, status, error, completion = () => ({})) => store.transaction(() => {
    if (status !== 'completed') closeCases(job, error || 'Run cancelled');
    store.update('job', job.id, { ...completion(), status, error, ended: new Date().toISOString() });
    store.event(job.id, 'job-end', { status, error });
  });
  for (const job of store.all('job')) {
    if (job.status === 'running') {
      const materialized = job.outcome || job.draft;
      finish(job, materialized ? 'completed' : 'failed', materialized ? undefined : 'Worker interrupted during execution');
    }
    if (job.status === 'queued' && job.kind === 'recording') finish(job, 'cancelled', 'Start a new recording after restart');
  }
  async function execute(job, signal) {
    const budget = playground && AbortSignal.timeout(demoLimits.deadlineMs);
    if (budget) signal = AbortSignal.any([signal, budget]);
    const policy = playground && { ...playground, variant: job.variant };
    const event = (type, data) => store.event(job.id, type, data);
    try {
      if (policy && (job.url !== policy.origin + '/' || !['discovery','api','visual','accessibility','run'].includes(job.kind) ||
        job.cases?.some(entry => entry.engine !== 'chromium') || job.options?.engine && job.options.engine !== 'chromium')) {
        throw new Error('Job outside the playground fixture policy');
      }
      if (job.kind === 'discovery') {
        await discover(job, signal, event, page => store.add('page', job.project, { ...page, job: job.id, environment: job.environment }), policy);
      } else if (job.kind === 'api') {
        await executeApi(job, signal, outcome => store.transaction(() => {
          store.add('api-result', job.project, { ...outcome, job: job.id, collection: job.collection });
          event('request-complete', { status: outcome.status, duration: outcome.duration, httpStatus: outcome.httpStatus });
        }), policy);
      } else if (job.kind === 'visual' || job.kind === 'accessibility') {
        const started = Date.now();
        const outcome = job.kind === 'visual' ? await stageEvidence(directory, 'quality', job.id, working =>
          visualComparison(job, directory, working, signal, policy)) : await scanAccessibility(job, signal, policy);
        if (!signal.aborted) {
          finish(job, 'completed', undefined, () => {
            event('scan-complete', { status: outcome.status });
            return { outcome: { ...outcome, duration: Date.now() - started } };
          });
          return;
        }
      } else if (job.kind === 'recording') {
        const steps = await recordSession(job, signal, data => event('step-recorded', data));
        if (steps.length) {
          finish(job, 'completed', undefined, () => ({
            draft: store.add('test', job.project, { name: job.options.name, origin: 'observed', steps, approved: false }).id
          }));
          return;
        }
      } else {
        const pending = job.cases.slice();
        await Promise.all(Array.from({ length: Math.min(job.options.parallel, pending.length) }, async () => {
          while (pending.length && !signal.aborted) {
            const { test, engine } = pending.shift();
            for (let attempt = 1; attempt <= (job.options.retries || 0) + 1; attempt++) {
              if (signal.aborted) break;
              const result = store.transaction(() => {
                const entry = store.add('result', job.project, { job: job.id, test: test.id, name: test.name, engine, attempt, status: 'running',
                  scope: comparisonScope(job, test, engine), revision: revision(test) });
                event('case-start', { result: entry.id, name: test.name, engine, attempt });
                return entry;
              });
              const outcome = await stageEvidence(directory, 'artifacts', result.id, working => runCase(job, test, engine, working, signal,
                (type, details) => event(type, { result: result.id, ...details }), policy)).catch(() =>
                ({ status: 'failed', error: 'Worker could not record the result', category: 'execution', artifacts: [], duration: 0 }));
              store.transaction(() => {
                store.update('result', result.id, { ...outcome, signature: outcome.status === 'failed' ? failureSignature(outcome) : undefined,
                  steps: test.steps.map(({ value, ...step }) => step) });
                event('case-end', { result: result.id, status: outcome.status, category: outcome.category });
              });
              if (outcome.status !== 'failed') break;
            }
          }
          return;
        }));
      }
      if (budget?.aborted) finish(job, 'failed', 'Playground job exceeded its time limit');
      else finish(job, signal.aborted && signal.reason !== recordFinished ? 'cancelled' : 'completed');
    } catch {
      if (budget?.aborted) finish(job, 'failed', 'Playground job exceeded its time limit');
      else finish(job, signal.aborted ? 'cancelled' : 'failed', signal.aborted ? undefined : 'Browser worker failed. Ensure the required browsers are installed.');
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
