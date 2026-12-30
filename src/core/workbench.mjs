import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './paths.mjs';
import { withDatabase } from './database.mjs';
import { canFollow, isClosed, isDeliveryOnly, isOffer, localDay, stageName } from './workbench-model.mjs';

export class WorkbenchError extends Error {}
const check = (ok, message) => { if (!ok) throw new WorkbenchError(message); };
const directory = env => join(dataDir(env),'workbench');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const manualKey = key => typeof key === 'string' && key.startsWith('manual-') && uuid.test(key.slice(7));
export const bossKey = id => 'boss-' + createHash('sha256').update(id).digest('hex');
const jobUrl = id => 'https://www.zhipin.com/job_detail/' + encodeURIComponent(id) + '.html';
const file = (env,key) => join(directory(env),key + '.json');

function text(value, label, max, required=false) {
  if (value == null) value = '';
  check(typeof value === 'string' && !value.includes('\0') && value.trim().length <= max, label + '请填写 ' + max + ' 字以内的文字');
  check(!required || value.trim(), '请填写' + label);
  return value.trim();
}
function validDate(day) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) return false;
  const time = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === day;
}

function manualFields(data) {
  const url = text(data.url,'岗位链接',2048);
  if (url) {
    let parsed;
    try { parsed = new URL(url); } catch { /* invalid */ }
    check(parsed && /^https?:\/\//i.test(url) && !parsed.username && !parsed.password,
      '请填写完整的 http 或 https 岗位链接，也可以留空');
  }
  return { company:text(data.company,'公司名称',120,true), title:text(data.title,'岗位名称',160,true),
    channel:text(data.channel,'投递渠道',60,true), city:text(data.city,'工作地点',100),
    salary:text(data.salary,'薪资',100), url };
}

function importedFields(data,jobId) {
  return { imported:true, jobId, channel:'BOSS 自动导入', url:jobUrl(jobId),
    company:text(data.company,'公司名称',120,true), title:text(data.title,'岗位名称',160),
    city:text(data.city,'工作地点',100), salary:text(data.salary,'薪资',100) };
}

function progress(data,optionalDate=false) {
  const stage = text(data.stage,'进度',20,true);
  check(stageName(stage) && !isDeliveryOnly(stage),'请选择有效的求职进度');
  const failedAt = stage === 'failed' ? text(data.failedAt,'未通过环节',20) : '';
  check(!failedAt || (stageName(failedAt) && !isDeliveryOnly(failedAt) && !isClosed(failedAt) && !isOffer(failedAt)),
    '请选择有效的未通过环节');
  const appliedOn = text(data.appliedOn,'投递日期',10,!optionalDate);
  check(!appliedOn || validDate(appliedOn),'请填写有效的投递日期');
  const nextAt = isClosed(stage) ? '' : text(data.nextAt,'下次安排时间',16);
  check(!nextAt || (validDate(nextAt.slice(0,10)) && /^T([01]\d|2[0-3]):[0-5]\d$/.test(nextAt.slice(10))),
    '请填写有效的下次安排时间');
  check(data.archived === undefined || typeof data.archived === 'boolean','归档状态无效');
  return { appliedOn, stage, failedAt, reason:stage === 'failed' ? text(data.reason,'未通过原因',300) || '原因未知' : '',
    nextAt, nextAction:isClosed(stage) ? '' : text(data.nextAction,'下次安排',200),
    note:text(data.note,'备注与复盘',5000), jobType:text(data.jobType,'岗位性质',40), archived:!!data.archived };
}

const records = `SELECT w.id,w.body,w.event_count,
  (SELECT json_group_array(json(e.body)) FROM
    (SELECT body FROM workbench_events WHERE id=w.id ORDER BY seq) e) AS timeline
  FROM workbench w`;

function decode(key,row) {
  try {
    const value = JSON.parse(row.body);
    if (row.timeline !== undefined) {
      value.events = JSON.parse(row.timeline);
      check(value.events.length === row.event_count,'进度历史不完整');
    }
    check(value?.version === 1 && value.key === key && uuid.test(value.revision) && Array.isArray(value.events) &&
      value.events.length && Number.isFinite(Date.parse(value.updatedAt)), '记录格式错误');
    const imported = value.imported === true;
    if (imported) check(typeof value.jobId === 'string' && value.jobId && key === bossKey(value.jobId),'岗位编号不一致');
    const events = value.events.map(e => {
      check(typeof e.at === 'string' && Number.isFinite(Date.parse(e.at)),'进度历史格式错误');
      return eventFor(e.at,progress({...e,appliedOn:value.appliedOn},imported));
    });
    const fields = { ...(manualKey(key) && manualFields(value)), ...(imported && importedFields(value,value.jobId)),
      ...progress(value,imported) };
    check(events.at(-1).stage === fields.stage && events.at(-1).archived === fields.archived,'进度历史不一致');
    return { key, revision:value.revision, updatedAt:value.updatedAt, ...fields, events };
  } catch {
    const location = row.timeline === undefined ? 'workbench/' + key + '.json' : '数据库中的工作台记录 ' + key;
    throw new WorkbenchError('无法读取投递工作台记录，请检查本机' + location + '，原文件已保留');
  }
}

function read(env,key,db) {
  if (db) {
    const row = db.prepare(records + ' WHERE w.id=?').get(key);
    return row ? decode(key,row) : null;
  }
  try { return decode(key,{body:readFileSync(file(env,key),'utf8')}); }
  catch (err) {
    if (err.code === 'ENOENT') return null;
    if (err instanceof WorkbenchError) throw err;
    throw new WorkbenchError('无法读取投递工作台记录，请检查本机 workbench/' + key + '.json，原文件已保留');
  }
}

// Read only the given job, including when verifying an in-flight follow-up.
// No manual record, even one named “BOSS 直聘”, can affect a real conversation.
function blocked(readRow) {
  try {
    const row = readRow();
    if (row && !canFollow(row)) return '投递工作台已标记「' + (row.archived ? '已归档' : stageName(row.stage)) + '」，已排除跟进';
    return '';
  } catch { return '无法核实投递工作台进度，已排除跟进'; }
}
export function workbenchBlock(env,jobId) {
  if (!jobId) return '';
  return blocked(() => withDatabase(env,db => read(env,bossKey(jobId),db)));
}

// For a single inbox/preview pass only. Delivery always calls workbenchBlock
// again, inside its own reservation transaction.
export function workbenchBlocks(env,jobIds) {
  const ids = new Map([...new Set(jobIds.filter(Boolean))].map(id=>[bossKey(id),id]));
  if (!ids.size) return new Map();
  return withDatabase(env,db=>{
    if (!db) return new Map([...ids.values()].map(id=>[id,workbenchBlock(env,id)]));
    const matches = db.prepare(records+' WHERE w.id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...ids.keys()]));
    return new Map(matches.map(row=>[ids.get(row.id),blocked(()=>decode(row.id,row))]));
  });
}

function fromBoss(job) {
  const key = bossKey(job.id);
  const stage = job.status;
  return { key, manual:false, revision:'', channel:'BOSS 直聘', jobId:job.id, company:job.company, title:job.title,
    city:job.area || job.city, salary:job.salary, url:jobUrl(job.id),
    status:job.status, greetingProgress:job.greetingProgress, stage, updatedAt:job.updatedAt,
    appliedOn:localDay(new Date(job.updatedAt)), archived:false, events:[] };
}

export function listWorkbench(env,jobs,onDamaged,keys) {
  const savedRows = withDatabase(env,db => {
    if (db) return keys ? db.prepare(records+' WHERE w.id IN (SELECT value FROM json_each(?))').all(JSON.stringify(keys))
      : db.prepare(records).all();
    try {
      return readdirSync(directory(env)).filter(name=>name.endsWith('.json')).map(name=>({id:name.slice(0,-5)}));
    } catch (err) { if (err.code !== 'ENOENT') throw err; return []; }
  });
  const rows = new Map(jobs.filter(job => job.id && stageName(job.status)).map(job => {
    const row = fromBoss(job);
    return [row.key,row];
  }));
  for (const row of savedRows) {
    const key = row.id;
    const original = rows.get(key);
    if (!original && !manualKey(key) && !/^boss-[a-f0-9]{64}$/.test(key)) continue;
    let saved;
    try { saved = row.body === undefined ? read(env,key,null) : decode(key,row); }
    catch (err) {
      if (!(err instanceof WorkbenchError) || !onDamaged) throw err;
      onDamaged(err.message,key);
      rows.delete(key);
      continue;
    }
    if (!saved || (!original && !manualKey(key) && !saved.imported)) continue;
    // If an external import marks a contact uncertain, always surface that
    // warning. Its saved career history remains intact.
    rows.set(key, original ? { ...original, ...saved,
      ...(isDeliveryOnly(original.status) && {stage:original.status}) } : { ...saved, manual:manualKey(key) });
  }
  return [...rows.values()].sort((a,b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

function eventFor(at,{stage,failedAt,reason,note,nextAt,nextAction,archived}) {
  return {at,stage,failedAt,reason,note,nextAt,nextAction,archived};
}

// The revision check, current state and new timeline event are one transaction.
// The original delivery receipt and first-contact markers stay independent.
export function saveWorkbench(env,data,history) {
  const { key, revision } = data;
  const manual = manualKey(key);
  check(manual || (typeof key === 'string' && /^boss-[a-f0-9]{64}$/.test(key)), '投递记录编号无效');
  return withDatabase(env,db => {
    const build = () => {
      const old = read(env,key,db);
      if (!manual) {
        const indexed = old?.jobId || db?.prepare('SELECT job FROM workbench_index WHERE id=?').get(key)?.job;
        // The hint only narrows the lookup. Recheck the source receipt in the
        // same write transaction, never authorize edits from the index.
        const job = history(indexed && bossKey(indexed)===key ? [indexed] : undefined)
          .find(j => j.id && bossKey(j.id) === key);
        check(job ? ['applied','interview'].includes(job.status) : old?.imported,
          '该 BOSS 记录尚未确认投递或已变化，请刷新后核实');
      }
      check(revision === (old?.revision || ''), '这条记录已在其他窗口更新，请刷新工作台后再编辑');
      const fields = { ...(manual && manualFields(data)), ...(old?.imported && importedFields({...old,...data},old.jobId)),
        ...progress(data,old?.imported) };
      if (old && Object.keys(fields).every(field => old[field] === fields[field])) return null;
      const updatedAt = new Date().toISOString();
      const event = eventFor(updatedAt,fields);
      const row = { version:1, key, revision:randomUUID(), updatedAt, ...fields, events:[...(old?.events || []), event] };
      return row;
    };
    if (!db) return saveLegacy(env,key,revision,build);
    const row = build();
    if (!row) return {key,revision};
    const {events,...record} = row;
    db.prepare('INSERT INTO workbench VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,event_count=excluded.event_count')
      .run(key,JSON.stringify(record),events.length);
    db.prepare('INSERT INTO workbench_events VALUES (?,?,?)').run(key,events.length,JSON.stringify(events.at(-1)));
    return {key,revision:row.revision};
  }, {write:true});
}

// Imported conversations are independent workbench records. They never create a
// delivery receipt, increment usage or modify a first-contact reservation.
export function insertImportedJobs(env,positions,history) {
  return withDatabase(env,db=>{
    const index = existingPositions(env,history);
    const put = db?.prepare('INSERT INTO workbench VALUES (?,?,1)');
    const append = db?.prepare('INSERT INTO workbench_events VALUES (?,1,?)');
    const exists = db?.prepare('SELECT 1 FROM workbench WHERE id=?');
    let added = 0;
    for (const position of positions) {
      const {jobId,appliedOn} = position;
      const key = bossKey(jobId);
      if (index.ids.has(jobId) || index.matchesManual(position) || exists?.get(key)) continue;
      const at = new Date().toISOString();
      const fields = progress({stage:'applied',appliedOn},true);
      const row = {version:1,key,revision:randomUUID(),updatedAt:at,...importedFields(position,jobId),...fields};
      const event = eventFor(at,fields);
      if (db) {
        put.run(key,JSON.stringify(row));
        append.run(key,JSON.stringify(event));
      } else {
        // Recheck under the same exclusive writer guard as an ordinary edit.
        const saved = saveLegacy(env,key,'',()=>read(env,key,null) ? null : {...row,events:[event]});
        if (!saved.revision) continue;
      }
      index.ids.add(jobId);
      added++;
    }
    return added;
  },{write:true});
}

function linkedJobId(url) {
  try {
    const parsed = new URL(url);
    if (!/(^|\.)zhipin\.com$/i.test(parsed.hostname)) return '';
    const match = /^\/job_detail\/([^/]+)\.html\/?$/.exec(parsed.pathname);
    return match ? decodeURIComponent(match[1]) : '';
  } catch { return ''; }
}

// The Web list has already resolved duplicate sources, unsafe URLs and legacy
// records. Reuse that result only while current. A dirty or damaged index
// always takes the original validated path, including at commit time.
export function existingPositions(env,history) {
  return withDatabase(env,db=>{
    if (db && !db.prepare('SELECT 1 FROM workbench_dirty LIMIT 1').get() &&
        !db.prepare('SELECT 1 FROM workbench_index WHERE error IS NOT NULL LIMIT 1').get()) {
      const manual=db.prepare(`SELECT json_extract(card,'$.company') AS company,
        json_extract(card,'$.city') AS city,json_extract(card,'$.title') AS title,
        json_extract(card,'$.url') AS url FROM workbench_index WHERE origin='manual'`).all();
      const index=workbenchIndex(manual.map(row=>({...row,manual:true})));
      for(const {job} of db.prepare('SELECT job FROM workbench_index WHERE job IS NOT NULL').all()) index.ids.add(job);
      return index;
    }
    return workbenchIndex(listWorkbench(env,history()));
  });
}

export function workbenchIndex(rows) {
  const ids = new Set(), byName = new Map();
  const normalize = value => (value || '').normalize('NFKC').replace(/\s/g,'').toLowerCase();
  const signature = row => JSON.stringify([normalize(row.company),normalize(row.title)]);
  for (const row of rows) {
    const id = row.jobId || linkedJobId(row.url);
    if (id) ids.add(id);
    else if (row.manual && row.company && row.title) {
      const key = signature(row);
      if (!byName.has(key)) byName.set(key,new Set());
      byName.get(key).add(normalize(row.city));
    }
  }
  return {ids,matchesManual(row) {
    const cities = byName.get(signature(row));
    return !!cities && (!row.city || cities.has('') || cities.has(normalize(row.city)));
  }};
}

function saveLegacy(env,key,revision,build) {
  const path = file(env,key);
  const temp = path + '.writing';
  mkdirSync(directory(env),{recursive:true});
  try { writeFileSync(temp,'',{flag:'wx',mode:0o600}); }
  catch (err) {
    if (err.code === 'EEXIST') throw new WorkbenchError('这条记录正在保存，请刷新后重试。若问题持续，请检查 workbench 目录中的 .writing 文件');
    throw err;
  }
  let replaced = false;
  try {
    const row = build();
    if (!row) return {key,revision};
    writeFileSync(temp, JSON.stringify(row,null,2) + '\n');
    renameSync(temp,path);
    replaced = true;
    return { key, revision:row.revision };
  } finally {
    // After rename a different process may already own the same temp path.
    if (!replaced) rmSync(temp,{force:true});
  }
}
