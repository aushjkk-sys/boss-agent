import { randomUUID } from 'node:crypto';
import { aiStatus } from '../core/ai-config.mjs';
import { isExclusionReason } from '../core/exclusions.mjs';
import { currentTrace, diagnosticScope, failure, identify, identifyJob, record } from '../core/diagnostics.mjs';
import { deliveryFacts, deliveryReason } from './delivery.js';
import { acquireApplyLock, applyOwner } from '../core/apply-lock.mjs';
import { planSelectedJobs, executeApply } from '../core/apply.mjs';
import { contactJob, sessionIdentity } from '../core/auto-contact.mjs';
import { PAUSE_REASON } from '../core/contact-guard.mjs';
import { NATIONWIDE, resolveCities } from '../core/city.mjs';
import { searchTaskPage } from '../core/search.mjs';
import { getDailyUsage } from '../core/safety.mjs';
import { afterAttempt, applySpeed, beginWait, confirmSpeed, finishWait, finishWork } from './apply-pacing.mjs';
import { classifyTaskJob, loadGreetingSettings, settingsVersion } from '../core/greetings.mjs';
import { contactRecruiterKey, recordSeen, trackedJob, markJobStatus } from '../core/tracker.mjs';
import { pausedPlatformReceipt } from '../core/greeting-guard.mjs';
import { imageId } from '../core/resume-image.mjs';
import { InputError, typeHints } from './workspace.mjs';
import { typeMode, TYPE_CONFLICT, TYPE_UNKNOWN, unfiltered } from './job-types.js';
import { bindRunPage, connectBrowser, readApplicationDetail, safeReason } from './applications.mjs';
import { check, cityKey, companyKey, taskConfig, settingsFor, totalGroups, groupAt, taskCard, filterCard, decisionReason, judgeMissingType } from './task-rules.mjs';
import { activeState, createTaskStore, publicTask } from './task-store.mjs';
import { ItemError, exceptionStatus, newExceptions, noteException } from '../core/task-exceptions.mjs';

const normalTimer = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};
const reasonFor = err => {
  if (/搜索页|搜索结果/.test(err.message)) return '未能核实搜索页，已停止本轮任务';
  if (/AI 判断/.test(err.message)) return 'AI 判断失败，未投递该岗位，任务已停止';
  if (/无法识别城市/.test(err.message)) return '无法识别城市，请检查城市全名';
  return safeReason(err.message);
};
const initialCounts = () => ({ pages:0, scanned:0, filtered:0, duplicates:0, sent:0, attempted:0, pending:0 });
function log(task, now, title, note, kind = 'info') {
  task.log.unshift({ at:now(), title, note, kind });
  if (task.log.length > 100) task.log.pop();
}
function finish(task, state, reason) {
  task.state = state;
  task.reason = reason;
  task.phase = '';
  task.current = '';
}
const label = job => job.title + ' · ' + job.company;
const pair = (task) => groupAt(task.config, task.group);
const typeContext = prefs => ({ jobTypeMode:typeMode(prefs), jobTypes:prefs.jobTypes.join('、') || '不限' });
function countFiltered(counts, reason) {
  counts.filtered++;
  if (isExclusionReason(reason)) counts.excluded = (counts.excluded || 0) + 1;
  if (reason === TYPE_CONFLICT) counts.typeConflict = (counts.typeConflict || 0) + 1;
  if (reason === TYPE_UNKNOWN) counts.typeUnknown = (counts.typeUnknown || 0) + 1;
}

export function createTaskCenter({ env = process.env, now = Date.now, random = Math.random,
  getIdentity = sessionIdentity, connect = connectBrowser, resolve = resolveCities, search = searchTaskPage,
  contact = contactJob, detail = readApplicationDetail, judge = classifyTaskJob, judgeType, generate, imageOptions,
  schedule = normalTimer, port = () => 0, available = () => true } = {}) {
  const store = createTaskStore(env, now);
  let plan, current, lease, cancel, pageId, working = false, starting = false, closed = false;
  function owner() {
    const info = applyOwner(env);
    return info?.taskId && !info.dead ? info : null;
  }
  function list({ id, historyRevision, detailRevision } = {}) {
    const info = owner();
    const {items,task,damaged}=store.dashboard(id,info,now());
    let settings, settingsError;
    try { settings = loadGreetingSettings(env); }
    catch {
      // Leave progress and the stop button available even if an edit corrupted the settings.
      settingsError = '招呼语配置无法读取，请检查本机 greetings.json';
      settings = { mode:'platform' };
    }
    const model = aiStatus(env);
    const active = info && items.find(item=>item.id===info.taskId);
    const history = settingsVersion(items.map(item=>item===active ? item.id : item));
    const detail = task && settingsVersion({...task,delayMs:0});
    return {
      historyRevision:history, detailRevision:detail,
      ...(history!==historyRevision ? {items} : active ? {activeItem:active} : {}),
      ...(task && detail===detailRevision ? {delayMs:task.delayMs} : {task}),
      activeId:info?.taskId || null, damaged, usage:getDailyUsage(env, now()),
      defaults:{ mode:settings.mode, provider:settings.provider, settingsError, hasSequence:!!settings.sequence,
        sequenceInterval:settings.intervalSeconds,
        modelAvailable:model.available, modelLabel:model.label, apiVersion:model.version },
    };
  }
  const identity = async p => {
    try { const id = await getIdentity(env, p); return id && settingsVersion(id); }
    catch { return null; }
  };
  function checkAvailable() {
    check(!closed && !current && !starting && !owner() && available(), '浏览器正忙，请先结束正在执行的投递或跟进任务');
  }
  async function preview(input) {
    checkAvailable();
    plan = null;
    const config = taskConfig(input);
    const { settings, version, modelLabel } = settingsFor(config, env);
    const account = await identity();
    check(account, '请先登录 BOSS 直聘，再核对任务');
    checkAvailable();
    const token = randomUUID();
    const policy = exceptionStatus(env);
    plan = { config, account, token, version, exceptions:newExceptions(policy), expires:now() + 10 * 60000 };
    return { config, token, policy, total:totalGroups(config), mode:settings.mode, modelLabel,
      interval:settings.intervalSeconds, parts:settings.sequence?.length,
      templates:settings.mode === 'platform' ? [] : settings.mode === 'sequence'
        ? settings.sequence.map(i => settings.templates[i]) : settings.templates };
  }
  function verifyGreetingAccount({token,id}, account) {
    const scope = id ? store.read(id) : plan;
    check((id ? scope.state === 'paused' : token && scope?.token === token && scope.expires > now()) &&
      scope.config.mode !== 'platform', '请重新核对使用自定义招呼的任务');
    check(settingsVersion(account) === scope.account, '账号已变化，请使用核对任务时的账号');
  }
  async function start({ token, confirm, imageId:approved, speed }) {
    checkAvailable();
    check(confirm === true && token && plan?.token === token && plan.expires > now(), '请重新核对任务后确认启动');
    const { config, version, account, exceptions } = plan;
    confirmSpeed(config.speed,speed);
    check(imageId(approved) === imageId(config.imageId),'请重新核对图片简历');
    plan = null;
    const task = { schema:1, id:randomUUID(), config, version, account, created:now(), group:0, page:1,
      counts:initialCounts(), exceptions, timing:{processingMs:0,waitingMs:0}, queue:[], ids:[], signatures:[], log:[], nextAt:0, nextSearch:0,
      loaded:false, more:false, pending:false, state:'new', current:'' };
    return launch(task,speed);
  }
  function release() {
    cancel?.();
    cancel = null;
    pageId = undefined;
    current = null;
    lease?.release();
    lease = null;
  }
  async function launch(task,speed) {
    starting = true;
    try {
      try { lease = acquireApplyLock(env, { taskId:task.id, port:port() }); }
      catch { throw new InputError('当前账号正在执行其他操作，请稍后再试'); }
      const fresh = task.state === 'new';
      if (!fresh) {
        // Check the checkpoint again under the lease, before resuming.
        const locked = store.read(task.id, null);
        check(locked.state === 'paused' && !locked.pending && locked.updated === task.updated,
          '任务状态已变化，请刷新后重试');
        task = locked;
      }
      confirmSpeed(task.config.speed,speed);
      check(await identity() === task.account, '登录已失效或账号已切换，请使用原账号');
      check(!closed && available(), '请先结束其他浏览器操作');
      check(settingsFor(task.config, env).version === task.version, '招呼语、简历或 AI 配置已更新，请重新创建任务');
      // A checkpoint created before the policy picker was confirmed under strict matching.
      // Verify its original fingerprint before migrating the saved scope.
      if (!fresh && task.config.prefs.jobTypeMode === undefined) {
        task.config.prefs.jobTypeMode = 'strict';
        task.version = settingsFor(task.config, env).version;
      }
      current = task;
      task.exceptions ??= newExceptions(exceptionStatus(env));
      identify({taskId:task.id,speed:applySpeed(task.config.speed),mode:task.config.mode,ai:task.config.ai,hasImage:!!task.config.imageId,...typeContext(task.config.prefs)});
      record(fresh ? 'task.created' : 'task.resumed');
      if (!fresh && task.reason?.includes(PAUSE_REASON) && task.priorPending && task.config.mode === 'platform') {
        task.recheckId = task.queue[0]?.id;
      }
      task.state = 'running';
      task.reason = '';
      delete task.issue;
      task.current = '';
      log(task, now, fresh ? '已启动任务' : '已恢复进度', '共 ' + totalGroups(task.config) + ' 组城市与关键词');
      queueStep(task);
      return publicTask(task, port(), now(), true);
    } catch (err) { release(); throw err; }
    finally { starting = false; }
  }
  async function control({ id, action, confirm, imageId:approved, speed }) {
    check(!starting && ['pause','resume','stop'].includes(action), '任务状态正在变化或操作无效');
    if (action === 'resume') {
      checkAvailable();
      const paused = store.read(id);
      check(paused.state === 'paused' && confirm === true, '请确认继续原任务');
      check(imageId(approved) === imageId(paused.config.imageId),'请重新核对图片简历');
      return launch(paused,speed);
    }
    if (id !== current?.id || !current) {
      const task = store.read(id);
      check(!activeState(task.state), '请在启动任务的管理台操作');
      check(action === 'stop' && task.state === 'paused', '此任务已结束或已暂停');
      checkAvailable();
      let guard;
      try {
        try { guard = acquireApplyLock(env); }
        catch { throw new InputError('浏览器正在使用，请稍后再试'); }
        const latest = store.read(id);
        check(latest.state === 'paused', '任务状态已变化，请刷新');
        delete latest.issue;
        finish(latest, 'stopped', '已手动停止');
        store.write(latest);
        return publicTask(latest, null, now(), true);
      } finally { guard?.release(); }
    }
    const task = current;
    check(task.state === 'running' || (action === 'stop' && task.state === 'pausing'), '正在结束本次操作');
    task.state = action === 'pause' ? 'pausing' : 'stopping';
    if (!working) settle(task);
    else store.write(task);
    return publicTask(task, port(), now(), true);
  }
  function settle(task) {
    if (task.state === 'pausing') finish(task, 'paused', '已暂停，进度已保存在本机');
    if (task.state === 'stopping') finish(task, 'stopped', '已手动停止');
    if (task.state !== 'running') {
      finishWait(task,now());
      record('task.settled','info',{taskId:task.id,speed:applySpeed(task.config.speed),result:task.state,reason:task.reason,counts:task.counts,...task.timing});
      if (!task.issue || task.log[0]?.note !== task.reason) {
        log(task, now, task.reason, '', task.state === 'done' ? 'ok' : 'info');
      }
      try { store.write(task); } finally { release(); }
    } else queueStep(task);
  }
  function queueStep(task) {
    task.phase = task.queue.length ? '核对岗位' : '搜索岗位';
    task.current = task.queue.length ? label(task.queue[0]) : '';
    const at = now();
    const wait = Math.max(0, task.nextAt - at);
    beginWait(task,at);
    store.write(task);
    cancel = schedule(() => diagnosticScope(env,'task',task.queue.length ? 'apply' : 'search',() => runStep(task),{
      taskId:task.id, speed:applySpeed(task.config.speed), group:task.group+1, page:task.page, ...pair(task), ai:task.config.ai, hasImage:!!task.config.imageId,
      ...typeContext(task.config.prefs),
    }), wait);
  }
  const interrupted = new Error('任务已中断');
  function verify(task) {
    if (current !== task || (task.state !== 'running' && !(task.pending && task.state === 'pausing'))) throw interrupted;
    if (settingsFor(task.config, env).version !== task.version) throw new Error('招呼语设置已变化或 AI 配置已更新');
  }
  async function verifyIdentity(task, p) {
    check(await identity(p) === task.account, '账号已切换或登录失效');
    verify(task);
    return task.account;
  }
  function advance(task) {
    const { limit } = task.config;
    const { sent, pending } = task.counts;
    if (limit && sent >= limit) {
      finish(task, 'done', '已达到本次指定投递数量');
      return;
    }
    // An uncertain click may already have succeeded. Reserve it against
    // the authorized maximum without reporting it as a confirmed contact.
    if (limit && sent + pending >= limit) {
      finish(task, 'stopped', '仍有 ' + pending + ' 个沟通结果待核实，已停止以免超出本次投递数量');
      return;
    }
    if (task.queue.length || !task.loaded) return;
    task.loaded = false;
    if (task.more) task.page++;
    else {
      task.group++;
      task.signatures = [];
      if (task.group >= totalGroups(task.config)) {
        const unit = task.config.onePerCompany ? ' 家' : ' 个';
        const summary = limit ? '所有搜索组已完成，符合条件的新岗位不足，已确认 ' + sent + ' / ' + limit + unit : '所有搜索组已完成';
        finish(task, 'done', summary + (pending ? '，另有 ' + pending + ' 个岗位待核实，请查看原会话' : ''));
        return;
      }
      task.page = 1;
    }
    task.nextAt = Math.max(task.nextAt, task.nextSearch);
  }
  async function fetchPage(task, session) {
    const { config } = task;
    const { city, query } = pair(task);
    if (!task.cityCodes) {
      const names = config.prefs.cities.filter(name => name !== NATIONWIDE.name);
      const { resolved, unknown } = names.length ? await resolve(session.cdp, env, names) : { resolved:[], unknown:[] };
      const codes = config.prefs.cities.map(name => name === NATIONWIDE.name ? NATIONWIDE.code :
        resolved.find(c => cityKey(c.name) === cityKey(name))?.code);
      check(!unknown.length && codes.every(Boolean), '无法识别城市');
      task.cityCodes = codes;
    }
    await verifyIdentity(task, session.port);
    const cityCode = task.cityCodes[Math.floor(task.group / config.prefs.keywords.length)];
    const { jobs, hasMore } = await search({ cdp:session.cdp, query, city:cityCode, page:task.page, env });
    await verifyIdentity(task, session.port);
    check(Array.isArray(jobs) && typeof hasMore === 'boolean', '搜索结果无法确认');
    task.counts.pages++;
    task.counts.scanned += jobs.length;
    const signature = settingsVersion(jobs.map(j => j?.id).sort());
    const repeated = task.signatures.includes(signature);
    task.signatures.push(signature);
    const seen = new Set(task.ids);
    const valid = [], rejected = new Map();
    const skip = reason => {
      countFiltered(task.counts, reason);
      rejected.set(reason,(rejected.get(reason) || 0)+1);
    };
    for (const raw of jobs) {
      const card = taskCard(raw);
      if (!card) { skip('岗位卡片无效或信息缺失'); continue; }
      // An out-of-city recommendation may reappear in its own search group.
      if (!unfiltered(config.prefs) && city !== '全国' && cityKey(card.city) !== cityKey(city)) { skip('工作城市不符'); continue; }
      if (seen.has(card.id)) { task.counts.duplicates++; continue; }
      seen.add(card.id);
      task.ids.push(card.id);
      valid.push(card);
      const reason = filterCard(card, config, { city, query });
      if (reason) { skip(reason); continue; }
      if (!config.ai && typeMode(config.prefs) === 'loose' && !typeHints(card, config.prefs).length) {
        task.counts.typeKept = (task.counts.typeKept || 0) + 1;
      }
      task.queue.push(card);
    }
    if (valid.length) recordSeen(valid, env, { now:now(), warn:message => { throw new Error(message); } });
    task.more = hasMore && jobs.length > 0 && !repeated && (!config.pages || task.page < config.pages);
    if (rejected.size) record('search.rejected','skip',{counts:Object.fromEntries(rejected)});
    for (const [reason, count] of rejected) {
      if (isExclusionReason(reason)) log(task, now, '不投哪些 · ' + count + ' 个岗位', reason, 'skip');
    }
    record('search.filtered','ok',{total:jobs.length,count:task.queue.length,counts:task.counts,
      result:repeated ? 'repeated' : task.more ? 'more' : 'last'});
    task.loaded = true;
    task.nextSearch = now() + 2500 + Math.floor(random() * 2001);
    const typeSkips = [TYPE_CONFLICT,TYPE_UNKNOWN].filter(r => rejected.has(r)).map(r => '，' + r + ' ' + rejected.get(r)).join('');
    log(task, now, city + ' · ' + query + ' · 第 ' + task.page + ' 页',
      repeated ? '结果重复，本组停止翻页' :
        '搜索到 ' + jobs.length + ' 个，待核对 ' + task.queue.length + ' 个' +
        typeSkips + (task.more ? '' : '，本组最后一页'));
  }
  async function applyOne(task, session) {
    const card = task.queue[0];
    const config = task.config;
    if (task.recheckId === card.id) {
      // Resume can settle an interrupted platform greeting by reading the
      // existing chat. Neither branch retries the original click.
      delete task.recheckId;
      const prior = trackedJob(env,card.id);
      const at = Date.parse(prior?.updatedAt);
      const sameAttempt = prior?.status === 'pending' && at >= task.created && at <= task.updated;
      if (sameAttempt && prior.recruiterKey && prior.recruiterKey === contactRecruiterKey(card,env) &&
          await pausedPlatformReceipt(session.cdp,card,prior.recruiterKey,at).catch(()=>false)) {
        await verifyIdentity(task,session.port);
        markJobStatus([card.id],'applied',{env,job:card,now:now(),note:'暂停后已核实同一岗位和招聘者的发出记录'});
        task.counts.pending = --task.priorPending;
        task.counts.sent++;
        task.queue.shift();
        record('apply.reconciled','ok',{result:'outgoing'});
        log(task,now,label(card),'已从原会话核实，未重复发送','ok');
        return;
      }
    }
    // Only previously approved checkpoints can have a company limit. Keep
    // their original scope on resume. New tasks deduplicate by job and HR.
    const company = config.onePerCompany ? companyKey(card.company) : '';
    if (company && task.companies?.includes(company)) {
      task.counts.duplicates++;
      record('apply.dedup','skip',{reason:'本任务已尝试联系同一公司'});
      log(task,now,label(card),'本任务已尝试联系同一公司','skip');
      task.queue.shift();
      return;
    }
    const readSettings = () => settingsFor(config, env).settings;
    const result = planSelectedJobs({ jobs:[card], settings:readSettings(), env, now:now() });
    if (!result.selected.length) {
      task.counts.duplicates++;
      const skip = result.skipped[0]?.reason || '';
      record('apply.dedup','skip',{reason:skip});
      log(task, now, label(card), skip.startsWith('本地已标记') ? '已处理或待核实' : skip, 'skip');
      task.queue.shift();
      return;
    }
    let excluded = '';
    const outcome = await executeApply({
      cdp:session.cdp, port:session.port, env, now, jobs:[card], candidates:result.selected,
      generate, lease, readSettings, verifyScope:() => verify(task),
      picture:config.imageId ? {...imageOptions,id:config.imageId,accountKey:settingsVersion,
        canSend:()=>current === task && task.state === 'running'} : null,
      getIdentity:(_, p) => verifyIdentity(task, p),
      contact:async (job, options) => {
        verify(task);
        contactRecruiterKey(job, env);
        return contact(job, { ...options,
          onNotice:({kind,count,remaining}) => {
            const note = {reminder:'收到次数提醒',last:'本次是最后一次沟通',limit:'今日沟通已达上限'}[kind];
            log(task,now,'BOSS 平台提示',note + (count == null ? '' : ' · 今日已沟通 ' + count + ' 次') +
              (remaining == null ? '' : ' · 提示时还剩 ' + remaining + ' 次'),
              kind === 'reminder' ? 'info' : 'warn');
          },
          onSkip:why => { excluded = why; },
          prepareJob:async (cdp, source) => {
            const live = await detail(cdp, source, config.prefs, undefined, why => { excluded = why; });
            verify(task);
            if (!live) { excluded ||= '岗位详情与指定筛选条件不符'; return null; }
            if (config.ai) {
              await verifyIdentity(task, session.port);
              let decision;
              try {
                decision = await judge(live, config.prefs, env);
                excluded = decisionReason(decision, config.prefs, card);
              } catch (err) {
                failure('ai.judge',err);
                throw new ItemError('AI 判断失败，未投递该岗位');
              }
              verify(task);
              if (!excluded && typeMode(config.prefs) === 'loose' && !decision.types.length && !typeHints(card, config.prefs).length) {
                task.counts.typeKept = (task.counts.typeKept || 0) + 1;
              }
            } else if (typeMode(config.prefs) === 'smart' && !typeHints(card, config.prefs).length) {
              await verifyIdentity(task, session.port);
              task.counts.typeChecks = (task.counts.typeChecks || 0) + 1;
              excluded = await judgeMissingType(live, config.prefs, env, judgeType);
              verify(task);
            }
            return excluded ? null : live;
          },
          reserve() {
            verify(task);
            options.reserve();
            task.pending = true;
            if (company) (task.companies ??= []).push(company);
            task.counts.attempted++;
            task.counts.pending = (task.priorPending || 0) + 1;
            task.phase = '确认沟通结果';
            store.write(task);
          },
        });
      },
    });
    const entry = outcome.results[0];
    // Capture this before clearing pending for images and isolated receipts.
    // A post-click mismatch is a skip, but still counts as an attempt.
    if (task.pending || entry?.status === 'pending') task.nextAt = afterAttempt(config.speed,now,random);
    if (entry?.imageStatus === 'not_started') {
      task.counts.pictures ??= {sent:0, skipped:0, pending:0, failed:0};
      task.counts.pictures.notStarted = (task.counts.pictures.notStarted || 0) + 1;
    }
    async function abandon(reason,delivery) {
      try {
        await verifyIdentity(task,session.port);
        bindRunPage(session,pageId);
      } catch (err) {
        if (err === interrupted && !task.pending) throw interrupted;
        throw Object.assign(new Error(err.message,{cause:err}),{delivery});
      }
      const stop = noteException(env,task,reason);
      if (stop) {
        task.issue = {trace:currentTrace(),label:label(card),delivery};
        finish(task,'stopped',stop);
      }
    }
    if (outcome.aborted && !entry?.attachment && !entry?.stopReason) {
      if (entry?.status === 'pending') { task.pending = true; task.counts.pending = (task.priorPending || 0) + 1; }
      if (outcome.abortReason === interrupted.message && !task.pending) throw interrupted;
      const error = new Error(outcome.abortReason);
      if (entry) error.delivery = deliveryFacts(entry);
      if ((entry?.isolatedReceipt && task.pending) || (entry?.itemFailure && !task.pending)) {
        const note = deliveryReason(task.pending ? '本岗回执待核实，已跳过剩余发送' : entry.reason,error.delivery);
        await abandon(note,error.delivery);
        // Keep the attempt in both the job ledger and the task's limit.
        // Checkpoint only after dropping this job, never queue it for retry.
        if (task.pending) {
          task.priorPending = task.counts.pending;
          record('task.receiptPending','pending',{reason:note,counts:task.counts,result:'isolated'});
        }
        task.pending = false;
        task.queue.shift();
        log(task,now,label(card),note,'warn');
        return;
      }
      throw error;
    }
    if (entry.status === 'skipped' || entry.status === 'already_greeted') {
      if (entry.skipCode === 'experience_mismatch') {
        excluded = entry.reason;
        if (company) task.companies = task.companies.filter(name => name !== company);
      }
      record('apply.skipped','skip',{reason:excluded || entry.reason || entry.status});
      if (excluded) countFiltered(task.counts, excluded);
      else task.counts.duplicates++;
      log(task, now, label(card), excluded || '曾经沟通或已处理，已跳过', 'skip');
    } else {
      task.counts.sent++;
      const delivery = deliveryFacts(entry);
      if (entry.stopReason) {
        const complete = config.limit && task.counts.sent >= config.limit;
        finish(task,complete ? 'done' : 'stopped',
          (complete ? '已达到本次指定投递数量。' : '') + deliveryReason(entry.stopReason,delivery));
        if (!complete || delivery.image) task.issue = {trace:currentTrace(),label:label(card),delivery};
      }
      const note = entry.confirmedCount ? '已确认 ' + entry.confirmedCount + ' 条组合消息' :
        entry.greetingSource === 'fallback' ? '已使用备用模板' : '已确认沟通';
      const picture = entry.attachment;
      log(task, now, label(card), picture ? note + '。' + picture.reason : note,
        !picture || picture.status === 'sent' ? 'ok' : picture.status === 'skipped' ? 'skip' : 'warn');
      if (picture) {
        // The text is already confirmed. A subsequent image or page error
        // must never reserve a second slot for this contact.
        task.pending = false;
        task.counts.pending = task.priorPending || 0;
        task.counts.pictures ??= {sent:0, skipped:0, pending:0, failed:0};
        task.counts.pictures[picture.status]++;
        if (outcome.aborted && picture.isolated) {
          await abandon(deliveryReason(picture.reason,delivery),delivery);
        } else if (outcome.aborted) {
          noteException(env,task,picture.reason,{critical:true});
          task.issue = {trace:currentTrace(),label:label(card),delivery};
          finish(task,'stopped',deliveryReason(picture.reason,delivery));
        }
      }
    }
    task.pending = false;
    task.counts.pending = task.priorPending || 0;
    task.queue.shift();
  }
  async function runStep(task) {
    if (current !== task || working || task.state !== 'running') return;
    const started = now();
    if (started < task.nextAt) return queueStep(task);
    finishWait(task,started);
    working = true;
    let session;
    try {
      if (task.queue.length) identifyJob(task.queue[0]);
      record('browser.connect','start');
      await verifyIdentity(task);
      session = await connect(env,pageId);
      pageId = bindRunPage(session,pageId);
      await verifyIdentity(task, session.port);
      record('browser.connected');
      if (task.queue.length) await applyOne(task, session);
      else await fetchPage(task, session);
      if (task.state !== 'stopped' && task.state !== 'done') advance(task);
    } catch (err) {
      if (err !== interrupted || task.pending) {
        const delivery = err.delivery || (task.current ? {contact:task.pending ? 'unknown' : 'not_started',
          image:task.config.imageId ? 'not_started' : undefined} : undefined);
        task.issue = {trace:currentTrace(),label:task.current || task.phase,delivery};
        failure('task.stopped',err,{pending:task.pending,counts:task.counts,imageStatus:delivery?.image,
          confirmed:delivery?.confirmed,total:delivery?.total,attemptedCount:delivery?.attempted});
        const reason = reasonFor(err);
        const why = delivery ? deliveryReason(reason,delivery) : reason;
        if (err !== interrupted && !/沟通.*上限|最后一次沟通/.test(reason)) noteException(env,task,why,{critical:true});
        if (task.current) log(task, now, task.current, why, 'warn');
        const pause = reason === PAUSE_REASON && task.state !== 'stopping';
        finish(task, pause ? 'paused' : 'stopped', why);
        if (pause && task.pending) {
          // A manual resume rechecks the persisted reservation and skips this
          // job. Keep the original pending count visible after later successes.
          task.priorPending = task.counts.pending;
          task.pending = false;
        }
      }
    } finally {
      try { session?.cdp.close(); } catch { /* Browser already closed. */ }
      finishWork(task,started,now());
      working = false;
      try { settle(task); }
      catch (err) { failure('task.checkpoint',err,{pending:task.pending}); release(); } // Never advance after a failed write.
    }
  }
  function close() {
    closed = true;
    plan = null;
    if (current?.state === 'running') current.state = 'pausing';
    if (current && !working) settle(current);
  }
  return { preview, start, list, control, close, verifyGreetingAccount, active:() => !!(starting || current || owner()) };
}
