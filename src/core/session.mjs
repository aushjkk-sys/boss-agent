import { CDP, ensurePage } from './cdp.mjs';
import { ensureChrome, loginCookieValue, readCookies } from './auth.mjs';
import { createHash } from 'node:crypto';
import { readRuntime } from './runtime.mjs';

// Only the fingerprint is shared by first contacts and existing threads.
export async function sessionIdentity(env, port = readRuntime(env)?.port) {
  if (!port) return null;
  const value = loginCookieValue((await readCookies(port)).filter(
    c => /(^|\.)zhipin\.com$/i.test(c.domain || ''),
  ));
  return value ? createHash('sha256').update(value).digest('hex') : null;
}

/**
 * One live page + one CDP socket. Callers own the socket and must close it.
 * The page is reused across calls; navigation happens inside search/detail.
 */
export async function openSession({ chromePath, env = process.env, url = 'https://www.zhipin.com/', pageId } = {}) {
  const browser = pageId ? readRuntime(env) : await ensureChrome({ chromePath, env, url });
  if (!browser?.port) throw new Error('原 BOSS 标签页或专用浏览器已关闭');
  const { port, pid, reused } = browser;
  const page = await ensurePage(port, { url, pageId });
  const cdp = new CDP();
  await cdp.open(page.wsUrl);
  return { cdp, port, pid, reused:pageId ? true : reused, pageId: page.id };
}
