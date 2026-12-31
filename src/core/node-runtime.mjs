import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { databaseFile } from './database.mjs';

const flag = '--experimental-websocket';
export function browserRuntimeArgs(version=process.versions.node,flags=process.allowedNodeEnvironmentFlags) {
  return /^(20|21)\./.test(version) && flags.has(flag) ? [flag] : [];
}

// npm, CLI and MCP may be started outside the batch file even when the
// dashboard already migrated this profile. Never look for binaries in the
// profile itself, and never install or change anything on a user's PATH.
export function profileRuntime({env=process.env,platform=process.platform,
  sqlite=()=>!!process.getBuiltinModule?.('node:sqlite')?.DatabaseSync,
  usable=exe=>spawnSync(exe,['--no-warnings','-e',
    "process.exit(typeof WebSocket==='function' && process.getBuiltinModule?.('node:sqlite')?.DatabaseSync ? 0 : 1)"],
    {stdio:'ignore',windowsHide:true,timeout:3000}).status===0}={}) {
  if (platform!=='win32' || !env.LOCALAPPDATA || !isAbsolute(env.LOCALAPPDATA)) return;
  const file=databaseFile(env);
  if ((!existsSync(file) && !existsSync(file+'.ready')) || sqlite()) return;
  for (const folder of ['node-repair','node']) {
    const exe=join(env.LOCALAPPDATA,'BossAgentTools',folder,'node.exe');
    if (exe!==process.execPath && existsSync(exe) && usable(exe)) return exe;
  }
}

// Only a direct executable may relaunch. Do so before opening a browser,
// processing stdin or reserving a delivery. Never replay a failed command.
export function startCompatibleRuntime({browser=true}={}) {
  const portable = !process.execArgv.includes('--no-experimental-sqlite') && profileRuntime();
  const args=browser && !portable && typeof globalThis.WebSocket!=='function' && !process.execArgv.includes(flag)
    ? browserRuntimeArgs() : [];
  if (!portable && !args.length) return false;
  const child=spawn(portable || process.execPath,[...args,...process.argv.slice(1)],{stdio:'inherit',windowsHide:true});
  const forward=signal=>{ if (!child.killed) child.kill(signal); };
  const interrupt=()=>forward('SIGINT'), terminate=()=>forward('SIGTERM');
  process.once('SIGINT',interrupt);
  process.once('SIGTERM',terminate);
  child.once('error',err=>{ process.stderr.write('无法启动浏览器运行环境。'+err.message+'\n'); });
  child.once('close',(code,signal)=>{
    process.off('SIGINT',interrupt);
    process.off('SIGTERM',terminate);
    process.exitCode=code ?? (signal==='SIGINT'?130:1);
  });
  return true;
}
