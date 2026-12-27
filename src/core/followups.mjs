import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dataDir, replyLogFile } from './paths.mjs';
import { withApplyLock } from './apply-lock.mjs';
import { dateKey, getDailyUsage, recordReplyUsage } from './safety.mjs';
import { loadTracker, recruiterKey } from './tracker.mjs';
import { cleanDraft, chooseGreeting, generateFollowup, settingsVersion, validateGreetingSettings } from './greetings.mjs';
import { deliverFollowup, FollowupError, FollowupSkip, readFollowupInbox, sameThread } from './followup-page.mjs';
import { imageId, imageAttempted, requireImage, ResumeImageError } from './resume-image.mjs';
import { sendPicture } from './image-delivery.mjs';
import { failure, identify, identifyJob, record } from './diagnostics.mjs';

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
const safeMessage = err => err instanceof FollowupError || err instanceof ResumeImageError
  ? err.message : '浏览器或本地记录异常，请核实原会话';
const minute = 60000;

export function followupSettings(input) {
  check(modes.includes(input?.mode), '请选择跟进方式');
  const { mode, intervalSeconds, waitHours, initiator = 'any' } = input;
  check(['any','me','hr'].includes(initiator), '请选择有效的会话发起人');
  check(between(waitHours, 0, 720), '等待时长应为 0～720 小时的整数');
  check(between(intervalSeconds, 3, 60), '消息间隔应为 3～60 秒的整数');
  const { templates } = validateGreetingSettings({ mode: 'template', templates: input.templates });
  check(templates.length <= 3 && (mode !== 'sequence' || templates.length >= 2), '请保留 1～3 条模板，组合模式至少需要两条');
  return { mode, waitHours, intervalSeconds, templates, initiator };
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
function history(env, item) {
  const log = read(logFile(env, item), { pending: false, hashes: [] });
  check(typeof log?.pending === 'boolean' && Array.isArray(log.hashes) &&
    log.hashes.every(h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)), '跟进记录异常，请核实');
  return log;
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
  return { key, bossName, company, bossTitle, title, city, time, direction, reason, followed,
    replyHistory: item.replyHistory, initiator:item.initiator, lastMsg: item.lastMsg.slice(0, 300) };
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

// One in-memory, account-bound plan is confirmed once. Each explicit "next"
// advances by at most one message. No background worker or send-on-load path.
export function createFollowups({ env = process.env, now = Date.now, inbox = readFollowupInbox,
  deliver = deliverFollowup, generate = generateFollowup } = {}) {
  let snapshot, plan, run, working = false;
  const load = () => followupSettings(read(configFile(env), defaults));
  const active = () => run && ['running', 'paused'].includes(run.state);
  const expired = task => now() >= task.until || dateKey(now()) !== task.day;
  function expire() {
    if (active() && expired(run)) { run.state = 'stopped'; run.reason = '本轮已过期，请重新同步并预览'; }
  }
  function idle() {
    expire();
    check(!working && !active(), '已有跟进任务，请先停止当前任务');
  }
  function config() {
    expire();
    const settings = load();
    return { settings, version: settingsVersion(settings), quota: counts(env, now()),
      activeRunId: active() || run?.entries.some(e => e.status === 'sending') ? run.id : null,
      aiAvailable: !!env.DEEPSEEK_API_KEY?.trim(), now: now() };
  }
  function save({ settings, version }) {
    idle();
    check(version === settingsVersion(load()), '跟进设置已在其他窗口更新，请刷新');
    write(configFile(env), followupSettings(settings));
    plan = null;
    return config();
  }
  async function sync({ checkHistory = false, checkInitiator = false } = {}) {
    idle();
    working = true;
    plan = snapshot = null;
    try {
      const { identity, items } = await inbox(env, { checkHistory:checkHistory === true, checkInitiator:checkInitiator === true });
      check(identity && Array.isArray(items), '请先登录 BOSS');
      const tracker = loadTracker(env, { warn: fail });
      const list = items.slice(0, 50).map(e => {
        const job = tracker.jobs[e.jobId];
        const log = e.bossId ? history(env, e) : null;
        let reason = e.reason;
        if (items.filter(x => x.bossId === e.bossId || x.jobId === e.jobId).length !== 1) reason = '会话身份不唯一';
        if (job?.recruiterKey && job.recruiterKey !== recruiterKey(e)) reason = '招聘者与投递记录不一致';
        if (['pending', 'ignored', 'interview'].includes(job?.status)) reason = '该岗位待核实、已忽略或已进入面试';
        if (log?.pending) reason = '上次发送待核实，不会补发';
        if (!Number.isSafeInteger(e.time) || e.time <= 0 || e.time > now() + minute) reason = '无法核实消息时间';
        return { ...e, key: randomUUID(), title: job?.title || '', city: job?.city || '', reason, followed: !!(log?.hashes.length || log?.picture) };
      });
      snapshot = { identity, list, until: now() + 30 * minute };
      record('inbox.sync','ok',{total:list.length,count:list.filter(e=>!e.reason).length,history:checkHistory===true,
        counts:checkInitiator === true ? Object.fromEntries(['me','hr','unknown'].map(who =>
          [who,list.filter(e => (e.initiator || 'unknown') === who).length])) : undefined});
      return { items: list.map(publicItem), now: now(), quota: counts(env, now()) };
    } catch (err) {
      failure('inbox.sync',err);
      if (err instanceof FollowupError) throw err;
      fail('未能同步会话，请检查专用浏览器和 BOSS 登录状态');
    } finally { working = false; }
  }

  async function preview({ keys, settings: raw, includeReplies = false, generateAI = false, neverRepliedOnly = false,
    imageId:requested, imageOnly = false }) {
    idle();
    plan = null;
    check(snapshot && now() < snapshot.until, '会话列表已过期，请重新同步');
    const picture = imageId(requested);
    check(typeof imageOnly === 'boolean' && (!imageOnly || picture), '只发送图片时需要选择图片简历');
    requireImage(env,picture);
    const settings = followupSettings(imageOnly ? {...raw,mode:'fixed',templates:defaults.templates} : raw);
    check(Array.isArray(keys) && between(keys.length, 1, 50) && keys.length === new Set(keys).size, '请选择 1～50 个不同的会话');
    const selected = keys.map(key => snapshot.list.find(i => i.key === key));
    check(selected.every(Boolean), '会话选择已失效，请重新同步');
    if (settings.initiator !== 'any') check(selected.every(e => e.initiator === settings.initiator),
      '名单包含发起人不符或无法核实的会话，请重新核对谁先打招呼');
    check(typeof neverRepliedOnly === 'boolean', '跟进筛选无效，请重新同步');
    if (neverRepliedOnly) check(selected.every(e => e.direction === 'outgoing' && e.replyHistory === 'never'),
      '名单包含曾回复或历史未核实的 HR，请重新筛选「从未回复」');
    if (settings.mode === 'ai') check(generateAI === true && env.DEEPSEEK_API_KEY?.trim(), '请配置 DeepSeek 密钥并主动生成预览');
    working = true;
    try {
      const q = counts(env, now()), previous = previousReplies(env);
      const entries = [];
      let count = 0;
      for (const item of selected) {
        identifyJob(item);
        let reason = dueReason(item, settings, now(), includeReplies === true);
        let messages = [];
        if (!reason && picture && imageAttempted(env,item,picture)) reason = '已尝试向该招聘者发送这张图片，已跳过';
        if (!reason) {
          if (!imageOnly) messages = await draft(item, settings, generate, env);
          reason = duplicate(item, messages, history(env, item), previous);
        }
        const total = reason ? 0 : messages.length + Number(!!picture);
        record('followup.preview',reason ? 'skip' : 'ok',{reason,total,imageOnly,hasImage:!!picture,initiator:settings.initiator});
        count += total;
        entries.push({ item, total, neverRepliedOnly:item.replyHistory === 'never',
          messages: reason ? [] : messages, reason, confirmed: 0, status: reason ? 'skipped' : 'waiting' });
      }
      const token = count ? randomUUID() : null;
      plan = { token, entries, settings, picture, identity: snapshot.identity, day: dateKey(now()), version: settingsVersion(load()),
        until: Math.min(snapshot.until, now() + 10 * minute) };
      return { token, count, quota: q, intervalSeconds: settings.intervalSeconds, imageId:picture, initiator:settings.initiator,
        entries: entries.map(e => ({ ...publicItem(e.item), messages: e.messages, hasImage:!!picture && !e.reason, reason: e.reason })) };
    } finally { working = false; }
  }

  function status({ runId }) {
    check(run && run.id === runId, '跟进任务不存在或已过期');
    expire();
    return { runId: run.id, state: run.state, reason: run.reason, ticket: run.ticket, working, initiator:run.settings.initiator,
      delayMs: Math.max(0, run.nextAt - now()), quota: counts(env, now()),
      entries: run.entries.map(e => ({ key: e.item.key, bossName: e.item.bossName, company: e.item.company,
        confirmed: e.confirmed, total:e.total, hasImage:!!run.picture && !!e.total, status: e.status, reason: e.reason })) };
  }
  function start({ token, confirm, imageId:approved }) {
    idle();
    check(confirm === true && token && token === plan?.token && !expired(plan), '需要确认当前有效的跟进预览');
    check(plan.version === settingsVersion(load()), '设置已变化，请重新预览');
    check(imageId(approved) === plan.picture,'请重新核对图片简历');
    requireImage(env,plan.picture);
    run = { ...plan, id: randomUUID(), state: 'running', ticket: randomUUID(), reason: '', nextAt: 0, until: now() + 30 * minute };
    plan = snapshot = null;
    return status({ runId: run.id });
  }
  function control({ runId, action }) {
    status({ runId });
    check(active() && ['pause', 'resume', 'stop'].includes(action), '当前任务无法执行此操作');
    if (action === 'resume') check(run.state === 'paused' && !working, '请等待上一条操作结束');
    run.state = { pause: 'paused', resume: 'running', stop: 'stopped' }[action];
    run.ticket = randomUUID();
    return status({ runId });
  }
  async function next({ runId, ticket }) {
    status({ runId });
    check(!working && run.state === 'running' && ticket === run.ticket, '跟进已暂停、正在执行或请求已失效');
    if (run.nextAt > now()) return status({ runId });
    const entry = run.entries.find(e => e.status === 'waiting');
    check(entry, '没有待发送的消息');
    working = true;
    run.ticket = randomUUID();
    const current = run.ticket;
    const expected = entry.item, text = entry.messages[entry.confirmed];
    const imageStep = !!run.picture && entry.confirmed === entry.messages.length;
    identify({runId:run.id,mode:run.settings.mode,index:run.entries.indexOf(entry)+1,step:entry.confirmed+1,
      total:entry.total,hasImage:imageStep,history:entry.neverRepliedOnly,initiator:run.settings.initiator,previousMid:expected.mid});
    identifyJob(expected);
    record('followup.preflight','start');
    let reserved = false;
    const verify = () => {
      expire();
      check(run.state === 'running' && run.ticket === current, '任务已暂停或停止');
      check(run.version === settingsVersion(load()), '跟进设置已变化，请重新预览');
      requireImage(env,run.picture);
      counts(env, now());
      const job = loadTracker(env, { warn: fail }).jobs[expected.jobId];
      if (['pending', 'ignored', 'interview'].includes(job?.status) ||
          (job?.recruiterKey && job.recruiterKey !== recruiterKey(expected))) throw new FollowupSkip('本地投递记录已变化');
      const log = history(env, expected);
      if (imageStep && reserved) return log; // Only this in-flight image may confirm its own dialog.
      if (run.picture && imageAttempted(env,expected,run.picture)) throw new FollowupSkip('图片已发送或尝试过，已跳过');
      const reason = duplicate(expected, entry.messages.slice(entry.confirmed), log, previousReplies(env));
      if (reason) throw new FollowupSkip(reason);
      return log;
    };
    entry.status = 'sending';
    try {
      await withApplyLock(env, async () => {
        verify();
        const common = {env, identity:run.identity, expected, neverRepliedOnly:entry.neverRepliedOnly, initiator:run.settings.initiator};
        const latest = imageStep ? await sendPicture({...common, id:run.picture, verify, now, deliver,
          onReserve() {
            reserved = true;
            write(logFile(env,expected),{...history(env,expected), pending:true, picture:true, time:now()});
          }}) : await deliver({ ...common,
          parts: entry.messages.slice(entry.confirmed), text, reserve() {
            check(!reserved, '重复发送已拦截');
            const log = verify();
            write(logFile(env, expected), { pending: true, hashes: [...log.hashes, fingerprint(text)], time: now() });
            reserved = true;
            recordReplyUsage(1, env, now());
          } });
        check(reserved && latest && sameThread(latest, expected) && latest.mid && latest.mid !== expected.mid &&
          latest.direction === 'outgoing' && !latest.reason && (imageStep || latest.lastMsg === text), '发送结果未确认，请到原会话核实');
        const log = history(env, expected);
        write(logFile(env, expected), { ...log, pending: false });
        entry.item = { ...expected, ...latest, key: expected.key, title: expected.title, city: expected.city };
        entry.confirmed++;
        record('followup.confirmed','ok',{mid:latest.mid,confirmed:entry.confirmed});
        entry.status = entry.confirmed === entry.total ? 'sent' : 'waiting';
      });
    } catch (err) {
      if (reserved) failure('followup.send',err,{pending:true,confirmed:entry.confirmed});
      else if (err instanceof FollowupSkip || run.ticket !== current || run.state !== 'running') {
        record('followup.skipped','skip',{reason:err.message});
      } else failure('followup.preflight',err);
      if (reserved) {
        entry.status = 'pending';
        run.state = 'stopped';
        const why = err instanceof FollowupError && /上限|安全验证|操作频繁/.test(err.message) ? err.message + '。' : '';
        run.reason = entry.reason = why + (imageStep ? '图片简历' : '') + '发送结果待核实，已停止且不会补发';
      } else if (run.ticket !== current || run.state !== 'running') {
        entry.status = 'waiting';
      } else if (err instanceof FollowupSkip) {
        entry.status = 'skipped';
        entry.reason = err.message;
      } else {
        entry.status = 'failed';
        run.state = 'stopped';
        run.reason = entry.reason = safeMessage(err);
      }
    } finally { working = false; }
    if (reserved) run.nextAt = now() + run.settings.intervalSeconds * 1000;
    if (active() && run.entries.every(e => e.status !== 'waiting')) run.state = 'done';
    return status({ runId });
  }
  return { config, save, sync, preview, start, status, control, next };
}
