import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chatExpression, FollowupSkip } from '../src/core/followup-page.mjs';
import { sendPicture } from '../src/core/image-delivery.mjs';
import { saveResumeImage, removeResumeImage } from '../src/core/resume-image.mjs';
import { getDailyUsage } from '../src/core/safety.mjs';
import { attachAfterContact } from '../src/core/application-image.mjs';

const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const item = {bossId:'boss', jobId:'job', uid:1, company:'两字', bossName:'李老师', bossTitle:'HR',
  direction:'outgoing', mid:'12', lastMsg:'您好'};
const ack = {...item,mid:'13',lastMsg:'[图片]'};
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
  const reports = [];
  const field = el({disabled:true,accept:'image/jpeg,image/png',closest:s=>s === '.btn-sendimg' ? el() : null,
    dispatchEvent:e=>reports.push(e.type)});
  const row = (mid, body, picture=false) => el({dataset:{mid},classList:{contains:s=>s==='item-myself'},
    querySelector:s=>s.includes('.image-content') ? picture && el() : s==='.message-status' ? label('已发送') :
      s==='.text-content' ? label(body) : null});
  const log = [row(item.mid,item.lastMsg)];
  const root = el({querySelector:s=>s==='.base-info'?info:null,querySelectorAll:s=>{
    if (s === '.im-list .message-item') return log;
    if (s.includes('#chat-input')) return [editor];
    if (s === '.chat-editor button.btn-send') return [el({innerText:'发送',click:()=>assert.fail()})];
    if (s === '.chat-editor .chat-controls .btn-sendimg input[type="file"]') return [field];
    return [];
  }});
  const document = el({querySelectorAll:s=>s.includes('.friend-content')?[friend]:s==='.chat-conversation'?[root]:[]});
  class Transfer { files = []; items = {add:file=>this.files.push(file)}; }
  const ctx = {document,location:new URL('https://www.zhipin.com/web/geek/chat'),getComputedStyle:()=>({}),
    Event,File,atob,DataTransfer:Transfer};
  const run = phase => runInNewContext(chatExpression(item,phase,[],'',{base64,size:atob(base64).length,type:'image/png'}),ctx);
  assert.equal(run('image-check').status,'disabled');
  field.disabled = false;
  editor.textContent = '草稿';
  assert.equal(run('image-send').status,'draft');
  editor.textContent = '';
  assert.equal(run('image-check').status,'enabled');
  assert.deepEqual(reports,[]);
  assert.equal(run('image-send').status,'selected');
  assert.equal(field.files[0].name,'resume.png');
  assert.equal(field.files[0].size,atob(base64).length);
  assert.notEqual(run('image-send').status,'selected');
  assert.deepEqual(reports,['change']);
  log.push(row('13','[图片]',true));
  assert.equal(run('image-receipt').status,'waiting');
  const nextText = () => runInNewContext(chatExpression(ack,'inspect',['下一条跟进']),ctx).status;
  delete root.dataset.bossFollowup;
  assert.equal(nextText(),'changed');
  log[1] = row('13','',true);
  assert.equal(run('image-receipt').mid,'13');
  assert.equal(nextText(),'ready');
  log[1] = row('14','',true);
  assert.equal(nextText(),'changed');
  log[1] = row('13','',true);
  log.splice(1,0,row('other','新消息'));
  assert.equal(run('image-receipt').status,'waiting');
});
test('图片版本锁定，结果不明、错误收件人和成功回执都不允许重复尝试',async t=>{
  for (const receipt of [null,{...ack,bossId:'another'},ack]) {
    const args = make(t);
    let calls = 0;
    const send = () => sendPicture({...args,deliver:async ({image,reserve})=>{
      assert.equal(image.base64,base64);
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
  let reads = 0;
  const sent = await attachAfterContact({...opts,inbox:async()=>({identity:args.identity,items:reads++ ? [one] : []}),
    deliver:async ({reserve,expected})=>{assert.equal(expected.title,'岗位');reserve();return ack;}});
  assert.equal(sent.status,'sent');
  assert.deepEqual(waits.slice(-2),[3000,800]);
});
