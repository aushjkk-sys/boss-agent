import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  const {port,env,stdout,stderr,autoPort=false} = options;
  const last = autoPort ? Math.min(port + 9,65535) : port;
  const address = n => 'http://127.0.0.1:' + n + '/';
  const hint = join(dataDir(env),'dashboard-port-' + dashboardId(env).slice(0,16));
  let url;
  let reused = false;
  // A previously occupied default port may now be free. Don't start a second
  // worker for the same data directory when the fallback is still serving.
  if (autoPort) {
    let previous;
    try { previous = Number(readFileSync(hint,'utf8')); } catch {}
    if (Number.isInteger(previous) && previous > port && previous <= last && await sameDashboard(address(previous),env)) {
      url = address(previous);
      reused = true;
    }
  }
  for (let candidate=port; !reused && candidate<=last; candidate++) {
    url = address(candidate);
    try {
      // The actual bind arbitrates concurrent double-clicks, not a probe.
      await start({...options,port:candidate});
      if (candidate !== port) {
        stdout('默认端口 ' + port + ' 不可用，已自动改用 ' + url + '\n');
        try {
          mkdirSync(dataDir(env),{recursive:true});
          writeFileSync(hint,String(candidate),{mode:0o600});
        } catch {} // A hint is optional and is never trusted without a live check.
      }
      break;
    } catch (err) {
      if (err.code === 'EADDRINUSE' && await sameDashboard(url,env)) {
        reused = true;
        break;
      }
      if (['EADDRINUSE','EACCES'].includes(err.code)) {
        if (candidate < last) continue;
        const alternative = autoPort && last < 65535 ? last+1 : port === 3722 ? 3721 : 3722;
        stderr('端口 ' + port + (last===port ? '' : '–'+last) + ' 已被占用或不可用，无法确认是当前管理台。请检查已有窗口，或在项目目录运行 node src/cli.mjs web --open --port ' + alternative + '\n');
      } else stderr('管理台启动失败。' + err.message + '\n');
      return 1;
    }
  }
  if (reused) stdout('本地管理台已在运行，正在打开 ' + url + '\n');
  else stdout('使用期间请保留这个窗口，可以最小化。\n');
  try { await open(url); }
  catch {
    stderr('请在本机浏览器地址栏手动打开 ' + url + '\n');
    // Keep the first service running. A second launcher has no worker to
    // hold its console open, so let the batch file pause on the message.
    if (reused) return 1;
  }
  return 0;
}
