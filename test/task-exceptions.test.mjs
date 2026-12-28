import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { exceptionStatus, newExceptions, noteException, reviewExceptions, saveExceptionSettings } from '../src/core/task-exceptions.mjs';
import { diagnosticScope, failure, readDiagnostics } from '../src/core/diagnostics.mjs';
import { startWeb } from '../src/web/server.mjs';

function setup(t) {
  const BOSS_JOB_HOME = mkdtempSync(join(tmpdir(),'boss-exceptions-'));
  t.after(()=>rmSync(BOSS_JOB_HOME,{recursive:true,force:true}));
  return {BOSS_JOB_HOME};
}

test('跨任务默认在第 50 次未查看时提醒，已保存的 5 次和关闭选项保留',t=>{
  const env = setup(t);
  for (let i=1;i<=50;i++) {
    noteException(env,{},'单次失败');
    assert.equal(exceptionStatus(env).due,i===50);
  }
  reviewExceptions(env,{total:45});
  assert.equal(exceptionStatus(env).due,false);
  for (const remindAfter of [5,0]) {
    saveExceptionSettings(env,{stopAfter:3,remindAfter});
    assert.deepEqual(exceptionStatus({...env}),{stopAfter:3,remindAfter,total:50,unread:5,due:remindAfter===5});
  }
});

test('同一次业务失败的多行日志只计一次，任务停机次数与跨任务提醒相互独立',async t=>{
  const env = setup(t);
  const initial = exceptionStatus(env);
  assert.deepEqual(initial,{stopAfter:3,remindAfter:50,total:0,unread:0,due:false});
  const run = {exceptions:newExceptions(initial)};
  await diagnosticScope(env,'worker','followups/next',async()=>{
    failure('followup.send',new Error('底层失败'));
    failure('followup.send',new Error('外层失败'));
    assert.equal(noteException(env,run,'失败一'),'');
  });
  assert.equal(readDiagnostics(env,{trace:run.exceptions.trace}).records.filter(r=>r.stage==='task.exception').length,1);
  assert.equal(exceptionStatus(env).unread,1);
  saveExceptionSettings(env,{stopAfter:0,remindAfter:2});
  assert.equal(noteException(env,run,'失败二'),'');
  const seen = exceptionStatus(env);
  assert.equal(seen.due,true);
  assert.match(noteException(env,run,'失败三'),/3 次异常/);
  const other = {exceptions:newExceptions(exceptionStatus(env))};
  for (let i=0;i<5;i++) assert.equal(noteException(env,other,'另一任务'),'');
  assert.equal(other.exceptions.count,5);
  assert.equal(reviewExceptions(env,seen).unread,6);
  assert.equal(reviewExceptions(env,{total:1}).unread,6);
  assert.equal(reviewExceptions(env,{total:8}).unread,0);
  assert.equal(exceptionStatus({...env}).due,false);
  assert.equal(noteException(env,other,'账号切换',{critical:true}),'');
  assert.equal(other.exceptions.critical,1);
  assert.equal(other.exceptions.count,5);
  assert.equal(exceptionStatus(env).unread,1);
});

test('关闭提醒不影响停机，提醒文件损坏也不阻止任务按默认次数处理',t=>{
  const env = setup(t);
  saveExceptionSettings(env,{stopAfter:1,remindAfter:0});
  assert.match(noteException(env,{},'失败'),/1 次异常/);
  assert.equal(exceptionStatus(env).due,false);
  writeFileSync(join(env.BOSS_JOB_HOME,'task-exceptions.json'),'bad');
  writeFileSync(join(env.BOSS_JOB_HOME,'task-exception-count.json'),'bad');
  assert.ok(exceptionStatus(env).warning);
  const run = {};
  for (let i=1;i<=3;i++) assert.equal(!!noteException(env,run,'失败'),i===3);
  assert.throws(()=>reviewExceptions(env,{total:0}),/重新打开/);
});

test('Web 保存与查看只改本机提醒，拒绝非法输入、越界确认和伪造累计数',async t=>{
  const env = setup(t);
  const server = await startWeb({port:0,env,handlers:{}});
  t.after(()=>server.close());
  async function call(suffix='',data={},status=200) {
    const r = await fetch('http://127.0.0.1:'+server.address().port+'/api/exceptions'+suffix,{
      method:'POST',headers:{'content-type':'application/json','x-boss-local':'1'},body:JSON.stringify(data)});
    assert.equal(r.status,status);
    return r.json();
  }
  assert.equal((await call()).running,false);
  for (const v of [null,'3',-1,0.5,10000]) {
    await call('/save',{stopAfter:v,remindAfter:1},400);
    await call('/save',{stopAfter:1,remindAfter:v},400);
  }
  await call('/review',{total:2},400);
  assert.equal((await call('/save',{stopAfter:2,remindAfter:1,total:8,reviewed:10})).total,0);
  noteException(env,{},'失败');
  assert.equal((await call()).due,true);
  assert.equal((await call()).unread,1);
  assert.equal((await call('/review',{total:1})).due,false);
  assert.equal(exceptionStatus(env).stopAfter,2);
});
