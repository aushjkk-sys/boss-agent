/**
 * AI-assisted Boss Zhipin HR chat inbox reader, thread inspector, and safeguarded replier.
 *
 * Based on live Stage 4A probe:
 * - Chat URL: `https://www.zhipin.com/web/geek/chat`
 * - Same-origin friend list API: `POST /wapi/zprelation/friend/getGeekFriendList.json`
 * - Sidebar DOM: `.user-list .friend-content` (`.name-text`, `.last-msg-text`, `.time`, `.notice-badge`)
 * - Hard safety gate: `classifyMessage()` blocks automated replies whenever the HR asks about
 *   interviews, salary negotiation, personal contact info, contract/schedule terms, or rejection.
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { evalJs, sleep } from './cdp.mjs';
import { withApplyLock } from './apply-lock.mjs';
import { identify, record, failure } from './diagnostics.mjs';
import { chatsDir, replyLogFile } from './paths.mjs';
import { classifyMessage, detectRiskState, getDailyUsage, recordReplyUsage, PAGE_RISK_EXPR } from './safety.mjs';

export const CHAT_URL = 'https://www.zhipin.com/web/geek/chat';

export function normalizeInboxItem(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const lastMsg = String(raw.lastMsg || raw.lastMsgText || '').trim();
  const unreadRaw = raw.unreadMsgCount ?? raw.unreadCount ?? 0;
  const unreadCount = Number.isFinite(Number(unreadRaw)) ? Math.max(0, Math.floor(Number(unreadRaw))) : 0;
  const triage = classifyMessage(lastMsg);
  return {
    index,
    bossId: String(raw.encryptBossId || raw.bossId || ''),
    jobId: String(raw.encryptJobId || raw.jobId || ''),
    bossName: String(raw.name || raw.bossName || '').trim(),
    bossTitle: String(raw.title || raw.bossTitle || '').trim(),
    company: String(raw.brandName || raw.company || '').trim(),
    lastMsg,
    lastTime: String(raw.lastTime || raw.time || '').trim(),
    unreadCount,
    chatStatus: raw.chatStatus ?? null,
    triage,
  };
}

const validId = n => Number.isSafeInteger(n) && n > 0;

// Do not infer sender from unread count, message wording, or position in the list.
export function conversation(raw) {
  const item = normalizeInboxItem(raw);
  if (!item) return null;
  const info = raw.lastMessageInfo || {};
  const from = info.fromId, to = info.toId;
  const identified = validId(raw.uid) && validId(from) && validId(to) && from !== to &&
    validId(info.msgId) && validId(info.msgTime) && info.msgTime === raw.lastTS &&
    Number.isInteger(raw.unreadMsgCount) && raw.unreadMsgCount >= 0;
  const exact = identified && item.lastMsg && item.lastMsg === info.showText?.trim?.();
  // Empty summaries are not proof of a reply. Only an incoming message with
  // complete metadata may be checked against a structured history card.
  const checkCard = identified && from === raw.uid && !item.lastMsg && !String(info.showText ?? '').trim() &&
    !!raw.encryptBossId && !!raw.encryptJobId && !!item.bossName && !!item.company &&
    !raw.filtered && !raw.isFiltered && raw.itemType === 0 && raw.chatStatus === 0;
  const direction = exact && to === raw.uid ? 'outgoing' : exact && from === raw.uid ? 'incoming' : 'unknown';
  let reason = '';
  if (!raw.encryptBossId || !raw.encryptJobId || !item.bossName || !item.company || direction === 'unknown') {
    reason = '无法确认收件人或消息方向';
  } else if (raw.filtered || raw.isFiltered || raw.itemType !== 0 || raw.chatStatus !== 0) {
    reason = '会话状态不支持跟进';
  } else if (direction === 'incoming' && item.triage.category !== 'routine') {
    reason = item.triage.category === 'resume_request' ? '对方索要简历，需人工处理' : item.triage.reason;
  } else if (item.unreadCount) reason = '有未读消息，请先在 BOSS 查看';
  return { ...item, direction, reason, mid: String(info.msgId || ''), time: raw.lastTS, uid: raw.uid,
    ...(checkCard ? { checkCard:true } : {}) };
}

export function withVerifiedCard(item, history) {
  if (!item.checkCard || history?.replyHistory !== 'replied') return item;
  const title = history.card === 'resume' ? '索要附件简历' : history.card === 'contact' ? '请求交换联系方式' : '';
  if (!title) return item;
  const reason = 'HR ' + title + '，需人工处理';
  return { ...item, direction:'incoming', replyHistory:'replied', lastMsg:'[' + title + ']', reason,
    triage:{ category:history.card === 'resume' ? 'resume_request' : 'contact_or_privacy',
      needsHuman:true, matchedTriggers:[title], reason } };
}

export function inboxPageExpression(page = 1, { workbench = false } = {}) {
  if (!Number.isSafeInteger(page) || page < 1) throw new TypeError('会话页码无效');
  return `(async function () {
  try {
    const r = await fetch('https://www.zhipin.com/wapi/zprelation/friend/getGeekFriendList.json', {
      method: 'POST',
      credentials: 'include',
      ${workbench ? 'signal: AbortSignal.timeout(30000),' : ''}
      headers: { 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: 'page=${page}'
    });
    const j = await r.json();
    const more = j.zpData?.hasMore;
    const list = j.zpData?.result ?? (${workbench} && more !== false ? undefined : []);
    return { code: j.code, list, more };
  } catch (e) {
    return { code: -1, error: String(e), list: [], timeout:e?.name === 'TimeoutError' };
  }
})()`;
}

export const INBOX_API_EXPR = inboxPageExpression();

export const INBOX_DOM_EXPR = `(function () {
  const items = Array.from(document.querySelectorAll('.user-list .friend-content'));
  return items.map((el, i) => {
    const txt = (sel) => {
      const n = el.querySelector(sel);
      return n ? (n.innerText || '').trim() : '';
    };
    const badge = txt('.notice-badge');
    const titleBox = txt('.title-box');
    const nameText = txt('.name-text');
    const restTitle = titleBox.replace(nameText, '').trim();
    const parts = restTitle.split(/\\s+|·/).filter(Boolean);
    return {
      index: i,
      bossName: nameText,
      company: parts[0] || '',
      bossTitle: parts.slice(1).join(' '),
      lastMsg: txt('.last-msg-text') || txt('.last-msg'),
      lastTime: txt('.time'),
      unreadCount: /^\\d+$/.test(badge) ? parseInt(badge, 10) : (badge ? 1 : 0),
    };
  });
})()`;

function buildOpenThreadExpr({ bossName = '', company = '', index = null } = {}) {
  return `(function () {
    const items = Array.from(document.querySelectorAll('.user-list .friend-content'));
    const targetName = ${JSON.stringify(String(bossName || '').trim())};
    const targetCompany = ${JSON.stringify(String(company || '').trim())};
    const targetIndex = ${index === null || index === undefined ? 'null' : Number(index)};
    let hit = null;
    if (targetIndex !== null && Number.isInteger(targetIndex) && items[targetIndex]) {
      hit = items[targetIndex];
    } else {
      hit = items.find((el) => {
        const text = (el.innerText || '').trim();
        const nameOk = !targetName || text.includes(targetName);
        const companyOk = !targetCompany || text.includes(targetCompany);
        return nameOk && companyOk;
      }) || null;
    }
    if (!hit) return { opened: false, availableCount: items.length };
    hit.click();
    return { opened: true, preview: (hit.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120) };
  })()`;
}

export const READ_THREAD_EXPR = `(function () {
  const root = document.querySelector('.chat-conversation') || document.body;
  const rows = Array.from(root.querySelectorAll('.message-item, li.item-friend, li.item-myself, li.item-system, [class*="message-item"]'));
  const messages = [];
  for (const row of rows) {
    const cls = String(row.className || '');
    const sender = /myself|self|mine/i.test(cls)
      ? 'me'
      : /system|notice/i.test(cls)
        ? 'system'
        : 'hr';
    const textEl = row.querySelector('.text, .msg-text, .message-text, .content, p') || row;
    const text = (textEl.innerText || '').replace(/\\s+/g, ' ').trim();
    if (!text) continue;
    const timeEl = row.querySelector('.time, .msg-time');
    messages.push({ sender, text: text.slice(0, 500), time: timeEl ? (timeEl.innerText || '').trim() : '' });
  }
  const editors = Array.from(document.querySelectorAll('#chat-input, .chat-conversation [contenteditable="true"], .chat-conversation textarea'));
  const hasInput = editors.some((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  const hasResumeBtn = Array.from(document.querySelectorAll('.chat-conversation a, .chat-conversation button, .chat-op *')).some((el) => /发简历/.test((el.innerText || '').trim()));
  return {
    ...${PAGE_RISK_EXPR},
    messageCount: messages.length,
    messages: messages.slice(-20),
    hasInput,
    hasResumeBtn,
  };
})()`;

export function buildSendReplyExpr(text) {
  return `(function () {
    const editors = Array.from(document.querySelectorAll('#chat-input, .chat-conversation [contenteditable="true"], .chat-conversation textarea'));
    const editor = editors.find((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    if (!editor) return { sent: false, reason: '未找到聊天输入框' };
    editor.focus();
    const msg = ${JSON.stringify(String(text || ''))};
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      editor.value = msg;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      editor.textContent = msg;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const btns = Array.from(document.querySelectorAll('.btn-send, .chat-conversation button, .chat-op button, .chat-conversation a.btn'));
    const sendBtn = btns.find((el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const t = (el.innerText || '').trim();
      return t === '发送' || el.classList.contains('btn-send');
    });
    if (!sendBtn) return { sent: false, reason: '未找到发送按钮' };
    sendBtn.click();
    return {
      sent: true,
      ...${PAGE_RISK_EXPR},
    };
  })()`;
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function waitForChatReady(cdp, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const state = await evalJs(
        cdp,
        "({ href: location.href, hasList: document.querySelectorAll('.user-list .friend-content').length > 0, body: (document.body ? document.body.innerText : '').slice(0, 400) })",
        { timeoutMs: 4000 },
      );
      if (detectRiskState(state).risk) return state;
      if (state.hasList) return state;
    } catch {
      // page loading
    }
    await sleep(400);
  }
  return null;
}

/**
 * Fetch Boss Zhipin chat inbox conversations with automatic triage classification.
 */
export async function fetchInbox({
  cdp,
  unreadOnly = false,
  limit = 20,
  env = process.env,
} = {}) {
  await cdp.send('Page.navigate', { url: CHAT_URL }, { timeoutMs: 15000 });
  const ready = await waitForChatReady(cdp);
  const risk = detectRiskState(ready || {});
  if (risk.risk) throw new Error(risk.reason);

  let rawList = [];
  let source = 'api';
  const apiRes = await evalJs(cdp, INBOX_API_EXPR, { timeoutMs: 12000 }).catch(() => ({ code: -1, list: [] }));
  if (apiRes && apiRes.code === 0 && Array.isArray(apiRes.list) && apiRes.list.length > 0) {
    rawList = apiRes.list;
  } else {
    source = 'dom';
    rawList = await evalJs(cdp, INBOX_DOM_EXPR, { timeoutMs: 10000 }).catch(() => []);
  }

  let items = (rawList || []).map((r, idx) => normalizeInboxItem(r, idx)).filter(Boolean);
  if (unreadOnly) {
    items = items.filter((it) => it.unreadCount > 0);
  }
  const capped = items.slice(0, Math.max(1, Math.min(50, Number(limit || 20))));

  const dir = chatsDir(timestamp(), env);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'inbox.json');
  writeFileSync(file, JSON.stringify(capped, null, 2) + '\n', 'utf8');

  const needsHumanCount = capped.filter((i) => i.triage?.needsHuman).length;
  return {
    source,
    file,
    count: capped.length,
    unreadOnly,
    needsHumanCount,
    items: capped,
  };
}

/**
 * Open one conversation in the Boss chat inbox and read recent messages + triage.
 */
export async function readThread({
  cdp,
  bossName = '',
  company = '',
  index = null,
} = {}) {
  const onChat = await evalJs(cdp, 'location.pathname.includes("/web/geek/chat")', { timeoutMs: 4000 }).catch(() => false);
  if (!onChat) {
    await cdp.send('Page.navigate', { url: CHAT_URL }, { timeoutMs: 15000 });
    const ready = await waitForChatReady(cdp);
    const risk = detectRiskState(ready || {});
    if (risk.risk) throw new Error(risk.reason);
  }

  const openRes = await evalJs(cdp, buildOpenThreadExpr({ bossName, company, index }), { timeoutMs: 6000 });
  if (!openRes?.opened) {
    throw new Error(`未在聊天列表找到匹配会话（bossName=${bossName || '-'} company=${company || '-'} index=${index ?? '-'}）`);
  }
  await sleep(1800);
  const thread = await evalJs(cdp, READ_THREAD_EXPR, { timeoutMs: 8000 });
  const risk = detectRiskState(thread || {});
  if (risk.risk) throw new Error(risk.reason);

  const hrMessages = (thread.messages || []).filter((m) => m.sender === 'hr');
  const latestHrMessage = hrMessages.length ? hrMessages[hrMessages.length - 1].text : '';
  const triage = classifyMessage(latestHrMessage);

  return {
    matchedPreview: openRes.preview || '',
    messageCount: thread.messageCount || 0,
    messages: thread.messages || [],
    latestHrMessage,
    triage,
    hasInput: Boolean(thread.hasInput),
    hasResumeBtn: Boolean(thread.hasResumeBtn),
  };
}

/**
 * Safeguarded HR chat reply:
 * - Always inspects latest HR message with `classifyMessage()` first.
 * - Blocks sending if `needsHuman === true` unless `confirmHandoff === true`.
 * - Defaults to dry-run preview unless `confirm === true`.
 * - Serializes browser actions and logs every sent reply to `reply-log.jsonl`.
 */
export async function sendChatReply(options = {}) {
  if (options.confirm !== true) return sendReply({ ...options, confirm: false });
  return withApplyLock(options.env || process.env, () => sendReply(options));
}

async function sendReply({
  cdp,
  bossName = '',
  company = '',
  index = null,
  text = '',
  confirm = false,
  confirmHandoff = false,
  env = process.env,
  now = () => Date.now(),
  readThreadImpl = readThread,
  sendExprImpl = async (c, msg) => {
    const result = await evalJs(c, buildSendReplyExpr(msg), { timeoutMs: 8000 });
    if (!result?.sent || detectRiskState(result).risk) return result;
    await sleep(500);
    return { ...result, ...await evalJs(c, PAGE_RISK_EXPR, { timeoutMs: 2500 }) };
  },
} = {}) {
  const message = String(text || '').trim();
  if (!message) throw new Error('回复内容 text 不能为空');

  const tsNow = typeof now === 'function' ? now() : now;
  const usage = getDailyUsage(env, tsNow, { warn: message => { throw new Error(message); } });

  const thread = await readThreadImpl({ cdp, bossName, company, index });
  if (thread.triage?.needsHuman && !confirmHandoff) {
    return {
      sent: false,
      blockedByHandoff: true,
      triage: thread.triage,
      latestHrMessage: thread.latestHrMessage,
      preview: message,
      message: `${thread.triage.reason}。已自动拦截发送，请本人亲自回复或在明确知情后传入 confirmHandoff=true`,
    };
  }

  if (!confirm) {
    return {
      sent: false,
      dryRun: true,
      triage: thread.triage,
      latestHrMessage: thread.latestHrMessage,
      preview: message,
      quota: usage,
      message: '当前为预演模式（未实际发送）。核对回复内容无误后，请传 confirm=true 执行发送。',
    };
  }

  identify({bossName,company,index});
  record('chat.reply','start',{attempted:true});
  let sendRes;
  try { sendRes = await sendExprImpl(cdp, message); }
  catch (err) { failure('chat.reply',err,{pending:true}); throw err; }
  const risk = detectRiskState(sendRes || {});
  record('chat.reply',!risk.risk && sendRes?.sent ? 'ok' : 'pending',
    {reason:risk.reason || sendRes?.reason,code:risk.type,result:sendRes?.sent});
  if (risk.risk) {
    return { sent: false, aborted: true, reason: risk.reason };
  }
  if (!sendRes?.sent) {
    return { sent: false, reason: sendRes?.reason || '发送失败' };
  }

  const updatedQuota = recordReplyUsage(1, env, tsNow);
  const logPath = replyLogFile(env);
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(
    logPath,
    JSON.stringify({
      sentAt: new Date(tsNow).toISOString(),
      bossName,
      company,
      index,
      text: message,
      triageCategory: thread.triage?.category || 'routine',
      confirmHandoff: Boolean(confirmHandoff),
    }) + '\n',
    'utf8',
  );

  return {
    sent: true,
    triage: thread.triage,
    quota: updatedQuota,
    logFile: logPath,
  };
}
