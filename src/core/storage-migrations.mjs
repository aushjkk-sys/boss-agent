import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export class StorageError extends Error {}

function optionalFile(path) {
  try { return readFileSync(path, 'utf8'); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

function jobs(db, home) {
  db.exec(`
    CREATE TABLE jobs (
      id TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_valid(body)),
      status TEXT GENERATED ALWAYS AS (json_extract(body, '$.status')) STORED,
      recruiter TEXT GENERATED ALWAYS AS (json_extract(body, '$.recruiterKey')) STORED,
      updated TEXT GENERATED ALWAYS AS (coalesce(json_extract(body,'$.updatedAt'),json_extract(body,'$.lastSeenAt'),'')) STORED
    );
    CREATE INDEX jobs_recruiter ON jobs(recruiter,status);
    CREATE INDEX jobs_history ON jobs(updated DESC) WHERE status <> 'seen';
  `);
  const raw = optionalFile(join(home, 'tracker.json'));
  if (raw === null) return { jobs:0 };
  let rows;
  try {
    const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!data?.jobs || typeof data.jobs !== 'object' || Array.isArray(data.jobs) || (data.version && data.version !== 1)) throw Error();
    rows = Object.entries(data.jobs);
    for (const [id, job] of rows) {
      if (!id || !job || typeof job !== 'object' || Array.isArray(job) || (job.id && String(job.id) !== id)) throw Error();
    }
  } catch (err) {
    throw new StorageError('旧版 tracker.json 无法读取或格式不受支持，迁移已取消。请修复或恢复原文件后重试，原数据已保留', { cause:err });
  }
  const insert = db.prepare('INSERT INTO jobs(id,body) VALUES (?,?)');
  for (const [id, job] of rows) insert.run(id, JSON.stringify(job));
  return { jobs:rows.length };
}

// Append only. The version and all imported records commit in the same transaction.
export const migrations = [jobs];
