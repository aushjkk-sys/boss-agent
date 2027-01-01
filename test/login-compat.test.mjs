import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {inspectLogin,hasBossSession} from '../src/core/auth.mjs';
import {writeRuntime} from '../src/core/runtime.mjs';
import {readDiagnostics,readExceptionLog} from '../src/core/diagnostics.mjs';
import {startWeb} from '../src/web/server.mjs';
import {connectionHint} from '../src/web/feedback.js';

const cookie={name:'wt2',value:'local-test-only',domain:'.zhipin.com',expires:-1};
const tab=(id,path='/web/geek/jobs')=>({type:'page',id,url:'https://www.zhipin.com'+path,
  webSocketDebuggerUrl:'ws://127.0.0.1:9498/devtools/page/'+id});

test('登录凭证必须属于 BOSS 主站、未过期且有值，没有凭证时不读标签页',async()=>{
  for (const diff of [{value:''},{domain:'zhipin.com.fake.test'},{domain:'other.zhipin.com'},{expires:1},{name:'__zp_stoken__'}]) {
    const cookies=[{...cookie,...diff}];
    assert.equal(hasBossSession(cookies),false);
    assert.equal(await inspectLogin(9498,cookies,{targets:()=>assert.fail('unexpected read')}),'guest');
  }
  assert.equal(hasBossSession([{...cookie,domain:'www.zhipin.com',expires:Date.now()/1000+100}]),true);
});

test('页面关闭、未完成加载、只有凭证时不误报，安全验证优先，检查页数有上限',async()=>{
  let visits=0;
  const read=tabs=>inspectLogin(9498,[cookie],{targets:async()=>tabs,inspect:async t=>{
    visits++;
    if (t.id==='closing') throw Error('tab closed');
    return t.id==='ok'?'signedIn':'expired';
  }});
  assert.equal(await read([]),'unverified');
  assert.equal(await read([{...tab('ok'),url:'https://www.zhipin.com.fake.test/'}]),'unverified');
  assert.equal(await read([tab('ok'),tab('blocked','/web/security-check')]),'verify');
  assert.equal(visits,0);
  assert.equal(await read([tab('closing'),tab('ok')]),'signedIn');
  assert.equal(await read([tab('closing'),tab('old')]),'unverified');
  visits=0;
  assert.equal(await read(Array.from({length:80},(_,i)=>tab(String(i)))),'unverified');
  assert.equal(visits,12);
});

test('真实 Web 连接接口通过模拟 CDP 复核多个标签页，顺序不影响结果，检查不会创建或切换页面',async t=>{
  const env={BOSS_JOB_HOME:mkdtempSync(join(tmpdir(),'boss-login-compat-'))};
  const raw=globalThis.fetch;
  const original=Object.getOwnPropertyDescriptor(globalThis,'WebSocket');
  const version={Browser:'Edg/159.0','User-Agent':'Chrome/159.0 Edg/159.0',webSocketDebuggerUrl:'ws://127.0.0.1:9498/devtools/browser/test'};
  const stale=tab('stale'), signed=tab('signed','/web/geek/chat');
  let tabs=[],cookies=[cookie];
  const calls=[];
  writeRuntime({port:9498,pid:99999,browserKind:'edge'},env);
  const service=await startWeb({env,port:0});
  t.after(()=>{
    globalThis.fetch=raw;
    if (original) Object.defineProperty(globalThis,'WebSocket',original);
    else delete globalThis.WebSocket;
    service.close();
    service.closeAllConnections();
    rmSync(env.BOSS_JOB_HOME,{recursive:true,force:true});
  });
  globalThis.fetch=async(url,options)=>{
    calls.push([options?.method || 'GET',url]);
    if (url==='http://127.0.0.1:9498/json/version') return Response.json(version);
    if (url==='http://127.0.0.1:9498/json/list') return Response.json(tabs);
    throw Error('unexpected request');
  };
  globalThis.WebSocket=class {
    constructor(url){this.url=url;queueMicrotask(()=>this.onopen());}
    send(str){
      const {id,method,params}=JSON.parse(str);
      calls.push(['CDP',method]);
      let result;
      if (method==='Storage.getCookies') result={cookies};
      else if (method==='Runtime.evaluate') {
        const page=tabs.find(tab=>tab.webSocketDebuggerUrl===this.url);
        const doc={readyState:page.id==='loading'?'loading':'complete',body:{innerText:page.text},
          querySelector:selector=>page.content && selector.includes('.job-sec-text') ? {} : null,
          querySelectorAll:selector=>{
          if (page.dialog && selector.includes('.dialog-wrap')) {
            return [{innerText:page.dialog,getClientRects:()=>page.hidden ? [] : [1]}];
          }
          const visible=(page.id==='stale' && selector==='.header-login-btn') ||
            (page.id==='signed' && selector.includes('.chat-conversation'));
          return visible ? [{getClientRects:()=>[1]}] : [];
        }};
        const value=runInNewContext(params.expression,{location:new URL(page.url),document:doc,
          getComputedStyle:()=>({visibility:'visible'})});
        result={result:{value}};
      } else throw Error('unexpected page action');
      queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
    }
    close(){this.onclose?.();}
  };
  async function check(pages,state) {
    tabs=pages;
    const res=await raw('http://127.0.0.1:'+service.address().port+'/api/connection',{method:'POST',
      headers:{'x-boss-local':'1','content-type':'application/json'},body:'{}'});
    assert.equal(res.status,200);
    const data=await res.json();
    assert.deepEqual(data,{open:true,loggedIn:state==='signedIn',browser:'edge',connectionState:state});
    assert.ok(connectionHint(data)[1].length>0);
  }
  await check([stale,signed],'signedIn');
  await check([signed,stale],'signedIn');
  await check([stale],'expired');
  await check([tab('loading')],'unverified');
  await check([tab('blank')],'unverified');
  await check([],'unverified');
  const prompt='您的账号可能存在异常访问行为';
  await check([{...signed,dialog:prompt,hidden:true}],'signedIn');
  await check([{...signed,content:true,text:prompt}],'signedIn');
  assert.equal(readDiagnostics(env,{errorsOnly:true}).records.length,0);
  await check([{...signed,dialog:prompt}],'verify');
  await check([{...signed,text:prompt}],'verify');
  await check([tab('loading')],'unverified');
  await check([tab('code','/web/security-check')],'verify');
  const first=await readExceptionLog(env);
  assert.equal(first.matches,1);
  assert.equal(first.records[0].kind,'verification');
  assert.equal(first.records[0].outcome,'critical');
  assert.match(first.records[0].reason,/账号可能存在异常访问行为/);
  assert.equal(readDiagnostics(env,{errorsOnly:true}).records[0].code,'platform_verification');
  await check([signed],'signedIn');
  cookies=[];
  await check([{...tab('guest','/web/user/'),dialog:prompt}],'verify');
  assert.equal((await readExceptionLog(env)).matches,2);
  await check([signed],'guest');
  assert.ok(calls.every(([type,value])=>type==='GET' ? /\/json\/(list|version)$/.test(value) :
    type==='CDP' && ['Storage.getCookies','Runtime.evaluate'].includes(value)));
});
