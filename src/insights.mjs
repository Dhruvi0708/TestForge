import { createHash } from 'node:crypto';

const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const revision = test => hash(test.steps);
export const comparisonScope = (job, test, engine) => hash([
  test.id, revision(test), job.environment, job.url, engine, job.options.allowActions, job.options.timeout
]);

export function failureSignature(result) {
  return hash([result.category, result.error, result.failedStep?.type, result.failedStep?.path]).slice(0, 16);
}

export function historyInsights(results) {
  const groups = new Map();
  const failures = new Map();
  for (const result of results) {
    if (!result.scope || !['passed', 'failed'].includes(result.status)) continue;
    const history = groups.get(result.scope) || [];
    history.push(result);
    groups.set(result.scope, history);
    if (result.signature) {
      const matches = failures.get(result.signature) || [];
      matches.push(result);
      failures.set(result.signature, matches);
    }
  }
  const trends = [...groups.values()].map(history => {
    const first = history[0];
    const passed = history.filter(result => result.status === 'passed').length;
    const failed = history.length - passed;
    const runs = new Set(history.map(result => result.job)).size;
    return {
      name: first.name, engine: first.engine, passed, failed, runs,
      inconsistent: passed > 0 && failed > 0,
      regression: first.status === 'failed' && history.slice(1).some(result => result.status === 'passed'),
      recent: history.slice(0, 20).map(({ id, job, status, created }) => ({ id, job, status, created }))
    };
  }).filter(item => item.runs > 1 || item.inconsistent);
  return {
    trends, recurring: [...failures.entries()].filter(([, rows]) => rows.length > 1).map(([signature, rows]) => ({
      signature, category: rows[0].category, error: rows[0].error, count: rows.length, first: rows.at(-1).created, latest: rows[0].created,
      cases: rows.slice(0, 20).map(({ id, job, name, engine, created }) => ({ id, job, name, engine, created }))
    }))
  };
}

export function investigate(result, events) {
  const step = result.failedStep;
  const observations = [
    `${result.engine} ended with ${result.status} after ${result.duration || 0} ms.`,
    ...(step ? [`The last started step was ${step.index + 1} (${step.type}).`] : []),
    ...(result.error ? [result.error] : []),
    ...['console', 'network'].flatMap(type => {
      const count = events.filter(event => event.type === type).length;
      return count ? [`${count} ${type} events were recorded.`] : [];
    })
  ];
  const hypotheses = {
    timeout: ['The page or expected UI state may have taken longer than the case budget. Inspect the elapsed time between recorded steps.'],
    assertion: ['The rendered state may differ from the assertion, or the locator may no longer identify the intended element. Compare the last step with the screenshot.'],
    network: ['The page or a dependency may be unavailable. Check the recorded HTTP statuses and the failing route.'],
    console: ['A page script or dependency may have failed. Reproduce on the same page and inspect the local browser console.'],
    execution: ['An interaction or browser operation may have been interrupted. Check the last recorded step and compare against a passing run.']
  }[result.category] || [];
  return { observations, hypotheses, source: 'local-rules' };
}
