import { randomUUID } from 'node:crypto';
import { CDP, evalJs, listTargets, sleep } from './cdp.mjs';
import { readRuntime } from './runtime.mjs';
import { sessionIdentity } from './session.mjs';
import { detectRiskState, PAGE_RISK_EXPR } from './safety.mjs';
import { cleanDraft, GreetingError, validateSequence } from './greetings.mjs';
import { INBOX_API_EXPR, normalizeInboxItem, conversation } from './chat.mjs';
import { buildDetailUrl, sameJob, INSPECT_STARTCHAT_EXPR } from './contact-page.mjs';
import { recruiterKey } from './tracker.mjs';
import { record } from './diagnostics.mjs';

const settingsUrl = 'https://www.zhipin.com/web/geek/notify-set';

// Only the dedicated disable command can request a click. Ordinary reads may
// select the settings section, but never change a preference.
// Unknown markup, a stale page or a partially loaded switch must never mean "off".
function inspectSettings(disable = false) {
  if (location.origin !== 'https://www.zhipin.com' || location.pathname !== '/web/geek/notify-set') return 'unknown';
  const nav = [...document.querySelectorAll('li.nav-list')].filter(n => n.offsetWidth && n.innerText.trim() === '设置打招呼语');
  if (nav.length !== 1) return 'unknown';
  if (!nav[0].classList.contains('active')) {
    if (!disable) nav[0].click();
    return 'unknown';
  }
  const switches = [...document.querySelectorAll('.content .writer h4 .ui-switch')]
    .filter(n => n.offsetWidth && n.parentElement.innerText.trim() === '启用招呼语');
  if (switches.length !== 1) return 'unknown';
  const sw = switches[0];
  const value = sw.querySelector('input[type="hidden"]')?.value;
  const on = sw.classList.contains('ui-switch-checked');
  if (on && value === '1') {
    if (!disable) return 'on';
    // Check the page and the exact switch again in the same JS turn as the click.
    const visible = n => n.offsetWidth && n.offsetHeight && getComputedStyle(n).visibility === 'visible';
    const blockers = '.header-login-btn,.dialog-wrap,.ui-dialog,[role="dialog"],[role="alertdialog"],.ui-loading';
    if (document.readyState !== 'complete' || !visible(sw) || !visible(nav[0]) ||
        sw.closest('[disabled],[aria-disabled="true"],[aria-busy="true"],.disabled,.ui-switch-disabled,.ui-switch-loading') ||
        getComputedStyle(sw).pointerEvents === 'none' || [...document.querySelectorAll(blockers)].some(visible) ||
        /安全验证|请完成验证|滑块验证|账号异常|操作频繁|请先登录|扫码登录/.test(document.body.innerText)) return 'unknown';
    sw.click();
    return 'clicked';
  }
  if (!on && value === '0') return 'off';
  return 'unknown';
}

export const SETTINGS_EXPR = '(' + inspectSettings.toString() + ')()';
const disableExpr = '(' + inspectSettings.toString() + ')(true)';

async function withSettingsPage(port, run) {
  const parent = new CDP(), tab = new CDP();
  let targetId;
  try {
    const page = (await listTargets(port)).find(t => t.type === 'page' && t.url.startsWith('https://www.zhipin.com/'));
    if (!page) return 'unknown';
    await parent.open(page.webSocketDebuggerUrl, { timeoutMs: 3000 });
    ({ targetId } = await parent.send('Target.createTarget', { url: settingsUrl, background: true }, { timeoutMs: 5000 }));
    const target = (await listTargets(port)).find(t => t.id === targetId);
    if (!target) return 'unknown';
    await tab.open(target.webSocketDebuggerUrl, { timeoutMs: 3000 });
    return await run(tab);
  } finally {
    tab.close();
    if (targetId) await parent.send('Target.closeTarget', { targetId }, { timeoutMs: 2500 }).catch(() => {});
    parent.close();
  }
}

async function inspectPage(tab, { includeSample, wait = sleep, stable = false, afterClick = false } = {}) {
  let previous = 'unknown';
  for (let n = 0; n < 20; n++) {
    await wait(350);
    const state = await evalJs(tab, '({ href:location.href, body:document.body?.innerText.slice(0,450), ready:document.readyState })',
      { timeoutMs: 1500 }).catch(() => null);
    if (!state || state.ready !== 'complete') { previous = 'unknown'; continue; }
    const risk = detectRiskState(state);
    if (risk.risk) throw new GreetingError(risk.type === 'login_required' ? '登录已失效，请先登录 BOSS 再检测自动招呼' : risk.reason);
    const value = await evalJs(tab, SETTINGS_EXPR, { timeoutMs: 1500 });
    if (value === 'on' && includeSample) {
      const sample = await evalJs(tab, "document.querySelector('.content .current-greeting p')?.innerText?.trim() || document.querySelector('.content .list-primary-item-selected')?.innerText?.trim() || ''");
      return { status: value, sample: cleanDraft(sample) };
    }
    if (value === 'off' && previous === 'off' && n >= 4) return 'off';
    if (value === 'on' && !afterClick && (!stable || (previous === 'on' && n >= 4))) return 'on';
    previous = value;
  }
  return 'unknown';
}

export async function readPlatformGreeting(env = process.env, { includeSample = false } = {}) {
  const port = readRuntime(env)?.port;
  if (!port) return 'unknown';
  try { return await withSettingsPage(port, tab => inspectPage(tab, { includeSample })); }
  catch (err) {
    if (err instanceof GreetingError) throw err;
    return 'unknown';
  }
}

// Never toggle twice, even if the click reply is lost. A fresh settings page
// must independently confirm that the same account retained the change.
export async function disablePlatformGreeting(env, { verifyScope, identity = sessionIdentity,
  withPage = withSettingsPage, wait = sleep } = {}) {
  const port = readRuntime(env)?.port;
  if (!port) throw new GreetingError('请先登录 BOSS，再关闭自动招呼');
  let attempted = false;
  try {
    const account = await identity(env, port);
    if (!account) throw new GreetingError('请先登录 BOSS，再关闭自动招呼');
    const verify = async () => {
      if (await identity(env, port) !== account || readRuntime(env)?.port !== port) {
        throw new GreetingError('账号已切换或专用浏览器已变化，请重新核对');
      }
    };
    verifyScope(account);
    const result = await withPage(port, async tab => {
      const before = await inspectPage(tab, { wait, stable:true });
      record('greeting.platform.before','info',{result:before});
      if (before !== 'on') return before;
      await verify();
      verifyScope(account);
      attempted = true;
      const action = await evalJs(tab, disableExpr, {timeoutMs:3000});
      record('greeting.platform.action','info',{result:action});
      if (action !== 'clicked') { attempted = false; return action; }
      // Keep the tab alive while the platform saves the preference.
      await inspectPage(tab, { wait, afterClick:true });
      return action;
    });
    if (result !== 'off' && result !== 'clicked') {
      throw new GreetingError('无法确认「启用招呼语」开关，未操作。请在专用浏览器的「消息通知 → 设置打招呼语」核对');
    }
    await verify();
    if (result === 'clicked') {
      const saved = await withPage(port, tab => inspectPage(tab, { wait, stable:true }));
      record('greeting.platform.verify',saved === 'off' ? 'ok' : 'warn',{result:saved});
      await verify();
      if (saved !== 'off') throw new GreetingError('重新打开设置后未确认关闭');
    }
    return { status:'off', changed:result === 'clicked' };
  } catch (error) {
    if (!attempted) throw error;
    const reason = error instanceof GreetingError ? error.message + '。' : '';
    throw new GreetingError(reason + '无法确认 BOSS 自动招呼已关闭。未重复点击，请先检测开关并核对当前账号。', {cause:error});
  }
}

export async function requireManualGreeting(env, probe = readPlatformGreeting) {
  const status = await probe(env);
  record('greeting.platform',status === 'off' ? 'ok' : 'warn',{result:status});
  if (status === 'on') throw new GreetingError('BOSS 自动招呼已开启，请先在「招呼语设置」一键关闭，或在 BOSS「消息通知 → 设置打招呼语」关闭');
  if (status !== 'off') throw new GreetingError('无法确认 BOSS 自动招呼已关闭，为防止重复发送已暂停');
}

// Executed only on the authorized job page. Never use a generic textarea/button
// or switch to an inbox conversation selected by name or index.
function inComposer(jobId, text, phase, recipient, step) {
  const visible = el => !!el?.getBoundingClientRect().width && !!el.getBoundingClientRect().height &&
    getComputedStyle(el).visibility !== 'hidden' && !el.closest('.v-leave,.v-leave-active,[aria-hidden="true"]');
  const expected = () => location.origin === 'https://www.zhipin.com' && location.pathname === '/job_detail/' + jobId + '.html';
  if (!expected() || document.querySelector('.header-login-btn')) return 'unverified';
  const getRoots = () => {
    const dialogs = [...document.querySelectorAll('.dialog-wrap,.startchat-dialog,.greet-boss-dialog,[role="dialog"]')].filter(visible);
    const roots = dialogs.filter(el => !dialogs.some(other => other !== el && other.contains(el)));
    if (roots.length !== 1) return roots;
    const chats = dialogs.filter(el => el.classList.contains('startchat-dialog'));
    return chats.length ? chats : roots;
  };
  const roots = getRoots();
  if (roots.length !== 1) return 'unverified';
  const root = roots[0];
  const inline = root.classList.contains('startchat-dialog');
  // A new in-page chat has its own recipient header and message list. A
  // "continue" label alone never establishes that this is an empty chat.
  const matchesRecipient = () => {
    const name = root.querySelector('.startchat-title .boss-info .name')?.innerText.trim();
    const company = root.querySelector('.startchat-title .boss-info .position')?.innerText.split('·')[0].trim();
    return !!recipient?.identified && !!name && name === recipient.name && !!company && recipient.companies.includes(company);
  };
  const listing = () => root.querySelector('.startchat-content .message .message-list');
  if (inline && (!matchesRecipient() || !listing())) return 'unverified';
  if (step && !inline) return 'unverified';
  const matchesHistory = messages => {
    const list = listing();
    if (!list || list.children.length !== messages.length) return false;
    const rows = [...list.querySelectorAll('.message-item')];
    return rows.length === messages.length && rows.every((row, i) =>
      row === list.children[i] && row.querySelector('.text')?.innerText.trim() === messages[i] &&
      /^(已发送|已送达|送达|已读)$/.test(row.querySelector('.status')?.innerText.trim() || ''));
  };
  const previous = step?.previous || [];
  const tag = count => count ? step.token + ':' + count : undefined;
  const attempt = step ? tag(previous.length + 1) : '1';
  if (step && root.dataset.bossAgentAttempted !== (phase === 'confirm' ? attempt : tag(previous.length))) return 'unverified';
  const prior = () => /已发送|发送成功|已打招呼|已向.{0,40}发送|已沟通|等待.{0,10}回复|继续沟通|已读|未读/.test(root.innerText) ||
    (inline && (listing()?.children.length !== 0 || !!listing()?.innerText.trim())) ||
    !!root.querySelector('.message-item,.item-myself,.item-friend,.msg-text,.message-text,.greet-selected,.sending,.sent');
  const sent = () => !/发送失败|未发送|尚未发送|重新发送/.test(root.innerText) && (/已发送|发送成功|已打招呼/.test(root.innerText) ||
    [...root.querySelectorAll('.item-myself,.message-item.mine,.message-item.self')].some(n => n.innerText.trim() === text));
  if (phase === 'confirm') {
    if (!inline) return sent() ? 'confirmed' : 'unverified';
    if (root.dataset.bossAgentAttempted !== attempt) return 'unverified';
    if (/发送失败|未发送|重新发送/.test(root.innerText)) return 'unverified';
    if (matchesHistory([...previous, text])) return 'confirmed';
    const rows = [...listing().querySelectorAll('.message-item')];
    const last = rows.at(-1);
    if (matchesHistory(previous) || (rows.length === previous.length + 1 &&
        listing().children.length === rows.length && last.querySelector('.text')?.innerText.trim() === text &&
        /^(发送中|未读|)$/.test(last.querySelector('.status')?.innerText.trim() ?? ''))) return 'pending';
    return 'unverified';
  }
  const newContact = () => {
    const buttons = [...document.querySelectorAll('.btn-startchat')].filter(visible);
    // Some layouts remove the detail button while the dialog covers the JD.
    // The live dialog, original job URL, recipient and history must still match.
    if (inline && (!buttons.length || (buttons.length === 1 && buttons[0].innerText.trim() === '继续沟通'))) {
      return matchesRecipient();
    }
    return buttons.length === 1 && buttons[0].innerText.trim() === '立即沟通' &&
      ['0', 'false', null, ''].includes(buttons[0].getAttribute('data-isfriend'));
  };
  const changed = () => previous.length ? !matchesHistory(previous) : prior();
  if (!newContact() || changed()) return 'existing';
  if (!inline && !root.matches('.greet-boss-dialog') && !root.querySelector('.greet-boss-dialog') &&
      !/打招呼|招呼语|向.{1,24}发起沟通/.test(root.innerText)) return 'unverified';
  const editors = [...root.querySelectorAll('textarea,[contenteditable="true"]')].filter(visible);
  if (editors.length !== 1 || editors[0].disabled || editors[0].readOnly) return 'unverified';
  const editor = editors[0];
  if (inline && editor !== root.querySelector('.startchat-content .edit-area textarea.input-area')) return 'unverified';
  const getValue = () => editor.value ?? editor.textContent;
  const buttonSelector = inline ? '.startchat-content .edit-area .send-message' : 'button,.btn-send,a.btn';
  const buttons = () => [...root.querySelectorAll(buttonSelector)].filter(e => visible(e) &&
    /^(发送|发送招呼语|发送消息)$/.test(e.innerText.trim()));
  if (getValue().trim() || buttons().length !== 1 || (!step && root.dataset.bossAgentAttempted)) return 'unverified';
  if (phase === 'inspect') return inline ? 'empty-inline' : 'empty';
  if (phase !== (inline ? 'send-inline' : 'send')) return 'unverified';
  root.dataset.bossAgentAttempted = attempt;
  editor.focus();
  if (getValue().trim() || changed()) return 'unverified';
  if ('value' in editor) editor.value = text;
  else editor.textContent = text;
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  return Promise.resolve().then(() => {
    const actions = buttons();
    const current = getRoots();
    if (!expected() || !newContact() || document.querySelector('.header-login-btn') || current.length !== 1 ||
        current[0] !== root || !root.isConnected || !visible(editor) || !root.contains(editor) || getValue() !== text ||
        root.dataset.bossAgentAttempted !== attempt || changed() || actions.length !== 1 ||
        actions[0].disabled || actions[0].getAttribute('aria-disabled') === 'true' ||
        actions[0].classList.contains('disabled') || actions[0].classList.contains('disable')) return 'unverified';
    actions[0].click();
    return 'clicked';
  });
}

// CLI job details can lack a separate brand. Accept the legal name without its
// corporate suffix in that case, but never treat an arbitrary prefix as a match.
export function companyNames(job) {
  const legal = (job.company || '').trim();
  const brand = (job.verifiedBrand || '').trim() || legal.replace(/(?:股份有限公司|有限责任公司|有限公司)$/u, '').trim();
  return [legal, brand].filter(Boolean);
}

export function composerExpression(jobId, text, phase, job = {}, identified = !!job.bossId, step) {
  const recipient = { name: job.bossName, companies: companyNames(job), identified };
  return '(' + inComposer.toString() + ')(...' + JSON.stringify([jobId, text, phase, recipient, step]) + ')';
}

// Require both identifiers. Never continue on a name match or a stale/ambiguous
// inbox entry. A reply may have arrived even when the popup has not updated yet.
export async function checkGreetingInbox(cdp, job, recipientKey, evaluate = evalJs, previous = '') {
  const recent = await evaluate(cdp, INBOX_API_EXPR, { timeoutMs: 6000 });
  if (recent?.code !== 0 || !Array.isArray(recent.list)) throw new GreetingError('无法核对最近沟通，未追加招呼');
  const matches = recent.list.map((raw,index)=>({raw,item:normalizeInboxItem(raw,index)})).filter(({item}) => item &&
    (recruiterKey(item) === recipientKey || item.jobId === job.id));
  record('greeting.inboxCheck','info',{count:matches.length,result:previous ? 'verify_previous' : 'verify_empty'});
  // A new empty chat may not have appeared in the inbox yet.
  if (matches.length > 1) throw new GreetingError('当前招聘者有其他会话，未追加招呼');
  if (previous && matches.length !== 1) throw new GreetingError('无法确认上一条消息对应的会话');
  for (const {item:e,raw} of matches) {
    if ((e.company && !companyNames(job).includes(e.company)) || (e.bossName && e.bossName !== job.bossName) ||
        (e.chatStatus != null && e.chatStatus !== 0)) {
      throw new GreetingError('当前招聘者或会话信息已变化，未追加招呼');
    }
    if (recruiterKey(e) !== recipientKey || e.jobId !== job.id || !previous && (e.lastMsg || e.unreadCount || raw.lastMessageInfo?.msgId)) {
      throw new GreetingError('当前招聘者已有消息或其他会话，未追加招呼');
    }
    const last = previous && raw.lastMessageInfo ? conversation(raw) : null;
    if (last) record('greeting.previous','info',{mid:last.mid,direction:last.direction,reason:last.reason});
    if (previous && (e.unreadCount || e.lastMsg !== previous || (last && (last.direction !== 'outgoing' || last.reason)))) {
      throw new GreetingError('对方可能已回复或会话已变化，停止后续消息');
    }
  }
  return matches.length;
}

// A slow popup can lag behind the inbox. Accept only a fresh outbound
// message in the unique matching conversation, never a generic chat status.
export async function inboxReceipt(cdp, evaluate, job, recipientKey, text, clickedAt) {
  const recent = await evaluate(cdp, INBOX_API_EXPR, { timeoutMs:6000 });
  if (recent?.code !== 0 || !Array.isArray(recent.list)) return false;
  const hits = recent.list.map(conversation).filter(item => item &&
    (recruiterKey(item) === recipientKey || item.jobId === job.id));
  const row = hits[0];
  return hits.length === 1 && !row.reason && row.direction === 'outgoing' &&
    recruiterKey(row) === recipientKey && row.jobId === job.id && row.bossName === job.bossName &&
    companyNames(job).includes(row.company) && (text === null || row.lastMsg === text) &&
    row.time >= clickedAt - 5000 && row.time <= Date.now() + 5000 &&
    (text !== null || row.time <= clickedAt + 30000);
}

// A manual pause can leave an informational dialog open for longer than
// the usual delivery window. Only accept a later send if the exact text
// is visible in the original job's success dialog and matches the inbox.
export async function pausedPlatformReceipt(cdp,job,key,at,evaluate = evalJs) {
  if (await inboxReceipt(cdp,evaluate,job,key,null,at)) return true;
  const page = await evaluate(cdp,INSPECT_STARTCHAT_EXPR,{timeoutMs:3000});
  if (!sameJob(page?.href,buildDetailUrl(job.id)) || page.label !== '继续沟通' ||
      !['true','1'].includes(page.isFriend) || page.live?.length !== 1 || !page.live[0].receipt ||
      detectRiskState(page).risk) return false;
  const text = page.live[0].text.split('\n').slice(1).map(line=>line.trim()).find(Boolean);
  return !!text && inboxReceipt(cdp,evaluate,job,key,text,at);
}

async function sendPart({ cdp, job, recipientKey = recruiterKey(job), text, evaluate = evalJs, wait = sleep,
  verify, beforeMessage, verifyAccount, checkPage }, step) {
  if (!cleanDraft(text)) throw new GreetingError('招呼语无效，已停止');
  const run = phase => evaluate(cdp, composerExpression(job.id, text, phase, job, !!recipientKey, step), { timeoutMs: 5000 });
  const first = await run('inspect');
  const part = (step?.previous.length || 0) + 1;
  record('greeting.composer','info',{step:part,result:first});
  const previous = step?.previous.at(-1);
  if (first === 'existing') throw new GreetingError(previous ? '对方可能已回复或会话已变化' : '检测到已有沟通或平台消息，未追加招呼，请核实');
  const inline = first === 'empty-inline';
  if (!inline && (first !== 'empty' || step)) {
    throw new GreetingError(previous ? '原岗位的招呼框已变化，未追加招呼' : '未确认当前岗位有空白招呼框，未追加招呼，请核实');
  }
  await verify(inline);
  if (inline) await checkGreetingInbox(cdp, job, recipientKey, evaluate, previous);
  beforeMessage?.(text);
  const clickedAt = Date.now();
  if (await run(inline ? 'send-inline' : 'send') !== 'clicked') throw new GreetingError('招呼框状态发生变化，已停止，请核实');
  record('greeting.clicked','ok',{step:part,sourceType:inline ? 'inline' : 'dialog'});
  await wait(500);
  const checkNotice = async () => {
    const page = await evaluate(cdp, PAGE_RISK_EXPR, { timeoutMs: 2500 });
    if (checkPage) await checkPage(page);
    else {
      const risk = detectRiskState(page);
      if (risk.risk) throw new GreetingError(risk.reason);
    }
    return page;
  };
  await checkNotice();
  await wait(700);
  let receipt = await run('confirm');
  record('greeting.dialogReceipt','info',{step:part,receipt});
  // Poll reads only. The original click is never replayed. A confirmed
  // receipt normally needs no extra round-trip; a slow one gets about 1 min.
  const pauses = [1000, 2000, 3500, 5000, 7000, 9000, 10000, 12000, 12000];
  for (const [i,delay] of pauses.entries()) {
    if (!inline || receipt !== 'pending') break;
    await wait(delay);
    const page = await checkNotice();
    if (!sameJob(page?.href, buildDetailUrl(job.id))) throw new GreetingError('当前岗位已变化，无法确认招呼语发送结果');
    await verifyAccount?.();
    receipt = await run('confirm');
    record('greeting.dialogReceipt','info',{step:part,receipt,delayMs:delay});
    if (receipt === 'pending' && !step && verifyAccount && (i === 2 || i === 4 || i === 6 || i === pauses.length-1) &&
        await inboxReceipt(cdp, evaluate, job, recipientKey, text, clickedAt)) {
      await verifyAccount();
      return;
    }
  }
  if (receipt === 'confirmed') return;
  throw new GreetingError('无法确认招呼语发送结果，已停止，请勿重复发送');
}

export async function sendInitialGreeting(options) {
  // Select the surface once, before any send attempt. A failed receipt must
  // never switch to a second composer and reissue the same message.
  const send = options.chatPart || sendPart;
  if (!options.sequence) return send(options);
  const { messages, intervalSeconds } = options.sequence;
  validateSequence(messages, intervalSeconds);
  const token = randomUUID();
  const previous = [];
  try {
    for (const text of messages) {
      if (previous.length && intervalSeconds > 0) await (options.wait || sleep)(intervalSeconds * 1000);
      await send({ ...options, text }, { token, previous });
      previous.push(text);
      options.onConfirmed?.(previous.length, messages.length);
    }
  } catch (err) {
    const error = new GreetingError('组合发送已确认 ' + previous.length + '/' + messages.length +
      ' 条，已停止且不会补发。' + err.message, { cause: err });
    error.confirmedCount = previous.length;
    throw error;
  }
}
