import { evalJs, sleep } from './cdp.mjs';
import { detectRiskState } from './safety.mjs';

export function buildDetailUrl(job) {
  const id = typeof job === 'string' ? job : job?.id;
  const base = `https://www.zhipin.com/job_detail/${id}.html`;
  if (!job || typeof job !== 'object') return base;
  const u = new URL(base);
  if (job.lid) u.searchParams.set('lid', job.lid);
  if (job.securityId) u.searchParams.set('securityId', job.securityId);
  return u.href;
}

export const INSPECT_STARTCHAT_EXPR = `(function () {
  const btns = Array.from(document.querySelectorAll('a.btn.btn-startchat, .btn-startchat'));
  const visible = btns.find((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }) || btns[0] || null;
  const body = (document.body ? document.body.innerText : '').slice(0, 600);
  return {
    href: location.href,
    hasJd: Boolean(document.querySelector('.job-sec-text')),
    found: Boolean(visible),
    label: visible ? (visible.innerText || '').trim() : '',
    isFriend: visible ? String(visible.getAttribute('data-isfriend') || '') : '',
    dataUrl: visible ? String(visible.getAttribute('data-url') || '') : '',
    body,
  };
})()`;

export function sameJob(href, expected) {
  if (!URL.canParse(href)) return false;
  const parsed = new URL(href);
  return parsed.origin + parsed.pathname === expected;
}

export async function defaultInspectDetail(cdp, timeoutMs = 14000, expectedUrl) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await evalJs(cdp, INSPECT_STARTCHAT_EXPR, { timeoutMs: 5000 });
      const risk = detectRiskState(last);
      if (risk.risk) return last;
      if (last.found && last.hasJd && (!expectedUrl || sameJob(last.href, expectedUrl))) return last;
    } catch {
      // navigation in flight
    }
    await sleep(500);
  }
  return last;
}
