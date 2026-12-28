import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitForInboxReady } from '../src/core/followup-page.mjs';

const href = 'https://www.zhipin.com/web/geek/chat';
const ready = { href,readyState:'interactive' };

test('初次同步只等待页面，空白页、导航中的执行环境和加载中可恢复，已就绪无需等待',async () => {
  const states = [null,{href:'about:blank',readyState:'complete'},new Error('Execution context was destroyed.'),
    {href,readyState:'loading'},ready];
  let waited = 0;
  await waitForInboxReady(async () => {
    const state = states.shift();
    if (state instanceof Error) throw state;
    return state;
  },{wait:ms=>{ waited += ms; }, now:()=>waited});
  assert.equal(waited,1600);
  assert.equal(states.length,0);
  await waitForInboxReady(async()=>ready,{wait:()=>assert.fail('无需等待')});
});

test('登录、安全验证、平台上限、其他站点和连接错误立即停止，不重试',async () => {
  const cases = [
    [{href,body:'请先登录'},/登录/],
    [{href,readyState:'loading',live:[{text:'请完成验证'}]},/安全验证/],
    [{href,body:'今日沟通已达上限'},/上限/],
    [{href:'https://www.zhipin.com/web/user/'},/登录/],
    [{href:'https://www.zhipin.com.example.org/',readyState:'loading'},/页面已变化/],
    [{href:'chrome-error://chromewebdata/'},/检查网络/],
    [new Error('CDP socket closed'),/socket closed/],
  ];
  for (const [value,reason] of cases) {
    await assert.rejects(waitForInboxReady(async()=>{
      if (value instanceof Error) throw value;
      return value;
    },{wait:()=>assert.fail('不应重试')}),reason);
  }
});

test('页面等待有截止时间，取消时不再检查页面',async () => {
  let elapsed = 0, probes = 0;
  const wait = ms=>{ elapsed += ms; };
  await assert.rejects(waitForInboxReady(async()=>null,{wait,now:()=>elapsed}),/加载超时/);
  assert.equal(elapsed,60000);
  await assert.rejects(waitForInboxReady(async()=>{ probes++; return null; },
    {wait,cancelled:()=>probes>0}),/已取消/);
  assert.equal(probes,1);
});

test('冷启动二十多秒仍为空白页时显示进度，加载完成即继续',async () => {
  let elapsed = 0;
  const progress = [];
  await waitForInboxReady(async()=>elapsed < 24500 ? {href:'about:blank',readyState:'complete'} : ready,
    {wait:ms=>{elapsed+=ms;},now:()=>elapsed,onProgress:p=>progress.push(p)});
  assert.equal(elapsed,25000);
  assert.deepEqual(progress.at(-2),{waitingForPage:true,waitSeconds:24});
  assert.deepEqual(progress.at(-1),{waitingForPage:false});
});
