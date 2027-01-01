import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { classifyNotice, WATCH_NOTICES_EXPR } from '../src/core/platform-notice.mjs';
import { checkLateNotice, contactGuard, PAUSE_REASON } from '../src/core/contact-guard.mjs';
import { detectRiskState, getDailyUsage, PAGE_RISK_EXPR, recordGreetUsage, recordPlatformNotice } from '../src/core/safety.mjs';
import { mismatchText } from './fixtures/notice-replay.mjs';

const url = 'https://www.zhipin.com/job_detail/example.html';
const local = t => {
  const dir = mkdtempSync(join(tmpdir(),'boss-alerts-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return {BOSS_JOB_HOME:dir};
};

test('次数从平台文案读取，区分提醒、剩最后一次、本次最后及当日已满', () => {
  for (const [s,kind,count] of [
    ['今天已经投了120份','reminder',120],
    ['今日已投递 87 份简历，仍可继续','reminder',87],
    ['今天你已和 １２５ 位 BOSS 沟通，即将达到今日沟通上限','reminder',125],
    ['今日主动沟通人数为36人，还可沟通10人','reminder',36],
    ['今天沟通量已达42人，建议先看看回复','reminder',42],
    ['你今天发起的沟通已达62次','reminder',62],
    ['今天最多可沟通120位BOSS，还可沟通30位','reminder'],
    ['今日还剩最后一次沟通机会','reminder'],
    ['这是今天最后一次沟通机会','last'],
    ['本次是最后1次投递','last'],
    ['今日已投递150份，今天不能再投递','limit',150],
    ['今日已发起沟通12次，今日沟通次数已用完','limit',12],
    ['今天不能再主动沟通了','limit'],
    ['今天你已主动向150位BOSS打招呼，不能再投了','limit',150],
    ['今日主动沟通人数用完','limit'],
    ['今日沟通剩余次数为0次','limit'],
    ['您今天已与150位BOSS沟通，还剩0次沟通机会哦','limit',150],
    ['今日沟通机会已经用完了','limit'],
    ['超过今日打招呼次数限制','limit'],
    ['今天最后一次沟通已用完，今天不可再投','limit'],
    ['开通会员可增加沟通机会','unknown'],
    ['今日已投递123份，付费解锁更多','unknown'],
    ['120 / 150','unknown'],
    ['年龄已满18岁，具备良好的团队沟通能力','unknown'],
    ['今日招聘最后一个实习生，请及时联系','unknown'],
  ]) {
    const got = classifyNotice(s);
    assert.equal(got.kind,kind,s);
    assert.equal(got.count,count,s);
  }
  assert.equal(detectRiskState({body:'今日已沟通36人，即将达到今日沟通上限'}).risk,false);
  assert.equal(detectRiskState({body:'请完成验证',live:[{text:'今日已沟通120人'}]}).type,'captcha');
});

test('平台观察和本机尝试相互独立，后续提示没有数字时不外推，跨日自动清空', t => {
  const env = local(t), now = Date.UTC(2026,11,18,6);
  recordGreetUsage(6,env,now);
  recordPlatformNotice({kind:'reminder',count:97},env,now);
  recordGreetUsage(10,env,now);
  recordPlatformNotice({kind:'limit'},env,now+5000);
  const usage = getDailyUsage(env,now+5000);
  assert.equal(usage.greets,16);
  assert.deepEqual(usage.platform,{kind:'limit',count:97,at:now+5000,countAt:now});
  assert.equal(getDailyUsage(env,now+86400000).platform,undefined);
});

function browser(t, { jd = '', footer = '' } = {}) {
  const env = local(t), dialogs = [], clicks = [], reports = [];
  let fire;
  const visible = {getBoundingClientRect:()=>({left:0,top:0,width:80,height:20}),closest:()=>null};
  const show = (text,labels=['知道了'],modal=true) => {
    const actions = labels.map(innerText => ({...visible,innerText,matches:()=>false,
      click() { clicks.push(innerText); dialogs.length = 0; fire(); }}));
    dialogs.push({...visible,innerText:text,matches:()=>modal,contains:()=>false,querySelector:()=>null,
      querySelectorAll:sel=>sel.startsWith('button') ? actions : []});
    fire();
  };
  const context = {
    location:new URL(url), getComputedStyle:()=>({visibility:'visible'}),
    document:{body:{innerText:['岗位说明',jd,footer].join('\n')},
      querySelector:selector => selector === '.job-sec-text' && jd ? {innerText:jd} : null,
      querySelectorAll:()=>dialogs},
    MutationObserver:class { constructor(cb) {fire=cb;} observe(){} disconnect(){} },
    setTimeout:()=>1,clearTimeout:()=>{},
  };
  const evaluate = async (_,script) => runInNewContext(script,context,{timeout:1000});
  runInNewContext(WATCH_NOTICES_EXPR,context);
  const cdp = {send:async method=>{ assert.equal(method,'Page.captureScreenshot'); return {data:'dGVzdA=='}; }};
  const make = (verify=async()=>{}) => contactGuard({env,url,cdp,evaluate,wait:async()=>{},verify,
    onNotice:entry=>reports.push(entry.kind)});
  return {env,show,clicks,reports,dialogs,make,cdp,evaluate,read:()=>evaluate(null,PAGE_RISK_EXPR)};
}

test('招聘名额已满不是账号沟通上限，长 JD 不干扰点击前和翻页前检查',async t=>{
  const jd = '仅开放 2027 届及以上同学投递，26 届名额已满，请勿投递！\n' + '岗位职责和要求'.repeat(120);
  const b = browser(t,{jd}), page = await b.read();
  assert.equal(detectRiskState(page).risk,false);
  await b.make().check(page,'before');
  await checkLateNotice(b.cdp,b.env,b.evaluate,async()=>{});
  assert.deepEqual(b.clicks,[]);
  assert.equal(getDailyUsage(b.env).platform,undefined);
  const outside = browser(t,{jd,footer:'今日主动沟通人数已达到上限'});
  assert.equal(detectRiskState(await outside.read()).type,'daily_limit');
});

test('岗位正文不掩盖平台实时或短暂限额提示、登录和安全验证',async t=>{
  const jd = '26 届名额已满，请勿投递！';
  const b = browser(t,{jd});
  b.show('今日主动沟通人数已达上限',[],false);
  assert.equal(detectRiskState(await b.read()).type,'daily_limit');
  b.dialogs.length = 0;
  await assert.rejects(b.make().check(await b.read(),'before'),/上限/);
  assert.equal(getDailyUsage(b.env).platform.kind,'limit');
  for (const [text,type] of [['请完成安全验证','captcha'],['请先登录','login_required']]) {
    const blocked = browser(t,{jd:jd + '\n' + text});
    assert.equal(detectRiskState(await blocked.read()).type,type);
  }
});

test('工作经历不匹配只接受原岗点击后的单一拒绝弹窗，文案、按钮或回执有混淆仍暂停',async t=>{
  const b=browser(t);
  b.show(mismatchText,['个人中心']);
  const state=await b.read(), info=state.live[0];
  for (const patch of [
    {watching:false}, {href:url.replace('example','other')}, {hasComposer:true}, {label:'继续沟通'},
    {history:[{text:'已向BOSS发送消息',receipt:true}]}, {live:[info,{text:'发送成功',modal:true}]},
    {live:[{...info,text:'工作经历不匹配'}]}, {live:[{...info,labels:['个人中心','继续沟通']}]},
    {live:[{...info,text:mismatchText+'仍可继续'}]}, {live:[{...info,labels:['好']}]},
  ]) await assert.rejects(b.make().check({...state,...patch},'clicked'),{message:PAUSE_REASON});
  for (const phase of ['before','receipt']) await assert.rejects(b.make().check(state,phase),{message:PAUSE_REASON});
  await assert.rejects(checkLateNotice(b.cdp,b.env,b.evaluate,async()=>{}),{message:PAUSE_REASON});
  assert.equal(await b.make().check({...state,live:[],history:[info],body:mismatchText},'clicked'),undefined);
  assert.deepEqual(b.clicks,[]);
  assert.deepEqual(b.reports,[]);
});

test('复核经历不匹配时若原按钮、观察器或账号变化则不放行，验证和沟通上限仍优先',async t=>{
  const b=browser(t);
  b.show(mismatchText,['个人中心']);
  const state=await b.read();
  const check=(patch,verify=async()=>{})=>contactGuard({...b,url,verify,wait:async()=>{},
    evaluate:async()=>({...state,ready:true,hasJd:true,found:true,label:'立即沟通',isFriend:'0',...patch})}).check(state,'clicked');
  for (const patch of [{isFriend:'1'},{label:'继续沟通'},{observedSince:state.observedSince+1},
    {href:url.replace('example','other')},{live:[]},{hasComposer:true},{found:false},
    {history:[{text:'已向BOSS发送消息',receipt:true}]}]) {
    await assert.rejects(check(patch),{message:PAUSE_REASON});
  }
  await assert.rejects(check({},async()=>{throw Error('账号已变化');}),/账号已变化/);
  await assert.rejects(check({body:'操作频繁，请完成验证'}),/安全验证/);
  await assert.rejects(check({body:'请先登录'}),/登录态失效/);
  await assert.rejects(check({history:[{text:'今日主动沟通人数已达上限'}]}),/上限/);
  assert.equal(getDailyUsage(b.env).platform.kind,'limit');
  assert.deepEqual(b.clicks,[]);
});

test('普通提醒只点击同一个弹窗一次，不影响下一次投递，忽略历史残影',async t=>{
  const b = browser(t), guard = b.make();
  b.show('今天已向120位BOSS发起沟通',['关闭','我知道了']);
  await guard.check(await b.read(),'clicked');
  await guard.check(await b.read(),'clicked');
  assert.deepEqual(b.clicks,['我知道了']);
  assert.deepEqual(b.reports,['reminder']);
  assert.equal(getDailyUsage(b.env).platform.count,120);
  assert.equal(guard.terminal,'');
});

test('实测的单字“好”只在明确的沟通提醒上确认，展示平台给出的剩余量并在终止时清除',async t=>{
  const b=browser(t), guard=b.make();
  b.show('温馨提示\n\n您今天已与120位BOSS沟通，还剩30次沟通机会哦\n\n好',['好']);
  await guard.check(await b.read(),'clicked');
  assert.deepEqual(b.clicks,['好']);
  const hint=getDailyUsage(b.env).platform;
  assert.equal(hint.count,120);
  assert.equal(hint.remaining,30);
  recordPlatformNotice({kind:'limit'},b.env);
  assert.equal(getDailyUsage(b.env).platform.remaining,undefined);
  b.show('请确认开通新的服务',['好']);
  await assert.rejects(guard.check(await b.read(),'clicked'),{message:PAUSE_REASON});
  assert.deepEqual(b.clicks,['好']);
});

test('BOSS 默认招呼的成功回执不触发暂停，也不点击继续沟通，另一个次数提醒单独处理',async t=>{
  const b=browser(t), guard=b.make();
  b.show('已向BOSS发送消息\n测试问候\n留在此页继续沟通',['关闭','留在此页','继续沟通']);
  await guard.check(await b.read(),'clicked');
  await checkLateNotice(b.cdp,b.env,b.evaluate,async()=>{});
  assert.deepEqual(b.clicks,[]);
  b.show('今天已向120位BOSS发起沟通',['知道了']);
  await guard.check(await b.read(),'clicked');
  assert.deepEqual(b.clicks,['知道了']);
});

test('短暂上限提示消失后仍停止，下一岗和下一页的导航前仍能发现',async t=>{
  const b = browser(t), guard = b.make();
  b.show('今日主动沟通人数已达上限',[],false);
  b.dialogs.length=0;
  await guard.check(await b.read(),'clicked');
  assert.equal(guard.terminal,'limit');
  assert.deepEqual(b.clicks,[]);
  await assert.rejects(checkLateNotice(b.cdp,b.env,b.evaluate,async()=>{}),/上限/);
});

test('两岗之间留在独立聊天页时保留手动草稿，核对晚到的上限、登录和验证提示',async t=>{
  const b=browser(t);
  const editor={textContent:'我的草稿',querySelector:()=>null};
  const context={location:new URL('https://www.zhipin.com/web/geek/chat'),
    document:{body:{innerText:''},querySelector:s=>s.includes('#chat-input')?editor:null,querySelectorAll:()=>[]}};
  const probe=async()=>runInNewContext(PAGE_RISK_EXPR,context);
  const check=()=>checkLateNotice(b.cdp,b.env,probe,async()=>{});
  assert.equal((await probe()).hasChatDraft,true);
  await assert.rejects(check(),/草稿/);
  assert.equal(editor.textContent,'我的草稿');
  editor.textContent='';
  await check();
  for (const [text,reason] of [['今日沟通机会已经用完了',/上限/],['安全验证',/验证/],['请先登录',/登录/]]) {
    context.document.body.innerText=text;
    await assert.rejects(check(),reason);
  }
  await assert.rejects(checkLateNotice(b.cdp,b.env,async()=>({href:context.location.href,
    live:[{text:'新的弹窗',modal:true,labels:['确认']}]}),async()=>{}),{message:PAUSE_REASON});
  assert.deepEqual(b.clicks,[]);
});

test('两岗间晚到的提醒也记录，过期观察器不掩盖仍可见的上限',async t=>{
  const b=browser(t);
  b.show('今天已主动沟通83次');
  await checkLateNotice(b.cdp,b.env,b.evaluate,async()=>{});
  assert.deepEqual(b.clicks,['知道了']);
  assert.equal(getDailyUsage(b.env).platform.count,83);
  b.show('今日已达到主动沟通上限');
  const state={...await b.read(),watching:false,history:[]};
  await assert.rejects(checkLateNotice(b.cdp,b.env,async()=>state,async()=>{}),/上限/);
  assert.deepEqual(b.clicks,['知道了']);
});

test('同一个窗口同时出现验证和次数提醒时，优先停止，绝不点弹窗按钮',async t=>{
  const b=browser(t);
  b.show('今日已沟通120人');
  b.show('请完成安全验证');
  await assert.rejects(b.make().check(await b.read(),'clicked'),/安全验证/);
  assert.deepEqual(b.clicks,[]);
});

test('最后一次机会只能确认本岗，已达上限时任何按钮都不能点击',async t=>{
  for (const final of [true,false]) {
    const b = browser(t), guard = b.make();
    b.show(final ? '本次是今日最后一次沟通机会' : '今日主动沟通人数已达上限',['继续沟通']);
    await guard.check(await b.read(),'clicked');
    assert.equal(guard.terminal,final ? 'last' : 'limit');
    assert.deepEqual(b.clicks,final ? ['继续沟通'] : []);
  }
});

test('陌生弹窗、多个同名按钮、付费提示和核对时被替换的按钮都暂停且保存证据',async t=>{
  for (const type of ['unknown','ambiguous','purchase','changed']) {
    const b = browser(t);
    b.show(type==='unknown' ? '完善更多信息' : type==='purchase' ? '今日沟通120次，付费解锁更多' :
      '今日已主动沟通120次',type==='ambiguous' ? ['知道了','知道了'] : ['知道了']);
    const guard=b.make(async()=>{if(type==='changed') b.dialogs[0].innerText='已被替换';});
    await assert.rejects(guard.check(await b.read(),'clicked'),{message:PAUSE_REASON});
    assert.deepEqual(b.clicks,[]);
    const files=readdirSync(join(b.env.BOSS_JOB_HOME,'logs','notices'));
    assert.ok(files.some(f=>f.endsWith('.json')) && files.some(f=>f.endsWith('.png')));
  }
});
