import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dataDir, replyLogFile } from './paths.mjs';
import { StorageError, storageBusy, withDatabase } from './database.mjs';
import { aiStatus } from './ai-config.mjs';
import { acquireApplyLock, withApplyLock } from './apply-lock.mjs';
import { createFollowupStore } from './followup-store.mjs';
import { hasFollowup, roundInfo, roundProblem, reservePart, confirmPart, recoverRounds } from './followup-rounds.mjs';
import { matchesRound, planFor, roundGroups } from './followup-plan.mjs';
import { dateKey, getDailyUsage, recordReplyUsage } from './safety.mjs';
import { loadTracker, recruiterKey, trackedJob } from './tracker.mjs';
import { workbenchBlock, workbenchBlocks } from './workbench.mjs';
import { companyKey } from './company.mjs';
import { cleanDraft, chooseGreeting, generateFollowup, settingsVersion, validateGreetingSettings } from './greetings.mjs';
import { deliverFollowup, FollowupError, FollowupSkip, readFollowupInbox, sameThread } from './followup-page.mjs';
import { imageId, imageAttempted, requireImage, ResumeImageError } from './resume-image.mjs';
import { sendPicture } from './image-delivery.mjs';
import { currentTrace, diagnosticScope, failure, followupReceipts, identify, identifyJob, record } from './diagnostics.mjs';
import { ItemError, ItemReceiptError, exceptionStatus, newExceptions, noteException } from './task-exceptions.mjs';

const defaults = {
  mode: 'fixed', waitHours: 24, intervalSeconds: 10,
  templates: ['您好，想跟进一下之前沟通过的{岗位}，请问目前还在招聘吗？', '如果还需要补充材料，我可以再整理一份相关项目介绍。'],
};
const modes = ['fixed', 'random', 'sequence', 'ai'];
const hash = s => createHash('sha256').update(s).digest('hex');
const fingerprint = text => hash(text.normalize('NFKC').replace(/\s/g, ''));
const configFile = env => join(dataDir(env), 'followups.json');
const logFile = (env, item) => join(dataDir(env), 'chats', 'followups', recruiterKey(item) + '.json');
const fail = message => { throw new FollowupError(message); };
const check = (ok, message) => { if (!ok) fail(message); };
const between = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const safeMessage = err => err instanceof FollowupError || err instanceof ResumeImageError || err instanceof StorageError
  ? err.message : '浏览器或本地记录异常，请核实原会话';
const minute = 60000;

function messagePlan(input, imageOnly) {
  const mode = imageOnly ? 'fixed' : input?.mode;
  const waitHours = input?.waitHours;
  check(modes.includes(mode), '请选择跟进方式');
  check(between(waitHours, 0, 720), '等待时长应为 0～720 小时的整数');
  const { templates } = validateGreetingSettings({ mode:'template', templates:imageOnly ? defaults.templates : input.templates });
  check(templates.length <= 3 && (mode !== 'sequence' || templates.length >= 2), '请保留 1～3 条模板，组合模式至少需要两条');
  return { mode, waitHours, templates };
}

export function followupSettings(input, { imageOnly = false } = {}) {
  const { mode, waitHours, templates } = messagePlan(input,imageOnly);
  const { intervalSeconds, initiator = 'any', excludeFollowed = false, onePerCompany = false, round = 'all', roundPlans = {} } = input;
  check(typeof excludeFollowed === 'boolean', '排除已跟进选项无效');
  check(typeof onePerCompany === 'boolean', '每家公司限选一位的选项无效');
  check(['any','me','hr'].includes(initiator), '请选择有效的会话发起人');
  check(between(intervalSeconds, 3, 60), '消息间隔应为 3～60 秒的整数');
  check(['all','review',...roundGroups].includes(round), '请选择有效的跟进轮次');
  check(!excludeFollowed || ['all','1'].includes(round), '排除已跟进只能用于全部或第一轮');
  check(roundPlans && typeof roundPlans === 'object' && !Array.isArray(roundPlans) &&
    Object.keys(roundPlans).every(key => roundGroups.includes(key)), '分轮方案无效，请重新设置');
  const plans = {};
  for (const key of roundGroups) {
    if (Object.hasOwn(roundPlans,key)) plans[key] = messagePlan(roundPlans[key],imageOnly);
  }
  return { mode, waitHours, intervalSeconds, templates, initiator, excludeFollowed, onePerCompany,
    ...(round !== 'all' && {round}), ...(Object.keys(plans).length && {roundPlans:plans}) };
}

// Disabled filters must not invalidate a paused task from an older version.
function configVersion({ excludeFollowed, onePerCompany, ...settings }) {
  return settingsVersion({ ...settings, ...(excludeFollowed && { excludeFollowed }), ...(onePerCompany && { onePerCompany }) });
}

function read(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (err) {
    if (err.code === 'ENOENT') return structuredClone(fallback);
    fail('本地跟进记录或配置无法读取，请检查文件');
  }
}
function write(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}
export function saveFollowupHistory(env,item,log) {
  withDatabase(env,db=>{
    if (!db) return write(logFile(env,item),log);
    db.prepare('INSERT INTO followup_history VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
      .run(recruiterKey(item),JSON.stringify(log));
  },{write:true});
}
export function followupHistory(env, item) {
  return withDatabase(env,db=>{
    const empty = {pending:false,hashes:[]};
    if (!db) return validateHistory(read(logFile(env,item),empty));
    const row = db.prepare('SELECT body FROM followup_history WHERE id=?').get(recruiterKey(item));
    return storedHistory(row?.body);
  });
}
function storedHistory(body) {
  let log;
  try { log = body === undefined ? {pending:false,hashes:[]} : JSON.parse(body); }
  catch { fail('本地跟进记录损坏，请核实原会话和备份，已拦截发送'); }
  return validateHistory(log);
}
function validateHistory(log) {
  check(typeof log?.pending === 'boolean' && Array.isArray(log.hashes) &&
    log.hashes.every(h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)), '跟进记录异常，请核实');
  check(log.rounds === undefined || (Number.isSafeInteger(log.rounds) && log.rounds >= 0 &&
    (log.rounds > 0 || log.attempt) && hasFollowup(log)), '本地跟进轮次异常，请核实');
  if (log.attempt !== undefined) {
    const a = log.attempt;
    check(a && typeof a.runId === 'string' && a.runId && between(a.total,1,4) &&
      between(a.confirmed,log.pending ? 0 : 1,a.total-1) && log.rounds !== undefined, '本地跟进进度异常，请核实');
  }
  return log;
}

// Keep reads scoped to this pass. Validate only rows actually used, just as
// in the single-item path. Never carry the result over to a send.
function batchHistory(env,items) {
  return withDatabase(env,db=>{
    if (!db) return item=>followupHistory(env,item);
    const keys = items.map(recruiterKey).filter(Boolean);
    const rows = db.prepare('SELECT id,body FROM followup_history WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(keys));
    const history = new Map(rows.map(row=>[row.id,row.body]));
    return item=>storedHistory(history.get(recruiterKey(item)));
  });
}

// A restored queue must only continue its own confirmed prefix. Older queues
// have no history fingerprint and can only prove a first, text-only prefix.
function sameProgress(log, runId, entry) {
  const { confirmed, total, item } = entry;
  if (log.pending) return false;
  if (!confirmed) return !roundProblem(log) && (!entry.historyVersion || entry.historyVersion === settingsVersion(log));
  if (log.hashes.length < confirmed || log.hashes.slice(-confirmed).some((h,i) => h !== fingerprint(entry.messages[i]))) return false;
  if (!log.attempt) return !entry.historyVersion && !log.picture && log.rounds === undefined && log.hashes.length === confirmed;
  return log.attempt.runId === runId && log.attempt.total === total && log.attempt.confirmed === confirmed &&
    (item.completedRounds === undefined || item.completedRounds === log.rounds);
}

async function migrateRounds(env, items, checked, cancelled) {
  const legacy = new Map();
  const history = batchHistory(env,items);
  for (const item of items) {
    if (!item.bossId) continue;
    const log = history(item);
    if (roundInfo(log).roundState !== 'unknown') continue;
    const key = recruiterKey(item), version = settingsVersion(log);
    if (checked.get(key) !== version) legacy.set(key,{item,log,version,receipts:[]});
  }
  if (!legacy.size) return;
  try {
    for await (const row of followupReceipts(env,cancelled)) legacy.get(recruiterKey(row))?.receipts.push(row);
  } catch (err) {
    failure('followup.migration',err,{warning:true});
    return; // The incomplete set must not be used to infer any rounds.
  }
  if (cancelled()) return;
  let upgraded = 0;
  await withApplyLock(env, () => withDatabase(env,()=>{
    for (const [key,{item,log,version,receipts}] of legacy) {
      const updated = recoverRounds(log,receipts);
      if (!updated) { checked.set(key,version); continue; }
      if (settingsVersion(followupHistory(env,item)) !== version) continue;
      saveFollowupHistory(env,item,updated);
      upgraded++;
    }
  },{write:true}));
  record('followup.migration','ok',{total:legacy.size,count:upgraded});
}
function previousReplies(env) {
  const previous = new Map();
  try {
    for (const line of readFileSync(replyLogFile(env), 'utf8').split(/\r?\n/).filter(Boolean)) {
      const row = JSON.parse(line);
      if (!row.bossName || !row.text) continue;
      const key = row.bossName + '\n' + (row.company || '');
      if (!previous.has(key)) previous.set(key, new Set());
      previous.get(key).add(fingerprint(row.text));
    }
  } catch (err) { if (err.code !== 'ENOENT') fail('无法核实之前的回复记录，请检查聊天日志'); }
  return previous;
}

function duplicate(item, messages, log, previous) {
  if (log.pending) return '上次发送待核实，不会补发';
  const sent = new Set([...log.hashes, ...(previous.get(item.bossName + '\n' + item.company) || []),
    ...(previous.get(item.bossName + '\n') || [])]);
  if (item.direction === 'outgoing') sent.add(fingerprint(item.lastMsg));
  return messages.some(text => sent.has(fingerprint(text))) ? '有相同文案已发送或尝试过' : '';
}

function counts(env, now) {
  return { used: getDailyUsage(env, now, { warn: fail }).replies };
}

function publicItem(item) {
  const { key, bossName, company, bossTitle, title, city, time, direction, reason, followed } = item;
  return { key, bossName, company, companyKey:companyKey(company), bossTitle, title, city, time, direction, reason, followed,
    completedRounds:item.completedRounds, nextRound:item.nextRound, roundState:item.roundState,
    sourcePage:item.sourcePage, replyHistory: item.replyHistory, initiator:item.initiator, lastMsg: item.lastMsg.slice(0, 300) };
}
function dueReason(item, settings, now, includeReplies) {
  if (item.reason) return item.reason;
  if (item.direction !== 'outgoing' && !(item.direction === 'incoming' && includeReplies)) return '对方已回复';
  if (item.direction === 'incoming' && settings.mode === 'ai') return '已回复的会话请使用人工核对的模板';
  if (item.direction === 'outgoing' && now - item.time < settings.waitHours * 3600000) return '尚未达到等待时长';
  return '';
}
async function draft(item, settings, generate, env) {
  const { mode, templates, intervalSeconds } = settings;
  const job = { title: item.title, city: item.city, company: item.company };
  if (mode === 'ai') {
    let text;
    try { text = cleanDraft(await generate(job, env)); }
    catch (err) { failure('ai.followup',err); fail('AI 生成失败，请检查模型设置，未发送消息'); }
    check(text, 'AI 返回了无效文案，请重新预览');
    return [text];
  }
  const result = chooseGreeting({
    mode: mode === 'sequence' ? 'sequence' : 'template', templates: mode === 'fixed' ? templates.slice(0, 1) : templates,
    sequence: templates.map((_, i) => i), intervalSeconds,
  }, { ...job, id: item.bossId });
  return result.messages || [result.text];
}

const normalTimer = (fn,ms) => {
  const timer = setTimeout(fn,ms);
  return () => clearTimeout(timer);
};

// A background plan is advanced exclusively by the local service. The legacy
// single-step API stays available only for explicitly foreground plans.
export function createFollowups({ env = process.env, now = Date.now, inbox = readFollowupInbox,
  deliver = deliverFollowup, generate = generateFollowup, schedule = normalTimer, port = () => 0 } = {}) {
  const store = createFollowupStore(env);
  const checkedLegacy = new Map();
  let snapshot, plan, run, working = false, lease, cancel, closed = false, scan;
  const worker = Symbol('followup worker');
  const load = () => followupSettings(read(configFile(env), defaults));
  const active = () => run && ['running', 'paused'].includes(run.state);
  const expired = task => now() >= task.until || dateKey(now()) !== task.day;
  function expire() {
    if (run === undefined || run?.external) run = store.read();
    if (active() && !run.background && expired(run)) { run.state = 'stopped'; run.reason = '本轮已过期，请重新同步并预览'; }
  }
  function release() {
    cancel?.();
    cancel = null;
    lease?.release();
    lease = null;
  }
  function acquire(task, fresh) {
    check(!closed && !lease, '跟进服务正在停止或已有任务');
    try { lease = acquireApplyLock(env,{followupId:task.id,port:port()}); }
    catch { fail('当前有其他投递或跟进任务正在使用浏览器'); }
    try {
      const previous = store.read(true);
      if (fresh) {
        check(previous?.state !== 'paused', '已有暂停的任务，请先刷新并处理');
        store.create(task,previous);
      } else {
        check(previous?.id === task.id && previous.rev === task.rev && previous.state === 'paused',
          '跟进进度已变化，请刷新管理台');
      }
    } catch (err) { release(); throw err; }
  }
  function checkpoint(entry) {
    run.updated = now();
    try { store.save(run,entry); }
    catch (error) {
      failure('followup.checkpoint',error);
      run.state = 'stopped';
      run.issue = {trace:currentTrace()};
      run.reason = '无法保存跟进进度，请核实本机记录与原会话，禁止补发';
      throw new FollowupError(run.reason);
    }
  }
  function queue() {
    cancel?.();
    cancel = null;
    if (working) return;
    if (run.state !== 'running' || closed) { release(); return; }
    const runId = run.id, ticket = run.ticket;
    cancel = schedule(async () => {
      if (!lease || run.id !== runId || run.ticket !== ticket || run.state !== 'running' || closed) return;
      cancel = null;
      try {
        await diagnosticScope(env,'worker','followups/next',() => next({runId,ticket},worker),{runId});
      } catch (err) {
        if (run.id !== runId || !lease) return;
        if (run.state === 'running') {
          run.state = 'paused';
          run.reason = safeMessage(err);
          try { checkpoint(); } catch { /* checkpoint already failed closed */ }
        }
        release();
      }
    },Math.max(0,run.nextAt-now()));
  }
  function idle() {
    expire();
    check(!closed && !working && !active(), '已有跟进任务或服务已关闭，请先检查当前任务');
  }
  function config() {
    expire();
    const settings = load();
    const model = aiStatus(env);
    return { settings, version: configVersion(settings), quota: counts(env, now()), background:true,
      latestRunId:run?.background ? run.id : null, scanId:scan?.state === 'reading' ? scan.id : null,
      activeRunId: active() || run?.entries.some(e => e.status === 'sending') ? run.id : null,
      aiAvailable:model.available, modelLabel:model.label, apiVersion:model.version, now: now() };
  }
  function save({ settings, version }) {
    idle();
    check(version === configVersion(load()), '跟进设置已在其他窗口更新，请刷新');
    write(configFile(env), followupSettings(settings));
    plan = null;
    return config();
  }
  async function sync({ checkHistory = false, checkInitiator = false, all = false } = {}, progress) {
    idle();
    working = true;
    plan = snapshot = null;
    try {
      const { identity, items, pages, duplicates = 0 } = await inbox(env, {
        checkHistory:checkHistory === true, checkInitiator:checkInitiator === true, resolveCards:true,
        ...(all === true ? { all:true } : {}),
        ...(progress ? {onProgress:data => Object.assign(progress,data),cancelled:() => progress.cancelled} : {}) });
      check(!progress?.cancelled, '已取消同步，未发送消息');
      check(identity && Array.isArray(items), '请先登录 BOSS');
      const bosses = new Map(), jobs = new Map();
      for (const item of items) {
        bosses.set(item.bossId, (bosses.get(item.bossId) || 0) + 1);
        jobs.set(item.jobId, (jobs.get(item.jobId) || 0) + 1);
      }
      const visible = all === true ? items : items.slice(0,50);
      const tracker = loadTracker(env,{ids:visible.map(item=>item.jobId),warn:fail});
      await migrateRounds(env,visible,checkedLegacy,()=>progress?.cancelled);
      check(!progress?.cancelled, '已取消同步，未发送消息');
      const {history,blocks} = withDatabase(env,()=>({
        history:batchHistory(env,visible), blocks:workbenchBlocks(env,visible.map(e=>e.jobId)),
      }));
      const list = visible.map(e => {
        const job = tracker.jobs[e.jobId];
        const log = e.bossId ? history(e) : null;
        let reason = e.reason;
        if (bosses.get(e.bossId) !== 1 || jobs.get(e.jobId) !== 1) reason = '会话身份不唯一';
        if (job?.recruiterKey && job.recruiterKey !== recruiterKey(e)) reason = '招聘者与投递记录不一致';
        if (['pending', 'ignored', 'interview'].includes(job?.status)) reason = '该岗位待核实、已忽略或已进入面试';
        reason ||= blocks.get(e.jobId) || '';
        reason = roundProblem(log) || reason;
        if (!Number.isSafeInteger(e.time) || e.time <= 0 || e.time > now() + minute) reason = '无法核实消息时间';
        return { ...e, key: randomUUID(), title: job?.title || '', city: job?.city || '', reason, followed: hasFollowup(log),
          ...roundInfo(log), historyVersion:settingsVersion(log) };
      });
      snapshot = { identity, list, all:all === true, pages:pages ?? Number(!!list.length), until: now() + 30 * minute };
      record('inbox.sync','ok',{total:list.length,count:list.filter(e=>!e.reason).length,history:checkHistory===true,
        counts:checkInitiator === true ? Object.fromEntries(['me','hr','unknown'].map(who =>
          [who,list.filter(e => (e.initiator || 'unknown') === who).length])) : undefined});
      return { items: list.map(publicItem), now: now(), quota: counts(env, now()), all:snapshot.all, pages:snapshot.pages,
        duplicates, checkHistory:checkHistory === true, checkInitiator:checkInitiator === true };
    } catch (err) {
      failure('inbox.sync',err);
      if (err instanceof FollowupError) throw err;
      fail('未能同步会话，请检查专用浏览器和 BOSS 登录状态');
    } finally { working = false; }
  }

  function beginScan(options) {
    idle();
    const current = scan = {id:randomUUID(),state:'reading',page:1,count:0,trace:currentTrace()};
    sync({...options,all:true},current).then(data => {
      current.state = 'done';
      current.data = data;
    },err => {
      current.state = current.cancelled ? 'cancelled' : 'failed';
      current.reason = safeMessage(err);
    });
    return {id:current.id};
  }
  function scanStatus({ id, cancel = false }) {
    check(scan && scan.id === id, '本次同步已失效，请重新同步');
    if (cancel === true && scan.state === 'reading') scan.cancelled = true;
    return { ...scan };
  }
  async function preview({ keys, settings: raw, includeReplies = false, generateAI = false, apiVersion, neverRepliedOnly = false,
    background = false,
    imageId:requested, imageOnly = false }) {
    idle();
    plan = null;
    check(snapshot && now() < snapshot.until, '会话列表已过期，请重新同步');
    const picture = imageId(requested);
    check(typeof imageOnly === 'boolean' && (!imageOnly || picture), '只发送图片时需要选择图片简历');
    requireImage(env,picture);
    const settings = followupSettings(raw,{imageOnly});
    check(typeof background === 'boolean', '跟进运行方式无效');
    const max = background && snapshot.all ? snapshot.list.length : 50;
    check(Array.isArray(keys) && between(keys.length, 1, max) && keys.length === new Set(keys).size, '请选择已同步的不同会话，超过 50 位请使用全部会话后台跟进');
    const byKey = new Map(snapshot.list.map(i => [i.key,i]));
    const selected = keys.map(key => byKey.get(key));
    check(selected.every(Boolean), '会话选择已失效，请重新同步');
    check(selected.every(e => matchesRound(e,settings.round)), '名单包含不符合本次跟进轮次的 HR，请重新选择');
    if (settings.onePerCompany) {
      const companies = selected.map(e => companyKey(e.company));
      check(companies.every(Boolean) && new Set(companies).size === selected.length,
        '每家公司限选一位，请检查重复或缺少公司名称的会话');
    }
    if (settings.initiator !== 'any') check(selected.every(e => e.initiator === settings.initiator),
      '名单包含发起人不符或无法核实的会话，请重新核对谁先打招呼');
    check(typeof neverRepliedOnly === 'boolean', '跟进筛选无效，请重新同步');
    if (neverRepliedOnly) check(selected.every(e => e.direction === 'outgoing' && e.replyHistory === 'never'),
      '名单包含曾回复或历史未核实的 HR，请重新筛选「从未回复」');
    const model = selected.some(e=>planFor(settings,e).mode === 'ai') ? aiStatus(env) : null;
    if (model) {
      check(generateAI === true && model.available, '请先在「AI 配置」设置模型服务，再主动生成预览');
      check(apiVersion === undefined || apiVersion === model.version, 'AI 设置已变化，请刷新后再预览');
    }
    working = true;
    try {
      const q = counts(env, now()), previous = previousReplies(env);
      const entries = [];
      let count = 0;
      // Read a bounded group at a time. AI may wait on the network, so keep
      // its checks per recipient and never hold a connection across await.
      const batchSize = model ? 1 : 200;
      let batch;
      for (const [index,item] of selected.entries()) {
        if (index % batchSize === 0) {
          if (index && !model) await new Promise(resolve=>setImmediate(resolve));
          const group = selected.slice(index,index+batchSize);
          batch = withDatabase(env,()=>({
            history:batchHistory(env,group), blocks:workbenchBlocks(env,group.map(e=>e.jobId)),
            pictures:picture ? new Set(group.filter(e=>!e.reason && imageAttempted(env,e,picture))) : null,
          }));
        }
        identifyJob(item);
        const effective = planFor(settings,item);
        let reason = dueReason(item, effective, now(), includeReplies === true) || batch.blocks.get(item.jobId) || '';
        let messages = [];
        const log = !reason && batch.history(item);
        if (!reason && settings.excludeFollowed && (item.followed || hasFollowup(log))) {
          reason = '本机已有该 HR 的跟进记录，已排除';
        }
        if (!reason && item.historyVersion !== settingsVersion(log)) reason = '该 HR 的跟进记录已变化，请重新同步';
        if (!reason && batch.pictures?.has(item)) reason = '已尝试向该招聘者发送这张图片，已跳过';
        if (!reason) {
          if (effective.mode === 'ai') check(aiStatus(env).version === model.version, 'AI 设置已变化，请刷新后再预览');
          if (!imageOnly) messages = await draft(item, effective, generate, env);
          reason = duplicate(item, messages, log, previous);
        }
        const total = reason ? 0 : messages.length + Number(!!picture);
        record('followup.preview',reason ? 'skip' : 'ok',{reason,total,imageOnly,hasImage:!!picture,initiator:settings.initiator,
          round:item.nextRound,mode:effective.mode});
        count += total;
        entries.push({ item, total, mode:effective.mode, waitHours:effective.waitHours, historyVersion:item.historyVersion,
          sourcePage:item.sourcePage, neverRepliedOnly:item.replyHistory === 'never',
          messages: reason ? [] : messages, reason, confirmed: 0, status: reason ? 'skipped' : 'waiting' });
      }
      const token = count ? randomUUID() : null;
      const policy = exceptionStatus(env);
      plan = { token, entries, settings, picture, background, exceptions:newExceptions(policy), pages:snapshot.pages, identity: snapshot.identity,
        day: dateKey(now()), version: configVersion(load()), until: now() + 10 * minute };
      return { token, count, policy, quota: q, background, intervalSeconds: settings.intervalSeconds, imageId:picture, initiator:settings.initiator,
        excludeFollowed:settings.excludeFollowed, onePerCompany:settings.onePerCompany,
        round:settings.round || 'all',
        entries: entries.map(e => ({ ...publicItem(e.item), mode:e.mode, waitHours:e.waitHours, messages: e.messages,
          hasImage:!!picture && !e.reason, reason: e.reason })) };
    } finally { working = false; }
  }

  function status({ runId, revision }) {
    expire();
    check(run && run.id === runId, '跟进任务不存在或已过期');
    const stamp = run.background ? [run.rev, run.state, working, !!run.external].join('-') : null;
    const meta = { runId: run.id, state: run.state, reason: run.reason, issue:run.issue, working, initiator:run.settings.initiator,
      exceptions:run.exceptions && {...run.exceptions},
      ...(run.background ? {background:true, revision:stamp, created:run.created, updated:run.updated,
        processingMs:run.processingMs, pages:run.pages, intervalSeconds:run.settings.intervalSeconds,
        external:!!run.external, ownerPort:run.ownerPort } : {ticket:run.ticket}),
      delayMs: run.state === 'done' || run.state === 'stopped' ? 0 : Math.max(0, run.nextAt - now()) };
    if (stamp && revision === stamp) return meta;
    return { ...meta, quota: counts(env, now()),
      entries: run.entries.map(e => ({ key: e.item.key, bossName: e.item.bossName, company: e.item.company,
        round:e.item.nextRound, sourcePage:e.sourcePage, confirmed: e.confirmed, total:e.total,
        hasImage:!!run.picture && !!e.total, status: e.status, reason: e.reason })) };
  }
  function start({ token, confirm, imageId:approved, background = false }) {
    idle();
    check(confirm === true && token && token === plan?.token && !expired(plan), '需要确认当前有效的跟进预览');
    check(background === plan.background, '运行方式已变化，请重新预览并确认后台跟进');
    check(plan.version === configVersion(load()), '设置已变化，请重新预览');
    check(imageId(approved) === plan.picture,'请重新核对图片简历');
    requireImage(env,plan.picture);
    const task = { ...plan, schema:1, rev:0, processingMs:0, created:now(), updated:now(), id:randomUUID(), state:'running',
      ticket:randomUUID(), reason:'', nextAt:0, until:now() + 30 * minute };
    if (background) acquire(task,true);
    run = task;
    plan = snapshot = scan = null;
    if (background) {
      record('followup.started','ok',{runId:run.id,total:run.entries.length,page:run.pages});
      queue();
    }
    return status({ runId: run.id });
  }
  function control({ runId, action, confirm }) {
    status({ runId });
    check(!run.external, '请在启动任务的管理台操作');
    check(active() && ['pause', 'resume', 'stop'].includes(action), '当前任务无法执行此操作');
    if (action === 'pause') check(run.state === 'running', '当前任务已经暂停');
    if (action === 'resume') check(run.state === 'paused' && !working, '请等待上一条操作结束');
    if (run.background && action === 'resume') {
      check(confirm === true, '请确认继续原跟进任务');
      check(run.version === configVersion(load()), '设置已变化，停止原任务后请重新预览');
      requireImage(env,run.picture);
    }
    if (run.background && !lease) acquire(run,false);
    if (action === 'resume') run.exceptions ??= newExceptions(exceptionStatus(env));
    run.state = { pause: 'paused', resume: 'running', stop: 'stopped' }[action];
    delete run.issue;
    run.reason = {pause:'已暂停，已确认的消息不会重复发送',resume:'',stop:'已手动停止'}[action];
    run.ticket = randomUUID();
    if (run.background) {
      try { checkpoint(); } finally { queue(); }
    }
    return status({ runId });
  }
  async function next({ runId, ticket }, caller) {
    expire();
    check(run && run.id === runId, '跟进任务不存在或已过期');
    check(!run.background || (caller === worker && lease), '后台跟进仅由本机服务推进');
    check(!working && run.state === 'running' && ticket === run.ticket, '跟进已暂停、正在执行或请求已失效');
    if (run.nextAt > now()) {
      if (run.background) return queue();
      return status({ runId });
    }
    const entry = run.entries.find(e => e.status === 'waiting');
    check(entry, '没有待发送的消息');
    working = true;
    run.ticket = randomUUID();
    const current = run.ticket, started = now();
    const expected = entry.item, text = entry.messages[entry.confirmed];
    const imageStep = !!run.picture && entry.confirmed === entry.messages.length;
    identify({runId:run.id,mode:entry.mode || run.settings.mode,round:expected.nextRound,
      page:entry.sourcePage,index:run.entries.indexOf(entry)+1,step:entry.confirmed+1,
      total:entry.total,hasImage:imageStep,history:entry.neverRepliedOnly,initiator:run.settings.initiator,previousMid:expected.mid});
    identifyJob(expected);
    record('followup.preflight','start');
    let reserved = false, isolated = false;
    const verify = () => withDatabase(env,()=>{
      expire();
      check(run.state === 'running' && run.ticket === current, '任务已暂停或停止');
      check(run.version === configVersion(load()), '跟进设置已变化，请重新预览');
      requireImage(env,run.picture);
      counts(env, now());
      const job = trackedJob(env,expected.jobId);
      if (['pending', 'ignored', 'interview'].includes(job?.status) ||
          (job?.recruiterKey && job.recruiterKey !== recruiterKey(expected))) throw new FollowupSkip('本地投递记录已变化');
      const blocked = workbenchBlock(env,expected.jobId);
      if (blocked) throw new FollowupSkip(blocked);
      const log = followupHistory(env, expected);
      if (imageStep && reserved) return log; // Only this in-flight image may confirm its own dialog.
      if (!matchesRound(expected,run.settings.round) || !sameProgress(log,run.id,entry) ||
          (run.settings.excludeFollowed && (log.picture || log.hashes.length !== entry.confirmed))) {
        throw new FollowupSkip('该 HR 的跟进记录已变化，已跳过');
      }
      if (run.picture && imageAttempted(env,expected,run.picture)) throw new FollowupSkip('图片已发送或尝试过，已跳过');
      const reason = duplicate(expected, entry.messages.slice(entry.confirmed), log, previousReplies(env));
      if (reason) throw new FollowupSkip(reason);
      return log;
    });
    entry.status = 'sending';
    entry.reason = '';
    try {
      await withApplyLock(env, async () => {
        verify();
        const common = {env, identity:run.identity, expected, neverRepliedOnly:entry.neverRepliedOnly, initiator:run.settings.initiator};
        const latest = imageStep ? await sendPicture({...common, id:run.picture, verify, now, deliver,
          onReserve() {
            reserved = true;
            saveFollowupHistory(env,expected,reservePart(followupHistory(env,expected),run.id,entry,now()));
            if (run.background) checkpoint(entry);
          }}) : await deliver({ ...common,
          parts: entry.messages.slice(entry.confirmed), text, reserve() {
            check(!reserved, '重复发送已拦截');
            withDatabase(env,()=>{
              const log = verify();
              saveFollowupHistory(env,expected,reservePart(log,run.id,entry,now(),fingerprint(text)));
              reserved = true;
              if (run.background) checkpoint(entry);
            },{write:true});
            recordReplyUsage(1, env, now());
          } });
        check(reserved && latest && sameThread(latest, expected) && latest.mid && latest.mid !== expected.mid &&
          latest.direction === 'outgoing' && !latest.reason && (imageStep || latest.lastMsg === text), '发送结果未确认，请到原会话核实');
        const log = withDatabase(env,()=>{
          const currentLog = followupHistory(env,expected);
          check(currentLog.pending && currentLog.attempt?.runId === run.id && currentLog.attempt.confirmed === entry.confirmed &&
            currentLog.attempt.total === entry.total, '本地跟进进度已变化，请核实原会话');
          saveFollowupHistory(env,expected,confirmPart(currentLog));
          return currentLog;
        },{write:true});
        entry.item = { ...expected, ...latest, key: expected.key, title: expected.title, city: expected.city };
        entry.confirmed++;
        run.processingMs = (run.processingMs || 0) + Math.max(0,now()-started);
        record('followup.confirmed','ok',{mid:latest.mid,confirmed:entry.confirmed,round:log.rounds+1});
        entry.status = entry.confirmed === entry.total ? 'sent' : 'waiting';
      },lease);
    } catch (err) {
      if (reserved) failure('followup.send',err,{pending:true,confirmed:entry.confirmed,
        imageStatus:imageStep ? 'pending' : run.picture ? 'not_started' : undefined});
      else if (err instanceof FollowupSkip || run.ticket !== current || run.state !== 'running') {
        record('followup.skipped','skip',{reason:err.message});
      } else failure('followup.preflight',err);
      isolated = run.ticket === current && run.state === 'running' &&
        (reserved ? err instanceof ItemReceiptError : err instanceof ItemError);
      if (isolated) {
        // Never resume this recipient, even if only part of a sequence was
        // sent. The original reservation / partial round stays in the ledger.
        entry.status = reserved ? 'pending' : 'failed';
        entry.reason = (entry.confirmed ? '已确认 ' + entry.confirmed + '/' + entry.total + ' 条。' : '') +
          (reserved ? (imageStep ? '图片' : '文字') + '发送结果待核实，请查原会话，勿补发' : err.message);
        const stop = noteException(env,run,entry.reason);
        if (stop) { run.state = 'stopped'; run.reason = stop; }
      } else if (reserved) {
        entry.status = 'pending';
        run.state = 'stopped';
        const why = err instanceof FollowupError && /上限|安全验证|操作频繁/.test(err.message) ? err.message + '。' : '';
        const progress = entry.messages.length ? '文字已确认 ' + entry.confirmed + '/' + entry.messages.length + ' 条。' : '';
        run.reason = entry.reason = why + progress + (imageStep ? '图片简历' : '第 ' + (entry.confirmed+1) + ' 条文字') +
          '发送结果待核实，已停止且不会补发。' + (imageStep ? '请只核对原会话中的图片' :
            '请核对 BOSS 原会话' + (run.picture ? '，图片未启动发送' : ''));
      } else if (run.ticket !== current || run.state !== 'running') {
        entry.status = 'waiting';
      } else if (err instanceof FollowupSkip) {
        entry.status = 'skipped';
        entry.reason = err.message;
      } else if (run.background) {
        entry.status = 'waiting';
        run.state = 'paused';
        run.reason = entry.reason = safeMessage(err);
      } else {
        entry.status = 'failed';
        run.state = 'stopped';
        run.reason = entry.reason = safeMessage(err);
      }
      if (isolated ? run.state === 'stopped' :
          reserved || (run.reason && run.reason === entry.reason && !(err instanceof FollowupSkip))) {
        if (!isolated && !/沟通.*上限|最后一次沟通/.test(err.message)) noteException(env,run,run.reason,{critical:true});
        run.issue = {trace:currentTrace(),label:[expected.company,expected.bossName].filter(Boolean).join(' · '),
          delivery:imageStep && reserved ? {image:'pending'} : undefined};
      }
    } finally { working = false; }
    if (reserved || isolated) run.nextAt = now() + run.settings.intervalSeconds * 1000;
    if (active() && run.entries.every(e => e.status !== 'waiting')) { run.state = 'done'; run.reason = ''; }
    if (run.background) {
      if (run.state !== 'running') record('followup.settled','info',{result:run.state,reason:run.reason});
      try { checkpoint(entry); } finally { queue(); }
      return;
    }
    return status({ runId });
  }
  function close() {
    closed = true;
    if (scan?.state === 'reading') scan.cancelled = true;
    if (lease && run?.state === 'running') {
      run.state = 'paused';
      run.reason = '服务已停止，已保留进度。请确认后继续。';
      run.ticket = randomUUID();
      try { checkpoint(); } catch { /* on restart the journal will pause or block replay */ }
    }
    if (!working) release();
  }
  function summary() {
    try { expire(); }
    catch (err) {
      if (storageBusy(err)) throw err;
      failure('followup.restore',err);
      return {state:'damaged',reason:safeMessage(err)};
    }
    if (!run?.background) return null;
    return {runId:run.id,state:run.state,created:run.created,total:run.entries.length,
      sent:run.entries.filter(e => e.status === 'sent').length,
      remaining:run.entries.filter(e => ['waiting','sending'].includes(e.status)).length};
  }
  function running() {
    if (run?.external) expire();
    return !!lease || !!run?.external || scan?.state === 'reading' || (run?.state === 'running' && !run.background);
  }
  return { config, save, sync, beginScan, scanStatus, preview, start, status, control, next, running, summary, close };
}
