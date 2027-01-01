import { BrowserRuntimeError, CDP, ensurePage, evalJs, listTargets } from './cdp.mjs';
import { browserKind, findChrome, launchChrome, pickPort, waitForDevtools } from './chrome.mjs';
import { profileDir as profilePath } from './paths.mjs';
import { readRuntime, writeRuntime } from './runtime.mjs';
import { abnormalAccess } from './safety.mjs';
import { identify } from './diagnostics.mjs';

export const LOGIN_URL = 'https://www.zhipin.com/web/user/?ka=header-login';

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Boss 直聘的登录态以 wt2 cookie 为准（__zp_stoken__ 只说明过了风控，不代表已登录）。 */
export function hasLoginCookie(cookies) {
  return Array.isArray(cookies) && cookies.some((c) => c && c.name === 'wt2');
}

export function loginCookieValue(cookies) {
  const hit = Array.isArray(cookies) ? cookies.find((c) => c && c.name === 'wt2') : null;
  return hit ? hit.value : null;
}

// Passive status is only a UI hint. Delivery still verifies its pinned page,
// account and each action separately. Never create, focus or navigate a tab.
export function hasBossSession(cookies, now=Date.now()) {
  return Array.isArray(cookies) && cookies.some(c=>c?.name==='wt2' && !!c.value &&
    /^\.?(?:www\.)?zhipin\.com$/i.test(c.domain || '') &&
    (c.expires==null || c.expires===-1 || c.expires*1000>now));
}

function visibleLoginState(abnormalAccess) {
  if (location.origin!=='https://www.zhipin.com') return 'unverified';
  if (/security-check|verify-slider|_security_check/i.test(location.pathname)) return 'verify';
  if (document.readyState==='loading') return 'unverified';
  const visible=(selector,match=()=>true)=>[...document.querySelectorAll(selector)].some(el=>
    el.getClientRects().length && getComputedStyle(el).visibility==='visible' && match(el));
  // A challenge can cover a still signed-in page without changing the URL.
  // Do not interpret ordinary job descriptions or chat messages as dialogs.
  if (visible('[role="dialog"],[role="alertdialog"],.dialog-wrap,.dialog-container,.verify-wrap,.security-check',
    el=>abnormalAccess(el.innerText))) return 'abnormalAccess';
  if (!document.querySelector?.('.job-sec-text,.chat-conversation,.message-content,.job-list-box')) {
    const text = document.body?.innerText?.trim() || '';
    if (text.length <= 500 && abnormalAccess(text)) return 'abnormalAccess';
  }
  if (visible('.header-login-btn') || /^\/web\/user(?:\/|$)/.test(location.pathname)) return 'expired';
  if (visible('#header .nav-figure, #header .user-nav a[href*="/web/geek/chat"], #header a[href*="/web/geek/resume"], .chat-conversation, .chat-user, .chat-sider')) return 'signedIn';
  return 'unverified';
}

async function inspectTab(tab, deadline) {
  const client=new CDP();
  const remaining=()=>Math.max(1,deadline-Date.now());
  try {
    await client.open(tab.webSocketDebuggerUrl,{timeoutMs:remaining()});
    return await evalJs(client,'('+visibleLoginState.toString()+')('+abnormalAccess.toString()+')',{timeoutMs:remaining()});
  } finally { client.close(); }
}

export async function inspectLogin(port,cookies,{timeoutMs=2000,targets=listTargets,inspect=inspectTab,checkGuest=false}={}) {
  const session = hasBossSession(cookies);
  if (!session && !checkGuest) return 'guest';
  const deadline=Date.now()+timeoutMs;
  const tabs=(await targets(port,{timeoutMs})).filter(t=>t.type==='page' && URL.canParse(t.url) &&
    new URL(t.url).origin==='https://www.zhipin.com');
  if (tabs.some(t=>/security-check|verify-slider|_security_check/i.test(new URL(t.url).pathname))) return 'verify';
  // Check chat and job pages first. Limit both fan-out and elapsed time when
  // a browser has many old tabs. A closing tab must not hide a healthy one.
  const rank=t=>/^\/web\/geek\/chat/.test(new URL(t.url).pathname) ? 0 :
    /^\/web\/geek\//.test(new URL(t.url).pathname) ? 1 : 2;
  tabs.sort((a,b)=>rank(a)-rank(b) || String(a.id).localeCompare(String(b.id)));
  const states=[];
  for (let i=0;i<Math.min(tabs.length,12) && Date.now()<deadline;i+=4) {
    const group=await Promise.all(tabs.slice(i,i+4).map(async t=>{
      if (!t.webSocketDebuggerUrl) return 'unverified';
      try { return await inspect(t,deadline); }
      catch (err) {
        if (err instanceof BrowserRuntimeError) throw err;
        return 'unverified';
      }
    }));
    if (group.includes('abnormalAccess')) {
      identify({sourceType:'abnormal_access'});
      return 'verify';
    }
    if (group.includes('verify')) return 'verify';
    states.push(...group);
  }
  if (!session) return 'guest';
  if (states.includes('signedIn')) return 'signedIn';
  return states.length && states.length===tabs.length && states.every(s=>s==='expired') ? 'expired' : 'unverified';
}

export const loginDescriptions = {
  signedIn:'已登录', guest:'未登录，请打开专用窗口扫码', expired:'登录态已失效，请重新登录',
  verify:'请先在专用窗口完成 BOSS 安全验证', unverified:'暂未确认登录状态，请在专用窗口打开 BOSS 并刷新',
  disconnected:'专用浏览器连接中断，请检查窗口后重试', closed:'没有运行中的专用浏览器',
};

/** Raised when a page renders the guest header even though a wt2 cookie exists. */
export class LoginRequiredError extends Error {
  constructor(message = '登录态已失效，请重新运行 dsh-boss-job login') {
    super(message);
    this.name = 'LoginRequiredError';
  }
}

/** Kept for callers of the old boolean API. Unknown pages cannot authorize an action. */
export async function pageRequiresLogin(port, { timeoutMs = 5000, passive = false } = {}) {
  const cookies=await readCookies(port,{passive,timeoutMs});
  return (await inspectLogin(port,cookies,{timeoutMs}))!=='signedIn';
}

/**
 * Wait until wt2 exists and differs from the value captured before the user
 * was asked to log in. A stale cookie must not short-circuit the wait.
 */
export async function waitForNewLogin({
  readCookies,
  initial = null,
  intervalMs = 2000,
  timeoutMs = 300000,
  now = Date.now,
  sleep = defaultSleep,
}) {
  const deadline = now() + timeoutMs;
  for (;;) {
    try {
      const current = loginCookieValue(await readCookies());
      if (current && current !== initial) return true;
    } catch {
      // DevTools may be mid-navigation while the user logs in; retry.
    }
    if (now() >= deadline) return false;
    await sleep(intervalMs);
  }
}

export async function waitForLogin({
  readCookies,
  intervalMs = 2000,
  timeoutMs = 300000,
  now = Date.now,
  sleep = defaultSleep,
}) {
  const deadline = now() + timeoutMs;
  for (;;) {
    const cookies = await readCookies();
    if (hasLoginCookie(cookies)) return true;
    if (now() >= deadline) return false;
    await sleep(intervalMs);
  }
}

/** Read cookies at browser level so it works without an open zhipin tab. */
export async function readCookies(port, { fetchImpl = fetch, timeoutMs = 3000, passive = false } = {}) {
  const res = await fetchImpl(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`DevTools /json/version failed: HTTP ${res.status}`);
  const version = await res.json();
  const cdp = new CDP();
  await cdp.open(version.webSocketDebuggerUrl, { timeoutMs });
  try {
    try {
      const r = await cdp.send('Storage.getCookies', {}, { timeoutMs });
      return r?.cookies || [];
    } catch (err) {
      const page = await ensurePage(port, { fetchImpl, create: !passive, timeoutMs });
      if (!page) throw err;
      const pageCdp = new CDP();
      await pageCdp.open(page.wsUrl, { timeoutMs });
      try {
        const r = await pageCdp.send(
          'Network.getCookies',
          { urls: ['https://www.zhipin.com', 'https://www.zhipin.com/web/geek/jobs'] },
          { timeoutMs },
        );
        return r?.cookies || [];
      } finally {
        pageCdp.close();
      }
    }
  } finally {
    cdp.close();
  }
}

/** Navigate an existing (or new) zhipin page; used after reusing a running browser. */
export async function goto(port, url) {
  const page = await ensurePage(port, { url: 'https://www.zhipin.com/' });
  const cdp = new CDP();
  await cdp.open(page.wsUrl);
  try {
    await cdp.send('Page.navigate', { url }, { timeoutMs: 10000 });
    await cdp.send('Page.bringToFront', {}, { timeoutMs: 1500 }).catch(() => {});
  } finally {
    cdp.close();
  }
}

// Only explicit dashboard login may change browsers. Searches and follow-ups
// stay with the active profile even if the other browser is installed too.
export async function ensureChrome({ chromePath, env = process.env, url = 'https://www.zhipin.com/',
  fetchImpl = fetch, preferredBrowser, probe = waitForDevtools, launch = launchChrome, choosePort = pickPort } = {}) {
  const { alternate, ...active } = readRuntime(env) || {};
  if (!preferredBrowser && active.browserKind && chromePath === findChrome({ env })) {
    chromePath = findChrome({ env, preferred:active.browserKind }) || chromePath;
  }
  // Use the resolved executable so an explicit CHROME_PATH or a fallback wins.
  const desired = preferredBrowser && browserKind(chromePath);
  async function live(entry) {
    if (!entry?.port) return false;
    let version;
    try { version = await probe(entry.port, { timeoutMs:1500, fetchImpl }); }
    catch { return false; }
    const actual = browserKind(version);
    if (actual && entry.browserKind && actual !== entry.browserKind) return false;
    if (actual) entry.browserKind = actual;
    return !desired || entry.browserKind === desired;
  }
  function reuse(entry) {
    return { port:entry.port, pid:entry.pid, browserKind:entry.browserKind, reused:true };
  }
  const savedKind = active.browserKind;
  if (await live(active)) {
    if (preferredBrowser && !savedKind && active.browserKind) writeRuntime({ ...active, alternate }, env);
    return reuse(active);
  }
  if (desired && alternate?.browserKind === desired && await live(alternate)) {
    writeRuntime({ ...alternate, alternate:active }, env);
    return reuse(alternate);
  }
  const kind = browserKind(chromePath);
  const previous = [active, alternate].find(entry => entry?.browserKind === kind && entry?.port);
  const other = [active, alternate].find(entry => entry?.port && entry.browserKind && entry.browserKind !== kind);
  const legacy = profilePath(env);
  const isolated = profilePath(env, kind);
  // Preserve legacy Chrome sessions. Never hand a running Edge profile to Chrome.
  const profileDir = previous?.profileDir === isolated || other?.profileDir === legacy ||
    (kind === 'edge' && previous?.profileDir !== legacy) ? isolated : legacy;
  const port = await choosePort({ preferredPort:env?.BOSS_JOB_PORT || null });
  const { pid } = launch({ chromePath, profileDir, port, url });
  const version = await probe(port, { fetchImpl });
  const actual = browserKind(version) || kind;
  if (desired && actual !== desired) throw new Error('专用浏览器与登录窗口不一致，请关闭专用窗口后重新登录');
  writeRuntime({ port, pid, profileDir, browserKind:actual, startedAt:new Date().toISOString(),
    ...(other?.browserKind ? { alternate:other } : {}) }, env);
  return { port, pid, browserKind:actual, reused:false };
}
