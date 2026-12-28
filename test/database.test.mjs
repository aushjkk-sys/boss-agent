import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { databaseFile, withDatabase, StorageError } from '../src/core/database.mjs';
import { migrations } from '../src/core/storage-migrations.mjs';
import { contactState, loadTracker, markJobStatus, recordSeen, recruiterKey, reserveContact, reserveGreetingPart,
  trackedJob, trackedHistory } from '../src/core/tracker.mjs';
import { imageAttempted } from '../src/core/resume-image.mjs';
import { listWorkbench, saveWorkbench, workbenchBlock } from '../src/core/workbench.mjs';
import { createTaskStore } from '../src/web/task-store.mjs';
import { createFollowupStore } from '../src/core/followup-store.mjs';
import { followupHistory } from '../src/core/followups.mjs';

const native = process.getBuiltinModule?.('node:sqlite');
const sqlite = native ? test : test.skip;
const digest = value => createHash('sha256').update(value).digest('hex');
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
  recordSeen([{id:'b',title:'更新岗位'}],env);
  assert.deepEqual(Object.keys(loadTracker(env,{ids:['b','b','missing']}).jobs),['b']);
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

sqlite('旧版岗位、HR、组合消息与图片标记分别迁移，空文件也拦截，导入状态后不重发',t=>{
  const env = fixture(t), home = env.BOSS_JOB_HOME;
  const job = {id:'a',bossId:'hr-a'}, image = digest('file');
  const contacts = join(home,'first-contacts'), images = join(home,'image-attempts');
  mkdirSync(contacts);
  mkdirSync(images);
  for (const key of [digest('job:a'),recruiterKey(job),digest('part:a:您好')]) writeFileSync(join(contacts,key),'');
  const pic = join(images,digest(recruiterKey(job)+':'+image)+'.json');
  writeFileSync(pic,'{');
  writeFileSync(join(home,'tracker.json'),JSON.stringify(legacy));
  assert.throws(()=>reserveGreetingPart(job,' 您 好 ',env),/禁止重复/);
  markJobStatus(['a'],'seen',{env});
  assert.equal(contactState({id:'a'},env).attempted,true);
  assert.equal(contactState({...job,id:'other'},env).attempted,true);
  assert.throws(()=>reserveContact(job,env),/拦截/);
  assert.equal(imageAttempted(env,job,image),true);
  assert.equal(imageAttempted(env,job,digest('other')),false);
  assert.equal(readFileSync(pic,'utf8'),'{');
});

sqlite('跨进程并发初始化和预留同一招聘者，只能有一次成功，失败方不留下孤立记录', async t=>{
  const env = fixture(t);
  const run = id => new Promise((resolve,reject)=>{
    const child = spawn(process.execPath,['--input-type=module','-e',
      "import {reserveContact} from './src/core/tracker.mjs';"+
      "try{reserveContact({id:process.argv[1],bossId:'shared'},process.env)}catch(e){if(!/拦截/.test(e.message))throw e;process.exitCode=2}",id],
    {cwd:new URL('../',import.meta.url),env:{...process.env,...env}});
    let err = '';
    child.stderr.on('data',data=>{err+=data;});
    child.on('error',reject);
    child.on('close',code=>[0,2].includes(code) ? resolve(code) : reject(Error(err)));
  });
  assert.deepEqual((await Promise.all(['x','y'].map(run))).sort(),[0,2]);
  const rows = Object.values(loadTracker(env).jobs);
  assert.equal(rows.length,1);
  assert.equal(rows[0].status,'pending');
  withDatabase(env,db=>assert.equal(db.prepare('SELECT count(*) AS n FROM first_contacts').get().n,2));
});

sqlite('首次沟通创建待核实记录失败时，岗位和招聘者预留一起回滚',t=>{
  const env = fixture(t), job = {id:'a',bossId:'hr'};
  recordSeen([job],env);
  withDatabase(env,db=>db.exec("CREATE TRIGGER stop_job BEFORE UPDATE ON jobs BEGIN SELECT RAISE(ABORT,'test'); END"));
  assert.throws(()=>reserveContact(job,env),StorageError);
  assert.equal(contactState(job,env).attempted,false);
  assert.equal(trackedJob(env,job.id).status,'seen');
});

sqlite('迁移海投任务后保留冻结名单和统计，服务中断只读恢复，单条损坏不影响其他任务',t=>{
  const env = fixture(t), dir = join(env.BOSS_JOB_HOME,'tasks');
  mkdirSync(dir);
  const task = {schema:1,id:randomUUID(),config:{prefs:{}},state:'running',queue:[{id:'next'}],ids:['done'],
    signatures:['sig'],log:[{status:'sent'}],counts:{sent:1},updated:2};
  const pending = {...task,id:randomUUID(),pending:true,updated:1};
  for (const row of [task,pending]) writeFileSync(join(dir,row.id+'.json'),JSON.stringify(row));
  writeFileSync(join(dir,randomUUID()+'.json'),'{');
  writeFileSync(join(dir,randomUUID()+'.json.tmp'),'{');
  const store = createTaskStore(env,()=>10);
  const {items,damaged} = store.list();
  assert.equal(damaged,1);
  assert.deepEqual(items.map(row=>row.state),['paused','stopped']);
  assert.deepEqual(items[0].queue,task.queue);
  assert.deepEqual(items[0].counts,task.counts);
  assert.match(items[1].reason,/勿补发/);
  store.write({...items[0],state:'done'});
  assert.equal(createTaskStore(env,Date.now).read(task.id).state,'done');
  assert.equal(readFileSync(join(dir,task.id+'.json'),'utf8'),JSON.stringify(task));
});

function oldQueue(env, suffix = '') {
  const dir = join(env.BOSS_JOB_HOME,'chats','followup-task');
  mkdirSync(dir,{recursive:true});
  const task = {schema:1,background:true,id:randomUUID(),identity:'local',settings:{},rev:0,state:'running',
    entries:[{item:{key:'a'},messages:['一','二'],total:2,status:'waiting',confirmed:0}]};
  const event = {rev:1,state:'running',index:0,entry:{key:'a',status:'waiting',confirmed:1,latest:{mid:'first'}}};
  const raw = JSON.stringify(event)+'\n'+suffix;
  const journal = join(dir,task.id+'.jsonl');
  writeFileSync(join(dir,'queue.json'),JSON.stringify(task));
  writeFileSync(journal,raw);
  return {task,raw,journal};
}

sqlite('旧跟进名单和进度一起恢复，拒绝过期写入，换任务后旧事件不会混入',t=>{
  const env = fixture(t), {task,raw,journal} = oldQueue(env);
  const store = createFollowupStore(env), restored = store.read();
  assert.equal(restored.rev,1);
  assert.equal(restored.state,'paused');
  assert.equal(restored.entries[0].confirmed,1);
  assert.equal(restored.entries[0].item.mid,'first');
  const stale = structuredClone(restored);
  restored.entries[0].status='sending';
  store.save(restored,restored.entries[0]);
  assert.throws(()=>store.save(stale),/进度已变化/);
  assert.equal(store.read().state,'stopped');
  assert.equal(store.read().entries[0].status,'pending');
  const next = {...task,id:randomUUID(),ticket:'not-persistent',token:'not-persistent'};
  store.create(next,store.read());
  assert.equal(store.read().rev,0);
  assert.equal(store.read().ticket,undefined);
  assert.equal(store.read().token,undefined);
  assert.throws(()=>store.save(restored),/进度已变化/);
  withDatabase(env,db=>assert.equal(db.prepare('SELECT count(*) AS n FROM followup_steps').get().n,0));
  assert.equal(readFileSync(journal,'utf8'),raw);
});

sqlite('跟进日志缺失、截断、跳号或 HR 历史损坏时保留拦截，不影响读取岗位',t=>{
  for (const tail of [null,'{','{"rev":3,"state":"running"}\n']) {
    const env = fixture(t), {journal} = oldQueue(env,tail || '');
    if (tail===null) rmSync(journal);
    const item={bossId:'test'};
    const dir=join(env.BOSS_JOB_HOME,'chats','followups');
    mkdirSync(dir);
    writeFileSync(join(dir,recruiterKey(item)+'.json'),'{');
    writeFileSync(join(env.BOSS_JOB_HOME,'tracker.json'),JSON.stringify(legacy));
    assert.throws(()=>createFollowupStore(env).read(),/损坏/);
    assert.throws(()=>followupHistory(env,item),/损坏/);
    assert.deepEqual(loadTracker(env),legacy);
  }
});

sqlite('多阶段升级只执行尚未完成的迁移，后续目录无法读取时整批回滚并可重试',t=>{
  const env=fixture(t),home=env.BOSS_JOB_HOME;
  const db = new native.DatabaseSync(databaseFile(env));
  try {
    db.exec('PRAGMA application_id=0x424a4f42; PRAGMA user_version=1;');
    db.exec('CREATE TABLE migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, counts TEXT NOT NULL)');
    migrations[0](db,home);
    db.prepare('INSERT INTO migrations VALUES (1,?,?)').run('original','{"jobs":0}');
    db.prepare('INSERT INTO jobs(id,body) VALUES (?,?)').run('a',JSON.stringify({id:'a',status:'interview'}));
  } finally { db.close(); }
  writeFileSync(databaseFile(env)+'.ready','boss-agent.sqlite\n');
  writeFileSync(join(home,'tracker.json'),JSON.stringify(legacy));
  const contacts = join(home,'first-contacts');
  mkdirSync(contacts);
  writeFileSync(join(contacts,digest('job:a')),'');
  const bad=join(home,'tasks');
  writeFileSync(bad,'file where a directory was expected');
  assert.throws(()=>loadTracker(env));
  const check = new native.DatabaseSync(databaseFile(env));
  try {
    assert.equal(check.prepare('PRAGMA user_version').get().user_version,1);
    assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE name='first_contacts'").get(),undefined);
  } finally { check.close(); }
  rmSync(bad);
  assert.deepEqual(loadTracker(env).jobs,{a:{id:'a',status:'interview'}});
  assert.equal(contactState({id:'a'},env).attempted,true);
  withDatabase(env,db=>{
    assert.equal(db.prepare('SELECT applied_at FROM migrations WHERE version=1').get().applied_at,'original');
    assert.equal(db.prepare('SELECT count(*) AS n FROM migrations').get().n,migrations.length);
  });
});

test('旧岗位库损坏时拒绝增量写入，不清空原文件',t=>{
  const env=fixture(t),path=join(env.BOSS_JOB_HOME,'tracker.json');
  writeFileSync(path,'{broken');
  assert.throws(()=>recordSeen([{id:'a'}],env),/tracker.json/);
  assert.equal(readFileSync(path,'utf8'),'{broken');
});
