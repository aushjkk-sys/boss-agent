import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskProgress } from '../src/web/tasks.js';
import { startWeb } from '../src/web/server.mjs';

test('进度只计算确认沟通，待核实和搜完全部组都不会虚报达标', () => {
  const task = { config:{ limit:1 }, total:1, completed:0, counts:{ attempted:1, sent:1 } };
  assert.deepEqual(taskProgress(task),{ value:1,max:1,text:'已确认沟通 1 / 1 个',detail:'已尝试 1 次 · 第 1 / 1 组' });
  assert.equal(taskProgress({...task,counts:{attempted:1,sent:0,pending:1}}).value,0);
  assert.equal(taskProgress({...task,config:{limit:150,onePerCompany:true}}).text,'已确认沟通 1 / 150 家');
  const exhausted = { ...task,config:{ limit:10 },completed:1 };
  assert.deepEqual(taskProgress(exhausted),{ value:1,max:10,text:'已确认沟通 1 / 10 个',detail:'已尝试 1 次 · 第 1 / 1 组' });
  assert.equal(taskProgress({ ...task,config:{ limit:null },total:4,completed:2 }).text,'已完成 2 / 4 组');
});

test('管理台提供任务中心表单、导航和所需的本地资源', async t => {
  const server = await startWeb({ port:0, handlers:{} });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const html = await (await fetch(base)).text();
  assert.match(html,/id="taskForm"/);
  assert.match(html,/data-view="tasks"/);
  assert.doesNotMatch(html,/taskOnePerCompany/);
  assert.match(html,/id="followOnePerCompany"/);
  for (const id of ['taskKeywordSource','taskExtract','taskDirections','taskPresets','taskAi','taskMode',
    'taskDirectionEditor','taskDirectionTags','taskDirectionMissing','taskDirectionInput','taskDirectionAdd','taskDirectionReset',
    'taskModelWords','taskModelDirections','taskExpand','taskSearchTags','taskSearchAdd','taskSearchClearAI','taskSearchStatus']) {
    assert.equal(html.split('id="'+id+'"').length,2);
  }
  for (const file of ['tasks.js','tasks.css','task-keywords.js']) assert.equal((await fetch(base+'/'+file)).status,200);
});
