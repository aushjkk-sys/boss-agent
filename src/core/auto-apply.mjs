import { randomUUID } from 'node:crypto';
import { identify, identifyJob, failure, record } from './diagnostics.mjs';
import { readFileSync } from 'node:fs';
import { contactJob, contactWithGreeting, sessionIdentity } from './auto-contact.mjs';
import { MISMATCH_REASON } from './contact-guard.mjs';
import { withApplyLock } from './apply-lock.mjs';
import { sleep } from './cdp.mjs';
import { applyFilters, parseActiveDays, requirementMonths, salaryMinFrom } from './filter.mjs';
import { loadPrefs } from './prefs.mjs';
import { EXCLUSION_KEYS } from './exclusions.mjs';
import { planMatching, broadDecision, filterPrefs, matchingPolicy } from './matching.mjs';
import { loadCandidateProfile } from './resume.mjs';
import { dateKey, getDailyUsage, randomApplyDelayMs, recordGreetUsage } from './safety.mjs';
import { contactState, markJobStatus, reserveContact, skipReservedContact } from './tracker.mjs';
import { loadGreetingSettings, prepareGreeting, usesModelApi } from './greetings.mjs';
import { aiStatus } from './ai-config.mjs';

const fail = message => { throw new Error(message); };
const text = value => typeof value === 'string' && value.trim().length > 0;
const ttl = 30 * 60 * 1000;
const matchingFields = ['id', 'title', 'company', 'city', 'area', 'salary', 'salaryMin', 'salaryMax',
  'degree', 'exp', 'companySize', 'companyIndustry', 'tags', 'activeText', 'bossOnline', 'jd'];

function eligible(job, prefs, env) {
  const {tracked,attempted} = contactState(job,env);
  if (!text(job.jd) || !text(job.title) || !text(job.company)) return '缺少完整 JD、岗位或公司';
  if (job.valid === false || (job.trackStatus && job.trackStatus !== 'seen')) return '岗位失效或已处理';
  if (tracked && tracked.status !== 'seen') return '本地已处理或待核实';
  if (attempted) return '本岗位或招聘者已有沟通尝试';
  if ((prefs.salary?.floor != null || prefs.salary?.ceiling != null) && !Number.isFinite(salaryMinFrom(job))) return '薪资未知';
  if (prefs.experienceMonths != null && requirementMonths(job.exp) == null) return '经验要求未知';
  if (prefs.activeDays > 0 && job.bossOnline !== true && parseActiveDays(job.activeText) == null) return '活跃度未知';
  return applyFilters([job], prefs).rejected[0]?.reasons.join('，') || '';
}

function decisionError(decision, minScore, matching) {
  if (matching) {
    const exclusion = broadDecision(decision, matching);
    if (exclusion || minScore === null) return exclusion;
  }
  if (decision.shouldApply !== true) return 'AI 未明确同意';
  if (!Number.isFinite(decision.score) || decision.score < 1 || decision.score > 5) return '必须提供有效的五分制评分';
  if (decision.score < minScore) return '低于本次最低分';
  if (!text(decision.reason)) return '缺少匹配依据';
  if (!matching && (!Array.isArray(decision.riskFlags) || decision.riskFlags.length)) return '存在风险或未明确风险项';
  return '';
}

function inputs(env) {
  const prefs = loadPrefs(env, { warn: fail });
  const profile = loadCandidateProfile(env, { warn: fail });
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) fail('偏好文件无效');
  for (const key of EXCLUSION_KEYS) {
    if (prefs[key] != null && (!Array.isArray(prefs[key]) || prefs[key].some(v => !text(v)))) fail('偏好排除词无效');
  }
  if (prefs.cities != null && (!Array.isArray(prefs.cities) || prefs.cities.some(c => !text(c) && !text(c?.name)))) fail('城市偏好无效');
  if (prefs.salary != null && (typeof prefs.salary !== 'object' || Array.isArray(prefs.salary))) fail('薪资偏好无效');
  for (const v of [prefs.salary?.floor, prefs.salary?.ceiling, prefs.experienceMonths, prefs.activeDays]) {
    if (v != null && (!Number.isFinite(v) || v < 0)) fail('薪资、经验或活跃度偏好无效');
  }
  const settings = loadGreetingSettings(env);
  return { prefs, profile, settings, apiVersion:usesModelApi(settings) && aiStatus(env).version };
}

// Only the local MCP process owns the authorization. No reusable flag is written
// to disk. Each tool result releases just the next JD for the host to evaluate.
export function createAutoApply({ env = process.env, now = Date.now, wait = sleep,
  contact = contactJob, getIdentity = sessionIdentity, generate } = {}) {
  let run;
  let busy = false;
  let nextAllowed = 0;

  function summary(reason = '') {
    const done = Boolean(reason);
    const job = run.jobs[run.index];
    // Exclude recruiter identity, navigation tokens and prior evaluations from the prompt.
    const next = done ? null : Object.fromEntries(matchingFields.filter(k => Object.hasOwn(job, k)).map(k => [k, job[k]]));
    const result = {
      greetingMode: run.settings.mode,
      ...(run.settings.mode === 'sequence' ? { messageCount: run.settings.sequence.length, intervalSeconds: run.settings.intervalSeconds } : {}),
      needsGreeting: !done && run.settings.mode === 'ai' && run.settings.provider === 'agent',
      runId: run.id, dryRun: run.dryRun, minScore: run.minScore, limit: run.limit,
      ...(run.matching ? { matching: run.matching } : {}),
      expiresAt: new Date(run.expires).toISOString(), done, stopReason: reason,
      total: run.jobs.length, processed: run.index, used: run.used,
      last: run.results.at(-1) || null,
      ...(done ? { results: run.results } : { next }),
    };
    if (done) run = null;
    return result;
  }

  function advance() {
    if (run.used >= run.limit) return summary('达到本次上限');
    while (run.index < run.jobs.length) {
      const job = run.jobs[run.index];
      let reason;
      try {
        reason = eligible(job, run.prefs, env);
      } catch (error) {
        return summary(error.message);
      }
      if (!reason) return summary();
      run.results.push({ id: job.id, status: 'skipped', reason });
      run.index++;
    }
    return summary('已处理全部岗位');
  }

  function verifyScope() {
    if (now() >= run.expires || dateKey(now()) !== run.day) fail('本次授权已到期');
    if (JSON.stringify(inputs(env)) !== run.context) fail('简历、问答、偏好、AI 配置或招呼语设置已改变');
    const quota = getDailyUsage(env, now(), { warn: fail });
    if (!run.matching && (!Number.isFinite(quota.minScore) || quota.minScore > run.minScore)) fail('本地最低分已变化或无效');
    const job = run.jobs[run.index];
    const reason = eligible(job, run.prefs, env);
    if (reason) fail(reason);
  }

  async function start({ input, minScore, limit, confirm, matching }) {
    if (busy || (run && now() < run.expires && dateKey(now()) === run.day)) fail('当前已有任务，请先停止上一轮');
    run = null;
    if (!text(input)) fail('请指定岗位详情文件');
    if (!Number.isSafeInteger(limit) || limit < 1) fail('请明确指定本次上限（正整数）');
    const raw = JSON.parse(readFileSync(input, 'utf8'));
    const requested = planMatching(raw, matching, confirm === true);
    const context = inputs(env);
    const policy = matchingPolicy(requested, context.prefs);
    if ((!policy || minScore != null) && (!Number.isFinite(minScore) || minScore < 1 || minScore > 5)) fail('请明确指定最低分（1–5）');
    const jobs = Array.isArray(raw) ? raw : raw?.kept ?? raw?.jobs;
    if (!Array.isArray(jobs) || !jobs.length || jobs.length > 60) fail('请提供 1–60 条岗位详情');
    const ids = new Set();
    for (const job of jobs) {
      if (!text(job?.id) || !/^[\w~-]+$/.test(job.id) || Object.hasOwn(Object.prototype, job.id) || ids.has(job.id)) {
        fail('岗位 ID 无效或重复');
      }
      ids.add(job.id);
      if (job.tags != null && (!Array.isArray(job.tags) || job.tags.some(tag => typeof tag !== 'string'))) fail('岗位标签无效');
    }
    const dryRun = confirm !== true;
    if (!dryRun && !context.profile.hasResume) fail('自动沟通需要先导入本地简历');
    const quota = getDailyUsage(env, now(), { warn: fail });
    if (!policy && (!Number.isFinite(quota.minScore) || quota.minScore > 5)) fail('请检查本地五分制最低分');
    busy = true;
    try {
      const identity = dryRun ? null : await getIdentity(env);
      if (!dryRun && !identity) fail('请先在专用浏览器登录 BOSS');
      run = { id: randomUUID(), jobs, index: 0, used: 0, results: [], dryRun, identity, settings: context.settings,
        limit, matching: policy,
        minScore: policy ? minScore ?? null : Math.max(minScore, quota.minScore),
        expires: now() + ttl, day: quota.day, prefs: filterPrefs(context.prefs, policy), context: JSON.stringify(context) };
      return advance();
    } catch (error) {
      run = null;
      throw error;
    } finally {
      busy = false;
    }
  }

  function check(runId) {
    if (!run || run.id !== runId) fail('任务不存在、已结束或授权不匹配');
    if (busy) fail('正在处理上一条判断，请勿并发调用');
  }

  async function decide(decision) {
    check(decision.runId);
    const job = run.jobs[run.index];
    if (decision.jobId !== job.id) fail('只接受当前 JD 的判断，不能跳过或重复提交');
    identify({runId:run.id,index:run.index+1,mode:run.settings.mode});
    identifyJob(job);
    busy = true;
    let reserved = false;
    try {
      verifyScope();
      const reason = decisionError(decision, run.minScore, run.matching);
      const entry = { id: job.id, score: decision.score, status: 'skipped', reason: reason || decision.reason };
      if (!reason && run.dryRun) {
        const draft = await prepareGreeting(run.settings, job, { draft: decision.greeting, env });
        entry.greetingSource = draft.source;
        if (draft.note) entry.greetingNote = draft.note;
        entry.greeting = draft.text;
        if (draft.messages) Object.assign(entry, { greetingMessages: draft.messages, intervalSeconds: draft.intervalSeconds });
        entry.status = 'would_contact';
        run.used++;
      } else if (!reason) {
        entry.status = await withApplyLock(env, async () => {
          const remaining = nextAllowed - now();
          if (remaining > 0) await wait(remaining);
          verifyScope();
          const { status, greeting: draft, stopReason } = await contactWithGreeting(contact, job, {
            env, identity: run.identity, settings: run.settings, draft: decision.greeting, generate,
            verifySettings: () => {
              if (now() >= run.expires || dateKey(now()) !== run.day) fail('本次授权已到期');
              if (JSON.stringify(inputs(env)) !== run.context) fail('简历、AI 配置或招呼语设置已变化，已停止');
            },
            reserve: () => {
              verifyScope();
              if (reserved || run.used >= run.limit) fail('已达到本次授权上限');
              reserveContact(job, env, now(), run.settings.mode === 'sequence' ? run.settings.sequence.length : undefined);
              reserved = true;
              run.used++;
              recordGreetUsage(1, env, now(), { warn: fail });
              nextAllowed = now() + randomApplyDelayMs();
            },
          });
          if (reserved && status === 'experience_mismatch' && !stopReason) {
            skipReservedContact(job,env,now(),status,MISMATCH_REASON);
            run.used--;
            entry.reason = MISMATCH_REASON;
            return 'skipped';
          }
          if (status !== (reserved ? 'contacted' : 'already_greeted')) {
            fail('页面内容变化或无法确认结果，已停止');
          }
          if (status === 'contacted') {
            if (stopReason) entry.stopReason = stopReason;
            entry.greetingSource = draft.source;
            if (draft.messages) entry.confirmedCount = draft.messages.length;
            if (draft.note) entry.greetingNote = draft.note;
          }
          markJobStatus([job.id], 'applied', { env, job, now: now(), warn: fail,
            ...(entry.confirmedCount ? { greetingProgress: { confirmed: entry.confirmedCount, total: entry.confirmedCount } } : {}),
            note: entry.confirmedCount ? '组合发送已确认 ' + entry.confirmedCount + ' 条' :
              status === 'contacted' ? (draft.text ? '已发送自定义招呼' : '原岗位已显示沟通状态') : '此前已沟通过' });
          return status;
        });
      }
      run.results.push(entry);
      record('agent.decision','ok',{result:entry.status,reason:entry.reason});
      run.index++;
      if (entry.stopReason) return summary(entry.stopReason);
      return advance();
    } catch (error) {
      failure('agent.decision',error,{pending:reserved,confirmed:error.confirmedCount});
      run.results.push({ id: job.id, status: reserved ? 'pending' : 'stopped', reason: error.message,
        ...(error.confirmedCount != null ? { confirmedCount: error.confirmedCount } : {}) });
      run.index++;
      return summary(error.message);
    } finally {
      busy = false;
    }
  }

  function stop({ runId }) {
    check(runId);
    return summary('手动停止');
  }
  return { start, decide, stop };
}
