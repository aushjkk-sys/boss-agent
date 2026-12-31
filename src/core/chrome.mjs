import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { win32 } from 'node:path';

export const WINDOWS_EXCLUDED_PORT_RANGE = [9201, 9300];

// Edge also advertises Chrome in its user agent. Match Edge first and only
// pass a browser family, never a path supplied by the dashboard.
export function browserKind(value) {
  const text = typeof value === 'string' ? value : [value?.Browser,value?.['User-Agent']].join(' ');
  if (/\b(?:Edg|Edge)\//i.test(text) || /(?:^|[\\/])(?:msedge(?:\.exe)?|microsoft[ -]edge(?:-stable)?)$/i.test(text)) return 'edge';
  if (/(?:Chrome|Chromium)\//i.test(text) || /(?:^|[\\/])(?:chrome(?:\.exe)?|google[ -]chrome(?:-stable)?|chromium(?:-browser)?)$/i.test(text)) return 'chrome';
  return undefined;
}

const appPaths = new Map();
function registeredBrowser(exe) {
  if (process.platform!=='win32' || !process.env.SystemRoot) return [];
  const cached=appPaths.get(exe);
  if (cached && Date.now()-cached.at<60000) return cached.paths;
  const paths=[];
  const reg=win32.join(process.env.SystemRoot,'System32','reg.exe');
  // Query only fixed App Paths. A registry command line, network path or
  // renamed application must never be executed as a login browser.
  for (const [hive,view] of [['HKCU',64],['HKLM',64],['HKCU',32],['HKLM',32]]) {
    try {
      const bytes=execFileSync(reg,['query',hive+'\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\'+exe,'/ve','/reg:'+view],
        {windowsHide:true,timeout:800,stdio:['ignore','pipe','ignore']});
      for (const encoding of ['utf-8','gbk']) {
        const value=new TextDecoder(encoding).decode(bytes).match(/\bREG_SZ\s+([^\r\n]+)/i)?.[1].trim();
        if (value) paths.push(value.replace(/^"([^"]+)"$/,'$1'));
      }
    } catch {} // Registry access can be restricted by policy.
  }
  appPaths.set(exe,{at:Date.now(),paths});
  return paths;
}

/**
 * Locate a Chromium-based browser. CLI defaults to Chrome. Web login may
 * prefer Edge when the dashboard was opened there.
 * Honors `CHROME_PATH` when set and existing. Returns null when nothing is found,
 * so callers can print actionable hints instead of throwing.
 */
export function findChrome({ platform = process.platform, env = process.env, exists = existsSync, preferred,
  registry = exists===existsSync ? registeredBrowser : ()=>[] } = {}) {
  const override = env && typeof env.CHROME_PATH === 'string' ? env.CHROME_PATH.trim() : '';
  if (override && exists(override)) return override;

  const candidates = [];
  if (platform === 'win32') {
    const roots = [...new Set([env?.ProgramW6432,env?.ProgramFiles,env?.['ProgramFiles(x86)'],
      'C:\\Program Files','C:\\Program Files (x86)',env?.LOCALAPPDATA].filter(Boolean))];
    for (const family of preferred==='edge' ? ['edge','chrome'] : ['chrome','edge']) {
      const [dir,exe]=family==='edge' ? ['Microsoft\\Edge','msedge.exe'] : ['Google\\Chrome','chrome.exe'];
      for (const root of roots) {
        const path=win32.join(root,dir,'Application',exe);
        if (exists(path)) return path;
      }
      for (const path of registry(exe)) {
        if (/^[a-z]:\\[^"\r\n]+$/i.test(path) && win32.basename(path).toLowerCase()===exe && exists(path)) return path;
      }
    }
    return null;
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
    );
  }
  if (preferred === 'edge') {
    const edge = candidates.find(p => browserKind(p)==='edge' && exists(p));
    if (edge) return edge;
  }
  return candidates.find((p) => exists(p)) || null;
}

/** Try to bind the port; true when the OS accepts the listen call. */
export function isPortFree(port, { host = '127.0.0.1' } = {}) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/**
 * Pick a port Chrome/Edge can actually bind.
 * - Honors `preferredPort` (e.g. from `BOSS_JOB_PORT`) if provided.
 * - Windows reserves 9201-9300 for WinNAT/Hyper-V, so those are skipped outright.
 * - If the default window is busy, falls back to high ephemeral ports.
 */
export async function pickPort({
  platform = process.platform,
  start = 9400,
  end = 9500,
  probe = isPortFree,
  random = Math.random,
  preferredPort = null,
} = {}) {
  if (preferredPort !== null && preferredPort !== undefined && preferredPort !== '') {
    const forced = Number(preferredPort);
    if (!Number.isInteger(forced) || forced < 1024 || forced > 65535) {
      throw new Error(`无效的端口配置 BOSS_JOB_PORT=${preferredPort}（需要 1024–65535 的整数）`);
    }
    if (await probe(forced)) return forced;
    throw new Error(`指定端口 BOSS_JOB_PORT=${forced} 已被占用，请更换端口或关闭占用进程`);
  }

  for (let port = start; port <= end; port++) {
    if (platform === 'win32' && port >= WINDOWS_EXCLUDED_PORT_RANGE[0] && port <= WINDOWS_EXCLUDED_PORT_RANGE[1]) {
      continue;
    }
    if (await probe(port)) return port;
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = 10000 + Math.floor(random() * 50000);
    if (await probe(port)) return port;
  }
  throw new Error('没有找到可用的专用浏览器端口，请关闭闲置的专用窗口后重试，或设置 BOSS_JOB_PORT 指定可用端口');
}

/** Args are shared with tests; keep the URL last. */
export function buildLaunchArgs({ profileDir, port, url }) {
  return [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate',
    url,
  ];
}

/** Spawn a detached Chrome/Edge that survives this process. */
export function launchChrome({ chromePath, profileDir, port, url }) {
  const child = spawn(chromePath, buildLaunchArgs({ profileDir, port, url }), {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  return { pid: child.pid };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Poll /json/version until the DevTools endpoint answers. */
export async function waitForDevtools(port, { timeoutMs = 15000, fetchImpl = fetch } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const res = await fetchImpl(`http://127.0.0.1:${port}/json/version`,
        { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
      if (res.ok) return await res.json();
    } catch (err) {
      lastError = err;
    }
    await sleep(250);
  }
  const detail = lastError ? ` (${lastError.message})` : '';
  throw new Error(`Browser DevTools did not start on port ${port}${detail}`);
}
