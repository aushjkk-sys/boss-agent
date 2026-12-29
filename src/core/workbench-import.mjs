import { readFollowupInbox } from './followup-page.mjs';
import { localDay } from './workbench-model.mjs';
import { insertImportedJobs, listWorkbench, workbenchIndex, WorkbenchError } from './workbench.mjs';
import { loadTracker } from './tracker.mjs';
import { record } from './diagnostics.mjs';

const clean = (limit,...values) => values.find(v=>typeof v === 'string' && v.trim() &&
  v.trim().length <= limit && !v.includes('\0'))?.trim() || '';

function firstDate(time) {
  if (!Number.isSafeInteger(time)) return '';
  const ms = time < 1e11 ? time*1000 : time;
  return ms >= Date.UTC(2013,0,1) && ms <= Date.now() ? localDay(new Date(ms)) : '';
}

// Do all remote reads before taking a write transaction. Re-read the local
// index at insertion time so edits from another tab win during a long scan.
export async function importWorkbench({env, history, inbox=readFollowupInbox, onProgress, cancelled}) {
  const knownJobs = workbenchIndex(listWorkbench(env,history())).ids;
  const result = await inbox(env,{all:true,checkInitiator:true,resolveCards:true,knownJobs,onProgress,cancelled});
  if (cancelled()) return;
  if (!result?.identity || !Array.isArray(result.items)) throw new WorkbenchError('请先登录 BOSS，再同步历史投递');
  const {items,duplicates=0,pages=0} = result;
  const counts = {total:items.length+duplicates,existing:0,hr:0,unknown:0,duplicates,added:0};
  const positions = new Map();
  const {jobs} = loadTracker(env,{ids:items.filter(e=>e.position).map(e=>e.jobId),
    warn:message=>{throw new WorkbenchError(message);}});
  for (const item of items) {
    const {jobId,position:p,initiator} = item;
    if (knownJobs.has(jobId)) { counts.existing++; continue; }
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
    positions.set(jobId,{jobId,company,appliedOn,title:clean(160,p.title,seen?.title),
      city:clean(100,p.city,seen?.city),salary:clean(100,p.salary,seen?.salary)});
  }
  if (positions.size) counts.added = insertImportedJobs(env,positions.values(),history);
  counts.existing += positions.size - counts.added;
  record('workbench.import','ok',{page:pages,counts});
  return counts;
}
