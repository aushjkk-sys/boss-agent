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
