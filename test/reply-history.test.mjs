import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectConversationHistory, inspectReplyHistory, inspectSavedImage } from '../src/core/reply-history.mjs';
import { expectLatest, FollowupSkip } from '../src/core/followup-page.mjs';

const target = { bossId:'recruiter', jobId:'position', uid:100, self:7, mid:'30', time:4000, source:0, securityId:'test' };
const boss = { bossId:100, encryptBossId:'recruiter', encryptJobId:'position', bothTalked:false };
const own = { mid:30, time:4000, from:{ uid:7 }, to:{ uid:100 }, type:1, uncount:0, body:{ type:1 } };
const hr = { mid:15, time:3000, from:{ uid:100 }, to:{ uid:7 }, type:1, uncount:0, body:{ type:1 } };
const job = { ...hr, mid:5, type:3, bizType:21050003, uncount:1, body:{ type:8, jobDesc:{} } };
const pk = { ...hr, mid:9, type:4, bizType:317, uncount:1, body:{ type:16, articles:[{ title:'你与该职位竞争者PK情况' }] } };
const page = { messages:[job, pk, own], minMsgId:5, hasMore:false };

test('空摘要按首屏唯一、同人同时间的对话卡识别索要简历和交换联系方式，卡片算回复',async () => {
  const latest = {...target,mid:'31',time:5000,direction:'incoming',checkCard:true};
  const resume = {...hr,mid:31,time:5000,bizType:13,body:{type:7,dialog:{title:'方便发送附件简历吗？'}}};
  const contact = {...resume,bizType:8,body:{type:7,dialog:{title:'请求交换微信'}}};
  const inspect = (messages,overrides={}) => read({opener:true,details:{...boss,bothTalked:true},latest,
    pages:[{messages,hasMore:false}],...overrides});
  for (const [card,kind] of [[resume,'resume'],[contact,'contact']]) {
    assert.deepEqual(await inspect([card,own,job]),{replyHistory:'replied',initiator:'me',card:kind});
    assert.deepEqual(await inspect([card,own,hr,pk,job]),{replyHistory:'replied',initiator:'hr',card:kind});
    assert.deepEqual(await inspect([card,own],{opener:false}),
      {replyHistory:'replied',initiator:'unknown',card:kind});
  }
  for (const patch of [{time:5001},{mid:32},{from:{uid:7}},{to:{uid:42}},{type:3},{uncount:1},
    {bizType:4},{body:{type:1,text:'附件简历'}},{body:{type:7,dialog:{title:'未知类型'}}},
    {body:{type:7,dialog:{title:'附件简历，交换电话'}}}]) {
    assert.equal((await inspect([{...resume,...patch},own])).card,undefined);
  }
  for (const messages of [[resume,resume,own],[resume,{...own,time:5010}],[own]]) {
    assert.equal((await inspect(messages)).card,undefined);
  }
  assert.equal((await inspect([resume,own],{details:{...boss,encryptJobId:'other'}})).card,undefined);
  assert.equal((await inspect([resume,own],{latest:{...latest,direction:'outgoing'}})).card,undefined);
});

test('图片回执必须在服务器记录中匹配本人、接收人、消息编号、时间、类型和成功状态', async () => {
  const picture={...own,body:{type:3,image:{originImage:{width:480,height:600}}},status:1};
  const check = messages => inspectSavedImage(target,async (url,options)=>{
    assert.equal(new URL(url).pathname,'/wapi/zpchat/geek/historyMsg');
    assert.equal(new URL(url).searchParams.get('bossId'),target.bossId);
    assert.equal(options.credentials,'same-origin');
    return {ok:true,json:async()=>({code:0,zpData:{messages}})};
  });
  assert.equal(await check([job,pk,picture]),'saved');
  assert.equal(await check([{...picture,status:2}]),'saved');
  assert.equal(await check([{...picture,body:{type:3,image:{tinyImage:{width:96}}}}]),'saved');
  assert.equal(await check([{...picture,body:{type:3}}]),'unknown');
  assert.equal(await check([{...picture,body:{type:3,image:{}}}]),'unknown');
  assert.equal(await check([{...picture,mid:31}]),'missing');
  for (const change of [{status:0},{status:4},{time:4001},{from:{uid:22}},{to:{uid:200}},{body:{type:1}},{type:3}]) {
    assert.equal(await check([{...picture,...change}]),'unknown');
  }
  assert.equal(await check([picture,picture]),'unknown');
  assert.equal(await inspectSavedImage(target,async()=>({ok:false})),'blocked');
});

function read({ details = boss, pages = [page], calls = [], opener = false, latest = target } = {}) {
  const inspect = opener || latest.checkCard ? inspectConversationHistory : inspectReplyHistory;
  return inspect({ ...latest, checkInitiator:opener }, async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    calls.push({ pathname, query:Object.fromEntries(searchParams), credentials:options.credentials });
    const zpData = pathname.endsWith('/getBossData') ? { data:details } : pages[Number(searchParams.get('page')) - 1];
    return { ok:true, json:async () => ({ code:0, zpData }) };
  });
}

test('发起人按全历史最早消息判定，忽略职位卡和 PK 提示，不看最后发言人', async () => {
  const both = { ...boss, bothTalked:true };
  const recent = { messages:[own,{...own,mid:27,time:3800}], minMsgId:27, hasMore:true };
  const calls = [];
  assert.deepEqual(await read({ opener:true }), { replyHistory:'never', initiator:'me' });
  assert.deepEqual(await read({ opener:true, details:both, calls,
    pages:[recent,{messages:[pk,hr,job],hasMore:false}] }), {replyHistory:'replied',initiator:'hr'});
  assert.equal(calls.length,3);
  assert.equal(calls[2].query.maxMsgId,'27');
  const first = { ...own, mid:10, time:2000 };
  const incoming = { ...target, direction:'incoming', mid:String(hr.mid), time:hr.time };
  assert.deepEqual(await read({ opener:true, details:both, latest:incoming,
    pages:[{messages:[hr,first,job],hasMore:false}] }), {replyHistory:'replied',initiator:'me'});
  assert.deepEqual(await read({ opener:true, latest:incoming,
    pages:[{messages:[hr,job],hasMore:false}] }), {replyHistory:'replied',initiator:'hr'});
  assert.deepEqual(await read({ opener:true, details:both,
    pages:[{messages:[hr,own,first],hasMore:false}] }), {replyHistory:'replied',initiator:'me'});
});

test('发起人核对遇到历史缺页、身份冲突、重复页、异常卡片或时间冲突均不猜测', async () => {
  const both = { ...boss, bothTalked:true };
  for (const options of [
    { details:both }, { details:{...boss,encryptJobId:'elsewhere'} },
    { latest:{...target,direction:'incoming'} },
    { pages:[{...page,hasMore:true},page] },
    { pages:[{...page,hasMore:true,minMsgId:0}] },
    { pages:[{...page,hasMore:undefined}] },
    { pages:[{...page,messages:[own,hr]}] },
    { pages:[{...page,messages:[own,{...pk,bizType:101}]}] },
    { pages:[{...page,messages:[own,{...own,mid:25,uncount:1}]}] },
    { pages:[{...page,messages:[own,{...hr,time:undefined}]}] },
    { details:both,pages:[{...page,messages:[own,{...hr,time:own.time}]}] },
    { details:both,pages:[{...page,messages:[own,{...hr,time:own.time+100}]}] },
    { details:both,pages:[{...page,messages:[own,{...hr,to:{uid:1234}}]}] },
  ]) assert.equal((await read({ opener:true,...options })).initiator,'unknown');
  const blocked = await inspectConversationHistory({...target,checkInitiator:true},async()=>({ok:false}));
  assert.deepEqual(blocked,{replyHistory:'blocked',initiator:'unknown'});
});

test('最后一条消息没变也逐条复核发起人，可以叠加从未回复筛选', () => {
  for (const initiator of ['me','hr']) {
    const expected = { ...target, direction:'outgoing', replyHistory:'replied', initiator };
    assert.equal(expectLatest([expected],expected,{initiator}),expected);
    assert.throws(() => expectLatest([expected],expected,{initiator,neverRepliedOnly:true}),FollowupSkip);
    for (const changed of [initiator === 'me' ? 'hr' : 'me','unknown',undefined]) {
      const latest = {...expected,initiator:changed};
      assert.throws(() => expectLatest([latest],expected,{initiator}),/发起人/);
      assert.equal(expectLatest([latest],expected,{initiator:'any'}),latest);
    }
  }
});

test('仅有我的消息和两类平台卡片时判定从未回复，已双聊的会话直接排除', async () => {
  const calls = [];
  assert.equal(await read({ calls }), 'never');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].credentials, 'same-origin');
  assert.equal(calls[1].query.bossId, target.bossId);
  assert.equal(await read({ details:{ ...boss, bothTalked:true }, calls }), 'replied');
  assert.equal(calls.length, 3);
  assert.equal(await read({ pages:[{ ...page, messages:[pk, hr, own] }] }), 'replied');
  assert.equal(await read({ pages:[{ ...page, messages:[{ ...hr, body:{ type:4 } }, own] }] }), 'replied');
});

test('只要旧页出现过 HR 回复，即使最新一页全是我发的也不会入选', async () => {
  const recent = { messages:[{ ...own, mid:25 }, own], hasMore:true, minMsgId:25 };
  const calls = [];
  assert.equal(await read({ pages:[recent, { messages:[hr], hasMore:false }], calls }), 'replied');
  assert.equal(calls[2].query.maxMsgId, '25');
  assert.equal(calls[2].query.page, '2');
  assert.equal(await read({ pages:[recent, { messages:[job, pk], hasMore:false }] }), 'never');
  assert.equal(await read({ pages:[recent, recent] }), 'unknown');
});

test('身份、历史完整性或消息类型无法核实时不会判成从未回复', async () => {
  for (const patch of [{ bothTalked:0 }, { bothTalked:null }, { encryptBossId:'other' }, { encryptJobId:'other' }, { bossId:101 }]) {
    assert.equal(await read({ details:{ ...boss, ...patch } }), 'unknown');
  }
  for (const patch of [{ messages:[] }, { messages:[job] }, { hasMore:undefined }, { hasMore:true, minMsgId:0 },
    { messages:[own, { ...pk, bizType:42 }] }, { messages:[own, { ...job, body:{} }] },
    { messages:[own, { ...hr, from:{ uid:200 } }] }, { messages:[{ ...own, time:1100 }] }]) {
    assert.equal(await read({ pages:[{ ...page, ...patch }] }), 'unknown');
  }
  assert.equal(await inspectReplyHistory(target, async () => ({ ok:false, status:403 })), 'blocked');
  assert.equal(await inspectReplyHistory(target, async () => { throw new DOMException('timeout','TimeoutError'); }), 'unknown');
});

test('发送前再次核对历史，即使最新消息没变也排除曾回过和状态未知的 HR', () => {
  const expected = { ...target, direction:'outgoing', replyHistory:'never' };
  for (const replyHistory of ['replied','unknown',undefined]) {
    const current = { ...expected, replyHistory };
    assert.equal(expectLatest([current], expected), current);
    assert.throws(() => expectLatest([current], expected, { neverRepliedOnly:true }), FollowupSkip);
  }
  assert.equal(expectLatest([expected], expected, { neverRepliedOnly:true }), expected);
});
