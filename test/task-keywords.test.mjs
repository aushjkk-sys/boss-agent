import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aiPreset, createDirectionDraft, presetOptions, programKeywords } from '../src/web/task-keywords.js';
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
  assert.equal(local.prefs.jobTypeMode,'loose');
  assert.equal(test('外卖员','经验不限'),'');
  const strict = {...local,prefs:{...local.prefs,jobTypeMode:'strict'}};
  assert.equal(filterCard({title:'外卖员',exp:'经验不限',tags:[]},strict,{city:'全国'}),'招聘类型未标明');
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

test('AI 筛选词区分原词、建议和手动添加，修改可撤销，不改搜索词和提取结果', () => {
  const search = ['agent实习'], response = ['Agent','智能体'];
  const draft = createDirectionDraft(search,response);
  assert.deepEqual(draft.items,[{word:'agent',source:'original'},{word:'智能体',source:'ai'}]);
  assert.equal(draft.label,'原词 + AI 扩词');
  assert.deepEqual(draft.missing,[]);
  assert.equal(draft.changed,false);
  assert.deepEqual(draft.add(['ＡＧＥＮＴ','智 能 体',' 智能代理 ','智能代理']),{added:1});
  assert.deepEqual(draft.items[2],{word:'智能代理',source:'manual'});
  assert.equal(draft.label,'AI 提取后手动修改');
  draft.remove(1);
  assert.deepEqual(draft.directions,['agent','智能代理']);
  assert.equal(draft.changed,true);
  assert.deepEqual(search,['agent实习']);
  assert.deepEqual(response,['Agent','智能体']);
  draft.restore();
  assert.deepEqual(draft.directions,['agent','智能体']);
  assert.equal(draft.label,'原词 + AI 扩词');
  assert.equal(draft.changed,false);
  assert.deepEqual(draft.add(['agent']),{added:0});
  assert.equal(draft.changed,false);
});

test('旧版实测的三个职称默认变为原词与简短别称，标出程序简化并可查看 AI 返回词', () => {
  const search = ['agent实习'];
  const raw = ['agent工程师','Agent开发工程师','智能体开发工程师'];
  const result = keywordSuggestions({directions:raw,jobTypes:['实习']},search);
  assert.deepEqual(result,{directions:['agent','智能体'],jobTypes:['实习'],modelDirections:raw});
  const draft = createDirectionDraft(search,result.directions,false,result.modelDirections);
  assert.deepEqual(createDirectionDraft(search,raw).items,draft.items);
  assert.deepEqual(draft.items,[{word:'agent',source:'original'},{word:'智能体',source:'shortened'}]);
  assert.deepEqual(draft.missing,[]);
  assert.deepEqual(draft.modelDirections,raw);
  draft.remove(0);
  assert.deepEqual(draft.missing,['agent']);
  assert.deepEqual(draft.directions,['智能体']);
  draft.add(draft.missing);
  draft.remove(0);
  assert.deepEqual(draft.missing,[]);
  assert.deepEqual(draft.directions,['agent']);
  draft.remove(0);
  assert.deepEqual(draft.directions,[]);
  assert.deepEqual(draft.missing,['agent']);
  assert.throws(()=>taskConfig({...base,keywordSource:'ai',prefs:{...base.prefs,keywords:search,directions:draft.directions}}),/核对 AI 关键词/);
  draft.restore();
  assert.deepEqual(draft.directions,['agent','智能体']);
  assert.deepEqual(draft.modelDirections,raw);
});

test('新提取保留原词后，同一方向能匹配带职称和不带职称的实习标题，搜索只用原查询', () => {
  const keywords = ['agent实习'];
  const {directions,jobTypes} = keywordSuggestions({directions:['智能体开发工程师'],jobTypes:['实习']},keywords);
  const config = taskConfig({...base,keywordSource:'ai',prefs:{...base.prefs,keywords,directions,jobTypes}});
  assert.deepEqual(config.prefs.keywords,['agent实习']);
  const reason = title => filterCard({title,city:'深圳',tags:[]},config,{city:'全国'});
  for (const title of ['AI Agent工程师-实习岗','Agent 应用实习生','智能体开发工程师实习生','智能体评测实习生']) {
    assert.equal(reason(title),'',title);
  }
  assert.match(reason('Agent 工程师（社招）'),/招聘类型/);
  assert.match(reason('游戏产品经理实习生'),/岗位方向/);
});

test('原词按输入顺序优先，不写死中英文转换，不把常用职称当成可删的后缀', () => {
  const extract = (search,directions) => keywordSuggestions({directions,jobTypes:[]},search);
  assert.deepEqual(extract(['agent实习'],['AGENT工程师','Agent 开发','agent研发','Agent开发工程师']).directions,['agent']);
  assert.deepEqual(extract(['agent实习'],[]),{directions:['agent'],jobTypes:['实习'],modelDirections:[]});
  assert.deepEqual(extract(['Java 后端工程师校招','产品经理实习','UI 设计师'],['PM','产品经理','UI设计师']).directions,
    ['Java 后端工程师','产品经理','UI 设计师','PM']);
  assert.deepEqual(extract(['C++研发实习'],['Ｃ＋＋ 研发工程师','C++研发']).directions,['C++研发']);
  assert.deepEqual(extract(['agent实习','Java开发工程师校招'],['Java开发工程师','智能体开发工程师']).directions,
    ['agent','Java开发工程师','智能体']);
  assert.deepEqual(extract(['校招外卖员'],['外卖员','配送骑手','配送骑手专员']).directions,['外卖员','配送骑手']);
  assert.deepEqual(extract(['NLP实习'],['自然语言处理工程师','自然语言处理','NLP Engineer']).directions,['NLP','自然语言处理']);
  assert.deepEqual(extract(['产品经理实习'],['产品经理助理','Product Manager']).directions,['产品经理','Product Manager']);
  assert.throws(()=>extract(['实习'],[]),/未提取到岗位方向/);
  assert.throws(()=>extract(['agent实习'],['<script>']),/无效词语/);
  const many = Array.from({length:60},(_,i)=>'原词'+i);
  assert.deepEqual(extract(many,['别称']).directions,many);
});

test('确认时保留手动删除和补充的完整职称，复用不会自动加回原词', () => {
  const search = ['agent实习'];
  const draft = createDirectionDraft(search,['agent','智能体']);
  draft.remove(0);
  draft.add(['AI Agent工程师']);
  const config = taskConfig({...base,keywordSource:'ai',prefs:{...base.prefs,keywords:search,directions:draft.directions}});
  assert.deepEqual(config.prefs.directions,['智能体','AI Agent工程师']);
  const saved = createDirectionDraft(search,config.prefs.directions,true);
  assert.deepEqual(saved.missing,['agent']);
  assert.deepEqual(saved.directions,config.prefs.directions);
  assert.equal(saved.modelDirections,null);
  saved.add(saved.missing);
  saved.restore();
  assert.deepEqual(saved.directions,config.prefs.directions);
});

test('复用时不臆测已保存词的来源，批量添加超限时保留原来的选择', () => {
  const draft = createDirectionDraft(['Java 校招'],['Java','后端'],true);
  assert.ok(draft.items.every(item=>item.source==='saved'));
  assert.match(draft.add(['服务端','a'.repeat(101)]).error,/100/);
  assert.match(draft.add(Array.from({length:59},(_,i)=>'词'+i)).error,/60/);
  assert.deepEqual(draft.directions,['Java','后端']);
  assert.equal(draft.add(['服务端']).added,1);
  assert.equal(draft.label,'复用后手动修改');
  draft.restore();
  assert.equal(draft.label,'复用已保存的词');
  assert.deepEqual(draft.directions,['Java','后端']);
});

test('预览按编辑后的方向匹配，原搜索词和招聘类型不变，预览不再提取', async t => {
  const env = { BOSS_JOB_HOME:mkdtempSync(join(tmpdir(),'boss-edited-terms-')), DEEPSEEK_API_KEY:'mock' };
  const search = ['agent实习'];
  let calls = 0;
  const server = await startWeb({port:0,env,handlers:{},taskOptions:{getIdentity:async()=> 'test'},
    extractKeywords:async words => {
      assert.deepEqual(words,search);
      calls++;
      return {directions:['agent工程师','智能体开发工程师'],jobTypes:['实习']};
    }});
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));rmSync(env.BOSS_JOB_HOME,{recursive:true,force:true});});
  const origin = 'http://127.0.0.1:'+server.address().port;
  const post = async (route,data) => {
    const res = await fetch(origin+'/api/tasks/'+route,{ method:'POST',
      headers:{origin,'content-type':'application/json','x-boss-local':'1'},body:JSON.stringify(data) });
    assert.equal(res.status,200);
    return res.json();
  };
  const result = await post('extract',{source:'ai',keywords:search,confirmRemote:true});
  assert.deepEqual(result.directions,['agent','智能体']);
  assert.deepEqual(result.modelDirections,['agent工程师','智能体开发工程师']);
  const draft = createDirectionDraft(search,result.directions,false,result.modelDirections);
  draft.remove(1);
  draft.add(['智能代理']);
  const {config,total} = await post('preview',{name:'方向编辑',mode:'platform',keywordSource:'ai',
    prefs:{cities:['全国'],keywords:search,directions:draft.directions,jobTypes:result.jobTypes}});
  assert.equal(total,1);
  assert.equal(calls,1);
  assert.deepEqual(config.prefs.keywords,search);
  assert.deepEqual(config.prefs.directions,['agent','智能代理']);
  assert.deepEqual(config.prefs.jobTypes,['实习']);
  const checkTitle = title => filterCard({title,tags:[],city:'杭州'},config,{city:'全国'});
  assert.equal(checkTitle('智能代理研发实习生'),'');
  assert.match(checkTitle('智能体研发实习生'),/岗位方向/);
  assert.equal(checkTitle('智能代理开发工程师'),'');
  assert.equal(filterCard({title:'智能代理开发工程师',tags:[],city:'杭州'},
    {...config,prefs:{...config.prefs,jobTypeMode:'strict'}},{city:'全国'}),'招聘类型未标明');
  assert.equal((await post('list',{})).items.length,0);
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

test('模型招聘类型只接受明确别称，去重且不让模型改掉原词指定的类型',()=>{
  const extract=(jobTypes,search=['设计'])=>keywordSuggestions({directions:['设计'],jobTypes},search).jobTypes;
  assert.deepEqual(extract([' 实习生 ','实习岗位','校园招聘','应届毕业生','秋季招聘','春季招聘','社会招聘']),
    ['实习','校招','秋招','春招','社招']);
  assert.deepEqual(extract('实习岗'),['实习']);
  assert.deepEqual(extract(['社招'],['设计实习']),['实习']);
  assert.deepEqual(extract([]),[]);
  for (const invalid of [['非实习'],['实习或社招'],['实习','试用'],[1],null,{}]) {
    assert.throws(()=>extract(invalid),/招聘类型/);
  }
});

test('AI 只向模型发送搜索词，禁止联系方式和无效模型结果', async t => {
  const BOSS_JOB_HOME = mkdtempSync(join(tmpdir(),'boss-keyword-api-'));
  t.after(() => rmSync(BOSS_JOB_HOME,{ recursive:true, force:true }));
  const env = { BOSS_JOB_HOME,DEEPSEEK_API_KEY:'mock',BOSS_JOB_DEEPSEEK_MODEL:'model-test' };
  let calls=0;
  const provider = async (url,opts) => {
    calls++;
    const payload=JSON.parse(opts.body);
    assert.equal(payload.model,'model-test');
    assert.match(payload.messages[0].content,/最短且含义完整/);
    assert.match(payload.messages[0].content,/不要擅自添加工程师/);
    assert.doesNotMatch(payload.messages[0].content,/agent|智能体/i);
    assert.equal(url,'https://api.deepseek.com/chat/completions');
    assert.deepEqual(JSON.parse(payload.messages[1].content),{keywords:terms});
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(expected)}}]})};
  };
  assert.deepEqual(await generateTaskKeywords(terms,env,provider),expected);
  for (const query of ['投递 13800000000','简历 user@example.com','联系 https://example.com','微信号：abcd1234']) {
    await assert.rejects(generateTaskKeywords([query],env,provider),/联系方式/);
  }
  await assert.rejects(generateTaskKeywords(terms,{ BOSS_JOB_HOME },provider),/未配置/);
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
    if(calls.length===5)return {directions:['外卖员'],jobTypes:['招聘类型']};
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
  assert.equal((await post({...args,jobTypes:['乱填']})).status,400);
  const manual=await (await post({...args,jobTypes:['实习']})).json();
  assert.deepEqual(manual.jobTypes,['实习']);
  assert.equal(calls.length,5);
  assert.deepEqual(calls.at(-1),terms);
  assert.deepEqual(readdirSync(env.BOSS_JOB_HOME),['logs']);
  const {records} = readDiagnostics(env);
  assert.ok(records.some(e=>e.stage==='ai.keywords' && e.error==='secret-external-failure'));
  assert.doesNotMatch(JSON.stringify(records),/私密简历|私密 JD|Bearer mock/);
});
