import { isIP } from 'node:net';
import { z } from 'zod';

export const browsers = ['chromium', 'firefox', 'webkit'];
export const name = z.string().trim().min(1).max(100);
export const id = z.uuid();
const path = z.string().max(2048).refine(value => {
  try {
    return value.startsWith('/') && new URL(value, 'http://testforge.invalid').origin === 'http://testforge.invalid';
  } catch {
    return false;
  }
}, 'Use a same-origin path');
const locator = z.discriminatedUnion('by', [
  z.object({ by: z.literal('role'), role: z.enum(['link', 'button', 'textbox', 'checkbox', 'combobox']), value: name }),
  z.object({ by: z.enum(['testId', 'label', 'id']), value: name })
]);
const target = { target: locator };
export const step = z.discriminatedUnion('type', [
  z.object({ type: z.literal('navigate'), path }),
  z.object({ type: z.enum(['availability', 'url']), path }),
  z.object({ type: z.enum(['visible', 'click']), ...target }),
  z.object({ type: z.enum(['fill', 'select']), ...target, value: z.string().max(1000) }),
  z.object({ type: z.literal('wait'), ms: z.number().int().min(1).max(3000) }),
  z.object({ type: z.literal('text'), ...target, value: name }),
  z.object({ type: z.literal('invalid'), ...target, reason: z.enum(['valueMissing', 'tooShort', 'tooLong', 'typeMismatch', 'rangeUnderflow', 'rangeOverflow']) }),
  z.object({ type: z.enum(['consoleClean', 'networkClean']) })
]);
export const definition = z.object({
  name, origin: z.enum(['observed', 'inferred', 'manual']),
  steps: z.array(step).min(1).max(30)
});
export const discoveryOptions = z.object({
  depth: z.number().int().min(0).max(5).default(2),
  limit: z.number().int().min(1).max(50).default(15)
});
export const runOptions = z.object({
  tests: z.array(id).min(1).max(50),
  browsers: z.array(z.enum(browsers)).min(1).max(3),
  parallel: z.number().int().min(1).max(4).default(2),
  timeout: z.number().int().min(2000).max(60000).default(15000),
  video: z.boolean().default(false),
  allowActions: z.boolean().default(false)
});

export function localUrl(input) {
  let url;
  try { url = new URL(input); } catch { throw new Error('Enter a valid HTTP(S) URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || !isIP(url.hostname) ||
      !url.hostname.startsWith('127.') || !url.port || url.username || url.password ||
      url.search || url.hash) {
    throw new Error('Use a trusted IPv4 loopback site on an explicit port, without credentials, query or fragment');
  }
  if (url.port === (process.env.PORT || '3470')) throw new Error('Choose a site other than TestForge');
  return url;
}

export function routePath(url) {
  return url.pathname.startsWith('//') ? '/' : url.pathname;
}

export function generate(pages) {
  const tests = [];
  for (const page of pages) {
    const navigate = { type: 'navigate', path: page.path };
    const add = (name, origin, steps) => {
      tests.push(definition.parse({ name: name.slice(0, 100), origin, steps }));
    };
    add(`Availability · ${page.path}`, 'inferred', [{ type: 'availability', path: page.path }]);
    if (page.status >= 400 || page.status === 0) continue;
    add(`Console · ${page.path}`, 'inferred', [navigate, { type: 'consoleClean' }]);
    add(`Network · ${page.path}`, 'inferred', [navigate, { type: 'networkClean' }]);
    for (const link of page.links.filter(link => link.target).slice(0, 8)) {
      add(`Navigation · ${page.path} → ${link.path}`, 'inferred', [navigate, { type: 'visible', target: link.target }, { type: 'availability', path: link.path }]);
    }
    for (const element of page.elements.filter(element => element.visible && element.target).slice(0, 5)) {
      add(`Visibility · ${page.path} · ${element.target.value}`, 'observed', [navigate, { type: 'visible', target: element.target }]);
    }
    for (const element of page.elements.filter(element => element.visible && element.target && element.required && ['text','email','number'].includes(element.inputType))) {
      add(`Required field · ${page.path} · ${element.target.value}`, 'inferred', [navigate, { type: 'fill', target: element.target, value: '' }, { type: 'invalid', target: element.target, reason: 'valueMissing' }]);
      if (element.inputType === 'number' && element.minimum !== null && Number.isFinite(Number(element.minimum)) && Number(element.minimum) > -1e10) {
        add(`Lower boundary · ${page.path} · ${element.target.value}`, 'inferred', [navigate, { type: 'fill', target: element.target, value: String(Number(element.minimum) - 1) }, { type: 'invalid', target: element.target, reason: 'rangeUnderflow' }]);
      }
    }
  }
  return Array.from(new Map(tests.map(test => [test.name, test])).values());
}

export function classify(message) {
  if (/timeout|timed out/i.test(message)) return 'timeout';
  if (/console/i.test(message)) return 'console';
  if (/network|HTTP|navigation|redirect/i.test(message)) return 'network';
  if (/locator|visible|text|validity/i.test(message)) return 'assertion';
  return 'execution';
}
