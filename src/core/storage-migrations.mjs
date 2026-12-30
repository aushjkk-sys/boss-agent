import { readdirSync, readFileSync } from 'node:fs';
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

const uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const digest = '[0-9a-f]{64}';

// Ignore temp files from interrupted replacements. A matching but unreadable
// record must abort the import instead of disappearing from the database.
function importDirectory(dir, pattern, put) {
  let files;
  try { files = readdirSync(dir); }
  catch (err) { if (err.code === 'ENOENT') return 0; throw err; }
  let count = 0;
  for (const name of files) {
    const match = name.match(pattern);
    if (!match) continue;
    put(match[1],readFileSync(join(dir,name),'utf8').replace(/^\uFEFF/, ''));
    count++;
  }
  return count;
}

function workbench(db, home) {
  db.exec(`
    CREATE TABLE workbench (id TEXT PRIMARY KEY, body TEXT NOT NULL, event_count INTEGER NOT NULL);
    CREATE TABLE workbench_events (
      id TEXT NOT NULL REFERENCES workbench(id), seq INTEGER NOT NULL,
      body TEXT NOT NULL CHECK(json_valid(body)), PRIMARY KEY(id,seq)
    ) WITHOUT ROWID;
  `);
  const insert = db.prepare('INSERT INTO workbench VALUES (?,?,?)');
  const append = db.prepare('INSERT INTO workbench_events VALUES (?,?,?)');
  const pattern = new RegExp('^(boss-'+digest+'|manual-'+uuid+')[.]json$');
  let eventCount = 0;
  const count = importDirectory(join(home,'workbench'),pattern,(key,raw)=>{
    let row;
    try { row = JSON.parse(raw); } catch { /* Keep broken rows isolated and blocked. */ }
    if (!Array.isArray(row?.events)) {
      insert.run(key,raw,-1);
      return;
    }
    const {events,...record} = row;
    insert.run(key,JSON.stringify(record),events.length);
    events.forEach((event,i) => append.run(key,i+1,JSON.stringify(event)));
    eventCount += events.length;
  });
  return {workbench:count,events:eventCount};
}

function attempts(db, home) {
  db.exec('CREATE TABLE first_contacts (id TEXT PRIMARY KEY, attempted_at TEXT NOT NULL);' +
    'CREATE TABLE image_attempts (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
  const contact = db.prepare('INSERT INTO first_contacts VALUES (?,?)');
  const image = db.prepare('INSERT INTO image_attempts VALUES (?,?)');
  // Even a zero-byte marker means an attempt may have reached the platform.
  const contacts = importDirectory(join(home,'first-contacts'),new RegExp('^('+digest+')$'),(key,raw)=>contact.run(key,raw));
  const images = importDirectory(join(home,'image-attempts'),new RegExp('^('+digest+')[.]json$'),(key,raw)=>image.run(key,raw));
  return {contacts,images};
}

function tasks(db, home) {
  db.exec('CREATE TABLE application_tasks (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
  const insert = db.prepare('INSERT INTO application_tasks VALUES (?,?)');
  const count = importDirectory(join(home,'tasks'),new RegExp('^('+uuid+')[.]json$'),(id,raw)=>insert.run(id,raw));
  return {tasks:count};
}

function followups(db, home) {
  db.exec('CREATE TABLE followup_history (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
  const insert = db.prepare('INSERT INTO followup_history VALUES (?,?)');
  const count = importDirectory(join(home,'chats','followups'),new RegExp('^('+digest+')[.]json$'),(id,raw)=>insert.run(id,raw));
  return {followups:count};
}

function followupQueue(db, home) {
  db.exec(`
    CREATE TABLE followup_queue (
      slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL UNIQUE, body TEXT NOT NULL, rev INTEGER NOT NULL
    );
    CREATE TABLE followup_steps (
      task_id TEXT NOT NULL REFERENCES followup_queue(id) ON DELETE CASCADE, rev INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(task_id,rev)
    ) WITHOUT ROWID;
  `);
  const dir = join(home,'chats','followup-task');
  const raw = optionalFile(join(dir,'queue.json'));
  if (raw === null) return {queue:0,steps:0};
  let task;
  try { task = JSON.parse(raw); } catch { /* A broken queue stays blocked. */ }
  const id = /^[a-f0-9-]{36}$/.test(task?.id) ? task.id : '';
  const journal = id ? optionalFile(join(dir,id+'.jsonl')) : null;
  const steps = journal?.split('\n').filter(Boolean) || [];
  // A torn final line or a missing journal can hide an attempted send.
  // Persist the damaged state instead of resuming from the last readable line.
  const damaged = journal === null || (journal.length > 0 && !journal.endsWith('\n')) || !Number.isSafeInteger(task?.rev);
  db.prepare('INSERT INTO followup_queue VALUES (1,?,?,?)').run(id,raw,damaged ? -1 : task.rev+steps.length);
  const insert = db.prepare('INSERT INTO followup_steps VALUES (?,?,?)');
  steps.forEach((line,i)=>insert.run(id,(damaged ? 0 : task.rev)+i+1,line));
  return {queue:1,steps:steps.length,damaged};
}

// A lightweight change token per checkpoint. Other processes can update the
// source table directly, even several times in the same millisecond.
function taskRevisions(db) {
  db.exec(`
    CREATE TABLE task_revisions (revision INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE);
    INSERT INTO task_revisions(id) SELECT id FROM application_tasks;
    CREATE TRIGGER task_added AFTER INSERT ON application_tasks BEGIN
      INSERT INTO task_revisions(id) VALUES (new.id);
    END;
    CREATE TRIGGER task_changed AFTER UPDATE ON application_tasks BEGIN
      DELETE FROM task_revisions WHERE id=old.id;
      INSERT INTO task_revisions(id) VALUES (new.id);
    END;
    CREATE TRIGGER task_removed AFTER DELETE ON application_tasks BEGIN
      DELETE FROM task_revisions WHERE id=old.id;
    END;
  `);
  return {};
}

// The index contains only derived data. The jobs, records and event log stay
// authoritative. CLI, MCP, imports and other Web processes invalidate it too.
function workbenchPages(db) {
  db.exec(`
    CREATE TABLE workbench_dirty (source TEXT, id TEXT, PRIMARY KEY(source,id)) WITHOUT ROWID;
    CREATE TABLE workbench_index (
      id TEXT PRIMARY KEY, updated TEXT, applied TEXT, next TEXT, stage TEXT, archived INTEGER,
      origin TEXT, channel TEXT, kind TEXT, scheduled INTEGER, interview INTEGER, offered INTEGER,
      closed INTEGER, delivery INTEGER, searched TEXT, card TEXT, error TEXT, job TEXT,
      reached_interview INTEGER, reached_offer INTEGER, source_order INTEGER, source_time TEXT
    );
    CREATE INDEX wb_updated ON workbench_index(archived, updated DESC, source_time DESC, source_order, id);
    CREATE INDEX wb_applied ON workbench_index(archived, applied DESC, updated DESC, id);
    CREATE INDEX wb_job ON workbench_index(job);
    CREATE INDEX wb_overview ON workbench_index(error,archived,scheduled,interview,offered,stage,origin);
    CREATE INDEX wb_choices ON workbench_index(error,channel,kind,stage,origin);
    INSERT INTO workbench_dirty SELECT 'jobs',id FROM jobs WHERE status <> 'seen';
    INSERT INTO workbench_dirty SELECT 'workbench',id FROM workbench;
  `);
  for (const table of ['jobs','workbench','workbench_events']) {
    for (const op of ['INSERT','UPDATE','DELETE']) {
      const refs = op==='UPDATE' ? ['old','new'] : [op==='DELETE' ? 'old' : 'new'];
      const source = table==='jobs' ? 'jobs' : 'workbench';
      const changes=refs.map(ref=>`INSERT INTO workbench_dirty SELECT '${source}',${ref}.id
        WHERE ${table==='jobs' ? ref+".status <> 'seen'" : '1'} ON CONFLICT DO NOTHING;`).join('\n');
      db.exec(`CREATE TRIGGER wb_${table}_${op} AFTER ${op} ON ${table} BEGIN ${changes} END`);
    }
  }
  return {};
}

// Append only. The version and all imported records commit in the same transaction.
export const migrations = [jobs, workbench, attempts, tasks, followups, followupQueue, taskRevisions, workbenchPages];
