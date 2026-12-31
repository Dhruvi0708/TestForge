import { test, expect } from '@playwright/test';
import { createPlayground } from '../src/playground.mjs';

test('the playground serves the real dashboard with fixture jobs and a local download', async ({ page }) => {
  const url = 'http://127.0.0.1:3495';
  const app = await createPlayground({ publicUrl: url, browserLaunch: {} });
  try {
    await app.listen({ host: '127.0.0.1', port: 3495 });
    await page.goto(url);
    await expect(page.getByRole('link', { name: 'Download TestForge' })).toHaveAttribute('href', /releases\/tag\/v0.1.0-beta.1$/);
    await page.getByRole('button', { name: 'Start playground session' }).click();
    await expect(page.getByRole('button', { name: 'Environments' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Discovery', exact: true }).click();
    await page.getByRole('button', { name: 'Start discovery' }).click();
    await expect(page.getByRole('cell', { name: '/missing-help', exact: true })).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: 'Visual & A11y', exact: true }).click();
    await page.getByLabel('Scan type').selectOption('accessibility');
    await page.getByRole('button', { name: 'Queue scan' }).click();
    await expect(page.getByRole('cell', { name: 'image-alt', exact: true })).toBeVisible({ timeout: 15000 });
  } finally { await app.close(); }
});
