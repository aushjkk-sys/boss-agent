import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { publicError, startWeb } from '../src/web/server.mjs';
import { databaseFile, withDatabase, retryLocalStorage, storageBusy } from '../src/core/database.mjs';
import { storageSummary } from '../src/web/diagnostics.js';
import { main } from '../src/cli.mjs';
import { handleMessage } from '../src/mcp.mjs';
import { applyFilters } from '../src/core/filter.mjs';
import { EXCLUSION_KEYS } from '../src/core/exclusions.mjs';
import { exclusions } from '../src/web/exclusions.js';

function write(home, file, value) {
  const path = join(home, file);
  mkdirSync(dirname(path), { recursive:true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
}

async function setup(t, handlers = {}, options = {}) {
  const home = mkdtempSync(join(tmpdir(), 'boss-web-test-'));
  const server = await startWeb({ port:0, env:{ BOSS_JOB_HOME:home }, handlers, ...options });
  const url = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {
    server.close();
    await once(server, 'close');
    rmSync(home, { recursive:true, force:true });
  });
  async function api(name, args = {}, status = 200) {
    const r = await fetch(url + '/api/' + name, { method:'POST',
      headers:{ 'content-type':'application/json', 'x-boss-local':'1', origin:url },
      body:JSON.stringify(args) });
    const payload = await r.json();
    assert.equal(r.status, status, payload.error);
    return payload;
  }
  return { home, server, url, api };
}

test('关闭自动招呼要求本机明确操作，拒绝跨站、错误范围、并发和其他进程持锁',async t=>{
  let release,started,calls=0;
  const ready=new Promise(resolve=>{started=resolve;});
  const {home,api,url}=await setup(t,{},{
    probe:async()=> 'on',
    disableGreeting:async(env,{verifyScope})=>{
      verifyScope('test-account');
      calls++;
      started();
      return new Promise(resolve=>{release=resolve;});
    },
  });
  const route='greetings/disable', args={source:'settings',confirm:true};
  const foreign=await fetch(url+'/api/'+route,{method:'POST',headers:{
    'content-type':'application/json','x-boss-local':'1',origin:'https://example.com'},body:JSON.stringify(args)});
  assert.equal(foreign.status,403);
  for (const invalid of [{},{source:'settings'},{...args,confirm:'true'},{...args,source:'unknown'},
    {...args,source:'applications'},{...args,source:'tasks',token:'bad',id:'bad'},
    {...args,token:'bad'},{...args,source:'applications',token:'bad'},{...args,source:'tasks',token:'bad'}]) {
    await api(route,invalid,400);
  }
  const lock=write(home,'apply.lock',{pid:process.pid});
  await api(route,args,400);
  rmSync(lock);
  await api('greetings/platform');
  assert.equal(calls,0);
  const pending=api(route,args);
  await Promise.race([ready,pending]);
  try {
    assert.ok(existsSync(lock));
    await api(route,args,400);
    await api('greetings/platform',{},400);
    assert.equal(calls,1);
  } finally { release({status:'off',changed:true}); }
  assert.deepEqual(await pending,{status:'off',changed:true});
  assert.equal(existsSync(lock),false);
});

test('管理台区分文件权限、磁盘空间、断连、超时及内部错误，不回显内部异常',()=>{
  const err = new TypeError('private-account.js');
  assert.equal(publicError(err).code,'internal');
  assert.doesNotMatch(publicError(err).error,/private|读写|连接/);
  assert.match(publicError(Object.assign(err,{code:'ENOSPC'})).error,/空间不足/);
  assert.equal(publicError(Object.assign(err,{code:'EACCES'})).code,'filesystem');
  assert.equal(publicError(new Error('socket closed')).code,'connection');
  assert.equal(publicError(new Error('CDP timeout 原始错误')).code,'timeout');
});

test('本机诊断关联原始异常和响应编号，不记录轮询，不允许跨站或按文件读',async t=>{
  const {api,url} = await setup(t,{boss_doctor:async()=>{throw new Error('CDP timeout 原始错误');}});
  assert.deepEqual((await api('diagnostics')).records,[]);
  await api('tasks/list');
  const res = await fetch(url+'/api/connection',{method:'POST',
    headers:{'x-boss-local':'1','content-type':'application/json',origin:url},body:'{}'});
  assert.equal(res.status,400);
  const problem = await res.json();
  assert.doesNotMatch(problem.error,/CDP timeout/);
  assert.equal(problem.code,'timeout');
  const trace = res.headers.get('x-boss-trace');
  assert.match(trace,/^[a-f0-9-]{36}$/);
  const {records} = await api('diagnostics',{trace:trace.slice(0,8),errorsOnly:true});
  assert.equal(records.length,1);
  assert.equal(records[0].trace,trace);
  assert.equal(records[0].stage,'boss_doctor');
  assert.equal(records[0].code,'timeout');
  assert.equal(records[0].error,'CDP timeout 原始错误');
  for (const headers of [{},{origin:'https://example.com','x-boss-local':'1'}]) {
    assert.equal((await fetch(url+'/api/diagnostics',{method:'POST',headers,body:'{}'})).status,403);
  }
  for (const args of [{trace:'../outside'},{runId:'../'},{limit:251}]) await api('diagnostics',args,400);
  assert.deepEqual((await api('diagnostics')).records,records);
});

test('排查日志只读显示存储状态和导入数量，不暴露简历、岗位和联系人，数据库损坏仍可打开', async t=>{
  const {api,home} = await setup(t);
  const native = process.getBuiltinModule?.('node:sqlite');
  const file = join(home,'boss-agent.sqlite');
  write(home,'tracker.json',{version:1,jobs:{a:{id:'a',status:'applied',title:'private-job',note:'private-note'}}});
  const first = (await api('diagnostics')).storage;
  assert.equal(first.mode,native ? 'pending':'json');
  assert.match(storageSummary(first),native ? /自动/ : /兼容/);
  assert.equal(existsSync(file),false);
  assert.equal((await api('workbench')).rows.length,1);
  const {storage} = await api('diagnostics');
  assert.doesNotMatch(JSON.stringify(storage),/private/);
  if (native) {
    assert.equal(storage.mode,'sqlite');
    assert.match(storageSummary(storage),/1 个岗位/);
  } else assert.equal(storage.mode,'json');
  writeFileSync(file,'broken');
  const problem = await api('workbench',{},500);
  assert.equal(problem.code,'filesystem');
  const diagnostic = await api('diagnostics');
  assert.equal(diagnostic.storage.mode,'error');
  assert.match(storageSummary(diagnostic.storage),/数据库|SQLite/);
  assert.equal(readFileSync(file,'utf8'),'broken');
});

test('管理台仅监听回环地址，静态资源白名单，不暴露通用投递或发信接口', async t => {
  const { api, url, server, home } = await setup(t);
  assert.equal(server.address().address, '127.0.0.1');
  for (const path of ['/','/app.js','/feedback.js','/delivery.js','/style.css','/mark.svg','/icons.js','/applications.js','/applications.css','/greetings.js','/greetings.css','/followups.js','/followups.css','/core/followup-plan.mjs',
    '/workbench.js','/workbench.css','/workbench-list.js','/core/workbench-model.mjs']) {
    const res = await fetch(url + path);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.ok((await res.text()).length);
  }
  assert.equal((await fetch(url + '/server.mjs')).status, 404);
  assert.equal((await fetch(url + '/api/resume')).status, 404);
  for (const headers of [{}, { 'x-boss-local':'1', origin:'https://example.com' }]) {
    const r = await fetch(url + '/api/resume/save', { method:'POST', headers, body:'{}' });
    assert.equal(r.status, 403);
  }
  await api('apply', { confirm:true }, 404);
  await api('chat', { text:'test' }, 404);
  await api('greetings/send', { confirm:true }, 404);
  assert.equal(existsSync(join(home,'resume.md')), false);
  await assert.rejects(main(['web','--port','65536'],{env:{BOSS_JOB_HOME:home}}), /端口/);
});

test('组合模式按所选顺序预览并保存，拒绝错误配置和过期编辑，不会开聊', async t => {
  const { api, home } = await setup(t);
  const { version } = await api('greetings');
  const settings = { mode:'sequence', provider:'agent', templates:['能聊聊吗？', '我在{城市}求职。', '您好，想应聘{岗位}。'],
    sequence:[2, 1, 0], intervalSeconds:7 };
  const preview = await api('greetings/preview', { settings });
  assert.deepEqual(preview.messages, ['您好，想应聘Java 后端工程师。', '我在杭州求职。', '能聊聊吗？']);
  assert.equal(preview.intervalSeconds, 7);
  assert.equal(existsSync(join(home, 'greetings.json')), false);
  for (const patch of [{ sequence:[1, 1] }, { sequence:[0] }, { intervalSeconds:-1 }, { intervalSeconds:'' }]) {
    await api('greetings/save', { version, settings:{ ...settings, ...patch } }, 400);
  }
  await api('greetings/save', { version, settings });
  await api('greetings/save', { version, settings:{ ...settings, sequence:[0, 2] } }, 400);
  assert.deepEqual((await api('greetings')).settings, settings);
  const zero = { ...settings, intervalSeconds:0 };
  assert.equal((await api('greetings/preview', { settings:zero })).intervalSeconds, 0);
  await api('greetings/save', { version:(await api('greetings')).version, settings:zero });
  assert.deepEqual((await api('greetings')).settings, zero);
  assert.equal(existsSync(join(home, 'tracker.json')), false);
});

test('招呼语设置和预览不会开聊，只有主动检测或生成预览才会调用对应服务', async t => {
  let generated = 0, probes = 0;
  const { api, home } = await setup(t, {}, {
    probe:async (_, options) => { assert.ok(options.includeSample); probes++; return { status:'on', sample:'平台示例' }; },
    generate:async job => { generated++; assert.equal(job.jd, '开发订单系统'); return '生成的开场白'; },
  });
  write(home, 'reports/1/report.json', { jobs:[{ id:'one', title:'服务端研发', jd:'开发订单系统',
    bossName:'private-name', securityId:'private-token' }], evaluation:{ one:{ greeting:'定制的开场白' } } });
  const initial = await api('greetings');
  assert.equal(initial.settings.mode, 'platform');
  assert.equal(initial.settings.templates.length, 3);
  assert.doesNotMatch(JSON.stringify(initial), /private-|定制的开场白|开发订单系统/);
  const example = initial.examples[0];
  assert.equal(example.hasDraft, true);
  const preview = (settings, generate) => api('greetings/preview', { ...example, settings, generate });
  assert.equal((await preview(initial.settings)).text, '');
  const template = { mode:'template', provider:'agent', templates:['你好，{岗位}'] };
  assert.equal((await preview(template)).text, '你好，服务端研发');
  const ai = { ...template, mode:'ai' };
  assert.equal((await preview(ai)).text, '定制的开场白');
  const remote = { ...ai, provider:'deepseek' };
  assert.equal((await preview(remote,'true')).source, 'fallback');
  assert.equal(existsSync(join(home,'greetings.json')),false);
  const saved = await api('greetings/save', { version:initial.version, settings:template });
  assert.deepEqual((await api('greetings')).settings, template);
  await api('greetings/save', { version:initial.version, settings:ai },400);
  await api('greetings/save', { version:saved.version, settings:{...ai, templates:['重复','重复']} },400);
  assert.deepEqual((await api('greetings')).settings, template);
  await api('greetings/preview',{ settings:ai, source:'../resume.md', id:'one' },400);
  assert.deepEqual([probes,generated],[0,0]);
  assert.deepEqual(await api('greetings/platform'),{status:'on',sample:'平台示例'});
  assert.equal((await preview(remote,true)).text, '生成的开场白');
  assert.deepEqual([probes,generated],[1,1]);
  for (const file of ['preferences.json','tracker.json','safety.json','first-contacts']) assert.equal(existsSync(join(home,file)),false);
});

test('只读回测复用方向标签，校招包含秋招，筛选不写入配置或沟通记录', async t => {
  const { home, api } = await setup(t);
  const item = { id:'a', title:'Java', city:'杭州', salary:'10-16K', jd:'业务服务', bossName:'private-name' };
  const ev = { matchedDirections:['Java 后端'], jobTypes:['秋招'], reason:'后端业务', shouldApply:true, greeting:'private-draft' };
  write(home, 'demo/profile/run/broad/report.json', { simulationOnly:true, matching:{mode:'broad', directions:['Java 后端']},
    jobs:[item,{...item, id:'b',title:'技术支持'},item],
    evaluation:{ a:ev, b:{ ...ev, matchedDirections:[], shouldApply:false } } });
  write(home,'demo/profile/resume.md','private-resume');
  write(home,'reports/bad/report.json','{');
  const state = await api('state');
  assert.equal(state.saved, false);
  assert.equal(state.sources.length, 1);
  assert.equal(state.sources[0].count, 2);
  assert.equal(state.sources[0].kind, 'demo');
  const source = state.sources[0].id;
  const prefs = { ...state.prefs, directions:['java后端'], jobTypes:['校招'] };
  const result = await api('preview', { source, prefs });
  assert.equal(result.jobs[0].excluded, '');
  assert.match(result.jobs[1].excluded, /方向/);
  assert.doesNotMatch(JSON.stringify([state,result]), /private-|profile|greeting|bossName/);
  assert.equal((await api('resume')).text, '');
  for (const patch of [{ jobTypes:['实习'] },{ cities:['上海'] },{ directions:['前端'] },{ salary:{floor:12000} }]) {
    const { jobs } = await api('preview', { source, prefs:{...prefs,...patch} });
    assert.ok(jobs.every(j => j.excluded));
  }
  await api('preview', { source:'../resume.md', prefs }, 400);
  await api('detail', { source,id:'a' }, 400);
  for (const file of ['preferences.json','tracker.json','safety.json']) assert.equal(existsSync(join(home,file)),false);
});

test('回测比搜索批次更新时，进入管理台仍默认展示可投递的搜索结果', async t => {
  const { api, home } = await setup(t);
  const search = write(home,'jobs/one/search-java.json',[
    { id:'one',city:'杭州',title:'Java 工程师',searchQuery:'Java 后端' },
  ]);
  utimesSync(search,1,1);
  write(home,'demo/profile/run/report.json',{ simulationOnly:true,matching:{ mode:'broad',directions:['前端'] },
    jobs:[{ id:'two',city:'上海',title:'开发' }] });
  const result = await api('state');
  assert.deepEqual(result.sources.map(s => s.kind),['demo','search']);
  assert.equal(result.initialSource,result.sources[1].id);
  assert.deepEqual(result.prefs.directions,['Java 后端']);
  assert.deepEqual(result.prefs.cities,['杭州']);
});

test('岗位筛选默认宽松，切换模式后立即重筛，只有明确保存才改变偏好',async t=>{
  const {api,home}=await setup(t);
  write(home,'jobs/a/search-test.json',[
    {id:'a',title:'Java 开发',exp:'经验不限'}, {id:'b',title:'Java 社招'}, {id:'c',title:'Java 实习',exp:'在校/应届'},
    {id:'d',title:'Java 秋招'}, {id:'e',title:'销售'}]);
  const state=await api('state'), source=state.initialSource;
  const base={directions:['Java'],jobTypes:['校招']};
  assert.equal(state.prefs.jobTypeMode,'loose');
  for (const [mode,ids] of [['loose','ad'],['strict','d'],['smart','ad'],['off','abcd'],['unfiltered','abcde']]) {
    const prefs={...base,jobTypeMode:mode};
    const {jobs}=await api('preview',{source,prefs});
    assert.equal(jobs.filter(j=>!j.excluded).map(j=>j.id).join(''),ids);
    assert.deepEqual(jobs.filter(j=>j.needsTypeCheck).map(j=>j.id),mode==='smart'?['a']:[]);
    if(mode==='strict') assert.deepEqual(jobs.slice(0,2).map(j=>j.excluded),['招聘类型未标明','招聘类型不符']);
  }
  assert.equal((await api('state')).saved,false);
  await api('preferences',{prefs:{...base,jobTypeMode:'smart'}});
  for (const jobTypeMode of ['all','constructor',null,3]) await api('preferences',{prefs:{...base,jobTypeMode}},400);
  assert.equal((await api('state')).prefs.jobTypeMode,'smart');
});

test('反向筛选保存、重读、清空，详情补全不会抹掉公司简称与区县', async t => {
  assert.deepEqual(exclusions.map(([key])=>key).sort(), [...EXCLUSION_KEYS].sort());
  const {home,api,url} = await setup(t,{boss_detail:async()=>({jobs:[{id:'a',company:'杭州甲乙科技有限公司',
    address:'文三路',companyIndustry:'教育培训',tags:['驻场'],jd:'需要出差'}]})});
  assert.equal((await fetch(url+'/exclusions.js')).status,200);
  write(home,'jobs/2026/search-1.json',[{id:'a',title:'Java',city:'杭州',area:'杭州·西湖区',company:'星云'}]);
  const prefs = {excludeCompanies:['星云','甲乙','甲乙'],excludeLocations:['西湖区','文三路'],
    excludeIndustries:['教育'],excludeKeywords:['驻场'],excludeJdKeywords:['出差']};
  const saved = (await api('preferences',{prefs})).prefs;
  assert.deepEqual(saved.excludeCompanies,['星云','甲乙']);
  const state = await api('state');
  const source = state.initialSource;
  assert.deepEqual(state.prefs,saved);
  const reason = async prefs => (await api('preview',{source,prefs})).jobs[0].excluded;
  assert.match(await reason(saved),/星云.*西湖区/);
  assert.equal(await reason({excludeKeywords:['驻场']}),'');
  await api('detail',{source,id:'a'});
  assert.match(await reason(saved),/星云.*西湖区.*教育.*驻场.*出差/);
  assert.match(await reason({excludeCompanies:['甲乙'],excludeLocations:['文三路']}),/甲乙.*文三路/);
  await api('preferences',{prefs:{excludeCompanies:'星云'}},400);
  await api('preferences',{prefs:{excludeLocations:Array(61).fill('上海')}},400);
  const empty = Object.fromEntries(Object.keys(prefs).map(k=>[k,[]]));
  await api('preferences',{prefs:empty});
  assert.equal(await reason((await api('state')).prefs),'');
});

test('保存偏好允许清空数组，保留城市编码和隐藏字段，拒绝损坏配置', async t => {
  const { api, home } = await setup(t);
  const file = write(home,'preferences.json',{ cities:[{ name:'杭州', code:'012' }], notes:'private-note',
    directions:['后端'], avoid:['外包'], experienceMonths:1, salary:{ currency:'CNY', floor:5000 } });
  const state = await api('state');
  assert.deepEqual(state.prefs.cities,['杭州']);
  assert.doesNotMatch(JSON.stringify(state), /private-note/);
  await api('preferences',{ prefs:{ avoid:[], jobTypes:['实习','社招'], salary:{ mode:'overlap', floor:12000, ceiling:16000 } } });
  const saved = JSON.parse(readFileSync(file,'utf8'));
  assert.deepEqual(saved.avoid,[]);
  assert.equal(saved.notes,'private-note');
  assert.equal(saved.cities[0].code,'012');
  assert.equal(saved.experienceMonths,1);
  assert.equal(saved.salary.currency,'CNY');
  assert.equal(saved.salary.mode,'overlap');
  await api('preferences',{ prefs:{ salary:{floor:15000,ceiling:12000} } },400);
  await api('preferences',{ prefs:{ jobTypes:['全职'] } },400);
  await api('preferences',{ prefs:{ cities:[] } });
  assert.deepEqual((await api('state')).prefs.cities,[]);
  writeFileSync(file,'broken');
  assert.equal((await api('state')).damaged,true);
  await api('preferences',{ prefs:{} },400);
  assert.equal(readFileSync(file,'utf8'),'broken');
});

const nativeSqlite=process.getBuiltinModule?.('node:sqlite');
test('数据库锁等待期间管理台仍可响应，解除后仅保存一次，重复读取不丢详情',{skip:!nativeSqlite},async t=>{
  const {api,home,url}=await setup(t);
  const env={BOSS_JOB_HOME:home};
  withDatabase(env,()=>{},{write:true});
  const blocker=new nativeSqlite.DatabaseSync(databaseFile(env));
  const form={key:'manual-'+randomUUID(),revision:'',company:'公司',title:'测试',channel:'官网',stage:'applied',appliedOn:'2026-01-01'};
  try {
    blocker.exec('BEGIN EXCLUSIVE');
    let saved=false;
    const write=api('workbench/save',form).then(value=>{saved=true;return value;});
    const read=api('tasks/list');
    await new Promise(resolve=>setTimeout(resolve,80));
    assert.equal((await fetch(url+'/workbench.js')).status,200);
    assert.equal(saved,false);
    blocker.exec('ROLLBACK');
    const [result,state]=await Promise.all([write,read]);
    assert.equal(state.items.length,0);
    const page=await api('workbench',{action:'page'});
    assert.equal(page.total,1);
    assert.equal(page.rows[0].events,undefined);
    const detail=await api('workbench',{action:'detail',key:result.key});
    assert.equal(detail.row.events.length,1);
    assert.equal(detail.row.revision,result.revision);
    assert.equal((await api('workbench',{action:'export',selected:[form.key]})).count,1);
    assert.equal((await api('workbench',{action:'analyze'})).info.total,1);
    await api('workbench',{action:'page',filters:{sort:'constructor'}},400);
    await api('workbench',{action:'detail',key:'not-found'},400);
  } finally { blocker.close(); }
});

test('锁等待超时或客户端取消即停止，非锁错误从不重试',{skip:!nativeSqlite}, async t=>{
  const {home}=await setup(t), env={BOSS_JOB_HOME:home};
  withDatabase(env,()=>{},{write:true});
  const blocker=new nativeSqlite.DatabaseSync(databaseFile(env));
  try {
    blocker.exec('BEGIN EXCLUSIVE');
    let tries=0;
    const attempt=()=>{tries++;return withDatabase(env,()=>assert.fail('不应获得锁'));};
    await assert.rejects(retryLocalStorage(attempt,{cancelled:()=>true}),storageBusy);
    assert.equal(tries,1);
    await assert.rejects(retryLocalStorage(attempt,{timeout:80}),storageBusy);
    assert.ok(tries>=2 && tries<10);
    tries=0;
    await assert.rejects(retryLocalStorage(()=>{tries++;throw Error('invalid');}),/invalid/);
    assert.equal(tries,1);
  } finally { blocker.close(); }
});

test('投递工作台独立维护自定义渠道，同公司同岗位不同来源互不覆盖，也不进入 BOSS 历史',async t=>{
  const {api,home}=await setup(t);
  const form={key:'manual-'+randomUUID(),revision:'',company:'银河',title:'Java',channel:'校友推荐',city:'上海',
    jobType:'社招',salary:'20K',appliedOn:'2026-02-28',stage:'r1',nextAt:'2026-03-02T13:00',nextAction:'电话面试',
    url:'https://example.org/jobs?x=3',note:'准备项目复盘',status:'pending',bossId:'private',jobId:'job-1'};
  const first=await api('workbench/save',form);
  assert.deepEqual(await api('workbench/save',{...form,...first}),first);
  assert.equal(existsSync(join(home,'workbench',form.key+'.json.writing')),false);
  const second=await api('workbench/save',{...form,key:'manual-'+randomUUID(),channel:'企业官网',stage:'offer'});
  await api('workbench/save',{...form,...first,stage:'r2',note:'一面通过'});
  const rows=(await api('workbench')).rows;
  assert.equal(rows.length,2);
  const a=rows.find(r=>r.key===first.key);
  assert.equal(a.stage,'r2');
  assert.deepEqual(a.events.map(e=>e.stage),['r1','r2']);
  assert.equal(a.events[0].note,form.note);
  assert.equal(a.nextAt,form.nextAt);
  assert.equal(a.url,form.url);
  assert.equal(a.channel,'校友推荐');
  assert.equal(rows.find(r=>r.key===second.key).stage,'offer');
  assert.doesNotMatch(JSON.stringify(rows),/private|job-1|zhipin/);
  assert.match((await api('workbench/save',{...form,...first},400)).error,/刷新/);
  await api('workbench/save',{...a,stage:'failed',failedAt:'r2',reason:'项目经验不足'});
  const failed=(await api('workbench')).rows.find(r=>r.key===a.key);
  assert.equal(failed.nextAt,'');
  assert.equal(failed.nextAction,'');
  assert.equal(failed.failedAt,'r2');
  assert.equal(failed.reason,'项目经验不足');
  await api('workbench/save',{...failed,stage:'offer',archived:true});
  const offer=(await api('workbench')).rows.find(r=>r.key===a.key);
  assert.equal(offer.archived,true);
  assert.equal(offer.reason,'');
  assert.equal(offer.events.at(-2).reason,'项目经验不足');
  assert.deepEqual((await api('history')).jobs,[]);
  assert.equal(existsSync(join(home,'tracker.json')),false);
});

test('投递工作台只关联已存在的 BOSS 岗位，保留真实回执和防重信息',async t=>{
  const {api,home}=await setup(t);
  const file=write(home,'tracker.json',{jobs:{
    a:{id:'a',company:'星辰',title:'开发',status:'applied',updatedAt:'2026-02-10T10:00:00Z',note:'private-note',
      recruiterKey:'private-key',greetingProgress:{confirmed:2,total:2}},
    b:{id:'b',status:'pending'},c:{id:'c',status:'seen'},d:{id:'d',status:'ignored'}
  }});
  const before=readFileSync(file,'utf8');
  const {rows}=await api('workbench');
  assert.equal(rows.length,3);
  assert.doesNotMatch(JSON.stringify(rows),/private/);
  const original=rows.find(r=>r.jobId==='a');
  assert.equal(original.greetingProgress.confirmed,2);
  assert.equal(original.appliedOn,'2026-02-10');
  await api('workbench/save',{...original,stage:'r3',channel:'伪造',title:'篡改',url:'javascript:1',note:'沟通复盘'});
  const updated=(await api('workbench')).rows.find(r=>r.jobId==='a');
  assert.equal(updated.stage,'r3');
  assert.equal(updated.title,'开发');
  assert.equal(updated.channel,'BOSS 直聘');
  assert.equal(updated.note,'沟通复盘');
  assert.match(updated.url,/zhipin/);
  for(const row of rows.filter(r=>r.jobId!=='a')) {
    await api('workbench/save',{...row,stage:'applied',appliedOn:'2026-02-01'},400);
  }
  assert.equal(readFileSync(file,'utf8'),before);
  assert.doesNotMatch(JSON.stringify(await api('history')),/沟通复盘|private/);
});

test('工作台拒绝伪造编号、无效日期和链接，损坏的文件不会被重写',async t=>{
  const {home,api}=await setup(t);
  const form={key:'manual-'+randomUUID(),revision:'',company:'远方',title:'产品',channel:'内推',stage:'applied',appliedOn:'2026-01-01'};
  const bad=write(home,'workbench/'+form.key+'.json','{');
  for (const invalid of [{key:'../tracker'},{key:'boss-'+'a'.repeat(64)},{stage:'pending'},{stage:'r0'},{company:' '},{channel:''},
    {url:'javascript:alert(1)'},{url:'file:///secret'},{appliedOn:'2026-02-29'},{nextAt:'2026-02-28T24:01'},{archived:'true'},
    {stage:'failed',failedAt:'declined'},{note:'a'.repeat(5001)}]) await api('workbench/save',{...form,...invalid},400);
  assert.equal((await api('workbench')).rows.length,0);
  assert.match((await api('workbench/save',form,400)).error,/原文件已保留/);
  assert.equal(readFileSync(bad,'utf8'),'{');
  await api('workbench/save',{...form,key:'manual-'+randomUUID()});
  const result=await api('workbench');
  assert.match(result.warning,/1 条记录未显示/);
  assert.equal(result.rows.length,1);
});

test('组合投递记录仅展示已确认和计划条数，不带出备注或非法字段', async t => {
  const { api, home } = await setup(t);
  write(home,'tracker.json',{ jobs:{
    a:{ id:'a',status:'applied',note:'组合发送已确认 2 条' },
    b:{ id:'b',status:'pending',greetingProgress:{ confirmed:1, total:3, text:'private-text' },note:'private-note' },
    c:{ id:'c',status:'pending',greetingProgress:{ confirmed:4, total:3 },note:'组合发送已确认 3 条 private-note' },
  } });
  const data = await api('history');
  const progress = id => data.jobs.find(j => j.id === id).greetingProgress;
  assert.deepEqual(progress('a'),{ confirmed:2, total:2 });
  assert.deepEqual(progress('b'),{ confirmed:1, total:3 });
  assert.equal(progress('c'),undefined);
  assert.doesNotMatch(JSON.stringify(data), /private-|组合发送已确认/);
});

test('本地简历编辑和投递记录查询相互独立，不返回招聘备注', async t => {
  const { api, home } = await setup(t);
  write(home,'tracker.json',{ jobs:{ a:{ id:'a',title:'测试',status:'applied',note:'private-note' },b:{ id:'b',status:'seen' } } });
  await api('resume/save',{ text:'简介\r\n工作经历' });
  const result = await api('history');
  assert.equal(result.jobs.length,1);
  assert.equal(result.jobs[0].status,'applied');
  assert.doesNotMatch(JSON.stringify(result), /private-note/);
  await api('resume/save',{ text:' ' },400);
  assert.equal((await api('resume')).text,'简介\n工作经历\n');
});

test('登录只采纳请求浏览器类型，屏蔽客户端路径，状态检查只返回当前专用浏览器名称', async t=>{
  let calls=0;
  const {url,api}=await setup(t,{
    boss_login:async(args,ctx)=>{
      calls++;
      assert.deepEqual(args,{});
      assert.equal(ctx.preferredBrowser,'edge');
      return {loggedIn:false,port:9410,browserKind:'edge',chrome:'private-path'};
    },
    boss_doctor:async(_,ctx)=>{
      assert.equal(ctx.preferredBrowser,undefined);
      return {loggedIn:true,devtoolsAlive:true,browserKind:'edge',runtime:{profileDir:'private'}};
    },
  });
  const response=await fetch(url+'/api/login',{method:'POST',
    headers:{'content-type':'application/json','x-boss-local':'1',origin:url,'user-agent':'Chrome/159 Safari/537.36 Edg/159'},
    body:JSON.stringify({preferredBrowser:'chrome',chrome:'untrusted.exe'})});
  assert.deepEqual(await response.json(),{loggedIn:false,open:true,browser:'edge'});
  assert.deepEqual(await api('connection'),{loggedIn:true,open:true,browser:'edge'});
  assert.equal(calls,1);
});

test('手动选择专用浏览器只传受支持的类型，找不到时不静默切换或暴露路径',async t=>{
  const calls=[];
  const {api}=await setup(t,{boss_login:async(args,ctx)=>{
    calls.push(ctx.preferredBrowser);
    assert.equal(ctx.requireBrowser,true);
    assert.deepEqual(args,{});
    if (ctx.preferredBrowser==='chrome') throw Object.assign(Error('private path'),{code:'BROWSER_NOT_FOUND'});
    return {browserKind:'edge',port:9400};
  }});
  assert.deepEqual(await api('login',{browserChoice:'edge',chrome:'other.exe'}),{loggedIn:false,open:true,browser:'edge'});
  assert.match((await api('login',{browserChoice:'chrome'},400)).error,/原连接未更改/);
  for (const choice of ['D:\\test.exe','firefox',true,{}]) {
    assert.match((await api('login',{browserChoice:choice},400)).error,/请选择/);
  }
  assert.deepEqual(calls,['edge','chrome']);
});

test('其他进程在投递时禁止切换登录窗口，仍可被动检查登录',async t=>{
  const {home,api}=await setup(t,{boss_login:()=>assert.fail('不能切换窗口'),
    boss_doctor:async()=>({devtoolsAlive:true,loggedIn:true,browserKind:'chrome'})});
  write(home,'apply.lock',{pid:process.pid});
  assert.match((await api('login',{},400)).error,/等任务结束/);
  assert.deepEqual(await api('connection'),{open:true,loggedIn:true,browser:'chrome'});
  assert.ok(existsSync(join(home,'apply.lock')));
});

test('多个管理台合并并发登录检查，不占用浏览器操作锁，打开登录窗口后不复用旧检查',async t=>{
  let finish, reads=0;
  const pending=new Promise(resolve=>{finish=resolve;});
  const {api,server}=await setup(t,{
    boss_doctor:async (_,ctx)=>{
      assert.equal(ctx.passive,true);
      if (++reads===1) await pending;
      return {loggedIn:true,devtoolsAlive:true};
    },
    boss_login:async()=>({loggedIn:false,port:1234}),
  });
  let received=0;
  const both=new Promise(resolve=>server.on('request',req=>{
    if (req.url==='/api/connection') req.once('end',()=>{if (++received===2) setImmediate(resolve);});
  }));
  const checks=Promise.all([api('connection'),api('connection')]);
  try {
    await both;
    assert.equal(reads,1);
    assert.deepEqual(await api('login'),{loggedIn:false,open:true});
    assert.deepEqual(await api('connection'),{loggedIn:true,open:true});
    assert.equal(reads,2);
  } finally { finish(); await checks; }
});

test('搜索和读取 JD 只调用白名单处理器，校验组合上限、数据来源和岗位 ID', async t => {
  const calls = [];
  const { api } = await setup(t,{
    boss_doctor:async () => ({ loggedIn:true, devtoolsAlive:true, runtime:{ cookie:'private' } }),
    boss_login:async () => ({ loggedIn:false, port:1234 }),
    boss_search:async (args,ctx) => {
      calls.push(args);
      const jobs = [{ id:'live', city:'杭州', title:'服务端开发', searchQuery:args.queries[0], exp:'3-5年', salaryRaw:'10-16K·13薪' }];
      const file = write(ctx.env.BOSS_JOB_HOME, 'jobs/2026/search-test.json', jobs);
      return { file, jobs, cities:args.cities, queries:args.queries };
    },
    boss_detail:async args => {
      calls.push(args);
      return { jobs:[{ id:'live', jd:'支持 Java 服务', bossName:'private' }] };
    },
  });
  assert.deepEqual(await api('connection'),{ loggedIn:true, open:true });
  assert.deepEqual(await api('login'),{ loggedIn:false, open:true });
  const prefs = { directions:['Java 后端'], keywords:['Java'], cities:['杭州'], jobTypes:['社招'] };
  await api('search', {prefs:{...prefs, cities:[]}},400);
  await api('search', {prefs:{...prefs, cities:Array.from({length:13},(_,i) => 'c' + i)}},400);
  assert.equal(calls.length,0);
  const { source } = await api('search',{prefs});
  assert.deepEqual(calls[0],{ queries:['Java'], cities:['杭州'], pages:1, onlyNew:false });
  const preview = () => api('preview',{source:source.id,prefs});
  const card = (await preview()).jobs[0];
  assert.equal(card.excluded,'');
  assert.equal(card.analyzed,false);
  await api('detail',{ source:source.id, id:'another' },400);
  const data = await api('detail',{ source:source.id, id:'live' });
  assert.deepEqual(data, { jd:'支持 Java 服务' });
  assert.equal((await preview()).jobs[0].jd, data.jd);
  assert.deepEqual(calls[1],{ ids:['live'], limit:1, jdMaxChars:0 });
  assert.equal(calls.length,2);
  await api('search',{prefs,pages:4},400);
  await api('search',{prefs,pages:3,onlyNew:true});
  assert.deepEqual(calls[2],{ queries:['Java'], cities:['杭州'], pages:3, onlyNew:true });
  await api('search',{prefs:{...prefs,jobTypeMode:'unfiltered'},pages:2,onlyNew:true});
  assert.deepEqual(calls[3],{ queries:['Java'], cities:['杭州'], pages:2, onlyNew:false });
});

test('管理台保存后，三种模式在 Web、CLI 与 MCP 中给出一致的预演', async t => {
  const { api, home } = await setup(t);
  const env = { BOSS_JOB_HOME:home }, ctx = { env };
  const job = { id:'java', title:'Java 开发', company:'示例公司', city:'杭州', jd:'负责订单开发' };
  const greeting = '您好，想请教订单系统的开发工作。';
  const input = write(home,'reports/1/report.json',{ jobs:[job], evaluation:{ java:{ score:5, greeting } } });
  const tools = (await handleMessage({ id:1, method:'tools/list' },ctx)).result.tools;
  const schema = tools.find(tool => tool.name === 'boss_auto_decide').inputSchema;
  assert.equal(schema.properties.greeting.maxLength,200);
  const call = async (name,args) => {
    const result = await handleMessage({ id:1, method:'tools/call', params:{ name,arguments:args } },ctx);
    return JSON.parse(result.result.content[0].text);
  };
  for (const [mode,expected] of [['template','你好，杭州Java 开发'],['ai',greeting],['platform','']]) {
    const { version } = await api('greetings');
    await api('greetings/save',{ version, settings:{ mode,provider:'agent',templates:['你好，{城市}{岗位}'] } });
    const { examples, settings } = await api('greetings');
    assert.equal((await api('greetings/preview',{ ...examples[0], settings })).text,expected);
    let output = '';
    await main(['apply','--input',input,'--json'],{ env,stdout:value => { output += value; } });
    const plan = JSON.parse(output);
    assert.equal(plan.dryRun,true);
    assert.equal(plan.selected[0].greeting,expected);
    const start = await call('boss_auto_start',{ input,limit:1,minScore:4,confirm:false });
    assert.equal(start.greetingMode,mode);
    const result = await call('boss_auto_decide',{ runId:start.runId,jobId:job.id,
      shouldApply:true,score:5,reason:'订单开发',riskFlags:[],greeting });
    assert.equal(result.last.status,'would_contact');
    assert.equal(result.last.greeting,expected);
  }
  assert.equal(existsSync(join(home,'tracker.json')),false);
  assert.equal(existsSync(join(home,'safety.json')),false);
});

test('岗位起薪按原规则比较，薪资区间交集包含端点，面议不淘汰', () => {
  const jobs = ['8-12K','12-20K','18-22K','20-30K','面议','500-600元/天','70-80元/时'].map(salary => ({ salary }));
  const filter = mode => applyFilters(jobs, { salary:{ floor:12000, ceiling:18000, mode } }).kept.map(j => j.salary);
  assert.deepEqual(filter('floor'),['12-20K','面议','70-80元/时']);
  assert.deepEqual(filter('overlap'),['8-12K','12-20K','18-22K','面议','500-600元/天','70-80元/时']);
});

test('重新打开时可复用本机已读取的 JD，不将后续详情混入回测报告', async t => {
  const { home, api } = await setup(t);
  const job = { id:'same', title:'工程师', city:'杭州' };
  write(home,'jobs/1/search-java.json',[job]);
  write(home,'demo/1/report.json',{ matching:{mode:'broad',directions:['Java']}, simulationOnly:true, jobs:[job] });
  write(home,'jobs/2/details.json',[{ ...job, jd:'已保存的描述', bossName:'private' }]);
  const { sources } = await api('state');
  assert.equal(sources.length, 2);
  for (const s of sources) {
    const { jobs } = await api('preview',{ source:s.id, prefs:{} });
    assert.equal(jobs[0].jd, s.kind === 'search' ? '已保存的描述' : '');
    assert.doesNotMatch(JSON.stringify(jobs), /private/);
  }
});

test('管理台跟进只接受同步名单、当前预览和单次执行凭据，不能直接发任意文本', async t => {
  const sent = [];
  const item = { bossId:'id-1', jobId:'j-1', uid:12, bossName:'测试', bossTitle:'招聘专员', company:'示例公司',
    direction:'outgoing', mid:'original', time:Date.now() - 86400001, lastMsg:'你好', reason:'' };
  const { api } = await setup(t, {}, { followupOptions:{
    inbox:async () => ({ identity:'test', items:[item] }),
    deliver:async ({ expected, text, reserve }) => {
      reserve();
      sent.push(text);
      return { ...expected, mid:'new', lastMsg:text, time:Date.now() };
    },
  } });
  const { settings, version } = await api('followups/config');
  settings.templates = ['想了解{公司}的岗位情况。'];
  await api('followups/save', { settings, version });
  const { items } = await api('followups/sync');
  assert.equal(items[0].bossId, undefined);
  await api('followups/preview', { keys:['id-1'], settings }, 400);
  const p = await api('followups/preview', { keys:[items[0].key], settings });
  await api('followups/start', { token:p.token, confirm:'true' }, 400);
  const start = await api('followups/start', { token:p.token, confirm:true });
  assert.equal(sent.length, 0);
  await api('followups/next', { runId:start.runId }, 400);
  const run = await api('followups/next', { runId:start.runId, ticket:start.ticket, text:'篡改' });
  assert.equal(run.state, 'done');
  await api('followups/next', start, 400);
  assert.deepEqual(sent, ['想了解示例公司的岗位情况。']);
});

test('管理台按需核对从未回复，后端拒绝混入曾回复、历史未知和伪造状态的会话', async t => {
  const calls = [];
  const { api } = await setup(t, {}, { followupOptions:{
    inbox:async (_, { checkHistory }) => {
      calls.push(checkHistory);
      return { identity:'account', items:['never','replied','unknown'].map((replyHistory,i) => ({
        bossId:'boss'+i, jobId:'job'+i, uid:100+i, bossName:'HR'+i, company:'公司'+i, bossTitle:'招聘',
        mid:String(20+i), lastMsg:'你好', direction:'outgoing', time:Date.now()-2*86400000, reason:'',
        replyHistory:checkHistory ? replyHistory : undefined,
      })) };
    },
    deliver:async ({ neverRepliedOnly, expected, text, reserve }) => {
      calls.push(neverRepliedOnly);
      reserve();
      return { ...expected, mid:'next', lastMsg:text };
    },
  } });
  const { settings } = await api('followups/config');
  const options = { settings, neverRepliedOnly:true, includeReplies:true };
  const unchecked = await api('followups/sync');
  await api('followups/preview', { ...options, keys:[unchecked.items[0].key], replyHistory:'never' }, 400);
  const { items } = await api('followups/sync', { checkHistory:true });
  assert.deepEqual(items.map(e => e.replyHistory), ['never','replied','unknown']);
  for (const other of items.slice(1)) {
    await api('followups/preview', { ...options, keys:[items[0].key,other.key] }, 400);
  }
  const { token, count } = await api('followups/preview', { ...options, keys:[items[0].key] });
  assert.equal(count, 1);
  assert.deepEqual(calls, [false,true]);
  const run = await api('followups/start', { token, confirm:true });
  const done = await api('followups/next', { ...run, neverRepliedOnly:false });
  assert.equal(done.state, 'done');
  assert.deepEqual(calls, [false,true,true]);
});

test('跟进发起人来自后端历史，可保存并叠加从未回复，勾选与执行均不能混入其他发起人', async t => {
  const checks = [], delivered = [];
  const { api } = await setup(t, {}, { followupOptions:{
    inbox:async (_, {checkInitiator}) => {
      checks.push(checkInitiator);
      return { identity:'test', items:['me','hr','unknown','me','hr'].map((who,i) => ({
        bossId:'id'+i,jobId:'job'+i,uid:i+120,bossName:'测试'+i,company:'公司'+i,
        direction:i >= 3 ? 'incoming' : 'outgoing',mid:String(500+i),time:Date.now()-2*86400000,
        lastMsg:'您好',reason:'',initiator:checkInitiator ? who : undefined,
        replyHistory:i === 0 ? 'never' : 'replied',
      })) };
    },
    deliver:async ({expected,initiator,neverRepliedOnly,text,reserve}) => {
      delivered.push([expected.bossName,initiator,neverRepliedOnly]);
      reserve();
      return {...expected,direction:'outgoing',mid:'sent',lastMsg:text};
    },
  } });
  const config = await api('followups/config');
  assert.equal(config.settings.initiator,'any');
  const settings = {...config.settings,initiator:'me'};
  await api('followups/save',{version:config.version,settings:{...settings,initiator:'other'}},400);
  await api('followups/save',{version:config.version,settings});
  assert.equal((await api('followups/config')).settings.initiator,'me');
  const unchecked = await api('followups/sync');
  const args = {settings,includeReplies:true};
  await api('followups/preview',{...args,keys:[unchecked.items[0].key],initiator:'me'},400);
  const {items} = await api('followups/sync',{checkInitiator:true,checkHistory:true});
  assert.deepEqual(checks,[false,true]);
  assert.deepEqual(items.map(e=>e.initiator),['me','hr','unknown','me','hr']);
  const keys = items.map(e=>e.key);
  for (const i of [1,2,4]) {
    await api('followups/preview',{...args,keys:[keys[0],keys[i]],initiator:'me'},400);
  }
  await api('followups/preview',{...args,keys:[keys[3]],neverRepliedOnly:true},400);
  const incoming = await api('followups/preview',{...args,keys:[keys[3]]});
  assert.equal(incoming.count,1);
  const fromHR = await api('followups/preview',{settings:{...settings,initiator:'hr'},keys:[keys[1]]});
  assert.equal(fromHR.entries[0].initiator,'hr');
  const plan = await api('followups/preview',{...args,keys:[keys[0]],neverRepliedOnly:true});
  assert.equal(plan.initiator,'me');
  assert.equal(plan.count,1);
  const run = await api('followups/start',{token:plan.token,confirm:true,initiator:'any'});
  const result = await api('followups/next',{...run,initiator:'hr',neverRepliedOnly:false});
  assert.equal(result.state,'done');
  assert.deepEqual(delivered,[['测试0','me',true]]);
});
