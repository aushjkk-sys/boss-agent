import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickContacts } from '../src/web/followups.js';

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
