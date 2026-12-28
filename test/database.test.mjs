import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { databaseFile, withDatabase, StorageError } from '../src/core/database.mjs';
import { loadTracker, markJobStatus, recordSeen, trackedJob, trackedHistory } from '../src/core/tracker.mjs';
import { listWorkbench, saveWorkbench, workbenchBlock } from '../src/core/workbench.mjs';

const native = process.getBuiltinModule?.('node:sqlite');
const sqlite = native ? test : test.skip;
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),'boss-storage-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  return {BOSS_JOB_HOME:home};
}
const legacy = {version:1,jobs:{
  a:{id:'a',status:'pending',note:'待核实',greetingProgress:{confirmed:1,total:2},recruiterKey:'a'.repeat(64)},
  b:{id:'b',status:'applied',updatedAt:'2026-01-02',extra:'历史字段'},
  c:{id:'c',status:'seen'},d:{id:'d',status:'interview'},e:{id:'e',status:'ignored'},
}};

sqlite('工作台迁移保留多渠道、复盘及历史顺序，版本冲突和事件写入失败均不改旧记录',t=>{
  const env = fixture(t), dir = join(env.BOSS_JOB_HOME,'workbench');
  const jobs = [legacy.jobs.b];
  const [boss] = listWorkbench(env,jobs);
  mkdirSync(dir);
  const updatedAt = '2026-01-05T09:00:00Z';
  const events = ['applied','r1','r2'].map((stage,i)=>({at:updatedAt,stage,note:'复盘 '+i,archived:false}));
  const manual = {key:'manual-'+randomUUID(),company:'示例',title:'后端',channel:'内推'};
  const backups = new Map();
  for (const fields of [manual,{key:boss.key}]) {
    const file = join(dir,fields.key+'.json');
    const raw = JSON.stringify({version:1,...fields,revision:randomUUID(),updatedAt,appliedOn:'2026-01-03',events,...events.at(-1)});
    writeFileSync(file,raw);
    backups.set(file,raw);
  }
  const rows = listWorkbench(env,jobs);
  assert.equal(rows.length,2);
  assert.match(workbenchBlock(env,'b'),/二面/);
  const row = rows.find(r=>r.manual);
  assert.equal(row.channel,'内推');
  assert.deepEqual(row.events.map(e=>e.note),['复盘 0','复盘 1','复盘 2']);
  withDatabase(env, db => db.exec("CREATE TRIGGER stop_event BEFORE INSERT ON workbench_events BEGIN SELECT RAISE(ABORT,'test'); END"));
  assert.throws(()=>saveWorkbench(env,{...row,stage:'offer'},()=>jobs),StorageError);
  assert.deepEqual(listWorkbench(env,jobs),rows);
  withDatabase(env, db => db.exec('DROP TRIGGER stop_event'));
  saveWorkbench(env,{...row,stage:'offer'},()=>jobs);
  assert.throws(()=>saveWorkbench(env,{...row,stage:'failed'},()=>jobs),/其他窗口/);
  assert.deepEqual(listWorkbench(env,jobs).find(r=>r.manual).events.map(e=>e.stage),['applied','r1','r2','offer']);
  for (const [file,raw] of backups) assert.equal(readFileSync(file,'utf8'),raw);
});

test('空目录预览不落盘，旧版 Node 使用 JSON，有数据库时禁止退回旧记录',t=>{
  const env = fixture(t);
  assert.deepEqual(loadTracker(env).jobs,{});
  assert.equal(existsSync(databaseFile(env)),false);
  const disable = native || process.execArgv.includes('--no-experimental-sqlite');
  const child = () => spawnSync(process.execPath,[...(disable ? ['--no-experimental-sqlite'] : []),'--input-type=module','-e',
    "import {markJobStatus} from './src/core/tracker.mjs';markJobStatus(['old'],'applied');"],
    {env:{...process.env,...env},encoding:'utf8',cwd:new URL('../',import.meta.url)});
  assert.equal(child().status,0);
  const path = join(env.BOSS_JOB_HOME,'tracker.json');
  const backup = readFileSync(path,'utf8');
  assert.equal(trackedJob(env,'old').status,'applied');
  if (!native) writeFileSync(databaseFile(env),'');
  const result = child();
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/本机已有 SQLite/);
  assert.equal(readFileSync(path,'utf8'),backup);
});

sqlite('旧岗位完整迁入，重复启动不覆盖新状态，不改写旧文件，账号目录互相隔离',t=>{
  const env = fixture(t), other = fixture(t);
  const path = join(env.BOSS_JOB_HOME,'tracker.json');
  const backup = JSON.stringify(legacy,null,2);
  writeFileSync(path,backup);
  assert.deepEqual(loadTracker(env),legacy);
  assert.equal(trackedHistory(env).length,4);
  assert.equal(recordSeen([{id:'c'},{id:'f'},{id:'f'}],env).freshCount,1);
  assert.equal(markJobStatus(['b'],'interview',{env}).file,databaseFile(env));
  assert.equal(trackedJob(env,'b').extra,'历史字段');
  assert.equal(trackedJob(env,'b').status,'interview');
  assert.equal(Object.keys(loadTracker(env).jobs).length,6);
  assert.equal(trackedJob(other,'b'),undefined);
  assert.equal(readFileSync(path,'utf8'),backup);
  withDatabase(env,db=>{
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(JSON.parse(db.prepare('SELECT counts FROM migrations WHERE version=1').get().counts).jobs,5);
  });
});

sqlite('旧数据损坏时整体回滚，修复后重试，嵌套写入失败没有半成品',t=>{
  const env = fixture(t), path = join(env.BOSS_JOB_HOME,'tracker.json');
  for (const text of ['{','{}','{"jobs":{"a":null}}','{"version":10,"jobs":{}}']) {
    writeFileSync(path,text);
    assert.throws(()=>recordSeen([{id:'x'}],env),/迁移已取消/);
    assert.equal(readFileSync(path,'utf8'),text);
    assert.equal(existsSync(databaseFile(env)+'.ready'),false);
  }
  writeFileSync(path,JSON.stringify(legacy));
  assert.deepEqual(loadTracker(env),legacy);
  assert.throws(()=>withDatabase(env,()=>{
    markJobStatus(['a'],'seen',{env});
    throw Error('中途失败');
  },{write:true}),/中途失败/);
  assert.deepEqual(loadTracker(env),legacy);
});

sqlite('数据库丢失、截断、损坏或版本过高时不读旧备份，不继续发送',t=>{
  for (const damage of ['missing','empty','corrupt','future']) {
    const env=fixture(t), path=databaseFile(env);
    writeFileSync(join(env.BOSS_JOB_HOME,'tracker.json'),JSON.stringify(legacy));
    markJobStatus(['new'],'pending',{env});
    if (damage==='missing') rmSync(path);
    else if (damage==='future') withDatabase(env,db=>db.exec('PRAGMA user_version=999'));
    else writeFileSync(path,damage==='empty'?'':'not sqlite');
    assert.throws(()=>loadTracker(env),StorageError);
    assert.throws(()=>markJobStatus(['x'],'applied',{env}),StorageError);
  }
});
