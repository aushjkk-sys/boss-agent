import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { disablePlatformGreeting } from '../src/core/greeting-guard.mjs';
import { writeRuntime } from '../src/core/runtime.mjs';
import { wirePlatformAction } from '../src/web/platform-greeting.js';

// Execute the actual browser expressions. A second tab only sees the state
// that the simulated platform saved, never the previous tab's local UI.
function fixture(t, options = {}) {
  const home = mkdtempSync(join(tmpdir(), 'boss-switch-'));
  t.after(() => rmSync(home, {recursive:true,force:true}));
  const env = {BOSS_JOB_HOME:home};
  writeRuntime({port:47351},env);
  const state = {on:options.on ?? true,opens:0,clicks:0,checks:0,identity:'first'};
  const identity = async () => state.identity;
  const withPage = async (port,run) => {
    assert.equal(port,47351);
    state.opens++;
    let on = state.on;
    const visible = {offsetWidth:48,offsetHeight:24};
    const nav = {...visible,innerText:'设置打招呼语',classList:{contains:()=>true}};
    const sw = {...visible,parentElement:{innerText:'启用招呼语'},
      classList:{contains:()=>on},querySelector:()=>({value:options.value ?? (on ? '1':'0')}),
      closest:()=>options.disabled ? sw : null,
      click() {
        state.clicks++;
        on = !on;
        if (!options.rollback) state.on = on;
        if (options.lost) throw Error('CDP timeout');
        if (options.afterSwitch) state.identity = 'other';
      }};
    const document = {readyState:'complete',body:{innerText:options.message || '启用招呼语'},
      querySelectorAll:s=>s === 'li.nav-list' ? [nav] : s.startsWith('.content') ?
        (options.duplicate ? [sw,sw] : [sw]) : options.overlay ? [visible] : []};
    const ctx = {location:new URL(options.url || 'https://www.zhipin.com/web/geek/notify-set'),
      document,getComputedStyle:()=>({visibility:'visible',pointerEvents:'auto'})};
    return run({async send(method,{expression}) {
      assert.equal(method,'Runtime.evaluate');
      return {result:{value:runInNewContext(expression,ctx)}};
    }});
  };
  const run = () => disablePlatformGreeting(env,{identity,withPage,wait:async()=>{},
    verifyScope(account) {
      assert.equal(account,'first');
      state.checks++;
      if (options.beforeSwitch) state.identity = 'other';
      if (options.expire && state.checks > 1) throw Error('预览过期');
    }});
  return {state,run};
}

test('一键关闭只点一次，通过独立设置页确认，已关闭时重复操作不反转', async t=>{
  const {state,run} = fixture(t);
  assert.deepEqual(await run(),{status:'off',changed:true});
  assert.deepEqual(state,{on:false,opens:2,clicks:1,identity:'first',checks:2});
  assert.deepEqual(await run(),{status:'off',changed:false});
  assert.equal(state.opens,3);
  assert.equal(state.clicks,1);
});

test('错误页面、弹窗、开关不一致、预览失效和账号切换均不点击', async t=>{
  for (const options of [{url:'https://www.zhipin.com/web/geek/chat'}, {url:'https://www.zhipin.com/web/user/'},
    {message:'安全验证'}, {duplicate:true}, {value:'0'}, {overlay:true}, {disabled:true},
    {beforeSwitch:true}, {expire:true}]) {
    const {state,run} = fixture(t,options);
    await assert.rejects(run(),/未操作|登录|安全验证|账号已切换|预览过期/);
    assert.equal(state.clicks,0,JSON.stringify(options));
  }
});

test('页面显示关闭但未保存、回执丢失或账号变化时不报成功、不重试', async t=>{
  for (const options of [{rollback:true},{lost:true},{afterSwitch:true}]) {
    const {state,run} = fixture(t,options);
    await assert.rejects(run(),/无法确认.*未重复点击/);
    assert.equal(state.clicks,1);
    if (options.rollback) assert.equal(state.opens,2);
  }
});

test('预览中连点只提交一次，核实时禁用启动，失败允许核对后再试', async ()=>{
  let click,resolve,calls = 0,errors = 0;
  const button = {textContent:'关闭',isConnected:true,addEventListener(_,fn) { click = fn; }};
  const control = {isConnected:true,disabled:false}, status = {dataset:{}};
  const root = {querySelector:s=>s === '[data-disable-greeting]' ? button : status};
  wirePlatformAction(root,{controls:[control],scope:{source:'tasks',token:'current'},onError:()=>errors++,
    api:(route,data)=>{
      assert.equal(route,'greetings/disable');
      assert.deepEqual(data,{source:'tasks',token:'current',confirm:true});
      calls++;
      return new Promise(r=>{resolve=r;});
    }});
  const first = click();
  await click();
  assert.equal(calls,1);
  assert.ok(control.disabled && button.disabled);
  resolve({status:'unknown'});
  await first;
  assert.equal(errors,1);
  assert.ok(!control.disabled && !button.disabled);
  const second = click();
  resolve({status:'off',changed:true});
  await second;
  assert.ok(!control.disabled && button.disabled);
  assert.equal(status.dataset.state,'off');
  assert.equal(calls,2);
});
