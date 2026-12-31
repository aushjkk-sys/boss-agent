import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chatExpression, FollowupSkip, observeImageTransport, openImagePicker, waitForImageConnection } from '../src/core/followup-page.mjs';
import { diagnosticScope, readDiagnostics } from '../src/core/diagnostics.mjs';
import { sendPicture } from '../src/core/image-delivery.mjs';
import { saveResumeImage, removeResumeImage } from '../src/core/resume-image.mjs';
import { getDailyUsage } from '../src/core/safety.mjs';
import { attachAfterContact } from '../src/core/application-image.mjs';

test('图片上传成功不等于送达，记录连接中断但不保存网络内容，结束后卸载监听器',async t=>{
  const home = mkdtempSync(join(tmpdir(),'boss-img-log-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const env = {BOSS_JOB_HOME:home}, handlers = new Map();
  const tab = {
    on(event,fn){ handlers.set(event,fn);return ()=>handlers.delete(event); },
    async send(method){assert.equal(method,'Network.enable');},
  };
  const emit = (event,details)=>handlers.get('Network.'+event)({requestId:'req',...details});
  await diagnosticScope(env,'web','followups/next',async()=>{
    const stop = await observeImageTransport(tab);
    emit('webSocketCreated',{url:'wss://ws.zhipin.com/?secret'});
    emit('webSocketHandshakeResponseReceived',{response:{status:101}});
    emit('requestWillBeSent',{request:{method:'POST',url:'https://example.org/upload?secret',postData:'secret'}});
    emit('responseReceived',{response:{status:200,headers:{cookie:'secret'}}});
    emit('webSocketClosed',{});
    stop();
  });
  assert.equal(handlers.size,0);
  const {records} = readDiagnostics(env);
  assert.ok(records.some(r=>r.stage==='image.upload' && r.statusCode===200));
  assert.ok(records.some(r=>r.stage==='chat.socket' && r.transport==='closed'));
  assert.doesNotMatch(JSON.stringify(records),/secret|example\.org|image\.confirmed/);
  tab.send = async()=>{throw new Error('network setup failed');};
  await diagnosticScope(env,'web','followups/next',async()=>{(await observeImageTransport(tab))();});
  assert.equal(handlers.size,0);
  assert.equal(readDiagnostics(env,{errorsOnly:true}).records[0].stage,'diagnostics.network');
});

const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const item = {bossId:'boss', jobId:'job', uid:1, company:'两字', bossName:'李老师', bossTitle:'HR',
  direction:'outgoing', mid:'12', lastMsg:'您好'};
const ack = {...item,mid:'13',lastMsg:'[图片]',imageSaved:true};
function make(t) {
  const home = mkdtempSync(join(tmpdir(),'boss-picture-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const env = {BOSS_JOB_HOME:home};
  const {id} = saveResumeImage(env,{base64});
  return {env, id, expected:item, identity:'test', verify() {}, onReserve() {}};
}
test('图片只交给当前会话的图片控件，禁用、草稿和重复触发均不会发送，回执必须是紧随其后的本人图片', () => {
  const el = (props={}) => ({dataset:{},isConnected:true,getBoundingClientRect:()=>({width:1,height:1}),
    closest:()=>null,querySelector:()=>null,...props});
  const label = innerText => ({innerText});
  const info = {children:[item.bossName,item.company,'',item.bossTitle].map(label)};
  const friend = el({querySelector:s=>s === '.name-box' ? info : null});
  const editor = el({textContent:''});
  let onFile;
  let clicks = 0, connected = true;
  const button = el({click:()=>clicks++});
  const field = el({disabled:true,accept:'image/jpeg,image/png',closest:s=>s === '.btn-sendimg' ? button : null,
    addEventListener:(type,callback,opts)=>{
      assert.equal(type,'change');
      assert.ok(opts.capture && opts.once);
      onFile=callback;
    }});
  const row = (mid, body, picture=false, status='') => el({dataset:{mid},classList:{contains:s=>s==='item-myself'},
    querySelector:s=>s.includes('.image-content') ? picture && el() : s==='.message-status' ?
      {...label('已发送'),classList:{contains:name=>name===status}} :
      s==='.text-content' ? label(body) : null});
  const log = [row(item.mid,item.lastMsg)];
  const root = el({contains:n=>n===field,querySelector:s=>s==='.base-info'?info:null,querySelectorAll:s=>{
    if (s === '.im-list .message-item') return log;
    if (s.includes('#chat-input')) return [editor];
    if (s === '.chat-editor button.btn-send') return [el({innerText:'发送',click:()=>assert.fail()})];
    if (s === '.chat-editor .chat-controls .btn-sendimg input[type="file"]') return [field];
    return [];
  }});
  const document = el({querySelectorAll:s=>s.includes('.friend-content')?[friend]:s==='.chat-conversation'?[root]:[]});
  const ctx = {document,location:new URL('https://www.zhipin.com/web/geek/chat'),getComputedStyle:()=>({}),
    window:{ChatWebsocket:{client:{isConnected:()=>connected}}}};
  const run = (phase, picker='ticket') => runInNewContext(chatExpression(item,phase,[],'',{size:atob(base64).length,type:'image/png',picker}),ctx);
  assert.equal(run('image-check').status,'disabled');
  field.disabled = false;
  editor.textContent = '草稿';
  assert.equal(run('image-arm').status,'draft');
  editor.textContent = '';
  assert.equal(run('image-check').status,'enabled');
  const checked={...item,lastMsg:'短摘要',verifiedText:item.lastMsg};
  const verifyPrior=()=>runInNewContext(chatExpression(checked,'image-check',[],'',{type:'image/png'}),ctx).status;
  assert.equal(verifyPrior(),'enabled');
  log[0]=row(item.mid,checked.lastMsg);
  assert.equal(verifyPrior(),'changed');
  log[0]=row(item.mid,item.lastMsg);
  assert.equal(run('image-arm').status,'blocked');
  connected = false;
  assert.equal(run('image-choose').status,'offline');
  assert.equal(clicks,0);
  connected = true;
  assert.equal(run('image-choose').status,'opening');
  assert.equal(run('image-choose').status,'blocked');
  assert.equal(clicks,1);
  assert.equal(run('image-arm','other').status,'blocked');
  connected = false;
  assert.equal(run('image-arm').status,'offline');
  connected = true;
  assert.equal(onFile,undefined);
  for (const mode of ['change-thread','draft','offline','synthetic','size','ok']) {
    delete root.dataset.bossFollowup;
    field.files=[];
    assert.equal(run('image-arm').status,'armed');
    assert.notEqual(run('image-arm').status,'armed');
    field.files=[{type:'image/png',size:mode==='size'?0:atob(base64).length}];
    connected=mode!=='offline';
    if(mode==='change-thread') log[0].dataset.mid='99';
    if(mode==='draft') editor.textContent='草稿';
    let blocked=false;
    onFile({isTrusted:mode!=='synthetic',stopImmediatePropagation:()=>{blocked=true}});
    assert.equal(blocked,mode!=='ok');
    assert.equal(root.dataset.bossFollowup,mode==='ok'?'image-attempted':'image-rejected');
    if (mode !== 'ok') assert.equal(run('image-receipt').status,'rejected');
    log[0].dataset.mid=item.mid;
    editor.textContent='';
    connected=true;
  }
  assert.equal(run('receipt-baseline').status,'unchanged');
  editor.textContent='新草稿';
  assert.equal(run('receipt-baseline').status,'changed');
  editor.textContent='';
  log.push(row('13','[图片]',true));
  assert.equal(run('receipt-baseline').status,'changed');
  assert.equal(run('image-receipt').status,'waiting');
  const nextText = () => runInNewContext(chatExpression(ack,'inspect',['下一条跟进']),ctx).status;
  delete root.dataset.bossFollowup;
  assert.equal(nextText(),'changed');
  log[1] = row('13','',true,'status-loading');
  assert.equal(run('image-receipt').status,'loading');
  log[1] = row('13','',true,'status-error');
  assert.equal(run('image-receipt').status,'error');
  log[1] = row('13','',true);
  assert.equal(run('image-receipt').mid,'13');
  assert.equal(nextText(),'ready');
  log[1] = row('14','',true);
  assert.equal(nextText(),'changed');
  log[1] = row('13','',true);
  log.splice(1,0,row('other','新消息'));
  assert.equal(run('image-receipt').status,'waiting');
});
test('图片发送须等待聊天连接连续就绪，重连期间重新计时，持续断线则停止', async () => {
  let reads = 0;
  const tab = {send:async method=>{
    assert.equal(method,'Runtime.evaluate');
    reads++;
    return {result:{value:reads!==6}};
  }};
  await waitForImageConnection(tab,async()=>{});
  assert.equal(reads,17);
  await assert.rejects(waitForImageConnection({send:async()=>({result:{value:false}})},async()=>{}),/聊天连接尚未稳定/);
});
test('只接收当前会话图片控件触发的单文件选择器，平台拦截、错控件及重复事件均不放行',async()=>{
  for (const mode of ['ok','denied','multiple','wrong','duplicate','risk']) {
    let notify, picker, closed = false, off = false;
    const tab = {
      on(name,cb) {assert.equal(name,'Page.fileChooserOpened'); notify=cb; return ()=>{off=true};},
      async send(method,params) {
        if (method==='Page.setInterceptFileChooserDialog') closed=!params.enabled;
        if (method==='Runtime.evaluate') {
          if (!params.userGesture) return {result:{value:{href:'https://www.zhipin.com/web/geek/chat',body:mode==='risk'?'安全验证':''}}};
          picker = params.expression.match(/"picker":"([0-9a-f-]+)"/)[1];
          const event = {mode:mode==='multiple'?'selectMultiple':'selectSingle',backendNodeId:47};
          if (mode!=='denied') notify(event);
          if (mode==='duplicate') notify(event);
          return {result:{value:{status:'opening'}}};
        }
        if (method==='DOM.describeNode') {
          assert.equal(params.backendNodeId,47);
          return {node:{nodeName:'INPUT',attributes:['type','file','data-boss-picker',mode==='wrong'?'other':picker]}};
        }
      },
    };
    const open = openImagePicker(tab,item,'image/png',async()=>{});
    if (mode==='ok') assert.deepEqual(await open,{picker,backendNodeId:47});
    else await assert.rejects(open,/选择|安全验证/);
    assert.ok(closed && off);
  }
});
test('图片版本锁定，结果不明、错误收件人和成功回执都不允许重复尝试',async t=>{
  for (const receipt of [null,{...ack,bossId:'another'},{...ack,imageSaved:false},{...ack,imageSaved:undefined},ack]) {
    const args = make(t);
    let calls = 0;
    const send = () => sendPicture({...args,deliver:async ({image,reserve})=>{
      assert.equal(image.id,args.id);
      assert.equal(image.type,'image/png');
      assert.equal(image.size,Buffer.from(base64,'base64').length);
      assert.ok(!('base64' in image));
      reserve();
      calls++;
      return receipt;
    }});
    if (receipt === ack) assert.equal(await send(),ack);
    else await assert.rejects(send(),/回执/);
    await assert.rejects(send(),FollowupSkip);
    assert.equal(calls,1);
    assert.equal(getDailyUsage(args.env,Date.now()).replies,1);
  }
});
test('选取文件之前再次核对本机图片，删除后不再发出',async t=>{
  const args = make(t);
  await assert.rejects(sendPicture({...args,onReserve:()=>assert.fail(),deliver:async ({reserve})=>{
    removeResumeImage(args.env,args.id);
    reserve();
  }}),/更换或删除/);
  assert.equal(getDailyUsage(args.env,Date.now()).replies,0);
});

test('首次沟通只衔接同账号、同招聘者、同岗位的最新招呼，任何变化都不追加图片',async t=>{
  const args = make(t);
  const now = Date.now(), waits = [];
  const opts = {...args, job:{...item,id:item.jobId,title:'岗位'}, now:()=>now, startedAt:now-2000,
    draft:{text:'第一条',messages:['第一条',item.lastMsg],intervalSeconds:3},
    wait:async ms=>waits.push(ms),deliver:()=>assert.fail('会话不符')};
  const one = {...item,time:now};
  for (const items of [[],[one,one], ...[{jobId:'other'},{bossId:'other'},{direction:'incoming'},
    {time:now-50000},{time:now+30000},{lastMsg:'其他'},{company:'其他'},{reason:'未读'},{bossName:'他人'}].map(p=>[{...one,...p}])]) {
    const result = await attachAfterContact({...opts,inbox:async()=>({identity:args.identity,items})});
    assert.equal(result.status,'skipped');
  }
  const changed = await attachAfterContact({...opts,inbox:async()=>({identity:'other',items:[one]})});
  assert.equal(changed.status,'failed');
  assert.match(changed.reason,/账号/);
  const paused = await attachAfterContact({...opts,canSend:()=>false});
  assert.equal(paused.status,'skipped');
  const replied = await attachAfterContact({...opts,draft:{...opts.draft,intervalSeconds:0},
    wait:async()=>assert.fail('0 秒不额外等待'),
    inbox:async()=>({identity:args.identity,items:[{...one,direction:'incoming'}]})});
  assert.equal(replied.status,'skipped');
  let reads = 0;
  const sent = await attachAfterContact({...opts,inbox:async()=>({identity:args.identity,items:reads++ ? [one] : []}),
    deliver:async ({reserve,expected})=>{assert.equal(expected.title,'岗位');reserve();return ack;}});
  assert.equal(sent.status,'sent');
  assert.deepEqual(waits.slice(-2),[3000,800]);
});
