import Fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { createApp } from './server.mjs';
import { fixture } from '../fixture/site.mjs';

const sessionCookie = 'testforge_playground';
const assets = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/app.css', 'app.css', 'text/css; charset=utf-8'],
  ['/dashboard.js', 'dashboard.js', 'text/javascript; charset=utf-8']
];
const localHost = host => host === '127.0.0.1' || host === 'localhost';
const usage = (limit, windowMs = 60000) => {
  let end = 0;
  let count = 0;
  return () => {
    if (Date.now() >= end) { end = Date.now() + windowMs; count = 0; }
    return ++count <= limit;
  };
};

export async function restrictedBrowser() {
  if (process.platform !== 'linux') throw new Error('The public playground requires its Linux container');
  const executablePath = '/usr/local/bin/testforge-browser-lock';
  await promisify(execFile)(executablePath, ['--self-test'], { timeout: 3000 });
  const options = {
    executablePath, timeout: 10000,
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp', LANG: 'C.UTF-8', TESTFORGE_REAL_CHROMIUM: chromium.executablePath() },
    args: ['--disable-quic', '--disable-background-networking']
  };
  const browser = await chromium.launch(options);
  try {
    const page = await browser.newPage();
    await page.goto('about:blank');
    await page.close();
  } finally { await browser.close(); }
  return options;
}

// Production calls restrictedBrowser before listening. Injection of browser options is for local tests.
export async function createPlayground({
  publicUrl, browserLaunch, sessionMs = 15 * 60000, maximumSessions = 2, requestsPerMinute = 240, startsPerMinute = 6
}) {
  const address = new URL(publicUrl);
  if (!(address.protocol === 'https:' || address.protocol === 'http:' && localHost(address.hostname)) ||
      address.username || address.password || address.pathname !== '/' || address.search || address.hash) {
    throw new Error('Set PLAYGROUND_PUBLIC_URL to the exact HTTPS origin');
  }
  if (!Number.isInteger(maximumSessions) || maximumSessions < 1 || maximumSessions > 4) throw new Error('Use 1–4 playground sessions');
  browserLaunch ||= await restrictedBrowser();
  const app = Fastify({ logger: false, bodyLimit: 16 * 1024, requestTimeout: 12000, connectionTimeout: 12000, forceCloseConnections: true });
  const site = fixture({ playground: true, visualColor: req => req.headers['x-testforge-variant'] === 'changed' ? 'orange' : 'navy' });
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');
  const origin = 'http://127.0.0.1:' + site.address().port;
  const base = await mkdtemp(join(tmpdir(), 'testforge-playground-'));
  const sessions = new Map();
  const global = usage(1000);
  const admission = usage(startsPerMinute);
  let inFlight = 0;
  function identifier(request) {
    const value = (request.headers.cookie || '').split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith(sessionCookie + '='));
    const id = value?.slice(sessionCookie.length + 1);
    return /^[A-Za-z0-9_-]{43}$/.test(id || '') ? id : undefined;
  }
  const current = request => {
    const entry = sessions.get(identifier(request));
    return entry && !entry.closing && entry.expires > Date.now() ? entry : undefined;
  };
  async function close(entry) {
    if (entry.closing) return entry.closing;
    entry.closing = (async () => {
      await entry.ready;
      if (entry.app) {
        await entry.app.close();
        await rm(entry.directory, { recursive: true, force: true, maxRetries: 3 });
      }
      sessions.delete(entry.id);
    })();
    return entry.closing;
  }
  const reaper = setInterval(() => {
    for (const entry of sessions.values()) if (entry.expires <= Date.now()) void close(entry).catch(() => {});
  }, Math.max(25, Math.min(5000, sessionMs / 2)));
  reaper.unref();
  app.addHook('onClose', async () => {
    clearInterval(reaper);
    await Promise.all([...sessions.values()].map(close));
    site.closeAllConnections();
    await new Promise(resolve => site.close(resolve));
    await rm(base, { recursive: true, force: true });
  });
  app.addHook('onRequest', async (request, reply) => {
    if (request.url === '/healthz' && request.method === 'GET') return;
    reply.header('Cache-Control', 'no-store')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const headerOrigin = request.headers.origin;
    const sameSite = request.headers['sec-fetch-site'];
    if (request.headers.host !== address.host || (headerOrigin && headerOrigin !== address.origin) ||
      (request.url.startsWith('/api/') && sameSite && !['same-origin', 'none'].includes(sameSite)) ||
      (!['GET', 'HEAD'].includes(request.method) && headerOrigin !== address.origin)) {
      return reply.code(403).send({ error: 'Playground requests must come from the configured origin' });
    }
    if (request.url.length > 1024 || !global()) return reply.code(429).send({ error: 'Playground request limit reached' });
  });
  app.get('/healthz', () => ({ status: 'ready' }));
  for (const [route, file, type] of assets) {
    app.get(route, (request, reply) => reply.type(type).send(createReadStream(fileURLToPath(new URL('../public/' + file, import.meta.url)))));
  }
  app.get('/api/playground', request => {
    const entry = current(request);
    return { active: Boolean(entry), variant: entry?.policy.variant, expires: entry?.expires };
  });
  app.post('/api/playground/session', async (request, reply) => {
    if (current(request)) return { active: true };
    if (sessions.size >= maximumSessions || !admission()) {
      return reply.code(429).send({ error: 'All playground slots are busy. Please try again shortly.' });
    }
    const id = randomBytes(32).toString('base64url');
    const entry = { id, expires: Date.now() + sessionMs, directory: join(base, id), admit: usage(requestsPerMinute),
      requests: 0, policy: { origin, browserLaunch, variant: 'baseline' } };
    sessions.set(id, entry);
    entry.ready = createApp({ directory: entry.directory, port: 3470, playground: entry.policy })
      .then(sessionApp => { entry.app = sessionApp; })
      .catch(async () => {
        await rm(entry.directory, { recursive: true, force: true }).catch(() => {});
        sessions.delete(id);
      });
    await entry.ready;
    if (!entry.app) return reply.code(503).send({ error: 'Playground workspace unavailable' });
    const flags = address.protocol === 'https:' ? '; Secure' : '';
    reply.header('Set-Cookie', `${sessionCookie}=${id}; Max-Age=${Math.ceil(sessionMs / 1000)}; Path=/; SameSite=Strict; HttpOnly${flags}`);
    return { active: true, expires: entry.expires };
  });
  app.post('/api/playground/variant', (request, reply) => {
    const entry = current(request);
    if (!entry) return reply.code(401).send({ error: 'Start a playground session' });
    if (!entry.admit()) return reply.code(429).send({ error: 'Session request limit reached' });
    if (!['baseline', 'changed'].includes(request.body?.variant)) return reply.code(400).send({ error: 'Choose a known fixture variant' });
    entry.policy.variant = request.body.variant;
    return { variant: entry.policy.variant };
  });
  app.all('/api/*', async (request, reply) => {
    const entry = current(request);
    if (!entry?.app) return reply.code(401).send({ error: 'Start a playground session' });
    if (!entry.admit() || entry.requests >= 300 || inFlight >= 16) return reply.code(429).send({ error: 'Session request limit reached' });
    entry.requests++;
    inFlight++;
    try {
      // Never forward cookies, origin, auth, forwarded IP, or arbitrary headers into the visitor app.
      const response = await entry.app.inject({
        method: request.method, url: request.url, payload: request.body, headers: { host: '127.0.0.1:3470' }
      });
      for (const key of ['content-type', 'content-disposition']) if (response.headers[key]) reply.header(key, response.headers[key]);
      return reply.code(response.statusCode).send(response.rawPayload);
    } finally { inFlight--; }
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // HTTP is valid only for direct loopback development. Managed deployments must terminate HTTPS.
  const publicUrl = process.env.PLAYGROUND_PUBLIC_URL;
  const address = new URL(publicUrl);
  const max = Number(process.env.PLAYGROUND_MAX_SESSIONS || 2);
  const app = await createPlayground({ publicUrl, maximumSessions: max });
  await app.listen({ host: localHost(address.hostname) ? '127.0.0.1' : '0.0.0.0', port: Number(process.env.PORT || address.port || 8080) });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void app.close(); });
}
