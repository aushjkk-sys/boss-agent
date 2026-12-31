import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLoginSync } from '../src/web/feedback.js';

const guest = {open:true,loggedIn:false};
const signedIn = {open:true,loggedIn:true};
const closed = {open:false,loggedIn:false};

function dashboard(read) {
  const win=new EventTarget(), doc=new EventTarget(), timers=new Map(), results=[], errors=[];
  let clock=0, id=0, allowed=true, expired=0;
  win.setTimeout=(fn,delay)=>{ timers.set(++id,{fn,delay}); return id; };
  win.clearTimeout=key=>timers.delete(key);
  const sync=createLoginSync({win,doc,read,now:()=>clock,enabled:()=>allowed,
    expired:()=>expired++,update:(state,waiting)=>results.push([state,waiting]),onFailure:e=>errors.push(e)});
  return {
    sync,results,errors,expired:()=>expired,delays:()=>[...timers.values()].map(t=>t.delay),
    allow:value=>{ allowed=value; sync.schedule(); },
    hidden:value=>{ doc.hidden=value; doc.dispatchEvent(new Event('visibilitychange')); },
    emit:type=>win.dispatchEvent(Object.assign(new Event(type),{persisted:true})),
    async tick(elapsed) {
      assert.equal(timers.size,1);
      const [key,{fn,delay}]=timers.entries().next().value;
      timers.delete(key);
      clock+=elapsed ?? delay;
      fn();
      await new Promise(resolve=>setImmediate(resolve));
    },
  };
}

test('扫码后自动确认，短暂断连不终止等待，成功后不再轮询',async()=>{
  const replies=[closed,new Error('连接暂时中断'),guest,signedIn];
  const page=dashboard(()=>{const r=replies.shift();if (r instanceof Error) throw r;return r;});
  await page.sync.check();
  assert.deepEqual(page.delays(),[]);
  page.sync.waitForScan();
  assert.deepEqual(page.delays(),[2000]);
  await page.tick();
  assert.equal(page.errors.length,1);
  await page.tick();
  await page.tick();
  assert.deepEqual(page.results,[[closed,false],[guest,true],[signedIn,true]]);
  assert.deepEqual(page.delays(),[]);
});

test('扫码中途刷新会继续等待，切回前台合并事件，隐藏和日志页暂停，返回时复查退出状态',async()=>{
  let state=guest;
  const page=dashboard(()=>state);
  await page.sync.check();
  assert.deepEqual(page.delays(),[2000]);
  page.hidden(true);
  page.emit('focus');
  assert.deepEqual(page.delays(),[]);
  state=signedIn;
  page.hidden(false);
  page.emit('focus');
  assert.deepEqual(page.delays(),[120]);
  await page.tick();
  page.allow(false);
  page.emit('focus');
  assert.deepEqual(page.delays(),[]);
  page.allow(true);
  page.emit('pagehide');
  page.emit('focus');
  assert.deepEqual(page.delays(),[]);
  state=closed;
  page.emit('pageshow');
  await page.tick();
  assert.deepEqual(page.results,[[guest,false],[signedIn,true],[closed,false]]);
  assert.deepEqual(page.delays(),[]);
});

test('慢请求期间手动检查复用原请求，前台恢复只再核对一次',async()=>{
  let finish, reads=0;
  const slow=new Promise(resolve=>{finish=resolve;});
  const page=dashboard(()=>++reads===1 ? slow : signedIn);
  const first=page.sync.check();
  page.emit('focus');
  page.emit('focus');
  assert.equal(page.sync.check(),first);
  assert.deepEqual(page.delays(),[]);
  finish(guest);
  await first;
  assert.deepEqual(page.delays(),[120]);
  await page.tick();
  assert.equal(reads,2);
  assert.deepEqual(page.results.at(-1),[signedIn,true]);
  assert.deepEqual(page.delays(),[]);
});

test('已登录窗口刷新时短暂无法确认会自动恢复，持续异常仅复查两次',async()=>{
  let state=signedIn;
  const page=dashboard(()=>state);
  await page.sync.check();
  state={...guest,connectionState:'unverified'};
  await page.sync.check();
  assert.deepEqual(page.delays(),[2000]);
  state=signedIn;
  await page.tick();
  assert.deepEqual(page.results.at(-1),[signedIn,false]);
  assert.deepEqual(page.delays(),[]);
  state={...closed,connectionState:'disconnected'};
  await page.sync.check();
  await page.tick();
  await page.tick();
  assert.deepEqual(page.delays(),[]);
  assert.equal(page.sync.needsCheck,false);
});

test('扫码等待五分钟结束，持续未登录不续期，之后仍能手动或切回检查',async()=>{
  let state=guest;
  const page=dashboard(()=>state);
  page.sync.waitForScan();
  await page.tick(299000);
  assert.deepEqual(page.delays(),[1000]);
  await page.tick();
  assert.equal(page.expired(),1);
  assert.deepEqual(page.delays(),[]);
  await page.sync.check();
  assert.deepEqual(page.delays(),[]);
  state=signedIn;
  page.emit('focus');
  await page.tick();
  assert.deepEqual(page.results.at(-1),[signedIn,false]);
});
