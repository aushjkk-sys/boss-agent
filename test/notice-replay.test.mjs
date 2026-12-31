import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startWeb } from '../src/web/server.mjs';
import { createTaskStore } from '../src/web/task-store.mjs';
import { recordGreetUsage } from '../src/core/safety.mjs';
import { contactState, trackedJob } from '../src/core/tracker.mjs';
import { noticeReplay } from './fixtures/notice-replay.mjs';

async function runOnce(t, {limit=150, pending=0, speed, ...options} = {}) {
  const home = mkdtempSync(join(tmpdir(),'boss-notice-replay-'));
  const env = {BOSS_JOB_HOME:home};
  const store = createTaskStore(env, Date.now);
  let settle;
  const finished = new Promise(resolve=>{ settle=resolve; });
  const replay = noticeReplay({...options,onStep() {
    const [task] = store.list().items;
    if (task.state !== 'running') settle();
  }});
  // Start deliberately out of sync with the total on the simulated site.
  recordGreetUsage(37,env,replay.taskOptions.now());
  const server = await startWeb({port:0,env,handlers:{},taskOptions:replay.taskOptions});
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    rmSync(home,{recursive:true,force:true});
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const requests = [];
  server.on('request',req=>requests.push(req.url));
  async function post(route,body) {
    const res = await fetch(origin+'/api/tasks/'+route,{method:'POST',body:JSON.stringify(body),
      headers:{origin,'x-boss-local':'1','content-type':'application/json'}});
    const value = await res.json();
    assert.equal(res.status,200,JSON.stringify(value));
    return value;
  }
  const {token} = await post('preview',{name:'离线回放',mode:'platform',limit,speed,keywordSource:'local',
    prefs:{cities:['全国'],keywords:['agent实习'],directions:['agent'],jobTypes:['实习']}});
  const started = await post('start',{token,confirm:true,speed});
  await finished;
  const {task,items,usage,activeId} = await post('list',{});
  assert.deepEqual(requests,['/api/tasks/preview','/api/tasks/start','/api/tasks/list']);
  assert.equal(items.length,1);
  assert.equal(items[0].onePerCompany,undefined);
  assert.equal(Object.hasOwn(items[0],'companies'),false);
  assert.equal(started.id,task.id);
  assert.equal(task.speed,speed ?? 'normal');
  assert.equal(activeId,null);
  assert.equal(task.counts.pending,pending,task.reason);
  assert.equal(task.counts.attempted,replay.clicks.length);
  assert.equal(task.counts.sent,replay.receipts.length);
  assert.equal(usage.greets,37+task.counts.attempted);
  assert.equal(new Set(replay.clicks).size,replay.clicks.length);
  assert.equal(new Set(replay.receipts.map(r=>r.encryptBossId)).size,replay.receipts.length);
  return {...replay,task,usage,env};
}

test('第 121 岗工作经历不匹配，单次启动跨页补足 150 岗，保留防重且不点个人中心', {timeout:60000}, async t=>{
  const {task,pages,actions,receipts,clicks,usage,env} = await runOnce(t,{mismatchJobs:['job121']});
  assert.equal(task.state,'done',task.reason);
  assert.equal(task.counts.sent,150);
  assert.equal(task.counts.filtered,1);
  assert.equal(task.counts.duplicates,0);
  assert.equal(task.exceptions.count,0);
  assert.equal(task.exceptions.critical,0);
  assert.equal(clicks.length,151);
  assert.equal(clicks.at(-1),'job151');
  assert.equal(receipts.some(row=>row.encryptJobId==='job121'),false);
  assert.deepEqual(pages,[1,2,3,4,5,6]);
  assert.deepEqual(actions,[{at:120,innerText:'好'}]);
  assert.equal(usage.platform.kind,'reminder');
  assert.equal(usage.platform.count,120);
  assert.ok(task.log.some(e=>e.kind==='skip' && e.title.includes('121') && e.note.includes('工作经历不匹配')));
  assert.equal(trackedJob(env,'job121').status,'ignored');
  assert.equal(contactState({id:'another',bossId:'hr121'},env).attempted,true);
  assert.equal(trackedJob(env,'job122').status,'applied');
});

test('经历不匹配不占同公司其他招聘者的名额，连续被拦截后可直接翻页',async t=>{
  const {task,pages,receipts,actions,usage} = await runOnce(t,{duplicateCompanies:true,
    limit:28,mismatchJobs:['job9','job29','job30']});
  assert.equal(task.state,'done',task.reason);
  assert.deepEqual(pages,[1,2]);
  assert.equal(task.counts.sent,28);
  assert.equal(task.counts.filtered,3);
  assert.equal(task.counts.duplicates,0);
  assert.equal(task.exceptions.count,0);
  assert.equal(receipts.some(row=>row.encryptJobId==='job10'),true);
  assert.equal(receipts.at(-1).encryptJobId,'job31');
  assert.deepEqual(actions,[]);
  assert.equal(usage.platform,undefined);
});

for (const speed of ['normal','fast']) test(speed+' Web 一次启动连续确认 150 岗，真实 120 次提醒只点一次“好”，不暂停、不重发、不点第 151 岗',
  {timeout:60000}, async t=>{
    const {task,pages,actions,usage} = await runOnce(t,{speed});
    assert.equal(task.timing.waitingMs,speed==='fast' ? 4*2500 : 149*8000);
    assert.equal(task.state,'done',task.reason);
    assert.equal(task.counts.sent,150);
    assert.equal(task.counts.attempted,150);
    assert.deepEqual(pages,[1,2,3,4,5]);
    assert.deepEqual(actions,[{at:120,innerText:'好'}]);
    assert.equal(usage.platform.count,120);
    assert.equal(usage.platform.remaining,30);
    assert.match(task.reason,/已达到/);
  });

test('Web 单次启动跨页投递，135 家公司中的 150 位不同招聘者均可联系', {timeout:60000}, async t=>{
  const {task,pages,receipts,actions,clicks} = await runOnce(t,{duplicateCompanies:true});
  assert.equal(task.state,'done',task.reason);
  assert.equal(task.counts.sent,150);
  assert.equal(task.counts.duplicates,0);
  assert.equal(new Set(receipts.map(row=>row.brandName)).size,135);
  assert.equal(clicks.at(-1),'job150');
  assert.deepEqual(pages,[1,2,3,4,5]);
  assert.deepEqual(actions,[{at:120,innerText:'好'}]);
});

test('其他设备已用掉部分沟通机会，单次启动只完成最后两岗就按平台信号停止', {timeout:15000}, async t=>{
  const {task,clicks,actions,usage} = await runOnce(t,{previous:148,finalPrompt:'这是今天最后一次沟通机会\n好'});
  assert.equal(task.state,'stopped',task.reason);
  assert.match(task.reason,/已确认.*最后一次/);
  assert.equal(task.counts.sent,2);
  assert.equal(usage.platform.kind,'last');
  assert.deepEqual(clicks,['job1','job2']);
  assert.deepEqual(actions,[{at:149,innerText:'好'}]);
});

for (const speed of ['normal','fast']) test(speed+' 同一任务按真实顺序处理 120 提醒和 150 上限，不把平台拒绝的点击计为成功', {timeout:60000}, async t=>{
  const {task,clicks,actions,usage} = await runOnce(t,{previous:68,pending:1,speed});
  assert.equal(task.state,'stopped',task.reason);
  assert.match(task.reason,/沟通已达上限/);
  assert.equal(task.counts.sent,82);
  assert.equal(clicks.length,83);
  assert.equal(usage.platform.kind,'limit');
  assert.equal(usage.platform.count,150);
  assert.equal(usage.platform.remaining,undefined);
  assert.deepEqual(actions,[{at:120,innerText:'好'}]);
  assert.deepEqual(task.log.filter(e=>e.title==='BOSS 平台提示').map(e=>e.note),
    ['今日沟通已达上限 · 今日已沟通 150 次','收到次数提醒 · 今日已沟通 120 次 · 提示时还剩 30 次']);
});

test('恰好在平台最后一次沟通时达到用户目标，显示已完成并保留停止原因', {timeout:15000}, async t=>{
  const {task,clicks} = await runOnce(t,{limit:2,previous:148,finalPrompt:'这是今天最后一次沟通机会\n好'});
  assert.equal(task.state,'done',task.reason);
  assert.match(task.reason,/已达到.*最后一次/);
  assert.equal(task.counts.sent,2);
  assert.deepEqual(clicks,['job1','job2']);
});
