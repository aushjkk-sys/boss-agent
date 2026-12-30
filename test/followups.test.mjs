import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { createFollowups, followupSettings, followupHistory, saveFollowupHistory } from '../src/core/followups.mjs';
import { withDatabase } from '../src/core/database.mjs';
import { withVerifiedCard } from '../src/core/chat.mjs';
import { diagnosticScope, readDiagnostics } from '../src/core/diagnostics.mjs';
import { chatExpression, conversation, expectLatest, FollowupSkip } from '../src/core/followup-page.mjs';
import { generateFollowup, settingsVersion } from '../src/core/greetings.mjs';
import { recordReplyUsage, getDailyUsage } from '../src/core/safety.mjs';
import { replyLogFile } from '../src/core/paths.mjs';
import { ItemError, exceptionStatus } from '../src/core/task-exceptions.mjs';
import { markJobStatus, recruiterKey } from '../src/core/tracker.mjs';
import { listWorkbench, saveWorkbench, workbenchBlock } from '../src/core/workbench.mjs';
import { saveResumeImage, removeResumeImage } from '../src/core/resume-image.mjs';

const start = new Date(2026, 11, 26, 12).getTime();
const hour = 3600000;
function raw(i, { incoming = false, text = '您好，想了解这个岗位。', time = start - 36 * hour } = {}) {
  return { name:'招聘者' + i, title:'招聘经理', brandName:'公司' + i, encryptBossId:'private-' + i, encryptJobId:'job-' + i,
    uid:100 + i, unreadMsgCount:0, chatStatus:0, itemType:0, lastMsg:text, lastTS:time,
    lastMessageInfo:{ fromId:incoming ? 100 + i : 1, toId:incoming ? 1 : 100 + i,
      showText:text, msgId:800 + i, msgTime:time } };
}

function setup(t, items = [conversation(raw(1))], inject = {}) {
  const home = mkdtempSync(join(tmpdir(), 'boss-fu-test-'));
  t.after(() => rmSync(home, { recursive:true, force:true }));
  const env = { BOSS_JOB_HOME:home };
  const sent = [];
  let time = start;
  const options = { env, now:() => time, inbox:async () => ({ identity:'account', items }),
    deliver:async ({ identity, expected, text, image, reserve }) => {
      assert.equal(identity, 'account');
      expectLatest(items, expected);
      reserve();
      if (image) text = '[图片]';
      sent.push([expected.company, text]);
      const latest = { ...expected, mid:'receipt-' + sent.length, direction:'outgoing', time, lastMsg:text };
      if (image) latest.imageSaved = true;
      items[items.findIndex(e => e.jobId === expected.jobId)] = latest;
      return latest;
    }, ...inject };
  const service = createFollowups(options);
  const plan = async (changes = {}, extra = {}) => {
    const { items } = await service.sync();
    return service.preview({ keys:items.map(e => e.key), settings:{ ...service.config().settings, ...changes }, ...extra });
  };
  const begin = async changes => service.start({ token:(await plan(changes)).token, confirm:true });
  return { service, plan, begin, home, env, sent, items, options, advance:ms => { time += ms; } };
}

test('前台跟进使用同一个异常策略，仅在达到第三次时停止',async t=>{
  const f=setup(t,[1,2,3,4].map(i=>conversation(raw(i))),{deliver:async()=>{throw new ItemError('按钮未启用');}});
  let run=await f.begin();
  for (let i=1;i<=3;i++) {
    run=await f.service.next(run);
    assert.equal(run.state,i===3?'stopped':'running');
    assert.equal(run.exceptions.count,i);
    f.advance(run.delayMs);
  }
  assert.equal(exceptionStatus(f.env).total,3);
  assert.equal(run.entries[3].status,'waiting');
  assert.equal(f.sent.length,0);
});

test('跟进发送异常保留真实阶段、会话和批次，日志不影响原防重记录',async t=>{
  const f = setup(t,undefined,{deliver:async({reserve})=>{reserve();throw new Error('CDP timeout 发送后');}});
  const job = await f.begin();
  const result = await diagnosticScope(f.env,'web','followups/next',()=>f.service.next(job));
  assert.equal(result.state,'stopped');
  const [row] = readDiagnostics(f.env,{runId:job.runId,errorsOnly:true}).records;
  assert.equal(row.stage,'followup.send');
  assert.equal(row.jobId,'job-1');
  assert.equal(row.company,'公司1');
  assert.equal(row.status,'pending');
  assert.equal(result.issue.trace,row.trace);
  assert.match(result.reason,/已停止且不会补发/);
  assert.equal(row.code,'timeout');
  assert.equal(row.error,'CDP timeout 发送后');
  assert.equal((await f.plan({waitHours:0})).count,0);
});

const picture = env => saveResumeImage(env,{base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}).id;
test('首次沟通不计轮次，组合加图整轮计一次，换任务和重启后继续按 HR 累计',async t=>{
  const {service,env,plan,advance,options,items} = setup(t);
  const before = (await service.sync()).items[0];
  assert.equal(before.completedRounds,0);
  assert.equal(before.nextRound,1);
  assert.ok(!('historyVersion' in before));
  const imageId = picture(env);
  const p = await plan({mode:'sequence'},{imageId});
  let r = service.start({token:p.token,confirm:true,imageId});
  for (let i=0;i<3;i++) {
    r = await service.next(r);
    assert.equal(r.entries[0].round,1);
    advance(10000);
  }
  assert.equal(r.state,'done');
  items[0].jobId = 'another-job';
  const p2 = await plan({waitHours:0,templates:['另一个问题']});
  assert.equal(p2.entries[0].nextRound,2);
  assert.equal((await service.next(service.start({token:p2.token,confirm:true}))).entries[0].round,2);
  const fresh = createFollowups(options);
  const row = (await fresh.sync()).items[0];
  assert.equal(row.completedRounds,2);
  assert.equal(row.nextRound,3);
  assert.equal(row.roundState,'ready');
  const log = followupHistory(env,items[0]);
  assert.equal(log.picture,true);
  assert.equal(log.hashes.length,3);
  assert.equal(log.attempt,undefined);
});

test('未发送不计轮次，部分发送和回执不明分开显示且新任务不补发',async t=>{
  for (const state of ['ready','partial','pending']) {
    const {service,begin,plan,advance,items,sent} = setup(t,undefined,{
      ...(state === 'pending' && {deliver:async ({reserve})=>{reserve(); throw Error('no receipt');}}),
    });
    let r = await begin({mode:'sequence'});
    if (state === 'ready') items[0].mid = 'changed';
    r = await service.next(r);
    if (state === 'partial') {
      advance(10000);
      items[0].mid = 'changed';
      r = await service.next(r);
    }
    const p = await plan({waitHours:0,templates:['新文案']});
    assert.equal(p.entries[0].roundState,state);
    assert.equal(p.entries[0].completedRounds,0);
    assert.equal(p.entries[0].nextRound,state === 'ready' ? 1 : null);
    assert.equal(p.count,state === 'ready' ? 1 : 0);
    assert.equal(sent.length,state === 'partial' ? 1 : 0);
  }
});

test('排除已跟进可保存，兼容旧方案指纹，不因换模板或只发图片而重复入选', async t => {
  const { service, plan, begin, env } = setup(t);
  const { settings, version } = service.config();
  const { excludeFollowed, onePerCompany, ...legacy } = settings;
  assert.equal(onePerCompany,false);
  assert.equal(excludeFollowed,false);
  assert.equal(version,settingsVersion(legacy));
  assert.throws(() => followupSettings({...settings,excludeFollowed:'false'}),/排除已跟进/);
  await service.next(await begin());
  const saved = service.save({version,settings:{...settings,waitHours:0,excludeFollowed:true,templates:['另外一条消息']}});
  assert.equal(saved.settings.excludeFollowed,true);
  assert.notEqual(saved.version,version);
  const {items} = await service.sync();
  assert.equal(items[0].followed,true);
  assert.match((await plan()).entries[0].reason,/已有.*跟进/);
  assert.equal((await plan({}, {imageId:picture(env),imageOnly:true})).token,null);
  assert.equal((await plan({excludeFollowed:false})).count,1);
});

test('按下一轮筛选，第四轮以上保留实际数字，保存方案和重启后仍生效',async t=>{
  const {service,options,items,env,advance} = setup(t);
  const cfg = service.config();
  const settings = {...cfg.settings,round:'2',roundPlans:{'2':{mode:'fixed',waitHours:48,templates:['二次跟进']}}};
  for (const bad of [{round:2},{round:'5'},{excludeFollowed:true},{roundPlans:[]},{roundPlans:{all:{}}},
    {roundPlans:{'2':{...settings.roundPlans['2'],waitHours:-1}}},{roundPlans:{'4+':{...settings.roundPlans['2'],mode:'sequence'}}}]) {
    assert.throws(()=>followupSettings({...settings,...bad}));
  }
  assert.deepEqual(service.save({...cfg,settings}).settings,settings);
  assert.deepEqual(createFollowups(options).config().settings,settings);
  const {items:rows} = await service.sync();
  const keys = [rows[0].key];
  await assert.rejects(service.preview({keys,settings}),/跟进轮次/);
  for (let i=1;i<=5;i++) {
    const row = (await service.sync()).items[0];
    assert.equal(row.nextRound,i);
    const round = i < 4 ? String(i) : '4+';
    const p = await service.preview({keys:[row.key],settings:{...settings,round,templates:['第'+i+'次']}});
    assert.equal(p.round,round);
    assert.equal(p.count,1);
    assert.equal(p.entries[0].messages[0],i === 2 ? '二次跟进' : '第'+i+'次');
    const result = await service.next(service.start({token:p.token,confirm:true}));
    assert.equal(result.entries[0].round,i);
    advance(50*hour);
  }
  const row = (await service.sync()).items[0];
  const p = await service.preview({keys:[row.key],settings:{...settings,round:'4+',templates:['最后一轮']}});
  saveFollowupHistory(env,items[0],{...followupHistory(env,items[0]),rounds:6});
  const result = await service.next(service.start({token:p.token,confirm:true}));
  assert.equal(result.entries[0].status,'skipped');
  assert.match(result.entries[0].reason,/已变化/);
});

test('全部轮次对每位 HR 分别应用等待时间、组合模板和 AI 授权，只发图不调用模型',async t=>{
  const seen = [];
  const f = setup(t,[1,2,3].map(i=>conversation(raw(i))),{generate:async job=>{seen.push(job.company);return '想进一步了解岗位职责。';}});
  const {service,home,items,env,plan,advance} = f;
  const dir = join(home,'chats','followups');
  mkdirSync(dir,{recursive:true});
  for (const rounds of [1,2]) writeFileSync(join(dir,recruiterKey(items[rounds])+'.json'),
    JSON.stringify({pending:false,rounds,hashes:Array(rounds).fill('a'.repeat(64)),time:items[rounds].time}));
  const plans = {roundPlans:{'2':{mode:'sequence',waitHours:48,templates:['您好，{公司}','还在招聘吗？']},
    '3':{mode:'ai',waitHours:72,templates:['第三轮']}}};
  const img = await plan(plans,{imageOnly:true,imageId:picture(env)});
  assert.equal(img.count,1);
  assert.deepEqual(seen,[]);
  env.DEEPSEEK_API_KEY='test-only';
  await assert.rejects(plan(plans),/主动生成/);
  const p = await plan(plans,{generateAI:true});
  assert.equal(p.count,1);
  assert.deepEqual(seen,[]);
  advance(36*hour);
  const ready = await plan(plans,{generateAI:true});
  assert.equal(ready.count,4);
  assert.deepEqual(ready.entries.map(e=>e.waitHours),[24,48,72]);
  assert.deepEqual(ready.entries[1].messages,['您好，公司2','还在招聘吗？']);
  assert.deepEqual(seen,['公司3']);
  let r = service.start({token:ready.token,confirm:true});
  for (let i=0;i<4;i++) {r=await service.next(r); advance(10000);}
  assert.deepEqual((await service.sync()).items.map(e=>e.nextRound),[2,3,4]);
});

test('每家公司限一位按后端公司名校验，兼容全角、空格和英文大小写，允许同一人发组合',async t => {
  const items = ['ＡＢ 科技','ab科技','AB科技杭州','星河'].map((company,i) => ({...conversation(raw(i+1)),company}));
  const {service,plan,advance,sent} = setup(t,items);
  const cfg = service.config();
  assert.throws(() => followupSettings({...cfg.settings,onePerCompany:1}),/每家公司/);
  assert.equal((await plan()).count,4);
  const settings = {...cfg.settings,onePerCompany:true,mode:'sequence'};
  assert.equal(service.save({...cfg,settings}).settings.onePerCompany,true);
  const {items:rows} = await service.sync();
  assert.deepEqual(rows.map(e=>e.companyKey),['ab科技','ab科技','ab科技杭州','星河']);
  const keys = rows.map(e=>e.key);
  await assert.rejects(service.preview({keys,settings,onePerCompany:false}),/每家公司/);
  const p = await service.preview({keys:keys.slice(1),settings});
  assert.equal(p.onePerCompany,true);
  assert.equal(p.count,6);
  let r = service.start({token:p.token,confirm:true,keys});
  for (let i=0;i<6;i++) { r = await service.next(r); advance(10000); }
  assert.deepEqual(sent.map(e=>e[0]),['ab科技','ab科技','AB科技杭州','AB科技杭州','星河','星河']);
});

test('排除已跟进只允许继续本轮文字和图片，图片记录也会拦截下一轮', async t => {
  for (const imageOnly of [false,true]) {
    const { service, env, plan, advance, sent } = setup(t);
    const imageId = picture(env);
    const p = await plan({mode:'sequence',excludeFollowed:true},{imageId,imageOnly});
    let r = service.start({token:p.token,confirm:true,imageId});
    for (let i=0;i<p.count;i++) { r = await service.next(r); advance(10000); }
    assert.equal(r.state,'done');
    assert.equal(sent.length,imageOnly ? 1 : 3);
    assert.equal(sent.at(-1)[1],'[图片]');
    assert.equal((await plan({waitHours:0,templates:['全新文案'],excludeFollowed:true})).count,0);
  }
});

test('同步或预览后其他任务留下跟进记录，预览或实际发送前跳过', async t => {
  for (const when of ['sync','preview','reserve']) {
    let inject;
    const f = setup(t,undefined,{deliver:async ({reserve}) => { inject(); reserve(); assert.fail('不应发送'); }});
    inject = () => saveFollowupHistory(f.env,f.items[0],{hashes:['a'.repeat(64)],pending:false});
    const {items} = await f.service.sync();
    if (when === 'sync') inject();
    const p = await f.service.preview({keys:[items[0].key],settings:{...f.service.config().settings,excludeFollowed:true}});
    if (when === 'sync') { assert.equal(p.token,null); continue; }
    if (when === 'preview') inject();
    const r = await f.service.next(f.service.start({token:p.token,confirm:true}));
    assert.equal(r.entries[0].status,'skipped');
    assert.match(r.entries[0].reason,/跟进记录已变化/);
    assert.equal(r.quota.used,0);
  }
});
test('按发起人筛选时，组合文字及图片逐条复核，异常时不会占用下一条或发送给其他人',async t=>{
  for (const imageOnly of [true,false]) {
    const item = { ...conversation(raw(1)), initiator:'me' };
    const steps = [];
    const { service, env, plan, advance } = setup(t,[item],{
      deliver:async ({initiator,expected,image,text,reserve})=>{
        steps.push([initiator,!!image]);
        const current = { ...expected, initiator:image ? 'hr' : 'me' };
        expectLatest([current],expected,{initiator});
        reserve();
        return {...expected,mid:'new'+steps.length,lastMsg:text};
      },
    });
    const imageId = picture(env);
    const p = await plan({initiator:'me',mode:'sequence'},{imageId,imageOnly});
    let r = service.start({token:p.token,confirm:true,imageId});
    for (let i=0;i<p.count;i++) {
      r = await service.next({...r,initiator:'any'});
      advance(10000);
    }
    assert.deepEqual(steps,imageOnly ? [['me',true]] : [['me',false],['me',false],['me',true]]);
    assert.equal(r.entries[0].status,'skipped');
    assert.match(r.entries[0].reason,/发起人/);
    assert.equal(r.quota.used,imageOnly ? 0 : 2);
  }
});
test('跟进可只发图片，不生成 AI 文案，确认绑定预览版本，全流程禁止重复',async t=>{
  const {service,env,sent,plan} = setup(t);
  const imageId = picture(env);
  const p = await plan({mode:'ai',templates:[]},{imageId,imageOnly:true});
  assert.equal(p.count,1);
  assert.equal(p.entries[0].hasImage,true);
  assert.deepEqual(p.entries[0].messages,[]);
  assert.throws(()=>service.start({token:p.token,confirm:true}),/核对图片/);
  const job = service.start({token:p.token,confirm:true,imageId});
  assert.equal((await service.next(job)).state,'done');
  assert.deepEqual(sent,[['公司1','[图片]']]);
  const second = await plan({waitHours:0},{imageId});
  assert.equal(second.count,0);
  assert.match(second.entries[0].reason,/尝试/);
});
test('组合文字完成后按跟进间隔追加一张图片，删除图片后停止',async t=>{
  for (const removed of [true,false]) {
    const {service,env,advance,sent,plan} = setup(t);
    const imageId = picture(env);
    const p = await plan({mode:'sequence',templates:['第一条','第二条']},{imageId});
    assert.equal(p.count,3);
    let job = service.start({token:p.token,confirm:true,imageId});
    for (const n of [1,2]) {
      job = await service.next(job);
      assert.equal(job.entries[0].confirmed,n);
      assert.equal(job.entries[0].total,3);
      assert.equal((await service.next(job)).entries[0].confirmed,n);
      advance(10000);
    }
    if (removed) removeResumeImage(env,imageId);
    job = await service.next(job);
    assert.equal(job.state,removed ? 'stopped' : 'done');
    assert.deepEqual(sent.map(x=>x[1]),removed ? ['第一条','第二条'] : ['第一条','第二条','[图片]']);
  }
});

test('已核实的 HR 卡片在已回复和需人工中可见，即便允许普通回复也不会入选',async t => {
  const incoming = raw(1,{incoming:true,text:''});
  const item = conversation(incoming);
  assert.equal(item.direction,'unknown');
  assert.equal(item.checkCard,true);
  const verified = {card:'resume',replyHistory:'replied'};
  for (const other of [raw(2,{text:''}),{...incoming,lastTS:start},{...incoming,filtered:true},
    {...incoming,lastMessageInfo:{}},{...incoming,lastMsg:'与摘要不一致'}]) {
    assert.equal(withVerifiedCard(conversation(other),verified).direction,'unknown');
  }
  assert.equal(withVerifiedCard(item,{card:'resume',replyHistory:'unknown'}).direction,'unknown');
  const items = [withVerifiedCard(item,verified),
    withVerifiedCard(conversation(raw(2,{incoming:true,text:''})),{...verified,card:'contact'}),
    conversation(raw(3,{incoming:true,text:'方便交换一下电话吗？'}))];
  const {service,plan,sent} = setup(t,items);
  const sync = await service.sync();
  assert.ok(sync.items.every(e=>e.direction==='incoming' && e.reason));
  assert.match(sync.items[0].reason,/索要附件简历/);
  assert.match(sync.items[1].reason,/交换联系方式/);
  assert.equal((await plan({}, {includeReplies:true})).count,0);
  await assert.rejects(plan({}, {neverRepliedOnly:true}),/曾回复/);
  assert.equal(sent.length,0);
});

test('方向只能由匹配的消息标识确定，未读、敏感、未知或存在歧义的会话不可发送', async t => {
  const outgoing = raw(1);
  const entries = [outgoing, raw(2, { incoming:true, text:'可以聊聊。' }), raw(3, { incoming:true, text:'能安排面试吗？' }),
    raw(4, { incoming:true, text:'发我一份简历' }), { ...raw(5), unreadMsgCount:1 }, { ...raw(6), lastTS:start },
    { ...raw(7), filtered:true }, raw(8, { time:start - hour }), raw(9), { ...raw(10), encryptBossId:'private-9' }];
  const { service, plan } = setup(t, entries.map(conversation));
  const s = await service.sync();
  assert.deepEqual(s.items.map(e => e.direction).slice(0, 2), ['outgoing', 'incoming']);
  assert.equal(s.items[5].direction, 'unknown');
  assert.ok(!JSON.stringify(s).includes('private-'));
  assert.equal((await plan()).count, 1);
  assert.equal((await plan({ waitHours:0 }, { includeReplies:true })).count, 3);
  assert.throws(() => expectLatest([conversation(raw(1, { incoming:true }))], conversation(outgoing)), FollowupSkip);
  assert.throws(() => expectLatest([conversation(outgoing), conversation(outgoing)], conversation(outgoing)), FollowupSkip);
});

test('预览和确认不发消息，组合按人逐条执行，重复请求、最短间隔和暂停均受约束', async t => {
  const { service:f, plan, sent, advance, env } = setup(t, [1,2].map(i => conversation(raw(i))));
  const p = await plan({ mode:'sequence', templates:['想了解{公司}的招聘进度。','还需要补充材料吗？'], intervalSeconds:3 });
  assert.equal(p.count, 4);
  assert.throws(() => f.start({ token:p.token, confirm:'true' }));
  const r = f.start({ token:p.token, confirm:true });
  assert.equal(f.config().activeRunId, r.runId);
  assert.equal(sent.length, 0);
  const one = await f.next(r);
  assert.equal(one.entries[0].confirmed, 1);
  await assert.rejects(f.next(r), /失效/);
  assert.equal((await f.next(one)).delayMs, 3000);
  f.control({ runId:r.runId, action:'pause' });
  await assert.rejects(f.next(one));
  advance(3000);
  let state = f.control({ runId:r.runId, action:'resume' });
  for (let i = 0; i < 3; i++) { state = await f.next(state); advance(3000); }
  assert.equal(state.state, 'done');
  assert.equal(state.quota.used, 4);
  assert.equal(f.config().activeRunId, null);
  assert.deepEqual(sent, [['公司1','想了解公司1的招聘进度。'],['公司1','还需要补充材料吗？'],
    ['公司2','想了解公司2的招聘进度。'],['公司2','还需要补充材料吗？']]);
  assert.equal((await plan({ waitHours:0, templates:['想了解 {公司} 的招聘进度。'] })).count, 0);
  const log = followupHistory(env,conversation(raw(1)));
  assert.equal(log.hashes.length, 2);
  assert.equal(log.pending, false);
  assert.ok(!JSON.stringify(log).includes('公司1'));
});

test('旧版消息上限不截断跟进组合，使用保存的跟进间隔，超出旧上限继续统计', async t => {
  const { service, plan, env, home, advance, sent } = setup(t, [1,2].map(i => conversation(raw(i))));
  const settings = service.config().settings;
  assert.equal(settings.intervalSeconds,10);
  writeFileSync(join(home,'followups.json'),JSON.stringify({ ...settings, dailyLimit:1, intervalSeconds:3 }));
  assert.deepEqual(service.config().settings,{ ...settings, intervalSeconds:3 });
  recordReplyUsage(90, env, start);
  const p = await plan({ mode:'sequence' });
  assert.equal(p.count, 4);
  assert.deepEqual(p.quota,{used:90});
  let run = service.start({ token:p.token, confirm:true });
  for (let i=0; i<4; i++) {
    if (i) {
      advance(2999);
      assert.equal((await service.next(run)).delayMs,1);
      assert.equal(sent.length,i);
      advance(1);
    }
    run = await service.next(run);
  }
  assert.equal(run.state, 'done');
  assert.equal(run.quota.used, 94);
  assert.equal(sent.length,4);
});

test('跨批预览保留顺序，重新核实跟进和工作台进度，批次之间让出事件循环',async t=>{
  const f=setup(t,Array.from({length:403},(_,i)=>conversation(raw(i+1))));
  const jobs=f.items.map(e=>({id:e.jobId,status:'applied',company:e.company,title:'开发',updatedAt:'2026-02-10'}));
  const rows=listWorkbench(f.env,jobs);
  const {items}=await f.service.sync({all:true});
  saveWorkbench(f.env,{...rows[199],stage:'r3'},()=>jobs);
  const changed = new Promise(resolve=>setImmediate(()=>{
    saveFollowupHistory(f.env,f.items[402],{pending:false,hashes:['a'.repeat(64)]});
    resolve();
  }));
  const result=await f.service.preview({keys:items.map(e=>e.key),background:true,settings:f.service.config().settings});
  await changed;
  assert.deepEqual(result.entries.map(e=>e.key),items.map(e=>e.key));
  assert.match(result.entries[199].reason,/工作台.*三面/);
  assert.match(result.entries[402].reason,/跟进记录|已排除/);
  assert.equal(result.count,401);
  assert.deepEqual(f.sent,[]);
});

test('工作台在同步、预览、执行前以及实际发送前拦截新进展，手动录入不影响同名 BOSS 岗位',async t=>{
  let beforeReserve;
  const f=setup(t,[1,2,3,4,5].map(i=>conversation(raw(i))),{
    deliver:async ({expected,reserve,text})=>{
      if(expected.jobId==='job-4') beforeReserve();
      reserve();
      f.sent.push(expected.jobId);
      return {...expected,mid:'ok',lastMsg:text,direction:'outgoing'};
    },
  });
  const jobs=f.items.map(e=>({id:e.jobId,status:'applied',company:e.company,title:'开发',updatedAt:'2026-02-10'}));
  const rows=listWorkbench(f.env,jobs);
  const mark=(index,stage)=>saveWorkbench(f.env,{...rows[index],stage},()=>jobs);
  mark(0,'exam');
  const synced=await f.service.sync();
  assert.match(synced.items[0].reason,/工作台.*笔试/);
  mark(1,'r2');
  const preview=await f.service.preview({keys:synced.items.slice(1).map(e=>e.key),settings:f.service.config().settings});
  assert.match(preview.entries[0].reason,/工作台.*二面/);
  const run=f.service.start({token:preview.token,confirm:true});
  mark(2,'offer');
  beforeReserve=()=>mark(3,'failed');
  saveWorkbench(f.env,{...rows[4],key:'manual-9f9c7487-9c8b-43c7-a213-c07bb239a829',stage:'r3'},()=>jobs);
  const a=await f.service.next(run);
  const b=await f.service.next(a);
  const c=await f.service.next(b);
  assert.deepEqual(c.entries.map(e=>e.status),['skipped','skipped','skipped','sent']);
  assert.deepEqual(f.sent,['job-5']);
  assert.equal(workbenchBlock(f.env,'job-5'),'');
  saveWorkbench(f.env,{...rows[4],archived:true},()=>jobs);
  assert.match(workbenchBlock(f.env,'job-5'),/已归档/);
  withDatabase(f.env,db => {
    if (db) db.prepare('DELETE FROM workbench_events WHERE id=?').run(rows[4].key);
    else writeFileSync(join(f.home,'workbench',rows[4].key+'.json'),'{');
  });
  assert.match(workbenchBlock(f.env,'job-5'),/无法核实/);
});

test('预览后有新消息或本地已标记面试时跳过，不能在请求里替换文案或收件人', async t => {
  const { items, service, begin, sent, env } = setup(t, [1,2,3].map(i => conversation(raw(i))));
  const r = await begin({ templates:['请问{公司}目前还在招聘吗？'] });
  items[0] = conversation(raw(1, { incoming:true, text:'好的' }));
  markJobStatus(['job-2'],'interview',{env});
  const first = await service.next(r);
  const second = await service.next(first);
  const last = await service.next({ ...second, text:'其他内容', company:'另一家公司' });
  assert.deepEqual(last.entries.map(e => e.status), ['skipped','skipped','sent']);
  assert.deepEqual(sent, [['公司3','请问公司3目前还在招聘吗？']]);
});

test('发送前停止或会话变化不计数，并发请求不会重复占用', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { begin, service:f, env } = setup(t, undefined, { deliver:async ({ reserve }) => { await gate; reserve(); } });
  const r = await begin();
  const pending = f.next(r);
  await assert.rejects(f.next(r), /正在执行/);
  f.control({ ...r, action:'stop' });
  release();
  const result = await pending;
  assert.equal(result.state, 'stopped');
  assert.equal(getDailyUsage(env, start).replies, 0);
});

test('点击后回执不确定时全批停止，重启后仍保留待核实标记', async t => {
  const { begin, service:f, options } = setup(t, [1,2].map(i => conversation(raw(i))), {
    deliver:async ({ reserve, expected }) => { reserve(); return expected; },
  });
  const r = await f.next(await begin());
  assert.equal(r.state, 'stopped');
  assert.equal(r.quota.used, 1);
  assert.deepEqual(r.entries.map(e => e.status), ['pending','waiting']);
  const fresh = createFollowups(options);
  const sync = await fresh.sync();
  assert.match(sync.items[0].reason, /待核实/);
  assert.equal(sync.items[1].reason, '');
  await assert.rejects(f.next(r));
});

test('旧 CLI 回复、旧列表、过期预览、配置冲突及无效模板均被拦截', async t => {
  const { service:f, plan, env, advance } = setup(t);
  const file = replyLogFile(env);
  mkdirSync(dirname(file), { recursive:true });
  writeFileSync(file, JSON.stringify({ bossName:'招聘者1', company:'公司1', text:'之前发过了。' }) + '\n');
  assert.equal((await plan({ templates:['之前 发过了。'] })).token, null);
  const c = f.config();
  const saved = f.save({ ...c, settings:{ ...c.settings, mode:'random', waitHours:2 } });
  assert.equal(saved.settings.waitHours, 2);
  assert.throws(() => f.save(c), /其他窗口/);
  for (const changes of [{ templates:['相同','相 同'] }, { intervalSeconds:2 }, { intervalSeconds:61 }, { waitHours:null },
    { mode:'sequence', templates:['仅一条'] }, { templates:['https://example.com'] }]) {
    assert.throws(() => followupSettings({ ...c.settings, ...changes }));
  }
  const old = await f.sync();
  const p = await plan();
  advance(11 * 60000);
  assert.throws(() => f.start({ token:p.token, confirm:true }));
  await assert.rejects(f.preview({ keys:[old.items[0].key], settings:c.settings }), /失效/);
});

test('AI 仅在主动生成时收到岗位、城市和公司，已回复的会话不会调用模型', async t => {
  const seen = [];
  const { env, plan, sent } = setup(t, [conversation(raw(1)), conversation(raw(2, { incoming:true, text:'你好' }))], {
    generate:async job => { seen.push(job); return '请问入职后会参与哪些项目？'; },
  });
  await assert.rejects(plan({ mode:'ai' }, { generateAI:true }));
  env.DEEPSEEK_API_KEY = 'test-only';
  await assert.rejects(plan({ mode:'ai' }));
  const p = await plan({ mode:'ai' }, { generateAI:true, includeReplies:true });
  assert.equal(p.count, 1);
  assert.equal(sent.length, 0);
  assert.deepEqual(seen, [{ title:'', company:'公司1', city:'' }]);
  const msg = await generateFollowup({ ...seen[0], resume:'私人简历', lastMsg:'私密消息', bossName:'招聘者' }, env, async (_, request) => {
    assert.deepEqual(JSON.parse(JSON.parse(request.body).messages[1].content), seen[0]);
    return { ok:true, json:async () => ({ choices:[{ finish_reason:'stop', message:{ content:'想了解岗位情况。' } }] }) };
  });
  assert.equal(msg, '想了解岗位情况。');
});

test('跟进仅在比对网页时还原一层间隔号和 &，仍核对消息编号、未读和原始记录', () => {
  const item = conversation(raw(1, { text:'西安&middot;校招，应届&amp;实习' }));
  const displayed = '西安·校招，应届&实习';
  const el = (props = {}) => ({ dataset:{}, isConnected:true, closest:() => null, querySelector:() => null,
    getBoundingClientRect:() => ({ width:1, height:1 }), ...props });
  const label = innerText => ({innerText});
  const names = {children:[item.bossName,item.company,'',item.bossTitle].map(label)};
  const preview = label(displayed), message = label(displayed), badge = label('');
  let opened = 0;
  const friend = el({ parentElement:{__vue__:{source:{encryptBossId:item.bossId,encryptJobId:item.jobId,uid:item.uid}}},
    querySelector:s => ({'.name-box':names,'.last-msg-text':preview,'.notice-badge':badge})[s], click:() => opened++ });
  const row = el({dataset:{mid:item.mid},classList:{contains:s => s === 'item-myself'},
    querySelector:s => s === '.text-content' ? message : null});
  const editor = el({textContent:''}), send = el({innerText:'发送',click:() => assert.fail('核对时不应点击发送')});
  const position = {innerText:'Java 开发 电商',textContent:'Java 开发  电商'};
  const root = el({ querySelector:s => s === '.base-info' ? names : s === '.position-name' ? position : null,
    querySelectorAll:s => s === '.im-list .message-item' ? [row] : s.includes('#chat-input') ? [editor] :
      s === '.chat-editor button.btn-send' ? [send] : [] });
  const document = el({querySelectorAll:s => s.includes('.friend-content') ? [friend] : s === '.chat-conversation' ? [root] : []});
  const context = {document,location:new URL('https://www.zhipin.com/web/geek/chat'),getComputedStyle:() => ({})};
  const phase = (action, target = item, parts = ['下一条']) =>
    runInNewContext(chatExpression(target,action,parts),context).status;
  assert.equal(phase('open'),'opened');
  assert.equal(phase('inspect'),'ready');
  assert.equal(phase('inspect',{...item,title:'Java 开发  电商'}),'ready');
  assert.equal(phase('inspect',{...item,title:'Java 开发  金融'}),'missing');
  position.textContent = 'Java 开发 电商';
  assert.equal(phase('inspect',{...item,title:'Java 开发  电商'}),'missing');
  position.textContent = 'Java 开发  电商';
  position.innerText = 'Java 开发';
  assert.equal(phase('inspect',{...item,title:'Java 开发  电商'}),'missing');
  assert.equal(phase('inspect',item,[displayed]),'changed');
  row.dataset.mid = 'different';
  assert.equal(phase('inspect'),'changed');
  row.dataset.mid = item.mid;
  message.innerText = '另一条消息';
  assert.equal(phase('inspect'),'changed');
  message.innerText = item.lastMsg;
  assert.equal(phase('inspect'),'ready');
  assert.equal(phase('open',{...item,lastMsg:'西安&amp;middot;校招，应届&amp;实习'}),'changed');
  assert.equal(phase('open',{...item,uid:item.uid+1}),'missing');
  badge.innerText = '1';
  assert.equal(phase('open'),'changed');
  badge.innerText = '';
  preview.innerText = displayed + '？';
  assert.equal(phase('open'),'changed');
  assert.equal(opened,1);
  assert.throws(() => expectLatest([{...item,lastMsg:displayed}],item), FollowupSkip);
});

test('实测页面回归：只忽略已知 PK 卡，按钮未启用不点击，启用后只点击一次并核对送达', () => {
  const item = conversation(raw(1)), text = '请问目前还在招聘吗？';
  const element = (props = {}) => ({ dataset:{}, isConnected:true, getBoundingClientRect:() => ({ width:1, height:1 }),
    closest:() => null, querySelector:() => null, getAttribute:() => null, ...props });
  const label = innerText => ({ innerText });
  const info = { children:[item.bossName, item.company, '', item.bossTitle].map(label) };
  const friend = element({ querySelector:sel => sel === '.name-box' ? info : null });
  let clicks = 0, disabled = true;
  const btn = element({ innerText:'发送', classList:{ contains:s => s === 'disabled' && disabled }, click:() => clicks++ });
  const editor = element({ textContent:'', focus() {}, dispatchEvent:e => { if (e.type === 'keyup') disabled = !editor.textContent; } });
  const row = (mid, msg, card) => element({
    dataset:{ mid }, classList:{ contains:s => s === (card ? 'item-friend' : 'item-myself') },
    querySelector:sel => ({ '.text-content':msg && label(msg), '.message-status':label('送达'),
      '.articles-center .message-card-top-title':card && label(card) })[sel],
  });
  const log = [row(item.mid, item.lastMsg), row('card', '', '邀请投递简历')];
  const root = element({ querySelector:sel => sel === '.base-info' ? info : null,
    querySelectorAll:sel => sel === '.im-list .message-item' ? log : sel.includes('#chat-input') ? [editor] : [btn] });
  const document = element({ querySelectorAll:sel => sel.includes('.friend-content') ? [friend] :
    sel === '.chat-conversation' ? [root] : [] });
  class Event { constructor(type) { this.type = type; } }
  const ctx = { document, location:new URL('https://www.zhipin.com/web/geek/chat'), getComputedStyle:() => ({}), Event, KeyboardEvent:Event };
  const phase = name => runInNewContext(chatExpression(item, name, [text], text), ctx);
  assert.equal(phase('inspect').status, 'changed');
  log[1] = row('card', '', '你与该职位竞争者PK情况');
  assert.equal(phase('inspect').status, 'ready');
  const full = info.children;
  const compact = [item.bossName,item.bossTitle].map((s,i) => ({innerText:s,
    classList:{contains:k => k === ['name-content','base-title'][i]}}));
  root.querySelector = sel => sel === '.base-info' ? {children:compact} : null;
  assert.equal(phase('inspect').status,'ready');
  info.children = [full[0], label('另一家公司'), ...full.slice(2)];
  assert.equal(phase('inspect').status,'missing');
  info.children = full;
  compact[1].innerText = '另一职务';
  assert.equal(phase('inspect').status,'missing');
  root.querySelector = sel => sel === '.base-info' ? info : null;
  editor.textContent = '用户自己写的草稿';
  assert.equal(phase('stage').status, 'draft');
  assert.equal(editor.textContent, '用户自己写的草稿');
  editor.textContent = '';
  assert.equal(phase('stage').status, 'staged');
  assert.equal(phase('check').status, 'disabled');
  assert.equal(phase('send').status, 'disabled');
  assert.equal(clicks, 0);
  assert.equal(phase('update').status, 'updated');
  assert.equal(phase('check').status, 'enabled');
  assert.equal(phase('send').status, 'clicked');
  assert.notEqual(phase('send').status, 'clicked');
  assert.equal(clicks, 1);
  assert.equal(phase('receipt').status, 'waiting');
  ctx.window={ChatWebsocket:{client:{isConnected:()=>true}}};
  assert.equal(phase('receipt-baseline').status,'changed');
  editor.textContent='';
  assert.equal(phase('receipt-baseline').status,'unchanged');
  ctx.window.ChatWebsocket.client.isConnected=()=>false;
  assert.equal(phase('receipt-baseline').status,'changed');
  ctx.window.ChatWebsocket.client.isConnected=()=>true;
  log.push(row('new', text));
  assert.equal(phase('receipt-baseline').status,'changed');
  assert.equal(phase('receipt').mid, 'new');
});
