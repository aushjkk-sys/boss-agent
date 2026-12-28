import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWeb } from '../src/web/server.mjs';
import { createFollowups, followupHistory } from '../src/core/followups.mjs';
import { ItemError, ItemReceiptError, saveExceptionSettings, exceptionStatus } from '../src/core/task-exceptions.mjs';
import { createFollowupStore } from '../src/core/followup-store.mjs';
import { withDatabase } from '../src/core/database.mjs';
import { pickContacts } from '../src/web/followups.js';
import { applyOwner } from '../src/core/apply-lock.mjs';
import { inboxPageExpression } from '../src/core/chat.mjs';
import { collectInboxPages, locateChatRow, locateInboxPage, FollowupError, FollowupSkip } from '../src/core/followup-page.mjs';

const epoch = new Date(2026,11,26,23,40,0).getTime();
const item = i => ({sourcePage:1+Math.floor(i/100),bossId:'private-boss-'+i,jobId:'private-job-'+i,uid:i+11,
  bossName:'招聘者'+i,company:'公司'+i,bossTitle:'经理',direction:'outgoing',time:epoch-90000000,
  mid:String(10000+i),lastMsg:'您好',reason:'',initiator:'me',replyHistory:'never'});
const rows = n => Array.from({length:n},(_,i)=>item(i));
const opts = {all:true,checkHistory:true,checkInitiator:true};

function setup(t,n = 3) {
  const dir = mkdtempSync(join(tmpdir(),'followup-worker-'));
  const env = {BOSS_JOB_HOME:dir};
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const list = rows(n), timers = new Set(), sent = [], pages = [];
  let time = epoch;
  const options = {env,now:()=>time,
    inbox:async (_, {all,checkHistory,checkInitiator,onProgress}) => {
      assert.ok(all && checkHistory && checkInitiator);
      const pageData = await collectInboxPages(async page => {
        pages.push(page);
        return {items:list.slice((page-1)*100,page*100)};
      },{onProgress});
      return {identity:'mock-account',...pageData};
    },
    schedule(fn,ms) {
      const timer = {fn,ms};
      timers.add(timer);
      return () => timers.delete(timer);
    },
    async deliver({expected,text,reserve,identity,initiator,neverRepliedOnly}) {
      assert.equal(identity,'mock-account');
      assert.equal(initiator,'me');
      assert.equal(neverRepliedOnly,true);
      reserve();
      sent.push({id:expected.bossId,time,text});
      return {...expected,mid:'new-'+sent.length,time,lastMsg:text,sourcePage:1};
    },
  };
  async function step() {
    assert.equal(timers.size,1,'只有后台服务可推进一条消息');
    const [task] = timers;
    timers.delete(task);
    time += task.ms;
    await task.fn();
  }
  async function plan(service,settings={}) {
    const {items} = await service.sync(opts);
    const preview = await service.preview({keys:items.map(e=>e.key),background:true,neverRepliedOnly:true,
      settings:{...service.config().settings,initiator:'me',...settings}});
    return {token:preview.token,confirm:true,background:true};
  }
  return {options,env,timers,pages,sent,list,step,plan};
}

test('Web 只启动一次，跨 10 页和午夜跟进 1000 位，不依赖页面轮询或 next',async t=>{
  const f = setup(t,1000);
  const server = await startWeb({port:0,env:f.env,handlers:{},followupOptions:f.options});
  t.after(()=>server.close());
  const api = async (route,data={},status=200) => {
    const res = await fetch('http://127.0.0.1:'+server.address().port+'/api/'+route,{
      method:'POST',body:JSON.stringify(data),headers:{'content-type':'application/json','x-boss-local':'1',connection:'close'}});
    const result = await res.json();
    assert.equal(res.status,status,result.error);
    return result;
  };
  const {settings} = await api('followups/config');
  const read = await api('followups/scan',opts);
  let scan = await api('followups/scan-status',read);
  while (scan.state === 'reading') scan = await api('followups/scan-status',read);
  assert.equal(scan.state,'done');
  assert.equal(scan.data.pages,10);
  assert.equal(scan.data.items.length,1000);
  assert.deepEqual(f.pages,[1,2,3,4,5,6,7,8,9,10,11]);
  const selection = {settings:{...settings,initiator:'me'},neverRepliedOnly:true,
    keys:scan.data.items.map(e=>e.key),background:true};
  await api('followups/preview',{...selection,keys:selection.keys.concat(selection.keys[0])},400);
  const p = await api('followups/preview',selection);
  assert.equal(p.count,1000);
  assert.equal(f.timers.size,0);
  const start = {token:p.token,confirm:true,background:true};
  await api('followups/start',{...start,background:false},400);
  const r = await api('followups/start',start);
  assert.equal(r.ticket,undefined);
  assert.equal(applyOwner(f.env).followupId,r.runId);
  await api('followups/next',{runId:r.runId},400);
  await api('followups/start',start,400);
  await api('search',{},400);
  // No more requests until the scheduler has processed the entire queue.
  for (let i=0;i<1000;i++) {
    await f.step();
    if (i%50===0) await new Promise(resolve=>setImmediate(resolve));
  }
  assert.equal(f.timers.size,0);
  assert.equal(applyOwner(f.env),null);
  const done = await api('followups/status',{runId:r.runId});
  assert.equal(done.state,'done');
  assert.equal(done.entries.filter(e=>e.status==='sent').length,1000);
  assert.equal(done.entries.at(-1).sourcePage,10);
  assert.equal(new Set(f.sent.map(e=>e.id)).size,1000);
  assert.equal(f.sent.length,1000);
  assert.equal(f.sent.at(-1).time-epoch,999*10000);
  assert.ok(f.sent.slice(1).every((e,i)=>e.time-f.sent[i].time===10000));
  assert.equal((await api('tasks/list')).followup.sent,1000);
  assert.equal(createFollowupStore(f.env).read().state,'done');
  assert.ok(!JSON.stringify(done).includes('private-boss-'));
});

test('暂停可释放锁，服务重启从上次已确认的组合消息后继续，不重发也不提前发送',async t=>{
  const f = setup(t,2);
  const a = createFollowups(f.options);
  const approved = await f.plan(a,{mode:'sequence',templates:['第一条','第二条']});
  const {runId} = a.start(approved);
  await f.step();
  a.close();
  assert.equal(f.timers.size,0);
  const b = createFollowups(f.options);
  assert.equal(b.config().activeRunId,runId);
  assert.equal(b.status({runId}).state,'paused');
  assert.equal(b.status({runId}).entries[0].confirmed,1);
  assert.throws(()=>b.control({runId,action:'resume'}),/确认/);
  b.control({runId,action:'resume',confirm:true});
  await f.step();
  b.control({runId,action:'pause'});
  assert.equal(applyOwner(f.env),null);
  b.control({runId,action:'resume',confirm:true});
  await f.step(); await f.step();
  assert.deepEqual(f.sent.map(e=>e.text),['第一条','第二条','第一条','第二条']);
  assert.deepEqual(f.sent.map(e=>e.time-epoch),[0,10000,20000,30000]);
  assert.equal(b.status({runId}).state,'done');
  assert.equal(b.config().activeRunId,null);
  const queue = createFollowupStore(f.env).read(true);
  assert.ok(!queue.token && !queue.ticket);
});

test('跨页按公司选前 30 位，组合中断后只恢复原名单，下一轮换文案仍排除跟进过的人', async t => {
  const f = setup(t,210);
  for (const [i,row] of f.list.entries()) row.company='示例公司'+Math.floor(i/7);
  const a=createFollowups(f.options);
  const cfg=a.config();
  const {settings}=a.save({...cfg,settings:{...cfg.settings,initiator:'me',onePerCompany:true,excludeFollowed:true,
    mode:'sequence',templates:['第一条','第二条']}});
  const {items}=await a.sync(opts);
  const picked=pickContacts(items,{...settings,limit:30});
  const preview=await a.preview({keys:picked.map(e=>e.key),settings,neverRepliedOnly:true,background:true});
  assert.equal(preview.count,60);
  assert.deepEqual([...new Set(preview.entries.map(e=>e.sourcePage))],[1,2,3]);
  const {runId}=a.start({token:preview.token,background:true,confirm:true});
  await f.step();
  a.close();
  const b=createFollowups(f.options);
  assert.deepEqual(b.config().settings,settings);
  b.control({runId,action:'resume',confirm:true});
  for (let i=1;i<60;i++) await f.step();
  const r=b.status({runId});
  assert.equal(r.state,'done');
  assert.equal(f.sent.length,60);
  assert.equal(new Set(f.sent.map(e=>e.id)).size,30);
  assert.ok(r.entries.every(e=>e.status==='sent' && e.confirmed===2));
  const next=await b.sync(opts);
  assert.equal(next.items.filter(e=>e.followed).length,30);
  assert.equal(next.items.filter(e=>e.nextRound === 2 && e.completedRounds === 1).length,30);
  assert.equal(next.items.filter(e=>e.nextRound === 1).length,180);
  const followAgain=await b.preview({keys:next.items.filter(e=>e.followed).map(e=>e.key),
    settings:{...settings,mode:'fixed',templates:['新的跟进文案']},neverRepliedOnly:true,background:true});
  assert.equal(followAgain.token,null);
  assert.ok(followAgain.entries.every(e=>/已有.*跟进/.test(e.reason)));
  b.close();
});

test('中途出现新回复仅跳过该人，登录异常暂停，点击后回执不明则停止且重启也不补发',async t=>{
  const f = setup(t,4);
  const deliver = f.options.deliver;
  let failLogin = true;
  f.options.deliver = async args => {
    if (args.expected.uid===11) throw new FollowupSkip('对方已回复');
    if (failLogin) { failLogin = false; throw new FollowupError('登录失效'); }
    if (args.expected.uid===13) {
      args.reserve();
      const interrupted = createFollowupStore(f.env).read(true);
      assert.equal(interrupted.state,'stopped');
      assert.equal(interrupted.entries[2].status,'pending');
      throw new FollowupError('回执异常');
    }
    return deliver(args);
  };
  const a = createFollowups(f.options);
  const {runId} = a.start(await f.plan(a));
  await f.step(); await f.step();
  assert.equal(a.status({runId}).state,'paused');
  const pausedTrace = a.status({runId}).issue.trace;
  assert.match(pausedTrace,/^[a-f0-9-]{36}$/);
  assert.equal(f.timers.size,0);
  a.control({runId,action:'resume',confirm:true});
  await f.step(); await f.step();
  const b = createFollowups(f.options);
  assert.deepEqual(b.status({runId}).entries.map(e=>e.status),['skipped','sent','pending','waiting']);
  assert.match(b.status({runId}).reason,/文字已确认 0\/1 条.*第 1 条文字发送结果待核实/);
  assert.equal(a.status({runId}).issue.trace,b.status({runId}).issue.trace);
  assert.notEqual(b.status({runId}).issue.trace,pausedTrace);
  assert.equal(f.timers.size,0);
  assert.throws(()=>b.control({runId,action:'resume',confirm:true}));
  assert.equal(f.sent.length,1);
});

test('跟进异常按人累计，正常跳过和成功不计，换进程恢复仍在原阈值停下',async t=>{
  const f=setup(t,5), calls=[];
  const options={...f.options,deliver:async args=>{
    const index=f.list.findIndex(e=>e.bossId===args.expected.bossId);
    calls.push(index);
    if (index===0 || index===3) throw new ItemError('本会话按钮未启用');
    if (index===1) throw new FollowupSkip('对方已回复');
    return f.options.deliver(args);
  }};
  saveExceptionSettings(f.env,{stopAfter:2,remindAfter:2});
  const a=createFollowups(options);
  const {runId}=a.start(await f.plan(a));
  await f.step();
  const first=a.status({runId});
  assert.equal(first.state,'running');
  assert.equal(first.delayMs,10000);
  assert.equal(first.exceptions.count,1);
  a.control({runId,action:'pause'});
  a.close();
  saveExceptionSettings(f.env,{stopAfter:0,remindAfter:2});
  const b=createFollowups(options);
  t.after(()=>b.close());
  assert.equal(b.status({runId}).exceptions.count,1);
  b.control({runId,action:'resume',confirm:true});
  await f.step();await f.step();await f.step();
  const end=b.status({runId});
  assert.equal(end.state,'stopped');
  assert.match(end.reason,/2 次异常/);
  assert.ok(end.issue.trace);
  assert.equal(end.exceptions.count,2);
  assert.equal(f.timers.size,0);
  assert.deepEqual(calls,[0,1,2,3]);
  assert.deepEqual(end.entries.map(e=>e.status),['failed','skipped','sent','failed','waiting']);
  assert.equal(exceptionStatus(f.env).unread,2);
  assert.equal(exceptionStatus(f.env).due,true);
  assert.equal(createFollowupStore(f.env).read().exceptions.count,2);
});

test('组合跟进第二条回执暂缺，原人后续片段不补发，下一位仍按间隔完成一整轮',async t=>{
  const f=setup(t,2);
  let clicks=0;
  const service=createFollowups({...f.options,deliver:async args=>{
    if (++clicks===2) {args.reserve();throw new ItemReceiptError('原会话仍未显示新消息');}
    return f.options.deliver(args);
  }});
  t.after(()=>service.close());
  const {runId}=service.start(await f.plan(service,{mode:'sequence',templates:['您好，想跟进一下','想了解一下岗位','还在招吗？']}));
  await f.step();await f.step();
  const middle=service.status({runId});
  assert.equal(middle.state,'running');
  assert.equal(middle.exceptions.count,1);
  assert.equal(middle.entries[0].status,'pending');
  assert.equal(middle.entries[0].confirmed,1);
  assert.equal(middle.delayMs,10000);
  assert.equal(middle.issue,undefined);
  for(let i=0;i<3;i++) await f.step();
  const result=service.status({runId});
  assert.equal(result.state,'done');
  assert.equal(result.exceptions.count,1);
  assert.deepEqual(result.entries.map(e=>e.confirmed),[1,3]);
  assert.equal(clicks,5);
  assert.equal(f.sent[1].time-f.sent[0].time,20000);
  assert.equal(followupHistory(f.env,f.list[0]).pending,true);
  assert.equal(followupHistory(f.env,f.list[0]).rounds,0);
  assert.equal(followupHistory(f.env,f.list[1]).rounds,1);
  assert.equal(f.timers.size,0);
  assert.equal(exceptionStatus(f.env).total,1);
  const again=await service.sync(opts);
  assert.equal(again.items.find(i=>i.company===f.list[0].company).roundState,'pending');
});

test('关闭普通异常停机也不会绕过身份保护或点击后不明异常',async t=>{
  for (const clicked of [true,false]) {
    const f=setup(t,2);
    saveExceptionSettings(f.env,{stopAfter:0,remindAfter:0});
    const service=createFollowups({...f.options,deliver:async({reserve})=>{
      if (clicked) {reserve();throw new ItemError('点击后不能再按未发送处理');}
      throw new FollowupError('登录已变化');
    }});
    t.after(()=>service.close());
    const {runId}=service.start(await f.plan(service));
    await f.step();
    const result=service.status({runId});
    assert.equal(result.state,clicked?'stopped':'paused');
    assert.equal(result.exceptions.count,0);
    assert.equal(result.exceptions.critical,1);
    assert.equal(result.entries[1].status,'waiting');
    assert.equal(f.timers.size,0);
    assert.equal(exceptionStatus(f.env).due,false);
  }
});

test('会话翻页接受短页和重叠页，身份冲突不自动选择，返回相同页时终止',async()=>{
  const pages = [[item(1),item(2)],[item(2),item(3)],[{...item(3),mid:'other'},item(4)],[]];
  const result = await collectInboxPages(async n=>({items:pages[n-1]}));
  assert.equal(result.duplicates,2);
  assert.equal(result.items.length,4);
  assert.match(result.items[2].reason,/变化/);
  await assert.rejects(collectInboxPages(async()=>({items:[item(1)]})),/重复/);
  await assert.rejects(collectInboxPages(async()=>({items:[],more:true})),/空白/);
  assert.match(inboxPageExpression(4),/page=4/);
  assert.throws(()=>inboxPageExpression('2'));
  const expected = item(205);
  const found = await locateInboxPage(expected,async n=>({items:n===4?[expected]:[item(n)]}));
  assert.equal(found[0].bossId,expected.bossId);
  let checks = 0;
  await locateChatRow(async()=>checks===4?{status:'ready'}:{status:'scrolling',count:100*checks},
    async()=>{checks++},async()=>{});
  assert.equal(checks,4);
  await assert.rejects(locateChatRow(async()=>({status:'scrolling',count:100}),async()=>{},async()=>{}),ItemError);
});

test('取消同步会废弃局部名单，不会创建跟进任务',async t=>{
  const f = setup(t);
  let finish;
  const pending = new Promise(resolve=>{finish=resolve});
  f.options.inbox = async (_,{onProgress,cancelled})=>{
    onProgress({page:2,count:123});
    await pending;
    assert.equal(cancelled(),true);
    return {identity:'mock-account',items:f.list};
  };
  const service = createFollowups(f.options);
  const {id} = service.beginScan(opts);
  assert.equal(service.scanStatus({id}).count,123);
  assert.throws(()=>service.beginScan(opts));
  service.scanStatus({id,cancel:true});
  finish();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(service.scanStatus({id}).state,'cancelled');
  await assert.rejects(service.preview({keys:['any'],settings:service.config().settings}),/过期/);
  assert.equal(f.timers.size,0);
  assert.equal(f.sent.length,0);
});

test('两个管理台不能同时推进或恢复同一名单，原窗口过期操作不能覆盖新记录',async t=>{
  const f = setup(t);
  const one = createFollowups({...f.options,port:()=>3721});
  const {runId} = one.start(await f.plan(one));
  const two = createFollowups({...f.options,port:()=>3722});
  assert.equal(two.status({runId}).ownerPort,3721);
  assert.throws(()=>two.control({runId,action:'pause'}),/启动任务的管理台/);
  one.control({runId,action:'pause'});
  assert.equal(two.status({runId}).state,'paused');
  two.control({runId,action:'resume',confirm:true});
  assert.throws(()=>one.control({runId,action:'resume',confirm:true}),/其他投递/);
  await f.step();
  two.control({runId,action:'pause'});
  assert.throws(()=>one.control({runId,action:'resume',confirm:true}),/进度已变化/);
  two.control({runId,action:'stop'});
  assert.equal(f.sent.length,1);
  assert.equal(f.timers.size,0);
  assert.equal(applyOwner(f.env),null);
});

test('后台发送前暂停可阻止点击，继续后仅发送一次，状态轮询不推进任务',async t=>{
  const f = setup(t,1);
  const deliver = f.options.deliver;
  let release, entered;
  const gate = new Promise(resolve=>{release=resolve});
  const begun = new Promise(resolve=>{entered=resolve});
  f.options.deliver = async args=>{ entered(); await gate; return deliver(args); };
  const a = createFollowups(f.options);
  const started = a.start(await f.plan(a));
  const {runId,revision} = started;
  assert.equal(a.status({runId,revision}).entries,undefined);
  const working = f.step();
  await begun;
  a.control({runId,action:'pause'});
  assert.throws(()=>a.control({runId,action:'resume',confirm:true}));
  release();
  await working;
  assert.equal(a.status({runId}).state,'paused');
  assert.equal(f.timers.size,0);
  assert.equal(f.sent.length,0);
  a.control({runId,action:'resume',confirm:true});
  await f.step();
  assert.equal(a.status({runId}).state,'done');
  assert.equal(f.sent.length,1);
});

test('进度日志损坏时不从头运行，任务摘要可单独报告问题',async t=>{
  const f = setup(t);
  const a = createFollowups(f.options);
  const {runId} = a.start(await f.plan(a));
  await f.step();
  a.close();
  withDatabase(f.env,db=>{
    if (db) db.prepare('DELETE FROM followup_steps WHERE task_id=? AND rev=(SELECT max(rev) FROM followup_steps)').run(runId);
    else appendFileSync(join(f.env.BOSS_JOB_HOME,'chats','followup-task',runId+'.jsonl'),'{');
  });
  const b = createFollowups(f.options);
  assert.equal(b.summary().state,'damaged');
  assert.throws(()=>b.config(),/损坏/);
  assert.throws(()=>b.control({runId,action:'resume',confirm:true}),/损坏/);
  assert.equal(f.timers.size,0);
  assert.equal(f.sent.length,1);
});
