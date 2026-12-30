import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import { dataDir } from './paths.mjs';
import { applyOwner } from './apply-lock.mjs';
import { migrations, StorageError } from './storage-migrations.mjs';

export { StorageError };
export const databaseFile = env => join(dataDir(env), 'boss-agent.sqlite');
const applicationId = 0x424a4f42; // BJOB
const sessions = new Map();
const interactive = new AsyncLocalStorage();
export const storageBusy = err => err instanceof StorageError && [5,6].includes(err.cause?.errcode);

// Only call for repeatable local reads or a single transactional edit. Do not
// replay browser operations, reservations, queued actions or remote requests.
// Each attempt closes its connection before yielding to other Web requests.
export async function retryLocalStorage(operation,{timeout=10000,cancelled=()=>false}={}) {
  const end=performance.now()+timeout;
  let pause=20;
  for (;;) {
    try { return await interactive.run(true,operation); }
    catch (err) {
      const left=end-performance.now();
      if (!storageBusy(err) || left<=0 || cancelled()) throw err;
      await delay(Math.min(left,pause));
      if (cancelled()) throw err;
      pause=Math.min(pause*2,200);
    }
  }
}
const unavailable = '本机已有 SQLite 数据，请使用支持 node:sqlite 的 Node.js（建议 24）启动。为避免读取过期记录，已停止操作';
const missing = '已迁移的本地数据库缺失或不完整，请停止服务并从备份恢复整个数据目录，勿删除防重记录';
const newer = '本地数据库由更新版本创建，请先升级程序，已停止操作';

// Diagnostics must remain available even when normal reads are blocked. Never
// initialize a profile, attempt to upgrade it or expose business data here.
export function storageStatus(env) {
  const file = databaseFile(env);
  const ready = existsSync(file+'.ready');
  const {DatabaseSync} = process.getBuiltinModule?.('node:sqlite') || {};
  if (!existsSync(file)) {
    if (ready) return {mode:'error',message:missing};
    return {mode:DatabaseSync ? 'pending' : 'json'};
  }
  if (!DatabaseSync) return {mode:'error',message:unavailable};
  let db;
  try {
    db = new DatabaseSync(file,{readOnly:true});
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (!version && !ready) return {mode:'error',message:'本机数据迁移尚未完成，请查看本次报错，修复后重新打开投递工作台'};
    if (version > migrations.length) return {mode:'error',message:newer};
    if (!version || db.prepare('PRAGMA application_id').get().application_id !== applicationId) throw Error();
    if (version < migrations.length || !ready) return {mode:'pending'};
    const imported = {};
    const keys = ['jobs','workbench','events','tasks','followups','contacts','images','queue','steps'];
    for (const row of db.prepare('SELECT counts FROM migrations ORDER BY version').all()) {
      const counts = JSON.parse(row.counts);
      for (const key of keys) if (Number.isSafeInteger(counts[key]) && counts[key] >= 0) imported[key] = counts[key];
    }
    return {mode:'sqlite',imported};
  } catch { return {mode:'error',message:'无法核实本机数据库，请检查文件、权限和备份，勿手动清除防重记录'}; }
  finally { db?.close(); }
}

function transaction(session, fn) {
  if (session.writing) return fn(session.db);
  const { db } = session;
  db.exec('BEGIN IMMEDIATE');
  session.writing = true;
  try {
    const value = fn(db);
    db.exec('COMMIT');
    return value;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* SQLite can roll back automatically. */ }
    throw err;
  } finally { session.writing = false; }
}

function prepare(session, env, stamp) {
  const { db } = session;
  db.exec('PRAGMA busy_timeout = '+(interactive.getStore() ? 15 : 10000)+'; PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL');
  const version = () => db.prepare('PRAGMA user_version').get().user_version;
  const check = n => {
    if (n > migrations.length) throw new StorageError(newer);
    if (n && db.prepare('PRAGMA application_id').get().application_id !== applicationId) throw new StorageError(missing);
  };
  const initial = version();
  check(initial);
  if (initial < migrations.length) {
    transaction(session, () => {
      // Another Web / MCP / CLI process may have initialized this profile while we waited.
      const current = version();
      check(current);
      if (current === migrations.length) return;
      if (!current && (existsSync(stamp) || db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get())) {
        throw new StorageError(missing);
      }
      const owner = applyOwner(env);
      if (owner && !owner.dead && owner.pid !== process.pid) {
        throw new StorageError('本机有其他进程在投递或跟进，请等任务结束并关闭旧版服务，再迁移数据');
      }
      db.exec('PRAGMA application_id = ' + applicationId);
      db.exec('CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, counts TEXT NOT NULL)');
      for (let i = current; i < migrations.length; i++) {
        const counts = migrations[i](db, dataDir(env));
        db.prepare('INSERT INTO migrations VALUES (?, ?, ?)').run(i + 1, new Date().toISOString(), JSON.stringify(counts));
      }
      db.exec('PRAGMA user_version = ' + migrations.length);
    });
  }
  // The stamp also distinguishes a lost database from a new profile. Write it
  // before the first business operation, never before the import has committed.
  if (!existsSync(stamp)) {
    try { writeFileSync(stamp, 'boss-agent.sqlite\n', { flag:'wx', mode:0o600 }); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
}

// Synchronous scopes share one connection, including a nested reservation and
// its status update. Never hold a lock across an await or a browser operation.
export function withDatabase(env, fn, { write = false } = {}) {
  const file = resolve(databaseFile(env));
  const nested = sessions.get(file);
  if (nested) return write ? transaction(nested, fn) : fn(nested.db);
  const stamp = file + '.ready';
  const { DatabaseSync } = process.getBuiltinModule?.('node:sqlite') || {};
  if (!DatabaseSync) {
    if (existsSync(file) || existsSync(stamp)) throw new StorageError(unavailable);
    return fn(null);
  }
  let db;
  try {
    if (!existsSync(file)) {
      if (existsSync(stamp)) throw new StorageError(missing);
      // An empty profile can be previewed without creating any files.
      if (!write && !['tracker.json','workbench','first-contacts','image-attempts','tasks',
        'chats/followups','chats/followup-task/queue.json'].some(name => existsSync(join(dataDir(env),name)))) return fn(null);
      mkdirSync(dataDir(env), { recursive:true });
      try { closeSync(openSync(file, 'wx', 0o600)); }
      catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
    db = new DatabaseSync(file);
    const session = { db, writing:false };
    prepare(session, env, stamp);
    sessions.set(file, session);
    return write ? transaction(session, fn) : fn(db);
  } catch (err) {
    if (err?.code === 'ERR_SQLITE_ERROR') {
      const reason = [5,6].includes(err.errcode) ? '数据库正忙，请稍后再试' :
        '本地数据库读写失败，请检查磁盘空间、权限或备份。为避免重复发送，未切换到旧文件';
      throw new StorageError(reason, { cause:err });
    }
    throw err;
  } finally {
    sessions.delete(file);
    db?.close();
  }
}
