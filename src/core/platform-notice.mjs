// Only classify platform notifications. A job description, a message, or a
// local counter is never evidence of how many contacts BOSS still allows.
export function classifyNotice(value) {
  const text = String(value || '').normalize('NFKC').replace(/\s+/g,'');
  const daily = /今天|今日|本日|当日|每天|每日/.test(text);
  const topic = /沟通|开聊|打(?:了|过)?招呼|聊天|发起会话|消息发送|发送消息|投递|投了|联系|招呼次数/.test(text);
  const relevant = topic || (daily && /次数|名额|机会|额度/.test(text));
  // A maximum or remaining opportunities must never appear as a used count.
  const used = text.match(/(?:今天|今日|本日|当日)(?:您|你)?(?:已经|已)?(?:主动|成功|累计|共|向|与|和|跟|给|对|发起|了|投递|投|联系|沟通|开聊|打招呼|发送|简历|过|次数|人数|数量|量|的|已达|达到|为|:){1,16}(\d{1,6})(?:位|名|人|个|家|次|份|条)/);
  const left = text.match(/(?:还剩|剩余|仅剩|还可(?:以)?|还能)(?:主动|发起|沟通|开聊|投递|次数|名额|机会|为|:)*(\d{1,6})(?:次|个|位|份|人)/);
  const result = kind => ({kind,...(used && topic ? {count:Number(used[1])} : {}),
    ...(left && topic && kind==='reminder' ? {remaining:Number(left[1])} : {})});
  const approaching = /即将|快要|快到|接近|临近|将要|将达|还差|快达|尚未|快用完/.test(text);
  const empty = left?.[1] === '0' || /(?:剩余|还可|还能|剩下|还剩)(?:主动|发起|沟通|开聊|投递|次数|名额|机会|为|:)*0(?:次|份|个|位|人|$)/.test(text);
  const exhausted = /已(?:经)?达(?:到)?.{0,14}(?:上限|次数限制)|已(?:经)?(?:用完|用尽|用光|耗尽)|次数不足|额度不足|没有剩余|(?:人数|次数|数量|名额|额度|沟通)已满|已超(?:过)?.{0,10}上限/.test(text);
  const blocked = /(?:不能|无法|不可|不可以|不支持)再(?:向|和|与|投|打|主动|沟通|发起|联系|开聊)|(?:明天|明日|次日|明早)再(?:来|继续|沟通|聊|投递|联系)/.test(text);
  if (/已达今日上限|沟通过多|次数已用完|明天再试/.test(text) ||
      (relevant && (empty || exhausted || blocked))) return result('limit');
  if (!relevant) return {kind:'unknown'};

  // "还剩最后一次" describes the next opportunity. "这是最后一次" describes this one.
  const remaining = /(?:剩余|还剩|还能|还可|还有|仅剩|还可以|只可再).{0,8}(?:[1-9]\d*|一)(?:位|名|人|个|家|次|份|条)/.test(text);
  const last = /最后(?:的)?(?:一|1)(?:次|个|位|份|条)(?:沟通|主动|投递|联系|开聊|打招呼|机会|名额)|(?:沟通|联系|开聊|投递|这是|这次|本次|当前).{0,18}最后(?:的)?(?:一|1)(?:次|位|份)/.test(text);
  const offer = /购买|付费|充值|升级|解锁|开通|权益|会员|暂停|验证|异常|频繁/.test(text);
  if (last && !remaining && !offer && (daily || /本次|这次|此次|这是|当前/.test(text))) return result('last');
  if (!approaching && !remaining &&
      /(?:达到|触及|已到|超出|超过|已至).{0,14}(?:上限|次数限制)|(?:次数|人数|沟通|招呼|投递|发送消息|聊天|开聊)(?:上限|受限|用完|用尽|耗尽|用光)/.test(text)) {
    return result('limit');
  }
  if (topic && daily && (used || remaining) && !offer &&
      !/无法|禁止|不可|不能|受限|不足|明天|明日|限制/.test(text) &&
      (approaching || remaining || !/用完|耗尽|上限|最后/.test(text))) return result('reminder');
  return {kind:'unknown'};
}

// Only this observed refusal has no option to proceed. A title match alone
// could also be a prompt offering to send a message anyway.
export function isExperienceMismatch(info) {
  return info?.modal === true && !info.receipt && info.labels?.length === 1 && info.labels[0] === '个人中心' &&
    info.text?.normalize('NFKC').replace(/\s+/g,'') ===
      '工作经历不匹配您的工作经历与该岗位要求不匹配,得到回复的概率较低,建议您选择其他职位沟通。个人中心';
}

// These functions also run inside the page. Keep DOM objects in the page and
// send only short, visible notification text and button labels over CDP.
function noticeNodes() {
  const selector = '.toast,.ui-toast,.toast-content,.boss-toast,[role="alert"],.dialog-wrap,.dialog-content,.ui-dialog,.boss-dialog,.dialog-container,[role="alertdialog"],[role="dialog"]';
  const visible = node => {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden' &&
      !node.closest?.('[aria-hidden="true"],.v-leave-active');
  };
  const nodes = Array.from(document.querySelectorAll(selector)).filter(visible);
  const result = [];
  for (const node of nodes) {
    const modal = !!node.matches?.('.dialog-wrap,.dialog-content,.dialog-container,.ui-dialog,.boss-dialog,[role="alertdialog"],[role="dialog"]');
    if (modal && (node.closest?.('.startchat-dialog,.greet-boss-dialog') ||
        node.querySelector?.('.startchat-content,.greet-boss-dialog') ||
        (/打招呼|招呼语/.test(node.innerText) && node.querySelectorAll?.('textarea,[contenteditable="true"]').length))) continue;
    if (result.some(entry => entry.info.modal === modal && entry.node.contains?.(node))) continue;
    const text = (node.innerText || '').trim().slice(0,800);
    if (!text) continue;
    const actions = modal ? Array.from(node.querySelectorAll?.('button,a.btn,.btn,[role="button"],.dialog-close,.icon-close') || [])
      .filter(el => visible(el) && !el.disabled && el.getAttribute?.('aria-disabled') !== 'true' &&
        !el.matches?.('.disabled,.disable,.btn-startchat,[download]') &&
        (!el.href || /^(?:#|javascript:(?:void\(0\))?;?)$/i.test(el.getAttribute('href') || ''))) : [];
    const labels = actions.map(b => b.innerText.trim() || (b.matches('.dialog-close,.icon-close') ? '关闭' : ''));
    // The outer .dialog-wrap can cover the entire viewport. Capture the
    // actual panel when present, excluding the job description behind it.
    const panel = modal && node.querySelector?.('.dialog-container');
    const r = (panel && visible(panel) ? panel : node).getBoundingClientRect();
    const clip = {x:r.left + (globalThis.scrollX || 0), y:r.top + (globalThis.scrollY || 0),width:r.width,height:r.height,scale:1};
    // BOSS leaves this success dialog above the job. Its "继续沟通" opens
    // the existing conversation. Never treat it as a quota confirmation.
    const receipt = /^已向\s*BOSS\s*发送消息(?:\s|$)/i.test(text) &&
      (labels.includes('留在此页') || node.classList?.contains('greet-boss-pop') === true);
    result.push({ node, actions, info:{text,modal,labels,clip,receipt} });
  }
  return result;
}

// Start before the one irreversible click. A short toast can disappear
// between two CDP reads. The observer records evidence, never clicks.
function watchNotices(read) {
  if (typeof MutationObserver !== 'function') return;
  const key = Symbol.for('boss-agent.contact-notices');
  globalThis[key]?.close();
  const seen = new Map();
  const sample = () => {
    for (const {info} of read()) {
      if (!seen.has(info.text) && seen.size >= 32) seen.delete(seen.keys().next().value);
      seen.set(info.text,info);
    }
  };
  const observer = new MutationObserver(sample);
  observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,
    attributeFilter:['class','style','aria-hidden','open']});
  const stop = () => { observer.disconnect(); clearTimeout(timer); };
  const timer = setTimeout(stop,180000);
  globalThis[key] = { seen, close:stop, path:location.pathname, started:Date.now() };
}

export const WATCH_NOTICES_EXPR = '(' + watchNotices + ')(' + noticeNodes + ')';

function readPage(read) {
  const tracker = globalThis[Symbol.for('boss-agent.contact-notices')];
  const watching = tracker?.path === location.pathname && !!tracker && Date.now() - tracker.started < 180000;
  const live = read().map(n => n.info);
  const history = watching ? [...tracker.seen.values()].filter(old => !live.some(n => n.text === old.text)) : [];
  const editor = location.pathname === '/web/geek/chat' &&
    document.querySelector('.chat-conversation .chat-editor #chat-input[contenteditable="true"]');
  const text = document.body?.innerText || '';
  // Recruitment slots in a JD are unrelated to the account's contact quota.
  // Remove the rendered description before truncating so a long JD neither
  // leaks a partial match nor hides a plain platform warning below it.
  const jd = location.pathname?.startsWith('/job_detail/') && document.querySelector?.('.job-sec-text')?.innerText?.trim();
  const at = jd ? text.indexOf(jd) : -1;
  const limitBody = at >= 0 && at < 600
    ? (text.slice(0,at) + '\n' + text.slice(at + jd.length)).slice(0,600) : undefined;
  return { href:location.href, body:text.slice(0,600), limitBody, live, history, watching,
    hasChatDraft:!!(editor && (editor.textContent || editor.querySelector('img,video,a'))),
    observedSince:watching ? tracker.started : null };
}
export const NOTICE_PAGE_EXPR = '(' + readPage + ')(' + noticeNodes + ')';

// Recheck the page, modal, its text and the exact action in one browser
// turn. Do not accept an arbitrary confirm button, link or payment prompt.
function dismiss(read, path, expected, allowed) {
  if (location.origin !== 'https://www.zhipin.com' || location.pathname !== path ||
      document.querySelector('.header-login-btn')) return false;
  const active = read().filter(n => !n.info.receipt);
  if (active.length !== 1 || !active[0].info.modal || active[0].info.text !== expected) return false;
  const {actions,info} = active[0];
  const matches = actions.filter((_,i) => allowed.includes(info.labels[i]));
  if (matches.length !== 1) return false;
  if (/继续/.test(matches[0].innerText) && Array.from(document.querySelectorAll('.btn-startchat')).some(b =>
      b.innerText?.trim() === '继续沟通' || ['true','1'].includes(b.getAttribute?.('data-isfriend')))) return false;
  matches[0].click();
  return true;
}
export function dismissExpression(path, notice, canContinue) {
  const safe = ['知道了','我知道了','我知道啦','已知晓','好','好的','关闭','明白了'];
  const allowed = canContinue ? [...safe, '继续沟通','继续投递','继续开聊','继续打招呼','我知道了，继续沟通'] : safe;
  const primary = allowed.filter(label => label !== '关闭' && notice.labels.includes(label));
  return '(' + dismiss + ')(' + noticeNodes + ',...' + JSON.stringify([path,notice.text,primary.length ? primary : ['关闭']]) + ')';
}
