import { strToU8, zipSync } from 'fflate';

export function exportScript(test) {
  const scenarios = Array.isArray(test) ? test : [test];
  return `import { test, expect } from '@playwright/test';
import { isIP } from 'node:net';

const scenarios = ${JSON.stringify(scenarios, null, 2)};
for (const [index, scenario] of scenarios.entries()) test(scenarios.length === 1 ? scenario.name : (index + 1) + '. ' + scenario.name, async ({ page, context }) => {
  const base = new URL(process.env.TESTFORGE_URL);
  if (!['http:', 'https:'].includes(base.protocol) || !isIP(base.hostname) || !base.hostname.startsWith('127.') ||
      !base.port || base.username || base.password) throw new Error('Use a trusted IPv4 loopback environment');
  const allowActions = process.env.TESTFORGE_ALLOW_ACTIONS === '1';
  const errors = { console: 0, network: 0 };
  page.on('console', message => { if (message.type() === 'error') errors.console++; });
  page.on('pageerror', () => errors.console++);
  page.on('requestfailed', () => errors.network++);
  page.on('response', response => { if (response.status() >= 400) errors.network++; });
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', async route => {
    if (new URL(route.request().url()).origin !== base.origin ||
        (!allowActions && !['GET', 'HEAD'].includes(route.request().method()))) return route.abort();
    const response = await route.fetch({ maxRedirects: 0, timeout: 5000 });
    try {
      if (response.status() >= 300 && response.status() < 400 && response.status() !== 304) {
        await route.fulfill({ status: 409, body: 'TestForge blocked a redirect' });
      } else {
        await route.fulfill({ response });
      }
    } finally { await response.dispose(); }
  });
  for (const step of scenario.steps) {
    await test.step(step.type, async () => {
      const target = step.target;
      const locator = target && (target.by === 'role' ? page.getByRole(target.role, { name: target.value, exact: true }) :
        target.by === 'testId' ? page.getByTestId(target.value) :
        target.by === 'label' ? page.getByLabel(target.value, { exact: true }) :
        page.locator('[id=' + JSON.stringify(target.value) + ']'));
      if (['click', 'fill', 'select'].includes(step.type) && !allowActions) throw new Error('Set TESTFORGE_ALLOW_ACTIONS=1 after reviewing interactions');
      switch (step.type) {
        case 'navigate':
        case 'availability': {
          const url = new URL(step.path, base);
          if (url.origin !== base.origin) throw new Error('Navigation outside the environment origin');
          expect((await page.goto(url.href))?.ok()).toBe(true);
          break;
        }
        case 'click': await locator.click(); break;
        case 'fill': await locator.fill(step.value); break;
        case 'select': await locator.selectOption(step.value); break;
        case 'wait': await page.waitForTimeout(step.ms); break;
        case 'visible': await expect(locator).toBeVisible(); break;
        case 'text': await expect(locator).toContainText(step.value); break;
        case 'url': {
          const expected = new URL(step.path, base);
          if (expected.origin !== base.origin) throw new Error('Expected URL outside the environment origin');
          await expect(page).toHaveURL(expected.href);
          break;
        }
        case 'invalid': expect(await locator.evaluate((node, reason) => node.validity?.[reason], step.reason)).toBe(true); break;
        case 'consoleClean': await page.waitForTimeout(300); expect(errors.console).toBe(0); break;
        case 'networkClean': await page.waitForTimeout(300); expect(errors.network).toBe(0); break;
      }
    });
  }
});
test.use({ serviceWorkers: 'block', acceptDownloads: false });
`;
}

export function exportSuite(tests, engines, timeout) {
  const projects = engines.map(browserName => ({ name: browserName, use: { browserName } }));
  return Buffer.from(zipSync({
    'fixture.spec.mjs': strToU8(exportScript(tests)),
    'package.json': strToU8(JSON.stringify({ name: 'testforge-suite', private: true, scripts: { test: 'playwright test' },
      devDependencies: { '@playwright/test': '1.59.1' } }, null, 2)),
    'playwright.config.mjs': strToU8(`import { defineConfig } from '@playwright/test';\nexport default defineConfig(${JSON.stringify({ projects, timeout }, null, 2)});\n`),
    'README.md': strToU8(`# Playwright suite exported from TestForge

1. Run npm install.
2. Run npx playwright install ${engines.join(' ')}. On Linux, include --with-deps if system libraries are missing.
3. Set TESTFORGE_URL to the authorized local application origin, such as http://127.0.0.1:3471.
4. Set TESTFORGE_ALLOW_ACTIONS=1 only after reviewing any interaction steps and authorizing writes to the test environment.
5. Run npm test. Run npm test -- --project=chromium to select one configured browser.
`)
  }));
}

export function report(result, job, events) {
  const test = job.cases.find(entry => entry.test.id === result.test && entry.engine === result.engine)?.test;
  const error = result.error || 'No error recorded';
  const steps = (result.steps || []).map((step, index) => `${index + 1}. ${step.type}${step.path ? ' ' + step.path : ''}${step.target ? ' using ' + step.target.by + ' ' + step.target.value : ''}`);
  return [
    '# ' + (test?.name || result.name),
    '',
    `- Environment: ${job.url}`,
    `- Browser: ${result.engine}`,
    `- Status: ${result.status}`,
    `- Category: ${result.category || 'None'}`,
    `- Duration: ${result.duration || 0} ms`,
    `- Error: ${error}`,
    '',
    '## Reproduction', '', ...steps,
    '', '## Execution timeline', '',
    ...events.map(event => `- ${event.at} ${event.type} ${JSON.stringify(event.payload)}`),
    '', '## Evidence', '', ...(result.artifacts || []).map(file => '- ' + file),
    '', ...(result.stack || []), ''
  ].join('\n');
}
