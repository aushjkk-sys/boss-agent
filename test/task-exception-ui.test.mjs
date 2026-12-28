import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExceptionNotices, exceptionPreview, exceptionSummary } from '../src/web/task-exceptions.js';
import { noticeQueue } from '../src/web/feedback.js';
import { createExceptionLog, exceptionRow } from '../src/web/exception-log.js';

const stats = {stopAfter:3,remindAfter:5,total:12,unread:5,due:true};
const counts = {stopAfter:3,count:1,critical:0};
const done = {state:'done',runId:'one',exceptions:counts};

test('异常表格保留任务、招聘者、原因及本轮次数，外部内容只作为文本显示',()=>{
  const escape = s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
  const row = {at:'2026-12-28T10:30:00Z',trace:'abc',runId:'1234',kind:'followups',company:'<img src=x>',
    title:'研发',bossName:'李经理',reason:'" onclick="alert(1)<script>',count:2,total:3,outcome:'continue'};
  const html = exceptionRow(row,escape);
  assert.match(html,/HR 跟进.*&lt;img.*研发 · 李经理.*&quot; onclick=.*&lt;script>.*跳过继续.*本轮 2 \/ 3 次/);
  assert.doesNotMatch(html,/<img|<script|" onclick="/);
  assert.match(html,/data-ex-run="1234".*data-ex-trace="abc"/);
  assert.doesNotMatch(exceptionRow({...row,outcome:'critical'},escape),/本轮/);
});

test('异常页面丢弃慢查询，已查看后旧请求也不能恢复旧计数',async t=>{
  const controls = new Map(), pending = [], clicks = {};
  const previous = globalThis.document;
  const get = id=>{
    if (!controls.has(id)) controls.set(id,{dataset:{},value:'',addEventListener(){},reset(){}});
    return controls.get(id);
  };
  globalThis.document = {getElementById:get,querySelectorAll:()=>[]};
  t.after(()=>{if(previous) globalThis.document=previous; else delete globalThis.document;});
  const log = createExceptionLog({
    api:(route,args)=>new Promise(resolve=>pending.push({route,args,resolve})),
    click:(id,fn)=>{clicks[id]=fn;},listen:()=>{},esc:String,
  });
  get('exceptionDays').value='14';
  const data = {status:stats,records:[],page:1,pageSize:20,matches:0};
  const first = log.open();
  get('exceptionQuery').value=' 开发 ';
  const next = clicks.exceptionReload();
  assert.equal(pending[1].route,'exceptions/log');
  assert.equal(pending[1].args.query,'开发');
  pending[1].resolve(data);
  await next;
  assert.equal(get('exceptionReview').dataset.reviewTotal,12);
  pending[0].resolve({...data,status:{...stats,total:9},matches:1});
  await first;
  assert.match(get('exceptionMatches').textContent,/共 0 条/);
  const refresh = clicks.exceptionReload();
  log.showStatus({...stats,unread:0,due:false});
  pending[2].resolve(data);
  await refresh;
  assert.equal(get('exceptionReview').disabled,true);
  assert.equal(get('exceptionReview').dataset.reviewTotal,undefined);
  assert.equal(get('exceptionUnread').textContent,0);
});

test('核对提示只在达到跨任务阈值时引导看日志，按钮与确认流程独立',()=>{
  assert.match(exceptionPreview(stats),/本轮累计 3 次.*累计 5 次.*可照常启动.*#exceptions/);
  assert.doesNotMatch(exceptionPreview({...stats,due:false}),/查看异常日志/);
  assert.match(exceptionPreview({...stats,stopAfter:0}),/不因可跳过异常的次数停止/);
  assert.equal(exceptionPreview(), '');
  assert.equal(exceptionSummary({...done,state:'running'}),'');
  assert.equal(exceptionSummary({...done,working:true}),'');
  assert.equal(exceptionSummary(done),'可跳过异常 1 次');
});

test('三个入口在任务运行中不查询也不提示，跨页轮询、暂停继续、终态刷新只提示一次',async()=>{
  for (const kind of ['tasks','applications','followups']) {
    const notices=[], reads=[];
    const watcher=createExceptionNotices({api:async route=>{reads.push(route);return stats;},
      alertUser:value=>{if(value) notices.push(value);}});
    const status=kind==='tasks'?'tasks/list':kind+'/status';
    const finished=kind==='tasks'?{items:[{...done,id:'one'}]}:done;
    await watcher.watch(status,finished);
    await watcher.watch(kind+'/preview',{policy:stats});
    await watcher.watch(kind+'/start',{...done,state:'running'});
    for(let i=0;i<3;i++) await watcher.watch(status,kind==='tasks'?{activeId:'one'}:{...done,state:'running'});
    await watcher.watch(kind+'/control',{...done,state:'paused'});
    await watcher.watch(kind+'/control',{...done,state:'running'});
    assert.equal(reads.length,0);
    assert.equal(notices.length,0);
    await watcher.watch(status,finished);
    await watcher.watch(status,finished);
    assert.deepEqual(reads,['exceptions']);
    assert.equal(notices.length,1);
    assert.equal(notices[0].reviewTotal,12);
    assert.match(notices[0].title,/5 次异常未查看/);
  }
});

test('新任务已启动、用户已处理、累计不足、查询失败时不弹出过期提醒',async()=>{
  for(const scenario of ['next','cleared','offline','low','running']) {
    let resolve;
    const wait=new Promise(r=>{resolve=r;});
    const notices=[];
    const watcher=createExceptionNotices({api:async()=>{
      await wait;
      if (scenario==='offline') throw Error('offline');
      return {...stats,due:scenario!=='low',running:scenario==='running'};
    },alertUser:v=>{if(v) notices.push(v);}});
    await watcher.watch('applications/start',{...done,state:'running'});
    const pending=watcher.watch('applications/next',done);
    if(scenario==='next') watcher.watch('followups/start',{runId:'two',state:'running'});
    if(scenario==='cleared') watcher.clear();
    resolve();
    await pending;
    assert.deepEqual(notices,[]);
  }
});

test('累计提醒不遮挡需要用户处理的任务中断',()=>{
  const q=noticeQueue();
  q.put('task-outcome',{title:'账号已切换'});
  q.put('exception-reminder',{title:'建议查看日志'});
  assert.equal(q.current().source,'task-outcome');
  q.dismiss(q.current());
  assert.equal(q.current().source,'exception-reminder');
});

test('同一任务的中断和累计提醒合成一条，关闭后不再弹出第二条',()=>{
  const q=noticeQueue();
  q.put('task-outcome',{title:'任务已停止',runId:'a'});
  q.put('exception-reminder',{title:'查看异常',eventId:'b'});
  assert.equal(q.related(q.current()),undefined);
  q.put('exception-reminder',{title:'查看异常',eventId:'a'});
  const alert=q.current(), reminder=q.related(alert);
  assert.equal(reminder.issue.eventId,'a');
  q.dismiss(alert);
  q.dismiss(reminder);
  assert.equal(q.current(),undefined);
});
