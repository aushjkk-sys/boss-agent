import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diagnosticScope, failure, identify, identifyJob, readDiagnostics, record } from '../src/core/diagnostics.mjs';
import { dateKey } from '../src/core/safety.mjs';
import { deliverySummary } from '../src/web/diagnostics.js';

test('排查页面展示文字进度、图片未启动，旧版只有选图标识时不猜图片结果',()=>{
  const row={stage:'apply.failed',status:'pending',error:'首聊未确认',hasImage:true};
  assert.doesNotMatch(deliverySummary(row,[row]),/图片/);
  const stopped={stage:'greeting.stopped',greetingAttempted:false,confirmed:0,total:2};
  const image={stage:'image.notStarted'};
  assert.match(deliverySummary(row,[row,image,stopped]),/尚未尝试发送。未启动图片发送。请检查 BOSS 原会话/);
  assert.match(deliverySummary(row,[row,image,{...stopped,greetingAttempted:true,confirmed:1}]),/1\/2 条。未启动图片发送/);
  const second = {...stopped,greetingAttempted:true,confirmed:1,attemptedCount:2};
  assert.match(deliverySummary(row,[row,second]),/第 2 条已尝试发送，未收到确认/);
  assert.match(deliverySummary(row,[row,{...second,attemptedCount:1}]),/第 2 条未开始/);
  assert.doesNotMatch(deliverySummary({...row,jobId:'a'},[{...image,jobId:'b'}]),/图片/);
  assert.match(deliverySummary({stage:'followup.send',confirmed:1,total:3,imageStatus:'not_started'},[]),
    /1\/3 条.*第 2 条文字待核实.*未启动图片发送/);
  assert.match(deliverySummary({stage:'followup.send',confirmed:2,total:3,imageStatus:'pending',hasImage:true},[]),
    /2\/3 条.*核对原会话中的图片/);
  assert.match(deliverySummary(row,[{stage:'image.afterContact',imageStatus:'pending'},
    {stage:'greeting.receipt',status:'ok',confirmed:2,total:2}]),/2\/2 条.*只需核对原会话中的图片/);
});

test('排查摘要把差异和只读补查结果关联到同一岗位、同一条消息，区分跳过本岗和整批停止',()=>{
  const jobId='a',row={jobId,stage:'apply.failed',status:'pending',error:'组合发送中断',attemptedCount:2,confirmed:1,total:2};
  const conflict={jobId,stage:'greeting.inbox',result:'mismatch',step:2,mid:'103',reason:'消息列表摘要与发送内容不同'};
  const proof={jobId,stage:'greeting.reconcile',mid:'103',step:2,history:'missing'};
  const events=[row,{jobId,stage:'task.receiptPending'},{...conflict,step:1,reason:'其他步骤'},
    {...conflict,jobId:'b',reason:'其他岗位'},{...proof,mid:'102',history:'matched'},proof,conflict];
  const text=deliverySummary(row,events);
  assert.match(text,/本岗已标记待核实.*第 2 条消息列表摘要.*服务器历史暂缺该消息.*文字已确认 1\/2.*勿补发/);
  assert.doesNotMatch(text,/其他步骤|其他岗位|通过|组合发送中断/);
  assert.match(deliverySummary({...row,stage:'apply.receipt'},[conflict,{...proof,history:'matched'}]),/服务器原文核对通过/);
});

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),'boss-log-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  return {env:{BOSS_JOB_HOME:home},dir:join(home,'logs')};
}

test('并发任务隔离上下文，保留业务原文、根因和操作编号，只记录声明的字段',async t=>{
  const {env} = fixture(t);
  await Promise.all(['A','B'].map(key => diagnosticScope(env,'web','apply',async ()=>{
    identify({runId:'run-'+key,headers:'private-headers'});
    identifyJob({id:key,bossId:'hr-'+key,bossName:'林先生',company:'两字',title:'智能体研发',securityId:'private-token'});
    await new Promise(resolve=>setImmediate(resolve));
    record('apply.click','ok',{count:1,cookie:'private-cookie'});
    failure('apply.receipt',Object.assign(new Error(key+' 聊天连接异常',{cause:new Error('www.example.org')}),{code:'ECONNRESET'}),{pending:true});
  })));
  const data = readDiagnostics(env,{errorsOnly:true});
  assert.equal(data.records.length,2);
  assert.equal(new Set(data.records.map(r=>r.trace)).size,2);
  for (const r of data.records) {
    assert.equal(r.bossId,'hr-'+r.jobId);
    assert.equal(r.error,r.jobId+' 聊天连接异常');
    assert.equal(r.runId,'run-'+r.jobId);
    assert.equal(r.bossName,'林先生');
    assert.equal(r.company,'两字');
    assert.equal(r.code,'connection');
    assert.equal(r.errorCode,'ECONNRESET');
    assert.equal(r.status,'pending');
    assert.match(r.stack,/diagnostics.test/);
    assert.match(r.advice,/禁止自动补发/);
    assert.equal(r.cause,'www.example.org');
    const scoped = readDiagnostics(env,{trace:r.trace.slice(0,8)}).records;
    assert.deepEqual(scoped.map(x=>x.stage),['apply.receipt','apply.click','start']);
    assert.ok(scoped.every(x=>x.trace===r.trace));
    assert.equal(readDiagnostics(env,{runId:r.runId}).records.length,2);
  }
  assert.doesNotMatch(JSON.stringify(readDiagnostics(env)),/private-/);
});

test('按本机日期轮转，只清理过期诊断文件，容忍半行和无关 JSON，读取不生成日志',async t=>{
  const {env,dir} = fixture(t);
  assert.deepEqual(readDiagnostics(env).records,[]);
  assert.equal(existsSync(dir),false);
  mkdirSync(dir);
  for (const name of ['boss-2000-01-01.jsonl','audit.jsonl','boss-2000-01-01.jsonl.copy']) writeFileSync(join(dir,name),'');
  await diagnosticScope(env,'cli','search',async ()=>{
    identifyJob({id:'old',title:'old title'});
    identifyJob({id:'new'});
    record('search.filtered','ok',{counts:{scanned:15,invalid:'text'}});
  });
  const name = 'boss-'+dateKey()+'.jsonl';
  assert.deepEqual(readdirSync(dir).sort(),['audit.jsonl','boss-2000-01-01.jsonl.copy',name].sort());
  appendFileSync(join(dir,name),'{}\n{"unfinished"');
  const data = readDiagnostics(env,{limit:2});
  assert.equal(data.truncated,true);
  assert.equal(data.skipped,2);
  assert.equal(data.records.length,2);
  assert.equal(data.records[0].jobId,'new');
  assert.equal(data.records[0].title,undefined);
  assert.deepEqual(data.records[1].counts,{scanned:15});
  assert.equal(data.retentionDays,14);
});

test('日志写入失败不会改变业务结果和抛出的错误，轮询成功保持安静',async t=>{
  const {env,dir} = fixture(t);
  await diagnosticScope(env,'web','state',()=>true,{quiet:true});
  assert.equal(existsSync(dir),false);
  writeFileSync(dir,'occupied');
  assert.equal(await diagnosticScope(env,'task','apply',()=>42),42);
  const original = new Error('original error');
  await assert.rejects(diagnosticScope(env,'task','apply',()=>{throw original;}),err=>err===original);
  const result = readDiagnostics(env);
  assert.ok(result.readError && result.writeError);
  assert.deepEqual(result.records,[]);
});

test('只按日志保留期限清理本工具的弹窗记录，保留其他图片和当日证据',async t=>{
  const {env,dir}=fixture(t);
  const notices=join(dir,'notices');
  mkdirSync(notices,{recursive:true});
  const suffix='-62ad287f-9b42-4000-aadb-7345f5ded5bb';
  for(const name of ['2000-01-01'+suffix+'.png','2000-01-01'+suffix+'.json',dateKey()+suffix+'.png','2000-01-01-family.png']) {
    writeFileSync(join(notices,name),'test');
  }
  await diagnosticScope(env,'task','apply',async()=>{});
  assert.deepEqual(readdirSync(notices).sort(),['2000-01-01-family.png',dateKey()+suffix+'.png']);
});

test('分类平台提示、会话、网络和选图故障，单独的警告不吞掉后续异常',async t=>{
  const {env} = fixture(t);
  for (const [text,code] of [['BOSS 安全验证','platform_verification'],['沟通人数上限','platform_limit'],
    ['登录过期','session'],['图片选择器不可用','image_picker'],['CDP timeout','timeout'],['AI 服务异常','ai']]) {
    await assert.rejects(diagnosticScope(env,'task','apply',async ()=>{
      failure('network',new Error('警告'),{warning:true});
      throw new Error(text);
    }));
    const [error,warning] = readDiagnostics(env,{errorsOnly:true,limit:2}).records;
    assert.equal(error.code,code);
    assert.ok(error.advice);
    assert.equal(warning.status,'warn');
    assert.equal(error.trace,warning.trace);
  }
});
