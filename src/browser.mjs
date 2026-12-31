import * as playwright from 'playwright';
import { expect } from '@playwright/test';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { classify, localUrl, routePath } from './model.mjs';
import { sanitizeTrace } from './trace.mjs';
import { attachRecorder, recordFinished } from './recorder.mjs';
import { fixtureResponse } from './playground-policy.mjs';

const actionTypes = new Set(['click', 'fill', 'select']);
export const usesActions = test => test.steps.some(step => actionTypes.has(step.type));
const blockedNavigation = status => status >= 300 && status < 400;
const launch = (engine, options, policy) => playwright[engine].launch({
  ...options, ...(policy?.browserLaunch || {})
});

function scopedUrl(input, base) {
  const url = new URL(input, base);
  if (url.origin !== base.origin || url.username || url.password) throw new Error('Navigation outside the environment origin');
  return url;
}

async function openPage(browser, base, options) {
  const context = await browser.newContext({
    serviceWorkers: 'block', acceptDownloads: false,
    viewport: options.viewport,
    recordVideo: options.video ? { dir: join(options.directory, 'video-tmp'), size: { width: 960, height: 540 } } : undefined
  });
  const pending = new Set();
  const issues = { console: [], network: [] };
  const log = (kind, event) => {
    if (issues[kind].length < 40) {
      issues[kind].push(event);
      options.event(kind, event);
    }
  };
  try {
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
      const request = route.request();
      if (pending.size >= (options.policy ? 8 : 80)) {
        await route.abort().catch(() => {});
        return;
      }
      pending.add(request);
      try {
        scopedUrl(request.url(), base);
        if (options.policy) {
          await route.fulfill(await fixtureResponse(options.policy, request.url(), request.method()));
          return;
        }
        if (!['GET', 'HEAD'].includes(request.method()) && !options.allowActions) throw new Error('Write requests disabled');
        const response = await route.fetch({ maxRedirects: 0, timeout: 5000 });
        try {
          if (blockedNavigation(response.status()) && response.status() !== 304) {
            log('network', { resource: request.resourceType(), status: response.status(), reason: 'Redirect blocked' });
            await route.fulfill({ status: 409, body: 'TestForge blocked a redirect' });
          } else {
            await route.fulfill({ response });
          }
        } finally {
          await response.dispose();
        }
      } catch {
        await route.abort().catch(() => {});
      } finally {
        pending.delete(request);
      }
    });
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    page.on('console', message => {
      if (message.type() === 'error') log('console', { type: 'console.error' });
    });
    page.on('pageerror', error => log('console', {
      type: ['TypeError','ReferenceError','SyntaxError','RangeError'].includes(error.name) ? error.name : 'Uncaught error'
    }));
    page.on('requestfailed', request => log('network', { resource: request.resourceType(), reason: 'Request failed or blocked' }));
    page.on('response', response => {
      if (response.status() >= 400) log('network', { resource: response.request().resourceType(), status: response.status() });
    });
    return { page, context, issues };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}

export async function withReadPage(job, signal, visit, policy) {
  signal.throwIfAborted();
  const base = localUrl(job.url);
  const browser = await launch(job.options.engine, { timeout: 10000 }, policy);
  const stop = () => { void browser.close().catch(() => {}); };
  const budget = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  budget.addEventListener('abort', stop, { once: true });
  try {
    budget.throwIfAborted();
    const { page } = await openPage(browser, base, { event: () => {}, viewport: job.options.viewport, policy });
    const response = await page.goto(scopedUrl(job.options.path, base).href, { waitUntil: 'load', timeout: 7000 });
    if (!response?.ok()) throw new Error('Scan requires a successful local page response');
    const result = await visit(page);
    budget.throwIfAborted();
    return result;
  } finally {
    budget.removeEventListener('abort', stop);
    await browser.close().catch(() => {});
  }
}

export async function recordSession(job, signal, publish) {
  signal.throwIfAborted();
  const base = localUrl(job.url);
  const browser = await playwright.chromium.launch({ headless: false, timeout: 10000 });
  try {
    signal.throwIfAborted();
    const { page } = await openPage(browser, base, { event: () => {}, allowActions: true });
    const snapshot = await attachRecorder(page, base, publish);
    const response = await page.goto(scopedUrl(job.options.path, base).href, { timeout: 7000, waitUntil: 'load' });
    if (!response?.ok()) throw new Error('Recorder requires a successful local page response');
    if (!signal.aborted && !page.isClosed()) {
      await new Promise(resolve => {
        const done = () => {
          clearTimeout(timer);
          page.off('close', done);
          signal.removeEventListener('abort', done);
          resolve();
        };
        const timer = setTimeout(done, 120000);
        page.once('close', done);
        signal.addEventListener('abort', done, { once: true });
      });
    }
    return !signal.aborted || signal.reason === recordFinished ? snapshot() : [];
  } finally {
    await browser.close().catch(() => {});
  }
}

function locate(page, target) {
  switch (target.by) {
    case 'role': return page.getByRole(target.role, { name: target.value, exact: true });
    case 'label': return page.getByLabel(target.value, { exact: true });
    case 'testId': return page.getByTestId(target.value);
    case 'id': return page.locator(`[id=${JSON.stringify(target.value)}]`);
  }
}

async function inspectPage(page, base) {
  const candidates = page.locator('a[href],button,input:not([type=hidden]),textarea,select,[role=button],form');
  const elements = await candidates.evaluateAll(nodes =>
    nodes.slice(0, 200).map(node => {
      const tag = node.localName;
      const inputType = node.getAttribute('type') || (tag === 'input' ? 'text' : '');
      const referenced = (node.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
        .map(id => node.ownerDocument.getElementById(id)?.textContent || '').join(' ').trim();
      const label = referenced || node.getAttribute('aria-label') || Array.from(node.labels || [], item => item.textContent).join(' ');
      const role = node.getAttribute('role') || ({ a: 'link', button: 'button', select: 'combobox', textarea: 'textbox' })[tag];
      const value = (label || node.textContent || '').replace(/\s+/g, ' ').trim();
      const testId = node.getAttribute('data-testid');
      const target = testId ? { by: 'testId', value: testId } : label && ['input','textarea','select'].includes(tag) ?
        { by: 'label', value: value } : node.id ? { by: 'id', value: node.id } :
        role && ['link','button','textbox','checkbox','combobox'].includes(role) && value ? { by: 'role', role, value } : null;
      return {
        tag, inputType, required: node.hasAttribute('required'), minimum: node.getAttribute('min'),
        visible: Boolean(node.getClientRects().length && getComputedStyle(node).visibility === 'visible'),
        target: target?.value?.trim().length && target.value.length <= 100 ? target : null,
        href: tag === 'a' ? node.getAttribute('href') : null
      };
    })
  );
  const links = new Map();
  let fallbackBudget = 20;
  for (const [index, element] of elements.entries()) {
    if (element.target && await locate(page, element.target).count() !== 1) element.target = null;
    if (!element.target && element.visible && element.tag !== 'form' && fallbackBudget > 0) {
      fallbackBudget--;
      const snapshot = await candidates.nth(index).ariaSnapshot({ timeout: 300 }).catch(() => '');
      const match = /^- (link|button|textbox|checkbox|combobox) ("(?:[^"\\]|\\.)*")/.exec(snapshot);
      if (match) {
        try {
          const value = JSON.parse(match[2]);
          const target = { by: 'role', role: match[1], value };
          if (value.length <= 100 && await locate(page, target).count() === 1) element.target = target;
        } catch { /* Unsupported snapshot name */ }
      }
    }
    if (!element.href) continue;
    try {
      const url = scopedUrl(element.href, new URL(page.url(), base));
      if (!url.search && !element.href.startsWith('#')) {
        const path = routePath(url);
        if (!links.has(path) || !links.get(path).target) links.set(path, { path, target: element.visible ? element.target : null });
      }
    } catch { continue; }
  }
  return { elements: elements.map(({ href, ...element }) => element), links: [...links.values()] };
}

async function suggestLocator(page, base, step) {
  if (!step.target || await locate(page, step.target).count() !== 0) return;
  const words = value => new Set(value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const original = words(step.target.value);
  const { elements } = await inspectPage(page, base);
  const allowed = elements.filter(element => element.target && element.visible &&
    (step.target.by !== 'role' || (element.target.by === 'role' && element.target.role === step.target.role)) &&
    (step.type !== 'fill' || (['input','textarea'].includes(element.tag) && element.inputType !== 'password')) &&
    (step.type !== 'select' || element.tag === 'select'));
  const scored = allowed.map(({ target }) => {
    const other = words(target.value);
    const common = [...original].filter(word => other.has(word)).length;
    return { target, score: common / new Set([...original, ...other]).size };
  }).filter(item => item.score >= 2 / 3).sort((a, b) => b.score - a.score);
  const [best, second] = scored;
  if (best && (!second || best.score > second.score) && await locate(page, best.target).isVisible()) return best.target;
}

export async function discover(job, signal, event, savePage, policy) {
  signal.throwIfAborted();
  const base = localUrl(job.url);
  const browser = await launch('chromium', { timeout: 10000 }, policy);
  const abort = () => { void browser.close().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const pending = [{ path: routePath(base), depth: 0 }];
    const seen = new Set([routePath(base)]);
    while (pending.length && !signal.aborted) {
      const { path, depth } = pending.shift();
      const { page, context, issues } = await openPage(browser, base, {
        event: (type, details) => event(type, { path, ...details }), policy
      });
      try {
        let status = 0;
        let info = { elements: [], links: [] };
        try {
          const response = await page.goto(scopedUrl(path, base).href, { timeout: 7000, waitUntil: 'load' });
          status = response?.status() || 0;
          if (status && status < 400) info = await inspectPage(page, base);
        } catch { if (!signal.aborted) event('navigation-error', { path }); }
        if (signal.aborted) break;
        savePage({ path, status, depth, ...info, issues });
        event('page', { path, status, elements: info.elements.length });
        if (depth < job.options.depth) {
          for (const link of info.links) {
            if (seen.size >= job.options.limit) break;
            if (seen.has(link.path)) continue;
            seen.add(link.path);
            pending.push({ path: link.path, depth: depth + 1 });
          }
        }
      } finally {
        await context.close().catch(() => {});
      }
    }
  } finally {
    signal.removeEventListener('abort', abort);
    await browser.close().catch(() => {});
  }
}

export async function executeSteps(page, issues, base, test, event) {
  for (const [index, step] of test.steps.entries()) {
    event('step-start', { index, action: step.type, path: step.path });
    const target = step.target && locate(page, step.target);
    switch (step.type) {
      case 'navigate':
      case 'availability': {
        const response = await page.goto(scopedUrl(step.path, base).href, { waitUntil: 'load' });
        if (!response?.ok()) throw new Error(`HTTP ${response?.status() || 0} during ${step.type}`);
        break;
      }
      case 'click': await target.click(); break;
      case 'fill': await target.fill(step.value); break;
      case 'select': await target.selectOption(step.value); break;
      case 'wait': await page.waitForTimeout(step.ms); break;
      case 'visible': await expect(target).toBeVisible({ timeout: 4000 }); break;
      case 'text': await expect(target).toContainText(step.value, { timeout: 4000 }); break;
      case 'url': await expect(page).toHaveURL(scopedUrl(step.path, base).href, { timeout: 4000 }); break;
      case 'invalid':
        if (!await target.evaluate((node, reason) => node.validity?.[reason] === true, step.reason))
          throw new Error(`Expected native validity flag: ${step.reason}`);
        break;
      case 'consoleClean':
        await page.waitForTimeout(300);
        if (issues.console.length) throw new Error(`Console errors: ${issues.console.length}`);
        break;
      case 'networkClean':
        await page.waitForTimeout(300);
        if (issues.network.length) throw new Error(`Network errors: ${issues.network.length}`);
        break;
    }
    event('step-pass', { index });
  }
}

export async function runCase(job, test, engine, directory, signal, event, policy) {
  const started = Date.now();
  const result = { duration: 0, artifacts: [], status: 'passed' };
  if (!job.options.allowActions && usesActions(test)) return { ...result, status: 'skipped', error: 'Explicit action permission required' };
  const base = localUrl(job.url);
  let browser, context, page, issues, timer;
  let timedOut = false;
  let hasTimeline = false;
  let activeStep;
  const abort = () => { void browser?.close().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    if (signal.aborted) return { ...result, status: 'cancelled' };
    browser = await launch(engine, { timeout: Math.min(10000, job.options.timeout) }, policy);
    if (signal.aborted) return { ...result, status: 'cancelled' };
    timer = setTimeout(() => { timedOut = true; abort(); }, Math.max(1, job.options.timeout - (Date.now() - started)));
    await mkdir(directory, { recursive: true });
    ({ page, context, issues } = await openPage(browser, base, { ...job.options, directory, event, policy }));
    if (!job.options.allowActions && !policy) {
      await context.tracing.start({ screenshots: false, snapshots: false, sources: false });
      hasTimeline = true;
    }
    await executeSteps(page, issues, base, test, (type, data) => {
      if (type === 'step-start') activeStep = data.index;
      if (type === 'step-pass') activeStep = undefined;
      event(type, data);
    });
  } catch (error) {
    result.status = signal.aborted ? 'cancelled' : 'failed';
    const firstLine = String(error.message).split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '');
    result.category = timedOut ? 'timeout' : classify(firstLine);
    if (activeStep !== undefined) {
      const { type, path } = test.steps[activeStep];
      result.failedStep = { index: activeStep, type, path };
      if (page && !signal.aborted && !timedOut) {
        const target = await suggestLocator(page, base, test.steps[activeStep]).catch(() => undefined);
        if (target) result.locatorSuggestion = { index: activeStep, target };
      }
    }
    result.error = timedOut ? 'Execution timed out' :
      /^(HTTP \d+ during|Expected native validity flag:|Console errors:|Network errors:)/.test(firstLine) ?
        firstLine.slice(0, 180) : `${result.category} failure during browser execution`;
    result.stack = String(error.stack || '').split('\n').filter(line => /at .*browser\.mjs:\d+/.test(line))
      .map(line => line.replace(/.*browser\.mjs:(\d+):(\d+).*/, 'browser.mjs:$1:$2')).slice(0, 5);
    if (result.status === 'failed' && page && !signal.aborted && !job.options.allowActions) {
      await page.screenshot({ path: join(directory, 'failure.png'), mask: [page.locator('input,textarea,[contenteditable]')], timeout: 2000 }).catch(() => {});
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    if (hasTimeline) {
      const rawTrace = join(directory, 'private-trace.zip');
      try {
        await context.tracing.stop(result.status === 'failed' ? { path: rawTrace } : undefined);
        if (result.status === 'failed') await sanitizeTrace(rawTrace, join(directory, 'trace.zip'));
      } catch {
        if (result.status === 'failed') event('artifact-error', { type: 'trace' });
      } finally {
        await rm(rawTrace, { force: true }).catch(() => {});
      }
    }
    await context?.close().catch(() => {});
    if (job.options.video && page?.video()) {
      try {
        await page.video().saveAs(join(directory, 'run.webm'));
      } catch {
        if (!signal.aborted && !timedOut) event('artifact-error', { type: 'video' });
      } finally {
        await rm(join(directory, 'video-tmp'), { force: true, recursive: true }).catch(() => {});
      }
    }
    await browser?.close().catch(() => {});
  }
  if (signal.aborted) result.status = 'cancelled';
  result.duration = Date.now() - started;
  const files = await readdir(directory).catch(() => []);
  for (const file of files.filter(file => ['failure.png', 'trace.zip', 'run.webm'].includes(file))) {
    const info = await stat(join(directory, file)).catch(() => null);
    if (info?.size) result.artifacts.push(file);
  }
  return result;
}
