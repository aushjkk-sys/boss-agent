import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspace } from '../src/web/workspace.mjs';
import { workbenchQuery } from '../src/web/workbench-pages.mjs';
import { existingPositions, listWorkbench, insertImportedJobs, saveWorkbench, bossKey } from '../src/core/workbench.mjs';
import { markJobStatus, saveTracker } from '../src/core/tracker.mjs';
import { databaseFile, withDatabase } from '../src/core/database.mjs';
import { migrations } from '../src/core/storage-migrations.mjs';
import { createTaskCenter } from '../src/web/task-center.mjs';
import { filterRows, insights, workbenchCsv } from '../src/web/workbench-list.js';

const sqlite=process.getBuiltinModule?.('node:sqlite');
const sqlTest=sqlite ? test : test.skip;
const form=()=>({key:'manual-'+randomUUID(),revision:'',stage:'r8',title:'Java 开发',company:'样例科技',
  city:'杭州',channel:'内推',jobType:'校招',appliedOn:'2026-01-12',note:'复盘，工作流',nextAction:'二次确认'});
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'wb-pages-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={BOSS_JOB_HOME:dir};
  const {history}=createWorkspace(env);
  return {dir,env,history,query:(params={})=>workbenchQuery(env,history,params)};
}
const positions=n=>Array.from({length:n},(_,i)=>({jobId:'job-'+i,company:'企业'+i,title:'Java 工程师',
  city:i%2 ? '青岛' : '杭州',appliedOn:i%4 ? '2026-03-15' : ''}));

test('分页与原列表筛选、排序、跨页导出分析一致，详情才返回历史记录',async t=>{
  const {env,history,query}=fixture(t);
  assert.equal((await query()).total,0);
  insertImportedJobs(env,positions(36),history);
  const item=form();
  saveWorkbench(env,item,history);
  let {row}=await query({action:'detail',key:item.key});
  assert.equal(row.events.length,1);
  saveWorkbench(env,{...row,stage:'offer'},history);
  ({row}=await query({action:'detail',key:item.key}));
  saveWorkbench(env,{...row,stage:'failed',failedAt:'r8',reason:'沟通经验'},history);
  saveWorkbench(env,{...form(),title:'=求和',archived:true},history);
  saveWorkbench(env,{...form(),stage:'r9',nextAt:'2026-01-15T10:00'},history);
  markJobStatus(['bare'],'pending',{env,job:{id:'bare',company:'BOSS',title:'Java',bossId:'private-boss'},note:'隐藏备忘'});
  const all=listWorkbench(env,history());
  for(const filters of [{},{sort:'applied'},{sort:'next'},{sort:'oldest'},{origin:'imported',query:'java 杭州'},
    {scope:'next'},{scope:'archived'},{scope:'interviews'},{scope:'offers'},{scope:'failed'},
    {stage:'done',query:'第 8 面未通过 沟通'},{stage:'active'},{channel:'内推',jobType:'校招'},
    {from:'2026-03-01',until:'2026-03-31'},{until:'2026-01-01'},{query:"%'_ OR 1=1 --"}]) {
    const expected=filterRows(all,filters);
    const first=await query({filters});
    assert.equal(first.total,expected.length,JSON.stringify(filters));
    assert.equal(first.overview.all,39);
    assert.equal(first.overview.archived,1);
    assert.ok(first.stages.includes('r9'));
    assert.ok(first.rows.every(r=>!('events' in r)));
    assert.doesNotMatch(JSON.stringify(first),/private-boss|隐藏备忘/);
    const actual=[...first.rows];
    for(let page=2;page<=Math.ceil(first.total/15);page++) actual.push(...(await query({filters,page})).rows);
    assert.deepEqual(actual.map(r=>r.key),expected.map(r=>r.key),JSON.stringify(filters));
    assert.deepEqual((await query({action:'analyze',filters})).info,insights(expected));
    if (expected.length) assert.equal((await query({action:'export',filters})).csv,workbenchCsv(expected));
  }
  const selected=[(await query()).rows[0].key,(await query({page:3})).rows.at(-1).key];
  assert.equal((await query({selected,page:555})).page,3);
  assert.deepEqual(new Set((await query({selected,page:2})).matches),new Set(selected));
  const output=await query({action:'export',selected});
  assert.equal(output.count,2);
  assert.equal(output.csv,workbenchCsv(all.filter(r=>selected.includes(r.key))));
  await assert.rejects(query({action:'export',selected:['missing']}),/没有符合/);
  for(const params of [{action:'bad'},{filters:{scope:'toString'}},{page:-1},{filters:{query:1}},{selected:[null]}]) {
    await assert.rejects(query(params),/查询条件无效/);
  }
});

test('跨渠道合并保留本地进度，收录状态变化和归档能及时刷新',async t=>{
  const {env,history,query}=fixture(t);
  insertImportedJobs(env,positions(1),history);
  const key=bossKey('job-0');
  const original=(await query({action:'detail',key})).row;
  saveWorkbench(env,{...original,stage:'r2',note:'已有复盘'},history);
  markJobStatus(['job-0'],'applied',{env,job:{id:'job-0',title:'同岗位',company:'新公司'}});
  assert.equal((await query()).total,1);
  const merged=(await query({action:'detail',key})).row;
  assert.equal(merged.note,'已有复盘');
  assert.equal(merged.stage,'r2');
  assert.equal(merged.company,'企业0');
  markJobStatus(['job-0'],'pending',{env});
  const pending=await query();
  assert.equal(pending.rows[0].stage,'pending');
  assert.equal((await query({action:'analyze'})).info.total,0);
  assert.throws(()=>saveWorkbench(env,{...merged,stage:'offer'},history),/尚未确认/);
  markJobStatus(['job-0'],'applied',{env});
  saveWorkbench(env,{...merged,archived:true},history);
  assert.equal((await query()).total,0);
  assert.equal((await query({filters:{scope:'archived'}})).rows[0].stage,'r2');
  saveTracker({version:1,jobs:{}},env);
  assert.equal((await query({filters:{scope:'archived'}})).total,1);
});

sqlTest('同步查重只读最新索引，保留归档和手动链接，写入前重查并尊重其他窗口的操作',async t=>{
  const {env,history,query}=fixture(t);
  insertImportedJobs(env,positions(36),history);
  saveWorkbench(env,{...form(),url:'https://www.zhipin.com/job_detail/by-link.html',archived:true},history);
  saveWorkbench(env,form(),history);
  markJobStatus(['tracked'],'applied',{env});
  await query();
  const index=existingPositions(env,()=>assert.fail('不应加载所有历史'));
  for(const key of ['tracked','by-link','job-0','job-35']) assert.ok(index.ids.has(key));
  assert.ok(index.matchesManual(form()));
  const next={...positions(1)[0],jobId:'later'};
  saveWorkbench(env,{...form(),url:'https://www.zhipin.com/job_detail/later.html'},history);
  assert.equal(insertImportedJobs(env,[next],history),0);
  assert.equal((await query()).total,39);
});

sqlTest('旧版 v1.7.10 SQLite 升级保留原文、任务、投递回执、损坏项及历史事件',async t=>{
  const {dir,env,history,query}=fixture(t);
  const db=new sqlite.DatabaseSync(databaseFile(env));
  const task={schema:1,id:randomUUID(),config:{name:'旧任务',prefs:{cities:['全国'],keywords:['开发']}},state:'paused',
    counts:{sent:3},ids:['private'],queue:[{id:'保留断点'}],signatures:[],log:[],group:0,updated:1};
  const item=form();
  const body=JSON.stringify({...item,version:1,updatedAt:'2026-12-29T00:00:00Z',revision:randomUUID()});
  const event=JSON.stringify({stage:item.stage,note:item.note,at:'2026-12-29T00:00:00Z',archived:false});
  const bad=form().key;
  try {
    db.exec('PRAGMA application_id=0x424a4f42; PRAGMA user_version=6; CREATE TABLE migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, counts TEXT NOT NULL)');
    for(let i=0;i<6;i++) {
      migrations[i](db,dir);
      db.prepare('INSERT INTO migrations VALUES (?,?,?)').run(i+1,'original','{}');
    }
    db.prepare('INSERT INTO application_tasks VALUES(?,?)').run(task.id,JSON.stringify(task));
    db.prepare('INSERT INTO workbench VALUES(?,?,1)').run(item.key,body);
    db.prepare('INSERT INTO workbench_events VALUES(?,1,?)').run(item.key,event);
    db.prepare('INSERT INTO workbench VALUES(?,?,-1)').run(bad,'{');
    db.prepare('INSERT INTO jobs(id,body) VALUES(?,?)').run('b',JSON.stringify({id:'b',status:'applied',note:'组合发送已确认 2 条'}));
  } finally { db.close(); }
  writeFileSync(databaseFile(env)+'.ready','boss-agent.sqlite\n');
  const result=await query();
  assert.equal(result.total,2);
  assert.match(result.warning,/1 条记录未显示/);
  assert.equal(result.rows.find(r=>r.jobId==='b').greetingProgress.confirmed,2);
  assert.equal((await query({action:'detail',key:item.key})).row.events[0].note,item.note);
  const dashboard=createTaskCenter({env}).list();
  assert.equal(dashboard.task.left,1);
  assert.doesNotMatch(JSON.stringify(dashboard),/private|保留断点/);
  withDatabase(env,conn=>{
    assert.equal(conn.prepare('SELECT body FROM application_tasks').get().body,JSON.stringify(task));
    assert.equal(conn.prepare('SELECT body FROM workbench WHERE id=?').get(item.key).body,body);
    assert.equal(conn.prepare('SELECT body FROM workbench_events').get().body,event);
    assert.equal(conn.prepare('SELECT body FROM workbench WHERE id=?').get(bad).body,'{');
    assert.equal(conn.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    conn.prepare('DELETE FROM workbench_events WHERE id=?').run(item.key);
  });
  assert.match((await query()).warning,/2 条记录未显示/);
});

test('保留旧 JSON 源数据，可按页浏览跨批记录，缺失历史不会覆盖本地状态',async t=>{
  const {dir,query}=fixture(t);
  const jobs=Object.fromEntries(positions(311).map(({jobId,...j})=>[jobId,{id:jobId,...j,status:'applied',updatedAt:'2026-01-01'}]));
  const raw=JSON.stringify({version:1,jobs});
  writeFileSync(join(dir,'tracker.json'),raw);
  const item=form(),at='2026-01-02';
  mkdirSync(join(dir,'workbench'));
  writeFileSync(join(dir,'workbench',item.key+'.json'),JSON.stringify({...item,version:1,revision:randomUUID(),
    updatedAt:at,events:[{at,stage:item.stage,archived:false}]}));
  const page=await query({page:21});
  assert.equal(page.total,312);
  assert.equal(page.rows.length,12);
  assert.equal(readFileSync(join(dir,'tracker.json'),'utf8'),raw);
});
