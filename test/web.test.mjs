import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyFilters } from '../src/core/filter.mjs';

test('岗位起薪按原规则比较，薪资区间交集包含端点，面议不淘汰', () => {
  const jobs = ['8-12K','12-20K','18-22K','20-30K','面议','500-600元/天','70-80元/时'].map(salary => ({ salary }));
  const filter = mode => applyFilters(jobs, { salary:{ floor:12000, ceiling:18000, mode } }).kept.map(j => j.salary);
  assert.deepEqual(filter('floor'),['12-20K','面议','70-80元/时']);
  assert.deepEqual(filter('overlap'),['8-12K','12-20K','18-22K','面议','500-600元/天','70-80元/时']);
});
