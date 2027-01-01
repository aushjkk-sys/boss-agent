import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dateKey } from '../src/core/safety.mjs';
import { diagnosticScope, failure, readDiagnostics, readExceptionLog, record } from '../src/core/diagnostics.mjs';
import { exceptionStatus, noteException, reviewExceptions } from '../src/core/task-exceptions.mjs';
import { startWeb } from '../src/web/server.mjs';

function setup(t) {
  const BOSS_JOB_HOME = mkdtempSync(join(tmpdir(),'boss-exception-log-'));
  t.after(()=>rmSync(BOSS_JOB_HOME,{recursive:true,force:true}));
  const dir = join(BOSS_JOB_HOME,'logs');
  const file = (ago=0)=>{
    const day = new Date();
    day.setDate(day.getDate()-ago);
    return join(dir,'boss-'+dateKey(day)+'.jsonl');
  };
  return {env:{BOSS_JOB_HOME},dir,file};
}

test('按业务计数列出三类任务，区分处理结果，搜索和翻页不修改提醒或发送记录',async t=>{
  const {env,dir,file} = setup(t);
  assert.deepEqual((await readExceptionLog(env)).records,[]);
  assert.equal(existsSync(dir),false);
  for (let i=0;i<43;i++) {
    await diagnosticScope(env,'task','apply',()=>{
      failure('job.detail',new Error('底层详情失败'));
      failure('task.step',new Error('同一失败'));
      noteException(env,{exceptions:{count:0,critical:0,stopAfter:i===2 ? 1 : 3}},'详情超时 '+i);
    },{taskId:'task-'+i,company:'开发公司',title:'Java 工程师',jobId:'job-'+i});
  }
  await diagnosticScope(env,'worker','followups/next',()=>{
    noteException(env,{},'收件人不明',{critical:true});
  },{runId:'r-hr',bossName:'陈经理',bossId:'boss-42'});
  await diagnosticScope(env,'web','applications/next',()=>{
    noteException(env,{},'单岗 AI 判断失败');
  },{runId:'r-apply',company:'甲乙'});
  await diagnosticScope(env,'web','applications/next',()=>{
    record('job.filtered','skip',{reason:'正常筛除'});
    failure('unrelated',new Error('没有进入异常计数的错误'));
  });
  const before = readFileSync(file());
  const first = await readExceptionLog(env);
  assert.deepEqual(first.counts,{all:45,continue:43,threshold:1,critical:1});
  assert.equal(first.records.length,20);
  assert.equal(first.records[0].kind,'applications');
  assert.equal(first.records[1].kind,'followups');
  assert.equal(first.records[2].kind,'tasks');
  assert.doesNotMatch(JSON.stringify(first.records),/stack|底层详情失败|正常筛除/);
  const second = await readExceptionLog(env,{page:2});
  const third = await readExceptionLog(env,{page:99});
  assert.equal(third.page,3);
  assert.deepEqual([...first.records,...second.records,...third.records].slice(2).map(x=>x.jobId),
    Array.from({length:43},(_,i)=>'job-'+(42-i)));
  for (const query of ['陈经理','BOSS-42','r-hr','收件人',first.records[1].trace]) {
    const filtered = await readExceptionLog(env,{query,kind:'followups'});
    assert.deepEqual(filtered.records,[first.records[1]]);
  }
  const stopped = await readExceptionLog(env,{query:' JAVA ',outcome:'threshold'});
  assert.equal(stopped.matches,1);
  assert.equal(stopped.counts.all,43);
  assert.equal(stopped.records[0].taskId,'task-2');
  assert.equal(exceptionStatus(env).unread,45);
  reviewExceptions(env,{total:45});
  assert.equal((await readExceptionLog(env)).matches,45);
  assert.deepEqual(readFileSync(file()),before);
});

test('投递前的安全验证可从异常日志筛选和追踪，多窗口轮询与登录只记录一次，不计任务失败',async t=>{
  const {env} = setup(t);
  let connectionState='verify';
  const state=async()=>({devtoolsAlive:true,connectionState,loggedIn:connectionState==='signedIn'});
  const server=await startWeb({port:0,env,handlers:{boss_doctor:state,boss_login:state}});
  t.after(()=>server.close());
  async function call(route,body={}) {
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+route,{
      method:'POST',headers:{'content-type':'application/json','x-boss-local':'1'},body:JSON.stringify(body)});
    assert.equal(r.status,200);
    return r.json();
  }
  await Promise.all([call('connection'),call('connection')]);
  await call('login');
  connectionState='disconnected';
  await call('connection');
  connectionState='verify';
  await call('connection');
  const logs=await call('exceptions/log',{kind:'verification',outcome:'critical',query:'安全验证'});
  assert.deepEqual(logs.counts,{all:1,continue:0,threshold:0,critical:1});
  assert.equal(logs.status.unread,0);
  assert.equal((await call('exceptions/log',{kind:'tasks'})).matches,0);
  const detail=await call('diagnostics',{trace:logs.records[0].trace,retained:true});
  assert.deepEqual(detail.records.map(row=>row.stage),['platform.verification']);
  assert.match(detail.records[0].reason,/专用窗口/);
  connectionState='signedIn';
  await call('connection');
  connectionState='verify';
  await call('login');
  assert.equal((await call('exceptions/log')).matches,2);
  assert.equal(exceptionStatus(env).total,0);
});

test('本机日期范围、损坏行和其他文件不影响查询，跳过硬链接',async t=>{
  const {env,file,dir} = setup(t);
  mkdirSync(dir);
  const row = {schema:1,at:new Date().toISOString(),trace:'ab',operation:'search',source:'task',
    stage:'task.exception',status:'info',result:'continue'};
  for (const ago of [0,6,7,13,14,-1]) writeFileSync(file(ago),JSON.stringify({...row,reason:String(ago)})+'\n');
  appendFileSync(file(),'{"stage":"task.exception"\n');
  const unrelated = join(dir,'other.jsonl');
  writeFileSync(unrelated,JSON.stringify(row));
  linkSync(unrelated,file(2));
  for (const [days,expected] of [[1,['0']],[7,['0','6']],[14,['0','6','7','13']]]) {
    const data = await readExceptionLog(env,{days});
    assert.deepEqual(data.records.map(r=>r.reason),expected);
    assert.equal(data.skipped,1);
  }
});

test('Web 支持查看超过最近 4 MB 的异常和完整操作，限制参数且不写入自查日志',async t=>{
  const {env,file} = setup(t);
  const server = await startWeb({port:0,env,handlers:{}});
  t.after(()=>server.close());
  const run = {};
  await diagnosticScope(env,'web','followups/next',()=>{
    failure('followup.send',new Error('早期错误'));
    noteException(env,run,'发送失败');
  });
  const trace = run.exceptions.trace;
  appendFileSync(file(),('{"noise":"'+'a'.repeat(1024)+'"}\n').repeat(4100));
  assert.equal(readDiagnostics(env,{trace}).records.length,0);
  const before = readFileSync(file());
  async function call(body,status=200,path='exceptions/log') {
    const r = await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:'POST',headers:{'content-type':'application/json','x-boss-local':'1'},body:JSON.stringify(body)});
    assert.equal(r.status,status);
    return r.json();
  }
  const result = await call({days:14,query:'发送'});
  assert.equal(result.status.unread,1);
  assert.equal(result.records[0].trace,trace);
  const detail = await call({trace,retained:true},200,'diagnostics');
  assert.deepEqual(detail.records.map(row=>row.stage),['task.exception','followup.send','start']);
  assert.equal(detail.records[1].error,'早期错误');
  assert.equal(detail.truncated,false);
  for (const invalid of [{page:-1},{page:0.5},{kind:'bad'},{days:15},{outcome:'all'},{query:[]},{query:'a'.repeat(201)}]) {
    await call(invalid,400);
  }
  await call({trace:'aa',retained:true},400,'diagnostics');
  assert.deepEqual(readFileSync(file()),before);
});
