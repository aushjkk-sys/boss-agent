import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldCheck, wireUpdates } from '../src/web/updates.js';

const ready={current:'v1.3.0',mode:'auto',checkedAt:123,nextCheckInMs:222000,checkOnReturn:true};
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('普通检查跟随后端剩余时间，前台恢复可提前检查，手动和安装中不主动查询',()=>{
  assert.equal(shouldCheck(ready),false);
  assert.equal(shouldCheck(ready,{foreground:true}),true);
  assert.equal(shouldCheck({...ready,checkOnReturn:false},{foreground:true}),false);
  assert.equal(shouldCheck({...ready,nextCheckInMs:0}),true);
  assert.equal(shouldCheck({...ready,mode:'notify',nextCheckInMs:0}),true);
  assert.equal(shouldCheck({...ready,mode:'manual',nextCheckInMs:0},{foreground:true}),false);
  assert.equal(shouldCheck({...ready,mode:'manual'},{force:true}),true);
  for (const key of ['checking','installing','installed']) {
    assert.equal(shouldCheck({...ready,[key]:true},{force:true}),false);
  }
});

// Drive the real page lifecycle without waiting for minutes or touching Gitee.
function browser(t,api) {
  const fields=new Map(), timers=new Map(), win=new EventTarget(), doc=new EventTarget();
  const get=id=>{
    if (!fields.has(id)) fields.set(id,{dataset:{}});
    return fields.get(id);
  };
  Object.assign(doc,{hidden:false,getElementById:get,querySelector:()=>null,querySelectorAll:()=>[]});
  for (const [key,value] of [['window',win],['document',doc]]) {
    const old=globalThis[key];
    globalThis[key]=value;
    t.after(()=>{ if (old===undefined) delete globalThis[key]; else globalThis[key]=old; });
  }
  let id=0;
  t.mock.method(globalThis,'setTimeout',(fn,delay)=>{timers.set(++id,{fn,delay});return id;});
  t.mock.method(globalThis,'clearTimeout',key=>timers.delete(key));
  const notices=[];
  get('versionBanner').getBoundingClientRect=()=>({bottom:-50});
  get('toast').hidden=true;
  wireUpdates({api,click:()=>{},toast:message=>notices.push(message)});
  return {
    get,notices,
    timers:()=>[...timers.values()].map(v=>v.delay),
    fire:()=>{assert.equal(timers.size,1);const [key,job]=timers.entries().next().value;timers.delete(key);job.fn();},
    visible:visible=>{doc.hidden=!visible;doc.dispatchEvent(new Event('visibilitychange'));},
    emit:type=>win.dispatchEvent(new Event(type)),
  };
}

test('管理台保持打开无需刷新，按照剩余时间发现新版，休眠恢复后仍只保留一个计时器',async t=>{
  let state={...ready,checkOnReturn:false};
  const calls=[];
  const page=browser(t,async (route,data)=>{
    calls.push(route);
    if (route==='updates/status') return {...state};
    assert.equal(route,'updates/check');
    assert.equal(data.force,false);
    state={...state,latest:'v1.3.1',available:true,nextCheckInMs:300000,checkOnReturn:false};
    return {...state};
  });
  await flush();
  assert.deepEqual(page.timers(),[222000]);
  assert.equal(page.get('versionBanner').hidden,true);
  state.nextCheckInMs=0;
  page.fire();
  await flush();
  assert.deepEqual(calls,['updates/status','updates/status','updates/check']);
  assert.equal(page.get('versionBanner').hidden,false);
  assert.equal(page.get('versionLabel').textContent,'新版 v1.3.1');
  assert.deepEqual(page.notices,['发现新版 v1.3.1，可在页面顶部查看更新。']);
  assert.match(page.get('versionMessage').textContent,/下次启动/);
  assert.deepEqual(page.timers(),[300000]);
  page.visible(false);
  page.emit('focus');
  page.emit('online');
  await flush();
  assert.deepEqual(page.timers(),[]);
  assert.equal(calls.length,3);
  state.checkOnReturn=true;
  page.visible(true);
  page.emit('focus');
  await flush();
  assert.deepEqual(calls.slice(3),['updates/status','updates/check']);
  assert.deepEqual(page.timers(),[300000]);
  page.emit('pagehide');
  assert.deepEqual(page.timers(),[]);
  state.nextCheckInMs=193000;
  page.emit('pageshow');
  await flush();
  assert.deepEqual(page.timers(),[193000]);
  state.mode='manual';
  page.emit('focus');
  await flush();
  assert.deepEqual(page.timers(),[]);
  assert.equal(calls.filter(v=>v==='updates/check').length,2);
  assert.equal(page.notices.length,1);
});

test('本地服务暂时断开后自动重试，恢复联网会及时读取状态',async t=>{
  let failed=true,count=0;
  const page=browser(t,async route=>{
    if (failed) throw new Error('offline');
    if (route==='updates/check') count++;
    return {...ready,checkOnReturn:!count,nextCheckInMs:count ? 300000 : 0};
  });
  await flush();
  assert.deepEqual(page.timers(),[60000]);
  page.fire();
  await flush();
  assert.deepEqual(page.timers(),[60000]);
  failed=false;
  page.emit('online');
  await flush();
  assert.equal(count,1);
  assert.deepEqual(page.timers(),[300000]);
});
