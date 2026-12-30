import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './paths.mjs';
import { readFollowupInbox } from './followup-page.mjs';
import { localDay } from './workbench-model.mjs';
import { existingPositions, insertImportedJobs, WorkbenchError } from './workbench.mjs';
import { loadTracker } from './tracker.mjs';
import { record } from './diagnostics.mjs';

const clean = (limit,...values) => values.find(v=>typeof v === 'string' && v.trim() &&
  v.trim().length <= limit && !v.includes('\0'))?.trim() || '';

function firstDate(time) {
  if (!Number.isSafeInteger(time)) return '';
  const ms = time < 1e11 ? time*1000 : time;
  return ms >= Date.UTC(2013,0,1) && ms <= Date.now() ? localDay(new Date(ms)) : '';
}

// This is a replaceable snapshot, not an append-only list. A conflicting
// conversation on a later page must invalidate an earlier candidate.
function prepare(result,index,jobs) {
  if (!result?.identity || !Array.isArray(result.items)) throw new WorkbenchError('请先登录 BOSS，再同步历史投递');
  const {items,duplicates=0,pages=0} = result;
  const counts = {total:items.length+duplicates,existing:0,hr:0,unknown:0,duplicates,added:0};
  const positions = new Map();
  for (const item of items) {
    const {jobId,position:p,initiator} = item;
    if (index.ids.has(jobId)) { counts.existing++; continue; }
    if (item.readError) counts.readErrors = (counts.readErrors || 0) + 1;
    if (initiator === 'hr') { counts.hr++; continue; }
    if (initiator !== 'me' || !p || !clean(256,jobId) || jobId.trim() !== jobId) {
      counts.unknown++;
      continue;
    }
    const seen = Object.hasOwn(jobs,jobId) ? jobs[jobId] : undefined;
    const company = clean(120,item.company,p.company,seen?.company);
    if (!company) { counts.unknown++; continue; }
    const appliedOn = firstDate(p.firstTime);
    const previous = positions.get(jobId);
    if (previous) {
      counts.duplicates++;
      if (appliedOn && (!previous.appliedOn || appliedOn < previous.appliedOn)) previous.appliedOn=appliedOn;
      continue;
    }
    const position = {jobId,company,appliedOn,title:clean(160,p.title,seen?.title),
      city:clean(100,p.city,seen?.city),salary:clean(100,p.salary,seen?.salary)};
    if (index.matchesManual(position)) { counts.existing++; continue; }
    positions.set(jobId,position);
  }
  return {page:pages,counts,positions:[...positions.values()]};
}

const draftFile = env => join(dataDir(env),'workbench-import.pending.json');

function readDraft(env) {
  let saved;
  try { saved = JSON.parse(readFileSync(draftFile(env),'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return; }
  if (saved?.version !== 1 || !/^[a-f0-9-]{36}$/.test(saved.id) || !Array.isArray(saved.positions) ||
      !saved.positions.length || !Number.isSafeInteger(saved.counts?.total) ||
      !saved.positions.every(p=>clean(256,p?.jobId) && clean(120,p.company))) {
    throw new WorkbenchError('无法读取上次同步的临时结果，请检查本机 workbench-import.pending.json，原文件已保留');
  }
  return saved;
}

// The browser only receives summary fields. No transcript, session identity,
// recruiter information or request credentials are written to the draft.
export function pendingImport(env) {
  const draft = readDraft(env);
  if (!draft) return;
  const {id,trace,page,startedAt,counts,positions} = draft;
  return {id,trace,page,startedAt,count:counts.total,pending:positions.length,state:'interrupted'};
}

function saveDraft(env,draft) {
  const path = draftFile(env);
  const temp = path + '.' + randomUUID();
  mkdirSync(dataDir(env),{recursive:true});
  try {
    writeFileSync(temp,JSON.stringify(draft),{flag:'wx',mode:0o600});
    renameSync(temp,path);
  } finally { rmSync(temp,{force:true}); }
}

// The caller holds the shared apply lock. Recheck all current local records
// at insertion time, including edits made while the choice was pending.
function commit(env,history,{page,counts,positions},partial=false) {
  if (positions.length) counts.added = insertImportedJobs(env,positions,history);
  counts.existing += positions.length - counts.added;
  record('workbench.import','ok',{page,counts,result:partial?'partial':'complete'});
  return counts;
}

export function resolveImport(env,history,id,action) {
  const draft = readDraft(env);
  if (!draft || draft.id !== id || !['import','discard'].includes(action)) {
    throw new WorkbenchError('临时结果已变化或已处理，请刷新工作台');
  }
  const counts = action === 'import' ? commit(env,history,draft,true) : undefined;
  rmSync(draftFile(env));
  record('workbench.decision','ok',{runId:id,result:action,count:draft.positions.length});
  return counts;
}

export async function importWorkbench({env, history, inbox=readFollowupInbox, onProgress, cancelled=()=>false,
  id=randomUUID(), trace, startedAt=Date.now()}) {
  if (pendingImport(env)) throw new WorkbenchError('上次同步还有待处理的岗位，请先导入或放弃临时结果');
  const index = existingPositions(env,history);
  const jobs=Object.create(null), checked=new Set();
  let staged = 0, account;
  const snapshot = result => {
    if (account && account !== result?.identity) throw new WorkbenchError('登录账号已变化，请重新同步会话');
    account = result?.identity;
    const ids=[];
    for (const item of result?.items || []) {
      if (!item.position || !item.jobId || index.ids.has(item.jobId) || checked.has(item.jobId)) continue;
      checked.add(item.jobId);
      ids.push(item.jobId);
    }
    if (ids.length) Object.assign(jobs,loadTracker(env,{ids,warn:message=>{throw new WorkbenchError(message);}}).jobs);
    return prepare(result,index,jobs);
  };
  function onCheckpoint(result) {
    const batch = snapshot(result);
    if (batch.positions.length) saveDraft(env,{version:1,id,trace,startedAt,...batch});
    else if (staged) rmSync(draftFile(env),{force:true});
    staged = batch.positions.length;
    onProgress?.({staged});
    record('workbench.checkpoint','ok',{page:batch.page,count:staged,counts:batch.counts});
  }
  const result = await inbox(env,{all:true,checkInitiator:true,resolveCards:true,knownJobs:index.ids,
    onProgress,cancelled,onCheckpoint});
  if (cancelled()) {
    if (result?.identity) onCheckpoint(result);
    record('workbench.cancel','info',{page:result?.pages,count:result?.items?.length,confirmed:staged});
    return;
  }
  const counts = commit(env,history,snapshot(result));
  if (staged) rmSync(draftFile(env),{force:true});
  return counts;
}
