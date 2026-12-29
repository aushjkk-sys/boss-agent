import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialDashboard, shouldCheck, wireUpdates } from '../src/web/updates.js';
import { progressView } from '../src/web/update-progress.js';

const ready={current:'v1.3.0',mode:'auto',checkedAt:123,nextCheckInMs:222000,checkOnReturn:true};
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('进度只按已完成的步骤和真实接收比例前进，不根据时间猜下载量，也不提前报成功',()=>{
  const snapshot={stage:'download',startedAt:1000};
  const waiting=progressView(snapshot,91000);
  assert.equal(waiting.value,40);
  assert.equal(waiting.elapsed,'已用 90 秒');
  assert.doesNotMatch(waiting.title,/%/);
  assert.equal(progressView({...snapshot,downloadPercent:100}).value,60);
  assert.equal(progressView({...snapshot,downloadPercent:101}).value,40);
  const failed=progressView({...snapshot,failed:true,elapsedMs:5600},100000);
  assert.equal(failed.elapsed,'已用 5 秒');
  assert.match(failed.title,/下载更新未完成/);
  assert.equal(progressView({stage:'restart'}).value,80);
  assert.equal(progressView({stage:'done'}).value,100);
  assert.equal(progressView({stage:'unknown'}),undefined);
});

test('启动更新期间刷新只读状态，断线不重复安装，收到新版响应才加载页面',async t=>{
  const original=globalThis.location;
  let reloads=0;
  globalThis.location={reload:()=>reloads++};
  t.after(()=>{ if (original) globalThis.location=original; else delete globalThis.location; });
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn));
  const states=[{startupUpdate:{...ready,checking:true,progress:{stage:'check'}}},
    {...ready,installing:true,progress:{stage:'download'}},
    {...ready,installed:'v1.4.0',progress:{stage:'restart'}},null,{current:'v1.4.0'}];
  const rendered=[];
  await initialDashboard(async route=>{
    assert.equal(route,states.length===5 ? 'state' : 'updates/status');
    const state=states.shift();
    if (!state) throw Object.assign(new Error('连接切换'),{code:'offline'});
    return state;
  },value=>rendered.push(value.progress.stage));
  assert.deepEqual(rendered,['check','download','restart','restart']);
  assert.equal(reloads,1);
});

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
  const fields=new Map(), timers=new Map(), handlers=new Map(), win=new EventTarget(), doc=new EventTarget();
  const signals=[];
  let channel;
  win.BroadcastChannel=class {
    constructor(name) { assert.equal(name,'boss-agent.updates');channel=this; }
    postMessage(message) { signals.push(message); }
    close() { channel=undefined; }
  };
  const get=id=>{
    if (!fields.has(id)) fields.set(id,{dataset:{},setAttribute(){},replaceChildren(){},
      querySelector:selector=>get(id+' '+selector),querySelectorAll:()=>[]});
    return fields.get(id);
  };
  Object.assign(doc,{hidden:false,getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],
    createElement:()=>({}),createDocumentFragment:()=>({append(){}})});
  let reloads=0;
  for (const [key,value] of [['window',win],['document',doc],['location',{reload:()=>{reloads++;}}]]) {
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
  wireUpdates({api,click:(name,action)=>handlers.set(name,action),listen:()=>{},modal:()=>{get('dialog').open=true;},
    openTrace:trace=>notices.push(trace),toast:message=>notices.push(message)});
  return {
    get,notices,signals,click:name=>handlers.get(name)(),
    signal:()=>channel?.onmessage({data:'refresh'}),
    edited:()=>doc.dispatchEvent(new Event('input')),
    reloads:()=>reloads,
    timers:()=>[...timers.values()].map(v=>v.delay),
    fire:()=>{assert.equal(timers.size,1);const [key,job]=timers.entries().next().value;timers.delete(key);job.fn();},
    visible:visible=>{doc.hidden=!visible;doc.dispatchEvent(new Event('visibilitychange'));},
    emit:type=>win.dispatchEvent(new Event(type)),
  };
}

test('安装未返回时网页显示接收进度，关闭后仍可查看，重连期间不重发安装并忽略过期回包',async t=>{
  let endInstall,late,installs=0;
  const state={...ready,mode:'manual',available:true,latest:'v1.4.0',token:'approved',managed:true};
  const downloading={...state,installing:true,token:'',progress:{stage:'download',startedAt:Date.now(),downloadPercent:40}};
  let read=()=>state;
  const page=browser(t,async route=>{
    if (route==='updates/status') return read();
    if (route==='updates/notes') throw new Error('不读取网络说明');
    assert.equal(route,'updates/install');
    installs++;
    return new Promise(resolve=>{endInstall=resolve;});
  });
  await flush();
  await page.click('versionButton');
  const install=page.click('releaseInstall');
  assert.equal(page.get('releaseInstall').disabled,true);
  page.get('dialog').open=false;
  read=()=>downloading;
  page.fire();await flush();
  assert.match(page.get('versionProgress strong').textContent,/已接收 40%/);
  assert.equal(page.get('versionProgress progress').value,48);
  await page.click('versionButton');
  assert.match(page.get('releaseProgress strong').textContent,/已接收 40%/);
  read=()=>new Promise(resolve=>{late=resolve;});
  page.fire();await flush();
  endInstall({...state,installed:state.latest,progress:{stage:'restart',startedAt:Date.now()}});
  await flush();
  late(downloading);await flush();
  assert.equal(page.get('releaseProgress progress').value,80);
  read=()=>{throw new Error('等待新版启动');};
  page.fire();await flush();
  assert.equal(page.get('releaseProgress progress').value,80);
  read=()=>({...ready,mode:'manual',current:state.latest,justUpdated:true});
  page.fire();await install;
  assert.equal(page.get('releaseProgress progress').value,100);
  assert.equal(page.get('releaseInstall').textContent,'刷新页面');
  assert.equal(installs,1);
  assert.deepEqual(page.timers(),[]);
});

test('更新失败显示本次日志入口，重新检查会清除错误和进度',async t=>{
  const readyToInstall={...ready,mode:'manual',latest:'v1.4.0',token:'token',available:true,managed:true};
  let state=readyToInstall;
  const page=browser(t,async route=>{
    if (route==='updates/status') return state;
    if (route==='updates/notes') throw new Error('无说明');
    if (route==='updates/check') return state=readyToInstall;
    assert.equal(route,'updates/install');
    state={...state,blocked:'请检查系统时间和证书',token:'',progress:{stage:'download',failed:true,trace:'this-trace',elapsedMs:3000}};
    throw Object.assign(new Error(state.blocked),{trace:'this-trace'});
  });
  await flush();
  await page.click('versionButton');
  await page.click('releaseInstall');
  assert.equal(page.get('releaseLog').hidden,false);
  assert.match(page.get('releaseStatusText').textContent,/证书.*检查更新/);
  page.click('releaseLog');
  assert.ok(page.notices.includes('this-trace'));
  await page.click('releaseCheck');
  assert.equal(page.get('releaseLog').hidden,true);
  assert.equal(page.get('releaseProgress').hidden,true);
  assert.equal(page.get('releaseInstall').disabled,false);
  assert.doesNotMatch(page.get('releaseStatusText').textContent,/证书/);
});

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

test('跨标签页只传刷新提示，页面关闭后停止接收，恢复时重新读取本机状态',async t=>{
  let state={...ready,mode:'notify',checkOnReturn:false}, requests=0;
  const page=browser(t,async route=>{
    assert.equal(route,'updates/status');
    requests++;
    return {...state};
  });
  await flush();
  page.edited();
  state={...state,mode:'idle',waitingForIdle:true,available:true,latest:'v1.4.0',blocked:'任务进行中'};
  page.signal();
  await flush();
  assert.deepEqual(page.timers(),[5000]);
  assert.deepEqual(page.signals,['refresh']);
  assert.match(page.get('versionMessage').textContent,/等待/);
  page.emit('pagehide');
  page.signal();
  await flush();
  assert.equal(requests,2);
  page.emit('pageshow');
  await flush();
  assert.equal(requests,3);
  assert.equal(page.reloads(),0);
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

for (const edited of [false,true]) {
  test('空闲升级完成后'+(edited?'留住当前标签页的编辑':'自动加载新页面一次')+'，前端不另发安装请求',async t=>{
    let state={...ready,mode:'idle',managed:true,available:true,latest:'v1.4.0',
      checkOnReturn:false,waitingForIdle:true,blocked:'任务运行中'};
    const page=browser(t,async route=>{
      assert.equal(route,'updates/status');
      return {...state};
    });
    await flush();
    assert.match(page.get('versionMessage').textContent,/等待/);
    assert.deepEqual(page.timers(),[5000]);
    if (edited) page.edited();
    state={...state,waitingForIdle:false,blocked:'',token:'verified'};
    page.fire();
    await flush();
    assert.deepEqual(page.timers(),[1500]);
    state={...state,current:'v1.4.0',available:false,token:'',justUpdated:true,notesPending:false};
    page.fire();
    await flush();
    assert.equal(page.reloads(),edited?0:1);
    if (edited) {
      assert.match(page.get('versionMessage').textContent,/保存当前编辑后刷新页面/);
      assert.equal(page.get('versionReview').textContent,'刷新页面');
    }
    page.emit('focus');
    await flush();
    assert.equal(page.reloads(),edited?0:1);
  });
}
