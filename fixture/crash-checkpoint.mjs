import { DatabaseSync } from 'node:sqlite';
import { writeSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openStore } from '../src/store.mjs';
import { pruneArtifacts, stageEvidence } from '../src/artifacts.mjs';

const [kind, directory, key] = process.argv.slice(2);
function checkpoint() {
  writeSync(1, 'checkpoint\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

if (kind === 'migration') {
  const db = new DatabaseSync(join(directory, 'testforge.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; CREATE TABLE records (incomplete INTEGER); PRAGMA user_version=1');
  checkpoint();
}
if (kind === 'evidence') {
  await stageEvidence(directory, 'artifacts', key, async working => {
    await mkdir(working, { recursive: true });
    await writeFile(join(working, 'failure.png'), 'unfinished screenshot');
    await writeFile(join(working, 'private-trace.zip'), 'unfinished private trace');
    checkpoint();
  });
}

const store = openStore(directory);
if (kind === 'baseline') {
  store.transaction(() => {
    store.add('baseline', key, { job: 'pending-capture', version: 2 });
    checkpoint();
  });
}
if (kind === 'retention') {
  await pruneArtifacts({ ...store, update: checkpoint }, directory, key, 1, true, Date.now() + 86400000 * 2);
}
store.close();
