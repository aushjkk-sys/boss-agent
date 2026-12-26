import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aiPreset, presetOptions, programKeywords } from '../src/web/task-keywords.js';
import { keywordSuggestions, taskConfig, filterCard } from '../src/web/task-rules.mjs';
import { generateTaskKeywords } from '../src/core/greetings.mjs';
import { startWeb } from '../src/web/server.mjs';
import { readDiagnostics } from '../src/core/diagnostics.mjs';

const expected = { directions:['外卖员','配送骑手'],jobTypes:['校招'] };
const terms = ['校招外卖员'];
const base = { name:'试验',mode:'template',prefs:{ cities:['全国'],keywords:terms } };
test('程序按用户原词拆分方向和性质，不擅自增加搜索词或剔除技术名中的标点', () => {
  assert.deepEqual(programKeywords(terms),{ directions:['外卖员'],jobTypes:['校招'] });
  assert.deepEqual(programKeywords(['校园招聘 外卖员','配送骑手（应届生）']),expected);
  assert.deepEqual(programKeywords(['Java 后端 秋招','JAVA后端','产品经理实习生','C++ 社招','C#','前端（春招）']),
    { directions:['Java 后端','产品经理','C++','C#','前端'], jobTypes:['秋招','实习','社招','春招'] });
  assert.deepEqual(programKeywords(['招聘专员','产品运营']),{directions:['招聘专员','产品运营'],jobTypes:[]});
  const local = taskConfig({...base,keywordSource:'local'});
  assert.deepEqual(local.prefs.keywords,terms);
  assert.deepEqual(local.prefs.directions,['外卖员']);
  assert.deepEqual(local.prefs.jobTypes,['校招']);
  assert.deepEqual(taskConfig({...base,keywordSource:'local',prefs:{...base.prefs,jobTypes:[]}}).prefs.jobTypes,[]);
  const manual = taskConfig(base);
  assert.deepEqual(manual.prefs.directions,terms);
  assert.deepEqual(manual.prefs.jobTypes,[]);
  assert.throws(()=>taskConfig({...base,keywordSource:'ai'}),/先提取/);
  assert.throws(()=>taskConfig({...base,keywordSource:'auto'}),/提取方式/);
  assert.throws(()=>taskConfig({...base,keywordSource:'local',prefs:{...base.prefs,keywords:['校招']}}),/具体岗位/);
  const test = (title,exp) => filterCard({title,exp,city:'南京',tags:[]},local,{city:'全国'});
  assert.equal(test('外卖员','在校/应届'),'');
  assert.match(test('外卖员','经验不限'),/招聘类型/);
  assert.match(test('销售','在校/应届'),/岗位方向/);
});

test('本地提取不会自动将 Agent 翻译成智能体，补充中文方向后才会匹配纯中文标题', () => {
  const config = keywords => taskConfig({...base,keywordSource:'local',prefs:{...base.prefs,keywords}});
  const english = config(['agent实习']);
  const both = config(['Agent 实习','智能体 实习']);
  assert.deepEqual(english.prefs.directions,['agent']);
  assert.deepEqual(english.prefs.jobTypes,['实习']);
  assert.deepEqual(both.prefs.directions,['Agent','智能体']);
  const job = {title:'智能体研发实习生',tags:[],city:'杭州'};
  assert.match(filterCard(job,english,{city:'全国'}),/岗位方向/);
  assert.equal(filterCard(job,both,{city:'全国'}),'');
});

test('快捷模式可以关闭已选 AI 招呼，保留模板选择，支持独立组合', () => {
  for (const preset of ['off','keywords','jd','all']) {
    for (const mode of ['template','platform','sequence','ai']) {
      const value = presetOptions(preset,mode);
      assert.equal(aiPreset(value),preset);
      if (preset !== 'all') assert.equal(value.mode,mode === 'ai'?'template':mode);
    }
  }
  assert.deepEqual(presetOptions('keywords','template'),{keywordSource:'ai',ai:false,mode:'template'});
  assert.equal(aiPreset({keywordSource:'local',mode:'ai',ai:false}),'custom');
  assert.equal(aiPreset({keywordSource:'ai',mode:'platform',ai:true}),'custom');
});

test('AI 只向模型发送搜索词，禁止联系方式和无效模型结果', async () => {
  const env = { DEEPSEEK_API_KEY:'mock',BOSS_JOB_DEEPSEEK_MODEL:'model-test' };
  let calls=0;
  const provider = async (url,opts) => {
    calls++;
    const payload=JSON.parse(opts.body);
    assert.equal(payload.model,'model-test');
    assert.equal(url,'https://api.deepseek.com/chat/completions');
    assert.deepEqual(JSON.parse(payload.messages[1].content),{keywords:terms});
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(expected)}}]})};
  };
  assert.deepEqual(await generateTaskKeywords(terms,env,provider),expected);
  for (const query of ['投递 13800000000','简历 user@example.com','联系 https://example.com','微信号：abcd1234']) {
    await assert.rejects(generateTaskKeywords([query],env,provider),/联系方式/);
  }
  await assert.rejects(generateTaskKeywords(terms,{},provider),/未配置/);
  assert.equal(calls,1);
  for (const data of [null,{}, {directions:[],jobTypes:[]}, {...expected,jobTypes:['试用']},
    {...expected,directions:['Java，运营']}, {...expected,directions:['<script>']},
    {...expected,directions:['a'.repeat(101)]}, {...expected,directions:[1]}]) {
    assert.throws(()=>keywordSuggestions(data));
  }
});

test('提取接口不需要登录，只在明确选择 AI 后单次调用；拦截并发、跨站和错误结果', async t => {
  const env={BOSS_JOB_HOME:mkdtempSync(join(tmpdir(),'boss-extract-'))};
  const calls=[];
  let resolveFirst,started;
  const entered=new Promise(resolve=>{started=resolve;});
  const gate=new Promise(resolve=>{resolveFirst=resolve;});
  const server=await startWeb({port:0,env,handlers:{},extractKeywords:async words=>{
    calls.push(words);
    if(calls.length===1){started();await gate;}
    if(calls.length===2)throw Error('secret-external-failure');
    if(calls.length===3)return {directions:['恶意'],jobTypes:['乱填']};
    return {...expected,mode:'ai',ai:true,limit:999,cities:['上海']};
  }});
  t.after(async()=>{resolveFirst();await new Promise(resolve=>server.close(resolve));rmSync(env.BOSS_JOB_HOME,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port;
  const post=(data,origin=url)=>fetch(url+'/api/tasks/extract',{method:'POST',headers:{'content-type':'application/json','x-boss-local':'1',origin},body:JSON.stringify(data)});
  const args={keywords:terms,source:'ai',confirmRemote:true,resume:'私密简历',jd:'私密 JD',cities:['杭州']};
  assert.deepEqual(await (await post({...args,source:'local'})).json(),programKeywords(terms));
  assert.equal((await post(args)).status,400);
  env.DEEPSEEK_API_KEY='mock';
  assert.equal((await post(args,'https://example.org')).status,403);
  for(const patch of [{confirmRemote:'true'},{confirmRemote:false},{source:'other'},{keywords:[]},{keywords:[' '.repeat(3)]},{keywords:[true]}]) {
    assert.equal((await post({...args,...patch})).status,400);
  }
  assert.equal(calls.length,0);
  const first=post(args);await entered;
  assert.equal((await post(args)).status,400);
  resolveFirst();
  assert.deepEqual(await (await first).json(),expected);
  assert.deepEqual(calls,[terms]);
  const failed=await post(args);
  assert.equal(failed.status,400);
  assert.doesNotMatch(await failed.text(),/secret-external-failure/);
  assert.equal((await post(args)).status,400);
  assert.deepEqual(await (await post(args)).json(),expected);
  assert.deepEqual(readdirSync(env.BOSS_JOB_HOME),['logs']);
  const {records} = readDiagnostics(env);
  assert.ok(records.some(e=>e.stage==='ai.keywords' && e.error==='secret-external-failure'));
  assert.doesNotMatch(JSON.stringify(records),/私密简历|私密 JD|Bearer mock/);
});
