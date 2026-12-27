import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataDir } from './paths.mjs';
import { applyOwner } from './apply-lock.mjs';
import { FollowupError } from './followup-page.mjs';

// Only the most recent run is resumable. Write its frozen recipients once.
// Each checkpoint then costs one small record, even for thousands of contacts.
export function createFollowupStore(env) {
  const dir = join(dataDir(env),'chats','followup-task');
  const file = join(dir,'queue.json');
  const events = id => join(dir,id + '.jsonl');
  const invalid = () => { throw new FollowupError('跟进任务记录损坏，请检查 chats/followup-task，禁止自动补发'); };
  function read(locked = false) {
    let raw;
    try { raw = readFileSync(file,'utf8'); }
    catch (err) { if (err.code === 'ENOENT') return null; invalid(); }
    try {
      const task = JSON.parse(raw);
      if (task.schema !== 1 || !task.background || !/^[a-f0-9-]{36}$/.test(task.id) ||
          !Array.isArray(task.entries) || !task.entries.length || !task.identity || !task.settings) invalid();
      const lines = readFileSync(events(task.id),'utf8');
      if (lines && !lines.endsWith('\n')) invalid();
      for (const line of lines.split('\n')) {
        if (!line) continue;
        const {rev,state,reason,issue,nextAt,updated,index,entry,processingMs = 0} = JSON.parse(line);
        if (rev !== task.rev + 1 || !['running','paused','done','stopped'].includes(state)) invalid();
        if (entry) {
          const original = task.entries[index];
          if (!original || entry.key !== original.item.key || !Number.isInteger(entry.confirmed) ||
              entry.confirmed < 0 || entry.confirmed > original.total) invalid();
          original.status = entry.status;
          original.confirmed = entry.confirmed;
          original.reason = entry.reason;
          if (entry.latest) Object.assign(original.item,entry.latest);
        }
        Object.assign(task,{rev,state,reason,issue,nextAt,updated,processingMs});
      }
      const owner = locked ? null : applyOwner(env);
      if (owner?.followupId === task.id && !owner.dead) {
        task.external = true;
        task.ownerPort = owner.port;
      } else {
        const attempted = task.entries.find(e => e.status === 'sending');
        if (attempted) {
          attempted.status = 'pending';
          task.state = 'stopped';
          task.reason = attempted.reason = '发送时服务中断，结果待核实，禁止自动补发';
        } else if (task.state === 'running') {
          task.state = 'paused';
          task.reason = '服务曾中断，已保留进度。请核对原账号后继续。';
        }
      }
      return task;
    } catch { invalid(); }
  }
  function create(task, previous) {
    mkdirSync(dir,{recursive:true});
    const temp = file + '.' + randomUUID() + '.tmp';
    const {ticket,token,...queue} = task;
    try {
      writeFileSync(events(task.id),'',{flag:'wx',mode:0o600});
      writeFileSync(temp,JSON.stringify(queue),{flag:'wx',mode:0o600});
      renameSync(temp,file);
    } finally { rmSync(temp,{force:true}); }
    if (previous) {
      // No other task can be running when this lease is held.
      try { rmSync(events(previous.id),{force:true}); } catch { /* old progress is inert */ }
    }
  }
  function save(task, entry) {
    const {state,reason,nextAt,updated,processingMs} = task;
    const event = {rev:task.rev+1,state,reason,issue:task.issue,nextAt,updated,processingMs};
    if (entry) {
      const {key,mid,lastMsg,time,direction,sourcePage} = entry.item;
      event.index = task.entries.indexOf(entry);
      event.entry = {key,status:entry.status,confirmed:entry.confirmed,reason:entry.reason,
        latest:entry.confirmed ? {mid,lastMsg,time,direction,sourcePage} : undefined};
    }
    appendFileSync(events(task.id),JSON.stringify(event)+'\n',{mode:0o600,flush:true});
    task.rev = event.rev;
  }
  return {read,create,save};
}
