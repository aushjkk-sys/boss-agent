import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './paths.mjs';

const leases = new WeakMap();

// Missing or provably dead owners can be recovered. A legacy, unreadable or
// partially written lock is always treated as busy.
export function applyOwner(env) {
  const path = join(dataDir(env), 'apply.lock');
  let info;
  try { info = JSON.parse(readFileSync(path, 'utf8')); }
  catch (err) { return err.code === 'ENOENT' ? null : { busy: true }; }
  if (!Number.isSafeInteger(info?.pid) || info.pid <= 0) return { busy: true };
  const owner = { pid:info.pid, taskId:info.taskId, port:info.port,
    ...(info.followupId ? { followupId:info.followupId } : {}) };
  try { process.kill(info.pid, 0); }
  catch (err) { if (err.code === 'ESRCH') return { ...owner, dead:true }; }
  return owner;
}

// The background worker holds the same lock as CLI/MCP and manual sends,
// including between pages. A lease can only be reused inside this process.
export function acquireApplyLock(env, { taskId, followupId, port } = {}) {
  const home = dataDir(env);
  mkdirSync(home, { recursive: true });
  const path = join(home, 'apply.lock');
  let fd;
  try {
    if (applyOwner(env)?.dead) {
      // Serialize stale-owner removal and check again. A second dashboard
      // must never remove a lock already reclaimed by the first.
      const recovery = path + '.recover';
      const guard = openSync(recovery, 'wx', 0o600);
      try { if (applyOwner(env)?.dead) unlinkSync(path); }
      finally { closeSync(guard); unlinkSync(recovery); }
    }
    fd = openSync(path, 'wx', 0o600);
  } catch (err) {
    if (err.code === 'EEXIST') throw new Error('已有投递在执行，已停止。请核实运行状态及 apply.lock。');
    throw err;
  }
  try { writeFileSync(fd, JSON.stringify({ pid: process.pid, taskId, followupId, port })); }
  catch (err) { closeSync(fd); unlinkSync(path); throw err; }
  const lease = { release() {
    if (!leases.delete(lease)) return;
    closeSync(fd);
    unlinkSync(path);
  } };
  leases.set(lease, home);
  return lease;
}

export async function withApplyLock(env, task, lease) {
  if (lease && leases.get(lease) === dataDir(env)) return task();
  const own = acquireApplyLock(env);
  try { return await task(); }
  finally { own.release(); }
}
