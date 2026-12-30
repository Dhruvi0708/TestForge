import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import axe from 'axe-core';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { browsers, id } from './model.mjs';
import { withReadPage } from './browser.mjs';

const viewport = z.object({ width: z.number().int().min(320).max(1920), height: z.number().int().min(240).max(1080) });
export const scanInput = z.object({
  environment: id, engine: z.enum(browsers).default('chromium'),
  path: z.string().max(1024).refine(path => /^\/(?![/\\])[^?#\\]*$/.test(path) && !/[\u0000-\u0020]/.test(path))
});
export const visualInput = scanInput.extend({
  viewport: viewport.default({ width: 1024, height: 720 }),
  maxDifference: z.number().min(0).max(100).default(0.1)
});
export const scanKey = (environment, url, options) => JSON.stringify([
  environment, new URL(url).origin, options.engine, options.path, options.viewport.width, options.viewport.height
]);

export async function visualComparison(job, directory, signal) {
  const capture = await withReadPage(job, signal, page => page.screenshot({
    animations: 'disabled', caret: 'hide', scale: 'css', timeout: 5000,
    mask: [page.locator('input,textarea,[contenteditable]')]
  }));
  const folder = join(directory, 'quality', job.id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'capture.png'), capture);
  const result = { status: 'awaiting-baseline', files: ['capture.png'] };
  if (!job.baseline) return result;

  const current = PNG.sync.read(capture);
  const baseline = PNG.sync.read(await readFile(join(directory, 'quality', job.baseline.job, 'capture.png')));
  if (baseline.width !== current.width || baseline.height !== current.height) {
    return { ...result, status: 'failed', error: 'Screenshot dimensions changed' };
  }
  const { width, height } = current;
  const image = new PNG({ width, height });
  const pixels = pixelmatch(baseline.data, current.data, image.data, width, height, { threshold: 0.1, includeAA: false });
  const difference = pixels * 100 / (width * height);
  await writeFile(join(folder, 'diff.png'), PNG.sync.write(image));
  return {
    pixels, difference, maxDifference: job.options.maxDifference,
    status: difference > job.options.maxDifference ? 'failed' : 'passed', files: [...result.files, 'diff.png']
  };
}

export async function scanAccessibility(job, signal) {
  return withReadPage(job, signal, async page => {
    await page.evaluate(axe.source);
    return page.evaluate(async () => {
      const results = await window.axe.run(document, { resultTypes: ['violations', 'incomplete'] });
      const violations = results.violations.slice(0, 100).map(rule => ({
        rule: rule.id, impact: rule.impact, description: rule.description, help: rule.help,
        nodes: rule.nodes.slice(0, 30).map(node => ({
          target: JSON.stringify(node.target).replace(/\[[^\]]+=.+?\]/g, '[attribute]').slice(0, 320),
          impact: node.impact
        })),
        affected: rule.nodes.length
      }));
      return { status: results.violations.length ? 'failed' : 'passed', count: results.violations.length,
        manualReview: results.incomplete.length, version: results.testEngine.version, violations };
    });
  });
}
