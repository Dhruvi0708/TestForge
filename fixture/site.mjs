import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const template = (title, content) => `<!doctype html><html lang="en">
<meta charset="utf-8"><title>${title} · TestForge fixture</title>
<nav aria-label="Fixture navigation"><a href="/">Home</a> · <a href="/login">Login</a> ·
<a href="/signup">Signup</a> · <a href="/dashboard">Dashboard</a> · <a href="/missing-help">Help</a></nav>
<main><h1>${title}</h1>${content}</main></html>`;
const pages = {
  '/': template('TestForge fixture', '<p>Sample store for functional browser testing.</p><a href="/products">Browse products</a>'),
  '/products': template('Products', '<p data-testid="product-list">Three products in stock.</p><a href="/signup"><img src="/fixture-image.svg" alt="Signup shortcut"></a>'),
  '/login': template('Login', '<form action="/api/login" method="post"><label>Email <input required name="email" type="email"></label><label>Password <input required name="password" type="password"></label><button>Sign in</button></form><p>Demo account: demo@example.test / fixture-only</p><a href="/signup">Use signup</a>'),
  '/signup': template('Signup', '<form action="/api/signup" method="post"><label>Display name <input required name="name"></label><label>Email <input required name="email" type="email"></label><label>Age <input required name="age" type="number" min="18" max="120"></label><button>Create account</button></form>'),
  '/dashboard': template('Dashboard', '<p data-testid="summary">Loading summary…</p><script src="/fixture.js"></script>')
};

export function fixture({ visualColor = () => 'navy', buttonName = () => 'Save changes now', playground = false } = {}) {
  return createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (playground && pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(template('Playground fixture',
        '<p>A sample store with intentional defects.</p><a href="/products">Browse products</a> · <a href="/quality-example">Visual and accessibility fixture</a>'));
      return;
    }
    if (pathname === '/api/redirect') {
      response.writeHead(302, { Location: '/api/health' }).end();
      return;
    }
    if (pathname === '/quality-example') {
      const content = `<div style="width:420px;height:240px;background:${visualColor(request)}"></div><img src="/fixture-image.svg"><button>${buttonName()}</button>`;
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(template('Quality example', content));
      return;
    }
    if (pathname === '/fixture-image.svg') {
      response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="19"/></svg>');
      return;
    }
    if (pathname === '/api/health') {
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 65536) { response.writeHead(413).end(); return; }
      }
      let input = null;
      try { if (body) input = JSON.parse(body); } catch { response.writeHead(400).end(); return; }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        ok: true, method: request.method, query: new URL(request.url, 'http://127.0.0.1').searchParams.get('mode'),
        token: request.headers.authorization || null, input
      }));
      return;
    }
    if (request.method === 'POST' && ['/api/login','/api/signup'].includes(pathname)) {
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 4096) { response.writeHead(413).end(); return; }
      }
      const fields = new URLSearchParams(body);
      const success = pathname === '/api/login' ?
        fields.get('email') === 'demo@example.test' && fields.get('password') === 'fixture-only' :
        Boolean(fields.get('name') && fields.get('email')?.includes('@') && Number(fields.get('age')) >= 18 && Number(fields.get('age')) <= 120);
      response.writeHead(success ? 200 : 422, { 'Content-Type': 'text/html' }).end(
        success ? template('Success', '<p data-testid="success">Form submitted.</p>') : template('Validation failed', '<p>Check your form values.</p>')
      );
      return;
    }
    if (pathname === '/fixture.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(
        "console.error('Fixture summary failed'); fetch('/api/summary').then(response => { if (!response.ok) document.querySelector('[data-testid=summary]').textContent = 'Summary unavailable'; });"
      );
    } else if (pathname === '/api/summary') {
      response.writeHead(503, { 'Content-Type': 'application/json' }).end('{"error":"fixture service unavailable"}');
    } else if (pathname === '/slow') {
      const timer = setTimeout(() => response.writeHead(200, { 'Content-Type': 'text/html' }).end(pages['/']), 4500);
      response.on('close', () => clearTimeout(timer));
    } else {
      response.writeHead(Object.hasOwn(pages, pathname) ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(Object.hasOwn(pages, pathname) ? pages[pathname] : template('Page missing', '<p>The fixture intentionally returns 404 here.</p>'));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.FIXTURE_PORT || 3471);
  fixture().listen(port, '127.0.0.1', () => console.log(`Fixture running at http://127.0.0.1:${port}`));
}
