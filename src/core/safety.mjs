/**
 * Platform circuit-breakers, daily activity counts, and deterministic HR message
 * triage (human-handoff gate) for safeguarded auto-greeting and AI-assisted chat.
 *
 * All write actions (greeting / replying) MUST consult this module before acting.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { safetyFile } from './paths.mjs';
import { classifyNotice, NOTICE_PAGE_EXPR } from './platform-notice.mjs';

const APPLY_INTERVAL_SECONDS = Object.freeze([8, 15]);

export function randomApplyDelayMs(random = Math.random) {
  const [min, max] = APPLY_INTERVAL_SECONDS;
  return min * 1000 + Math.floor(random() * ((max - min) * 1000 + 1));
}

export const DEFAULT_SAFETY = {
  version: 1,
  minScore: 3.5,
  daily: {},
};

const CAPTCHA_RE = /安全验证|请完成验证|验证身份|滑块验证|账号异常|(?:操作|发送|沟通|请求)(?:过于|太|过)?频繁|行为异常/;
// Also evaluated in the dedicated browser. Keep this predicate self-contained.
export function abnormalAccess(text) {
  return /[账帐]号可能存在异常访问行为/.test(String(text || '').replace(/\s/g,''));
}
const LOGIN_RE = /登录后查看|登录\/注册|请先登录|扫码登录/;

// Platform alerts are often appended after the entire JD or inbox. Read
// visible warnings separately, without copying a full conversation or JD.
export const PAGE_RISK_EXPR = NOTICE_PAGE_EXPR;

const HANDOFF_RULES = [
  {
    category: 'interview',
    label: '面试邀约/时间确认',
    re: /面试|约面|约个时间|视频面|线上面|现场面|初试|复试|终面|腾讯会议|飞书会议|钉钉会议|几点方便|什么时候方便|安排.{0,4}面/,
  },
  {
    category: 'salary',
    label: '具体薪资/Offer谈判',
    re: /期望薪资|薪资范围|目前薪资|上家薪资|薪资结构|年包|税前|底薪多少|提成多少|流水|offer|谈薪|降薪|薪资能接受/,
  },
  {
    category: 'contact_or_privacy',
    label: '交换隐私联系方式/敏感信息',
    re: /微信号|加微信|加个微信|加你微信|换微信|手机号|留个电话|电话联系|方便电话|(?:交换|获取|索要|互换|请求添加).{0,8}(?:微信|电话|联系方式)|婚育|结婚|生孩子|背调|身份证/,
  },
  {
    category: 'contract_or_schedule',
    label: '工作制/合同/外包底线确认',
    re: /接受单休|接受大小周|经常加班|能接受出差|驻场|劳务派遣|外包合同|试用期打折|最低基数/,
  },
  {
    category: 'rejection',
    label: '明确不合适/已招满',
    re: /不太合适|暂不合适|暂不匹配|已招满|岗位已关闭|停止招聘|感谢关注|不太符合/,
  },
];

const RESUME_REQ_RE = /发.{0,4}简历|附件简历|一份简历|看看简历|投.{0,2}简历|发我.{0,4}简历|方便发下简历/;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function dateKey(now = Date.now()) {
  const d = typeof now === 'string' ? new Date(now) : new Date(now);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function normalizedSafety(raw) {
  // Keep history and unrelated settings when reading pre-upgrade safety.json.
  const data = { ...clone(DEFAULT_SAFETY), ...raw };
  for (const name of ['maxDailyGreets', 'maxDailyReplies', 'greetDelayMs', 'replyDelayMs']) delete data[name];
  if (!data.daily || typeof data.daily !== 'object' || Array.isArray(data.daily)) data.daily = {};
  return data;
}

export function loadSafety(env = process.env, { warn = () => {} } = {}) {
  const file = safetyFile(env);
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
        (Object.hasOwn(raw, 'daily') && (!raw.daily || typeof raw.daily !== 'object' || Array.isArray(raw.daily)))) {
      warn('安全配置或每日统计格式无效');
      return clone(DEFAULT_SAFETY);
    }
    return normalizedSafety(raw);
  } catch (err) {
    if (err && err.code === 'ENOENT') return clone(DEFAULT_SAFETY);
    warn(`安全配置文件损坏，已重置为默认值：${err.message}`);
    return clone(DEFAULT_SAFETY);
  }
}

export function saveSafety(config, env = process.env) {
  const file = safetyFile(env);
  mkdirSync(dirname(file), { recursive: true });
  const normalized = normalizedSafety(config);
  writeFileSync(file, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
  return file;
}

export function updateSafetyConfig(patch = {}, env = process.env) {
  const current = loadSafety(env);
  const next = {
    ...current,
    ...(patch.minScore !== undefined && Number.isFinite(Number(patch.minScore)) ? { minScore: Number(patch.minScore) } : {}),
  };
  const file = saveSafety(next, env);
  return { file, config: next };
}

export function getDailyUsage(env = process.env, now = Date.now(), options = {}) {
  const cfg = loadSafety(env, options);
  const day = dateKey(now);
  if (Object.hasOwn(cfg.daily, day)) {
    const item = cfg.daily[day];
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        ('greets' in item && (!Number.isInteger(item.greets) || item.greets < 0)) ||
        ('replies' in item && (!Number.isInteger(item.replies) || item.replies < 0))) {
      options.warn?.('当日打招呼计数无效');
    }
  }
  const entry = cfg.daily[day] || { greets: 0, replies: 0 };
  return {
    day,
    greets: entry.greets || 0,
    replies: entry.replies || 0,
    ...(entry.platform ? { platform:entry.platform } : {}),
    applyIntervalSeconds: APPLY_INTERVAL_SECONDS,
    minScore: cfg.minScore,
  };
}

// The last observation is a display snapshot, never a daily budget. Keep
// its count timestamp separate when an exhaustion notice gives no number.
export function recordPlatformNotice({ kind, count, remaining }, env = process.env, now = Date.now()) {
  const cfg = loadSafety(env, { warn:message => { throw Error(message); } });
  const day = dateKey(now);
  const entry = cfg.daily[day] ??= { greets:0, replies:0 };
  const at = new Date(now).getTime();
  entry.platform = { ...entry.platform, kind, at, ...(Number.isSafeInteger(count) ? { count, countAt:at } : {}) };
  if (kind === 'reminder' && Number.isSafeInteger(remaining)) entry.platform.remaining = remaining;
  else delete entry.platform.remaining;
  saveSafety(cfg,env);
}

export function recordGreetUsage(count = 1, env = process.env, now = Date.now(), options = {}) {
  const cfg = loadSafety(env, options);
  const day = dateKey(now);
  const entry = cfg.daily[day] || { greets: 0, replies: 0 };
  entry.greets = (entry.greets || 0) + count;
  cfg.daily[day] = entry;
  saveSafety(cfg, env);
  return getDailyUsage(env, now);
}

export function recordReplyUsage(count = 1, env = process.env, now = Date.now()) {
  const cfg = loadSafety(env);
  const day = dateKey(now);
  const entry = cfg.daily[day] || { greets: 0, replies: 0 };
  entry.replies = (entry.replies || 0) + count;
  cfg.daily[day] = entry;
  saveSafety(cfg, env);
  return getDailyUsage(env, now);
}

/**
 * Inspect page text / URL for platform risk signals that require immediate halt.
 */
export function detectRiskState({ body = '', limitBody = body, href = '', live = [], history = [] } = {}) {
  const notices = [...live,...history].map(n => n.text);
  const text = [...notices,body].join('\n');
  const url = String(href || '');
  if (/security-check|verify-slider|_security_check/i.test(url) || CAPTCHA_RE.test(text) ||
      notices.some(abnormalAccess) || (!/\/web\/geek\/chat/.test(url) && abnormalAccess(limitBody))) {
    return { risk: true, type: 'captcha', reason: '检测到 Boss 直聘安全验证或频繁操作提醒，已立即熔断停止' };
  }
  if (/\/web\/user\//.test(url) || LOGIN_RE.test(text)) {
    return { risk: true, type: 'login_required', reason: '检测到登录态失效，请重新运行 dsh-boss-job login' };
  }
  if ([...notices,limitBody].some(part => ['limit','last'].includes(classifyNotice(part).kind))) {
    return { risk: true, type: 'daily_limit', reason: '检测到平台当日沟通人数上限提示，已立即熔断停止' };
  }
  return { risk: false, type: null, reason: '' };
}

/**
 * Deterministic HR message classifier.
 * Guarantees that interview scheduling, salary negotiation, personal contact
 * exchange, schedule/contract commitments, and rejections ALWAYS require human handoff.
 */
export function classifyMessage(text) {
  const raw = String(text || '').trim();
  if (!raw) {
    return {
      category: 'routine',
      needsHuman: false,
      matchedTriggers: [],
      reason: '空消息或常规开场',
    };
  }
  const matched = [];
  for (const rule of HANDOFF_RULES) {
    if (rule.re.test(raw)) {
      matched.push({ category: rule.category, label: rule.label });
    }
  }
  if (matched.length) {
    return {
      category: matched[0].category,
      needsHuman: true,
      matchedTriggers: matched.map((m) => m.label),
      reason: `涉及「${matched.map((m) => m.label).join('、')}」，必须由真人接管决策`,
    };
  }
  if (RESUME_REQ_RE.test(raw)) {
    return {
      category: 'resume_request',
      needsHuman: false,
      matchedTriggers: ['索要简历'],
      reason: 'HR 索要简历，可礼貌回复并在确认后发送简历',
    };
  }
  return {
    category: 'routine',
    needsHuman: false,
    matchedTriggers: [],
    reason: '常规寒暄或基础信息询问，可依据简历与问答底稿草拟回复',
  };
}
