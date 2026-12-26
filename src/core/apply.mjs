/**
 * Safeguarded batch greeting / application engine for Boss Zhipin.
 *
 * Based on live Stage 4A DOM probe:
 * - Visible primary button: `a.btn.btn-startchat` (with `data-isfriend`, `data-url`)
 * - Already greeted signal: `data-isfriend === 'true' || '1'` or label includes `继续沟通`
 * - Enforces: dry-run preview by default, score threshold, tracker dedup,
 *   daily cap (`safety.json`), 8–15s randomized delay, and immediate circuit-breaker.
 */
import { sleep } from './cdp.mjs';
import { withApplyLock } from './apply-lock.mjs';
export { withApplyLock } from './apply-lock.mjs';
import { loadTracker, markJobStatus, alreadyAttempted, reserveContact, recruiterKey } from './tracker.mjs';
import { loadPrefs } from './prefs.mjs';
import { broadExclusion, matchingPolicy } from './matching.mjs';
import { contactJob, contactWithGreeting, sessionIdentity } from './auto-contact.mjs';
import { buildDetailUrl } from './contact-page.mjs';
import { chooseGreeting, loadGreetingSettings, settingsVersion } from './greetings.mjs';
export { buildDetailUrl, defaultInspectDetail, sameJob, INSPECT_STARTCHAT_EXPR } from './contact-page.mjs';
import { getDailyUsage, recordGreetUsage } from './safety.mjs';

const sleepRandom = ([min, max] = [8000, 15000]) => sleep(min + Math.floor(Math.random() * (max - min)));

function normalizeThreshold(scores, minScore) {
  if (!scores.length) return minScore;
  const max = Math.max(...scores);
  // Auto-adapt if caller passed legacy 100-point scores while default minScore is 3.5.
  if (max > 5 && minScore <= 5) return minScore * 20;
  return minScore;
}

/**
 * Pure + local-state dry-run planner: decides which jobs are eligible to greet,
 * deduplicates against tracker.json, enforces minScore and remaining daily quota.
 */
export function planApply(options) {
  return planBatch(options, false);
}

// The Web workspace has already filtered these cards. Keep this entry point
// separate so no CLI/MCP argument can bypass the scored or broad matching rules.
export function planSelectedJobs({ jobs, greetings, limit, env, now }) {
  return planBatch({ jobs, greetings, limit, env, now }, true);
}

function planBatch({
  jobs = [],
  evaluation = {},
  greetings = {},
  matching,
  prefs,
  minScore = null,
  limit = 10,
  env = process.env,
  now = Date.now(),
} = {}, preselected) {
  if (matching && !prefs) prefs = loadPrefs(env, { warn: message => { throw new Error(message); } });
  const policy = matchingPolicy(matching, prefs);
  const usage = getDailyUsage(env, now);
  const tracker = loadTracker(env, { warn: message => { throw new Error(message); } });
  const settings = loadGreetingSettings(env);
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
    if (policy) {
      const reason = broadExclusion(job, ev, policy, prefs);
      if (reason) {
        skipped.push({ id, title: job.title, company: job.company, reason });
        continue;
      }
    } else if (ev && Object.hasOwn(ev, 'shouldApply') && ev.shouldApply !== true) {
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
    const remote = settings.mode === 'ai' && settings.provider === 'deepseek';
    const draft = chooseGreeting(settings, job, remote ? '' : (greetings?.[id] || ev?.greeting));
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
      ...(remote ? { greetingNote: '实投时生成 AI 招呼，预演展示备用模板' } : {}),
    });
  }

  if (!policy && !preselected) candidates.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const requestedLimit = Math.max(1, Math.floor(Number(limit || 10)));
  const maxAllowed = Math.min(requestedLimit, usage.remainingGreets);
  const selected = candidates.slice(0, maxAllowed);
  const deferred = candidates.slice(maxAllowed);

  for (const item of deferred) {
    skipped.push({
      id: item.id,
      title: item.title,
      company: item.company,
      reason: usage.remainingGreets === 0 ? '今日打招呼配额已用完' :
        preselected ? (usage.remainingGreets < requestedLimit ? '超出今日剩余额度' : '超出本次投递上限') :
          `超出本次上限（limit=${maxAllowed}）`,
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
  return withApplyLock(options.env || process.env, () => executeApproved(options));
}

async function executeApproved({
  cdp, port, candidates = [], jobs = [], env = process.env, now = () => Date.now(),
  delay = sleepRandom, onProgress = () => {}, contact = contactJob, getIdentity = sessionIdentity, generate,
  verifyScope = () => {},
} = {}) {
  const results = [], warnings = [];
  const time = () => typeof now === 'function' ? now() : now;
  const warn = message => { throw new Error(message); };
  const settings = loadGreetingSettings(env);
  const snapshot = JSON.stringify(settings);
  const identity = await getIdentity(env, port);
  if (!identity) throw new Error('请先登录 BOSS 直聘');
  const verifySettings = () => {
    verifyScope();
    if (JSON.stringify(loadGreetingSettings(env)) !== snapshot) throw new Error('招呼语设置已变化，请重新预演');
  };
  let greetedCount = 0;
  let abortReason = '';
  for (const item of candidates) {
    let reserved = false;
    const job = jobs.find(j => j.id === item.id) || item;
    const { id, title, company } = item;
    try {
      if (item.greetingVersion && item.greetingVersion !== settingsVersion(settings)) throw new Error('招呼语设置已变化，请重新预演');
      if (!/^[\w~-]+$/.test(id) || Object.hasOwn(Object.prototype, id) || !job.title) throw new Error('岗位信息无效');
      const tracker = loadTracker(env, { warn });
      const tracked = tracker.jobs[id];
      if ((tracked && tracked.status !== 'seen') || alreadyAttempted(job, tracker, env)) {
        results.push({ id, status: 'skipped', reason: '已沟通或待核实' });
        continue;
      }
      if (greetedCount > 0) await delay();
      const verify = () => {
        verifySettings();
        if (getDailyUsage(env, time(), { warn }).remainingGreets <= 0) throw new Error('已达到每日打招呼上限');
      };
      verify();
      const { status: outcome, greeting: draft } = await contactWithGreeting(contact, job, {
        settings, draft: item.greetingSource === 'fallback' ? '' : item.greeting, generate,
        env, session: { cdp, port }, identity, getIdentity, verifySettings,
        reserve() {
          verify();
          if (reserved) throw new Error('请勿重复沟通');
          const ts = time();
          reserveContact(job, env, ts, settings.mode === 'sequence' ? settings.sequence.length : undefined);
          reserved = true;
          recordGreetUsage(1, env, ts, { warn });
        },
      });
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
      results.push({ id, title, company, status, customGreetingSent,
        ...(!old && draft.messages ? { confirmedCount: draft.messages.length } : {}),
        ...(!old ? { greetingSource: draft.source, reason: draft.note } : {}) });
      onProgress({ index: results.length, total: candidates.length, id, status });
    } catch (err) {
      abortReason = err.message;
      warnings.push(abortReason);
      results.push({ id, title, company, status: reserved ? 'pending' : 'stopped', reason: abortReason,
        ...(err.confirmedCount != null ? { confirmedCount: err.confirmedCount } : {}) });
      break;
    }
  }
  return { greetedCount, totalAttempted: results.length, aborted: !!abortReason, abortReason, warnings,
    quota: getDailyUsage(env, time()), results };
}
