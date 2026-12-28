import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './paths.mjs';
import { currentTrace, failure, record } from './diagnostics.mjs';

// Only the component which checked the live page can declare an item safe
// to abandon. A timeout message or an arbitrary error is never sufficient.
export class ItemError extends Error {}
// This distinct type is issued *after* a reservation, only after an
// independent read of the original conversation and account.
export class ItemReceiptError extends Error {}
export class ExceptionSettingsError extends Error {}

const defaults = {stopAfter:3,remindAfter:50};
const settingsFile = 'task-exceptions.json';
const countFile = 'task-exception-count.json';
const valid = n => Number.isSafeInteger(n) && n >= 0;
const threshold = n => valid(n) && n <= 9999;

function read(env, name, fallback, validate) {
  try {
    const data = JSON.parse(readFileSync(join(dataDir(env),name),'utf8'));
    if (!validate(data)) throw new Error('无效的异常设置或计数');
    return data;
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    failure('exceptions.read',err);
    return {...fallback,damaged:true};
  }
}

function save(env, name, value) {
  const file = join(dataDir(env),name);
  const tmp = file + '.' + randomUUID() + '.tmp';
  mkdirSync(dataDir(env),{recursive:true});
  try {
    writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});
    renameSync(tmp,file);
  } finally { rmSync(tmp,{force:true}); }
}

// Keep the single writer's total separate from the user's reviewed watermark.
// An old tab acknowledging a notice must never erase a newer failure.
const counter = env => read(env,countFile,{total:0},v=>valid(v?.total));
const settings = env => read(env,settingsFile,{...defaults,reviewed:0},
  v=>threshold(v?.stopAfter) && threshold(v.remindAfter) && valid(v.reviewed));

export function exceptionStatus(env) {
  const policy = settings(env), stats = counter(env);
  const {stopAfter,remindAfter} = policy;
  const unread = Math.max(0,stats.total-policy.reviewed);
  return {stopAfter,remindAfter,total:stats.total,unread,due:remindAfter > 0 && unread >= remindAfter,
    ...(policy.damaged || stats.damaged ? {warning:'本机异常设置或计数文件无法读取，请检查数据目录。任务仍可运行。'} : {})};
}

export function saveExceptionSettings(env,{stopAfter,remindAfter}) {
  if (!threshold(stopAfter) || !threshold(remindAfter)) {
    throw new ExceptionSettingsError('异常次数请填写 0～9999 的整数，填 0 表示关闭对应限制或提醒');
  }
  save(env,settingsFile,{stopAfter,remindAfter,reviewed:settings(env).reviewed});
  return exceptionStatus(env);
}

export function reviewExceptions(env,{total}) {
  const policy = settings(env);
  if (!valid(total) || total > counter(env).total || policy.damaged) {
    throw new ExceptionSettingsError('异常记录已变化，请重新打开异常设置核对');
  }
  if (total > policy.reviewed) save(env,settingsFile,{...policy,reviewed:total});
  return exceptionStatus(env);
}

export function newExceptions({stopAfter}) {
  return {stopAfter:threshold(stopAfter) ? stopAfter : defaults.stopAfter,count:0,critical:0};
}

// Called once at the worker's decision point, never from a status poll,
// a low-level log line, a normal skip, or an interrupted browser request.
export function noteException(env, run, reason, {critical = false} = {}) {
  const stats = run.exceptions ??= newExceptions(settings(env));
  if (critical) stats.critical++;
  else stats.count++;
  stats.trace = currentTrace();
  const stop = !critical && stats.stopAfter > 0 && stats.count >= stats.stopAfter;
  record('task.exception','info',{reason,count:stats.count,total:stats.stopAfter,
    result:critical ? 'critical' : stop ? 'threshold' : 'continue'});
  try {
    const value = counter(env);
    if (!value.damaged) save(env,countFile,{total:value.total+1});
  } catch (err) {
    // Advisory data must never change the delivery decision or block a task.
    failure('exceptions.write',err);
  }
  return stop ? '本次任务累计 ' + stats.count + ' 次异常，已达到停止次数。' + reason : '';
}
