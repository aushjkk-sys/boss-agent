import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { PAGE_RISK_EXPR } from '../src/core/safety.mjs';
import { readInboxPage, collectInboxPages, FollowupError } from '../src/core/followup-page.mjs';
import { importWorkbench } from '../src/core/workbench-import.mjs';
import { listWorkbench, saveWorkbench, workbenchBlock, workbenchIndex } from '../src/core/workbench.mjs';
import { loadTracker, trackedHistory, saveTracker } from '../src/core/tracker.mjs';
import { withDatabase } from '../src/core/database.mjs';
import { localDay } from '../src/core/workbench-model.mjs';
import { filterRows, workbenchCsv } from '../src/web/workbench-list.js';
import { startWeb } from '../src/web/server.mjs';

const firstTime = new Date(2025,2,12,10).getTime();
const me = jobId => ({jobId,company:'云帆',initiator:'me',position:{title:'后端开发',city:'杭州',salary:'10-15K',firstTime}});
const local = (id,status='applied') => ({id,status,title:'本地岗位',company:'原公司',updatedAt:new Date(firstTime).toISOString()});
const manual = extra => ({key:'manual-'+randomUUID(),revision:'',stage:'offer',appliedOn:'2025-03-10',
  company:'云帆',title:'后端开发',channel:'内推',...extra});
function setup(t) {
  const env = {BOSS_JOB_HOME:mkdtempSync(join(tmpdir(),'boss-import-test-'))};
  t.after(()=>rmSync(env.BOSS_JOB_HOME,{recursive:true,force:true}));
  const history = ()=>trackedHistory(env);
  const list = ()=>listWorkbench(env,history());
  const run = (items,options={})=>importWorkbench({env,history,cancelled:()=>false,
    inbox:async()=>({identity:'account',items}),...options});
  return {env,history,list,run};
}

test('多页会话按真实发起人导入，已存在的岗位不读历史，HR 职务不能当作岗位名',async t=>{
  const {env,run,list}=setup(t);
  saveTracker({jobs:{old:local('old')}},env);
  const calls=[];
  function friend(id,uid) {
    return {encryptBossId:'hr'+uid,encryptJobId:id,uid,name:'小王',title:'招聘主管',brandName:'云帆',
      chatStatus:0,itemType:0,friendSource:1,securityId:'temp',lastMsg:'私聊内容',lastTS:firstTime+5000,
      unreadMsgCount:1,lastMessageInfo:{fromId:uid,toId:1,msgId:30,msgTime:firstTime+5000,showText:'私聊内容'}};
  }
  const source = [[friend('old',15),friend('new',16)],[friend('from-hr',17),friend('bad',18)]];
  const fetch = async (url,options)=>{
    const {pathname,searchParams:q} = new URL(url);
    if (pathname.endsWith('getGeekFriendList.json')) {
      const page=Number(new URLSearchParams(options.body).get('page'));
      assert.equal(options.method,'POST');
      return {json:async()=>({code:0,zpData:{result:source[page-1],hasMore:page<2}})};
    }
    const uid=Number(q.get('bossId').slice(2));
    calls.push([uid,pathname.split('/').at(-1)]);
    const f=source.flat().find(row=>row.uid===uid);
    const incoming={mid:30,time:firstTime+5000,from:{uid},to:{uid:1},uncount:0,type:1,body:{text:'私聊内容'}};
    let data;
    if (pathname.endsWith('getBossData')) {
      data={data:{...f,bossId:uid,bothTalked:uid!==17,encryptJobId:uid===18?'other':f.encryptJobId}};
    } else {
      assert.ok(pathname.endsWith('historyMsg'));
      data=q.get('page')==='1' ? {messages:[incoming],hasMore:uid!==17,minMsgId:30} :
        {hasMore:false,messages:[{...incoming,mid:20,time:firstTime,from:{uid:1},to:{uid}},
          {...incoming,mid:10,time:firstTime-500,uncount:1,type:3,bizType:21050003,
            body:{type:8,jobDesc:{jobName:'研发实习生',cityName:'杭州',salary:'300元/天'}}}]};
    }
    return {ok:true,json:async()=>({code:0,zpData:data})};
  };
  const cdp={async send(method,{expression}){
    assert.equal(method,'Runtime.evaluate');
    const value=expression===PAGE_RISK_EXPR ? {href:'https://www.zhipin.com/web/geek/chat'} :
      await runInNewContext(expression,{fetch,URLSearchParams,AbortSignal});
    return {result:{value:structuredClone(value)}};
  }};
  const counts=await run(null,{inbox:async(_,opts)=>{
    assert.ok(opts.all && opts.checkInitiator && opts.resolveCards);
    const batch=await collectInboxPages(page=>readInboxPage(cdp,{page,knownJobs:opts.knownJobs,
      initiatorFor:opts.checkInitiator,resolveCards:true}));
    assert.equal(batch.pages,2);
    return {identity:'account',...batch};
  }});
  assert.deepEqual(counts,{total:4,existing:1,added:1,hr:1,unknown:1,duplicates:0});
  assert.ok(!calls.some(([uid])=>uid===15));
  assert.equal(calls.filter(([uid])=>uid===16).length,3);
  const record=list().find(r=>r.imported);
  assert.equal(record.title,'研发实习生');
  assert.equal(record.salary,'300元/天');
  assert.equal(record.city,'杭州');
  assert.equal(record.appliedOn,localDay(new Date(firstTime)));
  assert.doesNotMatch(JSON.stringify(record),/私聊内容|招聘主管|securityId|bossId|lastMsg/);
});

test('已有投递、待核实、忽略、面试、归档和手动链接不覆盖，浏览记录可补录且不生成发送回执',async t=>{
  const {env,history,list,run}=setup(t);
  const jobs=Object.fromEntries(['applied','pending','ignored','interview','seen'].map(s=>[s,local(s,s)]));
  saveTracker({jobs},env);
  const original=list().find(r=>r.jobId==='applied');
  saveWorkbench(env,{...original,stage:'r2',note:'面试备注',archived:true},history);
  saveWorkbench(env,manual({url:'https://www.zhipin.com/job_detail/by-link.html?from=chat#abc'}),history);
  const before=list();
  const counts=await run([...Object.keys(jobs).map(me),me('by-link'),me('seen'),
    {initiator:'hr',jobId:'hr'}, {initiator:'unknown',jobId:'unknown'}, {initiator:'me',jobId:'mixed'}]);
  assert.deepEqual(counts,{total:10,added:1,existing:5,hr:1,unknown:2,duplicates:1});
  assert.deepEqual(list().filter(r=>!r.imported),before);
  const one=list().find(r=>r.imported);
  assert.equal(one.channel,'BOSS 自动导入');
  assert.equal(one.stage,'applied');
  assert.equal(one.jobId,'seen');
  assert.equal(one.url,'https://www.zhipin.com/job_detail/seen.html');
  assert.equal(one.events.length,1);
  assert.deepEqual(loadTracker(env).jobs,jobs);
  assert.equal(existsSync(join(env.BOSS_JOB_HOME,'first-contacts')),false);
  assert.equal(workbenchBlock(env,one.jobId),'');
  saveWorkbench(env,{...one,stage:'offer',title:'我改的岗位名',jobId:'fake',url:'javascript:1',
    note:'不覆盖',channel:'其他',archived:true},history);
  const after=list();
  const edited=after.find(r=>r.imported);
  assert.equal(edited.channel,one.channel);
  assert.equal(edited.url,one.url);
  assert.equal(edited.title,'我改的岗位名');
  assert.equal(edited.events.length,2);
  assert.match(workbenchBlock(env,'seen'),/归档/);
  assert.deepEqual((await run([me('seen')])).existing,1);
  assert.deepEqual(list(),after);
  assert.equal(filterRows([one],{origin:'boss'}).length,0);
  assert.equal(filterRows([one],{origin:'imported'}).length,1);
  assert.match(workbenchCsv([one]),/BOSS 自动导入","历史同步/);
});

test('只基于可信链接提取岗位 ID，无有效链接时核对公司、职位和城市，不误判不同岗位编号',()=>{
  const index=workbenchIndex([{manual:true,...manual({url:'https://m.zhipin.com/job_detail/a%2Bb.html?x=1'})},
    {manual:true,...manual({city:'杭州',url:'https://evilzhipin.com/job_detail/c.html'})}]);
  assert.deepEqual([...index.ids],['a+b']);
  assert.ok(index.matchesManual({company:' 云帆',title:'后端 开发',city:'杭州'}));
  assert.ok(!index.matchesManual({company:'云帆',title:'后端开发',city:'北京'}));
  assert.ok(!index.matchesManual({company:'云帆',title:'数据开发',city:'杭州'}));
  const linked=workbenchIndex([{manual:true,...manual({url:'https://www.zhipin.com/job_detail/old.html'})}]);
  assert.equal(linked.matchesManual(me('new').position),false);
});

test('同步期间手动新增的记录优先，信息不足时可补填，不拿同步时间当投递日期',async t=>{
  const {env,history,run,list}=setup(t);
  const counts=await run(null,{inbox:async()=>{
    saveWorkbench(env,manual({city:'杭州'}),history);
    return {identity:'account',items:[me('manual'),{...me('missing'),company:'另一家',position:{}}]};
  }});
  assert.equal(counts.existing,1);
  const row=list().find(r=>r.imported);
  assert.equal(row.title,'');
  assert.equal(row.appliedOn,'');
  saveWorkbench(env,{...row,title:'测试工程师',city:'天津',stage:'r1'},history);
  assert.equal(list().find(r=>r.imported).appliedOn,'');
  assert.throws(()=>saveWorkbench(env,{...row,stage:'offer'},history),/刷新/);
  assert.match(workbenchBlock(env,'missing'),/一面/);
  assert.throws(()=>saveWorkbench(env,{...manual({appliedOn:''})},history),/日期/);
  assert.throws(()=>saveWorkbench(env,{...row,key:'boss-'+'1'.repeat(64),revision:''},history),/确认投递/);
});

test('导入 1000 条后重复同步零新增，结果可重新打开',async t=>{
  const {list,run}=setup(t);
  const entries=Array.from({length:1000},(_,i)=>me('job-'+i));
  assert.equal((await run(entries)).added,1000);
  assert.equal(list().length,1000);
  const again=await run(entries);
  assert.deepEqual(again,{total:1000,existing:1000,added:0,duplicates:0,hr:0,unknown:0});
  assert.equal(list().length,1000);
});

test('SQLite 写入中途出错时整批回滚',{skip:!process.getBuiltinModule?.('node:sqlite')},async t=>{
  const {env,list,run}=setup(t);
  withDatabase(env,db=>db.exec("CREATE TRIGGER stop_second BEFORE INSERT ON workbench_events WHEN (SELECT count(*) FROM workbench)>1 BEGIN SELECT RAISE(ABORT,'test'); END"),{write:true});
  await assert.rejects(run([me('one'),me('two')]),/数据库/);
  assert.deepEqual(list(),[]);
});

async function dashboard(t,inbox) {
  const ctx=setup(t);
  const server=await startWeb({port:0,env:ctx.env,handlers:{},workbenchInbox:inbox});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const api=async(route,data={},status=200)=>{
    const resp=await fetch(base+'/api/'+route,{method:'POST',headers:{
      'Content-Type':'application/json','X-Boss-Local':'1',Origin:base},body:JSON.stringify(data)});
    const body=await resp.json();
    assert.equal(resp.status,status,JSON.stringify(body));
    return body;
  };
  const start=()=>api('workbench/import',{confirm:true});
  const finish=async id=>{
    for(let tries=0; tries<40; tries++){
      const state=await api('workbench/import-status',{id});
      if (state.state!=='reading') return state;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail('同步未完成');
  };
  return {...ctx,api,start,finish};
}

test('Web 仅手动启动，同步可查进度、刷新、取消，拒绝并发与旧任务取消请求',async t=>{
  let release,calls=0;
  const {env,api,start,finish}=await dashboard(t,async(_,{onProgress,cancelled})=>{
    calls++;
    onProgress({count:80,page:2});
    if (calls===1) await new Promise(resolve=>{release=resolve;});
    if (cancelled()) throw new FollowupError('已取消');
    return {identity:'account',items:[me('one')],pages:1};
  });
  assert.deepEqual((await api('workbench')).rows,[]);
  await api('workbench/import',{},400);
  await api('workbench/import',{confirm:'true'},400);
  assert.equal(calls,0);
  const first=await start();
  const reload=(await api('workbench')).importStatus;
  assert.equal(reload.id,first.id);
  assert.equal(reload.page,2);
  assert.equal(reload.count,80);
  assert.equal(reload.state,'reading');
  assert.ok(existsSync(join(env.BOSS_JOB_HOME,'apply.lock')));
  await api('workbench/import',{confirm:true},400);
  await api('followups/scan',{},400);
  await api('applications/start',{},400);
  assert.equal(calls,1);
  await api('workbench/import-status',{id:'stale',cancel:true},400);
  assert.equal((await api('workbench/import-status',{id:first.id,cancel:true})).cancelling,true);
  release();
  assert.equal((await finish(first.id)).state,'cancelled');
  assert.equal(existsSync(join(env.BOSS_JOB_HOME,'apply.lock')),false);
  assert.deepEqual((await api('workbench')).rows,[]);
  const next=await start();
  await api('workbench/import-status',{id:first.id,cancel:true},400);
  assert.equal((await finish(next.id)).counts.added,1);
  const {rows,importStatus}=await api('workbench');
  assert.equal(importStatus.state,'done');
  assert.equal(rows.length,1);
  const {key,revision}=rows[0];
  await api('workbench/save',{key,revision,title:'自己补录',appliedOn:'2025-03-12',stage:'r2',note:'通过一面'});
  assert.equal((await finish((await start()).id)).counts.added,0);
  const latest=(await api('workbench')).rows[0];
  assert.equal(latest.title,'自己补录');
  assert.equal(latest.stage,'r2');
  assert.equal(latest.note,'通过一面');
  assert.equal(latest.events.length,2);
  assert.deepEqual((await api('history')).jobs,[]);
});

test('已有其他进程在投递、同步时切换账号或读取失败，均不导入或覆盖',async t=>{
  let calls=0;
  const {env,start,finish,api}=await dashboard(t,async(_,options)=>{
    calls++;
    options.onProgress({count:1,page:1});
    throw new FollowupError('登录账号已变化，请重新同步会话');
  });
  const lock=join(env.BOSS_JOB_HOME,'apply.lock');
  writeFileSync(lock,JSON.stringify({pid:process.pid}));
  const busy=await finish((await start()).id);
  assert.equal(busy.state,'failed');
  assert.match(busy.reason,/忙/);
  assert.equal(calls,0);
  assert.equal(JSON.parse(readFileSync(lock,'utf8')).pid,process.pid);
  rmSync(lock);
  const failed=await finish((await start()).id);
  assert.equal(failed.state,'failed');
  assert.match(failed.reason,/账号已变化/);
  assert.ok(failed.trace);
  assert.equal(existsSync(lock),false);
  assert.deepEqual((await api('workbench')).rows,[]);
});

test('专用浏览器未登录时显示引导，不能把前端传入的岗位作为同步结果',async t=>{
  const {api,finish}=await dashboard(t);
  const job=await api('workbench/import',{confirm:true,items:[me('fake')]});
  const status=await finish(job.id);
  assert.equal(status.state,'failed');
  assert.match(status.reason,/登录 BOSS/);
  assert.deepEqual((await api('workbench')).rows,[]);
});
