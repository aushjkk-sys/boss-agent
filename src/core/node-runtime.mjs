import { spawn } from 'node:child_process';

const flag = '--experimental-websocket';
export function browserRuntimeArgs(version=process.versions.node,flags=process.allowedNodeEnvironmentFlags) {
  return /^(20|21)\./.test(version) && flags.has(flag) ? [flag] : [];
}

// Only a direct executable may relaunch. Do so before opening a browser,
// processing stdin or reserving a delivery. Never replay a failed command.
export function startBrowserRuntime() {
  if (typeof globalThis.WebSocket==='function' || process.execArgv.includes(flag)) return false;
  const args=browserRuntimeArgs();
  if (!args.length) return false;
  const child=spawn(process.execPath,[...args,...process.argv.slice(1)],{stdio:'inherit',windowsHide:true});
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
