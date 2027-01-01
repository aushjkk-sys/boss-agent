import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSearchQueries } from '../src/core/greetings.mjs';
import { readDiagnostics } from '../src/core/diagnostics.mjs';
import { createSearchDraft, initialKeywordSource } from '../src/web/task-keywords.js';
import { searchSuggestions, taskConfig } from '../src/web/task-rules.mjs';
import { taskNotice } from '../src/web/mode-notices.js';
import { effectivePrefs, typeSummary } from '../src/web/job-types.js';
import { startWeb } from '../src/web/server.mjs';

function isolated(t) {
  const dir = mkdtempSync(join(tmpdir(),'boss-query-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return { BOSS_JOB_HOME:dir, DEEPSEEK_API_KEY:'mock' };
}

test('不筛选和不限类型在确认页明确区分，临时忽略的原始条件可以恢复',()=>{
  const draft={jobTypeMode:'unfiltered',directions:['后端'],keywords:['Java 校招'],jobTypes:['校招'],
    salary:{floor:35000},excludeCompanies:['示例']};
  const run=effectivePrefs(draft);
  assert.equal(typeSummary(run),'不筛选');
  assert.deepEqual(run.directions,['Java 校招']);
  assert.equal(run.salary.floor,null);
  assert.equal(run.excludeCompanies,undefined);
  const restored=effectivePrefs({...draft,jobTypeMode:'off'});
  assert.equal(typeSummary(restored),'不限招聘类型');
  assert.equal(restored.salary.floor,35000);
  assert.deepEqual(restored.excludeCompanies,['示例']);
  assert.deepEqual(restored.directions,['后端']);
});

test('配置模型才默认推荐同时扩词，保留旧任务、独立方向和手选来源',()=>{
  const prefs={keywords:['Java 校招'],directions:[]};
  assert.equal(initialKeywordSource({prefs},true),'ai');
  assert.equal(initialKeywordSource({prefs},false),'local');
  assert.equal(initialKeywordSource({prefs:{}},true),'ai');
  assert.equal(initialKeywordSource({prefs:{...prefs,directions:['后端']}},true),'manual');
  assert.equal(initialKeywordSource({prefs,name:'旧任务'},true),'manual');
  for (const keywordSource of ['manual','local','ai']) {
    assert.equal(initialKeywordSource({prefs,keywordSource},false),keywordSource);
  }
  const notice = taskNotice({keywordSource:'ai',mode:'platform'},true);
  assert.match(notice.title,/AI 扩展搜索词和筛选词.*推荐/);
  assert.match(notice.text,/一次生成搜索词和筛选词/);
  const skip = taskNotice({prefs:{jobTypeMode:'unfiltered'},mode:'platform'},true);
  assert.equal(skip.billable,false);
  assert.match(skip.title,/不筛选/);
});

test('未按回车也能预览，保留原词和手动词，逐项删除后再次扩展不会加回', () => {
  const draft = createSearchDraft();
  const words = ['Java 校招','ＪＡＶＡ校招'];
  assert.deepEqual(draft.preview(words),{keywords:['Java 校招'],searchSources:['original'],error:''});
  assert.equal(draft.add(words).added,1);
  assert.equal(draft.expand(['java校招','Java 应届生','Java 秋招']),2);
  draft.remove(1);
  assert.equal(draft.expand(['java应届生','Java 春招']),1);
  assert.equal(draft.add(['Java 应届生','Java春招']).added,1);
  assert.deepEqual(draft.preview().searchSources,['original','ai','ai','manual']);
  const saved = createSearchDraft(draft.preview().keywords,draft.preview().searchSources);
  saved.clearAI();
  assert.deepEqual(saved.preview().keywords,['Java 校招','Java 应届生']);
  saved.remove(0);
  assert.deepEqual(saved.preview().keywords,['Java 应届生']);
  assert.deepEqual(createSearchDraft(['旧词']).preview().searchSources,['saved']);
  assert.deepEqual(createSearchDraft(['词'],['<bad>']).preview().searchSources,['saved']);
});

test('搜索词上限、来源校验与按招聘类型过滤，拒绝模型返回的联系方式和畸形内容', () => {
  const words = Array.from({length:60},(_,i)=>'词'+i);
  const draft = createSearchDraft(words.slice(0,59));
  assert.match(draft.add(['另一个','又一个']).error,/60/);
  assert.match(draft.add(['大'.repeat(101)]).error,/100/);
  assert.equal(draft.expand(['甲','乙']),1);
  assert.equal(draft.preview().keywords.length,60);
  const suggest = (suggestions,keywords=['Java 校招'],types=[])=>searchSuggestions({suggestions},keywords,types).suggestions;
  assert.deepEqual(suggest(['JAVA校招','Java 实习','校招','Java','Java 应届生','Java 春招','Java 社招','Java 校招实习']),
    ['Java 应届生','Java 春招']);
  assert.deepEqual(suggest(['Java 校招','Java 秋招','Java 秋季招聘'],['Java'],['秋招']),['Java 秋招','Java 秋季招聘']);
  assert.deepEqual(suggest(['配送骑手','配送骑手实习'],['外卖员']),['配送骑手']);
  assert.equal(suggest(words.slice(0,15),['开发']).length,9);
  assert.deepEqual(suggest(['甲','乙'],words.slice(0,59)),['甲']);
  for (const bad of [null,'Java',[7],['https://example.org'],['<b>'],['Java，产品'],['１３８００００００００']]) {
    assert.throws(()=>suggest(bad));
  }
  const base = {name:'测试',mode:'platform',prefs:{cities:['全国'],keywords:['开发']}};
  for (const searchSources of [['wrong'],['ai','manual'],[]]) assert.throws(()=>taskConfig({...base,searchSources}),/来源/);
  const config = taskConfig({...base,searchSources:['ai']});
  assert.match(taskNotice(config,false).title,/AI 已扩展搜索词.*本地筛选/);
  assert.equal(taskNotice(config,false).billable,false);
});

test('扩展实际搜索词仅发送搜索词和招聘类型，按需在同一请求提取筛选词', async t => {
  const env = isolated(t);
  const args = { keywords:['交互设计 校招'],jobTypes:['校招'],resume:'秘密',city:'杭州',jd:'秘密' };
  let calls = 0;
  const provider = async (_,options)=>{
    const {messages}=JSON.parse(options.body);
    assert.deepEqual(JSON.parse(messages[1].content),{keywords:args.keywords,jobTypes:args.jobTypes});
    assert.match(messages[0].content,/不要机械追加/);
    assert.doesNotMatch(messages[0].content,/Java|Agent|智能体|秘密/i);
    assert.equal(messages[0].content.includes('directions'),calls===1);
    assert.doesNotMatch(messages[0].content,/"jobTypes":\["招聘类型"\]/);
    if (calls===1) assert.match(messages[0].content,/jobTypes 非空时原样保留/);
    calls++;
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'{"suggestions":["交互设计 应届生"]}'}}]})};
  };
  for (const includeFilters of [false,true]) {
    assert.deepEqual(await generateSearchQueries({...args,includeFilters},env,provider),{suggestions:['交互设计 应届生']});
  }
  for (const word of ['user@example.com','联系 13800000000','http://example.com']) {
    await assert.rejects(generateSearchQueries({...args,keywords:[word]},env,provider),/联系方式/);
  }
  assert.equal(calls,2);
});

test('推荐扩词只调用一次，优先采用手选或原词招聘类型，模型复述错误不影响有效的搜索词和筛选词',async t=>{
  const env=isolated(t);
  const calls=[];
  let response;
  const server=await startWeb({port:0,env,handlers:{},expandKeywords:async input=>{
    calls.push(input);
    return {suggestions:['Java 实习生','Java 秋招','Java 社招'],directions:['Java'],...response};
  }});
  t.after(()=>server.close());
  async function expand(patch={},status=200) {
    const before=calls.length;
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/tasks/expand',{
      method:'POST',headers:{'content-type':'application/json','x-boss-local':'1'},
      body:JSON.stringify({source:'ai',confirmRemote:true,keywords:['java实习'],includeFilters:true,...patch})});
    const result=await r.json();
    assert.equal(r.status,status,JSON.stringify(result));
    if (status===200) assert.equal(calls.length,before+1);
    return result;
  }
  for (const jobTypes of [['招聘类型'],['实习生'],['社招'],['实习','未知'],[],null,undefined,'实习生',{secret:'不应记录'}]) {
    response={jobTypes};
    const result=await expand();
    assert.deepEqual(calls.at(-1),{keywords:['java实习'],jobTypes:['实习'],includeFilters:true});
    assert.deepEqual(result.suggestions,['Java 实习生']);
    assert.deepEqual(result.filters.directions,['java']);
    assert.deepEqual(result.filters.jobTypes,['实习']);
  }
  response={jobTypes:['未知']};
  const manual=await expand({jobTypes:['秋招','社招']});
  assert.deepEqual(manual.filters.jobTypes,['秋招','社招']);
  assert.deepEqual(manual.suggestions,['Java 秋招','Java 社招']);
  const {records}=readDiagnostics(env,{limit:100});
  assert.ok(records.some(row=>row.stage==='ai.jobTypes' && row.jobTypes==='实习' && row.result==='preserved'));
  assert.doesNotMatch(JSON.stringify(records),/不应记录/);
  assert.deepEqual(readDiagnostics(env,{errorsOnly:true}).records,[]);
  const before=calls.length;
  await expand({jobTypes:['实习生']},400);
  assert.equal(calls.length,before);
  assert.match((await expand({keywords:['Java']},400)).error,/招聘类型无法识别/);
  for (const invalid of [{directions:['<script>']},{directions:null},{suggestions:['user@example.org']}]) {
    response={...invalid,jobTypes:['无效']};
    await expand({},400);
  }
});

test('扩展需明确点击，拦截并发和过期配置，合并提取后编辑预览不重复调用或自行启动', async t => {
  const env = isolated(t);
  let release, entered;
  const gate = new Promise(resolve=>{release=resolve;});
  const started = new Promise(resolve=>{entered=resolve;});
  const requests=[];
  const server=await startWeb({port:0,env,handlers:{},taskOptions:{getIdentity:async()=> 'test'},
    expandKeywords:async input=>{
      requests.push(input);
      if (requests.length===1) { entered(); await gate; }
      if (requests.length===3) throw Error('provider-secret');
      return {suggestions:['Agent 实习','智能体实习','Agent 社招'],directions:['智能体'],jobTypes:['社招'],ai:true,limit:999};
    }});
  t.after(async()=>{release();await new Promise(resolve=>server.close(resolve));});
  const origin='http://127.0.0.1:'+server.address().port;
  const post=(route,data,from=origin)=>fetch(origin+'/api/tasks/'+route,{method:'POST',headers:{origin:from,
    'content-type':'application/json','x-boss-local':'1'},body:JSON.stringify(data)});
  const args={source:'ai',keywords:['Agent 实习'],confirmRemote:true,includeFilters:true,resume:'私人信息',cities:['北京']};
  assert.equal((await post('expand',args,'https://example.com')).status,403);
  for (const invalid of [{source:'local'},{confirmRemote:false},{apiVersion:'stale'},{keywords:[]},{jobTypes:['乱写']},
    {keywords:Array.from({length:60},(_,i)=>String(i))}]) {
    assert.equal((await post('expand',{...args,...invalid})).status,400);
  }
  assert.equal(requests.length,0);
  const first=post('expand',args);
  await started;
  for(const route of ['expand','extract']) assert.equal((await post(route,args)).status,400);
  release();
  const {suggestions,filters}=await (await first).json();
  assert.deepEqual(requests,[{keywords:args.keywords,jobTypes:['实习'],includeFilters:true}]);
  assert.deepEqual(suggestions,['智能体实习']);
  assert.deepEqual(filters.directions,['Agent','智能体']);
  assert.deepEqual(filters.jobTypes,['实习']);
  const draft=createSearchDraft();
  draft.add(args.keywords);
  draft.expand(suggestions);
  draft.add(['AI Agent 实习']);
  draft.remove(1);
  const {keywords,searchSources}=draft.preview();
  const {config,total}=await (await post('preview',{name:'新任务',mode:'platform',keywordSource:'ai',searchSources,
    prefs:{cities:['全国'],keywords,directions:filters.directions,jobTypes:filters.jobTypes}})).json();
  assert.equal(total,2);
  assert.deepEqual(config.prefs.keywords,['Agent 实习','AI Agent 实习']);
  assert.deepEqual(config.searchSources,['original','manual']);
  assert.equal(config.ai,false);
  assert.equal(config.limit,null);
  assert.equal(requests.length,1);
  assert.equal((await (await post('list',{})).json()).items.length,0);
  assert.deepEqual(await (await post('expand',{...args,includeFilters:false})).json(),{suggestions:['智能体实习']});
  const failed=await post('expand',args);
  assert.equal(failed.status,400);
  assert.doesNotMatch(await failed.text(),/provider-secret/);
  await post('expand',{...args,keywords:['Java 校招']});
  assert.deepEqual(requests.at(-1).jobTypes,['校招']);
  const override=await (await post('expand',{...args,keywords:['Java 校招'],jobTypes:['社招']})).json();
  assert.deepEqual(requests.at(-1).jobTypes,['社招']);
  assert.deepEqual(override.filters.jobTypes,['社招']);
});
