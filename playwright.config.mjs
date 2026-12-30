import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default defineConfig({
  testDir: './e2e',
  timeout: 60000,
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:3473', browserName: 'chromium' },
  webServer: [
    { command: 'node src/server.mjs', url: 'http://127.0.0.1:3473/api/health',
      env: { PORT: '3473', DATA_DIR: mkdtempSync(join(tmpdir(), 'testforge-ui-')) } },
    { command: 'node fixture/site.mjs', url: 'http://127.0.0.1:3474',
      env: { FIXTURE_PORT: '3474' } }
  ]
});
