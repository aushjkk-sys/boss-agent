import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectReplyHistory, inspectSavedImage } from '../src/core/reply-history.mjs';
import { expectLatest, FollowupSkip } from '../src/core/followup-page.mjs';

const target = { bossId:'recruiter', jobId:'position', uid:100, self:7, mid:'30', time:4000, source:0, securityId:'test' };
const boss = { bossId:100, encryptBossId:'recruiter', encryptJobId:'position', bothTalked:false };
const own = { mid:30, time:4000, from:{ uid:7 }, to:{ uid:100 }, type:1, uncount:0, body:{ type:1 } };
const hr = { mid:15, time:3000, from:{ uid:100 }, to:{ uid:7 }, type:1, uncount:0, body:{ type:1 } };
const job = { ...hr, mid:5, type:3, bizType:21050003, uncount:1, body:{ type:8, jobDesc:{} } };
const pk = { ...hr, mid:9, type:4, bizType:317, uncount:1, body:{ type:16, articles:[{ title:'你与该职位竞争者PK情况' }] } };
const page = { messages:[job, pk, own], minMsgId:5, hasMore:false };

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

function read({ details = boss, pages = [page], calls = [] } = {}) {
  return inspectReplyHistory(target, async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    calls.push({ pathname, query:Object.fromEntries(searchParams), credentials:options.credentials });
    const zpData = pathname.endsWith('/getBossData') ? { data:details } : pages[Number(searchParams.get('page')) - 1];
    return { ok:true, json:async () => ({ code:0, zpData }) };
  });
}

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
