/**
 * Persistent, per-profile job tracker.
 * Powers daily incremental deduplication (`--only-new` / `onlyNew`) and
 * tracks application progress (`seen` / `applied` / `ignored` / `interview` / `pending`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { trackerFile, dataDir } from './paths.mjs';
import { databaseFile, withDatabase } from './database.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
export const recruiterKey = job => job.bossId ? digest('recruiter:' + job.bossId) : '';

// Details have no recruiter ID. The search tracker keeps the ID digest for
// the same job, so a details-only run can still check the live inbox.
export function contactRecruiterKey(job, env) {
  const current = recruiterKey(job);
  const saved = trackedJob(env, job.id)?.recruiterKey;
  if (saved && (!/^[0-9a-f]{64}$/.test(saved) || (current && current !== saved))) {
    throw new Error('岗位招聘者与搜索记录不一致，请重新核实');
  }
  return current || saved || '';
}

// A later status import or a concurrent search must not erase a first-contact attempt.
// Store no message content or raw recruiter identifier in these exclusive markers.
function contactKeys(job, previous) {
  const keys = new Set([digest('job:' + job.id), recruiterKey(job), previous?.recruiterKey]);
  return [...keys].filter(k => typeof k === 'string' && /^[0-9a-f]{64}$/.test(k));
}

const contactFile = (env,key) => join(dataDir(env),'first-contacts',key);
function attempted(db, env, job, previous, legacy) {
  const keys = contactKeys(job,previous);
  const recruiters = new Set([recruiterKey(job),previous?.recruiterKey].filter(Boolean));
  if (db) {
    const marker = db.prepare('SELECT 1 FROM first_contacts WHERE id=?');
    if (keys.some(k=>marker.get(k))) return true;
    const known = db.prepare("SELECT 1 FROM jobs WHERE recruiter=? AND status IN ('pending','applied','interview') LIMIT 1");
    return [...recruiters].some(k=>known.get(k));
  }
  if (keys.some(k=>existsSync(contactFile(env,k)))) return true;
  return recruiters.size > 0 && Object.values(legacy.jobs).some(row =>
    recruiters.has(row?.recruiterKey) && ['pending','applied','interview'].includes(row.status));
}

export function alreadyAttempted(job, tracker, env) {
  return withDatabase(env,db=>attempted(db,env,job,tracker.jobs[job.id],tracker));
}

export function contactState(job,env) {
  return withDatabase(env,db=>{
    const legacy = db ? null : readLegacy(env,{warn:strict});
    const tracked = db ? trackedJob(env,job.id) : legacy.jobs[job.id];
    return {tracked,attempted:attempted(db,env,job,tracked,legacy)};
  });
}

export function reserveContact(job, env, now, messageCount) {
  return withDatabase(env,db=>{
    const {tracked,attempted} = contactState(job,env);
    if ((tracked && tracked.status !== 'seen') || attempted) {
      throw new Error('本岗位或招聘者已有沟通记录，已拦截重复发送');
    }
    const keys = contactKeys(job,tracked);
    if (db) {
      const insert = db.prepare('INSERT INTO first_contacts VALUES (?,?)');
      for (const key of keys) insert.run(key,isoNow(now));
    } else {
      mkdirSync(dirname(contactFile(env,keys[0])), {recursive:true});
      for (const key of keys) writeFileSync(contactFile(env,key),isoNow(now),{flag:'wx',mode:0o600});
    }
    markJobStatus([job.id], 'pending', { env, now, warn:strict, job, note:'首次沟通结果待核实，勿重复联系',
      ...(messageCount ? { greetingProgress:{confirmed:0,total:messageCount} } : {}) });
  },{write:true});
}

// Keep both first-contact markers after a platform refusal. Only the
// unresolved job and its unsent sequence change, never an existing receipt.
export function skipReservedContact(job, env, now, skipCode, note) {
  return editJobs(env,strict,(get,put) => {
    const row = get(job.id);
    if (row?.status !== 'pending' || row.greetingProgress?.confirmed) {
      throw new Error('本次首次沟通记录已变化，请核实');
    }
    const { greetingProgress, ...rest } = row;
    put(job.id,{...rest,status:'ignored',skipCode,note,updatedAt:isoNow(now)});
  });
}

// A sequence belongs to an already reserved first contact. Even after a crash,
// an attempted part must never be replayed. Do not persist the message body.
export function reserveGreetingPart(job, text, env) {
  return withDatabase(env,db=>{
    const tracked = trackedJob(env,job.id);
    const [id] = contactKeys(job,tracked);
    const reserved = db ? db.prepare('SELECT 1 FROM first_contacts WHERE id=?').get(id) : existsSync(contactFile(env,id));
    if (tracked?.status !== 'pending' || !reserved) throw new Error('本次首次沟通记录已变化，停止组合发送');
    const key = digest('part:' + job.id + ':' + text.normalize('NFKC').replace(/\s/g, ''));
    const duplicate = '这条消息已经尝试发送，禁止重复发送';
    if (db) {
      if (!db.prepare('INSERT INTO first_contacts VALUES (?,?) ON CONFLICT(id) DO NOTHING').run(key,isoNow()).changes) {
        throw new Error(duplicate);
      }
      return;
    }
    try { writeFileSync(contactFile(env,key),isoNow(),{flag:'wx',mode:0o600}); }
    catch (err) {
      if (err.code === 'EEXIST') throw new Error(duplicate);
      throw err;
    }
  },{write:true});
}

export const VALID_STATUSES = ['seen', 'applied', 'ignored', 'interview', 'pending'];
const detailUrl = id => `https://www.zhipin.com/job_detail/${encodeURIComponent(id)}.html`;

export const DEFAULT_TRACKER = {
  version: 1,
  jobs: {},
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isoNow(now) {
  return typeof now === 'string' ? now : new Date(now ?? Date.now()).toISOString();
}

function readLegacy(env, { warn = () => {} } = {}) {
  const file = trackerFile(env);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    if (err && err.code === 'ENOENT') return clone(DEFAULT_TRACKER);
    warn('无法读取 tracker.json，原文件已保留，请检查格式和权限');
    return clone(DEFAULT_TRACKER);
  }
  if (!parsed?.jobs || typeof parsed.jobs !== 'object' || Array.isArray(parsed.jobs) || (parsed.version && parsed.version !== 1)) {
    warn('追踪文件格式不受支持，原文件已保留');
    return clone(DEFAULT_TRACKER);
  }
  return {version:parsed.version || 1,jobs:parsed.jobs};
}

function writeLegacy(tracker, env) {
  const file = trackerFile(env);
  mkdirSync(dirname(file), { recursive: true });
  const payload = { version: 1, jobs: tracker?.jobs || {} };
  writeFileSync(file, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return file;
}

const strict = message => { throw new Error(message); };
const upsertJob = 'INSERT INTO jobs(id,body) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body';

export function loadTracker(env = process.env, options) {
  return withDatabase(env, db => {
    // Legacy recruiter dedup needs all rows. SQLite can resolve the same
    // cross-job lookup using jobs_recruiter, even for a one-page preview.
    if (!db) return readLegacy(env,options);
    const rows = options?.ids
      ? db.prepare('SELECT id,body FROM jobs WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(options.ids))
      : db.prepare('SELECT id,body FROM jobs').all();
    return {version:1,jobs:Object.fromEntries(rows.map(row=>[row.id,JSON.parse(row.body)]))};
  });
}

export function trackedJob(env, id) {
  if (!id) return undefined;
  return withDatabase(env, db => {
    if (!db) return readLegacy(env, {warn:strict}).jobs[id];
    const row = db.prepare('SELECT body FROM jobs WHERE id=?').get(String(id));
    return row && JSON.parse(row.body);
  });
}

export function trackedHistory(env, options) {
  return withDatabase(env, db => {
    if (db) return db.prepare("SELECT body FROM jobs WHERE status <> 'seen' ORDER BY updated DESC").all().map(row => JSON.parse(row.body));
    const tracker = readLegacy(env,options);
    return listTrackedJobs(tracker,{limit:Object.keys(tracker.jobs).length}).filter(j => j.status !== 'seen');
  });
}

// Explicit full replacement for callers of the original API. Normal updates
// below only read and upsert the jobs touched by this operation.
export function saveTracker(tracker, env = process.env) {
  return withDatabase(env, db => {
    if (!db) return writeLegacy(tracker,env);
    db.exec('DELETE FROM jobs');
    const put = db.prepare(upsertJob);
    for (const [id,job] of Object.entries(tracker?.jobs || {})) put.run(id,JSON.stringify(job));
    return databaseFile(env);
  }, {write:true});
}

function editJobs(env, warn, edit) {
  return withDatabase(env, db => {
    if (!db) {
      const tracker = readLegacy(env, {warn:message => { warn(message); strict(message); }});
      const result = edit(id => Object.hasOwn(tracker.jobs,id) ? tracker.jobs[id] : undefined,
        (id,job) => Object.defineProperty(tracker.jobs,id,{value:job,enumerable:true,writable:true,configurable:true}));
      return {file:writeLegacy(tracker,env), ...result};
    }
    const get = db.prepare('SELECT body FROM jobs WHERE id=?');
    const put = db.prepare(upsertJob);
    const result = edit(id => {
      const row = get.get(id);
      return row && JSON.parse(row.body);
    }, (id,job) => put.run(id,JSON.stringify(job)));
    return {file:databaseFile(env), ...result};
  }, {write:true});
}

/**
 * Record fetched jobs into the tracker while annotating each job with
 * `isNew` and `trackStatus`. Existing user statuses (`applied`/`ignored`/`interview`)
 * are always preserved.
 */
export function recordSeen(jobs = [], env = process.env, { now = Date.now(), warn = () => {} } = {}) {
  return editJobs(env,warn,(get,put) => {
    const ts = isoNow(now);
    const annotated = [];
    const fresh = [];
    let seenCount = 0;

    for (const job of jobs || []) {
      const id = job && job.id ? String(job.id).trim() : '';
      if (!id) {
        annotated.push(job);
        fresh.push(job);
        continue;
      }
      const prev = get(id);
      const isNew = !prev;
      const status = prev?.status || 'seen';
      const next = {
        ...prev,
        id,
        status,
        title: job.title || prev?.title || '',
        company: job.company || prev?.company || '',
        salary: job.salary || job.salaryRaw || prev?.salary || '',
        city: job.city || job.searchCity || prev?.city || '',
        url: job.url || prev?.url || detailUrl(id),
        note: prev?.note || '',
        recruiterKey: prev?.recruiterKey || recruiterKey(job) || undefined,
        ...(prev?.greetingProgress ? { greetingProgress: prev.greetingProgress } : {}),
        firstSeenAt: prev?.firstSeenAt || ts,
        lastSeenAt: ts,
        updatedAt: prev?.updatedAt || ts,
      };
      put(id,next);
      const enriched = { ...job, isNew, trackStatus: status };
      annotated.push(enriched);
      if (isNew) fresh.push(enriched);
      else seenCount++;
    }

    return {
      annotated,
      fresh,
      totalCount: annotated.length,
      freshCount: fresh.length,
      seenCount,
    };
  });
}

/** Update status for one or more job IDs, including uncertain first contacts. */
export function markJobStatus(ids = [], status, { note, job, greetingProgress, env = process.env, now = Date.now(), warn = () => {} } = {}) {
  if (!VALID_STATUSES.includes(status)) {
    throw new Error(`无效状态：${status}（可选：${VALID_STATUSES.join(' / ')}）`);
  }
  const uniqueIds = [...new Set((ids || []).map((s) => String(s || '').trim()).filter(Boolean))];
  if (!uniqueIds.length) throw new Error('ids 不能为空');

  return editJobs(env,warn,(get,put) => {
    const ts = isoNow(now);
    const updated = [];
    for (const id of uniqueIds) {
      const prev = get(id) || {
        id,
        title: '',
        company: '',
        salary: '',
        city: '',
        url: detailUrl(id),
        firstSeenAt: ts,
        lastSeenAt: ts,
      };
      const next = {
        ...prev,
        ...(job?.id === id ? {
          title: prev.title || job.title || '', company: prev.company || job.company || '',
          city: prev.city || job.city || '', salary: prev.salary || job.salary || '',
          recruiterKey: prev.recruiterKey || recruiterKey(job) || undefined,
        } : {}),
        status,
        ...(greetingProgress ? { greetingProgress } : {}),
        note: note !== undefined ? String(note) : (prev.note || ''),
        updatedAt: ts,
      };
      put(id,next);
      updated.push(next);
    }
    return { count: updated.length, status, updated };
  });
}

/**
 * Import status map exported from report.html (e.g. `{ "jobId": "applied" }`
 * or `{ statuses: { "jobId": "applied" } }`).
 */
export function importStatuses(payload, { env = process.env, now = Date.now(), warn = () => {} } = {}) {
  const map = payload && typeof payload.statuses === 'object' ? payload.statuses : payload;
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    throw new Error('无法识别状态导入格式：需要 { [jobId]: status } 或 { statuses: { ... } }');
  }
  return editJobs(env,warn,(get,put) => {
    const ts = isoNow(now);
    let updatedCount = 0;
    let skippedCount = 0;

    for (const [rawId, rawVal] of Object.entries(map)) {
      const id = String(rawId || '').trim();
      const status = typeof rawVal === 'string' ? rawVal : rawVal?.status;
      const note = typeof rawVal === 'object' && rawVal !== null ? rawVal.note : undefined;
      if (!id || !VALID_STATUSES.includes(status)) {
        skippedCount++;
        continue;
      }
      const prev = get(id) || {
        id,
        title: '',
        company: '',
        salary: '',
        city: '',
        url: detailUrl(id),
        firstSeenAt: ts,
        lastSeenAt: ts,
      };
      const next = {
        ...prev,
        status,
        note: note !== undefined ? String(note) : (prev.note || ''),
        updatedAt: ts,
      };
      put(id,next);
      updatedCount++;
    }
    return { updatedCount, skippedCount };
  });
}

export function getTrackerStats(tracker) {
  const counts = { total: 0, seen: 0, applied: 0, ignored: 0, interview: 0, pending: 0 };
  for (const item of Object.values(tracker?.jobs || {})) {
    counts.total++;
    const st = VALID_STATUSES.includes(item?.status) ? item.status : 'seen';
    counts[st]++;
  }
  return counts;
}

export function listTrackedJobs(tracker, { status = null, limit = 50 } = {}) {
  const all = Object.values(tracker?.jobs || {});
  const filtered = status ? all.filter((j) => j.status === status) : all;
  filtered.sort((a, b) => String(b.updatedAt || b.lastSeenAt || '').localeCompare(String(a.updatedAt || a.lastSeenAt || '')));
  return filtered.slice(0, Math.max(1, Number(limit || 50)));
}
