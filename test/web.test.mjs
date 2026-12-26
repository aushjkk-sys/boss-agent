import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { once } from 'node:events';
import { startWeb } from '../src/web/server.mjs';
import { main } from '../src/cli.mjs';
import { applyFilters } from '../src/core/filter.mjs';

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

test('管理台仅监听回环地址，静态资源白名单，不暴露通用投递或发信接口', async t => {
  const { api, url, server, home } = await setup(t);
  assert.equal(server.address().address, '127.0.0.1');
  for (const path of ['/','/app.js','/style.css','/mark.svg','/icons.js']) {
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
  assert.equal(existsSync(join(home,'resume.md')), false);
  await assert.rejects(main(['web','--port','65536']), /端口/);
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
