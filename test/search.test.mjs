import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApiUrl, buildSearchUrl, mapApiJob, parseCards, searchJobs, CARD_EXPR } from '../src/core/search.mjs';
import { PAGE_RISK_EXPR } from '../src/core/safety.mjs';

test('buildApiUrl 带 scene=1 与分页参数', () => {
  const u = new URL(buildApiUrl({ query: '示例关键词', city: '101210100', page: 2 }));
  assert.equal(u.pathname, '/wapi/zpgeek/search/joblist.json');
  assert.equal(u.searchParams.get('query'), '示例关键词');
  assert.equal(u.searchParams.get('city'), '101210100');
  assert.equal(u.searchParams.get('page'), '2');
  assert.equal(u.searchParams.get('scene'), '1');
});

test('mapApiJob 映射明文薪资、securityId/lid/bossId 与公司/区域/标签', () => {
  const job = mapApiJob({
    encryptJobId: 'abc123',
    encryptBossId: 'boss999',
    securityId: 'sec_token_xyz',
    lid: 'lid_12345',
    jobName: '示例岗位',
    salaryDesc: '8-10K',
    cityName: '示例市',
    areaDistrict: '示例区',
    businessDistrict: '示例商圈',
    brandName: '某公司',
    jobLabels: ['1-3年'],
    skills: ['示例标签'],
    bossName: '李女士',
    bossOnline: true,
    jobValidStatus: 1,
  });
  assert.equal(job.id, 'abc123');
  assert.equal(job.bossId, 'boss999');
  assert.equal(job.securityId, 'sec_token_xyz');
  assert.equal(job.lid, 'lid_12345');
  assert.equal(job.url, 'https://www.zhipin.com/job_detail/abc123.html');
  assert.equal(job.salaryRaw, '8-10K');
  assert.equal(job.salaryReliable, true);
  assert.equal(job.area, '示例市·示例区·示例商圈');
  assert.deepEqual(job.tags, ['1-3年', '示例标签']);
  assert.equal(job.bossOnline, true);
});

test('mapApiJob 跳过没有 encryptJobId 的条目', () => {
  assert.equal(mapApiJob({ jobName: 'x' }), null);
});

test('buildSearchUrl 编码关键词', () => {
  const u = new URL(buildSearchUrl({ query: '示例关键词', city: '101210100' }));
  assert.equal(u.searchParams.get('query'), '示例关键词');
  assert.equal(u.searchParams.get('city'), '101210100');
});

test('parseCards 归一化 href/绝对 url/id', () => {
  const { jobs, warnings } = parseCards([
    {
      href: '/job_detail/adcbcfa9cc9675620n162Nq0EFNS.html',
      title: '示例岗位组长',
      salaryRaw: '15-30K',
      area: '示例市·示例区',
      tags: ['1-3年', '本科'],
      company: '示例公司',
    },
  ]);
  assert.equal(jobs[0].id, 'adcbcfa9cc9675620n162Nq0EFNS');
  assert.equal(jobs[0].url, 'https://www.zhipin.com/job_detail/adcbcfa9cc9675620n162Nq0EFNS.html');
  assert.equal(jobs[0].salaryReliable, true);
  assert.equal(warnings.length, 0);
});

test('parseCards 标记 PUA 乱码薪资不可靠', () => {
  const { jobs } = parseCards([{ href: '/job_detail/x.html', title: 'A', salaryRaw: '\uE032\uE033-\uE034K' }]);
  assert.equal(jobs[0].salaryReliable, false);
});

test('parseCards 缺 href 时告警并跳过', () => {
  const { jobs, warnings } = parseCards([{ title: '无链接' }]);
  assert.equal(jobs.length, 0);
  assert.match(warnings[0], /缺少 job_detail 链接/);
});

test('缺少 city 时明确报错（不再默认城市）', () => {
  assert.throws(() => buildApiUrl({ query: 'x' }), /city is required/);
  assert.throws(() => buildSearchUrl({ query: 'x' }), /city is required/);
});

function searchFixture({ response, state, guest = false, navigation = {} }) {
  const calls = { pages:0, api:0, dom:0 };
  const cdp = { async send(method, { expression }) {
    if (method === 'Page.navigate') { calls.pages++; return navigation; }
    assert.equal(method, 'Runtime.evaluate');
    let value;
    if (expression === PAGE_RISK_EXPR) {
      value = { href:'https://www.zhipin.com/web/geek/jobs', body:'', ...state?.(calls) };
    } else if (expression === CARD_EXPR) {
      calls.dom++;
      value = [{ href:'/job_detail/dom.html', title:'实习开发' }];
    } else if (expression.includes('header-login-btn')) value = guest;
    else if (expression.includes('joblist.json')) {
      calls.api++;
      if (response instanceof Error) throw response;
      value = response;
    } else if (expression.includes('querySelectorAll')) value = 1;
    else throw new Error('未预期的页面操作');
    return { result:{value} };
  } };
  return { calls, run:()=>searchJobs({ cdp, query:'Java', city:'101210100', pages:2, delay:async()=>{} }) };
}

test('普通搜索遇到平台警告立即停止，无论是否携带岗位，都不再读卡片或翻页', async () => {
  for (const [response, reason] of [
    [{code:37}, /安全验证/], [{code:'37',list:[{}]}, /安全验证/],
    [{code:0,message:'今日沟通人数已达上限',list:[{encryptJobId:'job'}]}, /上限/],
    [{code:1,message:'请先登录'}, /登录/], [new Error('请求过于频繁'), /频繁/],
  ]) {
    const f = searchFixture({ response });
    await assert.rejects(f.run(),reason);
    assert.deepEqual(f.calls,{pages:1,api:1,dom:0});
  }
});

test('普通搜索在导航失败、未登录、查询中出现验证或跳转时停止', async () => {
  for (const [options, reason, api, dom] of [
    [{navigation:{errorText:'offline'}},/加载失败/,0,0],
    [{guest:true},/登录/,0,0],
    [{state:()=>({href:'https://www.zhipin.com/web/geek/chat'})},/跳转/,0,0],
    [{state:c=>c.api?{body:'请完成验证'}:{}},/验证/,1,0],
    [{state:c=>c.dom?{body:'操作过于频繁'}:{}},/频繁/,1,1],
  ]) {
    const f=searchFixture({response:{code:-1},...options});
    await assert.rejects(f.run(),reason);
    assert.deepEqual(f.calls,{pages:1,api,dom});
  }
});

test('正常搜索和普通网络错误保留原有的两页读取与去重行为', async () => {
  for (const response of [{code:0,list:[{encryptJobId:'api'}]},new Error('offline'),{code:-1}]) {
    const f=searchFixture({response});
    const result=await f.run();
    const api=response.code===0;
    assert.deepEqual(result.jobs.map(j=>j.id),[api?'api':'dom']);
    assert.deepEqual(f.calls,{pages:2,api:2,dom:api?0:2});
  }
});
