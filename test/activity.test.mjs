import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { activityReason } from '../src/core/filter.mjs';
import { loadPrefs } from '../src/core/prefs.mjs';
import { filterCard } from '../src/web/task-rules.mjs';
import { persistPrefs, validatePrefs } from '../src/web/workspace.mjs';
import { readApplicationDetail } from '../src/web/applications.mjs';
import { DETAIL_EXPR } from '../src/core/detail.mjs';

test('仅在线、今日和按天数区分，缺失徽标先等详情，未指定时不限制', () => {
  for (const [activeText,online,today,three] of [
    ['在线',true,true,true],['刚刚活跃',false,true,true],['今日活跃',false,true,true],
    ['昨日活跃',false,false,true],['3日内活跃',false,false,true],['本周活跃',false,false,false],
    ['不在线',false,false,false],['',false,false,false],
  ]) {
    const item = {activeText};
    assert.equal(!activityReason(item,{activeStatus:'online'},true),online);
    assert.equal(!activityReason(item,{activeStatus:'today'},true),today);
    assert.equal(!activityReason(item,{activeDays:3},true),three);
    assert.equal(activityReason(item,{},true),'');
  }
  assert.equal(activityReason({bossOnline:true},{activeStatus:'online'}),'');
  const prefs = validatePrefs({cities:['全国'],directions:['Java'],activeStatus:'today'});
  for (const ai of [true,false]) {
    const card = {city:'杭州',title:'Java 开发',tags:[]}, group = {city:'全国'};
    assert.equal(filterCard(card,{prefs,ai},group),'');
    assert.match(filterCard({...card,activeText:'昨日活跃'},{prefs,ai},group),/活跃度不足/);
  }
});

test('投递时以详情核对活跃状态，卡片有旧在线标识也不放行',async () => {
  const card = {id:'a',city:'杭州',title:'Java 开发',bossName:'示例',company:'测试公司',activeText:'在线'};
  const url = 'https://www.zhipin.com/job_detail/a.html';
  for (const [activeText,ok] of [['刚刚活跃',false],['在线',true],['',false]]) {
    let reason;
    const result = await readApplicationDetail(null,card,{activeStatus:'online'},async (_,expr) =>
      expr === DETAIL_EXPR ? {...card,activeText,url,jd:'开发'} : {href:url,body:''}, msg => {reason = msg;});
    assert.equal(!!result,ok);
    if (!ok) assert.match(reason,/活跃|在线/);
  }
});

test('活跃条件能保存、切换和清空，拒绝冲突或未知选项',t => {
  const env = {BOSS_JOB_HOME:mkdtempSync(join(tmpdir(),'boss-activity-'))};
  t.after(()=>rmSync(env.BOSS_JOB_HOME,{recursive:true,force:true}));
  persistPrefs({activeStatus:'today'},env);
  assert.equal(loadPrefs(env).activeStatus,'today');
  persistPrefs({activeStatus:'',activeDays:5},env);
  assert.equal(loadPrefs(env).activeDays,5);
  persistPrefs({activeStatus:'',activeDays:null},env);
  assert.equal(loadPrefs(env).activeStatus,'');
  assert.throws(()=>validatePrefs({activeStatus:'all'}),/无效/);
  assert.throws(()=>validatePrefs({activeStatus:'today',activeDays:7}),/一种/);
});
