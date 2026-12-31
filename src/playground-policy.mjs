import { request } from 'node:http';

export const pages = new Set(['/', '/login', '/signup', '/dashboard', '/products', '/missing-help', '/quality-example']);
const apiPaths = new Set(['/api/health', '/api/summary']);
const resources = new Set([...pages, ...apiPaths, '/fixture.js', '/fixture-image.svg']);

export function fixtureRequest(origin, raw, method, allowed = resources) {
  const url = new URL(raw);
  if (url.origin !== origin || !allowed.has(url.pathname) || url.username || url.password || url.hash ||
      !['GET', 'HEAD'].includes(method) || (url.search && (url.pathname !== '/api/health' ||
        [...url.searchParams].length !== 1 || !/^[\w-]{1,40}$/.test(url.searchParams.get('mode') || '')))) {
    throw Object.assign(new Error('Request is outside the playground fixture allowlist'), { statusCode: 403 });
  }
  return url;
}

export function allowedCollection(collection, origin) {
  if (collection.requests.length > 3) throw Object.assign(new Error('Use at most three requests per collection'), { statusCode: 400 });
  for (const item of collection.requests) {
    if (!apiPaths.has(item.path) || item.method !== 'GET' || item.body !== undefined || Object.keys(item.headers).length ||
        Object.keys(item.query).some(key => key !== 'mode')) {
      throw Object.assign(new Error('Use read-only fixture API paths without credentials or headers'), { statusCode: 403 });
    }
    const url = new URL(item.path, origin);
    for (const [key, value] of Object.entries(item.query)) url.searchParams.set(key, value);
    fixtureRequest(origin, url.href, item.method, apiPaths);
  }
  return collection;
}

export function fixtureResponse(policy, raw, method) {
  const url = fixtureRequest(policy.origin, raw, method);
  return new Promise((resolve, reject) => {
    const incoming = request(url, {
      method, agent: false, signal: AbortSignal.timeout(2000),
      headers: { 'X-TestForge-Variant': policy.variant }
    }, response => {
      if (response.statusCode >= 300 && response.statusCode < 400) {
        response.destroy();
        resolve({ status: 409, contentType: 'text/plain', body: 'Fixture redirects are blocked' });
        return;
      }
      let size = 0;
      const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 128 * 1024) response.destroy(new Error('Fixture response too large'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode, contentType: response.headers['content-type'] || 'text/plain',
        body: Buffer.concat(chunks)
      }));
    });
    incoming.on('error', reject);
    incoming.end();
  });
}

const routes = {
  GET: [
    '/api/health', '/api/projects', '/api/projects/:project', '/api/projects/:project/api-studio', '/api/projects/:project/baselines',
    '/api/projects/:project/insights', '/api/jobs/:job/events', '/api/jobs/:job/images/:file', '/api/jobs/:job/quality-report',
    '/api/results/:result/report', '/api/results/:result/artifacts/:file', '/api/results/:result/investigation',
    '/api/tests/:test/export', '/api/suites/:suite/export'
  ],
  POST: [
    '/api/projects/:project/discovery', '/api/projects/:project/generate', '/api/projects/:project/tests',
    '/api/projects/:project/tests/from-instructions', '/api/projects/:project/suites', '/api/projects/:project/runs',
    '/api/projects/:project/collections', '/api/projects/:project/api-runs', '/api/projects/:project/quality/:kind',
    '/api/jobs/:job/baseline', '/api/jobs/:job/cancel', '/api/results/:result/approve-locator'
  ],
  PUT: ['/api/collections/:collection', '/api/suites/:suite'],
  PATCH: ['/api/tests/:test'],
  DELETE: ['/api/tests/:test', '/api/collections/:collection', '/api/suites/:suite']
};

export const demoRoute = (method, route) => routes[method]?.includes(route) === true;
export const demoLimits = Object.freeze({ jobs: 12, tests: 72, suites: 4, collections: 4, cases: 4, steps: 12, deadlineMs: 30000 });
