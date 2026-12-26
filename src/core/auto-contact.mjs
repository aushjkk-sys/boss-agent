import { defaultInspectDetail, buildDetailUrl, sameJob, DETAIL_READY_EXPR } from './contact-page.mjs';
import { checkGreetingInbox, requireManualGreeting, sendInitialGreeting, inboxReceipt } from './greeting-guard.mjs';
import { cleanDraft, prepareGreeting, validateSequence } from './greetings.mjs';
import { contactRecruiterKey, markJobStatus, reserveGreetingPart } from './tracker.mjs';
import { loginCookieValue, readCookies } from './auth.mjs';
import { readRuntime } from './runtime.mjs';
import { createHash } from 'node:crypto';
import { evalJs, sleep } from './cdp.mjs';
import { findChrome } from './chrome.mjs';
import { DETAIL_EXPR } from './detail.mjs';
import { PAGE_RISK_EXPR } from './safety.mjs';
import { WATCH_NOTICES_EXPR } from './platform-notice.mjs';
import { contactGuard, checkLateNotice } from './contact-guard.mjs';
import { openSession } from './session.mjs';
import { record } from './diagnostics.mjs';

// Re-read the original detail fields and click in the same page task. The tab
// might have navigated or the posting might have changed while the AI scored it.
export function guardedClick(job, click = true, partial = false) {
  const expected = Object.fromEntries(
    ['title', 'company', 'jd', 'city', 'salary', 'exp', 'degree', 'bossName']
      .filter(key => !partial || key === 'title' || !!job[key])
      .map(key => [key, String(job[key] ?? '').trim()]),
  );
  return `(() => {
    if (!${DETAIL_READY_EXPR} || location.origin !== 'https://www.zhipin.com' ||
        location.pathname !== ${JSON.stringify('/job_detail/' + job.id + '.html')})
      return { status: 'changed' };
    const actual = ${DETAIL_EXPR};
    const expected = ${JSON.stringify(expected)};
    if (Object.keys(expected).some(key => actual[key] !== expected[key]))
      return { status: 'changed' };
    const buttons = [...document.querySelectorAll('.btn-startchat')].filter(el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && !el.disabled &&
        el.getAttribute('aria-disabled') !== 'true' && getComputedStyle(el).visibility === 'visible';
    });
    const hasDialog = [...document.querySelectorAll('.dialog-wrap,.greet-boss-dialog,[role="dialog"]')].some(el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    });
    const btn = buttons[0];
    if (hasDialog || buttons.length !== 1 || btn.innerText.trim() !== '立即沟通' ||
        !['0', 'false', null, ''].includes(btn.getAttribute('data-isfriend')) ||
        document.querySelector('.header-login-btn'))
      return { status: 'blocked' };
    if (!${click === true}) return { status: 'ready' };
    ${WATCH_NOTICES_EXPR};
    btn.click();
    return { status: 'clicked' };
  })()`;
}

// Keep only a session fingerprint in the process, never expose cookies to MCP.
export async function sessionIdentity(env, port = readRuntime(env)?.port) {
  if (!port) return null;
  const value = loginCookieValue((await readCookies(port)).filter(
    c => /(^|\.)zhipin\.com$/i.test(c.domain || ''),
  ));
  return value ? createHash('sha256').update(value).digest('hex') : null;
}

// Keep remote generation behind the live page, account and platform checks.
export async function contactWithGreeting(contact, job, { settings, draft, generate, ...options }) {
  let greeting;
  const resolve = async (detail = job) => {
    greeting = await prepareGreeting(settings, detail, { draft, env: options.env, generate, allowRemote: true });
    return greeting.text;
  };
  const remote = settings.mode === 'ai' && settings.provider === 'deepseek';
  const message = remote ? { resolveGreeting: resolve } : { greeting: await resolve() };
  if (greeting?.source === 'sequence') {
    message.sequence = { messages: greeting.messages, intervalSeconds: greeting.intervalSeconds };
  }
  let stopReason = '';
  const status = await contact(job, { ...options, ...message, stopAfterContact:reason => { stopReason = reason; } });
  if (status === 'contacted' && !greeting) throw new Error('无法核实招呼语来源，请核实沟通结果');
  return { status, greeting, stopReason };
}

// Both batch and incremental runs use this single, guarded initial-contact path.
export async function contactJob(job, { env, reserve, identity, connect = openSession, getIdentity = sessionIdentity,
  inspect = defaultInspectDetail, evaluate = evalJs, wait = sleep, greeting = '', resolveGreeting, probe, session: existing,
  sequence, verifySettings = () => {}, prepareJob, onSkip, onNotice, stopAfterContact } = {}) {
  if (sequence) {
    validateSequence(sequence.messages, sequence.intervalSeconds);
    if (resolveGreeting || greeting !== sequence.messages[0]) throw new Error('组合发送的首条文案不一致');
  }
  const chromePath = findChrome({ env });
  if (!existing && !chromePath && connect === openSession) throw new Error('未找到 Chrome 或 Edge');
  const session = existing || await connect({ chromePath, env });
  const { cdp } = session;
  try {
    if (!identity || await getIdentity(env, session.port) !== identity) throw new Error('登录已失效或账号已变化');
    const url = buildDetailUrl({ id: job.id });
    const verify = async () => {
      if (await getIdentity(env,session.port) !== identity) throw new Error('登录已失效或账号已变化');
      verifySettings();
    };
    const guard = contactGuard({ cdp, env, url, evaluate, wait, verify, onNotice });
    await checkLateNotice(cdp,env,evaluate,wait,onNotice);
    record('job.detail','start');
    const nav = await cdp.send('Page.navigate', { url }, { timeoutMs: 15000 });
    if (nav?.errorText) throw new Error('岗位页面导航失败');
    const state = await inspect(cdp, 14000, url);
    await guard.check(state);
    record('job.detail','ok',{result:state?.label,reason:state?.onlineOnly ? '仅支持网申' : undefined});
    if (onSkip && state?.onlineOnly && !state.found && state.hasJd && sameJob(state.href, url)) {
      onSkip('仅支持立即网申，无法在 BOSS 发起沟通');
      return 'filtered';
    }
    if (!state?.found || state.ready === false || !state.hasJd || !sameJob(state.href, url)) throw new Error('当前页面与授权岗位不符或未加载完成');
    if (isContacted(state)) return 'already_greeted';
    if (state.label !== '立即沟通') throw new Error('沟通按钮状态异常');
    if (prepareJob) {
      job = await prepareJob(cdp, job);
      if (!job) return 'filtered';
      if (buildDetailUrl(job.id) !== url) throw new Error('当前岗位与授权岗位不符');
    }
    const recipientKey = greeting || resolveGreeting ? contactRecruiterKey(job, env) : '';
    if (sequence && (!recipientKey || !job.bossName || !job.company)) {
      throw new Error('组合发送需要明确的招聘者和公司，请重新搜索并读取岗位详情');
    }
    const partial = !!existing && !job.jd;
    const ready = await evaluate(cdp, guardedClick(job, false, partial), { timeoutMs: 8000 });
    if (ready?.status !== 'ready') throw new Error('岗位内容或按钮已变化，请核实');
    if (greeting || resolveGreeting) await requireManualGreeting(env, probe);
    if (sequence) await checkGreetingInbox(cdp, job, recipientKey, evaluate);
    if (resolveGreeting) {
      if (await getIdentity(env, session.port) !== identity) throw new Error('登录已失效或账号已变化');
      verifySettings();
      greeting = await resolveGreeting(job);
      if (!cleanDraft(greeting)) throw new Error('未获得有效的首次招呼语');
      // A model request may take several seconds. Check for changes before clicking.
      await requireManualGreeting(env, probe);
    }
    if (await getIdentity(env, session.port) !== identity) throw new Error('登录已失效或账号已变化');
    // Record pending before a potentially irreversible click, including CDP timeouts.
    reserve();
    record('contact.click','start',{attempted:true});
    const clickedAt = Date.now();
    const click = await evaluate(cdp, guardedClick(job, true, partial), { timeoutMs: 8000 });
    record('contact.click',click?.status === 'clicked' ? 'ok' : 'warn',{result:click?.status});
    if (click?.status === 'changed' || click?.status === 'blocked') return click.status;
    if (click?.status !== 'clicked') throw new Error('无法确认点击结果');
    // Short-lived limit notices may disappear by the normal receipt check.
    await wait(500);
    await guard.check(await evaluate(cdp, PAGE_RISK_EXPR, { timeoutMs: 2500 }),'clicked');
    await wait(2000);
    let after = await inspect(cdp, 3000);
    const previouslyDismissed = guard.dismissed;
    await guard.check(after,'clicked');
    if (guard.dismissed !== previouslyDismissed) {
      // A late "continue" can create the chat. Discard the pre-dialog
      // button state and read the original job again without replaying it.
      await wait(1200);
      after = await inspect(cdp,3000);
      await guard.check(after,'clicked');
    }
    // A delayed reply or reminder can arrive after the initial status read.
    // Never repeat the contact click, including when the button is unchanged.
    for (const delay of [1000,2000,4000]) {
      if (greeting || guard.terminal === 'limit' || !after?.found || !sameJob(after.href,url) ||
          after.label !== '立即沟通' || isContacted(after)) break;
      await wait(delay);
      await verify();
      after = await inspect(cdp,3000);
      await guard.check(after,'clicked');
      record('contact.recheck','info',{result:after?.label,delayMs:delay});
    }
    if (guard.terminal === 'limit') {
      // A limit dialog alone is neither a successful send nor a failed one.
      // Only an independent, fresh outbound receipt can settle this conflict.
      if (greeting || !after?.found || !sameJob(after.href,url) || !isContacted(after) ||
          !job.bossId || !await inboxReceipt(cdp,evaluate,job,contactRecruiterKey(job,env),null,clickedAt).catch(()=>false)) {
        throw new Error(guard.reason);
      }
    }
    if (greeting) {
      if (!after?.found || !sameJob(after.href, url) || !['立即沟通', '继续沟通'].includes(after.label) ||
          (isContacted(after) && !recipientKey)) {
        throw new Error('已进入沟通或页面已变化，未追加招呼，请核实');
      }
      record('greeting.send','start',{total:sequence?.messages?.length || 1});
      await sendInitialGreeting({ cdp, job, recipientKey, text: greeting, sequence, evaluate, wait,
        checkPage:page => guard.check(page,'receipt'),
        verifyAccount:async () => {
          if (await getIdentity(env, session.port) !== identity) throw new Error('确认回执时账号已变化');
        },
        beforeMessage: text => {
          verifySettings();
          if (guard.terminal === 'limit' || (guard.terminal && sequence && text !== sequence.messages[0])) {
            throw new Error(guard.reason);
          }
          if (sequence) reserveGreetingPart(job, text, env);
        },
        onConfirmed: (count, total) => {
          record('greeting.receipt','ok',{confirmed:count,total});
          return markJobStatus([job.id], 'pending', {
            env, job, greetingProgress: { confirmed: count, total },
            note: '组合发送已确认 ' + count + '/' + total + ' 条，勿重复联系',
            warn: message => { throw new Error(message); },
          });
        },
        verify: async inline => {
          if (isContacted(after) && !inline) throw new Error('已经进入沟通，未追加招呼，请核实');
          if (inline) await requireManualGreeting(env, probe);
          if (sequence) {
            const state = await inspect(cdp, 3000);
            await guard.check(state,'receipt');
            if (!state?.found || !sameJob(state.href, url) || !isContacted(state)) throw new Error('原岗位沟通状态已变化');
          }
          if (await getIdentity(env, session.port) !== identity) throw new Error('发送前账号已变化');
          verifySettings();
        },
      });
      after = await inspect(cdp, 3000);
      await guard.check(after,'receipt');
    }
    if (!after?.found || !sameJob(after.href, url) || !isContacted(after)) {
      throw new Error(guard.reason || '未能在原岗位确认「继续沟通」，请人工核实');
    }
    if (guard.terminal) {
      await verify();
      stopAfterContact?.(guard.reason);
    }
    return 'contacted';
  } finally {
    if (!existing) cdp.close();
  }
}

function isContacted(state) {
  return ['1', 'true'].includes(state.isFriend) || state.label === '继续沟通';
}
