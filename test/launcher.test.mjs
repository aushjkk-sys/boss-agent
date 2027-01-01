import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { launchDashboard } from '../src/web/launcher.mjs';
import { runWeb, webWorkerArgs } from '../src/web/runtime.mjs';
import { Worker } from 'node:worker_threads';
import { startWeb } from '../src/web/server.mjs';

test('Web 工作线程仅在需要的 Node 版本启用内置 WebSocket，不继承任意父进程参数',async()=>{
  const flag='--experimental-websocket';
  const flags=new Set([flag,'--inspect']);
  assert.deepEqual(webWorkerArgs('20.19.0',flags),[flag]);
  assert.deepEqual(webWorkerArgs('20.9.0',new Set()),[]);
  assert.deepEqual(webWorkerArgs('21.7.3',flags),[flag]);
  assert.deepEqual(webWorkerArgs('22.0.0',flags),[]);
  assert.deepEqual(webWorkerArgs('24.21.0',flags),[]);
  if (typeof globalThis.WebSocket==='function' || webWorkerArgs().length) {
    const probe=new Worker("require('node:worker_threads').parentPort.postMessage(typeof globalThis.WebSocket)",
      {eval:true,execArgv:webWorkerArgs()});
    try { assert.deepEqual(await once(probe,'message'),['function']); }
    finally { await probe.terminate(); }
  }
});

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),'boss-launch-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const log = [], opened = [];
  const options = {port:3721,env:{BOSS_JOB_HOME:home},stdout:s=>log.push(s),stderr:s=>log.push(s)};
  return {home,log,opened,options,open:url=>opened.push(url)};
}

test('一键启动先等待服务就绪，浏览器打开失败时保留服务并给出实际地址', async t=>{
  const {options,log,opened,open} = fixture(t);
  options.port = 3813;
  let ready;
  const pending = launchDashboard(options,()=>new Promise(resolve=>{ready=resolve;}),open);
  assert.deepEqual(opened,[]);
  ready();
  assert.equal(await pending,0);
  assert.deepEqual(opened,['http://127.0.0.1:3813/']);
  assert.equal(await launchDashboard(options,async()=>{},()=>{throw Error('no browser');}),0);
  assert.match(log.join(''),/手动打开 http:\/\/127\.0\.0\.1:3813\//);
});

test('重复启动复用同一管理台，其他数据目录和跨站请求不能复用', async t=>{
  const {options,home,log,opened,open} = fixture(t);
  const server = await startWeb({port:0,env:options.env});
  t.after(()=>server.close());
  options.port = server.address().port;
  const url = 'http://127.0.0.1:'+options.port+'/';
  assert.equal(await launchDashboard(options,runWeb,open),0);
  assert.match(log.join(''),/已在运行/);
  assert.deepEqual(opened,[url]);
  for (const headers of [{},{'x-boss-local':'1',origin:'https://example.com'}]) {
    const res = await fetch(url,{method:'HEAD',headers});
    assert.equal(res.headers.has('x-boss-instance'),false);
  }
  const other = {...options,env:{BOSS_JOB_HOME:join(home,'another')}};
  assert.equal(await launchDashboard(other,runWeb,open),1);
  assert.match(log.join(''),/端口.*不可用/);
  assert.deepEqual(opened,[url]);
  assert.equal((await fetch(url)).status,200);
});

test('其他程序占用端口时不跟随重定向，不打开它的页面', async t=>{
  const {options,log,opened,open} = fixture(t);
  const requests = [];
  const server = createServer((req,res)=>{
    requests.push([req.method,req.url]);
    res.writeHead(302,{location:'/different'});
    res.end();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  options.port = server.address().port;
  assert.equal(await launchDashboard(options,runWeb,open),1);
  assert.deepEqual(requests,[['HEAD','/']]);
  assert.deepEqual(opened,[]);
  assert.match(log.join(''),/node src\/cli.mjs web --open --port/);
});

test('自动换端口后只打开自己的管理台，默认端口后来释放也复用原服务',async t=>{
  const {options,opened,open,log}=fixture(t);
  const service=await startWeb({port:0,env:options.env});
  t.after(()=>service.close());
  const live=service.address().port;
  options.port=live-1;
  options.autoPort=true;
  const tried=[];
  const start=async ({port})=>{
    tried.push(port);
    if (port!==live) throw Object.assign(Error('reserved'),{code:'EACCES'});
  };
  assert.equal(await launchDashboard(options,start,open),0);
  assert.equal(await launchDashboard(options,start,open),0);
  assert.deepEqual(tried,[live-1,live]);
  assert.deepEqual(opened,Array(2).fill('http://127.0.0.1:'+live+'/'));
  assert.match(log.join(''),/自动改用.*已在运行/s);
});

test('默认端口回退有上限，其他异常立即停止，显式指定的端口不切换',async t=>{
  const {options,opened,open}=fixture(t);
  for (const [autoPort,code,count] of [[true,'EACCES',10],[false,'EACCES',1],[true,'EIO',1]]) {
    let tries=0;
    assert.equal(await launchDashboard({...options,autoPort},async()=>{
      tries++;
      throw Object.assign(Error('failed'),{code});
    },open),1);
    assert.equal(tries,count);
    assert.deepEqual(opened,[]);
  }
});

test('Windows 脚本支持从其他目录启动、中文和空格路径，缺少环境或文件时保留提示', {
  skip:process.platform !== 'win32',
},t=>{
  const {home} = fixture(t);
  const folder = join(home,'求职 助手 & 测试！');
  mkdirSync(join(folder,'src'),{recursive:true});
  const batch = join(folder,'boss投递助手一键启动.bat');
  copyFileSync(new URL('../boss投递助手一键启动.bat',import.meta.url),batch);
  const run = extra => spawnSync(process.env.ComSpec,['/d','/s','/c','""'+batch+'""'],{
    cwd:home,windowsHide:true,windowsVerbatimArguments:true,encoding:'utf8',input:'\r\n',timeout:10000,
    env:{SystemRoot:process.env.SystemRoot,Path:dirname(process.execPath),USERPROFILE:home,BOSS_JOB_HOME:home,...extra},
  });
  const missing = run();
  assert.equal(missing.status,1,missing.stderr);
  assert.match(missing.stdout,/项目文件不完整/);
  assert.equal(missing.stderr,'');
  writeFileSync(join(folder,'package.json'),'{}');
  writeFileSync(join(folder,'src','cli.mjs'),"console.log(JSON.stringify(process.argv.slice(2)))");
  const noNode = run({Path:home,ProgramFiles:home});
  assert.equal(noNode.status,1,noNode.stderr);
  assert.match(noNode.stdout,/需要 Node.js 20/);
  assert.ok(noNode.stdout.includes('https://nodejs.org/zh-cn/download'));
  assert.equal(noNode.stderr,'');
  const ok = run();
  assert.equal(ok.status,0,ok.stderr+ok.stdout);
  assert.equal(ok.stderr,'');
  assert.ok(ok.stdout.includes('["web","--open"]'));
});
