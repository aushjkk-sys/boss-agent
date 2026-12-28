import { randomUUID } from 'node:crypto';
import { CHAT_URL, INBOX_API_EXPR, conversation } from './chat.mjs';
import { sameJob, buildDetailUrl, INSPECT_STARTCHAT_EXPR } from './contact-page.mjs';
import { chatExpression } from './followup-page.mjs';
import { companyNames, requireManualGreeting } from './greeting-guard.mjs';
import { GreetingError } from './greetings.mjs';
import { inspectFirstHistory } from './reply-history.mjs';
import { PAGE_RISK_EXPR } from './safety.mjs';
import { record } from './diagnostics.mjs';

const stop = message => { throw new GreetingError(message); };
const changed = (reason = '已有消息或身份已变化') => stop('首聊会话' + reason + '，未继续发送');
const unavailable = () => stop('未确认当前岗位的空白首聊会话，未追加招呼，请核实');

// The Web schedulers may isolate this one reservation. All other errors,
// including ambiguous recipients and platform failures, stop the batch.
export class IsolatedReceiptError extends GreetingError {}

export function greetingSurface(page, url) {
  if (sameJob(page?.href, CHAT_URL)) return 'chat';
  if (!sameJob(page?.href, url)) return 'other';
  if (page.inline) return 'inline';
  if (page.hasComposer || page.hasDialog) return 'dialog';
  return page.hasComposer === false ? 'detail' : 'unverified';
}

export function logGreetingSurface(page, url) {
  const result = greetingSurface(page, url);
  record('greeting.surface',result === 'other' ? 'warn' : 'info',{
    result, pagePath:URL.canParse(page?.href) ? new URL(page.href).pathname : '',
    buttonFound:page?.found, buttonLabel:page?.label, hasJd:page?.hasJd,
    hasComposer:page?.hasComposer, hasDialog:page?.hasDialog,
  });
  return result;
}

// Read only the currently open chat's identity. Security tokens stay in the
// page. An old selected conversation is never a substitute for a new one.
const ACTIVE = `(() => {
  const views = [...document.querySelectorAll('.chat-conversation .chat-record')];
  const view = views.length === 1 && views[0].__vue__;
  if (!view || view.loading !== false || !view.boss) return null;
  const b = view.boss;
  // Some chats omit the brand in the list but render it in the full header.
  // Only an explicitly empty field qualifies. Never replace conflicting data.
  const header = document.querySelector('.chat-conversation .base-info')?.children;
  const companyFromHeader = b.brandName === '' && !b.company;
  if (companyFromHeader && (header?.length !== 4 || !header[1]?.innerText?.trim())) return null;
  const company = companyFromHeader ? header[1].innerText.trim() : b.brandName;
  return { bossId:b.encryptBossId, jobId:b.encryptJobId, uid:b.uid, company, companyFromHeader,
    bossName:b.name, bossTitle:b.title, unread:b.unreadCount, last:b.lastMsgId || b.lastText };
})()`;

function historyExpression(target, previous) {
  const { bossId, jobId, uid } = target;
  const expected = { bossId, jobId, uid, previous:previous.map(({mid,time,self,expectedText,unlisted}) =>
    ({mid,time,self,expectedText,unlisted})) };
  if (target.companyFromHeader) expected.expectedCompany = target.company;
  return '(async () => { const b = document.querySelector(".chat-conversation .chat-record")?.__vue__?.boss;' +
    'const expected = ' + JSON.stringify(expected) + ';' +
    'if (b?.encryptBossId !== expected.bossId || b.encryptJobId !== expected.jobId || b.uid !== expected.uid) return "changed";' +
    'return (' + inspectFirstHistory + ')({...expected,securityId:b.securityId,source:b.friendSource}); })()';
}

function matches(item, job) {
  return item?.bossId === job.bossId && item.jobId === job.id && Number.isSafeInteger(item.uid) && item.uid > 0 &&
    item.bossName === job.bossName && companyNames(job).includes(item.company) && !!item.bossTitle;
}

// Keep every failed check, including when the message IDs happen to agree.
// The diagnostics can explain the decision without copying the conversation.
function receiptIssues(row, receipt, target, text, clickedAt) {
  const issues = {};
  if (row.uid !== target.uid) issues.uid = '招聘者编号变化';
  if (row.reason) issues.state = row.reason;
  if (row.direction !== 'outgoing') issues.direction = '消息方向不符';
  if (row.mid !== receipt.mid) issues.mid = '消息编号不同';
  if (row.lastMsg !== text) issues.summary = '消息列表摘要与发送内容不同';
  if (!Number.isSafeInteger(row.time)) issues.time = '消息时间缺失';
  else if (row.time < clickedAt - 5000) issues.time = '消息时间比点击时间早超过 5 秒';
  else if (row.time > Date.now() + 5000) issues.time = '消息时间比本机时间晚超过 5 秒';
  return issues;
}

// This path is entered only before the first message, after a single verified
// contact click. All subsequent reads refer to the same two IDs and the same
// browser tab. Neither an ambiguous result nor a timeout triggers another send.
export async function prepareFirstChat({ cdp, job, fromDetail, evaluate, wait, verify, checkPage, env, probe, onVerifiedGreeting }) {
  const read = expression => evaluate(cdp,expression,{timeoutMs:9500});
  const check = async (url = CHAT_URL) => {
    await verify();
    const state = await read(PAGE_RISK_EXPR);
    await checkPage(state);
    if (!sameJob(state?.href,url) || state.live?.some(n => n.modal)) unavailable();
  };
  let target;
  const inbox = async () => {
    const list = await read(INBOX_API_EXPR);
    if (list?.code !== 0 || !Array.isArray(list.list)) stop('无法核对首聊会话，已停止');
    const hits = list.list.filter(r => r && (r.encryptBossId === job.bossId || r.encryptJobId === job.id));
    record('greeting.inboxCheck','info',{count:hits.length,result:'check_chat',mid:hits[0]?.lastMessageInfo?.msgId});
    if (hits.length > 1) changed('匹配到多个岗位或招聘者');
    if (!hits.length) return null;
    const raw = hits[0];
    // An empty list row cannot identify or open a contact on its own.
    if (!target && !fromDetail && raw.brandName === '' && !raw.company) return null;
    if (target?.companyFromHeader && (raw.brandName !== '' || raw.company || raw.uid !== target.uid ||
        raw.title !== target.bossTitle || raw.name !== target.bossName ||
        raw.encryptBossId !== target.bossId || raw.encryptJobId !== target.jobId)) changed('列表与当前会话身份不符');
    // Only the exact row bound to the verified server and header can use
    // this name for receipt validation. General inbox matching stays strict.
    const item = conversation(target?.companyFromHeader ? {...raw,brandName:target.company} : raw);
    if (!matches(item,job)) changed('岗位或招聘者信息不一致');
    if (raw.unreadMsgCount !== 0 || raw.filtered || raw.isFiltered ||
        raw.itemType !== 0 || raw.chatStatus !== 0) changed('存在未读消息或状态异常');
    return { ...item, self:raw.lastMessageInfo?.fromId };
  };
  const empty = row => {
    if (row && (row.lastMsg || row.mid || row.unreadCount || row.unread || row.last)) changed('已存在消息');
    return row;
  };
  if (fromDetail) {
    // Only a newly listed, uniquely identified empty row can justify leaving
    // the original detail page. Never follow a URL supplied by the listing.
    const url = buildDetailUrl(job.id);
    await check(url);
    target = empty(await inbox());
    if (!target) unavailable();
    await check(url);
    const current = await read(INSPECT_STARTCHAT_EXPR);
    await checkPage(current);
    if (greetingSurface(current,url) !== 'detail' || current.live?.length) unavailable();
    const nav = await cdp.send('Page.navigate',{url:CHAT_URL},{timeoutMs:15000});
    if (nav?.errorText) unavailable();
  }
  const first = { token:randomUUID(), previous:[] };
  const run = async (phase,text) => {
    const result = await read(chatExpression(target,phase,[],text,null,first));
    record('greeting.chat','info',{step:first.previous.length+1,sourceType:phase,result:result?.status,mid:result?.mid});
    return result;
  };
  let opened = false, ready = false;
  for (let i = 0; i < 20; i++) {
    if (i || fromDetail) await wait(350);
    const state = await read(PAGE_RISK_EXPR);
    await checkPage(state);
    if (fromDetail && sameJob(state?.href,buildDetailUrl(job.id)) && !opened) continue;
    if (!sameJob(state?.href,CHAT_URL) || state.live?.some(n=>n.modal)) unavailable();
    const active = await read(ACTIVE);
    if (!target && active) {
      if (!matches(active,job)) changed('当前打开的聊天与岗位或招聘者不符');
      target = empty(active);
      if (active.companyFromHeader) {
        if (fromDetail || !job.title || /[.]{3}|…|[*＊]/.test(active.company)) changed('公司信息不完整');
        const history = await read(historyExpression(active,[]));
        record('greeting.employer',history === 'matched' ? 'ok' : 'warn',{history,result:'header_and_server'});
        if (history !== 'matched') changed('公司名称或首聊历史未通过服务器核对');
        first.companyFromHeader = true;
      }
    }
    if (!target && (i === 2 || i === 8)) target = empty(await inbox());
    if (!target) continue;
    target.title = job.title;
    if (!active || !matches(active,job)) {
      if (target.companyFromHeader) changed('原会话不再处于选中状态');
      if (active && !fromDetail) changed();
      if (!opened && (await run('locate')).status === 'ready') {
        await verify();
        if ((await run('open')).status !== 'opened') changed();
        opened = true;
      }
      continue;
    }
    if (empty(active).uid !== target.uid || !!active.companyFromHeader !== !!target.companyFromHeader) changed();
    const stateNow = (await run('inspect')).status;
    if (stateNow === 'ready') { ready = true; break; }
    if (stateNow !== 'missing') changed(stateNow === 'draft' ? '已有草稿或编辑器不可用' : '记录不为空或页面已变化');
  }
  if (!ready) unavailable();
  record('greeting.open','ok',{sourceType:fromDetail ? 'inbox' : 'chat'});
  const sameMessage = (row, previous) => row?.uid === target.uid && !row.reason && row.direction === 'outgoing' &&
    row.mid === previous.mid && row.time === previous.time && row.self === previous.self &&
    (row.lastMsg === previous.text || row.lastMsg === previous.summary);
  const verifyThread = async (checkHistory = false) => {
    const row = await inbox(), previous = first.previous.at(-1);
    if (target.companyFromHeader && !row) changed('未找到已核实的会话列表项');
    if (row && row.uid !== target.uid) changed();
    if (!previous) empty(row);
    else if (!sameMessage(row,previous)) changed();
    if (!checkHistory) return;
    const history = await read(historyExpression(target,first.previous));
    record('greeting.history',history === 'matched' ? 'ok' : 'warn',{history,confirmed:first.previous.length});
    if (history !== 'matched') stop('无法核实首聊历史或对方已回复，未继续发送');
  };

  const checkBubble = async (text,receipt) => {
    const latest = await run('receipt',text);
    if (latest.status !== receipt.status || latest.mid !== receipt.mid) changed('核对回执期间当前聊天已变化');
  };
  const pending = async (text,receipt,message,reason) => {
    // No other errors are converted to this signal. Recheck the platform,
    // current account, empty editor, selected chat and latest visible bubble.
    await requireManualGreeting(env,probe);
    await check();
    if (message) {
      if (!sameMessage(await inbox(),message)) changed('补查期间最新消息已变化');
    } else await verifyThread();
    await check();
    await checkBubble(text,receipt);
    if (cdp.closed) stop('原 BOSS 标签页已关闭');
    record('greeting.pending','pending',{reason,step:first.previous.length+1,mid:receipt.mid,result:'isolated'});
    throw new IsolatedReceiptError(reason);
  };
  // A matching ID alone is insufficient. Read the complete thread again,
  // then bind the proof to the current DOM and the exact same inbox entry.
  const reconcile = async (message,step) => {
    const expression = historyExpression(target,[...first.previous,message]);
    let history;
    for (const [index,delay] of [0,700,1200].entries()) {
      if (delay) { await wait(delay); await check(); }
      history = await read(expression);
      record('greeting.reconcile',history === 'matched' ? 'ok' : 'info',
        {step,mid:message.mid,history,count:index+1});
      if (history !== 'missing') break;
    }
    if (history === 'missing' || history === 'unverified') {
      return pending(message.text,{status:'confirmed',mid:message.mid},message,
        history === 'missing' ? '服务器历史暂缺这条消息，发送结果待核实' : '服务器未提供完整文字回执，发送结果待核实');
    }
    if (history !== 'matched') changed({
      changed:'服务器记录与当前会话不符', text_mismatch:'服务器文字与发送内容不符',
      blocked:'服务器历史读取失败',
    }[history] || '服务器历史不完整');
    await check();
    if (!sameMessage(await inbox(),message)) changed('补查期间最新消息已变化');
  };

  return async ({text,beforeMessage}) => {
    const step = first.previous.length + 1;
    await check();
    await requireManualGreeting(env,probe);
    if ((await run('inspect')).status !== 'ready') changed();
    await verifyThread(true);
    if ((await run('stage',text)).status !== 'staged') changed();
    let attempted = false;
    try {
      let enabled = false;
      for (let i = 0; i < 4; i++) {
        await wait(250);
        if ((await run('update',text)).status !== 'updated') changed();
        await wait(400);
        const result = (await run('check',text)).status;
        if (result === 'enabled') { enabled = true; break; }
        if (result !== 'disabled') changed();
      }
      if (!enabled) stop('首聊发送按钮不可用，未继续发送');
      await check();
      await verifyThread();
      await verify();
      beforeMessage?.(text);
      attempted = true;
      const clickedAt = Date.now();
      if ((await run('send',text)).status !== 'clicked') changed();
      record('greeting.clicked','ok',{sourceType:'chat',step});
      let receipt;
      for (const delay of [500,700,1200,2000,3000,5000]) {
        await wait(delay);
        await check();
        const latest = await run('receipt',text);
        if (receipt?.status === 'confirmed' && (latest.status !== 'confirmed' || receipt.mid !== latest.mid)) {
          changed('等待回执期间当前聊天已变化');
        }
        receipt = latest;
        if (receipt.status === 'waiting') continue;
        if (receipt.status !== 'confirmed') changed('发送后当前聊天已变化或有草稿');
        const row = await inbox();
        const previous = first.previous.at(-1);
        if (!row) continue;
        if (previous && row.mid === previous.mid && sameMessage(row,previous)) continue;
        if (!row.mid && !row.lastMsg && row.uid === target.uid) continue;
        const issues = receiptIssues(row,receipt,target,text,clickedAt);
        if (previous && previous.self !== row.self) issues.sender = '发送者编号变化';
        const fields = Object.keys(issues);
        const message = {mid:row.mid,time:row.time,self:row.self,text};
        if (fields.length) {
          const reason = Object.values(issues).join('、');
          const canCheck = fields.every(key => key === 'summary' || key === 'time');
          record('greeting.inbox',canCheck ? 'info' : 'warn',{step,mid:row.mid,receipt:receipt.mid,direction:row.direction,result:'mismatch',
            reason,mismatchFields:fields.join(','),expectedUid:target.uid,actualUid:row.uid,
            expectedLength:text.length,inboxLength:row.lastMsg.length,clickTime:clickedAt,messageTime:row.time,
            deltaMs:Number.isSafeInteger(row.time) ? row.time-clickedAt : undefined});
          if (!canCheck) changed('聊天页回执与消息列表不一致（' + reason + '）');
          message.expectedText = text;
          message.summary = row.lastMsg;
          await reconcile(message,step);
        }
        await verify();
        await checkBubble(text,receipt);
        first.previous.push(message);
        onVerifiedGreeting?.({bossId:target.bossId,jobId:target.jobId,uid:target.uid,mid:row.mid,
          time:row.time,summary:row.lastMsg,text,
          async verifyPage() {
            await check();
            if ((await run('inspect')).status !== 'ready') changed('追加图片前当前聊天已变化或有草稿');
          }});
        record('greeting.inbox','ok',{step,mid:row.mid,direction:row.direction});
        return;
      }
      // The inbox never advanced. A history read can establish that it is
      // safe to leave this thread, but cannot promote this attempt to sent.
      const expected = [...first.previous];
      if (receipt.status === 'confirmed') {
        if (!/^[1-9]\d*$/.test(receipt.mid)) changed('回执编号异常');
        expected.push({mid:receipt.mid,expectedText:text,self:first.previous.at(-1)?.self,unlisted:true});
      }
      const history = await read(historyExpression(target,expected));
      record('greeting.reconcile','info',{step,mid:receipt.mid,history,result:'timeout'});
      if (!['matched','missing','unlisted'].includes(history)) changed('超时后无法核实服务器会话状态');
      await pending(text,receipt,null,'未等到一致的聊天页和消息列表回执，发送结果待核实');
    } finally {
      if (!attempted) await run('clear',text).catch(()=>{});
    }
  };
}
