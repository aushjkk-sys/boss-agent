/**
 * Safeguarded batch greeting / application engine for Boss Zhipin.
 *
 * Based on live Stage 4A DOM probe:
 * - Visible primary button: `a.btn.btn-startchat` (with `data-isfriend`, `data-url`)
 * - Already greeted signal: `data-isfriend === 'true' || '1'` or label includes `继续沟通`
 * - Enforces: dry-run preview by default, score threshold, tracker dedup,
 *   randomized delay between applications, and immediate platform circuit-breaker.
 */
import { sleep } from './cdp.mjs';
import { identify, identifyJob, record, failure } from './diagnostics.mjs';
import { attachAfterContact } from './application-image.mjs';
import { ItemError } from './task-exceptions.mjs';
import { requireImage } from './resume-image.mjs';
import { withApplyLock } from './apply-lock.mjs';
export { withApplyLock } from './apply-lock.mjs';
import { loadTracker, markJobStatus, alreadyAttempted, contactState, reserveContact, recruiterKey, skipReservedContact } from './tracker.mjs';
import { withDatabase } from './database.mjs';
import { loadPrefs } from './prefs.mjs';
import { exclusionReasons } from './exclusions.mjs';
import { broadExclusion, matchingPolicy } from './matching.mjs';
import { contactJob, contactWithGreeting, sessionIdentity } from './auto-contact.mjs';
import { MISMATCH_REASON } from './contact-guard.mjs';
import { IsolatedReceiptError } from './first-chat.mjs';
import { buildDetailUrl } from './contact-page.mjs';
import { chooseGreeting, loadGreetingSettings, settingsVersion, usesModelApi } from './greetings.mjs';
import { aiStatus } from './ai-config.mjs';
export { buildDetailUrl, defaultInspectDetail, sameJob, INSPECT_STARTCHAT_EXPR } from './contact-page.mjs';
import { getDailyUsage, recordGreetUsage, randomApplyDelayMs } from './safety.mjs';

function normalizeThreshold(scores, minScore) {
  if (!scores.length) return minScore;
  const max = Math.max(...scores);
  // Auto-adapt if caller passed legacy 100-point scores while default minScore is 3.5.
  if (max > 5 && minScore <= 5) return minScore * 20;
  return minScore;
}

/**
 * Pure + local-state dry-run planner: decides which jobs are eligible to greet,
 * deduplicates against the tracker, enforces minScore and any explicit per-run limit.
 */
export function planApply(options) {
  return withDatabase(options.env,()=>planBatch(options, false));
}

// The Web workspace has already filtered these cards. Keep this entry point
// separate so no CLI/MCP argument can bypass the scored or broad matching rules.
export function planSelectedJobs({ jobs, greetings, limit, env, now, settings }) {
  return withDatabase(env,()=>planBatch({ jobs, greetings, limit, env, now }, true, settings));
}

function planBatch({
  jobs = [],
  evaluation = {},
  greetings = {},
  matching,
  prefs,
  minScore = null,
  limit,
  env = process.env,
  now = Date.now(),
} = {}, preselected, taskSettings) {
  if (!preselected && !prefs) prefs = loadPrefs(env, { warn: message => { throw new Error(message); } });
  const policy = matchingPolicy(matching, prefs);
  const usage = getDailyUsage(env, now);
  const tracker = loadTracker(env, {ids:(jobs || []).map(job=>String(job?.id || '').trim()),warn:message=>{throw new Error(message);}});
  const settings = taskSettings || loadGreetingSettings(env);
  const model = usesModelApi(settings) ? aiStatus(env) : null;
  const effectiveMinScore = minScore !== null && minScore !== undefined ? Number(minScore) : usage.minScore;
  const numericScores = (jobs || [])
    .map((j) => evaluation?.[j?.id]?.score)
    .filter((v) => typeof v === 'number' && !Number.isNaN(v));
  const threshold = preselected || (policy && minScore == null) ? null : normalizeThreshold(numericScores, effectiveMinScore);

  const candidates = [];
  const skipped = [];
  const seenIds = new Set();
  const seenRecruiters = new Set();

  for (const job of jobs || []) {
    const id = job && job.id ? String(job.id).trim() : '';
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);

    const tracked = tracker.jobs[id];
    if (preselected) {
      const key = recruiterKey(job) || tracked?.recruiterKey;
      let reason = job.excluded || '';
      if (job.valid === false) reason = '岗位已失效';
      if (tracked?.recruiterKey && tracked.recruiterKey !== key) reason = '招聘者已变化，请重新核实';
      if (key && seenRecruiters.has(key)) reason = '本批已包含同一位招聘者';
      if (settings.mode !== 'platform' && !key) reason = '自定义招呼需要可核实的招聘者，请重新搜索';
      if (reason) {
        skipped.push({ id, title: job.title, company: job.company, reason });
        continue;
      }
    }
    const status = tracked?.status || job.trackStatus;
    if (['applied', 'interview', 'ignored', 'pending'].includes(status)) {
      skipped.push({ id, title: job.title || '', company: job.company || '', reason: `本地已标记为 ${status}` });
      continue;
    }

    if (alreadyAttempted(job, tracker, env)) {
      skipped.push({ id, title: job.title, company: job.company, reason: '本岗位或招聘者已有沟通尝试' });
      continue;
    }
    const ev = evaluation?.[id] || null;
    if (!preselected) {
      const reason = policy ? broadExclusion(job, ev, policy, prefs) : exclusionReasons(job, prefs).join('，');
      if (reason) {
        skipped.push({ id, title: job.title, company: job.company, reason });
        continue;
      }
    }
    if (!policy && ev && Object.hasOwn(ev, 'shouldApply') && ev.shouldApply !== true) {
      skipped.push({ id, title: job.title || '', company: job.company || '', reason: '评估未明确同意投递' });
      continue;
    }
    const score = ev?.score;
    if (threshold !== null && (!Number.isFinite(score) || score < 0 || score > 100 || !Number.isFinite(threshold))) {
      skipped.push({ id, title: job.title || '', company: job.company || '', reason: '缺少有效评分或阈值' });
      continue;
    }
    if (threshold !== null && score < threshold) {
      skipped.push({ id, title: job.title || '', company: job.company || '', reason: `评分 ${score} 低于阈值 ${threshold}` });
      continue;
    }

    if (preselected) seenRecruiters.add(recruiterKey(job) || tracked?.recruiterKey);
    const draft = chooseGreeting(settings, job, model ? '' : (greetings?.[id] || ev?.greeting));
    candidates.push({
      id,
      title: String(job.title || ''),
      company: String(job.company || ''),
      salary: String(job.salary || job.salaryRaw || ''),
      url: job.url || buildDetailUrl(job),
      lid: job.lid || '',
      securityId: job.securityId || '',
      score: Number.isFinite(score) ? score : null,
      ...(policy ? { matchedDirections: ev.matchedDirections, jobTypes: ev.jobTypes || [], reason: ev.reason } : {}),
      greeting: draft.text, greetingSource: draft.source, greetingVersion: settingsVersion(settings),
      ...(draft.messages ? { greetingMessages: draft.messages, intervalSeconds: draft.intervalSeconds } : {}),
      ...(model ? { apiVersion:model.version, greetingNote:model.available ? '实投时生成 AI 招呼，预演展示备用模板' : '未配置模型，使用备用模板' } : {}),
    });
  }

  if (!policy && !preselected) candidates.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('本次投递上限应为正整数');
  const maxAllowed = limit ?? candidates.length;
  const selected = candidates.slice(0, maxAllowed);
  const deferred = candidates.slice(maxAllowed);

  for (const item of deferred) {
    skipped.push({
      id: item.id,
      title: item.title,
      company: item.company,
      reason: preselected ? '超出本次投递上限' : `超出本次上限（limit=${maxAllowed}）`,
    });
  }

  return {
    day: usage.day,
    quota: usage,
    threshold,
    ...(policy ? { matching: policy, eligibleCount: candidates.length, deferredCount: deferred.length } : {}),
    selectedCount: selected.length,
    skippedCount: skipped.length,
    selected,
    skipped,
  };
}

export function executeApply(options) {
  return withApplyLock(options.env || process.env, () => executeApproved(options), options.lease);
}

async function executeApproved({
  cdp, port, candidates = [], jobs = [], env = process.env, now = () => Date.now(),
  delay = sleep, onProgress = () => {}, contact = contactJob, getIdentity = sessionIdentity, generate,
  verifyScope = () => {}, readSettings = loadGreetingSettings, picture,
} = {}) {
  const results = [], warnings = [];
  const time = () => typeof now === 'function' ? now() : now;
  const warn = message => { throw new Error(message); };
  const settings = readSettings(env);
  const snapshot = JSON.stringify(settings);
  const apiVersion = usesModelApi(settings) && aiStatus(env).version;
  const identity = await getIdentity(env, port);
  if (!identity) throw new Error('请先登录 BOSS 直聘');
  const verifySettings = () => {
    verifyScope();
    if (JSON.stringify(readSettings(env)) !== snapshot) throw new Error('招呼语设置已变化，请重新预演');
    if (apiVersion && aiStatus(env).version !== apiVersion) throw new Error('AI 设置已变化，请重新预演');
  };
  let greetedCount = 0;
  let waitBeforeNext = false;
  let abortReason = '';
  for (const item of candidates) {
    let reserved = false, startedAt, imageStarted = false;
    const job = jobs.find(j => j.id === item.id) || item;
    identifyJob(job);
    identify({mode:settings.mode});
    const total = settings.mode === 'sequence' ? settings.sequence.length : settings.mode === 'platform' ? 0 : 1;
    record('apply.preflight','start',{total,hasImage:!!picture});
    if (picture) record('image.planned','info',{imageStatus:'waiting',reason:'等待本次首次沟通确认后发送图片'});
    const { id, title, company } = item;
    try {
      if (item.greetingVersion && item.greetingVersion !== settingsVersion(settings)) throw new Error('招呼语设置已变化，请重新预演');
      if (item.apiVersion && item.apiVersion !== apiVersion) throw new Error('AI 设置已变化，请重新预演');
      if (!/^[\w~-]+$/.test(id) || Object.hasOwn(Object.prototype, id) || !job.title) throw new Error('岗位信息无效');
      const {tracked,attempted} = contactState(job,env);
      if ((tracked && tracked.status !== 'seen') || attempted) {
        record('apply.dedup','skip',{reason:'已沟通或待核实'});
        results.push({ id, status: 'skipped', reason: '已沟通或待核实' });
        continue;
      }
      // Consume each attempt's delay once. A filtered detail must not
      // reinstate a delay already observed before reading that detail.
      if (waitBeforeNext) {
        await delay(randomApplyDelayMs());
        waitBeforeNext = false;
      }
      const verify = () => {
        verifySettings();
        if (picture) requireImage(env,picture.id);
        getDailyUsage(env, time(), { warn });
      };
      verify();
      const { status: outcome, greeting: draft, stopReason, verifiedGreeting } = await contactWithGreeting(contact, job, {
        settings, draft: item.greetingSource === 'fallback' ? '' : item.greeting, generate,
        env, session: { cdp, port }, identity, getIdentity, verifySettings,
        reserve() {
          verify();
          if (reserved) throw new Error('请勿重复沟通');
          const ts = time();
          startedAt = ts;
          reserveContact(job, env, ts, settings.mode === 'sequence' ? settings.sequence.length : undefined);
          reserved = true;
          waitBeforeNext = true;
          record('apply.reserved','ok',{attempted:true});
          recordGreetUsage(1, env, ts, { warn });
        },
      });
      if (reserved && outcome === 'experience_mismatch' && !stopReason) {
        skipReservedContact(job,env,time(),outcome,MISMATCH_REASON);
        results.push({ id, title, company, status:'skipped', skipCode:outcome, reason:MISMATCH_REASON, contactClicked:true,
          ...(picture ? {imageStatus:'not_started'} : {}) });
        continue;
      }
      if (outcome === 'filtered' && !reserved) {
        results.push({ id, status: 'skipped', reason: '详情与本次筛选条件不符' });
        continue;
      }
      const old = outcome === 'already_greeted';
      if (outcome !== (reserved ? 'contacted' : 'already_greeted')) throw new Error('未能确认沟通结果，请核实');
      const customGreetingSent = !old && !!draft.text;
      const status = old ? 'already_greeted' : customGreetingSent ? 'greeted_custom' : 'greeted_default';
      markJobStatus([id], 'applied', { env, job, now: time(), warn,
        ...(!old && draft.messages ? { greetingProgress: { confirmed: draft.messages.length, total: draft.messages.length } } : {}),
        note: old ? '此前已经沟通' :
        draft.messages ? '组合发送已确认 ' + draft.messages.length + ' 条' :
        customGreetingSent ? '已发送自定义招呼' : '已通过平台发起沟通' });
      if (!old) greetedCount++;
      record('apply.receipt',old ? 'skip' : 'ok',{result:status,sourceType:draft?.source,confirmed:draft?.messages?.length});
      imageStarted = !!(!old && picture && !stopReason);
      const attachment = imageStarted ? await attachAfterContact({
        ...picture, env, job, draft, startedAt, now:time, identity, verify, verifiedGreeting,
        isPageOpen:() => !cdp?.closed,
      }) : null;
      results.push({ id, title, company, status, customGreetingSent,
        ...(stopReason ? { stopReason } : {}),
        ...(!old ? { greetingTotal:total } : {}),
        ...(!old && picture && !imageStarted ? { imageStatus:'not_started' } : {}),
        ...(attachment ? {attachment} : {}),
        ...(!old && draft.messages ? { confirmedCount: draft.messages.length } : {}),
        ...(!old ? { greetingSource: draft.source, reason: draft.note } : {}) });
      onProgress({ index: results.length, total: candidates.length, id, status });
      if (stopReason) {
        abortReason = stopReason;
        warnings.push(stopReason);
        break;
      }
      if (['pending','failed'].includes(attachment?.status)) {
        abortReason = attachment.reason;
        warnings.push(abortReason);
        break;
      }
    } catch (err) {
      failure('apply.failed',err,{pending:reserved,confirmed:err.confirmedCount,total,
        attemptedCount:err.attemptedCount,contactClicked:err.contactClicked,
        greetingAttempted:err.greetingAttempted,imageStatus:picture && !imageStarted ? 'not_started' : undefined});
      abortReason = err.message;
      warnings.push(abortReason);
      const isolated = reserved && err.contactClicked === true && err.greetingAttempted === true &&
        err.attemptedCount === err.confirmedCount + 1 && err.attemptedCount > 0 && err.attemptedCount <= total &&
        (err instanceof IsolatedReceiptError || err.cause instanceof IsolatedReceiptError);
      results.push({ id, title, company, status: reserved ? 'pending' : 'stopped', reason: abortReason, greetingTotal:total,
        ...(!reserved && err instanceof ItemError ? {itemFailure:true} : {}),
        ...(isolated ? {isolatedReceipt:true} : {}),
        ...(err.contactClicked === true ? {contactClicked:true} : {}),
        ...(err.greetingAttempted !== undefined ? {greetingAttempted:err.greetingAttempted} : {}),
        ...(err.attemptedCount != null ? {attemptedCount:err.attemptedCount} : {}),
        ...(picture && !imageStarted ? { imageStatus:'not_started' } : {}),
        ...(err.confirmedCount != null ? { confirmedCount: err.confirmedCount } : {}) });
      break;
    } finally {
      if (picture && !imageStarted) {
        const last = results.at(-1);
        const reason = last?.stopReason ? '平台要求停止' : last?.status === 'pending' ? '首次沟通待核实' :
          last?.status === 'already_greeted' ? '曾经沟通' : last?.status === 'skipped' ? '跳过该岗位' : '首次沟通未完成';
        record('image.notStarted','skip',{imageStatus:'not_started',attempted:false,
          reason:reason + '，未启动图片发送',confirmed:last?.confirmedCount,total});
      }
    }
  }
  return { greetedCount, totalAttempted: results.length, aborted: !!abortReason, abortReason, warnings,
    quota: getDailyUsage(env, time()), results };
}
