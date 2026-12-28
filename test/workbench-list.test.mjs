import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canFollow, stageName, stageText } from '../src/core/workbench-model.mjs';
import { filterRows, insights, workbenchCsv } from '../src/web/workbench-list.js';

const sample = [
  {stage:'r2',title:'Java 开发',company:'星月',manual:true,channel:'行业推荐',appliedOn:'2026-12-12',jobType:'社招',
    nextAt:'2026-12-30T11:30',note:'项目架构',events:[{stage:'r1'},{stage:'r2'}]},
  {stage:'failed',title:'Java 开发',company:'星月',channel:'BOSS 直聘',manual:false,appliedOn:'2026-12-12',
    failedAt:'r2',reason:'经验不足',events:[]},
  {stage:'offer',company:'星海',title:'开发',manual:true,channel:'内推',appliedOn:'2026-12-16',nextAction:'确认薪资',
    events:[{stage:'r3'},{stage:'offer'}]},
  {stage:'applied',company:'星海',channel:'BOSS 直聘',appliedOn:'2026-12-18',manual:false,nextAt:'2026-12-28T10:15',events:[]},
  {stage:'pending',channel:'BOSS 直聘',manual:false,events:[]},
  {stage:'ignored',channel:'BOSS 直聘',manual:false,events:[]},
  {stage:'offer',manual:true,archived:true,events:[]},
];
test('工作台跨渠道联合筛选、安排排序、归档隔离和手动投递类型',()=>{
  assert.deepEqual(filterRows(sample,{query:'星月 java 架构',origin:'manual',jobType:'社招',
    channel:'行业推荐',from:'2026-12-12',until:'2026-12-12',stage:'r2'}),[sample[0]]);
  assert.deepEqual(filterRows(sample,{query:'二面 经验不足',origin:'boss'}),[sample[1]]);
  assert.deepEqual(filterRows(sample,{scope:'next',sort:'next'}),[sample[3],sample[0],sample[2]]);
  assert.deepEqual(filterRows(sample,{scope:'archived'}),[sample[6]]);
  assert.deepEqual(filterRows(sample,{stage:'done'}),[sample[1]]);
  assert.equal(filterRows(sample,{stage:'active'}).length,3);
  assert.deepEqual(filterRows(sample,{scope:'offers'}),[sample[2]]);
  assert.equal(filterRows(sample,{from:'2026-12-17',until:'2026-12-01'}).length,0);
});
test('投递分析按记录去重，不从 Offer 猜测面试轮数、排除未核实和已忽略',()=>{
  const result=insights(filterRows(sample,{}));
  assert.deepEqual(result,{total:4,interviews:3,offers:1,channels:[['BOSS 直聘',2],['行业推荐',1],['内推',1]],
    reasons:[['经验不足',1]],failedStages:[['二面',1]]});
  assert.equal(insights([sample[6]]).interviews,0);
  assert.equal(insights([sample[6]]).offers,1);
  assert.equal(stageText(sample[1]),'二面未通过');
  assert.equal(stageName('r12'),'第 12 面');
  assert.equal(stageName('constructor'),'');
  for (const stage of ['exam','r1','r8','hr','waiting','offer','joined','closed','withdrawn','failed','pending','ignored']) {
    assert.equal(canFollow({stage}),false);
  }
  assert.equal(canFollow({stage:'applied'}),true);
  assert.equal(canFollow({stage:'applied',archived:true}),false);
});
test('工作台导出保留自己的原链接和复盘，正确处理换行、引号和电子表格公式',()=>{
  const csv=workbenchCsv([{...sample[0],company:'=1+2',note:'总结"一句"\n第二行',url:'https://example.org?a=1&b=2'}]);
  assert.ok(csv.startsWith('\ufeff'));
  assert.ok(csv.includes('"\u0027=1+2"'));
  assert.ok(csv.includes('"总结""一句""\n第二行"'));
  assert.ok(csv.includes('https://example.org?a=1&b=2'));
  assert.ok(csv.includes('"行业推荐","手动添加","社招"'));
  assert.doesNotMatch(csv,/zhipin/);
});
