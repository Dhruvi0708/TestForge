import { lstatSync, mkdirSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import { lstat, mkdir, realpath, rename, rm, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const browserFiles = ['failure.png', 'trace.zip', 'run.webm'];
const qualityFiles = ['capture.png', 'diff.png'];
const terminal = new Set(['completed', 'failed', 'cancelled']);
const recordId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export async function evidenceFile(directory, kind, id, file) {
  const allowed = kind === 'quality' ? qualityFiles : kind === 'artifacts' ? browserFiles : [];
  if (!recordId.test(id) || !allowed.includes(file)) return;
  try {
    const expected = join(await realpath(directory), kind, id, file);
    if ((await lstat(expected)).isFile() && await realpath(expected) === expected) return expected;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
  }
}

export async function stageEvidence(directory, kind, id, collect) {
  const working = join(directory, '.pending', id);
  try {
    const result = await collect(working);
    const files = kind === 'quality' ? result.files : result.artifacts;
    if (files?.length) {
      const allowed = kind === 'quality' ? qualityFiles : browserFiles;
      const output = join(directory, kind, id);
      await mkdir(output, { recursive: true });
      for (const file of files.filter(file => allowed.includes(file))) await rename(join(working, file), join(output, file));
    }
    return result;
  } finally {
    await rm(working, { recursive: true, force: true }).catch(() => {});
  }
}

export function recoverEvidence(store, directory) {
  const pending = join(directory, '.pending');
  rmSync(pending, { recursive: true, force: true });
  mkdirSync(pending, { mode: 0o700 });
  const browser = store.all('result');
  const visuals = store.all('job').filter(job => job.kind === 'visual' && job.outcome?.files);
  const baselines = new Set(store.all('baseline').map(baseline => baseline.job));
  function reconcile(kind, records, filesOf, update, protectedCapture = () => false) {
    const root = join(directory, kind);
    mkdirSync(root, { recursive: true });
    const recordsById = new Map(records.map(record => [record.id, record]));
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !recordId.test(entry.name)) continue;
      const folder = join(root, entry.name);
      const record = recordsById.get(entry.name);
      const keep = new Set(record ? filesOf(record) : []);
      if (protectedCapture(entry.name)) keep.add('capture.png');
      for (const file of readdirSync(folder, { withFileTypes: true })) {
        if (keep.has(file.name)) continue;
        if (file.isDirectory() && file.name === 'video-tmp') rmSync(join(folder, file.name), { recursive: true, force: true });
        else if (!file.isDirectory()) unlinkSync(join(folder, file.name));
      }
      if (!record && !protectedCapture(entry.name)) {
        rmSync(folder, { recursive: true, force: true });
      }
    }
    for (const record of records) {
      const files = filesOf(record);
      const surviving = files.filter(file => {
        const allowed = kind === 'quality' ? qualityFiles : browserFiles;
        return allowed.includes(file) && lstatSync(join(root, record.id, file), { throwIfNoEntry: false })?.isFile();
      });
      if (surviving.length !== files.length) update(record, surviving);
    }
  }
  store.transaction(() => {
    reconcile('artifacts', browser, record => record.artifacts || [],
      (record, artifacts) => store.update('result', record.id, { artifacts }));
    reconcile('quality', visuals, record => record.outcome.files,
      (record, files) => store.update('job', record.id, { outcome: { ...record.outcome, files } }), id => baselines.has(id));
  });
}

export async function pruneArtifacts(store, directory, project, days, confirm, now = Date.now()) {
  const cutoff = now - days * 86400000;
  const old = record => Date.parse(record.created) < cutoff;
  const jobs = store.list('job', project);
  const finished = new Set(jobs.filter(job => terminal.has(job.status)).map(job => job.id));
  const protectedCaptures = new Set(store.list('baseline', project).map(baseline => baseline.job));
  const versions = jobs.filter(job => job.kind === 'visual' && finished.has(job.id) && old(job) && job.outcome?.files);
  const results = store.list('result', project).filter(result => finished.has(result.job) && old(result) && result.artifacts?.length);
  const summary = { files: 0, bytes: 0, failed: 0, protectedCaptures: protectedCaptures.size };

  async function clean(folder, files, allowed) {
    const remaining = [];
    for (const file of files) {
      if (!allowed.includes(file)) { remaining.push(file); continue; }
      const path = join(folder, file);
      try {
        const { size } = await stat(path);
        if (confirm) await unlink(path);
        summary.files++;
        summary.bytes += size;
      } catch (error) {
        if (error.code !== 'ENOENT') {
          summary.failed++;
          remaining.push(file);
        }
      }
    }
    return remaining;
  }

  for (const result of results) {
    const artifacts = await clean(join(directory, 'artifacts', result.id), result.artifacts, browserFiles);
    if (confirm) store.update('result', result.id, { artifacts });
  }
  for (const job of versions) {
    const allowed = protectedCaptures.has(job.id) ? ['diff.png'] : qualityFiles;
    const files = await clean(join(directory, 'quality', job.id), job.outcome.files, allowed);
    if (confirm) store.update('job', job.id, { outcome: { ...job.outcome, files } });
  }
  return summary;
}
