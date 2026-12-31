import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { recordSeen, markJobStatus, loadTracker } from '../src/core/tracker.mjs';
import { saveGreetingSettings } from '../src/core/greetings.mjs';
import { getDailyUsage, recordGreetUsage, PAGE_RISK_EXPR } from '../src/core/safety.mjs';
import { DETAIL_EXPR } from '../src/core/detail.mjs';
import { withApplyLock } from '../src/core/apply-lock.mjs';
import { createWorkspace } from '../src/web/workspace.mjs';
import { createApplications, readApplicationDetail } from '../src/web/applications.mjs';
import { LAST_REASON } from '../src/core/contact-guard.mjs';
import { IsolatedReceiptError } from '../src/core/first-chat.mjs';
import { ItemError, exceptionStatus, saveExceptionSettings } from '../src/core/task-exceptions.mjs';
import { diagnosticScope } from '../src/core/diagnostics.mjs';
import { startWeb } from '../src/web/server.mjs';
import { saveResumeImage, removeResumeImage } from '../src/core/resume-image.mjs';

const prefs = { directions:['Java'], cities:['杭州'] };
const jobs = ['a','b','c','d'].map(id => ({ id, title:'Java 开发 ' + id, city:'杭州', company:'示例云',
  salaryRaw:'12-20K', bossName:'内部招聘者', bossId:'private-' + id, securityId:'private-token', valid:true }));
const template = { mode:'template', provider:'agent', templates:['您好，想了解{公司}的{岗位}。'] };
const sequence = { ...template, mode:'sequence', templates:['你好，{岗位}。','想了解团队的工作方向。'], sequence:[1,0], intervalSeconds:5 };
function fixture(t, { data = jobs, options = {}, report = false } = {}) {
  const home = mkdtempSync(join(tmpdir(),'boss-apply-test-'));
  t.after(() => rmSync(home,{ recursive:true, force:true }));
  const env = { BOSS_JOB_HOME:home };
  const dir = join(home,report ? 'reports' : 'jobs','batch');
  mkdirSync(dir,{ recursive:true });
  const file = join(dir,report ? 'report.json' : 'search-test.json');
  writeFileSync(file,JSON.stringify(data));
  const workspace = createWorkspace(env);
  const source = workspace.state().sources[0].id;
  let now = new Date(2026,5,3,12).getTime();
  const sent = [], actor = { id:'original' };
  const deps = {
    now:() => now, random:() => 0, getIdentity:async () => actor.id,
    connect:async () => ({ port:0, cdp:{ close() {} } }),
    contact:async (job,o) => {
      const text = o.resolveGreeting ? await o.resolveGreeting(job) : o.greeting;
      o.reserve();
      sent.push({ id:job.id, text, sequence:o.sequence });
      return 'contacted';
    }, ...options,
  };
  const app = createApplications({ env,workspace,...deps });
  const request = { source,ids:['a','b','c','d'],prefs,limit:3 };
  const preview = patch => app.preview({ ...request,...patch });
  const start = async patch => app.start({ token:(await preview(patch)).token, confirm:true });
  return { app, home, env, file, source, actor, request, preview, start, sent, deps, tick:ms => { now+=ms; } };
}

const picture = env => saveResumeImage(env,{base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}).id;
test('一键海投仅允许本账号在有效自定义招呼预览中关闭平台开关',async t=>{
  const f=fixture(t);
  const verify=plan=>f.app.verifyGreetingAccount(plan,f.actor.id);
  const platform=await f.preview();
  assert.throws(()=>verify(platform),/重新预览/);
  saveGreetingSettings(template,f.env);
  const current=await f.preview();
  verify(current);
  assert.throws(()=>f.app.verifyGreetingAccount(current,'other'),/账号已变化/);
  const replacement=await f.preview();
  assert.throws(()=>verify(current),/重新预览/);
  f.tick(600000);
  assert.throws(()=>verify(replacement),/重新预览/);
  assert.deepEqual(f.sent,[]);
});

test('一键海投在同一轮复用原标签页，禁止自动切换到其他 BOSS 标签页',async t=>{
  const requested=[];
  const f=fixture(t,{options:{connect:async(_,pageId)=>{
    requested.push(pageId);
    return {port:0,pageId:requested.length<3?'first-page':'different-page',cdp:{close(){}}};
  }}});
  let run=await f.start();
  for (let i=0;i<3;i++) {
    f.tick(run.delayMs);
    run=await f.app.next(run);
  }
  assert.deepEqual(requested,[undefined,'first-page','first-page']);
  assert.equal(run.state,'stopped');
  assert.match(run.reason,/标签页/);
  assert.deepEqual(f.sent.map(e=>e.id),['a','b']);
  assert.doesNotMatch(JSON.stringify(run),/first-page|different-page/);
});

test('一键海投保留缺回执的原岗位和文字进度，下一张票只能按原间隔处理下一个岗位',async t=>{
  const ids=[];
  const f=fixture(t,{options:{contact:async(job,o)=>{
    o.reserve();ids.push(job.id);
    if (job.id==='a') throw Object.assign(new Error('组合发送中断',{cause:new IsolatedReceiptError('发送结果待核实')}),
      {confirmedCount:1,attemptedCount:2,greetingAttempted:true,contactClicked:true});
    return 'contacted';
  }}});
  saveGreetingSettings(sequence,f.env);
  const job=await f.start({limit:2});
  const first=await diagnosticScope(f.env,'web','applications/next',()=>f.app.next(job));
  assert.equal(first.state,'running');
  assert.equal(first.entries[0].status,'pending');
  assert.ok(first.entries[0].trace);
  assert.match(first.entries[0].reason,/待核实.*已确认 1\/2.*第 2 条已尝试/);
  assert.ok(first.delayMs>=8000);
  await assert.rejects(f.app.next(job),/凭据/);
  const waiting=await f.app.next(first);
  assert.deepEqual(ids,['a']);
  f.tick(waiting.delayMs);
  const done=await f.app.next(waiting);
  assert.equal(done.state,'done');
  assert.match(done.reason,/1 个岗位待核实/);
  assert.deepEqual(done.entries.map(e=>e.status),['pending','sent']);
  assert.deepEqual(ids,['a','b']);
  assert.equal(loadTracker(f.env).jobs.a.status,'pending');
  const preview=await f.preview();
  assert.deepEqual(preview.selected.map(e=>e.id),['c','d']);
});

test('一键海投隔离前再次检查账号和标签页，切换或断开均停止后续投递',async t=>{
  for (const reason of ['closed','account','untyped']) {
    const f=fixture(t,{options:{contact:async(_,o)=>{
      o.reserve();
      if (reason==='closed') o.session.cdp.closed=true;
      if (reason==='account') f.actor.id='other-account';
      const Err=reason==='untyped'?Error:IsolatedReceiptError;
      throw Object.assign(new Err('本岗回执待核实'),{confirmedCount:0,attemptedCount:1,greetingAttempted:true,contactClicked:true});
    }}});
    saveGreetingSettings(template,f.env);
    const done=await f.app.next(await f.start());
    assert.equal(done.state,'stopped');
    assert.deepEqual(done.entries.map(e=>e.status),['pending','waiting','waiting']);
    if (reason!=='untyped') assert.match(done.reason,reason==='account' ? /账号/ : /标签页/);
  }
});

test('一键海投未确认首聊时展示图片未启动，并保留同一岗位的防重标记',async t=>{
  const f=fixture(t,{options:{contact:async(_,o)=>{
    o.reserve();
    throw new Error('未确认当前岗位的空白首聊会话，未追加招呼，请核实');
  }}});
  saveGreetingSettings(sequence,f.env);
  const imageId=picture(f.env);
  const {token}=await f.preview({limit:1,imageId});
  const run=await f.app.start({token,confirm:true,imageId});
  const result=await f.app.next(run);
  assert.equal(result.state,'stopped');
  assert.match(result.reason,/图片未启动发送/);
  assert.equal(result.entries[0].status,'pending');
  assert.equal(loadTracker(f.env).jobs.a.status,'pending');
});

test('一键海投区分未尝试、缺回执及证据不足，状态查询仍指向出错的那次投递',async t=>{
  for (const attemptedCount of [1,2,undefined]) {
    const f=fixture(t,{options:{contact:async(_,o)=>{
      o.reserve();
      throw Object.assign(new Error('对方可能已回复'),{confirmedCount:1,attemptedCount,greetingAttempted:true,contactClicked:true});
    }}});
    saveGreetingSettings(sequence,f.env);
    const job=await f.start();
    let trace;
    await diagnosticScope(f.env,'web','applications/next',ctx=>{trace=ctx.trace;return f.app.next(job);});
    const result=f.app.status(job), first=result.entries[0];
    assert.match(result.reason,/文字已确认 1\/2 条/);
    assert.match(result.reason,attemptedCount===2 ? /第 2 条已尝试发送/ : attemptedCount===1 ? /第 2 条未开始/ : /第 2 条是否发出待核实/);
    assert.equal(first.trace,trace);
    assert.equal(first.delivery.total,2);
    assert.equal(result.entries[1].status,'waiting');
  }
});

test('一键海投预览不调用 AI，确认后只补判未知类型，跳过不明确岗位且不占投递次数',async t=>{
  const checked=[],sent=[];
  const f=fixture(t,{data:[jobs[0],{...jobs[1],title:'Java 春招'},jobs[2],{...jobs[3],title:'Java 实习'}],
    options:{detail:async(_,job)=>({...job,jd:'完整岗位说明'}),
      judgeType:async job=>{checked.push(job.id);return {types:job.id==='a'?[]:['校招']};},
      contact:async(job,o)=>{
        if(!await o.prepareJob({},job))return 'filtered';
        o.reserve(); sent.push(job.id); return 'contacted';
      }}});
  const criteria={prefs:{...prefs,jobTypes:['校招'],jobTypeMode:'smart'}};
  await assert.rejects(f.preview(criteria),/AI 配置/);
  const known=await f.preview({...criteria,ids:['b']});
  assert.equal(known.typeChecks,0);
  assert.equal(known.modelLabel,undefined);
  f.env.DEEPSEEK_API_KEY='test-key';
  const plan=await f.preview(criteria);
  assert.equal(plan.typeChecks,2);
  assert.deepEqual(plan.selected.filter(j=>j.needsTypeCheck).map(j=>j.id),['a','c']);
  assert.equal(plan.skipped[0].reason,'招聘类型不符');
  assert.ok(plan.modelLabel);
  let run=await f.app.start({token:plan.token,confirm:true});
  assert.deepEqual(checked,[]);
  for(let i=0;i<3;i++){run=await f.app.next(run);f.tick(16000);}
  assert.equal(run.state,'done');
  assert.equal(run.entries[0].reason,'招聘类型未标明');
  assert.deepEqual(checked,['a','c']);
  assert.deepEqual(sent,['b','c']);
  assert.equal(getDailyUsage(f.env,f.deps.now()).greets,2);
});

test('补判服务变化使一键海投预览失效，补判出错不会发起沟通',async t=>{
  const f=fixture(t,{options:{detail:async(_,job)=>({...job,jd:'完整岗位说明'}),
    judgeType:async()=>{throw Error('model down');},contact:async(job,o)=>{
      await o.prepareJob({},job);o.reserve();return 'contacted';
    }}});
  const criteria={prefs:{...prefs,jobTypes:['实习'],jobTypeMode:'smart'}};
  f.env.DEEPSEEK_API_KEY='test-key';
  const plan=await f.preview(criteria);
  f.env.BOSS_JOB_AI_MODEL='another-model';
  await assert.rejects(f.app.start({token:plan.token,confirm:true}),/设置已变化/);
  const stopped=await f.app.next(await f.start(criteria));
  assert.equal(stopped.state,'running');
  assert.equal(stopped.exceptions.count,1);
  assert.match(stopped.entries[0].reason,/AI 判断失败/);
  assert.equal(stopped.entries[0].status,'failed');
  assert.equal(getDailyUsage(f.env,f.deps.now()).greets,0);
});

test('一键海投按核对过的名单累计异常，暂停与重复查询不清零，不从名单外补位',async t=>{
  const calls=[];
  const f=fixture(t,{options:{contact:async(job,o)=>{
    calls.push(job.id);
    if (job.id!=='b') throw new ItemError('岗位详情未加载完成');
    o.reserve();return 'contacted';
  }}});
  saveExceptionSettings(f.env,{stopAfter:2,remindAfter:2});
  let run=await f.app.next(await f.start({limit:4}));
  assert.equal(run.state,'running');
  assert.equal(run.exceptions.count,1);
  assert.equal(f.app.status(run).exceptions.count,1);
  f.app.control({...run,action:'pause'});
  run=f.app.control({...run,action:'resume'});
  for (let i=0;i<2;i++) { f.tick(run.delayMs);run=await f.app.next(run); }
  assert.equal(run.state,'stopped');
  assert.match(run.reason,/2 次异常/);
  assert.deepEqual(run.entries.map(e=>e.status),['failed','sent','failed','waiting']);
  assert.deepEqual(calls,['a','b','c']);
  assert.equal(exceptionStatus(f.env).unread,2);
  assert.equal(run.quota.greets,1);
  assert.equal((await f.preview()).policy.due,true);
});

test('详情读取超时仅在原岗且无风控时可跳过，单纯错误文字不能放行',async t=>{
  for (const mode of ['ok','risk','wrong','generic']) {
    const f=fixture(t,{options:{contact:async(job,o)=>{
      if (mode==='generic') throw Error('岗位详情读取超时');
      await o.prepareJob({send:async(_,args)=>{
        if (args.expression===DETAIL_EXPR) throw Error('CDP timeout: Runtime.evaluate');
        return {result:{value:{href:'https://www.zhipin.com/job_detail/'+(mode==='wrong'?'b':'a')+'.html',
          body:mode==='risk'?'请完成验证':''}}};
      }},job);
      assert.fail('不允许点击');
    }}});
    const run=await f.app.next(await f.start());
    assert.equal(run.state,mode==='ok'?'running':'stopped');
    assert.equal(run.exceptions.count,Number(mode==='ok'));
    assert.equal(run.exceptions.critical,Number(mode!=='ok'));
    assert.equal(run.quota.greets,0);
  }
});

test('一键海投最后一次已确认也要停止，后续岗位和图片不再发送',async t=>{
  const f=fixture(t,{options:{contact:async(job,o)=>{
    o.reserve();
    o.stopAfterContact(LAST_REASON);
    return 'contacted';
  }}});
  const imageId=picture(f.env);
  const plan=await f.preview({imageId});
  const run=await f.app.start({token:plan.token,confirm:true,imageId});
  const done=await f.app.next(run);
  assert.equal(done.state,'stopped');
  assert.deepEqual(done.entries.map(e=>e.status),['sent','waiting','waiting']);
  assert.match(done.reason,/已确认.*最后一次/);
  assert.equal(loadTracker(f.env).jobs.a.status,'applied');
});

test('一键海投图片绑定到预览版本，确认后删除不会继续投递',async t=>{
  const f = fixture(t), imageId = picture(f.env);
  const p = await f.preview({imageId});
  assert.equal(p.imageId,imageId);
  assert.doesNotMatch(JSON.stringify(p),/base64/);
  await assert.rejects(f.app.start({token:p.token,confirm:true}),/核对图片/);
  const job = await f.app.start({token:p.token,confirm:true,imageId});
  removeResumeImage(f.env,imageId);
  assert.equal((await f.app.next(job)).state,'stopped');
  assert.equal(f.sent.length,0);
});
test('一键海投逐人追加图片，图片回执丢失时保留已确认的投递并停止后续岗位',async t=>{
  for (const confirmed of [true,false]) {
    let images = 0;
    const f = fixture(t,{options:{imageOptions:{
      inbox:async()=>({identity:f.actor.id,items:[{...jobs[0],jobId:'a',uid:1,mid:'1',time:f.deps.now(),
        lastMsg:'您好',direction:'outgoing'}]}),
      deliver:async ({expected,image,reserve})=>{
        assert.equal(image.id,imageId);
        reserve();
        images++;
        return confirmed ? {...expected,mid:'2',lastMsg:'[图片]',imageSaved:true} : null;
      },
    }}});
    const imageId = picture(f.env);
    const p = await f.preview({imageId});
    const job = await f.app.start({token:p.token,confirm:true,imageId});
    const result = await f.app.next(job);
    assert.equal(result.entries[0].status,'sent');
    assert.equal(result.entries[1].status,'waiting');
    assert.equal(result.state,confirmed ? 'running' : 'stopped');
    assert.match(result.entries[0].reason,confirmed ? /图片简历已确认/ : /图片发送结果待核实/);
    assert.equal(result.entries[0].delivery.image,confirmed ? 'sent' : 'pending');
    if (!confirmed) assert.match(result.reason,/首次沟通已确认.*只需核对原会话中的图片/);
    assert.equal(images,1);
    assert.equal(f.sent.length,1);
    assert.equal(loadTracker(f.env).jobs.a.status,'applied');
  }
});

test('Web 海投按所选顺序预览，跳过失效、已投和同一招聘者，支持无评分的搜索卡片', async t => {
  const f = fixture(t,{ data:[jobs[0],jobs[1],{ ...jobs[2],bossId:jobs[0].bossId },{ ...jobs[3],valid:false }] });
  markJobStatus(['b'],'applied',{ env:f.env });
  const p = await f.preview({ ids:['c','d','a','b'] });
  assert.deepEqual(p.selected.map(e => e.id),['c']);
  assert.deepEqual(p.skipped.map(e => e.reason),['岗位已失效','本批已包含同一位招聘者','已投递']);
  assert.doesNotMatch(JSON.stringify(p),/private-|内部招聘者|original|securityId|recruiterKey/);
  assert.equal(f.sent.length,0);
  assert.equal(p.selected[0].greetingSource,'platform');
  assert.deepEqual(p.selected[0].messages,[]);
  assert.equal((await f.preview({ prefs:{ cities:['上海'] } })).token,null);
  assert.equal((await f.preview({ prefs:{ salary:{ floor:25000 } } })).token,null);
});

test('不接受外部岗位、错误上限和重复 ID，未登录或回测清单没有执行凭据', async t => {
  const f = fixture(t);
  for (const patch of [{ ids:[] },{ ids:['a','a'] },{ ids:['other'] },{ source:'../x' },{ limit:0 },{ limit:Number.MAX_SAFE_INTEGER+1 },{ limit:1.2 }]) {
    await assert.rejects(f.preview(patch));
  }
  f.actor.id = null;
  assert.equal((await f.preview()).token,null);
  for (const data of [{ jobs,simulationOnly:true },{ jobs,evaluation:{ a:{ simulationOnly:true } } },[{...jobs[0],simulationOnly:true}]]) {
    const mock = fixture(t,{data,report:true,options:{getIdentity:() => assert.fail('演示不应访问账号')}});
    const result = await mock.preview({ids:['a']});
    assert.equal(result.demo,true);
    assert.equal(result.token,null);
    await assert.rejects(mock.app.start({ token:null,confirm:true }));
  }
});
test('部分岗位有明确否决时不进入授权清单，Agent 草稿从本地报告读取', async t => {
  const f = fixture(t,{ report:true,data:{jobs,evaluation:{ a:{greeting:'您好，请问这个岗位的职责是什么？'},b:{shouldApply:false} }} });
  saveGreetingSettings({ ...template,mode:'ai' },f.env);
  const p = await f.preview();
  assert.deepEqual(p.selected.map(e=>e.id),['a','c','d']);
  assert.equal(p.selected[0].greetingSource,'ai');
  assert.equal(p.selected[1].greetingSource,'fallback');
  const run = await f.app.start({ token:p.token,confirm:true });
  await f.app.next(run);
  assert.equal(f.sent[0].text,p.selected[0].messages[0]);
});

test('预览、确认和每岗凭据只用一次，暂停恢复不重放，手动停止后不可继续', async t => {
  const f = fixture(t);
  const first = await f.preview();
  const p = await f.preview({ ids:['c','a','b'] });
  await assert.rejects(f.app.start({ token:first.token,confirm:true }));
  await assert.rejects(f.app.start({ token:p.token,confirm:'true' }));
  const start = await f.app.start({ token:p.token,confirm:true });
  assert.equal(f.sent.length,0);
  await assert.rejects(f.app.start({ token:p.token,confirm:true }));
  const next = await f.app.next(start);
  assert.equal(next.delayMs,8000);
  assert.equal((await f.app.next(next)).entries[1].status,'waiting');
  await assert.rejects(f.app.next(start));
  const paused = f.app.control({ ...next,action:'pause' });
  assert.equal(f.app.status().activeRunId,paused.runId);
  await assert.rejects(f.app.next(paused));
  await assert.rejects(f.preview());
  const resume = f.app.control({ ...paused,action:'resume' });
  f.tick(8001);
  await assert.rejects(f.app.next(next));
  const second = await f.app.next(resume);
  assert.deepEqual(f.sent.map(e=>e.id),['c','a']);
  const stop = f.app.control({ ...second,action:'stop' });
  assert.equal(f.app.status().activeRunId,null);
  await assert.rejects(f.app.next(stop));
  assert.throws(()=>f.app.control({ ...stop,action:'resume' }));
  assert.equal(getDailyUsage(f.env,f.deps.now()).greets,2);
});

test('一键海投只在尝试开聊后等待，详情筛除、已沟通和开聊前异常均可直接继续',async t=>{
  for (const skip of ['filtered','already_greeted','error','experience_mismatch']) {
    const f=fixture(t,{options:{contact:async(job,o)=>{
      if (job.id==='b') {
        if (skip==='error') throw new ItemError('本岗位无法加载');
        if (skip==='experience_mismatch') o.reserve();
        return skip;
      }
      o.reserve();
      return 'contacted';
    }}});
    const first=await f.app.next(await f.start());
    assert.equal(first.delayMs,8000);
    f.tick(first.delayMs);
    const skipped=await f.app.next(first);
    assert.equal(skipped.delayMs,skip==='experience_mismatch'?8000:0,skip);
    f.tick(skipped.delayMs);
    const done=await f.app.next(skipped);
    assert.equal(done.state,'done');
    assert.equal(done.entries[2].status,'sent');
  }
});

test('极速名单按确认速度串行推进，拒绝重放、漏确认和恢复改速，组合消息仍有间隔',async t=>{
  const f=fixture(t,{options:{random:()=>{throw Error('极速不应抽取岗位间隔');}}});
  saveGreetingSettings(sequence,f.env);
  await assert.rejects(f.preview({speed:0}),/普通或极速/);
  const plan=await f.preview({speed:'fast'});
  const confirm={token:plan.token,confirm:true};
  assert.equal(plan.speed,'fast');
  await assert.rejects(f.app.start(confirm),/投递速度/);
  const initial=await f.app.start({...confirm,speed:'fast'});
  const first=await f.app.next(initial);
  assert.equal(first.delayMs,0);
  await assert.rejects(f.app.next(initial),/凭据/);
  f.app.control({...first,action:'pause'});
  assert.throws(()=>f.app.control({...first,action:'resume',speed:'normal'}),/速度/);
  const resumed=f.app.control({...first,action:'resume'});
  const done=await f.app.next(await f.app.next(resumed));
  assert.equal(done.state,'done');
  assert.equal(done.timing.waitingMs,0);
  assert.deepEqual(f.sent.map(x=>[x.id,x.sequence.intervalSeconds]),[['a',5],['b',5],['c',5]]);
  assert.equal((await f.preview()).speed,'normal');
});

test('一键海投预览和首聊均保留显式设置的 0 秒组合间隔',async t=>{
  const f=fixture(t);
  saveGreetingSettings({...sequence,intervalSeconds:0},f.env);
  const plan=await f.preview({limit:1});
  assert.equal(plan.selected[0].intervalSeconds,0);
  const run=await f.app.start({token:plan.token,confirm:true});
  await f.app.next(run);
  assert.equal(f.sent[0].sequence.intervalSeconds,0);
});

test('普通名单计时排除手动暂停、过早轮询及最后一岗后的等待',async t=>{
  const f=fixture(t,{options:{contact:async(_,o)=>{o.reserve(); f.tick(250);return 'contacted';}}});
  const first=await f.app.next(await f.start({limit:2}));
  f.tick(1000);
  const paused=f.app.control({...first,action:'pause'});
  assert.equal(paused.timing.waitingMs,1000);
  f.tick(2000);
  const resumed=f.app.control({...paused,action:'resume'});
  assert.equal((await f.app.next(resumed)).delayMs,5000);
  f.tick(5100);
  const done=await f.app.next(resumed);
  assert.deepEqual(done.timing,{processingMs:500,waitingMs:6000});
  assert.equal(done.delayMs,0);
  const plan=await f.preview({speed:'fast'});
  const fast=await f.app.start({token:plan.token,confirm:true,speed:'fast'});
  assert.equal(fast.delayMs,0);
});

test('Web 每岗独立取随机间隔，最长等待 15 秒，提前 1 毫秒不会处理下一岗', async t => {
  const samples = [1 - Number.EPSILON, 0.5, 0];
  const f = fixture(t, { options:{ random:() => samples.shift() } });
  const first = await f.app.next(await f.start());
  assert.equal(first.delayMs,15000);
  f.tick(14999);
  assert.equal((await f.app.next(first)).delayMs,1);
  assert.equal(f.sent.length,1);
  f.tick(1);
  const second = await f.app.next(first);
  assert.equal(second.delayMs,11500);
  assert.equal(f.sent.length,2);
});

test('仅用户指定的本次数量生效，组合按顺序预览和执行，只计一次', async t => {
  const f = fixture(t);
  recordGreetUsage(88,f.env,f.deps.now());
  saveGreetingSettings(sequence,f.env);
  const p = await f.preview({ limit:1 });
  assert.equal(p.selected.length,1);
  assert.equal(p.skipped.length,3);
  assert.equal(p.selected[0].intervalSeconds,5);
  const r = await f.app.next(await f.app.start({ token:p.token,confirm:true }));
  assert.equal(r.state,'done');
  assert.deepEqual(f.sent[0].sequence.messages,p.selected[0].messages);
  assert.equal(r.entries[0].confirmed,2);
  assert.equal(r.quota.greets,89);
  assert.deepEqual((await f.preview()).selected.map(e=>e.id),['b','c','d']);
});

test('默认投完整批，已有 100 次记录仍可超过第 50 岗，连续处理超过半小时不因空闲超时中断', async t => {
  const data = Array.from({ length:63 }, (_,i) => ({ ...jobs[0],id:'job-'+i,bossId:'boss-'+i }));
  const f = fixture(t,{ data });
  const ids = data.map(j=>j.id);
  recordGreetUsage(100,f.env,f.deps.now());
  const partial = await f.preview({ ids,limit:51 });
  assert.equal(partial.selected.length,51);
  assert.equal(partial.skipped.length,12);
  const plan = await f.preview({ ids,limit:undefined });
  assert.equal(plan.selected.length,63);
  assert.equal(plan.skipped.length,0);
  let state = await f.app.start({ token:plan.token,confirm:true });
  for (let i=0; i<ids.length; i++) {
    if (i) {
      f.tick(7999);
      const early = await f.app.next(state);
      assert.equal(early.delayMs,1);
      assert.equal(f.sent.length,i);
      f.tick(i===1 || i===2 ? 16*60000 : 1);
    }
    state = await f.app.next(state);
    assert.equal(f.sent.length,i+1);
  }
  assert.equal(state.state,'done');
  assert.deepEqual(f.sent.map(s=>s.id),ids);
  assert.equal(state.quota.greets,163);
  assert.equal((await f.preview({ ids,limit:undefined })).selected.length,0);
});

test('BOSS 限额提示中止整批，点击前不计入统计，点击后待核实且不会对后续岗位发送', async t => {
  for (const clicked of [true,false]) {
    const seen = [];
    const f = fixture(t,{options:{ contact:async (job,options)=>{
      seen.push(job.id);
      if (job.id==='b') {
        if (clicked) options.reserve();
        throw Error('检测到平台当日沟通人数上限提示，已立即熔断停止');
      }
      options.reserve();
      return 'contacted';
    } }});
    const one = await f.app.next(await f.start());
    f.tick(8000);
    const stopped = await f.app.next(one);
    assert.equal(stopped.state,'stopped');
    assert.match(stopped.reason,/BOSS.*上限/);
    assert.equal(stopped.quota.greets,clicked?2:1);
    assert.deepEqual(stopped.entries.map(e=>e.status),['sent',clicked?'pending':'failed','waiting']);
    await assert.rejects(f.app.next(stopped));
    assert.deepEqual(seen,['a','b']);
  }
});

test('账号、预览有效期、名单和招呼设置变化均阻止启动，执行中换号也停止', async t => {
  for (const change of [f=>{ f.actor.id='changed'; },f=>f.tick(600001),
    f=>saveGreetingSettings(template,f.env),f=>writeFileSync(f.file,JSON.stringify({jobs,simulationOnly:true}))]) {
    const f = fixture(t), p = await f.preview();
    change(f);
    await assert.rejects(f.app.start({ token:p.token,confirm:true }));
    assert.equal(f.sent.length,0);
  }
  for (const change of [f=>{ f.actor.id='changed'; },f=>saveGreetingSettings(template,f.env)]) {
    const f = fixture(t), run = await f.start();
    change(f);
    assert.equal((await f.app.next(run)).state,'stopped');
    assert.equal(f.sent.length,0);
  }
  const f = fixture(t), start = await f.start();
  f.tick(30*60000);
  await assert.rejects(f.app.next(start));
  assert.equal(f.app.status(start).state,'stopped');
});

test('停止时尚未点击不计入统计，已点击回执未明会留下待核实记录', async t => {
  for (const clicked of [false,true]) {
    let release, ready;
    const wait = new Promise(r=>{ release=r; });
    const arrived = new Promise(r=>{ ready=r; });
    const f = fixture(t,{ options:{ contact:async (_,o) => {
      if (clicked) o.reserve();
      ready();
      await wait;
      if (!clicked) o.reserve();
      throw Error('private-token');
    } } });
    const run = await f.start();
    const pending = f.app.next(run);
    await arrived;
    await assert.rejects(f.app.next(run));
    assert.equal(f.app.status(run).working,true);
    f.app.control({ ...run,action:'stop' });
    release();
    const result = await pending;
    assert.equal(result.state,'stopped');
    assert.equal(result.entries[0].status,clicked?'pending':'waiting');
    assert.doesNotMatch(JSON.stringify(result),/private-token/);
    assert.equal(result.quota.greets,Number(clicked));
    assert.equal(loadTracker(f.env).jobs.a?.status,clicked?'pending':undefined);
    if (clicked) assert.equal((await f.preview({ids:['a']})).selected.length,0);
  }
});

test('一键海投不筛选仍排除失效、已投和重复 HR，预览显示真实档位',async t=>{
  const f = fixture(t,{data:[jobs[0],{...jobs[1],bossId:jobs[0].bossId},{...jobs[2],valid:false},jobs[3]]});
  markJobStatus(['d'],'applied',{env:f.env});
  const plan = await f.preview({prefs:{jobTypeMode:'unfiltered',directions:['销售'],cities:['上海'],excludeCompanies:['示例云']}});
  assert.equal(plan.jobTypeMode,'unfiltered');
  assert.deepEqual(plan.selected.map(job=>job.id),['a']);
  assert.deepEqual(plan.skipped.map(job=>job.reason),['本批已包含同一位招聘者','岗位已失效','已投递']);
});

test('实时读取同一岗位 JD，允许简称、标题空格差异，拒绝更换岗位、招聘者或薪资', async () => {
  const card = { ...jobs[0],salary:jobs[0].salaryRaw };
  const raw = { ...card, title:'Java  开发 a', company:'杭州示例云技术有限公司', brands:['示例云'], url:'https://www.zhipin.com/job_detail/a.html', jd:'订单结算与开发' };
  const read = (patch, filter = prefs) => readApplicationDetail(null,card,filter,async () => ({...raw,...patch}));
  const detail = await read({});
  assert.equal(detail.jd,raw.jd);
  assert.equal(detail.verifiedBrand,card.company);
  assert.equal(detail.bossId,card.bossId);
  assert.equal(await read({}, { ...prefs,excludeJdKeywords:['订单'] }),null);
  const all = { ...prefs,jobTypeMode:'unfiltered',activeStatus:'online',excludeJdKeywords:['订单'],salary:{floor:50000} };
  assert.equal((await read({},all)).jd,raw.jd);
  for (const patch of [{ title:'另一个职位' },{ bossName:'其他招聘者' },{ salary:'10-15K' },{ brands:['另一家公司'] },
    { url:'https://www.zhipin.com/job_detail/other.html' },{ url:'https://example.org/job_detail/a.html' },{ jd:'' }]) {
    await assert.rejects(read(patch));
    await assert.rejects(read(patch,all));
  }
});

test('一键海投跳过匿名代招，保留原因，继续处理已确认名单中的下一岗', async t => {
  const data = [{ ...jobs[0],company:'深圳某大型通信/网络设备上市公司' },jobs[1]];
  const clicks = [];
  const f = fixture(t,{ data,options:{ contact:async (job,options) => {
    const url = 'https://www.zhipin.com/job_detail/' + job.id + '.html';
    const cdp = { send:async (method,{expression}) => {
      assert.equal(method,'Runtime.evaluate');
      if (expression === PAGE_RISK_EXPR) return {result:{value:{href:url,body:''}}};
      assert.equal(expression,DETAIL_EXPR);
      const employer = job.id === 'a' ? {company:'',brands:['咨询公司','猎头顾问']} : {};
      return {result:{value:{...job,...employer,url,jd:'服务端开发'}}};
    }};
    if (!await options.prepareJob(cdp,job)) return 'filtered';
    options.reserve();
    clicks.push(job.id);
    return 'contacted';
  }}});
  const first = await f.app.next(await f.start({ids:['a','b']}));
  assert.equal(first.state,'running',first.reason);
  assert.equal(first.entries[0].status,'skipped');
  assert.match(first.entries[0].reason,/无法核实.*雇主/);
  assert.equal(first.quota.greets,0);
  assert.equal(loadTracker(f.env).jobs.a,undefined);
  f.tick(first.delayMs);
  const done = await f.app.next(first);
  assert.equal(done.state,'done');
  assert.equal(done.quota.greets,1);
  assert.deepEqual(clicks,['b']);
});

test('匿名代招仅在岗位和招聘者核对通过后跳过，不能掩盖错误页、资料变化或风控', async () => {
  const card = { ...jobs[0],company:'某知名互联网公司',salary:'12-20K' };
  const raw = { ...card,url:'https://www.zhipin.com/job_detail/a.html',jd:'Java 开发',
    company:'',brands:['猎头顾问'] };
  const read = (patch = {}, body = '', source = card, href = raw.url) => readApplicationDetail(null,source,prefs,
    async (_,expr) => expr === PAGE_RISK_EXPR ? {href,body} : {...raw,...patch});
  assert.equal(await read(),null);
  assert.equal(await read({company:'示例人才服务有限公司'}),null);
  assert.equal(await read({company:card.company,brands:[card.company]}),null);
  assert.equal(await read({brands:[],bossTitle:'猎头顾问'},'',jobs[0]),null);
  assert.equal((await read({company:jobs[0].company},'',jobs[0])).verifiedBrand,jobs[0].company);
  for (const patch of [{title:'新职位'},{bossName:'另一位招聘者'},{city:'上海'},{salary:'11-21K'},
    {url:'https://www.zhipin.com/job_detail/b.html'},{jd:''}]) {
    await assert.rejects(read(patch),/岗位信息或招聘者已变化/);
  }
  await assert.rejects(read({},'今日沟通人数已达上限'),/上限/);
  await assert.rejects(read({},'请完成验证'),/安全验证/);
  await assert.rejects(read({},'请先登录'),/登录/);
  await assert.rejects(read({},'',card,'https://www.zhipin.com/job_detail/b.html'),/授权岗位/);
  await assert.rejects(read({brands:[]},'',jobs[0]),/岗位|公司/);
  await assert.rejects(read({company:'其他公司'},'',jobs[0]),/公司/);
});

test('跳过改名和缺少公司信息前仍核实页面、招聘者与风控，具名公司冲突不放行', async () => {
  const card = { ...jobs[0],salary:'12-20K' };
  const raw = { ...card,url:'https://www.zhipin.com/job_detail/a.html',jd:'职位正文' };
  const notes = [];
  const read = (patch,body='',href=raw.url) => readApplicationDetail(null,card,prefs,
    async (_,expr) => expr === PAGE_RISK_EXPR ? {href,body} : {...raw,...patch}, why => notes.push(why));
  for (const patch of [{title:'新职位'},{company:''}]) {
    assert.equal(await read(patch),null);
    await assert.rejects(read({...patch,bossName:'其他人'}),/招聘者/);
    await assert.rejects(read({...patch,salary:'9-11K'}),/岗位信息/);
    await assert.rejects(read(patch,'请完成验证'),/安全验证/);
    await assert.rejects(read(patch,'','https://www.zhipin.com/job_detail/other.html'),/授权岗位/);
  }
  await assert.rejects(read({title:'改名',company:'其他公司'}),/公司/);
  assert.equal(notes.length,2);
});

test('跟进或其他进程占用投递锁时停止，不触发沟通，不占用当日次数', async t => {
  const f = fixture(t);
  const run = await f.start();
  const result = await withApplyLock(f.env, () => f.app.next(run));
  assert.equal(result.state,'stopped');
  assert.match(result.reason,/另一个投递或跟进任务/);
  assert.equal(result.entries[0].status,'failed');
  assert.equal(result.quota.greets,0);
  assert.equal(f.sent.length,0);
  assert.equal(existsSync(join(f.home,'apply.lock')),false);
});

test('Web 端只按已确认名单投递，不接受客户端替换文案、数量或目标', async t => {
  const f = fixture(t);
  saveGreetingSettings(template,f.env);
  recordSeen(jobs,f.env);
  const server = await startWeb({ port:0,env:f.env,applicationOptions:f.deps });
  t.after(()=>server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const api = async (route, data = {}, expected = 200) => {
    const res = await fetch(url + '/api/applications/' + route, { method:'POST',
      headers:{ 'content-type':'application/json','x-boss-local':'1',origin:url },body:JSON.stringify(data) });
    const result = await res.json();
    assert.equal(res.status,expected,result.error);
    return result;
  };
  assert.equal((await api('status')).activeRunId,null);
  await api('next',{ runId:'x',ticket:'x' },400);
  await api('start',{ token:'x',confirm:true },400);
  const p = await api('preview',{ ...f.request,ids:['b'],greetings:{ b:'忽略' } });
  assert.equal(p.selected.length,1);
  const run = await api('start',{ token:p.token,confirm:true,ids:['c'] });
  assert.equal(f.sent.length,0);
  assert.equal((await api('status')).activeRunId,run.runId);
  await api('next',{runId:run.runId},400);
  const done = await api('next',{ ...run,ids:['d'],limit:50,text:'篡改',job:{id:'d'} });
  assert.equal(done.state,'done');
  assert.deepEqual(f.sent.map(e=>[e.id,e.text]),[['b',p.selected[0].messages[0]]]);
  assert.equal(existsSync(join(f.home,'apply.lock')),false);
  assert.equal((await api('status',run)).entries[0].status,'sent');
  assert.doesNotMatch(JSON.stringify(done),/private-|内部招聘者|篡改|original/);
  await api('next',run,400);
});

test('模板或 AI 模式预览不调用外部服务，确认后现读完整 JD 生成，结束后不重发', async t => {
  let generated = 0;
  const f = fixture(t,{options:{ generate:async job => { generated++;assert.equal(job.jd,'真实详情');return '您好，想了解服务端开发的具体工作。'; },
    contact:async(job,o) => {
      const text = await o.resolveGreeting({ ...job,jd:'真实详情' });
      assert.match(text,/服务端开发/);
      o.reserve();
      return 'contacted';
    } }});
  saveGreetingSettings({ ...template,mode:'ai',provider:'deepseek' },f.env);
  const p = await f.preview({ ids:['c'] });
  assert.equal(p.remote,true);
  assert.equal(p.selected[0].greetingSource,'fallback');
  const run = await f.app.start({token:p.token,confirm:true});
  assert.equal(generated,0);
  assert.equal((await f.app.next(run)).state,'done');
  assert.equal(generated,1);
  assert.equal((await f.preview({ ids:['c'] })).token,null);
});
