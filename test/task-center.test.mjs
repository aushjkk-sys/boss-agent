import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createTaskCenter } from '../src/web/task-center.mjs';
import { createTaskStore } from '../src/web/task-store.mjs';
import { readApplicationDetail } from '../src/web/applications.mjs';
import { readDiagnostics } from '../src/core/diagnostics.mjs';
import { taskConfig, taskCard, filterCard, decisionReason, settingsFor } from '../src/web/task-rules.mjs';
import { startWeb } from '../src/web/server.mjs';
import { loadTracker, markJobStatus } from '../src/core/tracker.mjs';
import { withApplyLock } from '../src/core/apply-lock.mjs';
import { recordGreetUsage, getDailyUsage, PAGE_RISK_EXPR } from '../src/core/safety.mjs';
import { classifyTaskJob, classifyJobType, saveGreetingSettings, loadGreetingSettings } from '../src/core/greetings.mjs';
import { searchTaskPage } from '../src/core/search.mjs';
import { contactJob } from '../src/core/auto-contact.mjs';
import { IsolatedReceiptError } from '../src/core/first-chat.mjs';
import { ItemError, ItemReceiptError, exceptionStatus, saveExceptionSettings } from '../src/core/task-exceptions.mjs';
import { LAST_REASON, PAUSE_REASON } from '../src/core/contact-guard.mjs';
import { DETAIL_EXPR } from '../src/core/detail.mjs';
import { INSPECT_STARTCHAT_EXPR } from '../src/core/contact-page.mjs';
import { INBOX_API_EXPR } from '../src/core/chat.mjs';
import { mismatchText } from './fixtures/notice-replay.mjs';
import { saveResumeImage, removeResumeImage } from '../src/core/resume-image.mjs';

const params = { name:'杭州 Java 海投', prefs:{ cities:['杭州'], directions:['Java'], jobTypes:[] }, mode:'platform' };
const raw = (id, patch = {}) => ({ id, bossId:'private-id-' + id, bossName:'内部招聘者', company:'示例科技',
  city:'杭州', salaryRaw:'13-20K', title:'Java 开发 ' + id, tags:['服务端'], exp:'3-5年', valid:true,
  lid:'private-lid', securityId:'private-token', ...patch });
const page = (jobs, hasMore = false) => ({ jobs, hasMore });

function fixture(t, overrides = {}) {
  const home = mkdtempSync(join(tmpdir(),'boss-center-'));
  const env = { BOSS_JOB_HOME:home };
  const actor = { id:'private-account' }, sent = [], pages = [], waits = [];
  let clock = Date.UTC(2026, 11, 26, 2), scheduled;
  const now = () => clock;
  const deps = { env, now, random:() => 0, port:() => 3721,
    getIdentity:async () => actor.id,
    connect:async () => ({ port:0, cdp:{ close() {} } }),
    resolve:async (_,env,cities) => ({ unknown:[], resolved:cities.map(name => ({ name,code:'code-' + name })) }),
    search:async () => page([raw('a'),raw('b'),raw('c')]),
    detail:async (_,job) => ({ ...job,jd:'Java 服务开发' }),
    contact:async (job,o) => {
      const live = await o.prepareJob({},job);
      if (!live) return 'filtered';
      const text = o.resolveGreeting ? await o.resolveGreeting(live) : o.greeting;
      await o.getIdentity(env,0);
      o.reserve();
      sent.push({ id:job.id, text, sequence:o.sequence });
      return 'contacted';
    },
    schedule(fn,ms) {
      assert.equal(scheduled, undefined);
      const entry = { fn,ms };
      scheduled = entry;
      return () => { if (scheduled === entry) scheduled = undefined; };
    },
    ...overrides,
  };
  const search = deps.search;
  deps.search = async opts => { pages.push([opts.city,opts.query,opts.page]); return search(opts); };
  const center = createTaskCenter(deps);
  t.after(() => { center.close(); rmSync(home, { recursive:true, force:true }); });
  const start = async (overrides = {}) => center.start({ token:(await center.preview({ ...params,...overrides })).token, confirm:true });
  const step = async () => {
    assert.ok(scheduled, 'missing timer');
    const { fn,ms } = scheduled;
    scheduled = undefined;
    waits.push(ms); clock += ms;
    await fn();
  };
  const drain = async () => {
    let count = 0;
    while (scheduled) { assert.ok(++count < 500); await step(); }
    return center.list().task;
  };
  return { home,env,center,deps,actor,sent,pages,now,start,step,drain,waits,tick:ms=>{ clock+=ms; } };
}

test('增量刷新仅回传变化部分，跨窗口同一时刻保存、切换旧任务和结束均能识别',async t=>{
  const f=fixture(t);
  const first=await f.start();
  const initial=f.center.list();
  const revision=({historyRevision,detailRevision})=>({historyRevision,detailRevision});
  const poll=f.center.list(revision(initial));
  assert.equal(poll.items,undefined);
  assert.equal(poll.task,undefined);
  assert.equal(poll.activeId,first.id);
  assert.equal(typeof poll.delayMs,'number');
  await f.step();
  const scanned=f.center.list(revision(initial));
  assert.equal(scanned.task.counts.scanned,3);
  assert.equal(scanned.items,undefined);
  assert.equal(scanned.activeItem.counts.scanned,3);
  assert.doesNotMatch(JSON.stringify(scanned),/private-|内部招聘者|securityId/);
  await f.center.control({id:first.id,action:'pause'});
  const paused=f.center.list(revision(scanned));
  assert.equal(paused.task.state,'paused');
  assert.equal(paused.activeId,null);
  const other=createTaskStore(f.env,f.now);
  const old=other.read(first.id);
  other.write({...old,reason:'另一个窗口的修改'});
  const modified=f.center.list(revision(paused));
  assert.equal(modified.task.reason,'另一个窗口的修改');
  const second=await f.start({name:'新任务'});
  const latest=f.center.list();
  assert.equal(latest.task.id,second.id);
  const switched=f.center.list({...revision(latest),id:first.id});
  assert.equal(switched.items,undefined);
  assert.equal(switched.task.reason,'另一个窗口的修改');
  assert.equal(switched.activeId,second.id);
  assert.equal(f.center.list().items.length,2);
});

test('按最终确认的搜索词逐组搜索，保留来源，复用条件不重新扩词', async t => {
  const f = fixture(t,{search:async()=>page([])});
  const prefs = { ...params.prefs,cities:['杭州','上海'],keywords:['Java 校招','Java 应届生','Java 春招'] };
  const searchSources = ['original','ai','manual'];
  await f.start({prefs,keywordSource:'local',searchSources});
  const task = await f.drain();
  assert.equal(task.state,'done');
  assert.deepEqual(f.pages,prefs.cities.flatMap(city=>prefs.keywords.map(word=>['code-'+city,word,1])));
  assert.deepEqual(task.config.searchSources,searchSources);
  const preview = await f.center.preview(task.config);
  assert.equal(preview.total,6);
  assert.deepEqual(preview.config.searchSources,searchSources);
  assert.deepEqual(preview.config.prefs.keywords,prefs.keywords);
  assert.equal(f.sent.length,0);
});

test('任务开关校验绑定自定义招呼、核对时的账号以及有效预览或暂停中的任务',async t=>{
  const f=fixture(t);
  const verify=p=>f.center.verifyGreetingAccount(p,f.actor.id);
  const platform=await f.center.preview(params);
  assert.throws(()=>verify(platform),/重新核对/);
  const custom=await f.center.preview({...params,mode:'template'});
  verify(custom);
  assert.throws(()=>f.center.verifyGreetingAccount(custom,'other'),/账号已变化/);
  f.tick(600000);
  assert.throws(()=>verify(custom),/重新核对/);
  await f.start({mode:'template'});
  const {id}=f.center.list().task;
  assert.throws(()=>verify({id}),/重新核对/);
  await f.center.control({id,action:'pause'});
  verify({id});
  assert.throws(()=>f.center.verifyGreetingAccount({id},'other'),/账号已变化/);
  assert.deepEqual(f.sent,[]);
});

test('任务中心从搜索到多个岗位固定同一标签页，重连错页时停止并释放连接',async t=>{
  const requested=[],closed=[];
  const f=fixture(t,{connect:async(_,pageId)=>{
    requested.push(pageId);
    const id=requested.length===3?'other':'original-tab';
    return {port:0,pageId:id,cdp:{close:()=>closed.push(id)}};
  }});
  await f.start({limit:3});
  const task=await f.drain();
  assert.equal(task.state,'stopped');
  assert.match(task.reason,/标签页/);
  assert.deepEqual(requested,[undefined,'original-tab','original-tab']);
  assert.deepEqual(closed,['original-tab','original-tab','other']);
  assert.deepEqual(f.sent.map(x=>x.id),['a']);
  assert.doesNotMatch(JSON.stringify(task),/original-tab/);
});

test('不投哪些在卡片和最新详情两次拦截，先于 AI 和点击，跨页补足合格名额', async t => {
  const read = [], judged = [];
  const f = fixture(t,{
    search:async ({page:n}) => n === 1 ? page([
      raw('brand',{company:'轻舟'}),raw('area',{area:'杭州·余杭区'}),raw('tag',{tags:['外包']}),
      raw('legal'),raw('address'),raw('industry'),raw('jd'),
    ],true) : page([raw('ok'),raw('extra')]),
    detail:async (cdp,card,prefs,_,onSkip) => {
      read.push(card.id);
      const url = 'https://www.zhipin.com/job_detail/' + card.id + '.html';
      const detail = {...card,url,brands:[card.company],company:card.id==='legal'?'杭州中介有限公司':card.company,
        address:card.id==='address'?'文三路':'',companyIndustry:card.id==='industry'?'培训':'',
        jd:card.id==='jd'?'需要驻场':'后端开发'};
      return readApplicationDetail(cdp,card,prefs,async (_,expr)=>expr===DETAIL_EXPR?detail:{href:url,body:''},onSkip);
    },
    judge:async job=>{judged.push(job.id);return {matches:true,types:[]};},
  });
  f.env.DEEPSEEK_API_KEY='test-key';
  await f.start({limit:1,ai:true,prefs:{...params.prefs,excludeKeywords:['外包','驻场'],
    excludeCompanies:['轻舟','中介'],excludeLocations:['余杭区','文三路'],excludeIndustries:['培训']}});
  const done = await f.drain();
  assert.equal(done.state,'done',done.reason);
  assert.equal(done.counts.excluded,7);
  assert.equal(done.counts.attempted,1);
  assert.deepEqual(read,['legal','address','industry','jd','ok']);
  assert.deepEqual(judged,['ok']);
  assert.deepEqual(f.sent.map(entry=>entry.id),['ok']);
  for (const word of ['轻舟','中介','余杭区','文三路','培训','外包','驻场']) {
    assert.ok(done.log.some(e => e.kind==='skip' && e.note.includes('「'+word+'」')),word);
  }
});

test('后台任务按平台最后一次提示结束，确认当岗后不再投下一个，不受本地计数影响',async t=>{
  const calls=[];
  const f=fixture(t,{contact:async(job,o)=>{
    calls.push(job.id);
    o.reserve();
    o.onNotice({kind:'last'});
    o.stopAfterContact(LAST_REASON);
    return 'contacted';
  }});
  recordGreetUsage(3,f.env,f.now());
  await f.start();
  const done=await f.drain();
  assert.equal(done.state,'stopped');
  assert.equal(done.counts.sent,1);
  assert.equal(done.counts.pending,0);
  assert.match(done.reason,/已确认.*最后一次/);
  assert.deepEqual(calls,['a']);
  assert.equal(loadTracker(f.env).jobs.a.status,'applied');
  assert.equal(getDailyUsage(f.env,f.now()).greets,4);
});

const pendingGreeting = (confirmedCount=0) => Object.assign(new IsolatedReceiptError('服务器历史暂缺这条消息，发送结果待核实'),
  {greetingAttempted:true,confirmedCount,attemptedCount:confirmedCount+1,contactClicked:true});

test('任务中心单岗回执待核实仍按原间隔继续，暂停恢复不重复联系、也不超出授权数量',async t=>{
  const ids=[];
  const f=fixture(t,{contact:async(job,o)=>{
    o.reserve(); ids.push(job.id);
    if (job.id==='a') throw pendingGreeting(1);
    return 'contacted';
  }});
  saveGreetingSettings({mode:'sequence',templates:['你好','请问在招吗？'],sequence:[0,1],intervalSeconds:5},f.env);
  const {id}=await f.start({mode:'sequence',limit:2});
  await f.step();
  await f.step();
  const first=f.center.list().task;
  assert.equal(first.state,'running');
  assert.equal(first.counts.pending,1);
  assert.equal(first.counts.sent,0);
  assert.match(first.log[0].note,/待核实.*已确认 1\/2.*第 2 条已尝试/);
  assert.ok(first.delayMs>=8000);
  await f.center.control({id,action:'pause'});
  await f.center.control({id,action:'resume',confirm:true});
  const done=await f.drain();
  assert.deepEqual(ids,['a','b']);
  assert.equal(done.state,'stopped');
  assert.match(done.reason,/待核实/);
  assert.equal(done.counts.pending,1);
  assert.equal(done.counts.sent,1);
  assert.equal(done.counts.attempted,2);
  assert.equal(loadTracker(f.env).jobs.a.status,'pending');
  assert.equal(loadTracker(f.env).jobs.b.status,'applied');
  assert.equal(readDiagnostics(f.env,{runId:id,limit:100}).records.filter(r=>r.stage==='task.receiptPending').length,1);
});

test('多个岗位回执未齐时逐一保留名额及未启动的图片，按招聘者去重，跨页不中断',async t=>{
  const ids=[];
  const f=fixture(t,{
    search:async({page:n})=>n===1?page([raw('a'),raw('b',{bossId:'private-id-a'})],true):page([raw('c')]),
    contact:async(job,o)=>{o.reserve();ids.push(job.id);throw pendingGreeting();},
    imageOptions:{inbox:async()=>assert.fail('未确认首聊不能启动图片')},
  });
  saveGreetingSettings({mode:'template',templates:['您好，我对{岗位}感兴趣。']},f.env);
  const imageId=picture(f.env);
  const {token}=await f.center.preview({...params,mode:'template',imageId,limit:5});
  await f.center.start({token,confirm:true,imageId});
  const done=await f.drain();
  assert.deepEqual(ids,['a','c']);
  assert.equal(done.state,'done');
  assert.match(done.reason,/2 个岗位待核实/);
  assert.equal(done.counts.pending,2);
  assert.equal(done.counts.pictures.notStarted,2);
  assert.equal(done.counts.sent,0);
  assert.equal(done.counts.duplicates,1);
});

test('复核时换账号或断开标签页，及仅有相同报错文字时，任务中心不继续',async t=>{
  for (const reason of ['account','closed','untyped']) {
    let attempts=0;
    const f=fixture(t,{contact:async(_,o)=>{
      o.reserve();attempts++;
      if (reason==='account') f.actor.id='another';
      if (reason==='closed') o.session.cdp.closed=true;
      const err=pendingGreeting();
      throw reason==='untyped' ? Object.assign(new Error(err.message),err) : err;
    }});
    saveGreetingSettings({mode:'template',templates:['你好']},f.env);
    await f.start({mode:'template',limit:3});
    const done=await f.drain();
    assert.equal(done.state,'stopped');
    assert.equal(done.counts.pending,1);
    assert.equal(attempts,1);
    if (reason!=='untyped') assert.match(done.reason,reason==='account' ? /账号/ : /标签页/);
  }
});

test('未知弹窗发生在点击后会暂停，人工恢复仍跳过已预留的岗位',async t=>{
  const calls=[];
  const f=fixture(t,{contact:async(job,o)=>{
    calls.push(job.id);
    o.reserve();
    if(job.id==='a') throw Error(PAUSE_REASON);
    return 'contacted';
  }});
  const {id}=await f.start();
  const paused=await f.drain();
  assert.equal(paused.state,'paused');
  assert.equal(paused.counts.pending,1);
  assert.deepEqual(calls,['a']);
  await f.center.control({id,action:'resume',confirm:true});
  const done=await f.drain();
  assert.deepEqual(calls,['a','b','c']);
  assert.equal(done.counts.pending,1);
  assert.equal(done.counts.sent,2);
  assert.equal(loadTracker(f.env).jobs.a.status,'pending');
});

test('人工恢复只核对暂停前的真实发出记录，过期或错岗回执不会补记成功',async t=>{
  for (const which of ['new','late','wrong']) {
    let calls=0, lookups=0, clickTime;
    const f=fixture(t,{contact:async(_,o)=>{
      calls++;
      o.reserve();
      clickTime=f.now();
      throw Error(PAUSE_REASON);
    },connect:async()=>({port:0,cdp:{close(){},async send(method,{expression}){
      assert.equal(method,'Runtime.evaluate');
      assert.match(expression,/getGeekFriendList/);
      lookups++;
      const ts=clickTime+(which==='late'?45000:200);
      const job=raw('a');
      const row={encryptJobId:which==='wrong'?'z':job.id,encryptBossId:job.bossId,
        brandName:job.company,name:job.bossName,uid:100,lastTS:ts,unreadMsgCount:0,itemType:0,chatStatus:0,
        lastMsg:'测试招呼',lastMessageInfo:{showText:'测试招呼',msgId:1,msgTime:ts,fromId:90,toId:100}};
      return {result:{value:{code:0,list:[row]}}};
    }}})});
    const {id}=await f.start({limit:1});
    await f.drain();
    await f.center.control({id,action:'resume',confirm:true});
    const done=await f.drain();
    assert.equal(lookups,1);
    assert.equal(calls,1);
    assert.equal(done.counts.sent,Number(which==='new'));
    assert.equal(done.counts.pending,Number(which!=='new'));
    assert.equal(done.state,which==='new'?'done':'stopped');
    assert.match(done.reason,which==='new'?/已达到/:/待核实/);
    assert.equal(done.counts.attempted,1);
    assert.equal(loadTracker(f.env).jobs.a.status,which==='new'?'applied':'pending');
  }
});

test('后台日志按任务关联筛选和发送，原始平台提示与待核实记录同时保留',async t=>{
  const f = fixture(t,{
    search:async()=>page([raw('x',{title:'财务'}),raw('a')]),
    contact:async(job,options)=>{options.reserve();throw new Error('BOSS 安全验证，发送回执未知');},
  });
  const task = await f.start({limit:1});
  const done = await f.drain();
  assert.equal(done.state,'stopped');
  assert.equal(done.counts.pending,1);
  const {records} = readDiagnostics(f.env,{runId:task.id,limit:100});
  assert.equal(records.find(r=>r.stage==='search.rejected').counts['标题和标签未匹配岗位方向'],1);
  const search = records.find(r=>r.stage==='search.filtered');
  assert.equal(search.count,1);
  const row = records.find(r=>r.code==='platform_verification' && r.status==='pending');
  assert.equal(row.taskId,task.id);
  assert.equal(row.jobId,'a');
  assert.equal(row.company,'示例科技');
  assert.notEqual(row.trace,search.trace);
  assert.match(row.advice,/禁止自动补发/);
  assert.doesNotMatch(JSON.stringify(records),/private-token|private-lid|private-account/);
});

const picture = env => saveResumeImage(env,{base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}).id;
test('经历不匹配弹窗延迟出现也只跳过本岗，不启动组合消息或图片，不残留待核实记录',async t=>{
  let clicks=0;
  const detail={href:'https://www.zhipin.com/job_detail/a.html',ready:true,hasJd:true,found:true,label:'立即沟通',isFriend:'0'};
  const blocked={...detail,watching:true,observedSince:42,live:[{text:mismatchText,modal:true,labels:['个人中心']}]};
  const f=fixture(t,{
    search:async()=>page([raw('a')]),
    connect:async()=>({port:0,cdp:{close(){},send:async method=>{assert.equal(method,'Page.navigate');return {};}}}),
    contact:(job,o)=>contactJob(job,{...o,probe:async()=>'off',wait:async()=>{},
      inspect:async()=>clicks ? blocked : detail,
      evaluate:async(_,expr)=>{
        if (expr===PAGE_RISK_EXPR) return {href:detail.href,live:[]};
        if (expr===INBOX_API_EXPR) return {code:0,list:[]};
        if (expr===INSPECT_STARTCHAT_EXPR) return blocked;
        assert.match(expr,/btn\.click\(\)/);
        if (expr.includes('if (!false)')) return {status:'ready'};
        clicks++;
        return {status:'clicked'};
      }}),
    imageOptions:{inbox:async()=>assert.fail('不能进入图片发送流程')},
  });
  saveGreetingSettings({mode:'sequence',templates:['您好','请问在招吗？'],sequence:[0,1],intervalSeconds:5},f.env);
  const imageId=picture(f.env);
  const {token}=await f.center.preview({...params,mode:'sequence',imageId,limit:1});
  const {id}=await f.center.start({token,confirm:true,imageId});
  const done=await f.drain();
  assert.equal(done.state,'done',done.reason);
  assert.equal(clicks,1);
  assert.equal(done.counts.pictures.notStarted,1);
  assert.equal(done.counts.sent,0);
  assert.equal(done.counts.pending,0);
  assert.equal(done.counts.filtered,1);
  const job=loadTracker(f.env).jobs.a;
  assert.equal(job.status,'ignored');
  assert.equal(job.greetingProgress,undefined);
  const {records}=readDiagnostics(f.env,{runId:id,limit:100});
  assert.ok(records.some(r=>r.stage==='platform.notice' && r.status==='skip' && r.result==='experience_mismatch'));
  assert.ok(records.some(r=>r.stage==='image.notStarted'));
  assert.ok(!records.some(r=>['greeting.send','greeting.attempt','apply.failed','task.exception','task.resumed'].includes(r.stage)));
});

test('后台组合和单条首聊失败会明确说明图片从未启动，错误和图片事件指向同一次操作',async t=>{
  for (const mode of ['sequence','template']) {
    const f=fixture(t,{contact:async(job,o)=>{
      o.reserve();
      throw Object.assign(new Error('未确认当前岗位的空白首聊会话，未追加招呼，请核实'),
        {greetingAttempted:false,confirmedCount:0,contactClicked:true});
    },imageOptions:{inbox:async()=>assert.fail('未确认招呼不应进入发图流程')}});
    saveGreetingSettings({mode,templates:['您好','请问在招吗？'],sequence:[0,1],intervalSeconds:5},f.env);
    const imageId=picture(f.env);
    const {token}=await f.center.preview({...params,mode,imageId,limit:1});
    const {id}=await f.center.start({token,confirm:true,imageId});
    const done=await f.drain();
    assert.equal(done.state,'stopped');
    assert.match(done.reason,/图片未启动发送/);
    assert.equal(done.counts.pictures.notStarted,1);
    assert.equal(done.counts.pictures.failed,0);
    const rows=readDiagnostics(f.env,{runId:id,limit:100}).records;
    const failed=rows.find(r=>r.stage==='apply.failed');
    assert.equal(done.issue.trace,failed.trace);
    assert.match(done.reason,/已点「立即沟通」.*自定义招呼尚未尝试发送/);
    assert.equal(done.issue.delivery.total,mode==='sequence'?2:1);
    assert.equal(failed.greetingAttempted,false);
    assert.equal(failed.total,mode==='sequence'?2:1);
    assert.equal(failed.imageStatus,'not_started');
    assert.equal(failed.code,'greeting_surface');
    const image=rows.find(r=>r.stage==='image.notStarted');
    assert.equal(image.trace,failed.trace);
    assert.equal(image.attempted,false);
    assert.equal(rows.find(r=>r.stage==='task.settled').counts.pictures.notStarted,1);
    assert.ok(!rows.some(r=>r.stage==='image.reserved'||r.stage==='image.afterContact'));
  }
});

test('后台保留最后一条已尝试序号，区分第二条未开始和回执未知',async t=>{
  for (const attemptedCount of [1,2]) {
    const f=fixture(t,{contact:async(_,o)=>{
      o.reserve();
      throw Object.assign(new Error('无法确认招呼语发送结果'),{
        greetingAttempted:true,contactClicked:true,confirmedCount:1,attemptedCount});
    }});
    saveGreetingSettings({mode:'sequence',templates:['您好','请问在招吗？'],sequence:[0,1],intervalSeconds:5},f.env);
    await f.start({mode:'sequence'});
    const done=await f.drain();
    assert.equal(done.state,'stopped');
    assert.equal(done.counts.pending,1);
    assert.match(done.reason,attemptedCount===2 ? /1\/2 条，第 2 条已尝试发送，未收到确认/ : /1\/2 条，第 2 条未开始/);
    assert.equal(done.issue.delivery.attempted,attemptedCount);
    assert.equal(readDiagnostics(f.env,{trace:done.issue.trace}).records.find(r=>r.stage==='apply.failed').attemptedCount,attemptedCount);
  }
});

test('后台图片随预览确认、恢复时再核对，文件不写入任务，删除后无法启动',async t=>{
  const f = fixture(t);
  const imageId = picture(f.env);
  const {token} = await f.center.preview({...params,imageId});
  await assert.rejects(f.center.start({token,confirm:true}),/核对图片/);
  const {id} = await f.center.start({token,confirm:true,imageId});
  await f.center.control({id,action:'pause'});
  await assert.rejects(f.center.control({id,action:'resume',confirm:true}),/核对图片/);
  const stored = JSON.stringify(createTaskStore(f.env,f.now).read(id));
  assert.ok(stored.includes(imageId));
  assert.doesNotMatch(stored,/base64|iVBOR/);
  removeResumeImage(f.env,imageId);
  await assert.rejects(f.center.control({id,action:'resume',confirm:true,imageId}),/更换或删除/);
  assert.equal(f.sent.length,0);
});
test('已确认开聊后图片回执单独待核实，沟通只占一份，图片不会重发',async t=>{
  let images=0;
  const f=fixture(t,{imageOptions:{
    inbox:async()=>({identity:f.actor.id,items:['a','b'].map(id=>({...raw(id),jobId:id,uid:5,mid:'new',time:f.now(),
      lastMsg:'您好',direction:'outgoing'}))}),
    deliver:async({reserve,expected})=>{
      reserve();
      if (++images===1) throw new ItemReceiptError('原会话回执未到');
      return {...expected,mid:'sent',lastMsg:'[图片]',imageSaved:true};
    }
  }});
  const imageId=picture(f.env);
  const {token}=await f.center.preview({...params,imageId,limit:2});
  await f.center.start({token,confirm:true,imageId});
  const result=await f.drain();
  assert.equal(result.state,'done');
  assert.equal(result.exceptions.count,1);
  assert.equal(result.counts.sent,2);
  assert.equal(result.counts.pending,0);
  assert.equal(result.counts.pictures.pending,1);
  assert.equal(result.counts.pictures.sent,1);
  assert.equal(images,2);
  assert.deepEqual(f.sent.map(v=>v.id),['a','b']);
});

test('后台图片核对原账号、收件人和最后消息，分开统计已沟通与图片回执，图片不明即停',async t=>{
  for (const mode of ['sent','skipped','pending','failed']) {
    const f = fixture(t,{imageOptions:{
      inbox:async()=>({identity:mode==='failed' ? 'changed' : f.actor.id,items:[{
        ...raw('a'),jobId:'a',uid:5,mid:'new',time:f.now(),lastMsg:'您好',
        direction:mode==='skipped' ? 'incoming' : 'outgoing'}]}),
      deliver:async ({reserve,identity,expected})=>{
        assert.equal(identity,f.actor.id);
        reserve();
        if (mode==='pending') throw Error('timeout');
        return {...expected,mid:'sent',lastMsg:'[图片]',imageSaved:true};
      }
    }});
    const imageId = picture(f.env);
    const {token} = await f.center.preview({...params,imageId,limit:1});
    await f.center.start({token,confirm:true,imageId});
    const result = await f.drain();
    assert.equal(result.counts.sent,1);
    assert.equal(result.counts.pictures[mode],1);
    assert.equal(result.state,['pending','failed'].includes(mode)?'stopped':'done');
    assert.equal(f.sent.length,1);
    assert.equal(result.pending,undefined);
    assert.equal(result.counts.pending,0);
    assert.equal(loadTracker(f.env).jobs.a.status,'applied');
  }
});

test('后台连续搜索所有城市和关键词，支持三页以上，重复页、空页和末页分别切组', async t => {
  const f = fixture(t, { search:async ({ city,query,page:p }) => {
    if (city === 'code-杭州' && query === 'Java') return page([raw('job-' + Math.min(4,p))],true);
    if (city === 'code-杭州') return page([],true);
    if (query === 'Java') return page([raw('sh1',{ city:'上海' }), raw('sh2',{ city:'上海',bossId:'private-id-job-1' })]);
    return page([raw('sh1',{ city:'上海' }),raw('other',{ city:'上海',title:'销售' })]);
  }});
  recordGreetUsage(130,f.env,f.now());
  const task = await f.start({ prefs:{ ...params.prefs, cities:['杭州','上海','杭州市'], keywords:['Java','java','服务端'] } });
  assert.equal(task.total,4);
  assert.equal(f.pages.length,0);
  const done = await f.drain();
  assert.equal(done.state,'done');
  assert.equal(done.completed,4);
  assert.deepEqual(f.pages.map(p=>p[2]),[1,2,3,4,5,1,1,1]);
  assert.deepEqual(f.sent.map(s=>s.id),['job-1','job-2','job-3','job-4','sh1']);
  assert.equal(done.counts.sent,5);
  assert.equal(done.counts.duplicates,3);
  assert.equal(done.counts.filtered,1);
  assert.equal(getDailyUsage(f.env,f.now()).greets,135);
  assert.ok(f.waits.includes(8000));
  assert.ok(f.waits.includes(2500));
  assert.doesNotMatch(JSON.stringify(f.center.list()),/private-|内部招聘者|cookie|securityId/);
  assert.equal(existsSync(join(f.home,'apply.lock')),false);
});

test('只用 AI 提词后，预览、翻页、暂停、恢复、复用均沿用本地结果，不依赖密钥或逐岗 AI', async t => {
  const forbid = () => assert.fail('不应出现运行时模型请求');
  const f = fixture(t,{ judge:forbid, generate:forbid, resolve:forbid, search:async ({page:p}) =>
    p === 1 ? page([raw('a',{title:'外卖员',city:'武汉',exp:'在校/应届'}),
      raw('mismatch',{title:'运营经理',exp:'在校/应届'})],true) :
      page([raw('b',{title:'配送骑手（秋招）',city:'上海'}),raw('c',{title:'配送骑手',exp:'3-5年'})]) });
  const config = { keywordSource:'ai',ai:false,mode:'template',prefs:{cities:['全国'],directions:['外卖员','配送骑手'],
    keywords:['校招外卖员'],jobTypes:['校招']} };
  const {id} = await f.start(config);
  await f.step();
  await f.center.control({id,action:'pause'});
  await f.center.control({id,action:'resume',confirm:true});
  const done = await f.drain();
  assert.equal(done.state,'done');
  assert.equal(done.counts.sent,2);
  assert.equal(done.counts.filtered,2);
  assert.equal(done.config.keywordSource,'ai');
  assert.deepEqual(f.pages,[['100010000','校招外卖员',1],['100010000','校招外卖员',2]]);
  assert.deepEqual(f.sent.map(s=>s.id),['a','b']);
  assert.ok(f.sent.every(s=>s.text));
  const copied = await f.center.preview(done.config);
  assert.deepEqual(copied.config,done.config);
});

test('预览只授权搜索条件，不能注入岗位或扩大数量，单次令牌不重放，按已确认数停止', async t => {
  const f = fixture(t);
  for (const patch of [{ name:'' }, { prefs:{} }, { limit:0 }, { pages:1.2 }, { mode:'invalid' }, { ai:true }]) {
    await assert.rejects(f.center.preview({ ...params,...patch }));
  }
  const preview = await f.center.preview({ ...params, limit:1, jobs:[raw('injected')] });
  assert.equal(f.pages.length,0);
  await assert.rejects(f.center.start({ token:preview.token,confirm:'true' }));
  await f.center.start({ token:preview.token,confirm:true,limit:999 });
  await assert.rejects(f.center.start({ token:preview.token,confirm:true }));
  const done = await f.drain();
  assert.match(done.reason,/指定投递数量/);
  assert.deepEqual(f.sent.map(s=>s.id),['a']);
  await assert.rejects(f.center.start({ token:preview.token,confirm:true }));
  const expired = await f.center.preview(params);
  f.tick(600001);
  await assert.rejects(f.center.start({ token:expired.token,confirm:true }));
  const wrong = await f.center.preview(params);
  f.actor.id = 'different';
  await assert.rejects(f.center.start({ token:wrong.token,confirm:true }),/账号/);
});

test('不筛选仅用城市和关键词搜索，跳过本地和 AI 匹配，保留有效性、去重和数量上限',async t=>{
  const other = {title:'销售实习生',city:'上海',salaryRaw:'3-4K',activeText:'一月前活跃'};
  const f = fixture(t,{
    search:async()=>page([raw('invalid',{valid:false}),raw('a',other),raw('a',other),
      raw('repeat',{...other,bossId:'private-id-a'}),raw('b',other),raw('extra')]),
    judge:async()=>assert.fail('不应判断 JD'),judgeType:async()=>assert.fail('不应补判类型'),
  });
  const prefs = { ...params.prefs, keywords:['Java 校招'], jobTypeMode:'unfiltered', jobTypes:['校招'],
    excludeCompanies:['示例科技'],excludeKeywords:['销售'],activeStatus:'online',maxRequiredMonths:0,salary:{floor:30000} };
  const saved = structuredClone(prefs);
  await f.start({prefs,keywordSource:'ai',ai:true,limit:2});
  const task = await f.drain();
  assert.equal(task.state,'done');
  assert.deepEqual(f.pages,[['code-杭州','Java 校招',1]]);
  assert.deepEqual(f.sent.map(s=>s.id),['a','b']);
  assert.equal(task.counts.duplicates,2);
  assert.equal(task.counts.filtered,1);
  assert.equal(task.config.ai,false);
  assert.equal(task.config.keywordSource,'manual');
  assert.deepEqual(task.config.prefs.excludeCompanies,[]);
  assert.deepEqual(prefs,saved);
  assert.equal(filterCard(taskCard(raw('a',other)),{prefs,ai:false},{city:'杭州'}),'');
  assert.equal(filterCard(taskCard(raw('a',other)),{prefs:{...prefs,jobTypeMode:'off'}},{city:'杭州'}),'工作城市不符');
});

test('同公司不同招聘者可分别投递，跨页暂停恢复后仍跳过同岗和同一招聘者', async t => {
  const f=fixture(t,{
    search:async ({page:n})=>n===1 ? page([raw('skip'),raw('first')],true) :
      page([raw('first'),raw('repeat',{bossId:'private-id-first'}),raw('same'),raw('extra')]),
    detail:async (_,job)=>job.id==='skip' ? null : {...job,jd:'Java 服务开发'},
  });
  await assert.rejects(f.start({onePerCompany:true}),/刷新页面/);
  await assert.rejects(f.start({onePerCompany:'false'}),/刷新页面/);
  const {id}=await f.start({limit:2,onePerCompany:false});
  await f.step(); await f.step(); await f.step();
  assert.deepEqual(f.sent.map(s=>s.id),['first']);
  await f.center.control({id,action:'pause'});
  await f.center.control({id,action:'resume',confirm:true});
  const task=await f.drain();
  assert.equal(task.config.onePerCompany,undefined);
  assert.equal(task.counts.duplicates,2);
  assert.equal(task.counts.filtered,1);
  assert.equal(task.counts.sent,2);
  assert.deepEqual(f.sent.map(s=>s.id),['first','same']);
  assert.equal((await f.center.preview(task.config)).config.onePerCompany,undefined);
  assert.equal(createTaskStore(f.env,f.now).read(id).companies,undefined);
});

test('旧任务恢复时遵守原先确认的公司限制，首岗待核实期间不扩大范围',async t=>{
  const calls=[];
  const f=fixture(t,{contact:async (job,opts)=>{
    calls.push(job.id);
    opts.reserve();
    throw Error(PAUSE_REASON);
  }});
  const {id}=await f.start({limit:3});
  await f.center.control({id,action:'pause'});
  const store=createTaskStore(f.env,f.now);
  const legacy=store.read(id);
  legacy.config.onePerCompany=true;
  legacy.version=settingsFor(legacy.config,f.env).version;
  store.write(legacy);
  await f.center.control({id,action:'resume',confirm:true});
  await f.drain();
  await f.center.control({id,action:'resume',confirm:true});
  const task=await f.drain();
  assert.deepEqual(calls,['a']);
  assert.equal(task.counts.pending,1);
  assert.equal(task.counts.sent,0);
  assert.match(task.reason,/已确认 0 \/ 3 家/);
});

test('仅使用明确筛选项，任务跳过失效、回测、未知身份、方向或城市不匹配的岗位', () => {
  const config = taskConfig({ ...params,prefs:{ ...params.prefs, jobTypes:['校招'], salary:{floor:10000}, excludeTitles:['测试'] } });
  const match = patch => !filterCard(taskCard(raw('a',{ title:'Java 开发（秋招）', ...patch })),config,{ city:'杭州' });
  assert.ok(match({}));
  for (const patch of [{ city:'上海' }, { salaryRaw:'7-9K' }, { title:'Java 开发' }, { title:'JavaScript 秋招' },
    { title:'Java 测试秋招' }, { title:'销售秋招' }]) assert.equal(match(patch),false);
  for (const patch of [{ valid:false }, { simulationOnly:true }, { bossId:'' }, { id:'__proto__' }]) assert.equal(taskCard(raw('a',patch)),null);
});

test('极速须与预览一致，暂停和进程重启不改变速度，恢复后不重复联系',async t=>{
  const f=fixture(t);
  for(const speed of ['turbo',true,null]) await assert.rejects(f.center.preview({...params,speed}),/普通或极速/);
  const plan=await f.center.preview({...params,speed:'fast'});
  const request={token:plan.token,confirm:true};
  assert.equal(plan.config.speed,'fast');
  await assert.rejects(f.center.start(request),/速度/);
  const {id}=await f.center.start({...request,speed:'fast'});
  await f.step(); await f.step();
  const paused=await f.center.control({id,action:'pause'});
  assert.equal(paused.speed,'fast');
  f.center.close();
  const other=createTaskCenter(f.deps);
  t.after(()=>other.close());
  const resume={id,action:'resume',confirm:true};
  await assert.rejects(other.control(resume),/速度/);
  await other.control({...resume,speed:'fast'});
  await f.drain();
  assert.equal(other.list().task.state,'done');
  assert.deepEqual(f.sent.map(x=>x.id),['a','b','c']);
  assert.deepEqual(f.waits,[0,0,0,0]);
  assert.equal(other.list().items[0].speed,'fast');
});

test('旧任务没有速度字段仍按普通模式恢复，分开计时且不计入暂停时间',async t=>{
  const f=fixture(t,{detail:async(_,job)=>{f.tick(120);return {...job,jd:'Java 开发'};}});
  const plan=await f.center.preview(params);
  assert.equal(plan.config.speed,'normal');
  await assert.rejects(f.center.start({token:plan.token,confirm:true,speed:'fast'}),/速度/);
  const {id}=await f.start();
  await f.step(); await f.step();
  f.tick(1000);
  await f.center.control({id,action:'pause'});
  const store=createTaskStore(f.env,f.now);
  const legacy=store.read(id);
  delete legacy.config.speed;
  legacy.version=settingsFor(legacy.config,f.env).version;
  store.write(legacy);
  f.tick(3000);
  await f.center.control({id,action:'resume',confirm:true});
  const done=await f.drain();
  assert.equal(done.speed,'normal');
  assert.deepEqual(f.waits,[0,0,4000,8000]);
  assert.deepEqual(done.timing,{processingMs:360,waitingMs:13000});
});

test('极速连续处理仍保留搜索翻页间隔',async t=>{
  const f=fixture(t,{search:async({page:p})=>page([raw('job'+p)],p===1)});
  const preview=await f.center.preview({...params,speed:'fast'});
  await f.center.start({token:preview.token,confirm:true,speed:'fast'});
  const done=await f.drain();
  assert.equal(done.counts.sent,2);
  assert.deepEqual(f.waits,[0,0,2500,0]);
  assert.equal(done.timing.waitingMs,2500);
});

test('普通任务跳过 26 个未开聊的详情不等待，已点击的工作经历提示仍有间隔', async t => {
  const jobs = [...Array.from({length:26},(_,i)=>raw('skip'+i)),raw('old'),raw('clicked'),raw('sent'),raw('last')];
  const f = fixture(t, {search:async()=>page(jobs),contact:async (job,o)=>{
    if (job.id.startsWith('skip')) { o.onSkip('匿名代招，无法核实实际雇主'); return 'filtered'; }
    if (job.id==='old') return 'already_greeted';
    o.reserve();
    return job.id==='clicked' ? 'experience_mismatch' : 'contacted';
  }});
  await f.start();
  const done=await f.drain();
  assert.equal(done.state,'done');
  assert.equal(done.counts.attempted,3);
  assert.equal(done.counts.sent,2);
  assert.deepEqual(f.waits,[...Array(29).fill(0),8000,8000]);
  assert.equal(done.timing.waitingMs,16000);
});

test('普通任务在详情全部跳过后仍遵守翻页间隔',async t=>{
  const f=fixture(t,{search:async({page:p})=>page([raw('skip'+p)],p===1),detail:async()=>null});
  await f.start();
  assert.equal((await f.drain()).counts.sent,0);
  assert.deepEqual(f.waits,[0,0,2500,0]);
});

test('暂停保留页内进度和剩余间隔，另一进程接管后继续，不重搜已完成页，停止不可恢复', async t => {
  const f = fixture(t);
  const { id } = await f.start();
  await f.step(); await f.step();
  const paused = await f.center.control({id,action:'pause'});
  assert.equal(paused.state,'paused');
  assert.equal(paused.left,2);
  f.center.close();
  const other = createTaskCenter(f.deps);
  t.after(() => other.close());
  f.tick(3500);
  await assert.rejects(other.control({id,action:'resume'}));
  await other.control({id,action:'resume',confirm:true});
  await f.step();
  assert.equal(f.waits.at(-1),4500);
  assert.deepEqual(f.sent.map(s=>s.id),['a','b']);
  assert.equal(f.pages.length,1);
  await other.control({id,action:'stop'});
  await assert.rejects(other.control({id,action:'resume',confirm:true}));
  assert.equal(other.list().task.state,'stopped');
});

test('同一数据目录下任务、普通投递和其他管理台互斥，切号或设置变化后阻止发送', async t => {
  for (const change of [f => { f.actor.id = 'other'; },f => saveGreetingSettings({mode:'template',templates:['你好。']},f.env)]) {
    const f = fixture(t);
    await f.start();
    await f.step();
    const other = createTaskCenter({...f.deps,port:() => 3722});
    assert.equal(other.list().task.port,3721);
    await assert.rejects(other.preview(params),/浏览器/);
    await assert.rejects(withApplyLock(f.env,async () => {}),/已有投递/);
    change(f);
    const stopped = await f.drain();
    assert.equal(stopped.state,'stopped');
    assert.equal(f.sent.length,0);
    assert.match(stopped.reason,/账号|设置/);
    other.close();
  }
});

test('同一批岗位切换类型模式，宽松只保留未知或匹配，明确的方向、城市和起薪限制始终生效',async t=>{
  const search = async()=>page([raw('campus',{title:'Java 秋招'}),raw('unknown',{exp:'经验不限'}),
    raw('intern',{title:'Java 实习',exp:'在校/应届'}),raw('social',{title:'Java 社招'}),
    raw('salary',{exp:'',salaryRaw:'7-9K'}),raw('city',{city:'上海'}),raw('other',{title:'前端'})]);
  for (const [mode,want] of [[undefined,['campus','unknown']],['strict',['campus']],['off',['campus','unknown','intern','social']]]) {
    const f = fixture(t,{search});
    await f.start({prefs:{...params.prefs,jobTypes:['校招'],jobTypeMode:mode,salary:{floor:10000}}});
    const done=await f.drain();
    assert.equal(done.state,'done');
    assert.deepEqual(f.sent.map(s=>s.id),want);
    assert.equal(done.counts.filtered,7-want.length);
    assert.equal(done.counts.typeConflict||0,mode==='off'?0:2);
    assert.equal(done.counts.typeUnknown||0,mode==='strict'?1:0);
    assert.equal(done.counts.typeKept||0,mode?0:1);
    const {records}=readDiagnostics(f.env,{runId:done.id,limit:100});
    const row=records.find(r=>r.stage==='search.rejected');
    assert.equal(row.jobTypeMode,mode||'loose');
    assert.equal(row.jobTypes,'校招');
    assert.equal(row.counts['招聘类型不符'],done.counts.typeConflict);
    assert.equal(row.counts['招聘类型未标明'],done.counts.typeUnknown);
    assert.ok(!Object.hasOwn(row.counts,'招聘类型不符或未标明'));
  }
});

test('实习与校招并列时任一类型可投，纯实习的在校/应届经验栏不触发校招',()=>{
  const card = title => taskCard(raw('mixed',{title,exp:'在校/应届'}));
  for (const jobTypeMode of ['strict','loose','smart']) {
    for (const type of ['校招','实习','社招']) {
      const config=taskConfig({...params,prefs:{...params.prefs,jobTypes:[type],jobTypeMode}});
      for (const title of ['JAVA开发工程师（校招/实习）','Java-校招实习转正','Java 实习 / 校园招聘','Java 实习+秋招']) {
        const expected = type==='社招' ? '招聘类型不符' : '';
        assert.equal(filterCard(card(title),config,{city:'杭州'}),expected);
        assert.equal(decisionReason({matches:true,types:['实习']},config.prefs,card(title)),expected);
        assert.match(decisionReason({matches:false,types:['实习']},config.prefs,card(title)),/方向不符/);
      }
      assert.equal(filterCard(card('Java开发实习生（27届）'),config,{city:'杭州'}),type==='实习'?'':'招聘类型不符');
    }
  }
});

test('宽松模式区分经验上限与明确工作年限，严格模式保持原规则',()=>{
  const reason=(exp,jobTypeMode,title='Java 开发')=>filterCard(taskCard(raw('x',{title,exp})),
    taskConfig({...params,prefs:{...params.prefs,jobTypes:['校招'],jobTypeMode}}),{city:'杭州'});
  for (const exp of ['0-1年','1年以内','经验不限','']) assert.equal(reason(exp,'loose'),'');
  for (const exp of ['1-3年','5年以上','3年']) assert.equal(reason(exp,'loose'),'招聘类型不符');
  assert.equal(reason('1年以内','strict'),'招聘类型不符');
  assert.equal(reason('','loose','Java 社会招聘'),'招聘类型不符');
  assert.equal(reason('3-5年','smart','Java 春季招聘'),'');
});

test('旧版暂停记录先核对原始配置，再按严格模式恢复，复用也显示严格',async t=>{
  const f=fixture(t,{search:async()=>page([raw('a',{exp:'经验不限'})])});
  const {id}=await f.start({prefs:{...params.prefs,jobTypes:['校招']}});
  await f.center.control({id,action:'pause'});
  const store=createTaskStore(f.env,f.now);
  const legacy=store.read(id);
  delete legacy.config.prefs.jobTypeMode;
  store.write(legacy);
  await assert.rejects(f.center.control({id,action:'resume',confirm:true}),/已更新/);
  legacy.version=settingsFor(legacy.config,f.env).version;
  store.write(legacy);
  assert.equal(f.center.list().task.config.prefs.jobTypeMode,'strict');
  await f.center.control({id,action:'resume',confirm:true});
  const done=await f.drain();
  assert.equal(done.counts.typeUnknown,1);
  assert.equal(done.counts.sent,0);
  assert.equal(done.config.prefs.jobTypeMode,'strict');
});

test('智能补判只在确认后的详情核对阶段读取无法分类的岗位，分开计数并保留有效回执',async t=>{
  const calls=[];
  const f=fixture(t,{search:async()=>page([raw('a',{title:'Java 春招'}),raw('b',{title:'Java 实习'}),
    ...['yes','no','missing','bad'].map(id=>raw(id,{exp:'经验不限'}))]),
    detail:async(_,job)=>job.id==='bad'?null:{...job,jd:'岗位详情'},
    judgeType:async job=>{assert.ok(job.jd);calls.push(job.id);return {types:job.id==='yes'?['秋招']:job.id==='no'?['实习']:[]};}});
  const prefs={...params.prefs,jobTypes:['校招'],jobTypeMode:'smart'};
  await assert.rejects(f.center.preview({...params,prefs}),/AI 配置/);
  f.env.DEEPSEEK_API_KEY='test-key';
  await f.start({prefs});
  await f.step();
  assert.deepEqual(calls,[]);
  const done=await f.drain();
  assert.equal(done.state,'done');
  assert.deepEqual(calls,['yes','no','missing']);
  assert.deepEqual(f.sent.map(s=>s.id),['a','yes']);
  assert.equal(done.counts.typeChecks,3);
  assert.equal(done.counts.typeConflict,2);
  assert.equal(done.counts.typeUnknown,1);
  assert.equal(done.counts.attempted,2);
  assert.equal(done.counts.filtered,4);
});

test('不选类型时补判不要求模型，逐岗 AI 已开时不重复调用，仍未确认时跳过',async t=>{
  const prefs={...params.prefs,jobTypeMode:'smart'};
  const calls=[];
  const f=fixture(t,{search:async()=>page([raw('a',{exp:''}),raw('b',{exp:''})]),
    judgeType:()=>assert.fail('不应额外调用模型'),judge:async job=>{calls.push(job.id);return {matches:true,types:job.id==='a'?[]:['校招']};}});
  assert.equal((await f.center.preview({...params,prefs})).modelLabel,undefined);
  f.env.DEEPSEEK_API_KEY='test-key';
  await f.start({ai:true,prefs:{...prefs,jobTypes:['校招']}});
  const done=await f.drain();
  assert.deepEqual(calls,['a','b']);
  assert.deepEqual(f.sent.map(j=>j.id),['b']);
  assert.equal(done.counts.typeUnknown,1);
  assert.equal(done.counts.typeChecks,undefined);
});

test('设置一次即停时，智能补判调用失败或返回非法类型时停止，未尝试沟通',async t=>{
  for (const judgeType of [async()=>{throw Error('private-model-error');},async()=>({types:['非法类型']}),async()=>({})]) {
    const f=fixture(t,{search:async()=>page([raw('a',{exp:''})]),judgeType});
    saveExceptionSettings(f.env,{stopAfter:1,remindAfter:5});
    f.env.DEEPSEEK_API_KEY='test-key';
    await f.start({prefs:{...params.prefs,jobTypes:['校招'],jobTypeMode:'smart'}});
    const stopped=await f.drain();
    assert.equal(stopped.state,'stopped');
    assert.match(stopped.reason,/AI 判断失败/);
    assert.equal(stopped.counts.attempted,0);
    assert.equal(f.sent.length,0);
  }
});

test('类型补判只发送标题、经验和 JD，缺少详情时拒绝请求',async t=>{
  const f=fixture(t),job={...raw('x'),exp:'经验不限',jd:'招应届生',resume:'private-resume'};
  const env={...f.env,DEEPSEEK_API_KEY:'test-key'};
  const reply=await classifyJobType(job,env,async(_,options)=>{
    const [prompt,message]=JSON.parse(options.body).messages;
    assert.match(prompt.content,/仅识别招聘类型/);
    assert.deepEqual(JSON.parse(message.content),{title:job.title,experience:'经验不限',jd:job.jd});
    return {ok:true,json:async()=>({choices:[{message:{content:'{"types":["校招"]}'}}]})};
  });
  assert.deepEqual(reply,{types:['校招']});
  await assert.rejects(classifyJobType({...job,jd:''},env,()=>assert.fail('没有详情不能发请求')),/缺少岗位说明/);
});

test('后台规则检查和可选的 AI 判断均在点击前完成，模型报错不会放行', async t => {
  let judged = 0;
  const f = fixture(t,{ judge:async (job,prefs) => {
    judged++;
    assert.ok(job.jd);
    if (job.id === 'c') throw Error('private-api-failure');
    return { matches:job.id === 'b',types:['秋招'] };
  } });
  f.env.DEEPSEEK_API_KEY='test-key';
  await f.start({ai:true,prefs:{...params.prefs,jobTypes:['校招']}});
  const stopped=await f.drain();
  assert.equal(judged,3);
  assert.deepEqual(f.sent.map(s=>s.id),['b']);
  assert.equal(stopped.state,'done');
  assert.equal(stopped.exceptions.count,1);
  assert.ok(stopped.log.some(row=>/AI 判断失败/.test(row.note)));
  assert.doesNotMatch(JSON.stringify(stopped),/private-|test-key/);
});

test('海投按整轮累计异常，成功不清零，暂停和重启后沿用预览时的次数',async t=>{
  const f=fixture(t,{search:async()=>page(['a','b','c','d','e'].map(id=>raw(id))),
    detail:async(_,card)=>{
      if (card.id==='a' || card.id==='d') throw new ItemError('详情超时');
      return card.id==='b' ? null : card;
    }});
  saveExceptionSettings(f.env,{stopAfter:2,remindAfter:2});
  const plan = await f.center.preview(params);
  saveExceptionSettings(f.env,{stopAfter:0,remindAfter:2});
  const {id} = await f.center.start({token:plan.token,confirm:true});
  await f.step(); await f.step();
  const paused = await f.center.control({action:'pause',id});
  assert.equal(paused.exceptions.count,1);
  assert.equal(paused.counts.attempted,0);
  assert.equal(exceptionStatus(f.env).unread,1);
  const other=createTaskCenter(f.deps);
  t.after(()=>other.close());
  await other.control({action:'resume',id,confirm:true});
  const result=await f.drain();
  assert.equal(result.state,'stopped');
  assert.equal(result.exceptions.count,2);
  assert.equal(result.counts.filtered,1);
  assert.equal(result.left,1);
  assert.match(result.reason,/2 次异常.*详情超时/);
  assert.deepEqual(f.sent.map(j=>j.id),['c']);
  assert.equal(exceptionStatus(f.env).due,true);
  assert.equal((await other.preview(params)).policy.unread,2);
  assert.deepEqual(f.waits,[0,0,0,0,8000]);
  assert.equal(exceptionStatus(f.env).total,2);
});

test('可独立核实的缺回执与详情失败共用次数，不补发、不多占名额',async t=>{
  const ids=[];
  const f=fixture(t,{contact:async(job,o)=>{
    if (job.id==='a') throw new ItemError('此岗位未加载完成');
    o.reserve();ids.push(job.id);throw pendingGreeting();
  }});
  saveExceptionSettings(f.env,{stopAfter:2,remindAfter:3});
  await f.start({mode:'template'});
  const done=await f.drain();
  assert.equal(done.state,'stopped');
  assert.equal(done.counts.pending,1);
  assert.equal(done.counts.attempted,1);
  assert.equal(done.exceptions.count,2);
  assert.deepEqual(ids,['b']);
  assert.equal(loadTracker(f.env).jobs.b.status,'pending');
});

test('任务中心选择组合发送时，提示、预览与实际使用的 0 秒间隔保持一致',async t=>{
  const f=fixture(t);
  saveGreetingSettings({mode:'platform',templates:['你好','想了解岗位。'],sequence:[0,1],intervalSeconds:0},f.env);
  assert.equal(f.center.list().defaults.sequenceInterval,0);
  const preview=await f.center.preview({...params,mode:'sequence',limit:1});
  assert.equal(preview.interval,0);
  await f.center.start({token:preview.token,confirm:true});
  await f.drain();
  assert.equal(f.sent[0].sequence.intervalSeconds,0);
});

test('临时选择组合招呼不修改全局设置，保持原消息顺序和间隔', async t => {
  const f = fixture(t);
  const settings = saveGreetingSettings({ mode:'platform',templates:['您好。','请问{岗位}还在招吗？'], sequence:[1,0], intervalSeconds:7 },f.env);
  await f.start({mode:'sequence',limit:1});
  await f.drain();
  assert.deepEqual(f.sent[0].sequence,{messages:['请问Java 开发 a还在招吗？','您好。'],intervalSeconds:7});
  assert.deepEqual(loadGreetingSettings(f.env),settings);
});

test('Java 后端兼容开发工程师，区分 JavaScript、实习和校招', () => {
  for (const term of ['Java 后端','Java后端']) {
    const config = taskConfig({ ...params, prefs:{ ...params.prefs,directions:[term],jobTypes:['校招'] } });
    const match = title => !filterCard(taskCard(raw('a',{ title,exp:'在校/应届',tags:[] })),config,{city:'杭州'});
    assert.ok(match('Java开发工程师（秋招）'));
    assert.ok(match('JAVA服务端开发'));
    assert.equal(match('JavaScript 工程师'),false);
    assert.equal(match('Java 开发实习生'),false);
    assert.equal(match('Java 培训讲师'),false);
  }
});

test('平台上限在操作前或操作后均叫停，结果不明的岗位下次不重发', async t => {
  for (const clicked of [false,true]) {
    const attempts = [];
    const f = fixture(t,{ contact:async (job,o) => {
      attempts.push(job.id);
      if (job.id === 'b') {
        if (clicked) o.reserve();
        throw Error('今日沟通人数已达上限，明天再试');
      }
      o.reserve();
      return 'contacted';
    }});
    const {id} = await f.start();
    const task = await f.drain();
    assert.equal(task.state,'stopped');
    assert.match(task.reason,/上限/);
    assert.equal(task.counts.sent,1);
    assert.equal(task.counts.attempted,clicked ? 2 : 1);
    assert.equal(task.counts.pending,Number(clicked));
    assert.deepEqual(attempts,['a','b']);
    assert.equal(loadTracker(f.env).jobs.b.status,clicked ? 'pending' : 'seen');
    await assert.rejects(f.center.control({id,action:'resume',confirm:true}));
    if (clicked) {
      await f.start();
      await f.drain();
      assert.deepEqual(attempts,['a','b','c']);
    }
  }
});

test('正在核对 JD 时暂停不会点击，恢复后仍处理原岗位，跳过本机忽略项', async t => {
  let signal, release;
  const arrived = new Promise(resolve => { signal = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  const f = fixture(t,{ detail:async (_,job) => { signal(); await hold; return job; } });
  markJobStatus(['b'],'ignored',{env:f.env,now:f.now()});
  const { id } = await f.start();
  await f.step();
  const inFlight = f.step();
  await arrived;
  assert.equal((await f.center.control({id,action:'pause'})).state,'pausing');
  release();
  await inFlight;
  const paused = f.center.list().task;
  assert.equal(paused.state,'paused');
  assert.equal(paused.left,3);
  assert.equal(paused.counts.attempted,0);
  assert.deepEqual(f.sent,[]);
  await f.center.control({ id,action:'resume',confirm:true });
  assert.equal((await f.drain()).state,'done');
  assert.deepEqual(f.sent.map(s=>s.id),['a','c']);
});

test('服务意外退出只恢复进度，已预留的沟通不可恢复，文件不保存登录或职位令牌', async t => {
  for (const pending of [false,true]) {
    const f = fixture(t);
    const { id } = await f.start();
    await f.step();
    const store = createTaskStore(f.env,f.now);
    const checkpoint = JSON.stringify(store.read(id));
    assert.doesNotMatch(checkpoint,/private-account|private-token|private-lid|securityId|cookie/);
    const snapshot = JSON.parse(checkpoint);
    assert.equal(snapshot.state,'running');
    f.center.close();
    snapshot.pending = pending;
    snapshot.counts.pending = Number(pending);
    store.write(snapshot);
    const other = createTaskCenter(f.deps);
    const recovered = other.list();
    assert.equal(recovered.activeId,null);
    assert.equal(recovered.task.state,pending ? 'stopped' : 'paused');
    if (pending) {
      assert.match(recovered.task.reason,/待核实/);
      await assert.rejects(other.control({id,action:'resume',confirm:true}));
    } else {
      await other.control({id,action:'resume',confirm:true});
      await f.drain();
      assert.equal(f.pages.length,1);
      assert.equal(f.sent.length,3);
    }
    other.close();
  }
});

test('后台搜索严格使用当前城市和页码，识别末页、验证码、跳转与登录失效', async () => {
  const jobs = [{encryptJobId:'a',jobValidStatus:1,jobName:'Java 工程师'}];
  let result = {code:0,hasMore:false,list:jobs};
  let href = 'https://www.zhipin.com/web/geek/jobs', guest = false;
  let requests = 0;
  const run = () => searchTaskPage({ query:'Java',city:'101210100',page:4,
    cdp:{send:async (method,{url}) => {
      assert.equal(method,'Page.navigate');
      assert.equal(new URL(url).searchParams.get('page'),'4');
      return {};
    }},ready:async () => {},evaluate:async (_,expr) => {
      if (expr === PAGE_RISK_EXPR) return {href,body:''};
      if (expr.includes('header-login-btn')) return guest;
      assert.match(expr,/joblist\.json/);
      assert.match(expr,/city=101210100&page=4&/);
      requests++;
      return result;
    }});
  const last = await run();
  assert.equal(last.jobs[0].id,'a');
  assert.equal(last.hasMore,false);
  result = {code:0,hasMore:true,list:jobs};
  assert.equal((await run()).hasMore,true);
  result = {code:37,list:jobs};
  await assert.rejects(run(),/安全验证/);
  result = {code:0,message:'今日沟通人数已达上限',list:jobs};
  await assert.rejects(run(),/上限/);
  guest = true;
  await assert.rejects(run(),/登录/);
  guest = false;
  href = 'https://www.zhipin.com/web/geek/chat';
  await assert.rejects(run(),/跳转/);
  assert.equal(requests,4);
});

test('AI 判断仅提交必要的岗位片段，过滤电话、邮箱、账号和本机简历', async t => {
  const job = { ...raw('a'),jd:'负责开发 Java 系统\n电话 13800000000\nhello@example.com',resume:'private-cv' };
  const answer = {matches:true,types:['校招']};
  const decision = await classifyTaskJob(job,params.prefs,{...fixture(t).env,DEEPSEEK_API_KEY:'test-key'},async (url,options) => {
    assert.equal(url,'https://api.deepseek.com/chat/completions');
    const fields = JSON.parse(JSON.parse(options.body).messages[1].content);
    assert.deepEqual(fields,{directions:['Java'],title:job.title,experience:job.exp,jd:'负责开发 Java 系统'});
    assert.doesNotMatch(options.body,/private-|example\.com|13800000000|内部招聘者|test-key/);
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]})};
  });
  assert.deepEqual(decision,answer);
});

test('管理台接口只允许本机同源核对启动，任务占用期间拦截手动搜索，后端独立执行', async t => {
  const f = fixture(t,{search:async () => page([raw('a')],true)});
  const server = await startWeb({port:0,env:f.env,taskOptions:f.deps,handlers:{}});
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = async (route,body={},origin=base) => fetch(base+'/api/'+route,{method:'POST',
    headers:{'x-boss-local':'1','content-type':'application/json',origin},body:JSON.stringify(body)});
  assert.equal((await post('tasks/preview',params,'https://example.org')).status,403);
  const preview = await (await post('tasks/preview',{...params,pages:1})).json();
  assert.ok(preview.token);
  assert.equal((await post('tasks/start',{token:preview.token,confirm:'true'})).status,400);
  const started = await (await post('tasks/start',{token:preview.token,confirm:true})).json();
  assert.equal(started.state,'running');
  assert.equal(started.port,server.address().port);
  assert.equal((await (await post('state')).json()).taskActive,true);
  const config = await (await post('followups/config')).json();
  assert.equal(config.syncBlock.view,'tasks');
  assert.equal((await (await post('followups/availability')).json()).syncBlock.reason,config.syncBlock.reason);
  const blocked = await post('followups/sync');
  assert.equal(blocked.status,400);
  assert.equal((await blocked.json()).code,'browser_busy');
  const [warning] = readDiagnostics(f.env,{trace:blocked.headers.get('x-boss-trace')}).records;
  assert.equal(warning.status,'warn');
  assert.equal(warning.code,'browser_busy');
  assert.equal((await post('search',{prefs:params.prefs})).status,400);
  assert.equal(f.pages.length,0);
  await f.drain();
  const done = await (await post('tasks/list')).json();
  assert.equal(done.task.state,'done');
  assert.equal(done.activeId,null);
  assert.equal((await (await post('followups/availability')).json()).syncBlock,null);
  assert.equal(done.task.counts.sent,1);
  assert.equal(f.pages.length,1);
  assert.equal(f.sent.length,1);
  assert.doesNotMatch(JSON.stringify(done),/private-|内部招聘者/);
});

test('不同城市的推荐岗位只在目标城市投递，拒绝用失效或模糊的城市代码开跑', async t => {
  const f = fixture(t,{search:async () => page([raw('sh',{city:'上海'})])});
  await f.start({prefs:{...params.prefs,cities:['杭州','上海']}});
  const done = await f.drain();
  assert.equal(done.counts.filtered,1);
  assert.equal(done.counts.sent,1);
  assert.deepEqual(f.sent.map(j=>j.id),['sh']);
  const unknown = fixture(t,{resolve:async () => ({unknown:[],resolved:[{name:'杭州市',code:'101210100'}]})});
  await unknown.start({prefs:{...params.prefs,cities:['杭']}});
  assert.equal((await unknown.drain()).state,'stopped');
  assert.equal(unknown.pages.length,0);
});

test('失效锁只按进程存活状态判断，配置损坏后仍能查看任务和手动停止', async t => {
  const f = fixture(t);
  const lockPath = join(f.home,'apply.lock');
  writeFileSync(lockPath,JSON.stringify({pid:process.pid,dead:true}));
  await assert.rejects(f.start(),/其他操作/);
  assert.equal(JSON.parse(readFileSync(lockPath,'utf8')).pid,process.pid);
  rmSync(lockPath);
  const {id} = await f.start();
  writeFileSync(join(f.home,'greetings.json'),'{broken');
  assert.match(f.center.list().defaults.settingsError,/greetings\.json/);
  assert.equal(f.center.list().activeId,id);
  assert.equal((await f.center.control({id,action:'stop'})).state,'stopped');
  assert.equal(existsSync(lockPath),false);
});

test('模拟浏览器贯通搜索、跳过匿名代招、实时 JD 过滤、点击前预留与沟通回执', async t => {
  let url, clicked = false, clicks = 0;
  const apiJobs = ['agency','online','renamed','missing','a','b','c'].map(id => ({encryptJobId:id,encryptBossId:'boss-'+id,jobName:'Java 开发 '+id,
    salaryDesc:'13-20K',cityName:'杭州',brandName:id === 'agency' ? '深圳某大型ICT公司' : '示例科技',
    bossName:'招聘专员',jobValidStatus:1}));
  const cdp = { close(){}, async send(method,args) {
    if (method === 'Page.navigate') { url = args.url; clicked = false; return {}; }
    assert.equal(method,'Runtime.evaluate');
    const expr = args.expression;
    const ret = value => ({ result:{ value } });
    if (expr === PAGE_RISK_EXPR) return ret({href:url,body:''});
    if (expr.includes('joblist.json')) return ret({code:0,hasMore:false,list:apiJobs});
    if (expr === "!!document.querySelector('.header-login-btn')") return ret(false);
    const id = new URL(url).pathname.match(/\/(\w+)\.html$/)[1];
    if (expr === INSPECT_STARTCHAT_EXPR) return ret({href:url,hasJd:true,found:id!=='online',onlineOnly:id==='online',
      label:clicked || id==='c' ? '继续沟通' : '立即沟通',body:''});
    if (expr === DETAIL_EXPR) return ret({url,title:id==='renamed' ? 'Java 新职位' : 'Java 开发 '+id,salary:'13-20K',
      ...(id === 'agency' ? {company:'',brands:['人力资源服务','猎头顾问']} : {company:id==='missing'?'':'示例科技'}),
      city:'杭州',bossName:'招聘专员',jd:id === 'a' ? '需驻场' : '服务端开发'});
    assert.match(expr,/btn\.click\(\)/);
    assert.equal(id,'b');
    if (expr.includes('if (!false)')) return ret({status:'ready'});
    assert.match(expr,/if \(!true\)/);
    assert.equal(loadTracker(f.env).jobs.b.status,'pending');
    assert.equal(f.center.list().task.counts.pending,1);
    clicks++;
    clicked = true;
    return ret({status:'clicked'});
  }};
  const f = fixture(t,{ connect:async()=>({cdp,port:0}),
    search:opts=>searchTaskPage({...opts,ready:async()=>{}}),
    detail:undefined,contact:(job,options)=>contactJob(job,{...options,wait:async()=>{}}) });
  await f.start({prefs:{...params.prefs,excludeJdKeywords:['驻场']}});
  const done = await f.drain();
  assert.equal(done.state,'done',done.reason);
  assert.equal(clicks,1);
  assert.deepEqual(done.counts,{pages:1,scanned:7,filtered:5,excluded:1,duplicates:1,sent:1,attempted:1,pending:0});
  assert.ok(done.log.some(e => e.kind === 'skip' && e.note.includes('命中排除 JD 关键词「驻场」')));
  for (const [id,reason] of [['online','立即网申'],['renamed','标题不一致'],['missing','缺少公司信息']]) {
    assert.ok(done.log.some(e => e.kind === 'skip' && e.title.includes(id) && e.note.includes(reason)));
    assert.equal(loadTracker(f.env).jobs[id].status,'seen');
  }
  assert.ok(done.log.some(e => e.kind === 'skip' && e.title.includes('agency') && /无法核实.*雇主/.test(e.note)));
  assert.equal(loadTracker(f.env).jobs.agency.status,'seen');
  assert.equal(getDailyUsage(f.env,f.now()).greets,1);
  assert.equal(loadTracker(f.env).jobs.b.status,'applied');
});
