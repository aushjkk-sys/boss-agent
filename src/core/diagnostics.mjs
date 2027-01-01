import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, createReadStream, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync,
  readSync, unlinkSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { dataDir } from './paths.mjs';
import { abnormalAccess, dateKey } from './safety.mjs';

// This directory is independent of the tracker, message audit and anti-replay files.
// Only pass business fields here. Never serialize a request, CDP payload or environment.
const contexts = new AsyncLocalStorage();
const retentionDays = 14;
const filePattern = /^boss-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const evidencePattern = /^(\d{4}-\d{2}-\d{2})-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:png|json)$/;
const folder = env => resolve(dataDir(env), 'logs');
const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url),'utf8')).version;
const cleanupDates = new Map();
const writeErrors = new Map();
const issue = status => ['error','pending','warn'].includes(status);
const fields = new Set(('runId taskId jobId bossId bossName company title city query page group index step total count round ' +
  'mode speed ai jobTypeMode jobTypes sourceType imageOnly hasImage imageType size width height statusCode transport connected receipt ' +
  'mid previousMid result reason confirmed attempted pending elapsedMs processingMs waitingMs counts delayMs direction history initiator ' +
  'mismatchFields expectedUid actualUid expectedLength inboxLength clickTime messageTime deltaMs ' +
  'pagePath buttonLabel buttonFound hasJd hasComposer hasDialog imageStatus greetingAttempted attemptedCount contactClicked ' +
  'error errorCode errorName stack cause advice code exitCode').split(' '));

function pick(details) {
  const output = {};
  for (const [key,value] of Object.entries(details || {})) {
    if (!fields.has(key) || value == null) continue;
    if (typeof value === 'string') output[key] = value.slice(0,key === 'stack' ? 6000 : 2000);
    else if (typeof value === 'boolean' || Number.isFinite(value)) output[key] = value;
    else if (key === 'counts' && typeof value === 'object') {
      output.counts = Object.fromEntries(Object.entries(value).filter(([,v])=>Number.isSafeInteger(v)));
      if (value.pictures && typeof value.pictures === 'object') {
        output.counts.pictures = Object.fromEntries(['sent','skipped','pending','failed','notStarted']
          .filter(k=>Number.isSafeInteger(value.pictures[k])).map(k=>[k,value.pictures[k]]));
      }
    }
  }
  return output;
}

function firstDay(now, days = retentionDays) {
  const date = new Date(now);
  date.setDate(date.getDate() - days + 1);
  return dateKey(date);
}

function unsafeFile(file) {
  try {
    const stat = lstatSync(file);
    return !stat.isFile() || stat.nlink !== 1;
  } catch (err) { if (err.code !== 'ENOENT') throw err; return false; }
}

function expireFiles(dir,pattern,cutoff) {
  for (const item of readdirSync(dir,{withFileTypes:true})) {
    const match = pattern.exec(item.name);
    if (!item.isFile() || !match || match[1] >= cutoff) continue;
    const old = join(dir,item.name);
    if (!unsafeFile(old)) {
      try { unlinkSync(old); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
  }
}

function append(dir, entry, date) {
  const day = dateKey(date);
  mkdirSync(dir, { recursive:true, mode:0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error('日志目录不是普通目录');
  const file = join(dir, 'boss-' + day + '.jsonl');
  if (unsafeFile(file)) throw new Error('日志目标不是普通文件');
  appendFileSync(file, JSON.stringify(entry) + '\n', {mode:0o600});
  if (cleanupDates.get(dir) === day) return;
  const cutoff = firstDay(date);
  expireFiles(dir,filePattern,cutoff);
  const notices = join(dir,'notices');
  if (lstatSync(notices,{throwIfNoEntry:false})?.isDirectory()) expireFiles(notices,evidencePattern,cutoff);
  cleanupDates.set(dir,day);
}

export function currentTrace() { return contexts.getStore()?.trace; }

// Unlike the diagnostics panel's bounded tail, migration needs every retained
// confirmation. Stream once per inbox, never open a user-supplied path.
export async function* followupReceipts(env, cancelled) {
  const dir = folder(env);
  if (!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) return;
  for (const name of readdirSync(dir).filter(n=>filePattern.test(n)).sort()) {
    const file = join(dir,name);
    if (unsafeFile(file)) continue;
    const stream = createReadStream(file,{encoding:'utf8'});
    try {
      for await (const line of createInterface({input:stream,crlfDelay:Infinity})) {
        if (cancelled()) return;
        if (!line.includes('followup.confirmed')) continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        if (row?.schema === 1 && row.stage === 'followup.confirmed' && row.status === 'ok' &&
            row.operation === 'followups/next' && ['worker','web'].includes(row.source)) yield row;
      }
    } finally { stream.destroy(); }
  }
}

export function identify(details) {
  const ctx = contexts.getStore();
  if (ctx) Object.assign(ctx.details, pick(details));
}

export function identifyJob(job) {
  const ctx = contexts.getStore();
  if (!ctx) return;
  for (const key of ['jobId','bossId','bossName','title','company','city']) delete ctx.details[key];
  if (job) identify({jobId:job.jobId || job.id, bossId:job.bossId, bossName:job.bossName,
    title:job.title, company:job.company, city:job.city});
}

export function record(stage, status = 'ok', details = {}) {
  const ctx = contexts.getStore();
  if (!ctx) return;
  try {
    const now = new Date();
    const entry = {schema:1, at:now.toISOString(), source:ctx.source, operation:ctx.operation, trace:ctx.trace,
      stage, status, ms:Math.max(0,now.getTime() - ctx.start), ...ctx.details, ...pick(details)};
    if (stage === 'start' || issue(status)) Object.assign(entry,{version, node:process.version, platform:process.platform});
    append(ctx.dir,entry,now);
    writeErrors.delete(ctx.dir);
    if (issue(status)) ctx.lastIssue = entry;
  } catch (err) {
    // Logging must not change delivery, reservation, user feedback or exit codes.
    writeErrors.set(ctx.dir, String(err?.message || err));
  }
}

export function classifyFailure(message) {
  if (/正在使用专用浏览器|浏览器正忙|浏览器正在处理|浏览器正在执行|正在使用浏览器/.test(message)) return 'browser_busy';
  if (/任务不存在|任务记录无法读取|本次同步已失效/.test(message)) return 'stale_run';
  if (/ai-config\.json|AI 请求|AI 服务|API 密钥|AI 配置|模型名称/.test(message)) return 'ai';
  if (/安全验证|风控|滑块|操作频繁|频繁操作/.test(message) || abnormalAccess(message)) return 'platform_verification';
  if (/平台当日沟通|沟通人数上限|今日上限|最后一次沟通|明天再试/.test(message)) return 'platform_limit';
  if (/弹窗需要人工核对/.test(message)) return 'platform_dialog';
  if (/账号已|登录|身份已/.test(message)) return 'session';
  if (/聊天连接|socket (?:closed|error)|ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed/i.test(message)) return 'connection';
  if (/超时|timeout|timed out/i.test(message)) return 'timeout';
  if (/回执|未能确认|待核实|无法确认点击|人工核实/.test(message)) return 'unconfirmed';
  if (/图片选择器|选图|图片入口|选择单张/.test(message)) return 'image_picker';
  if (/首聊会话|空白首聊|首聊历史|空白招呼框|已进入沟通或页面已变化/.test(message)) return 'greeting_surface';
  if (/已变化|不一致|曾回复|已回复|不符|草稿/.test(message)) return 'state_changed';
  if (/AI |模型|DEEPSEEK|model unavailable/.test(message)) return 'ai';
  if (/EACCES|ENOSPC|EPERM|EROFS|文件权限/.test(message)) return 'filesystem';
  return 'exception';
}

const guidance = {
  browser_busy:'请等待当前操作结束，或先在对应任务中暂停，再进行下一项操作',
  stale_run:'请重新打开任务列表核对本机记录，不要重复提交发送请求',
  platform_verification:'请先在专用浏览器查看平台提示，暂停自动操作',
  platform_limit:'已遇到平台限制，请停止本轮操作并以平台提示为准',
  platform_dialog:'请在专用窗口核对提示，弹窗文字及可用截图保存在本机日志的 notices 目录',
  session:'请核对专用 Chrome 中的登录状态和账号',
  connection:'请检查专用浏览器和网络连接，核对断开前的最后一步',
  timeout:'请核对超时前的最后一步和操作回执',
  unconfirmed:'请在原会话和防重记录中核实结果，避免重复发送',
  image_picker:'请在专用浏览器核对聊天窗口和图片入口是否可用',
  greeting_surface:'请按 trace 查看 greeting.surface、会话核验和发送记录，核实 BOSS 原会话，勿补发',
  state_changed:'请核对会话、岗位和本地草稿是否已变化',
  ai:'请检查模型配置和服务响应',
  filesystem:'请检查数据目录权限和磁盘空间',
};

// Connection checks are quiet and may run in multiple dashboards. Keep one
// warning per observed challenge, independently of task failure counters.
const verificationActive = new Set();
export function recordLoginState(state) {
  const ctx = contexts.getStore();
  if (!ctx) return;
  if (['signedIn','expired','guest','closed'].includes(state)) verificationActive.delete(ctx.dir);
  if (state !== 'verify' || verificationActive.has(ctx.dir)) return;
  const reason = ctx.details.sourceType === 'abnormal_access' ?
    'BOSS 安全验证提示账号可能存在异常访问行为' : 'BOSS 要求安全验证';
  record('platform.verification','warn',{code:'platform_verification',
    reason:reason+'，请在专用窗口完成验证后刷新登录状态'});
  if (ctx.lastIssue?.stage === 'platform.verification') verificationActive.add(ctx.dir);
}

export function failure(stage, err, details = {}) {
  if (!contexts.getStore()) return;
  const pending = !!details.pending;
  const message = String(err?.message || err);
  const code = classifyFailure(message);
  record(stage, pending ? 'pending' : (details.warning || code === 'browser_busy' ? 'warn' : 'error'), {
    error: message, code, advice:guidance[code], errorCode:err?.code, errorName:err?.name,
    stack:err?.stack, cause:err?.cause?.message || err?.cause, ...details,
    ...(pending ? {advice:details.greetingAttempted === false ?
      '已尝试发起沟通，尚未尝试自定义消息。请核实原会话，禁止自动补发' :
      '可能已经发出，请检查 BOSS 原会话及防重记录，禁止自动补发'} : {}),
  });
}

// A fresh context for every request and background step prevents concurrent
// tabs or a long-running timer from inheriting another operation's identifiers.
export function diagnosticScope(env, source, operation, work, { quiet = false, ...details } = {}) {
  const ctx = {dir:folder(env),source,operation,trace:randomUUID(),start:Date.now(),details:pick(details)};
  return contexts.run(ctx, async () => {
    if (!quiet) record('start','start');
    try {
      const value = await work(ctx);
      if (!quiet && !ctx.lastIssue) record('end','ok');
      return value;
    } catch (err) {
      if (!ctx.lastIssue || ctx.lastIssue.status === 'warn') failure('exception',err);
      throw err;
    }
  });
}

// A bounded tail keeps both local HTTP and CLI reads cheap even after long runs.
// Never take a filename from a request or follow a link to another data file.
function readTail(file, budget) {
  if (unsafeFile(file)) return {lines:[],bytes:0};
  const fd = openSync(file,'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) return {lines:[],bytes:0};
    const bytes = Math.min(stat.size,budget);
    const buffer = Buffer.alloc(bytes);
    const length = readSync(fd,buffer,0,bytes,stat.size-bytes);
    const lines = buffer.toString('utf8',0,length).split('\n');
    if (bytes < stat.size) lines.shift();
    return {lines,bytes};
  } finally { closeSync(fd); }
}

function logResult(env) {
  const dir = folder(env);
  return {dir, retentionDays, version, node:process.version, platform:process.platform, records:[],
    skipped:0, truncated:false, writeError:writeErrors.get(dir) || ''};
}

function validRecord(item) {
  return item?.schema === 1 && ['trace','at','source','operation','stage','status'].every(k=>typeof item[k]==='string');
}

// A task may write megabytes of normal progress between two exceptions. Stream
// only on demand, and parse only candidates, without blocking the task worker.
async function scanRetained(result, days, needle, visit) {
  const matches = typeof needle === 'string' ? line=>line.includes(needle) : needle;
  const {dir} = result;
  const now = Date.now(), from = firstDay(now,days), to = dateKey(now);
  try {
    if (!lstatSync(dir).isDirectory()) throw new Error('日志目录不是普通目录');
    for (const name of readdirSync(dir).sort()) {
      const day = name.match(filePattern)?.[1];
      if (!day || day < from || day > to) continue;
      const file = join(dir,name);
      if (unsafeFile(file)) continue;
      const stream = createReadStream(file,{encoding:'utf8'});
      try {
        for await (const line of createInterface({input:stream,crlfDelay:Infinity})) {
          if (!matches(line)) continue;
          let row;
          try { row = JSON.parse(line); } catch { result.skipped++; continue; }
          if (!validRecord(row)) { result.skipped++; continue; }
          visit(row);
        }
      } finally { stream.destroy(); }
    }
  } catch (err) { if (err.code !== 'ENOENT') result.readError = err.message; }
}

export async function readExceptionLog(env, {days=retentionDays,kind='',outcome='',query='',page=1} = {}) {
  const result = logResult(env), pageSize = 20;
  const counts = {all:0,continue:0,threshold:0,critical:0};
  const search = query.trim().toLowerCase();
  const recent = [], capacity = page * pageSize;
  let matches = 0;
  await scanRetained(result,days,line=>line.includes('task.exception') || line.includes('platform.verification'),row=>{
    const verification = row.stage === 'platform.verification' && row.status === 'warn';
    if (!verification && (row.stage !== 'task.exception' || row.status !== 'info' ||
        !['continue','threshold','critical'].includes(row.result))) return;
    const resolution = verification ? 'critical' : row.result;
    const type = verification ? 'verification' : row.source === 'task' ? 'tasks' : row.operation === 'followups/next' ? 'followups' :
      row.operation === 'applications/next' ? 'applications' : '';
    if (!type || (kind && kind !== type)) return;
    const {at,trace,taskId,runId,company,title,bossName,jobId,bossId,reason,count,total} = row;
    if (search && ![company,title,bossName,reason,jobId,bossId,taskId,runId,trace]
        .some(value=>String(value ?? '').toLowerCase().includes(search))) return;
    counts.all++;
    counts[resolution]++;
    if (outcome && outcome !== resolution) return;
    // Keep the requested window of summaries. Raw text, stacks and receipts
    // are loaded only when a user opens that operation.
    recent[matches++ % capacity] = {at,trace,taskId,runId,company,title,bossName,jobId,bossId,reason,count,total,
      kind:type,outcome:resolution};
  });
  const current = Math.min(page,Math.max(1,Math.ceil(matches/pageSize)));
  const end = matches - (current-1)*pageSize;
  for (let i=end-1;i>=Math.max(0,end-pageSize);i--) result.records.push(recent[i%capacity]);
  return {...result,counts,matches,page:current,pageSize};
}

export async function readRetainedTrace(env, trace, limit=250) {
  const result = logResult(env);
  await scanRetained(result,retentionDays,trace,row=>{
    if (row.trace !== trace) return;
    if (result.records.length === limit) { result.truncated = true; result.records.shift(); }
    result.records.push(row);
  });
  result.records.reverse();
  return result;
}

export function readDiagnostics(env = process.env, { limit = 60, trace, runId, errorsOnly = false } = {}) {
  const result = logResult(env), {dir} = result;
  let budget = 4 * 1024 * 1024;
  const max = Math.max(1,Math.min(250,Number.isInteger(limit) ? limit : 60));
  try {
    if (!lstatSync(dir).isDirectory()) throw new Error('日志目录不是普通目录');
    const files = readdirSync(dir).filter(name=>filePattern.test(name) && name.slice(5,15) >= firstDay(Date.now())).sort().reverse();
    for (const name of files) {
      const {lines,bytes} = readTail(join(dir,name),budget);
      budget -= bytes;
      for (let i = lines.length-1; i >= 0; i--) {
        if (!lines[i]) continue;
        let item;
        try { item=JSON.parse(lines[i]); } catch { result.skipped++; continue; }
        if (!validRecord(item)) {
          result.skipped++; continue;
        }
        if ((trace && !item.trace.startsWith(trace)) || (runId && runId !== item.runId && runId !== item.taskId) ||
            (errorsOnly && !issue(item.status))) continue;
        if (result.records.length === max) { result.truncated=true; return result; }
        result.records.push(item);
      }
      if (!budget) { result.truncated=true; break; }
    }
  } catch (err) { if (err.code !== 'ENOENT') result.readError=err.message; }
  return result;
}
