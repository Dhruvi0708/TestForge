import { stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const browserFiles = ['failure.png', 'trace.zip', 'run.webm'];
const qualityFiles = ['capture.png', 'diff.png'];
const terminal = new Set(['completed', 'failed', 'cancelled']);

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
