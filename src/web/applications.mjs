import { randomUUID } from 'node:crypto';
import { currentTrace, failure, identify, identifyJob, record } from '../core/diagnostics.mjs';
import { deliveryFacts, deliveryReason } from './delivery.js';
import { executeApply, planSelectedJobs } from '../core/apply.mjs';
import { contactJob, sessionIdentity } from '../core/auto-contact.mjs';
import { PAUSE_REASON, LAST_REASON } from '../core/contact-guard.mjs';
import { findChrome } from '../core/chrome.mjs';
import { openSession } from '../core/session.mjs';
import { evalJs } from '../core/cdp.mjs';
import { DETAIL_EXPR, parseDetail } from '../core/detail.mjs';
import { buildDetailUrl, sameJob } from '../core/contact-page.mjs';
import { activityReason, applyFilters } from '../core/filter.mjs';
import { filterPrefs } from '../core/matching.mjs';
import { getDailyUsage, dateKey, detectRiskState, PAGE_RISK_EXPR } from '../core/safety.mjs';
import { afterAttempt, applySpeed, beginWait, confirmSpeed, finishWait, finishWork } from './apply-pacing.mjs';
import { loadGreetingSettings, settingsVersion, usesModelApi } from '../core/greetings.mjs';
import { aiStatus } from '../core/ai-config.mjs';
import { loadResume } from '../core/resume.mjs';
import { imageId, requireImage } from '../core/resume-image.mjs';
import { contactRecruiterKey } from '../core/tracker.mjs';
import { InputError } from './workspace.mjs';
import { judgeMissingType } from './task-rules.mjs';
import { typeMode, unfiltered } from './job-types.js';
import { ItemError, exceptionStatus, newExceptions, noteException } from '../core/task-exceptions.mjs';

const check = (ok, reason) => { if (!ok) throw new InputError(reason); };
const minute = 60000;
const normalize = value => String(value || '').normalize('NFKC').replace(/\s+/g, '');
const titles = { applied:'已投递', ignored:'已忽略', pending:'待核实', interview:'面试中' };
export const safeReason = reason => {
  const text = String(reason || '');
  if (text.includes(PAUSE_REASON)) return PAUSE_REASON;
  if (text.includes(LAST_REASON)) return LAST_REASON;
  if (/AI 判断/.test(text)) return 'AI 判断失败，未投递该岗位，任务已停止';
  if (/自动招呼|自动打招呼/.test(text)) return '请先在「招呼语设置」检测或一键关闭 BOSS 自动招呼，再使用自定义招呼语';
  if (/安全验证|频繁操作|操作频繁|风控/.test(text)) return 'BOSS 提示安全验证或操作频繁，请在专用窗口核实';
  if (/标签页有未发送的草稿/.test(text)) return 'BOSS 聊天页有未发送的草稿，已停止。请先处理原会话中的草稿';
  if (/原 BOSS 标签页|CDP socket closed/.test(text)) return '原 BOSS 标签页已关闭、跳转或断开连接，已停止。请检查专用浏览器和投递记录';
  if (/当前聊天已变化|原会话不再处于选中状态|当前打开的聊天与岗位或招聘者不符/.test(text)) return '选中的聊天已变化，已停止。请检查原会话，勿重复发送';
  if (/登录|账号|身份/.test(text)) return '登录已失效或账号已切换，请重新登录并预览';
  if (/上限|额度|次数已用完|明天再试/.test(text)) return 'BOSS 提示沟通已达上限，本轮已停止';
  if (/过期|到期/.test(text)) return '本次授权已到期，请重新预览';
  if (/简历|设置已变化/.test(text)) return '简历、AI 配置或招呼语设置已变化，请重新预览';
  if (/已有投递/.test(text)) return '另一个投递或跟进任务正在使用该账号';
  if (/首聊会话|空白首聊|首聊历史|空白招呼框|已进入沟通或页面已变化|已经进入沟通，未追加招呼/.test(text)) {
    return '未能核实首次沟通窗口或会话记录';
  }
  if (/未能在原岗位确认|未能确认沟通结果|无法确认点击/.test(text)) return '未能在原岗位确认沟通结果';
  if (/超时|timed? ?out/i.test(text)) return '等待专用浏览器响应超时，请检查窗口和网络连接';
  if (/未找到.*浏览器|未找到 Chrome/.test(text)) return '未找到专用浏览器，请先安装 Chrome 或 Edge';
  if (/连接异常|ECONNRESET|ECONNREFUSED|socket closed|fetch failed/i.test(text)) return '连接中断，请检查网络和专用浏览器';
  if (/已有消息|其他会话|对方可能已回复/.test(text)) return '会话已有消息或已变化，已停止';
  if (/无法确认招呼语发送结果/.test(text)) return '未收到可核实的发送回执，已停止';
  if (/招聘者|岗位信息|岗位内容|岗位详情|授权岗位|目标岗位/.test(text)) return '岗位或招聘者信息已变化，请重新搜索并核对';
  return '无法确认本次操作，请检查专用浏览器及投递记录';
};

// Search results use the brand; details can use the full legal company name.
// Bind the live JD to the exact posting and recruiter before using its fields
// for the existing atomic check-and-click guard or the optional AI provider.
export async function readApplicationDetail(cdp, card, prefs, evaluate = evalJs, onSkip) {
  const expectedUrl = buildDetailUrl(card.id);
  const verifyPage = async () => {
    const page = await evaluate(cdp, PAGE_RISK_EXPR, { timeoutMs: 3500 });
    const risk = detectRiskState(page);
    check(!risk.risk, risk.reason);
    check(sameJob(page?.href, expectedUrl), '当前页面与授权岗位不符');
    check(!page.live?.some(n=>n.modal), '岗位页面有未处理的弹窗，请核实');
  };
  let raw;
  try { raw = await evaluate(cdp, DETAIL_EXPR, { timeoutMs: 8000 }); }
  catch (err) {
    if (!onSkip || err.message !== 'CDP timeout: Runtime.evaluate') throw err;
    await verifyPage();
    throw new ItemError('岗位详情读取超时',{cause:err});
  }
  const { job } = parseDetail(raw);
  check(job && job.id === card.id && sameJob(job.url, expectedUrl) &&
    (!card.bossName || job.bossName === card.bossName), '岗位信息或招聘者已变化');
  if (!job.jd || !normalize(job.title) || (card.city && normalize(job.city) !== normalize(card.city)) ||
      (card.salary && normalize(job.salary) !== normalize(card.salary))) {
    check(onSkip,'岗位信息或招聘者已变化');
    await verifyPage();
    throw new ItemError('岗位信息缺失或城市、薪资已变化');
  }
  const brand = normalize(card.company);
  const brands = Array.isArray(raw.brands) ? raw.brands : [];
  // A masked brand can appear verbatim on the agency's page. That is not proof of the employer.
  const anonymous = /某.*(?:公司|企业|集团|机构|银行|大厂)|^(?:雇主|公司|企业)(?:名称)?(?:匿名|保密|未公开)$/.test(brand);
  const agency = [job.bossTitle, ...brands].some(name => /猎头|代招/.test(name));
  // Only a verified job page can be skipped. Other identity changes and
  // ambiguous page states must still stop the batch before any click.
  const skip = async reason => {
    await verifyPage();
    onSkip?.(reason);
    return null;
  };
  const titleChanged = normalize(job.title) !== normalize(card.title);
  check(!titleChanged || onSkip, '岗位信息或招聘者已变化');
  if (anonymous || (!job.company && agency)) {
    return skip('匿名代招，无法核实实际雇主');
  }
  // Only accept the same complete brand in all three locations, on an
  // already matched job and recruiter. Do not guess from a logo or prefix.
  if (!job.company && card.bossId && card.bossName && raw.pairedBrand && raw.pairedBrand === card.company) {
    job.company = raw.pairedBrand;
    job.brandOnly = true;
    record('job.employer','ok',{result:'matched_brand'});
  }
  if (onSkip && !job.company) return skip('详情页缺少公司信息，无法核实雇主');
  check(job.company && brand && (normalize(job.company) === brand || brands.some(name => normalize(name) === brand)),
    '无法核实岗位所属公司或招聘者');
  if (titleChanged) return skip('详情页与搜索卡片的岗位标题不一致');
  const complete = { ...job, bossId:card.bossId, verifiedBrand:card.company,
    activeText:job.activeText || card.activeText };
  if (unfiltered(prefs)) return complete;
  const inactive = activityReason(job,prefs,true);
  if (inactive) return skip(inactive);
  const { rejected } = applyFilters([complete], filterPrefs(prefs, { mode:'broad' }));
  if (rejected.length) {
    return onSkip ? skip(rejected[0].reasons.join('，')) : null;
  }
  // Optional fields can change while waiting for an AI decision. Recheck
  // the ones this task relies on in the same page operation as the click.
  if (prefs.excludeLocations?.length) complete.checkAddress = true;
  if (prefs.excludeIndustries?.length) complete.checkIndustry = true;
  if (prefs.excludeKeywords?.length || prefs.avoid?.length || prefs.excludeCategories?.length) complete.checkTags = true;
  return complete;
}

export async function connectBrowser(env,pageId) {
  const chromePath = findChrome({ env });
  check(chromePath, '未找到专用浏览器');
  return openSession({ chromePath, env, pageId });
}

export function bindRunPage(session, pageId) {
  check(!session.cdp.closed && (!pageId || session.pageId === pageId), '原 BOSS 标签页已关闭或已变化');
  return session.pageId;
}

const publicCard = ({ id, title, company, city, salary }) => ({ id, title, company, city, salary });
const isActive = run => ['running','paused'].includes(run?.state);

// One server-owned preview, then one short-lived run. No worker, timers or
// saved confirmation: only a fresh, single-use ticket can advance one posting.
export function createApplications({ workspace, env, now = Date.now, getIdentity = sessionIdentity,
  connect = connectBrowser, contact = contactJob, detail = readApplicationDetail, judgeType, generate, random = Math.random, imageOptions }) {
  let plan, run, working = false, normalNextAt = 0;
  const expired = task => now() >= task.until || dateKey(now()) !== task.day;
  const quota = () => getDailyUsage(env, now(), { warn: () => { throw new InputError('请检查本机的沟通统计文件'); } });
  const version = (settings, typeChecks) => settingsVersion({ settings, resume:settings.mode === 'ai' ? loadResume(env) : '',
    apiVersion:usesModelApi(settings) || typeChecks ? aiStatus(env).version : undefined });
  const identity = async port => {
    try { return await getIdentity(env, port); } catch { return null; }
  };
  function expire() {
    if (isActive(run) && expired(run)) {
      finishWait(run,now());
      run.state = 'stopped';
      run.reason = '本轮已过期，请重新预览';
    }
  }
  function idle() {
    expire();
    check(!working && !isActive(run), '已有投递任务，请先结束本轮');
  }
  async function preview({ source, ids, prefs, limit, imageId:requested, speed:requestedSpeed }) {
    idle();
    plan = null;
    const speed = applySpeed(requestedSpeed);
    const picture = imageId(requested);
    requireImage(env,picture);
    check(limit === undefined || (Number.isSafeInteger(limit) && limit >= 1), '本次投递上限应为正整数');
    const batch = workspace.applicationBatch(source, ids, prefs);
    const settings = loadGreetingSettings(env);
    const usage = quota();
    const result = planSelectedJobs({ jobs:batch.jobs, greetings:batch.greetings, limit, env, now:now() });
    const cards = new Map(batch.jobs.map(job => [job.id, job]));
    const entries = result.selected.map(item => ({ job:cards.get(item.id), item, status:'waiting', reason:'' }));
    const typeChecks = entries.filter(e => e.job.needsTypeCheck).length;
    const demo = batch.meta.kind === 'demo';
    working = true;
    try {
      const account = entries.length && !demo ? await identity() : null;
      const model = usesModelApi(settings) || typeChecks ? aiStatus(env) : null;
      if (typeChecks && !demo) check(model.available, model.error || '智能补判需要先在「AI 配置」设置模型服务');
      const token = account ? randomUUID() : null;
      const policy = exceptionStatus(env);
      if (token) plan = { token, entries, picture, speed, identity:account, mode:settings.mode, source, prefs:batch.prefs, timestamp:batch.meta.time,
        exceptions:newExceptions(policy), day:usage.day, typeChecks, version:version(settings, typeChecks), until:now() + 10 * minute };
      return { token, demo, policy, speed, imageId:picture, quota:usage, mode:settings.mode, remote:usesModelApi(settings),
        typeChecks, jobTypes:batch.prefs.jobTypes, jobTypeMode:typeMode(batch.prefs),
        modelLabel:model?.available ? model.label : undefined,
        selected:entries.map(({ job, item }) => ({ ...publicCard(job), greetingSource:item.greetingSource,
          needsTypeCheck:job.needsTypeCheck,
          messages:item.greetingMessages || (item.greeting ? [item.greeting] : []), intervalSeconds:item.intervalSeconds })),
        skipped:result.skipped.map(({ id, title, company, reason }) => ({ id, title, company,
          reason:reason.replace(/本地已标记为 (\w+)/, (_, key) => titles[key] || '已处理') })) };
    } finally { working = false; }
  }

  function status({ runId } = {}) {
    if (!runId) {
      expire();
      return { activeRunId:isActive(run) || run?.entries.some(e => e.status === 'sending') ? run.id : null };
    }
    check(run && runId === run.id, '投递任务不存在，请刷新后重新预览');
    expire();
    return { runId:run.id, state:run.state, working, reason:run.reason, ticket:run.ticket, issue:run.issue,
      exceptions:{...run.exceptions},
      speed:run.speed, timing:{...run.timing}, delayMs:isActive(run) ? Math.max(0, run.nextAt - now()) : 0, quota:quota(),
      entries:run.entries.map(({ job, status, reason, confirmed, delivery, trace }) =>
        ({ ...publicCard(job), status, reason, confirmed, delivery, trace })) };
  }

  function verifyGreetingAccount({token}, account) {
    check(token && plan?.token === token && !expired(plan) && plan.mode !== 'platform',
      '请重新预览使用自定义招呼的投递名单');
    check(account === plan.identity, '账号已变化，请重新预览投递名单');
  }
  async function start({ token, confirm, imageId:approved, speed }) {
    idle();
    check(token && token === plan?.token && confirm === true && !expired(plan), '请先确认当前有效的投递预览');
    confirmSpeed(plan.speed,speed);
    check(imageId(approved) === plan.picture,'请重新核对图片简历');
    requireImage(env,plan.picture);
    const agreed = plan;
    plan = null;
    working = true;
    try {
      check(await identity() === agreed.identity, '登录已失效或账号已变化，请重新预览');
      const batch = workspace.applicationBatch(agreed.source, agreed.entries.map(e => e.job.id), agreed.prefs);
      check(batch.meta.kind !== 'demo' && batch.meta.time === agreed.timestamp &&
        settingsVersion(batch.jobs) === settingsVersion(agreed.entries.map(e => e.job)), '岗位批次已变化，请重新预览');
      check(!expired(agreed) && version(loadGreetingSettings(env), agreed.typeChecks) === agreed.version, '预览已过期或设置已变化，请重新预览');
      quota();
      run = { ...agreed, id:randomUUID(), ticket:randomUUID(), nextAt:agreed.speed === 'fast' ? 0 : normalNextAt,
        timing:{processingMs:0,waitingMs:0}, state:'running', reason:'', until:now() + 30 * minute };
      beginWait(run,now());
      identify({runId:run.id,speed:run.speed});
    } finally { working = false; }
    return status({ runId:run.id });
  }

  function control({ runId, action, speed }) {
    check(runId && run?.id === runId, '投递任务不存在');
    expire();
    check(isActive(run) && ['pause','resume','stop'].includes(action), '任务已结束或操作无效');
    if (action === 'resume') {
      check(run.state === 'paused' && !working, '请等待当前岗位处理结束');
      confirmSpeed(run.speed,speed);
    }
    run.state = { pause:'paused', resume:'running', stop:'stopped' }[action];
    if (action === 'resume') beginWait(run,now());
    else finishWait(run,now());
    if (action !== 'pause') delete run.issue;
    if (action === 'resume') run.reason = '';
    run.ticket = randomUUID();
    if (action === 'stop') run.reason = '已手动停止，未处理的岗位不会继续投递';
    return status({ runId });
  }

  async function next({ runId, ticket }) {
    expire();
    check(runId && runId === run?.id && !working && run.state === 'running' && ticket === run.ticket,
      '本次投递已暂停、正在执行或凭据已失效');
    const started = now();
    if (started < run.nextAt) return status({ runId });
    finishWait(run,started);
    const entry = run.entries.find(e => e.status === 'waiting');
    check(entry, '没有待投递的岗位');
    working = true;
    run.ticket = randomUUID();
    entry.status = 'sending';
    identify({runId:run.id,speed:run.speed,index:run.entries.indexOf(entry)+1,total:run.entries.length,hasImage:!!run.picture,
      jobTypeMode:typeMode(run.prefs),jobTypes:run.prefs.jobTypes.join('、') || '不限'});
    identifyJob(entry.job);
    let session, interrupted = false, reserved = false, excluded = '';
    delete entry.trace;
    delete entry.delivery;
    const verifyScope = () => {
      expire();
      if (run.state === 'stopped' || (!reserved && run.state === 'paused')) {
        interrupted = true;
        throw new InputError('任务已暂停或停止');
      }
      check(version(loadGreetingSettings(env), run.typeChecks) === run.version, '简历、AI 配置或招呼语设置已变化');
      requireImage(env,run.picture);
    };
    try {
      verifyScope();
      check(await identity() === run.identity, '账号已变化');
      session = await connect(env,run.pageId);
      run.pageId = bindRunPage(session,run.pageId);
      const result = await executeApply({ cdp:session.cdp, port:session.port, jobs:[entry.job],
        candidates:[entry.item], now, env, generate, verifyScope,
        picture:run.picture ? {...imageOptions, id:run.picture, canSend:()=>run.state === 'running'} : null,
        getIdentity:async (_, port) => {
          check(await identity(port) === run.identity, '账号已变化');
          return run.identity;
        },
        contact:(job, options) => {
          verifyScope();
          contactRecruiterKey(job, env);
          return contact(job, { ...options,
            onSkip:why => { excluded = why; },
            async prepareJob(cdp, card) {
              const live = await detail(cdp, card, run.prefs, evalJs, why => { excluded = why; });
              if (!live || !entry.job.needsTypeCheck) return live;
              check(await identity(session.port) === run.identity, '账号已变化');
              verifyScope();
              excluded = await judgeMissingType(live, run.prefs, env, judgeType);
              verifyScope();
              return excluded ? null : live;
            },
            reserve() {
              options.reserve();
              reserved = true;
            } });
        } });
      const outcome = result.results[0];
      if (!['skipped','already_greeted'].includes(outcome.status)) entry.delivery = deliveryFacts(outcome);
      if (outcome.status === 'pending') reserved = true;
      if (outcome.confirmedCount != null) entry.confirmed = outcome.confirmedCount;
      const abandon = async () => {
        check(await identity(session.port) === run.identity, '账号已变化');
        verifyScope();
        bindRunPage(session,run.pageId);
        entry.trace = currentTrace();
        const stop = noteException(env,run,entry.reason);
        if (stop) {
          run.state = 'stopped';
          run.reason = stop;
        }
      };
      if (result.aborted && ((reserved && outcome.isolatedReceipt) || (!reserved && outcome.itemFailure))) {
        entry.reason = deliveryReason(reserved ? '本岗回执待核实，已跳过剩余发送' : outcome.reason,entry.delivery);
        await abandon();
        entry.status = reserved ? 'pending' : 'failed';
        if (reserved) record('applications.receiptPending','pending',{reason:entry.reason,result:'isolated'});
      } else if (result.aborted && !outcome.attachment && !outcome.stopReason) {
        throw new InputError(result.abortReason);
      } else if (outcome.status === 'skipped' || outcome.status === 'already_greeted') {
        entry.status = 'skipped';
        entry.reason = excluded || outcome.reason || 'BOSS 显示此前已经沟通';
      } else {
        entry.status = 'sent';
        entry.reason = outcome.greetingSource === 'fallback' ? '已使用备用模板' : '';
        if (outcome.stopReason) {
          run.state = 'stopped';
          run.reason = deliveryReason(outcome.stopReason,entry.delivery);
          entry.reason = run.reason;
        }
        if (outcome.attachment) {
          entry.reason = [entry.reason,outcome.attachment.reason].filter(Boolean).join('。');
          if (result.aborted && outcome.attachment.isolated) {
            await abandon();
          } else if (result.aborted) {
            run.state = 'stopped';
            run.reason = deliveryReason(outcome.attachment.reason,entry.delivery);
            noteException(env,run,run.reason,{critical:true});
          }
        }
      }
    } catch (err) {
      if (interrupted && !reserved) entry.status = 'waiting';
      else {
        failure('applications.next',err,{pending:reserved});
        if (entry.status !== 'sent') entry.status = reserved ? 'pending' : 'failed';
        const why = safeReason(err.message);
        if (!interrupted && !/沟通.*上限|最后一次沟通/.test(why)) noteException(env,run,why,{critical:true});
        entry.delivery ??= {contact:reserved ? 'unknown' : 'not_started',image:run.picture ? 'not_started' : undefined};
        entry.reason = deliveryReason(why,entry.delivery);
        const pause = why === PAUSE_REASON && run.state === 'running';
        if (pause && !reserved) entry.status = 'waiting';
        run.state = pause && run.entries.some(e => e.status === 'waiting') ? 'paused' : 'stopped';
        run.reason = entry.reason;
      }
    } finally {
      if (entry.reason && !['running','done'].includes(run.state) &&
          (run.reason === entry.reason || run.reason?.endsWith(entry.reason) || ['failed','pending'].includes(entry.delivery?.image))) {
        entry.trace = currentTrace();
        run.issue = {trace:entry.trace,label:entry.job.title + ' · ' + entry.job.company,delivery:entry.delivery};
      }
      try { session?.cdp.close(); } catch { /* The browser may have already closed. */ }
      finishWork(run,started,now());
      record('applications.result','info',{result:entry.status,reason:entry.reason,confirmed:entry.confirmed,...run.timing});
      working = false;
      if (reserved) {
        run.nextAt = afterAttempt(run.speed,now,random);
        if (run.speed === 'normal') normalNextAt = run.nextAt;
      }
      // Expire abandoned queues, without interrupting a long active batch.
      if (run.state === 'running' && !expired(run)) run.until = now() + 30 * minute;
    }
    if (isActive(run) && run.entries.every(e => e.status !== 'waiting')) {
      run.state = 'done';
      const pending = run.entries.filter(e=>e.status === 'pending').length;
      if (pending) run.reason = '本轮名单已处理完毕，' + pending + ' 个岗位待核实，请查看原会话，勿补发';
    }
    if (run.state === 'running') beginWait(run,now());
    return status({ runId });
  }
  return { preview, start, status, control, next, verifyGreetingAccount,
    running:() => { expire(); return working || run?.state === 'running'; } };
}
