import { readFile, writeFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

const safeFields = {
  'context-options': ['version', 'origin', 'browserName', 'playwrightVersion', 'platform', 'wallTime', 'monotonicTime', 'sdkLanguage', 'contextId'],
  before: ['callId', 'startTime', 'class', 'method', 'pageId', 'parentId'],
  after: ['callId', 'endTime', 'pageId']
};

export async function sanitizeTrace(input, output) {
  const entries = unzipSync(await readFile(input), { filter: item => /^(?:\d+-)?trace\.trace$/.test(item.name) });
  const traces = {};
  for (const [file, content] of Object.entries(entries)) {
    const safe = [];
    for (const line of strFromU8(content).split('\n').filter(Boolean)) {
      const item = JSON.parse(line);
      const fields = safeFields[item.type];
      if (!Array.isArray(fields)) continue;
      const filtered = Object.fromEntries(fields.filter(field => item[field] !== undefined).map(field => [field, item[field]]));
      if (item.type === 'context-options') filtered.options = {};
      if (item.type === 'before') filtered.params = {};
      if (item.type === 'after' && item.error) filtered.error = { name: 'Error', message: 'Browser action failed' };
      safe.push(JSON.stringify({ type: item.type, ...filtered }));
    }
    if (safe.length) traces[file] = strToU8(safe.join('\n') + '\n');
  }
  if (!Object.keys(traces).length) throw new Error('No Playwright action trace was captured');
  await writeFile(output, zipSync(traces));
}
