import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

// A worker with execArgv:[] does not inherit a CLI --experimental-websocket.
// Set just this flag on Node 20/21, even when the parent already has WebSocket.
export function webWorkerArgs(version=process.versions.node, flags=process.allowedNodeEnvironmentFlags) {
  return /^(20|21)\./.test(version) && flags.has('--experimental-websocket') ? ['--experimental-websocket'] : [];
}

// A fresh worker reloads the complete module graph after a fast-forward.
// The same terminal owns the service for its entire lifetime, including on Windows.
export function runWeb({port,env=process.env,stdout,stderr}) {
  return new Promise((resolve,reject) => {
    let ready = false;
    const failed = err => {
      if (!ready) return reject(err);
      stderr('管理台重新启动失败。请重新运行 npm run web。' + err.message + '\n');
      process.exitCode = 1;
    };
    function launch(justUpdated) {
      const worker = new Worker(new URL('./runtime.mjs',import.meta.url),{workerData:{web:true,port,justUpdated},env,execArgv:webWorkerArgs()});
      let restart = false, error;
      worker.on('message',msg => {
        if (msg.type==='ready') {
          port = msg.port;
          stdout((ready ? '管理台已更新并重新启动' : '本地管理台已启动') +
            '  http://127.0.0.1:' + port + '/  （按 Ctrl+C 停止）\n');
          ready = true;
          resolve({port});
        } else if (msg.type==='restart') {
          restart = msg.tag;
          stdout('已安装 ' + msg.tag + '，正在重新启动管理台…\n');
        }
      });
      worker.once('error',err=>{error=err;});
      worker.once('exit',code=>{
        if (error || code!==0 || !restart) return failed(error || new Error('Web 服务已退出，退出码 ' + code));
        try { launch(restart); } catch (err) { failed(err); }
      });
    }
    launch();
  });
}

if (!isMainThread && workerData?.web && workerData.port != null) {
  const {startWeb} = await import('./server.mjs');
  const server = await startWeb({port:workerData.port,updateOptions:{justUpdated:workerData.justUpdated},onUpdated:tag=>{
    parentPort.postMessage({type:'restart',tag});
    parentPort.close();
  }});
  parentPort.postMessage({type:'ready',port:server.address().port});
}
