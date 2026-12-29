import { randomUUID } from 'node:crypto';
import { mkdirSync, lstatSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './paths.mjs';
import { record } from './diagnostics.mjs';
import { classifyNotice, dismissExpression, isExperienceMismatch } from './platform-notice.mjs';
import { dateKey, detectRiskState, getDailyUsage, PAGE_RISK_EXPR, recordPlatformNotice } from './safety.mjs';
import { INSPECT_STARTCHAT_EXPR, sameJob } from './contact-page.mjs';
import { trackedJob } from './tracker.mjs';

export const LIMIT_REASON = 'BOSS 提示已达今日沟通人数上限，已停止投递';
export const LAST_REASON = 'BOSS 提示本次是今天最后一次沟通，已停止投递';
export const PAUSE_REASON = 'BOSS 弹窗需要人工核对，已暂停，请查看专用浏览器和本机日志';
export const MISMATCH_REASON = 'BOSS 提示工作经历不匹配，已跳过该岗位';

function mismatchOnly(state, url) {
  return state?.watching && Number.isFinite(state.observedSince) && sameJob(state.href,url) &&
    state.live?.length === 1 && isExperienceMismatch(state.live[0]) &&
    !state.hasComposer && (state.label === undefined || state.label === '立即沟通') &&
    [undefined,'','0','false'].includes(state.isFriend) &&
    (state.history || []).every(n => !n.receipt && classifyNotice(n.text).kind === 'reminder');
}

async function snapshot(cdp, env, info, live) {
  const dir = join(dataDir(env),'logs','notices');
  const name = dateKey() + '-' + randomUUID();
  try {
    mkdirSync(dir,{recursive:true,mode:0o700});
    if (!lstatSync(dir).isDirectory()) throw Error('弹窗记录路径异常');
    const save = (ext, value) => writeFileSync(join(dir,name+ext),value,{flag:'wx',mode:0o600});
    save('.json',JSON.stringify({ at:new Date().toISOString(), text:info.text, buttons:info.labels, live },null,2));
    const box = info.clip;
    if (live && box && Object.values(box).every(Number.isFinite) && box.width*box.height <= 16000000) {
      const {data} = await cdp.send('Page.captureScreenshot',{format:'png',clip:box},{timeoutMs:3000});
      if (data) save('.png',Buffer.from(data,'base64'));
    }
    record('platform.evidence','info',{result:'notices/'+name});
  } catch (err) {
    // A failed screenshot must never turn into permission to continue.
    record('platform.evidence','warn',{reason:err.message});
  }
}

function halt(reason) {
  record('platform.stop','warn',{reason});
  throw new Error(reason);
}

// A guard lives for exactly one verified job. It never initiates a contact.
// A terminal notice forbids any further sends, but permits read-only receipts.
export function contactGuard({ cdp, env, url, evaluate, wait, verify, onNotice }) {
  const logged = new Set(), dismissed = new Set(), captured = new Set();
  let terminal = '';
  async function report(info, decision, live) {
    const key = decision.kind + ':' + info.text;
    if (logged.has(key)) return;
    logged.add(key);
    const status = {experience_mismatch:'skip',reminder:'info'}[decision.kind] || 'warn';
    record('platform.notice',status,
      {result:decision.kind, count:decision.count, reason:info.text});
    if (['reminder','last','limit'].includes(decision.kind)) {
      recordPlatformNotice(decision,env);
      onNotice?.(decision);
    }
    if ((info.modal || decision.kind === 'unknown') && !captured.has(info.text)) {
      captured.add(info.text);
      await snapshot(cdp,env,info,live);
    }
  }
  async function pause(info) {
    await report(info,{kind:'unknown'},true);
    halt(PAUSE_REASON);
  }
  async function check(state, phase = 'before') {
    const {live = [], history = []} = state || {};
    const risk = detectRiskState(state || {});
    if (risk.risk && risk.type !== 'daily_limit') halt(risk.reason);
    const entries = [...live,...history].map(info => ({info, ...classifyNotice(info.text)}));
    const limit = entries.find(n => n.kind === 'limit') || entries.find(n => n.kind === 'last');
    if (limit) {
      const visible = live.includes(limit.info);
      await report(limit.info,limit,visible);
      terminal = limit.kind === 'last' && terminal !== 'limit' ? 'last' : 'limit';
      if (phase === 'before') halt(terminal === 'limit' ? LIMIT_REASON : LAST_REASON);
    } else if (risk.risk) {
      // Plain page errors carry no evidence that the current click succeeded.
      halt(risk.reason);
    }
    if (terminal === 'limit') return;
    if (!terminal && phase === 'clicked' && mismatchOnly(state,url)) {
      // The early probe has no button state. Require a second, independent
      // detail read from the same click before releasing the task slot.
      await wait(1000);
      await verify();
      const next = await evaluate(cdp,INSPECT_STARTCHAT_EXPR,{timeoutMs:3000});
      if (detectRiskState(next || {}).risk) await check(next,'before');
      if (!mismatchOnly(next,url) || next.observedSince !== state.observedSince ||
          !next.ready || !next.hasJd || !next.found || next.label !== '立即沟通') await pause(state.live[0]);
      await report(next.live[0],{kind:'experience_mismatch'},true);
      return 'experience_mismatch';
    }
    const unknown = entries.find(n => n.kind === 'unknown' && n.info.modal && !n.info.receipt && live.includes(n.info) &&
      !/^(?:已发送|发送成功|沟通已发出|已向.{1,32}发[送出].{0,8}招呼|已成功发起沟通)/.test(n.info.text));
    if (unknown) await pause(unknown.info);
    // Each click can acknowledge at most one dialog. A replacement modal
    // must be reviewed even if it also has an attractive action button.
    for (const entry of entries) {
      const { info, kind } = entry;
      if (kind === 'unknown' || (terminal && kind !== 'last')) continue;
      const visible = live.includes(info);
      await report(info,entry,visible);
      if (!visible || !info.modal || info.receipt) continue;
      if (phase === 'receipt' && terminal) continue;
      if (dismissed.size || !sameJob(state.href,url) || live.filter(n=>!n.receipt).length !== 1) await pause(info);
      await verify();
      const expr = dismissExpression(new URL(url).pathname,info,phase === 'clicked' && !live.some(n=>n.receipt));
      if (!await evaluate(cdp,expr,{timeoutMs:3000})) await pause(info);
      dismissed.add(info.text);
      record('platform.dismissed','ok',{result:kind});
      await wait(350);
      const next = await evaluate(cdp,PAGE_RISK_EXPR,{timeoutMs:2500});
      if (!sameJob(next?.href,url)) halt('关闭提醒后原岗位已变化，请核实');
      return check(next,phase);
    }
  }
  return { check, get terminal() { return terminal; }, get dismissed() { return dismissed.size; },
    get reason() { return terminal === 'last' ? LAST_REASON : terminal ? LIMIT_REASON : ''; } };
}

// A notice can surface while the scheduler waits between two jobs. Inspect
// the previous observer before navigating away, including at page boundaries.
export async function checkLateNotice(cdp,env,evaluate,wait,onNotice) {
  const page = await evaluate(cdp,PAGE_RISK_EXPR,{timeoutMs:3000});
  if (!URL.canParse(page?.href)) return;
  const url = new URL(page.href);
  if (url.origin !== 'https://www.zhipin.com') return;
  if (url.pathname === '/web/geek/chat') {
    // A first chat can remain open for the whole inter-job delay. Do not
    // navigate over a new draft, verification prompt or late limit notice.
    const guard = contactGuard({cdp,env,url:url.origin+url.pathname,evaluate,wait,onNotice,
      verify:()=>halt(PAUSE_REASON)});
    await guard.check(page);
    if (page.hasChatDraft) halt('原 BOSS 标签页有未发送的草稿，已停止');
    return;
  }
  if (!url.pathname.startsWith('/job_detail/')) return;
  const risk = detectRiskState(page.watching ? page : {live:page.live});
  if (!page.watching && !risk.risk) return;
  // This dialog has no close button. Leave it untouched until normal
  // navigation, and only ignore it for the job already settled as skipped.
  if (!risk.risk && mismatchOnly(page,url.origin+url.pathname)) {
    const id = url.pathname.match(/^\/job_detail\/([\w~-]+)\.html$/)?.[1];
    const prior = trackedJob(env,id);
    if (prior?.status === 'ignored' && prior.skipCode === 'experience_mismatch') return;
  }
  const pending = page.live?.some(n => n.modal && !n.receipt);
  const reminder = [...(page.live || []),...(page.history || [])].some(n=>classifyNotice(n.text).kind==='reminder');
  // Avoid logging the same short reminder against the next job. Even
  // identical terminal warnings are always processed regardless of counters.
  if (!risk.risk && !pending && (!reminder || getDailyUsage(env).platform?.at >= page.observedSince)) return;
  const guard = contactGuard({cdp,env,url:url.origin+url.pathname,evaluate,wait,onNotice,
    verify:()=>{ if (!page.watching) halt(PAUSE_REASON); }});
  await guard.check(page);
}
