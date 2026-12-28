import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickContacts, roundLabel, suggestedPlan, messageEstimate } from '../src/web/followups.js';
import { matchesRound, planFor, roundGroup } from '../src/core/followup-plan.mjs';

test('独立方案与通用文案分离，混选按实际发送方式计算条数，纯图片不触发 AI',()=>{
  const settings = {mode:'fixed',templates:['通用'],waitHours:24};
  const first = suggestedPlan('1',settings);
  first.templates[0] = '首次';
  assert.equal(settings.templates[0],'通用');
  assert.deepEqual(['1','2','3','4+'].map(key=>suggestedPlan(key,settings).waitHours),[24,48,72,96]);
  settings.roundPlans = {'2':{...suggestedPlan('2',settings),mode:'sequence',templates:['甲','乙','丙']},
    '4+':{...suggestedPlan('4+',settings),mode:'ai'}};
  const items = [1,2,3,7].map(nextRound=>({nextRound}));
  assert.deepEqual(items.map(e=>planFor(settings,e).waitHours),[24,48,24,96]);
  assert.deepEqual(messageEstimate(settings,items.slice(0,2),''),{total:4,ai:false});
  assert.deepEqual(messageEstimate(settings,items,'append'),{total:10,ai:true});
  assert.deepEqual(messageEstimate(settings,items,'only'),{total:4,ai:false});
});

test('跟进标签表示本次轮次，四轮以上显示确切数字，不确定的记录全部归入核实区',()=>{
  const items = [1,2,3,4,12].map(nextRound=>({nextRound,roundState:'ready'}))
    .concat(['partial','pending','unknown'].map(roundState=>({roundState,nextRound:null})));
  assert.deepEqual(items.map(roundGroup),['1','2','3','4+','4+','review','review','review']);
  assert.deepEqual(items.map(roundLabel),['第一轮','第二轮','第三轮','第 4 轮','第 12 轮','部分发送','回执待核实','轮次未知']);
  assert.ok(items.every(e=>matchesRound(e)));
  assert.deepEqual(items.filter(e=>matchesRound(e,'2')),items.slice(1,2));
  assert.deepEqual(items.filter(e=>matchesRound(e,'4+')),items.slice(3,5));
});

const rows = ['甲','甲','乙','丙','乙',''].map((companyKey,key) => ({key,companyKey}));
const keys = rows => rows.map(e => e.key);

test('整份名单按公司去重，全选保留手动改选的人，缺失公司时不猜测', () => {
  assert.deepEqual(keys(pickContacts(rows)),[0,1,2,3,4,5]);
  assert.deepEqual(keys(pickContacts(rows,{onePerCompany:true})),[0,2,3]);
  assert.deepEqual(keys(pickContacts(rows,{onePerCompany:true,preferred:new Set([1,4])})),[1,4,3]);
});

test('先按当前列表顺序去重再取前 N 位，人数不足不补其他对象，支持跨页千人', () => {
  assert.deepEqual(keys(pickContacts(rows,{limit:2})),[0,1]);
  assert.deepEqual(keys(pickContacts(rows,{limit:2,onePerCompany:true})),[0,2]);
  assert.deepEqual(keys(pickContacts(rows,{limit:100,onePerCompany:true})),[0,2,3]);
  for (const limit of [0,-1,NaN,1.5,null,'30',Number.MAX_SAFE_INTEGER+1]) {
    assert.deepEqual(pickContacts(rows,{limit}),[]);
  }
  const long = Array.from({length:2000}, (_,i) => ({ key:i,companyKey:String(Math.floor(i/2)),sourcePage:1+Math.floor(i/100) }));
  const picked = pickContacts(long,{limit:1000,onePerCompany:true});
  assert.equal(picked.length,1000);
  assert.equal(picked.at(-1).sourcePage,20);
  assert.deepEqual(keys(pickContacts(long.slice(95),{limit:30})),Array.from({length:30},(_,i)=>95+i));
});
