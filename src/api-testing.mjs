import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { z } from 'zod';
import { localUrl, name } from './model.mjs';
import { allowedCollection, fixtureRequest } from './playground-policy.mjs';

const variable = /^[A-Z][A-Z0-9_]{0,63}$/;
const reference = /\{\{([A-Z][A-Z0-9_]{0,63})\}\}/g;
const sensitive = /authorization|cookie|password|passwd|secret|token|api[-_]?key|credential/i;
const forbiddenHeaders = /^(host|connection|content-length|transfer-encoding|accept-encoding|expect|upgrade|proxy-.*)$/i;
const types = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const containsReference = value => typeof value === 'string' && /^(?:Bearer |Basic )?\{\{[A-Z][A-Z0-9_]{0,63}\}\}$/.test(value);

function supportedSchema(schema, depth = 0) {
  if (!isObject(schema) || depth > 8 || !types.includes(schema.type)) return false;
  const keys = Object.keys(schema);
  const include = (allowed) => keys.every(key => ['type', ...allowed].includes(key));
  if (schema.type === 'object') {
    return include(['properties', 'required', 'additionalProperties']) &&
      (schema.properties === undefined || (isObject(schema.properties) && Object.values(schema.properties).every(child => supportedSchema(child, depth + 1)))) &&
      (schema.required === undefined || (Array.isArray(schema.required) && schema.required.every(key => typeof key === 'string'))) &&
      (schema.additionalProperties === undefined || typeof schema.additionalProperties === 'boolean');
  }
  if (schema.type === 'array') return include(['items']) && (schema.items === undefined || supportedSchema(schema.items, depth + 1));
  return include([]);
}

function matches(schema, value) {
  switch (schema.type) {
    case 'object': {
      const properties = schema.properties || {};
      return isObject(value) && (schema.required || []).every(key => Object.hasOwn(value, key)) &&
        Object.entries(value).every(([key, child]) => Object.hasOwn(properties, key)
          ? matches(properties[key], child) : schema.additionalProperties !== false);
    }
    case 'array': return Array.isArray(value) && (!schema.items || value.every(entry => matches(schema.items, entry)));
    case 'null': return value === null;
    case 'integer': return Number.isInteger(value);
    default: return typeof value === schema.type;
  }
}

function safeBody(value, depth = 0) {
  if (depth > 16) return false;
  if (Array.isArray(value)) return value.every(item => safeBody(item, depth + 1));
  if (!isObject(value)) return true;
  return Object.entries(value).every(([key, item]) => sensitive.test(key) ? containsReference(item) : safeBody(item, depth + 1));
}

const entries = z.record(z.string().min(1).max(100), z.string().max(2048)).refine(values => Object.keys(values).length <= 30);
const requestInput = z.object({
  name, method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  path: z.string().max(1024).refine(path => /^\/(?![/\\])[^?#\\]*$/.test(path) && !/[\u0000-\u0020]/.test(path)),
  headers: entries.default({}).refine(values => Object.entries(values).every(([key, value]) =>
    /^[!#$%&'*+.^_`|~\w-]+$/.test(key) && !forbiddenHeaders.test(key) && (!sensitive.test(key) || containsReference(value)))),
  query: entries.default({}).refine(values => Object.entries(values).every(([key, value]) => !sensitive.test(key) || containsReference(value))),
  body: z.unknown().optional().refine(safeBody),
  expect: z.object({
    status: z.number().int().min(100).max(599).default(200),
    maxMs: z.number().int().min(1).max(15000).optional(),
    schema: z.unknown().optional().refine(value => value === undefined || supportedSchema(value))
  }).default({ status: 200 })
}).refine(input => input.method !== 'GET' || input.body === undefined, { path: ['body'] });

export const collectionInput = z.object({ name, requests: z.array(requestInput).min(1).max(15) });
export const apiVariables = z.record(z.string().regex(variable), z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('value'), value: z.string().max(2048) }),
  z.object({ kind: z.literal('secret'), value: z.string().regex(/^TESTFORGE_SECRET_[A-Z0-9_]{1,60}$/) })
])).refine(values => Object.entries(values).length <= 40 &&
  Object.entries(values).every(([key, entry]) => !sensitive.test(key) || entry.kind === 'secret'));

function resolveValues(values) {
  const expand = value => value.replace(reference, (match, key) => {
    const entry = Object.hasOwn(values, key) && values[key];
    const resolved = entry?.kind === 'secret' ? process.env[entry.value] : entry?.value;
    if (resolved === undefined || resolved.length > 4096) throw new Error('Missing or invalid environment variable');
    return resolved;
  });
  return { expand, json(value) {
    if (Array.isArray(value)) return value.map(item => this.json(item));
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.json(item)]));
    return typeof value === 'string' ? expand(value) : value;
  } };
}

function send(url, method, headers, body, signal) {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http)(url, { method, headers, signal, agent: false }, response => {
      const status = response.statusCode;
      if (status >= 300 && status < 400 && status !== 304) {
        response.destroy();
        resolve({ status, redirected: true });
        return;
      }
      let size = 0;
      const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 1024 * 1024) response.destroy(new Error('Response limit exceeded'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve({ status, size, body: Buffer.concat(chunks) }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

export async function executeApi(job, signal, save, policy) {
  const base = localUrl(job.url);
  if (policy) allowedCollection({ requests: job.requests }, policy.origin);
  const variables = resolveValues(job.variables);
  for (const input of job.requests) {
    if (signal.aborted) break;
    const result = { name: input.name, method: input.method, checks: [], status: 'failed' };
    const started = performance.now();
    const timeout = AbortSignal.timeout(10000);
    try {
      const url = new URL(input.path, base);
      if (url.origin !== base.origin || url.username || url.password) throw new Error('Origin mismatch');
      if (input.method !== 'GET' && !job.options.allowWrites) throw new Error('Write permission required');
      for (const [key, value] of Object.entries(input.query)) url.searchParams.append(key, variables.expand(value));
      if (policy) fixtureRequest(policy.origin, url.href, input.method);
      const headers = Object.fromEntries(Object.entries(input.headers).map(([key, value]) => [key.toLowerCase(), variables.expand(value)]));
      let body;
      if (input.body !== undefined) {
        body = JSON.stringify(variables.json(input.body));
        if (Buffer.byteLength(body) > 64 * 1024) throw new Error('Request body limit exceeded');
        headers['content-length'] = String(Buffer.byteLength(body));
        headers['content-type'] ||= 'application/json';
      }
      const response = await send(url, input.method, headers, body, AbortSignal.any([signal, timeout]));
      result.duration = Math.round(performance.now() - started);
      result.httpStatus = response.status;
      result.bytes = response.size;
      result.checks.push({ name: 'Status ' + input.expect.status, passed: response.status === input.expect.status });
      if (response.redirected) result.checks.push({ name: 'Redirect blocked', passed: false });
      if (input.expect.maxMs !== undefined) result.checks.push({ name: 'Response within ' + input.expect.maxMs + ' ms', passed: result.duration <= input.expect.maxMs });
      if (input.expect.schema !== undefined) {
        let passed = false;
        try { passed = matches(input.expect.schema, JSON.parse(response.body.toString('utf8'))); } catch { /* Invalid or absent JSON */ }
        result.checks.push({ name: 'JSON response schema', passed });
      }
      if (result.checks.every(check => check.passed)) result.status = 'passed';
    } catch {
      result.duration = Math.round(performance.now() - started);
      result.status = signal.aborted ? 'cancelled' : 'failed';
      result.error = timeout.aborted ? 'Request timed out' : signal.aborted ? 'Run cancelled' : 'Request failed. Check the local target and variable configuration.';
    }
    save(result);
  }
}
