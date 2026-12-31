import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { dataDir } from '../core/paths.mjs';
import { withDatabase } from '../core/database.mjs';
import { applyOwner } from '../core/apply-lock.mjs';
import { InputError } from './workspace.mjs';
import { check, groupAt, totalGroups } from './task-rules.mjs';

const validId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const activeState = state => ['running','pausing','stopping'].includes(state);

export function createTaskStore(env, now) {
  const dir = join(dataDir(env), 'tasks');
  // Cache only public summaries. Never use these for resume, control or sends.
  const summaries = new Map();
  const location = id => {
    check(typeof id === 'string' && validId.test(id), '无效的任务编号');
    return join(dir, id + '.json');
  };
  function write(task) {
    const path = location(task.id);
    task.updated = now();
    const raw = JSON.stringify(task);
    withDatabase(env,db=>{
      if (db) {
        db.prepare('INSERT INTO application_tasks VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(task.id,raw);
        return;
      }
      mkdirSync(dir, { recursive:true });
      const tmp = path + '.' + randomUUID() + '.tmp';
      try {
        writeFileSync(tmp, raw, { flag:'wx', mode:0o600 });
        renameSync(tmp, path);
      } finally { rmSync(tmp, { force:true }); }
    },{write:true});
  }
  function read(id, owner = applyOwner(env)) {
    const path = location(id);
    return withDatabase(env,db=>decode(id,owner,db ?
      db.prepare('SELECT body FROM application_tasks WHERE id=?').get(id)?.body : readFile(path)));
  }
  function readFile(path) {
    try { return readFileSync(path,'utf8'); } catch { throw new InputError('任务记录无法读取，请核实本机任务文件'); }
  }
  function decode(id,owner,raw) {
    let task;
    try {
      task = JSON.parse(raw);
      if (task?.id !== id || task.schema !== 1 || !task.config?.prefs || !Array.isArray(task.queue) ||
          !Array.isArray(task.log) || !Array.isArray(task.ids) || !Array.isArray(task.signatures)) throw Error();
    } catch { throw new InputError('任务记录无法读取，请核实本机任务数据'); }
    // Restoring the dashboard never re-authorizes a send after a process exit.
    if (activeState(task.state) && (owner?.dead || owner?.taskId !== id)) {
      if (task.pending) {
        task.state = 'stopped';
        task.reason = '上次发起沟通后服务中断，结果待核实，请勿补发';
      } else if (task.state === 'stopping') {
        task.state = 'stopped';
        task.reason = '任务已停止';
      } else {
        task.state = 'paused';
        task.reason = '服务已中断，已保留进度，请确认后继续';
      }
    }
    return task;
  }
  function list() {
    const owner = applyOwner(env);
    const items = [];
    let damaged = 0;
    withDatabase(env,db=>{
      if (db) {
        for (const row of db.prepare('SELECT id,body FROM application_tasks').all()) {
          try { items.push(decode(row.id,owner,row.body)); }
          catch { damaged++; }
        }
      } else if (existsSync(dir)) {
        for (const file of readdirSync(dir)) {
          if (!file.endsWith('.json') || !validId.test(file.slice(0,-5))) continue;
          const id = file.slice(0,-5);
          try { items.push(decode(id,owner,readFile(location(id)))); }
          catch { damaged++; }
        }
      }
    });
    items.sort((a,b) => Number(activeState(b.state)) - Number(activeState(a.state)) || b.updated - a.updated);
    return { items, damaged };
  }
  function dashboard(id,owner,at) {
    return withDatabase(env,db=>{
      if (!db) {
        const {items,damaged}=list();
        const selected=items.find(t=>t.id===id) || items[0];
        return {items:items.map(t=>publicTask(t,owner?.port,at)),damaged,
          task:selected ? publicTask(selected,owner?.port,at,true) : null};
      }
      const items = [], live = new Set();
      let damaged=0;
      // Read the revisions, changed cards and selected checkpoint from one
      // snapshot, even if another dashboard has just taken over a task.
      db.exec('BEGIN');
      try {
        const get = db.prepare('SELECT body FROM application_tasks WHERE id=?');
        for (const {id:key,revision} of db.prepare('SELECT id,revision FROM task_revisions').all()) {
          live.add(key);
          let cached=summaries.get(key);
          if (cached?.revision !== revision || cached.port !== (owner?.taskId===key ? owner.port : null)) {
            const body=get.get(key)?.body;
            let item;
            try { item=publicTask(decode(key,owner,body),owner?.port,at); }
            catch { /* Isolate a corrupt card without hiding other tasks. */ }
            cached={revision,port:owner?.taskId===key ? owner.port : null,item};
            summaries.set(key,cached);
          }
          if (!cached.item) { damaged++; continue; }
          // Countdown belongs to the detailed monitor, not the history token.
          items.push({...cached.item,delayMs:0});
        }
        for (const key of summaries.keys()) if (!live.has(key)) summaries.delete(key);
        items.sort((a,b)=>Number(activeState(b.state))-Number(activeState(a.state)) || b.updated-a.updated);
        const selected=items.find(t=>t.id===id) || items[0];
        const task=selected ? publicTask(decode(selected.id,owner,get.get(selected.id).body),owner?.port,at,true) : null;
        return {items,task,damaged};
      } finally { db.exec('ROLLBACK'); }
    });
  }
  return { write, read, list, dashboard };
}

// Deliberate allowlist. IDs for recruiters, the session fingerprint and the
// private queue never leave the service.
export function publicTask(task, ownerPort, now, details = false) {
  const { id, state, config, created, updated, counts, reason } = task;
  const total = totalGroups(config);
  const group = groupAt(config, Math.min(total - 1, task.group));
  return { id, state, name:config.name, speed:config.speed ?? 'normal', created, updated, counts, reason, total, issue:task.issue,
    exceptions:task.exceptions && {...task.exceptions},
    ...(!details && config.onePerCompany ? {onePerCompany:true} : {}),
    completed:task.group, ...group, page:task.page, left:task.queue.length,
    phase:activeState(state) ? task.phase : '', current:task.current || '',
    delayMs:state === 'running' ? Math.max(0, task.nextAt - now) : 0,
    port:activeState(state) ? ownerPort : null,
    ...(details ? { timing:task.timing && {...task.timing}, config:config.prefs.jobTypeMode === undefined
      ? { ...config, prefs:{ ...config.prefs, jobTypeMode:'strict' } } : config, log:task.log } : {}) };
}
