import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPlayground } from '../src/playground.mjs';
import { smokePlayground } from './playground-smoke.mjs';

// Capture only synthetic fixture results from a local listener.
const origin = 'http://127.0.0.1:3496';
const app = await createPlayground({ publicUrl: origin, browserLaunch: {} });
try {
  await app.listen({ host: '127.0.0.1', port: 3496 });
  const { images, recording } = await smokePlayground(origin);
  await mkdir('replay', { recursive: true });
  await writeFile('replay/recording.json', JSON.stringify(recording, null, 2) + '\n');
  for (const [key, value] of Object.entries(images)) await writeFile(join('replay', key + '.png'), value);
  console.log('Captured the completed local fixture workflows for the recorded replay.');
} finally {
  await app.close();
}
