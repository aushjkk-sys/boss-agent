import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { dataDir } from '../core/paths.mjs';

// The port can belong to another checkout or account. Compare opaque IDs
// without handing the listener our project path or profile directory.
export function dashboardId(env) {
  return createHash('sha256').update(JSON.stringify([
    new URL('../../', import.meta.url).href, resolve(dataDir(env)),
  ])).digest('hex');
}

async function sameDashboard(url, env) {
  try {
    const res = await fetch(url, {method:'HEAD', redirect:'error', signal:AbortSignal.timeout(2000),
      headers:{'x-boss-local':'1'}});
    return res.status === 200 && res.headers.get('x-boss-instance') === dashboardId(env);
  } catch { return false; }
}

async function openBrowser(url) {
  // Only the fixed loopback URL and the validated numeric port reach the shell.
  const [file,...args] = process.platform === 'win32'
    ? [join(process.env.SystemRoot,'System32','cmd.exe'), '/d', '/c', 'start', '', url]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', url];
  const child = spawn(file,args,{windowsHide:true,stdio:'ignore'});
  const [code] = await once(child,'exit');
  if (code !== 0) throw new Error('无法打开默认浏览器');
}

export async function launchDashboard(options, start, open = openBrowser) {
  const {port,env,stdout,stderr} = options;
  const url = 'http://127.0.0.1:' + port + '/';
  let reused = false;
  try {
    // Let the OS arbitrate concurrent double-clicks. The managed worker
    // resolves only on first listen, so updater restarts won't open new tabs.
    await start(options);
  } catch (err) {
    if (err.code === 'EADDRINUSE' && await sameDashboard(url,env)) {
      reused = true;
      stdout('本地管理台已在运行，正在打开 ' + url + '\n');
    } else {
      if (['EADDRINUSE','EACCES'].includes(err.code)) {
        const alternative = port === 3722 ? 3721 : 3722;
        stderr('端口 ' + port + ' 已被占用或不可用，无法确认是当前管理台。请检查已有窗口，或在项目目录运行 node src/cli.mjs web --open --port ' + alternative + '\n');
      } else stderr('管理台启动失败。' + err.message + '\n');
      return 1;
    }
  }
  if (!reused) stdout('使用期间请保留这个窗口，可以最小化。\n');
  try { await open(url); }
  catch {
    stderr('请在本机浏览器地址栏手动打开 ' + url + '\n');
    // Keep the first service running. A second launcher has no worker to
    // hold its console open, so let the batch file pause on the message.
    if (reused) return 1;
  }
  return 0;
}
