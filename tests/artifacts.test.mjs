import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pruneArtifacts } from '../src/artifacts.mjs';

test('retention previews and deletes expired evidence while preserving baseline, active and recent files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'testforge-retention-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const expired = '2026-01-01T00:00:00Z';
  const recent = '2026-06-30T00:00:00Z';
  const records = {
    job: [
      { id: 'comparison', created: expired, status: 'completed', kind: 'visual', outcome: { status: 'passed', files: ['capture.png','diff.png'] } },
      { id: 'run', created: expired, status: 'completed' },
      { id: 'active', created: expired, status: 'running' }
    ],
    baseline: [{ job: 'comparison' }],
    result: [
      { id: 'old', job: 'run', created: expired, artifacts: ['failure.png'] },
      { id: 'new', job: 'run', created: recent, artifacts: ['failure.png'] },
      { id: 'live', job: 'active', created: expired, artifacts: ['failure.png'] }
    ]
  };
  const store = {
    list: kind => records[kind],
    update: (kind, id, patch) => Object.assign(records[kind].find(record => record.id === id), patch)
  };
  const paths = ['quality/comparison/capture.png','quality/comparison/diff.png','artifacts/old/failure.png',
    'artifacts/new/failure.png','artifacts/live/failure.png'];
  for (const path of paths) {
    await mkdir(join(directory, path, '..'), { recursive: true });
    await writeFile(join(directory, path), 'demo');
  }
  const now = Date.parse('2026-07-01T00:00:00Z');
  assert.equal((await pruneArtifacts(store, directory, 'project', 30, false, now)).files, 2);
  await stat(join(directory, paths[1]));
  assert.equal((await pruneArtifacts(store, directory, 'project', 30, true, now)).files, 2);
  assert.deepEqual(records.job[0].outcome.files, ['capture.png']);
  assert.deepEqual(records.result[0].artifacts, []);
  for (const path of [paths[0], paths[3], paths[4]]) await stat(join(directory, path));
  for (const path of [paths[1], paths[2]]) await assert.rejects(stat(join(directory, path)), { code: 'ENOENT' });
});
