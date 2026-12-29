import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CDP, ensurePage, evalJs } from '../src/core/cdp.mjs';

test('缺少 WebSocket 时说明运行环境问题，不让用户重复扫码',async()=>{
  await assert.rejects(new CDP(null).open('ws://127.0.0.1:1'),/Node\.js.*WebSocket.*一键安装/);
});

test('后台检查登录只查找现有 BOSS 标签，不创建页面或接管其他站点',async()=>{
  const calls=[], targets=[{type:'page',url:'https://www.zhipin.com.example.org/'}];
  const options={create:false,fetchImpl:async url=>{
    calls.push(url);
    return {ok:true,json:async()=>targets};
  }};
  assert.equal(await ensurePage(9999,options),null);
  targets.push({type:'page',id:'login',url:'https://www.zhipin.com/web/user/',webSocketDebuggerUrl:'ws://test/login'});
  assert.deepEqual(await ensurePage(9999,options),{id:'login',wsUrl:'ws://test/login'});
  assert.deepEqual(calls,Array(2).fill('http://127.0.0.1:9999/json/list'));
});

test('前台切到别的标签页仍连接原任务页，关闭或跳转后不新建、不接管其他标签页',async()=>{
  const page=(id,url)=>({type:'page',id,url,webSocketDebuggerUrl:'ws://test/'+id});
  const home='https://www.zhipin.com';
  const other=page('other',home+'/web/geek/chat');
  const calls=[];
  const read=(targets,pageId)=>ensurePage(9999,{pageId,fetchImpl:async url=>{
    calls.push(url);
    return {ok:true,json:async()=>targets};
  }});
  assert.equal((await read([page('fake','https://example.org/?go='+home),other])).id,'other');
  for (const path of ['/web/geek/jobs?query=java','/job_detail/id.html','/web/geek/chat?ka=test']) {
    assert.deepEqual(await read([other,page('task',home+path)],'task'),{id:'task',wsUrl:'ws://test/task'});
  }
  await assert.rejects(read([other],'task'),/标签页/);
  for (const url of ['chrome://newtab/','https://www.zhipin.com.example.org/web/geek/chat',home+'/web/geek/resume']) {
    await assert.rejects(read([other,page('task',url)],'task'),/标签页/);
  }
  await assert.rejects(read([other,page('task',home+'/web/user/')],'task'),/登录/);
  await assert.rejects(read([other,page('task',home+'/web/user/security-check')],'task'),/安全验证/);
  assert.ok(calls.every(url=>url.endsWith('/json/list')));
});

class FakeWS {
  static last;
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.readyState = 0;
    FakeWS.last = this;
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(raw) {
    this.sent.push(JSON.parse(raw));
  }
  close() {
    this.readyState = 3;
  }
}

test('send 以 id 匹配响应', async () => {
  const cdp = new CDP(FakeWS);
  await cdp.open('ws://x');
  const p = cdp.send('Runtime.evaluate', { expression: '1' });
  const msg = FakeWS.last.sent[0];
  assert.equal(msg.method, 'Runtime.evaluate');
  FakeWS.last.onmessage({ data: JSON.stringify({ id: msg.id, result: { value: 1 } }) });
  assert.deepEqual(await p, { value: 1 });
});

test('超时 reject CDP timeout', async () => {
  const cdp = new CDP(FakeWS);
  await cdp.open('ws://x');
  await assert.rejects(cdp.send('X', {}, { timeoutMs: 30 }), /CDP timeout: X/);
});

test('event 分发', async () => {
  const cdp = new CDP(FakeWS);
  await cdp.open('ws://x');
  let got = null;
  cdp.on('Page.loadEventFired', (p) => {
    got = p;
  });
  FakeWS.last.onmessage({ data: JSON.stringify({ method: 'Page.loadEventFired', params: { t: 1 } }) });
  assert.deepEqual(got, { t: 1 });
});

test('evalJs 遇 exceptionDetails 抛错', async () => {
  const cdp = new CDP(FakeWS);
  await cdp.open('ws://x');
  const p = evalJs(cdp, 'boom()');
  const msg = FakeWS.last.sent[0];
  FakeWS.last.onmessage({
    data: JSON.stringify({ id: msg.id, result: { exceptionDetails: { text: 'ReferenceError' } } }),
  });
  await assert.rejects(p, /ReferenceError/);
});
