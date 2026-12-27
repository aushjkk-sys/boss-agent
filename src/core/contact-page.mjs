import { evalJs, sleep } from './cdp.mjs';
import { detectRiskState, PAGE_RISK_EXPR } from './safety.mjs';
import { record } from './diagnostics.mjs';

export function buildDetailUrl(job) {
  const id = typeof job === 'string' ? job : job?.id;
  const base = `https://www.zhipin.com/job_detail/${id}.html`;
  if (!job || typeof job !== 'object') return base;
  const u = new URL(base);
  if (job.lid) u.searchParams.set('lid', job.lid);
  if (job.securityId) u.searchParams.set('securityId', job.securityId);
  return u.href;
}

// The server-rendered button can be visible before BOSS has bound its
// handlers. "interactive" alone can still precede DOMContentLoaded.
export const DETAIL_READY_EXPR = `(document.readyState !== 'loading' &&
  (document.readyState !== 'interactive' ||
    globalThis.performance?.getEntriesByType?.('navigation')?.[0]?.domContentLoadedEventEnd > 0))`;

export const INSPECT_STARTCHAT_EXPR = `(function () {
  const btns = Array.from(document.querySelectorAll('a.btn.btn-startchat, .btn-startchat'));
  const shown = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' &&
      !el.closest?.('[aria-hidden="true"],.v-leave-active');
  };
  const visible = btns.find(shown) || btns[0] || null;
  const composers = [...document.querySelectorAll('.startchat-dialog,.greet-boss-dialog')].filter(shown);
  return {
    ...${PAGE_RISK_EXPR},
    ready: ${DETAIL_READY_EXPR},
    hasJd: Boolean(document.querySelector('.job-sec-text')),
    inline: composers.some(el => el.classList.contains('startchat-dialog')),
    hasComposer: composers.length > 0,
    hasDialog: [...document.querySelectorAll('.dialog-wrap,[role="dialog"]')].some(shown),
    found: Boolean(visible),
    onlineOnly: !btns.length && !document.querySelector('.header-login-btn') &&
      [...document.querySelectorAll('a.btn-online-apply')].some(el =>
        el.offsetWidth > 0 && el.offsetHeight > 0 && getComputedStyle(el).visibility === 'visible' &&
        el.innerText.trim() === '立即网申'),
    label: visible ? (visible.innerText || '').trim() : '',
    isFriend: visible ? String(visible.getAttribute('data-isfriend') || '') : '',
    dataUrl: visible ? String(visible.getAttribute('data-url') || '') : '',
  };
})()`;

export function sameJob(href, expected) {
  if (!URL.canParse(href)) return false;
  const parsed = new URL(href);
  return parsed.origin + parsed.pathname === expected;
}

export async function defaultInspectDetail(cdp, timeoutMs = 14000, expectedUrl) {
  const deadline = Date.now() + timeoutMs;
  let last = null, lastError;
  while (Date.now() < deadline) {
    try {
      last = await evalJs(cdp, INSPECT_STARTCHAT_EXPR, { timeoutMs: 5000 });
      lastError = undefined;
      const risk = detectRiskState(last);
      if (risk.risk) return last;
      if (!expectedUrl && last.ready && (last.hasComposer ||
          sameJob(last.href, 'https://www.zhipin.com/web/geek/chat'))) return last;
      if (last.ready !== false && (last.found || last.onlineOnly) && last.hasJd &&
          (!expectedUrl || sameJob(last.href, expectedUrl))) return last;
    } catch (err) {
      // navigation in flight
      lastError = err;
    }
    await sleep(500);
  }
  record('contact.inspect','info',{result:'timeout',delayMs:timeoutMs,reason:lastError?.message,
    pagePath:URL.canParse(last?.href) ? new URL(last.href).pathname : '',buttonFound:last?.found,
    buttonLabel:last?.label,hasJd:last?.hasJd,hasDialog:last?.hasDialog,hasComposer:last?.hasComposer});
  return lastError ? null : last;
}
