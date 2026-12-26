import { defaultInspectDetail, buildDetailUrl, sameJob } from './apply.mjs';
import { loginCookieValue, readCookies } from './auth.mjs';
import { readRuntime } from './runtime.mjs';
import { createHash } from 'node:crypto';
import { evalJs, sleep } from './cdp.mjs';
import { findChrome } from './chrome.mjs';
import { DETAIL_EXPR } from './detail.mjs';
import { detectRiskState } from './safety.mjs';
import { openSession } from './session.mjs';

// Re-read the original detail fields and click in the same page task. The tab
// might have navigated or the posting might have changed while the AI scored it.
export function guardedClick(job, click = true) {
  const expected = Object.fromEntries(
    ['title', 'company', 'jd', 'city', 'salary', 'exp', 'degree', 'bossName']
      .map(key => [key, String(job[key] ?? '').trim()]),
  );
  return `(() => {
    if (location.origin !== 'https://www.zhipin.com' ||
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
    const btn = buttons[0];
    if (buttons.length !== 1 || btn.innerText.trim() !== '立即沟通' ||
        !['0', 'false', null, ''].includes(btn.getAttribute('data-isfriend')) ||
        document.querySelector('.header-login-btn'))
      return { status: 'blocked' };
    if (!${click === true}) return { status: 'ready' };
    btn.click();
    return { status: 'clicked' };
  })()`;
}

function checkRisk(state) {
  const risk = detectRiskState(state || {});
  if (risk.risk) throw new Error(risk.reason);
}

// Keep only a session fingerprint in the process, never expose cookies to MCP.
export async function sessionIdentity(env, port = readRuntime(env)?.port) {
  if (!port) return null;
  const value = loginCookieValue((await readCookies(port)).filter(
    c => /(^|\.)zhipin\.com$/i.test(c.domain || ''),
  ));
  return value ? createHash('sha256').update(value).digest('hex') : null;
}

// The only write permitted here is clicking the native initial-contact button.
// A chat redirect alone does not prove which recruiter was contacted.
export async function contactJob(job, { env, reserve, identity, connect = openSession, getIdentity = sessionIdentity,
  inspect = defaultInspectDetail, evaluate = evalJs, wait = sleep } = {}) {
  const chromePath = findChrome({ env });
  if (!chromePath && connect === openSession) throw new Error('未找到 Chrome 或 Edge');
  const session = await connect({ chromePath, env });
  const { cdp } = session;
  try {
    if (!identity || await getIdentity(env, session.port) !== identity) throw new Error('登录已失效或账号已变化');
    const url = buildDetailUrl({ id: job.id });
    const nav = await cdp.send('Page.navigate', { url }, { timeoutMs: 15000 });
    if (nav?.errorText) throw new Error('岗位页面导航失败');
    const state = await inspect(cdp, 14000, url);
    checkRisk(state);
    if (!state?.found || !state.hasJd || !sameJob(state.href, url)) throw new Error('当前页面与授权岗位不符或未加载完成');
    if (isContacted(state)) return 'already_greeted';
    if (state.label !== '立即沟通') throw new Error('沟通按钮状态异常');
    const ready = await evaluate(cdp, guardedClick(job, false), { timeoutMs: 8000 });
    if (ready?.status !== 'ready') throw new Error('岗位内容或按钮已变化，请核实');
    if (await getIdentity(env, session.port) !== identity) throw new Error('登录已失效或账号已变化');
    // Record pending before a potentially irreversible click, including CDP timeouts.
    reserve();
    const click = await evaluate(cdp, guardedClick(job), { timeoutMs: 8000 });
    if (click?.status === 'changed' || click?.status === 'blocked') return click.status;
    if (click?.status !== 'clicked') throw new Error('无法确认点击结果');
    await wait(2500);
    const after = await inspect(cdp, 3000);
    checkRisk(after);
    if (!after?.found || !sameJob(after.href, url) || !isContacted(after)) {
      throw new Error('未能在原岗位确认「继续沟通」，请人工核实');
    }
    return 'contacted';
  } finally {
    cdp.close();
  }
}

function isContacted(state) {
  return ['1', 'true'].includes(state.isFriend) || state.label === '继续沟通';
}
