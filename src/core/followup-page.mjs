import { randomUUID } from 'node:crypto';
import { AsyncResource } from 'node:async_hooks';
import { CDP, evalJs, listTargets, sleep } from './cdp.mjs';
import { CHAT_URL, inboxPageExpression, conversation, withVerifiedCard } from './chat.mjs';
import { sessionIdentity } from './session.mjs';
import { readRuntime } from './runtime.mjs';
import { detectRiskState, classifyMessage, PAGE_RISK_EXPR } from './safety.mjs';
import { inspectConversationHistory, inspectSavedImage } from './reply-history.mjs';
import { stageResumeFile } from './resume-image.mjs';
import { failure, record } from './diagnostics.mjs';
import { ItemError, ItemReceiptError } from './task-exceptions.mjs';

export class FollowupError extends Error {}
export class FollowupSkip extends FollowupError {}
const stop = message => { throw new FollowupError(message); };
const skip = message => { throw new FollowupSkip(message); };
export { conversation };
export const imageMessage = value => /^\[(图片|图片消息)\]$/.test(value || '');

export function sameThread(a, b) {
  return a.bossId === b.bossId && a.jobId === b.jobId && a.uid === b.uid &&
    a.bossName === b.bossName && a.company === b.company && a.bossTitle === b.bossTitle;
}

export function expectLatest(items, expected, { neverRepliedOnly = false, initiator = 'any' } = {}) {
  const hits = items.filter(it => it.bossId === expected.bossId || it.jobId === expected.jobId);
  const item = hits[0];
  if (hits.length !== 1 || !sameThread(item, expected) || item.reason || item.mid !== expected.mid ||
      item.direction !== expected.direction || item.time !== expected.time || item.lastMsg !== expected.lastMsg) {
    skip('会话已变化或对方已回复，未继续发送');
  }
  if (neverRepliedOnly && (item.direction !== 'outgoing' || item.replyHistory !== 'never')) {
    skip('HR 曾回复或无法核实完整聊天记录，已跳过');
  }
  if (initiator !== 'any' && item.initiator !== initiator) {
    skip('会话发起人不符合筛选条件或无法核实，已跳过');
  }
  return item;
}

function checkRisk(state) {
  const risk = detectRiskState(state || {});
  if (risk.risk) record('platform.stop','warn',{code:risk.type,reason:risk.reason});
  if (risk.risk) stop(risk.reason);
}
async function checkPage(cdp) {
  const state = await evalJs(cdp, PAGE_RISK_EXPR, { timeoutMs: 3500 });
  checkRisk(state);
  if (!state?.href?.startsWith('https://www.zhipin.com/')) stop('BOSS 页面已变化');
}

// Only the initial read may wait through a navigation. Never retry a list
// request, completed page, risk signal or any step of a send.
export async function waitForInboxReady(probe, { cancelled = () => false, wait = sleep, now = Date.now, onProgress } = {}) {
  const start = now();
  for (let attempt = 1; ; attempt++) {
    if (cancelled()) stop('已取消同步，未发送消息');
    let state;
    try { state = await probe(); }
    catch (err) {
      if (!/execution context was destroyed|cannot find context with specified id|cannot find default execution context/i.test(err.message)) throw err;
    }
    checkRisk(state);
    if (state?.href && state.href !== 'about:blank') {
      if (state.href.startsWith('chrome-error://')) stop('专用浏览器未能打开 BOSS，请检查网络后重新同步');
      if (!state.href.startsWith('https://www.zhipin.com/')) stop('BOSS 页面已变化，请切回专用浏览器中的 BOSS 页面后重新同步');
      if (['interactive','complete'].includes(state.readyState)) {
        if (attempt > 1) record('inbox.ready','ok',{step:attempt,elapsedMs:now()-start});
        onProgress?.({waitingForPage:false});
        return;
      }
    }
    if (attempt === 1) record('inbox.ready','start',{reason:'等待专用浏览器完成页面加载'});
    const elapsed = now()-start;
    if (attempt >= 64 || elapsed >= 60000) stop('等待 BOSS 页面加载超时，请检查专用浏览器和网络后重新同步');
    onProgress?.({waitingForPage:true,waitSeconds:Math.floor(elapsed/1000)});
    await wait(Math.min(attempt <= 5 ? 400 : 1000,60000-elapsed));
  }
}

async function fetchInboxList(cdp,page,workbench,cancelled) {
  await checkPage(cdp);
  if (cancelled()) stop('已取消同步，未发送消息');
  const started = Date.now();
  if (workbench) record('workbench.list','start',{page});
  try {
    const result = await evalJs(cdp,inboxPageExpression(page,{workbench}),{timeoutMs:workbench ? 30000 : 10000});
    if (workbench && result?.timeout) stop('读取会话列表超时');
    if (result?.code !== 0) record('inbox.response','warn',{page,code:result?.code,reason:result?.error});
    if (result?.code !== 0 || !Array.isArray(result.list)) stop('无法读取 BOSS 会话，请检查登录状态和页面提示');
    if (workbench) record('workbench.list','ok',{page,count:result.list.length,elapsedMs:Date.now()-started});
    return result;
  } catch (err) {
    if (!workbench) throw err;
    if (cancelled()) stop('已取消同步，未发送消息');
    const cause = /timeout|超时/i.test(err.message)
      ? new FollowupError('读取第 '+page+' 页会话列表超时，请检查专用浏览器和网络后重新同步',{cause:err}) : err;
    failure('workbench.list',cause,{page,elapsedMs:Date.now()-started});
    throw cause;
  }
}

// A single slow conversation may be skipped only for a read-only import.
// Never soften the checks used to select a recipient or confirm a send.
async function readImportHistory(cdp,query,{page,index,verify,cancelled}) {
  const start = Date.now();
  let history;
  try {
    try { history = await evalJs(cdp,query,{timeoutMs:10000}); }
    catch (err) {
      if (err.message !== 'CDP timeout: Runtime.evaluate') throw err;
      history = {readError:'timeout'};
    }
    if (history?.replyHistory === 'blocked') stop('BOSS 暂时无法读取聊天历史，已停止核对，请检查登录状态或页面提示');
    if (history?.readError && !cancelled()) {
      const reason = history.readError === 'timeout' ? '读取聊天历史超时' : '读取聊天历史时网络异常';
      record('workbench.history','warn',{page,index,elapsedMs:Date.now()-start,code:history.readError,
        reason:'第 '+page+' 页第 '+index+' 段会话'+reason+'，已跳过，下次同步会重新核对'});
      await checkPage(cdp);
      await verify?.();
    }
    return history;
  } catch (err) {
    if (!cancelled()) failure('workbench.history',err,{page,index,elapsedMs:Date.now()-start});
    throw err;
  }
}

export async function readInboxPage(cdp, { historyFor = false, initiatorFor = false, imageReceipt = null, resolveCards = false,
  page = 1, recent = false, progress = () => {}, cancelled = () => false, knownJobs, verify } = {}) {
  const result = await fetchInboxList(cdp,page,!!knownJobs,cancelled);
  const items = [];
  for (const [offset,raw] of (recent ? result.list.slice(0, 50) : result.list).entries()) {
    if (cancelled()) stop('已取消同步，未发送消息');
    let item = conversation(raw);
    if (!item) continue;
    item.sourcePage = page;
    // Only the workbench asks for job metadata. Existing local jobs need no
    // history request, even when the latest message or the HR has changed.
    if (knownJobs?.has(item.jobId)) {
      items.push(item);
      await progress(items.length,items);
      continue;
    }
    if (imageReceipt && item.bossId === imageReceipt.bossId && item.mid === imageReceipt.mid &&
        item.direction === 'outgoing' && !item.reason && imageMessage(item.lastMsg)) {
      const target = {bossId:item.bossId,uid:item.uid,mid:item.mid,time:item.time,
        self:raw.lastMessageInfo.fromId,source:raw.friendSource,securityId:raw.securityId};
      const query = '(' + inspectSavedImage.toString() + ')(' + JSON.stringify(target) + ')';
      const saved = await evalJs(cdp,query,{timeoutMs:10000});
      record('image.history',saved === 'saved' ? 'ok' : 'warn',{mid:item.mid,history:saved});
      if (saved === 'blocked') stop('无法读取 BOSS 图片消息历史，已停止核对');
      item.imageSaved = saved === 'saved';
    }
    const checkInitiator = initiatorFor === true || initiatorFor === item.bossId;
    const checkCard = resolveCards && item.checkCard === true;
    const checkReplies = (historyFor === true || historyFor === item.bossId) && item.direction === 'outgoing' && !item.reason;
    if (item.direction === 'incoming') item.replyHistory = 'replied';
    if (checkInitiator) item.initiator = 'unknown';
    if (checkCard || checkReplies || (checkInitiator && item.direction !== 'unknown' && raw.encryptBossId &&
        raw.encryptJobId && !raw.filtered && !raw.isFiltered && raw.itemType === 0 && raw.chatStatus === 0)) {
      const { bossId, jobId, uid, mid, time } = item;
      const direction = checkCard ? 'incoming' : item.direction;
      const target = { bossId, jobId, uid, mid, time, direction, checkInitiator, checkCard, forWorkbench:!!knownJobs,
        self:direction === 'incoming' ? raw.lastMessageInfo.toId : raw.lastMessageInfo.fromId,
        source:raw.friendSource, securityId:raw.securityId };
      const query = '(' + inspectConversationHistory.toString() + ')(' + JSON.stringify(target) + ')';
      const history = knownJobs ? await readImportHistory(cdp,query,{page,index:offset+1,verify,cancelled}) :
        await evalJs(cdp, query, { timeoutMs:10000 });
      if (knownJobs && history?.readError) item.readError = history.readError;
      if (history?.replyHistory === 'blocked') stop('BOSS 暂时无法读取聊天历史，已停止核对，请检查登录状态或页面提示');
      if (checkCard) {
        item = withVerifiedCard(item,history);
        record('inbox.card','info',{mid,result:history?.card || 'unknown',direction:item.direction});
      }
      if (direction === 'outgoing') item.replyHistory = history?.replyHistory || 'unknown';
      if (checkInitiator) item.initiator = history?.initiator || 'unknown';
      if (knownJobs && history?.position) {
        const position = history.position;
        item.position = { ...position, title:position.title || raw.jobName,
          city:position.city || raw.jobCityName || raw.cityName,
          salary:position.salary || raw.salaryDesc || raw.jobSalary };
      }
    }
    items.push(item);
    await progress(items.length,items);
  }
  return { items, more:result.more };
}

// A short page is not an end marker. In the current client the final request
// succeeds with an empty list. Freeze the list before any send can reorder it.
export async function collectInboxPages(readPage, { all = true, onProgress = () => {}, onCheckpoint } = {}) {
  const items = [], seen = new Map();
  let pages = 0, duplicates = 0, checkpointed = false;
  for (let page = 1; ; page++) {
    const size = items.length;
    let partial, consumed = 0, changed = false;
    const merge = rows => {
      for (; consumed < rows.length; consumed++) {
        const item = rows[consumed];
        const prior = item.bossId && seen.get(item.bossId);
        if (prior) {
          duplicates++;
          if (!sameThread(prior,item) || prior.mid !== item.mid || prior.time !== item.time ||
              prior.lastMsg !== item.lastMsg || prior.direction !== item.direction || item.reason) {
            prior.reason = '同步时会话发生变化或身份不唯一';
            if (prior.position) changed = true;
            delete prior.position;
          }
          continue;
        }
        if (item.bossId) seen.set(item.bossId,item);
        if (item.position) changed = true;
        items.push(item);
      }
    };
    const flush = async rows => {
      if (!rows || rows.length === consumed) return;
      merge(rows);
      // Existing jobs need neither a new storage write nor an extra cookie
      // probe every ten rows. Session checks at page boundaries still run.
      if (!changed) return;
      await onCheckpoint({items,pages:page,duplicates});
      checkpointed = true;
      changed = false;
    };
    let batch;
    try {
      batch = await readPage(page, (count,rows) => {
        onProgress({page,count:size+count,duplicates});
        if (!onCheckpoint) return;
        partial = rows;
        if ((!checkpointed && rows?.at(-1)?.position) || count % 10 === 0) return flush(rows);
      });
    } catch (err) {
      // Preserve the verified prefix of a cancelled or interrupted page.
      // A failed identity check never gets a second chance to publish a batch.
      if (onCheckpoint) await flush(partial);
      throw err;
    }
    if (!batch.items.length) {
      if (batch.more === true) stop('BOSS 返回了空白中间页，请稍后重新同步');
      break;
    }
    if (onCheckpoint) await flush(batch.items);
    else merge(batch.items);
    if (items.length === size) stop('BOSS 重复返回同一页，未能完整同步会话，请稍后再试');
    pages = page;
    onProgress({page,count:items.length,duplicates});
    if (!all || batch.more === false) break;
  }
  return {items,pages,duplicates};
}

// The original page is only a hint. New messages can push a contact across
// a boundary. Never open a different row just because its position matches.
export async function locateInboxPage(expected, readPage) {
  const hint = expected.sourcePage || 1;
  const visited = new Set();
  const seen = new Set();
  for (let page = hint; ; ) {
    visited.add(page);
    const {items,more} = await readPage(page);
    if (items.some(e => e.bossId === expected.bossId || e.jobId === expected.jobId)) return items;
    if (items.length) {
      const key = JSON.stringify(items.map(e => [e.bossId,e.mid]));
      if (seen.has(key)) stop('会话分页重复，无法核实收件人');
      seen.add(key);
    }
    if (page === hint && hint > 1) { page = 1; continue; }
    if (!items.length || more === false) return [];
    page++;
    while (visited.has(page)) page++;
  }
}

const currentList = (cdp, expected, options) => locateInboxPage(expected,
  page => readInboxPage(cdp,{...options,page}));

async function usingProfile(env, task, syncOptions) {
  const port = readRuntime(env)?.port;
  const identity = port && await sessionIdentity(env, port);
  if (!identity) stop('请先在专用浏览器登录 BOSS');
  const cdp = new CDP();
  let changed = false;
  async function verify() {
    if (changed || readRuntime(env)?.port !== port || await sessionIdentity(env, port) !== identity) {
      changed = true;
      stop('登录账号已变化，请重新同步会话');
    }
  }
  try {
    const connect = async () => {
      const pages = (await listTargets(port)).filter(t => t.type === 'page');
      const target = pages.find(t => t.url.startsWith('https://www.zhipin.com/') &&
        !t.url.startsWith('https://www.zhipin.com/web/user/'));
      if (!target) {
        if (pages.some(t => t.url.startsWith('https://www.zhipin.com/web/user/'))) stop('请先在专用浏览器登录 BOSS');
        if (syncOptions && (!pages.length || pages.some(t => t.url === 'about:blank'))) return false;
        stop('请先打开已登录的 BOSS 网页');
      }
      await cdp.open(target.webSocketDebuggerUrl, { timeoutMs: 4000 });
      return true;
    };
    if (syncOptions) {
      let connected = false;
      await waitForInboxReady(async () => {
        connected ||= await connect();
        if (!connected) return null;
        return evalJs(cdp, '({...'+PAGE_RISK_EXPR+',readyState:document.readyState})', {timeoutMs:3500});
      },syncOptions);
      await verify();
    } else await connect();
    return await task({ cdp, port, identity, verify });
  } finally { cdp.close(); }
}

export function readFollowupInbox(env, { checkHistory = false, checkInitiator = false, all = false, resolveCards = false,
  onProgress, cancelled = () => false, knownJobs, onCheckpoint } = {}) {
  return usingProfile(env, async ({ cdp, identity, verify }) => {
    const result = await collectInboxPages(async (page,progress) => {
      if (cancelled()) stop('已取消同步，未发送消息');
      if (page > 1) { await verify(); await sleep(250); }
      const batch = await readInboxPage(cdp, { page, progress, cancelled, recent:!all, resolveCards, knownJobs, verify,
        historyFor:checkHistory === true, initiatorFor:checkInitiator === true });
      record('inbox.page','ok',{page,count:batch.items.length});
      return batch;
    },{all,onProgress,onCheckpoint:knownJobs && onCheckpoint && (async batch => {
      await verify();
      onCheckpoint({identity,...batch});
    })});
    await verify();
    return { identity, ...result };
  },{cancelled,onProgress});
}

// Runs in a dedicated BOSS tab. The name is only a lookup hint. Before any
// send, the active header AND exact last message id must match the API.
function inChat(target, phase, parts, text, picture, first) {
  const visible = el => el?.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 &&
    getComputedStyle(el).visibility !== 'hidden' && !el.closest('[aria-hidden="true"],.v-leave-active');
  const value = node => (node?.innerText || '').trim();
  const clean = s => s.normalize('NFKC').replace(/\s/g, '');
  const one = (root, sel) => {
    const elements = [...root.querySelectorAll(sel)].filter(visible);
    return elements.length === 1 ? elements[0] : null;
  };
  const dialogs = () => [...document.querySelectorAll('.dialog-wrap,[role="dialog"]')].filter(visible);
  const onPage = () => location.origin === 'https://www.zhipin.com' && location.pathname === '/web/geek/chat' &&
    !document.querySelector('.header-login-btn') && (!dialogs().length || phase === 'image-confirm');
  if (!onPage()) return { status: 'blocked' };
  const headerCompany = first?.companyFromHeader === true && !!target.company;
  const matching = () => [...document.querySelectorAll('.user-list .friend-content')].filter(el => {
    const source = el.parentElement?.__vue__?.source;
    if (first && !source) return false;
    if (source && (source.encryptBossId !== target.bossId ||
        (target.jobId && source.encryptJobId !== target.jobId) || (target.uid && source.uid !== target.uid))) return false;
    const fields = el.querySelector('.name-box')?.children;
    if (headerCompany) return visible(el) && fields?.length === 2 && !value(fields[1]) &&
      value(fields[0]) === target.bossName && source.name === target.bossName &&
      source.title === target.bossTitle && source.brandName === '' && !source.company;
    return visible(el) && value(fields?.[0]) === target.bossName && value(fields?.[1]) === target.company &&
      value(fields?.[3]) === target.bossTitle;
  });
  const matches = matching();
  if (phase === 'locate') {
    if (matches.length) return {status:matches.length === 1 ? 'ready' : 'ambiguous'};
    const list = one(document,'.user-list-content');
    const data = list?.__vue__?.dataSources;
    const height = list?.querySelector('.friend-content-warp')?.offsetHeight;
    if (!Array.isArray(data) || !height) return {status:'missing'};
    const index = data.findIndex(row => row.encryptBossId === target.bossId);
    // BOSS renders only a window of rows. Use its scroll handler to fetch the
    // next page or render the target. The index is never used to click a row.
    list.scrollTop = index < 0 ? list.scrollHeight : Math.max(0,index * height - height);
    list.dispatchEvent(new Event('scroll'));
    return {status:'scrolling', count:data.length, found:index >= 0};
  }
  if (matches.length > 1) return { status: 'ambiguous' };
  if (!matches.length && (!first || phase === 'open')) return { status:'missing' };
  const friend = matches[0];
  if (headerCompany && !friend) return {status:'missing'};
  // The inbox may escape punctuation that the sidebar and bubble render
  // literally. Compare one display layer only. API snapshots stay byte-exact.
  const matchesPrevious = displayed => displayed === target.lastMsg ||
    (!!target.verifiedText && displayed === target.verifiedText) ||
    (!!displayed && displayed === target.lastMsg.replace(/&(?:middot|amp);/g, s => s === '&middot;' ? '·' : '&'));
  if (phase === 'open') {
    if (!matchesPrevious(value(friend.querySelector('.last-msg-text'))) ||
        friend.querySelector('.notice-badge')?.innerText.trim()) return { status: 'changed' };
    friend.click();
    return { status: 'opened' };
  }
  const root = one(document, '.chat-conversation');
  if (!root) return { status: 'missing' };
  const current = () => {
    const info = root.querySelector('.base-info');
    const header = info?.children;
    // Compact headers omit the company. In that layout the unique selected
    // sidebar row still has all three fields, and the message id must match.
    const full = value(header?.[1]) === target.company && value(header?.[3]) === target.bossTitle;
    const compact = header?.length === 2 && header[0].classList?.contains('name-content') &&
      header[1].classList?.contains('base-title') && value(header[1]) === target.bossTitle;
    const position = root.querySelector('.position-name');
    const title = value(position);
    // innerText collapses adjacent spaces. Accept that rendering only if the
    // original DOM text still matches the complete saved job title.
    const titleMatches = !target.title || title === target.title ||
      (position?.textContent?.trim() === target.title && title === target.title.replace(/[ \t\r\n\f]+/g, ' '));
    const record = root.querySelector('.chat-record')?.__vue__;
    const bossId = record?.boss?.encryptBossId;
    // A redirected first contact has no old message ID to authenticate it.
    // Bind both encrypted IDs to the active chat, even when no sidebar row
    // exists yet. Never use the first visible row or a name alone.
    if (first) {
      const boss = record?.boss;
      if (record?.loading !== false || !record.isToTop || bossId !== target.bossId ||
          boss.encryptJobId !== target.jobId || boss.uid !== target.uid ||
          boss.name !== target.bossName ||
          (headerCompany ? (!full || header?.length !== 4 || boss.brandName !== '' || boss.company) :
            boss.brandName !== target.company) ||
          boss.title !== target.bossTitle || boss.unreadCount || !connected()) return false;
    }
    const selected = [...document.querySelectorAll('.user-list .friend-content.selected')].filter(visible);
    return onPage() && root.isConnected && one(document, '.chat-conversation') === root &&
      (!bossId || bossId === target.bossId) &&
      (friend ? selected.length === 1 && selected[0] === friend && matching()[0] === friend :
        first && !selected.length && !matching().length) &&
      value(header?.[0]) === target.bossName && (full || compact) && titleMatches;
  };
  // BOSS sometimes appends its own comparison card after a greeting. It is
  // marked item-friend but is not a chat message in the inbox. Keep all other
  // cards, including resume requests and interview invitations, in the log.
  const rows = () => [...root.querySelectorAll('.im-list .message-item')].filter(row =>
    !(row.classList.contains('item-friend') && !row.querySelector('.text-content') &&
      value(row.querySelector('.articles-center .message-card-top-title')) === '你与该职位竞争者PK情况'));
  const body = row => value(row?.querySelector('.text-content'));
  const own = row => row?.classList.contains('item-myself');
  const photo = row => !body(row) && row?.querySelector(
    ':scope .image-content img,:scope .image-message img,:scope .img-content img,:scope .item-image .message-image-content img.message-image');
  const connected = () => window.ChatWebsocket?.client?.isConnected?.() === true;
  const prefixMatches = log => log.length === first.previous.length &&
    log.every((row,i) => own(row) && row.dataset.mid === first.previous[i].mid &&
      body(row) === first.previous[i].text);
  const firstTag = n => n ? first.token + ':' + n : undefined;
  const baseline = () => {
    const log = rows();
    if (first) return current() && prefixMatches(log) &&
      root.dataset.bossFirstChat === firstTag(first.previous.length);
    const last = log.at(-1);
    const matchesBody = target.verifiedText ? body(last) === target.verifiedText :
      target.lastIsImage ? own(last) && photo(last) : matchesPrevious(body(last));
    return current() && last?.dataset.mid === target.mid && matchesBody &&
      (target.direction === 'outgoing' ? own(last) : last.classList.contains('item-friend')) &&
      !log.some(row => own(row) && parts.some(part => clean(body(row)) === clean(part)));
  };
  if (phase === 'receipt' || phase === 'image-receipt') {
    if (phase === 'image-receipt' && root.dataset.bossFollowup === 'image-rejected') return { status:'rejected' };
    const log = rows(), last = log.at(-1);
    const indicator = last?.querySelector('.message-status');
    const label = value(indicator);
    const content = phase === 'image-receipt' ? photo(last) : body(last) === text;
    if (first) {
      if (!current() || root.dataset.bossFirstChat !== firstTag(first.previous.length + 1)) return {status:'changed'};
      const input = one(root,'.chat-editor #chat-input[contenteditable="true"]');
      if (!input || input.textContent || input.querySelector('img,video,a')) return {status:'draft'};
      if (indicator?.classList?.contains('status-error')) return {status:'error'};
      if (prefixMatches(log)) return {status:'waiting'};
      if (!prefixMatches(log.slice(0,-1)) || !own(last) || !content) return {status:'changed'};
      if (!last.dataset.mid || !/^(已发送|已送达|送达|已读)$/.test(label)) return {status:'waiting'};
      return {status:'confirmed',mid:last.dataset.mid};
    }
    if (phase === 'image-receipt' && own(last) && content && last.dataset.mid !== target.mid) {
      if (indicator?.classList?.contains('status-error')) return {status:'error'};
      if (indicator?.classList?.contains('status-loading')) return {status:'loading'};
    }
    if (!current() || !own(last) || !content || !last?.dataset.mid || last.dataset.mid === target.mid ||
        log.at(-2)?.dataset.mid !== target.mid || !/^(已发送|已送达|送达|已读)$/.test(label)) return { status: 'waiting' };
    return { status: 'confirmed', mid: last.dataset.mid };
  }
  if (!current()) return { status: 'missing' };
  if (!baseline()) return { status: 'changed' };
  const editor = one(root, '.chat-editor #chat-input[contenteditable="true"]');
  const send = () => one(root, '.chat-editor button.btn-send');
  if (!editor || editor.querySelector('img,video,a') || !send() || value(send()) !== '发送') return { status: 'draft' };
  if (phase === 'receipt-baseline') {
    // The original message is still last in this exact chat. An empty
    // composer and our own attempt marker rule out a switched chat or draft.
    const attempted = picture ? ['image-attempted','image-confirmed'] : ['attempted'];
    return {status:!first && !editor.textContent && connected() &&
      attempted.includes(root.dataset.bossFollowup) ? 'unchanged' : 'changed'};
  }
  if (phase === 'image-check' || phase === 'image-choose' || phase === 'image-arm') {
    if (editor.textContent || root.dataset.bossFollowup) return { status:'draft' };
    // Never touch the online-resume, PDF or avatar upload controls.
    const fields = root.querySelectorAll('.chat-editor .chat-controls .btn-sendimg input[type="file"]');
    const field = fields[0];
    if (fields.length !== 1 || field.disabled || !visible(field.closest('.btn-sendimg')) ||
        field.closest('.disabled,.disable,.unable,[aria-disabled="true"]') || field.files?.length ||
        !['image/png','image/jpeg'].includes(picture?.type) ||
        !field.accept.split(',').some(t => [picture.type,'image/*'].includes(t.trim()))) return { status:'disabled' };
    if (phase === 'image-check') return { status:'enabled' };
    if (!connected()) return { status:'offline' };
    if (!picture.picker) return { status:'blocked' };
    if (phase === 'image-choose') {
      // The real toolbar runs BOSS's eligibility checks before requesting a
      // file. Never substitute a change event if that request does not arrive.
      if (field.dataset.bossPicker) return { status:'blocked' };
      field.dataset.bossPicker = picture.picker;
      field.closest('.btn-sendimg').click();
      return { status:'opening' };
    }
    if (field.dataset.bossPicker !== picture.picker) return { status:'blocked' };
    // DOM.setFileInputFiles will dispatch the browser's native change. Check
    // again in that same event so switching threads cannot redirect an upload.
    root.dataset.bossFollowup = 'image-armed';
    field.addEventListener('change', event => {
      const file = field.files?.[0];
      if (!event.isTrusted || field.files?.length !== 1 || file.type !== picture.type || file.size !== picture.size ||
          field.dataset.bossPicker !== picture.picker || root.dataset.bossFollowup !== 'image-armed' ||
          !root.contains(field) || !editor.isConnected || editor.textContent || editor.querySelector('img,video,a') ||
          !baseline() || !connected()) {
        event.stopImmediatePropagation();
        root.dataset.bossFollowup = 'image-rejected';
        return;
      }
      root.dataset.bossFollowup = 'image-attempted';
    },{capture:true,once:true});
    return { status:'armed' };
  }
  if (phase === 'image-confirm') {
    // Some clients send immediately. A preview can only be confirmed when
    // its local bytes match the exact image approved in the dashboard.
    const modal = one(document,'.dialog-wrap,[role="dialog"]');
    const img = modal && one(modal,'img');
    const button = modal && one(modal,'button.btn-sure,button.btn-primary,button[type="submit"]');
    const ready = () => root.dataset.bossFollowup === 'image-attempted' && !editor.textContent && connected() && baseline() &&
      modal && one(document,'.dialog-wrap,[role="dialog"]') === modal && /发送图片|图片预览/.test(value(modal)) &&
      img && one(modal,'img') === img && button && modal.contains(button) && visible(button) &&
      !button.disabled && button.getAttribute('aria-disabled') !== 'true' && value(button) === '发送';
    if (!ready() || !/^(blob:https:\/\/www\.zhipin\.com\/|data:image\/(png|jpeg);base64,)/.test(img.src)) return { status:'waiting' };
    const src = img.src;
    return (async () => {
      const bytes = await (await fetch(src)).arrayBuffer();
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
      const id = Array.from(hash,b => b.toString(16).padStart(2,'0')).join('');
      if (id !== picture.id || !ready() || img.src !== src) return { status:'blocked' };
      root.dataset.bossFollowup = 'image-confirmed';
      button.click();
      return { status:'clicked' };
    })();
  }
  if (phase === 'inspect' || phase === 'stage') {
    const continuing = first?.previous.length && root.dataset.bossFollowup === 'attempted';
    if (editor.textContent || (root.dataset.bossFollowup && !continuing)) return { status: 'draft' };
    const hr = rows().filter(row => row.classList.contains('item-friend') && body(row)).at(-1);
    if (phase === 'inspect') return { status: 'ready', latestHR: body(hr) };
    editor.focus();
    if (!baseline() || editor.textContent) return { status: 'changed' };
    root.dataset.bossFollowup = 'staged';
    editor.textContent = text;
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return { status: 'staged' };
  }
  if (root.dataset.bossFollowup !== 'staged' || editor.textContent !== text) return { status: 'changed' };
  if (phase === 'update') {
    // This editor updates Send on keyup, after processing the input event.
    editor.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: '。', code: 'Period' }));
    return { status: 'updated' };
  }
  if (phase === 'clear') {
    editor.textContent = '';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    editor.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Backspace', code: 'Backspace' }));
    delete root.dataset.bossFollowup;
    return { status: 'cleared' };
  }
  const btn = send();
  if (!btn || btn.disabled || btn.classList.contains('disabled') || btn.classList.contains('disable') ||
      btn.getAttribute('aria-disabled') === 'true') return { status: 'disabled' };
  if (phase === 'check') return { status: 'enabled' };
  if (phase !== 'send') return { status: 'blocked' };
  if (first) root.dataset.bossFirstChat = firstTag(first.previous.length + 1);
  root.dataset.bossFollowup = 'attempted';
  btn.click();
  return { status: 'clicked' };
}

export function chatExpression(item, phase, parts = [], text = '', picture, first) {
  const { bossId, jobId, uid, bossName, company, bossTitle, title, mid, direction, lastMsg, verifiedText } = item;
  const target = { bossId, jobId, uid, bossName, company, bossTitle, title, mid, direction, lastMsg, verifiedText,
    lastIsImage:!verifiedText && imageMessage(lastMsg) };
  return '(' + inChat.toString() + ')(...' + JSON.stringify([target, phase, parts, text, picture, first]) + ')';
}

// The inbox and editor can be ready while the chat transport is still
// connecting. BOSS may render an outgoing image even with no live socket.
const chatConnected = tab => evalJs(tab,
  'window.ChatWebsocket?.client?.isConnected?.() === true', {timeoutMs:2000});

export async function waitForImageConnection(tab, wait = sleep) {
  let streak = 0;
  for (let i = 0; i < 60; i++) {
    streak = await chatConnected(tab) ? streak + 1 : 0;
    if (streak >= 11) { record('image.connection','ok',{connected:true}); return; }
    await wait(150);
  }
  record('image.connection','warn',{connected:false});
  stop('BOSS 聊天连接尚未稳定，未选择图片，请在专用浏览器检查连接');
}

// Passive telemetry for the temporary chat tab only. Don't retain URLs, frames,
// request bodies or response bodies. A 200 here is never a delivery receipt.
export async function observeImageTransport(tab) {
  const uploads = new Set(), sockets = new Set();
  const off = [];
  const listen = (event,fn) => off.push(tab.on('Network.'+event,AsyncResource.bind(fn)));
  const clear = () => { for (const remove of off) remove(); };
  try {
    listen('webSocketCreated',({requestId,url}) => {
      if (new URL(url).hostname === 'ws.zhipin.com') sockets.add(requestId);
    });
    listen('webSocketHandshakeResponseReceived',({requestId,response}) => {
      if (sockets.has(requestId)) record('chat.socket','ok',{transport:'open',statusCode:response.status});
    });
    listen('webSocketClosed',({requestId}) => {
      if (sockets.delete(requestId)) record('chat.socket','info',{transport:'closed',connected:false});
    });
    listen('requestWillBeSent',({requestId,request}) => {
      if (request.method === 'POST' && /upload/i.test(new URL(request.url).pathname)) {
        uploads.add(requestId);
        record('image.upload','start');
      }
    });
    listen('responseReceived',({requestId,response}) => {
      if (uploads.delete(requestId)) record('image.upload',response.status >= 200 && response.status < 300 ? 'ok' : 'warn',
        {statusCode:response.status});
    });
    listen('loadingFailed',({requestId,errorText}) => {
      if (uploads.delete(requestId)) record('image.upload','warn',{reason:errorText});
    });
    await tab.send('Network.enable',{maxPostDataSize:0},{timeoutMs:2000});
    return clear;
  } catch (err) {
    clear();
    failure('diagnostics.network',err,{warning:true});
    return () => {};
  }
}

// Intercept the native file dialog in this temporary tab only. A matching
// browser event, not a visible upload icon, authorizes this particular field.
export async function openImagePicker(tab, expected, type, wait = sleep) {
  const picker = randomUUID();
  const requests = [];
  const send = (method, params = {}) => tab.send(method, params, {timeoutMs:4500});
  await send('Page.enable');
  await send('Page.setInterceptFileChooserDialog',{enabled:true});
  const off = tab.on('Page.fileChooserOpened', event => requests.push(event));
  try {
    const result = await send('Runtime.evaluate', {
      expression:chatExpression(expected,'image-choose',[],'',{type,picker}), userGesture:true, returnByValue:true,
    });
    if (result.exceptionDetails || result.result?.value?.status !== 'opening') {
      stop('会话或聊天连接已变化，未打开图片选择器');
    }
    for (let i = 0; i < 40 && !requests.length; i++) await wait(125);
    await checkPage(tab);
    const event = requests[0];
    if (requests.length !== 1 || event.mode !== 'selectSingle' || !event.backendNodeId) {
      stop('BOSS 未允许选择单张图片，请检查平台提示，未发送图片');
    }
    const {node} = await send('DOM.describeNode', {backendNodeId:event.backendNodeId});
    const attrs = node?.attributes || [];
    const index = attrs.findIndex((name,i) => i % 2 === 0 && name === 'data-boss-picker');
    if (node?.nodeName !== 'INPUT' || index < 0 || attrs[index+1] !== picker || requests.length !== 1) {
      stop('图片选择器与当前会话不一致，未发送图片');
    }
    return {picker,backendNodeId:event.backendNodeId};
  } finally {
    off();
    await send('Page.setInterceptFileChooserDialog',{enabled:false}).catch(()=>{});
  }
}

export async function locateChatRow(run, check, wait = sleep) {
  let previous = -1, stalled = 0;
  for (;;) {
    const result = await run('locate');
    if (result?.status === 'ready') return;
    if (result?.status === 'blocked') stop('聊天页面有弹窗或需要验证，已停止');
    if (result?.status !== 'scrolling') skip('无法唯一定位当前会话，未发送');
    if (previous !== result.count) {
      previous = result.count;
      stalled = 0;
      await check();
    } else if (++stalled >= 18) {
      await check();
      throw new ItemError('聊天侧栏未能加载目标会话，未发送');
    }
    await wait(result.found ? 120 : 350);
  }
}

export async function verifyChat(tab, expected, parts) {
  const run = phase => evalJs(tab, chatExpression(expected, phase, parts), { timeoutMs: 4500 });
  for (let i = 0; i < 30; i++) {
    await sleep(400);
    const ready = await evalJs(tab, 'document.readyState === "complete" && !!document.querySelector(".user-list .friend-content")')
      .catch(() => false);
    if (ready) break;
  }
  await checkPage(tab);
  await locateChatRow(run, () => checkPage(tab));
  const opened = await run('open');
  if (opened?.status === 'blocked') stop('聊天页面有弹窗或需要验证，已停止');
  if (opened?.status !== 'opened') skip('无法唯一定位当前会话，或列表已变化');
  for (let i = 0; i < 12; i++) {
    await sleep(350);
    const result = await run('inspect');
    if (result?.status === 'ready') {
      if (classifyMessage(result.latestHR).category !== 'routine') skip('最近的 HR 消息需要人工处理');
      return;
    }
    if (result?.status === 'draft') skip('存在草稿或无法确认发送按钮');
    if (result?.status === 'blocked') stop('聊天页面异常，请核实');
  }
  skip('会话记录已变化、文案已发过或无法核实原消息');
}

// The caller owns the counts and permanent attempt marker. Reservation happens
// immediately before the only operation capable of clicking Send.
export function deliverFollowup({ env, identity, expected, parts, text, image, reserve, verifyImage,
  neverRepliedOnly = false, initiator = 'any' }) {
  return usingProfile(env, async ({ cdp, port, identity: current, verify }) => {
    if (identity !== current) stop('登录账号已变化，请重新同步会话');
    const latest = expectLatest(await currentList(cdp,expected), expected);
    expected = { ...expected, sourcePage:latest.sourcePage };
    const tab = new CDP();
    const verifyHistory = async () => {
      const items = await currentList(tab, expected, { historyFor:neverRepliedOnly && expected.bossId,
        initiatorFor:initiator !== 'any' && expected.bossId });
      expectLatest(items, expected, { neverRepliedOnly, initiator });
    };
    let targetId, clearDraft, picker, stagedFile, stopObserving;
    try {
      // Keep the native picker and the page's upload callbacks in an active tab.
      ({ targetId } = await cdp.send('Target.createTarget', { url: CHAT_URL, background: !image }, { timeoutMs: 5000 }));
      const target = (await listTargets(port)).find(t => t.id === targetId);
      await tab.open(target.webSocketDebuggerUrl, { timeoutMs: 4000 });
      if (image) stopObserving = await observeImageTransport(tab);
      record('chat.verify','start',{previousMid:expected.mid});
      try { await verifyChat(tab, expected, parts); }
      catch (err) {
        if (err instanceof ItemError || err.message === 'CDP timeout: Runtime.evaluate') {
          await checkPage(tab);
          await verify();
          if (err instanceof ItemError) throw err;
          if ((await evalJs(tab,chatExpression(expected,'locate'),{timeoutMs:3500}))?.status === 'ready') {
            throw new ItemError('读取目标会话超时，未点击发送',{cause:err});
          }
        }
        throw err;
      }
      record('chat.verify');
      expectLatest(await currentList(tab,expected), expected);
      await verify();
      const run = (phase, picture) => evalJs(tab, chatExpression(expected, phase, parts, text, picture), { timeoutMs: 5500 });
      if (image) {
        if ((await run('image-check',{type:image.type}))?.status !== 'enabled') skip('会话变化或图片入口不可用，未发送图片');
        await waitForImageConnection(tab);
        verifyImage();
        record('image.picker','start');
        picker = await openImagePicker(tab,expected,image.type);
        record('image.picker','ok',{result:'native'});
      } else {
        if ((await run('stage'))?.status !== 'staged') skip('无法填入文案，未点击发送');
        clearDraft = () => run('clear');
        // Wait only for the existing draft. Never retry the actual send.
        let enabled = false;
        for (let i = 0; i < 4; i++) {
          await sleep(250);
          if ((await run('update'))?.status !== 'updated') break;
          await sleep(400);
          const state = (await run('check'))?.status;
          if (state === 'enabled') { enabled = true; break; }
          if (state !== 'disabled') break;
        }
        if (!enabled) {
          await checkPage(tab);
          await verify();
          const state = (await run('check'))?.status;
          if (state === 'blocked') stop('聊天页面有弹窗或需要验证，已停止');
          if (state === 'disabled') throw new ItemError('本会话发送按钮未启用，未点击发送');
          skip('会话变化或按钮不可用，未点击发送');
        }
      }
      await verifyHistory();
      await verify();
      if (image && !(await chatConnected(tab))) stop('BOSS 聊天连接中断，未发送图片');
      if (image) {
        stagedFile = stageResumeFile(env,image.id);
        const armed = await run('image-arm',{type:image.type,size:image.size,picker:picker.picker});
        if (armed?.status !== 'armed') skip('发送前会话或图片入口已变化，未发送图片');
        reserve();
        await tab.send('DOM.setFileInputFiles',{backendNodeId:picker.backendNodeId,files:[stagedFile.file]},{timeoutMs:6500});
        record('image.selected');
      } else {
        reserve();
        clearDraft = null;
        if ((await run('send'))?.status !== 'clicked') stop('未能核实发送动作，请检查原会话');
        record('followup.clicked');
      }
      let confirmedDialog = false, historyReads = 0, lastStatus, onlyWaiting = true;
      for (let i = 0; i < (image ? 60 : 9); i++) {
        await sleep(500);
        await checkPage(tab);
        const receipt = await run(image ? 'image-receipt' : 'receipt');
        if (receipt?.status !== 'waiting') onlyWaiting = false;
        // Sending moves a deep conversation to the top of the virtual list.
        // Reposition for the read-only receipt check. Never reopen or resend.
        if (receipt?.status === 'missing') await run('locate');
        if (lastStatus !== receipt?.status) {
          lastStatus = receipt?.status;
          record(image ? 'image.receipt' : 'chat.receipt',lastStatus === 'confirmed' ? 'ok' : 'info',
            {receipt:lastStatus,mid:receipt?.mid});
        }
        if (image && receipt?.status === 'rejected') stop('选图时聊天状态已变化，已拦截上传，请检查原会话');
        if (image && receipt?.status === 'error') stop('BOSS 显示图片发送异常，请检查原会话，禁止补发');
        if (image && receipt?.status === 'blocked' && !confirmedDialog) {
          await verifyHistory();
          await verify();
          verifyImage();
          const state = await run('image-confirm',{id:image.id});
          if (state?.status !== 'clicked') stop('无法确认图片预览，请检查原会话');
          confirmedDialog = true;
        }
        if (receipt?.status !== 'confirmed') continue;
        if (image && ++historyReads > 3) break;
        const proof = image ? {bossId:expected.bossId,mid:receipt.mid} : null;
        const matches = (await currentList(tab,{...expected,sourcePage:1},{imageReceipt:proof}))
          .filter(e => e.bossId === expected.bossId || e.jobId === expected.jobId);
        const last = matches[0];
        const mismatch = matches.length !== 1 ? '无法唯一定位会话' : !sameThread(last,expected) ? '会话身份不一致' :
          last.mid !== receipt.mid ? '聊天窗口与会话列表的消息编号不同' : last.direction !== 'outgoing' ? '消息方向不符' :
          last.reason || (image ? last.imageSaved !== true ? '图片尚未在服务器历史中确认' : '' :
            last.lastMsg !== text ? '会话列表文字与发送内容不同' : '');
        record(image ? 'image.inbox' : 'chat.inbox','info',{count:matches.length,mid:last?.mid,history:last?.imageSaved,
          receipt:receipt.mid,direction:last?.direction,result:mismatch ? 'mismatch' : 'matched',reason:mismatch || undefined});
        if (!mismatch) {
          await verify();
          return last;
        }
        if (last?.mid !== expected.mid && !(image && last?.mid === receipt.mid && last.imageSaved === false)) break;
        if (image) await sleep(1000);
      }
      record(image ? 'image.receipt' : 'chat.receipt','warn',{receipt:lastStatus,count:historyReads,reason:'未收到一致的消息回执'});
      if (onlyWaiting && lastStatus === 'waiting') {
        // Read only. No second click, upload or change of recipient. If the
        // browser and fresh server list disagree, keep the original hard stop.
        await checkPage(tab);
        const state = await run('receipt-baseline',image ? {type:image.type} : undefined);
        if (state?.status === 'unchanged') {
          await verifyHistory();
          await verify();
          await checkPage(tab);
          if ((await run('receipt-baseline',image ? {type:image.type} : undefined))?.status === 'unchanged') {
            throw new ItemReceiptError('原会话仍未显示新消息，结果待核实，禁止补发');
          }
        }
      }
      stop('未收到一致的消息回执，请在 BOSS 核实，禁止补发');
    } finally {
      stopObserving?.();
      if (clearDraft) await clearDraft().catch(() => {});
      tab.close();
      if (targetId) await cdp.send('Target.closeTarget', { targetId }, { timeoutMs: 2500 }).catch(() => {});
      stagedFile?.close();
    }
  });
}
