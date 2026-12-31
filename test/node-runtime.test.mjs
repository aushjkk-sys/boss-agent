import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {browserRuntimeArgs,profileRuntime} from '../src/core/node-runtime.mjs';

function run(t,args,input='') {
  const dir=mkdtempSync(join(tmpdir(),'boss-node-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const result=spawnSync(process.execPath,args,{
    input,encoding:'utf8',windowsHide:true,timeout:15000,
    cwd:fileURLToPath(new URL('../',import.meta.url)),
    env:{...process.env,BOSS_JOB_HOME:dir,NODE_OPTIONS:''},
  });
  assert.ifError(result.error);
  return result;
}

test('MCP 两个可执行入口在 Node 20/22/24 下只处理一遍标准输入，输出仅含 JSON-RPC',t=>{
  for (const args of [['src/mcp.mjs'],['src/cli.mjs','mcp']]) {
    const lines=[1,2].map(id=>JSON.stringify({jsonrpc:'2.0',id,method:'tools/list'})).join('\n')+'\n';
    const {status,stdout,stderr}=run(t,args,lines);
    assert.equal(status,0,stderr);
    const replies=stdout.trim().split(/\r?\n/).map(l=>JSON.parse(l));
    assert.deepEqual(replies.map(r=>r.id),[1,2]);
    for (const r of replies) assert.ok(r.result.tools.some(tool=>tool.name==='boss_doctor'));
  }
});

test('兼容启动只在入口执行一次，保留参数、WebSocket 和非零退出码',t=>{
  const root=mkdtempSync(join(tmpdir(),'boss-entry-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const entry=join(root,'entry.mjs');
  writeFileSync(entry,'import {startCompatibleRuntime} from '+JSON.stringify(new URL('../src/core/node-runtime.mjs',import.meta.url).href)+';\n'+
    'if (!startCompatibleRuntime()) { console.log(JSON.stringify([typeof WebSocket, ...process.argv.slice(2)])); process.exitCode=7; }');
  const result=run(t,[entry,'中文 测试 & 1','--limit','2']);
  assert.equal(result.status,7,result.stderr);
  const expected=browserRuntimeArgs().length ? 'function' : typeof globalThis.WebSocket;
  assert.deepEqual(JSON.parse(result.stdout),[expected,'中文 测试 & 1','--limit','2']);
});

test('手动入口只为已迁移目录寻找可读数据库的便携 Node，拒绝使用数据目录里的程序',t=>{
  const dir=mkdtempSync(join(tmpdir(),'boss-node-choice-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={BOSS_JOB_HOME:join(dir,'资料'),LOCALAPPDATA:join(dir,'本地')};
  const tools=join(env.LOCALAPPDATA,'BossAgentTools');
  const usable=join(tools,'node','node.exe');
  mkdirSync(env.BOSS_JOB_HOME);
  writeFileSync(join(env.BOSS_JOB_HOME,'node.exe'),'');
  for (const folder of ['node','node-repair']) {
    mkdirSync(join(tools,folder),{recursive:true});
    writeFileSync(join(tools,folder,'node.exe'),'');
  }
  const checked=[];
  const options={env,platform:'win32',sqlite:()=>false,usable:path=>{checked.push(path);return path===usable;}};
  assert.equal(profileRuntime(options),undefined);
  writeFileSync(join(env.BOSS_JOB_HOME,'boss-agent.sqlite.ready'),'');
  assert.equal(profileRuntime({...options,sqlite:()=>true}),undefined);
  assert.equal(profileRuntime({...options,platform:'linux'}),undefined);
  assert.equal(profileRuntime(options),usable);
  assert.deepEqual(checked,[join(tools,'node-repair','node.exe'),usable]);
});
