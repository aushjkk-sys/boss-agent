import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { INBOX_API_EXPR } from '../src/core/chat.mjs';
import { getDailyUsage, PAGE_RISK_EXPR } from '../src/core/safety.mjs';
import { LAST_REASON, LIMIT_REASON } from '../src/core/contact-guard.mjs';
import { pausedPlatformReceipt } from '../src/core/greeting-guard.mjs';
import { recruiterKey } from '../src/core/tracker.mjs';
import { join } from 'node:path';
import { contactJob, contactWithGreeting } from '../src/core/auto-contact.mjs';
import { defaultInspectDetail } from '../src/core/apply.mjs';
import { readApplicationDetail } from '../src/web/applications.mjs';

const job = { id: 'demo~A', title: 'Java 工程师', company: '示例企业', jd: '负责接口开发', city: '杭州', salary: '10-15K' };
const href = 'https://www.zhipin.com/job_detail/demo~A.html';
const initial = { found: true, hasJd: true, href, label: '立即沟通', isFriend: 'false' };
const after = { ...initial, label: '继续沟通', isFriend: 'true' };

test('导航时忽略仍在显示的上一个岗位，等到目标岗位加载', async () => {
  let reads = 0;
  const cdp = { send: async () => ({ result: { value: reads++ ? initial : { ...after, href: href.replace('~A', '~B') } } }) };
  assert.equal(await defaultInspectDetail(cdp, 3000, href), initial);
  assert.equal(reads, 2);
});

function page(overrides = {}) {
  const events = [];
  const fields = { '.job-name': job.title, '.level-list .company-name': job.company,
    '.job-sec-text': job.jd, '.text-city': job.city, '.salary': job.salary, ...overrides.fields };
  const button = {
    innerText: '立即沟通', getAttribute: key => key === 'data-isfriend' ? '0' : null,
    getBoundingClientRect: () => ({ width: 140, height: 40 }),
    click: () => events.push('click'), ...overrides.button,
  };
  const context = {
    location: new URL(overrides.href || href),
    document: {
      querySelector: selector => fields[selector] ? { innerText: fields[selector] } : null,
      querySelectorAll: selector => selector === '.btn-startchat' ? (overrides.buttons || [button]) : [],
    },
    getComputedStyle: () => ({ visibility: 'visible' }),
  };
  let reads = 0;
  const cdp = {
    send: async (method, args) => {
      assert.equal(method, 'Page.navigate');
      assert.equal(args.url, href);
      events.push('navigate');
      return {};
    },
    close: () => events.push('close'),
  };
  const options = {
    env: { BOSS_JOB_HOME: join(tmpdir(), 'boss-contact-mock-' + process.pid) },
    identity: 'test', getIdentity: async () => 'test',
    reserve: () => events.push('reserve'), connect: async () => ({ cdp, port: 1234 }),
    inspect: async () => reads++ ? after : initial, wait: async () => {},
    evaluate: async (_, expr) => runInNewContext(expr, context, { timeout: 1000 }),
    ...overrides.options,
  };
  return { events, options, fields, context, run: () => contactJob(job, options) };
}

test('按钮先出现也要等页面完成初始化，加载中不预留、不点击', async () => {
  let reads=0;
  const cdp={send:async()=>({result:{value:reads++ ? initial : {...initial,ready:false}}})};
  assert.equal(await defaultInspectDetail(cdp,3000,href),initial);
  assert.equal(reads,2);
  for (const state of ['loading','interactive','complete']) {
    const p=page();
    p.context.document.readyState=state;
    p.context.performance={getEntriesByType:()=>[{domContentLoadedEventEnd:0}]};
    if (state==='complete') assert.equal(await p.run(),'contacted');
    else {
      await assert.rejects(p.run(),/按钮已变化/);
      assert.deepEqual(p.events,['navigate','close']);
    }
  }
});

test('平台回执晚到时只读原岗位，确认后不再次点击',async()=>{
  let reads=0;
  const p=page({options:{inspect:async()=>++reads<4 ? initial : after}});
  assert.equal(await p.run(),'contacted');
  assert.equal(reads,4);
  assert.deepEqual(p.events,['navigate','reserve','click','close']);
});

test('只有核对通过的网申页可跳过，未知按钮、登录失效和验证仍会停止', async () => {
  const base = { found:false,onlineOnly:true,hasJd:true,href };
  const notes = [];
  for (const patch of [{},{href:href.replace('~A','~B')},{body:'请先登录'},{body:'请完成验证'},
    {body:'今日沟通人数已达上限'},{hasJd:false},{onlineOnly:false}]) {
    const p = page({ options:{ inspect:async()=>({...base,...patch}),onSkip:why=>notes.push(why) } });
    if (Object.keys(patch).length) await assert.rejects(p.run());
    else assert.equal(await p.run(),'filtered');
    assert.deepEqual(p.events,['navigate','close']);
  }
  assert.equal(notes.length,1);
  assert.match(notes[0],/立即网申/);
});

test('开启、未知和探测出错均在点击之前停止，默认模式不探测也不补发', async () => {
  for (const probe of [async () => 'on', async () => 'unknown', async () => { throw Error('检测失败'); }]) {
    const p = page({ options: { greeting: '您好，想了解这个岗位。', probe } });
    await assert.rejects(p.run(), /已开启|无法确认|检测失败/);
    assert.deepEqual(p.events, ['navigate', 'close']);
  }
  const platform = page({ options: { probe: async () => assert.fail('平台模式无需探测') } });
  assert.equal(await platform.run(), 'contacted');
  assert.deepEqual(platform.events, ['navigate', 'reserve', 'click', 'close']);
});

test('已有沟通跳过，关闭自动招呼后页面直接变为继续沟通也不会补发', async () => {
  const greeting = '您好，想了解这个岗位。';
  const p = page({ options: { greeting, probe: async () => 'off' } });
  await assert.rejects(p.run(), /未追加招呼/);
  assert.deepEqual(p.events, ['navigate', 'reserve', 'click', 'close']);
  const old = page({ options: { greeting, inspect: async () => after, probe: async () => assert.fail() } });
  assert.equal(await old.run(), 'already_greeted');
  assert.deepEqual(old.events, ['navigate', 'close']);
});

test('已沟通或开关未关时不调用模型，生成期间重新打开自动招呼也不会点击', async () => {
  const settings = { mode: 'ai', provider: 'deepseek', templates: ['备用开场白'] };
  let generated = 0;
  const generate = async () => { generated++; return '拟发送文案'; };
  const run = p => contactWithGreeting(contactJob, job, { ...p.options, settings, generate });
  const old = page({ options: { inspect: async () => after } });
  assert.equal((await run(old)).status, 'already_greeted');
  const blocked = page({ options: { probe: async () => 'on' } });
  await assert.rejects(run(blocked), /已开启/);
  assert.equal(generated, 0);
  let probes = 0;
  const changed = page({ options: { probe: async () => probes++ ? 'on' : 'off' } });
  await assert.rejects(run(changed), /已开启/);
  assert.equal(generated, 1);
  assert.deepEqual(changed.events, ['navigate', 'close']);
});

test('模拟完整首次沟通，模板、AI 和生成失败回退均只操作一次空白框', async () => {
  for (const [mode, output, source] of [['template', '', 'template'], ['ai', 'AI 文案', 'ai'], ['ai', '', 'fallback']]) {
    let reads = 0;
    const p = page({ options: { probe: async () => 'off', inspect: async () => reads++ >= 2 ? after : initial } });
    const original = p.context.document.querySelectorAll;
    const visible = { getBoundingClientRect: () => ({ width: 120, height: 60 }), closest: () => null };
    const editor = { ...visible, value: '', focus() {}, dispatchEvent() {} };
    const button = { ...visible, innerText: '发送', getAttribute: () => null, classList: { contains: () => false },
      click() { p.events.push('send:' + editor.value); root.innerText = '发送成功'; } };
    const root = { ...visible, classList: { contains: () => false }, isConnected: true, innerText: '打招呼', dataset: {}, matches: () => true,
      contains: e => e === editor, querySelector: () => null, querySelectorAll: selector =>
        selector.startsWith('textarea') ? [editor] : selector.startsWith('button') ? [button] : [] };
    const primary = original('.btn-startchat')[0];
    primary.closest = () => null;
    p.context.Event = Event;
    p.context.document.querySelectorAll = selector =>
      selector.includes('dialog') && p.events.includes('click') ? [root] : original(selector);
    const result = await contactWithGreeting(contactJob, job, { ...p.options, generate: async () => output,
      settings: { mode, provider: 'deepseek', templates: ['备用文案'] } });
    assert.equal(result.status, 'contacted');
    assert.equal(result.greeting.source, source);
    assert.deepEqual(p.events, ['navigate', 'reserve', 'click', 'send:' + (output || '备用文案'), 'close']);
  }
});

test('存在旧弹框时不发起沟通，点击后没有明确空白招呼框时不尝试其他输入框', async () => {
  const p = page();
  const select = p.context.document.querySelectorAll;
  p.context.document.querySelectorAll = selector => selector.includes('dialog') ?
    [{ getBoundingClientRect: () => ({ width: 200, height: 200 }) }] : select(selector);
  await assert.rejects(p.run(), /内容或按钮/);
  assert.deepEqual(p.events, ['navigate', 'close']);
  const missing = page({ options: { greeting: '你好', probe: async () => 'off', inspect: async () => initial } });
  await assert.rejects(missing.run(), /空白招呼框/);
  assert.deepEqual(missing.events, ['navigate', 'reserve', 'click', 'close']);
});

test('在模拟页面执行实际 JS，先核对、再预留、只点一次，看到继续沟通后才记成功', async () => {
  const p = page();
  assert.equal(await p.run(), 'contacted');
  assert.deepEqual(p.events, ['navigate', 'reserve', 'click', 'close']);
});

test('Web 搜索卡片在真实点击逻辑中使用同一岗位的完整详情，JD 命中排除词时不发起沟通', async () => {
  const card = { ...job, jd: '', bossName: '招聘专员', bossId: 'test-boss' };
  for (const excluded of [true, false]) {
    const p = page({ fields: {
      '.level-list .company-name': '公司名称\n杭州示例企业有限公司',
      '.sider-company .company-info': '示例企业\n已上市',
      '.job-boss-info': '招聘专员\n人力资源',
    } });
    const prefs = { excludeJdKeywords: excluded ? ['接口'] : [] };
    const outcome = await contactJob(card, { ...p.options,
      prepareJob: (cdp, job) => readApplicationDetail(cdp, job, prefs, p.options.evaluate),
    });
    assert.equal(outcome, excluded ? 'filtered' : 'contacted');
    assert.deepEqual(p.events, excluded ? ['navigate', 'close'] : ['navigate', 'reserve', 'click', 'close']);
  }
});

test('核对后地址、行业或标签变化会阻止点击，未设置的字段不影响投递',async()=>{
  for (const [key, selector, changed] of [
    ['excludeLocations','.location-address','文三路'], ['excludeIndustries','.sider-company','培训'],
    ['excludeKeywords','.job-keyword-list li','驻场'],
  ]) {
    for (const enabled of [true,false]) {
      const p=page();
      const query=p.context.document.querySelectorAll;
      p.context.document.querySelectorAll=s=>s==='.job-keyword-list li' && p.fields[s] ?
        [{innerText:p.fields[s]}] : query(s);
      const run=contactJob(job,{...p.options,prepareJob:async(cdp,card)=>{
        const verified=await readApplicationDetail(cdp,card,enabled?{[key]:[changed]}:{},p.options.evaluate);
        p.fields[selector]=changed;
        return verified;
      }});
      if (enabled) {
        await assert.rejects(run,/岗位内容或按钮已变化/);
        assert.deepEqual(p.events,['navigate','close']);
      } else assert.equal(await run,'contacted');
    }
  }
});

test('缺工商全称时，只有搜索卡、详情公司栏和招聘者栏的完整品牌一致才沟通',async()=>{
  for (const [brand,side,hr,ok] of [
    ['示例企业','示例企业','示例企业\n·\nHRBP',true],
    ['星云','星云','星云·招聘专员',true],
    ['星云·科技','星云·科技','星云·科技 · 招聘专员',true],
    ['星云','星云·科技','星云·文化·招聘专员',false],
    ['星云','星云','星云科技·招聘专员',false],
    ['示例企业','示例企业','其他公司\n·\n示例企业',false],
    ['示例企业','示例企业','',false],
    ['示例企业','其他公司','示例企业·招聘专员',false],
    ['示例企业','其他公司','其他公司·招聘专员',false],
    ['示例企业','示例企业','示例企业\n·\n猎头顾问',false],
    ['某科技公司','某科技公司','某科技公司·人事',false],
    ...['示例...','示例…','示*企业'].map(s=>[s,s,s+'·人事',false]),
  ]) {
    const p=page({fields:{'.level-list .company-name':'','.job-boss-info':'张女士\n'+hr,
      '.sider-company .company-info':side,'.job-boss-info .boss-info-attr':hr}});
    const card={...job,company:brand,bossName:'张女士',bossId:'test-boss'};
    const outcome=await contactJob(card,{...p.options,prepareJob:(cdp,card)=>
      readApplicationDetail(cdp,card,{},p.options.evaluate,()=>{})});
    assert.equal(outcome,ok?'contacted':'filtered',brand+' '+hr);
    assert.deepEqual(p.events,ok?['navigate','reserve','click','close']:['navigate','close']);
  }
});

test('双栏核实后到点击前品牌变化或变为代招，绝不点击',async()=>{
  for (const [field,value] of [['.sider-company .company-info','其他公司'],
    ['.sider-company .company-info','示例企业·其他分部'],
    ['.job-boss-info .boss-info-attr','其他公司·招聘专员'],
    ['.job-boss-info .boss-info-attr','示例企业·代招'],['.level-list .company-name','其他公司']]) {
    const p=page({fields:{'.level-list .company-name':'','.job-boss-info':'张女士\n示例企业',
      '.sider-company .company-info':job.company,'.job-boss-info .boss-info-attr':'示例企业·招聘专员'}});
    const card={...job,bossName:'张女士',bossId:'test-boss'};
    assert.equal(await contactJob(card,{...p.options,
      prepareJob:(cdp,card)=>readApplicationDetail(cdp,card,{},p.options.evaluate,()=>{}),
      reserve:()=>{p.fields[field]=value;p.events.push('reserve');}}),'changed');
    assert.ok(!p.events.includes('click'));
  }
});

test('重定向、JD 变化、错误岗位、账号变更、风控、歧义按钮均不点击', async () => {
  for (const overrides of [
    { fields: { '.job-sec-text': '岗位现已调整' } },
    { fields: { '.level-list .company-name': '不同公司' } },
    { href: href.replace('demo~A', 'demo~B') },
    { href: href.replace('www.zhipin.com', 'example.invalid') },
    { button: { innerText: '继续沟通' } }, { button: { disabled: true } },
    { buttons: [] }, { fields: { '.header-login-btn': '请登录' } },
    { options: { getIdentity: async () => 'other' } },
    { options: { inspect: async () => ({ ...initial, body: '账号异常，请完成验证' }) } },
    { options: { inspect: async () => ({ ...initial, href: 'https://www.zhipin.com/web/geek/jobs' }) } },
  ]) {
    const p = page(overrides);
    await assert.rejects(p.run());
    assert.equal(p.events.includes('reserve'), false);
    assert.equal(p.events.includes('click'), false);
    assert.equal(p.events.at(-1), 'close');
  }
});

test('预检查后页面被用户切走，最终同一次 JS 中重新核实并拒绝点击', async () => {
  const p = page();
  p.options.reserve = () => { p.fields['.job-sec-text'] = '新 JD'; };
  assert.equal(await p.run(), 'changed');
  assert.equal(p.events.includes('click'), false);
});

test('识别长 JD 之后短暂出现的可见限额提示，忽略隐藏提示，禁止按成功处理', async () => {
  for (const visible of [false,true]) {
    let elapsed = 0;
    const p = page({ options:{ wait:async ms=>{ elapsed+=ms; } } });
    const original = p.context.document.querySelectorAll;
    p.context.document.body = { innerText:'岗位介绍'.repeat(300) };
    p.context.document.querySelectorAll = selector =>
      selector.includes('.toast,') && elapsed>0 && elapsed<1200 ? [{
        innerText:'今日主动沟通人数已达上限', getBoundingClientRect:()=>({width:visible?250:0,height:60}),
      }] : original(selector);
    if (visible) await assert.rejects(p.run(),/沟通人数上限/);
    else assert.equal(await p.run(),'contacted');
    assert.deepEqual(p.events,['navigate','reserve','click','close']);
  }
});

test('已沟通、页面跳走、点击无结果或出现平台上限不记新成功', async () => {
  const old = page({ options: { inspect: async () => after } });
  assert.equal(await old.run(), 'already_greeted');
  assert.deepEqual(old.events, ['navigate', 'close']);
  for (const result of [initial, { ...after, href: 'https://www.zhipin.com/web/geek/chat' },
    { ...after, body: '今日沟通人数已达上限' }, null]) {
    let reads = 0;
    const p = page({ options: { inspect: async () => reads++ ? result : initial } });
    await assert.rejects(p.run(), /上限|核实/);
    assert.deepEqual(p.events, ['navigate', 'reserve', 'click', 'close']);
  }
});

test('平台提示本次为最后一次沟通，仅在原岗从立即沟通变成继续沟通后确认',async t=>{
  const home=mkdtempSync(join(tmpdir(),'last-contact-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  for (const result of [initial,after]) {
    let reads=0, reason;
    const p=page({options:{env:{BOSS_JOB_HOME:home},stopAfterContact:value=>reason=value,
      inspect:async()=>reads++ ? {...result,live:[{text:'这是今天最后一次沟通机会'}]} : initial}});
    if (result===initial) {
      await assert.rejects(p.run(),{message:LAST_REASON});
      assert.equal(reason,undefined);
    } else {
      assert.equal(await p.run(),'contacted');
      assert.equal(reason,LAST_REASON);
    }
    assert.equal(getDailyUsage(p.options.env).platform.kind,'last');
    assert.equal(p.events.filter(e=>e==='click').length,1);
  }
});

test('上限与沟通状态同时出现，仅唯一且时间匹配的同岗同人发出回执可以消除待核实',async t=>{
  const home=mkdtempSync(join(tmpdir(),'limit-contact-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const item={...job,bossId:'hr-a',bossName:'招聘负责人'};
  for (const scenario of ['success','other-job','other-hr','old','incoming','duplicate','timeout']) {
    let reason,verified=0;
    const p=page({fields:{'.job-boss-info':item.bossName},options:{
      env:{BOSS_JOB_HOME:home},stopAfterContact:message=>reason=message,
    }});
    const evaluate=p.options.evaluate;
    const action=contactJob(item,{...p.options,evaluate:async(cdp,expr)=>{
      if (expr===PAGE_RISK_EXPR && p.events.includes('click')) {
        return {href,history:[{text:'今日主动沟通人数已达上限'}]};
      }
      if (expr!==INBOX_API_EXPR) return evaluate(cdp,expr);
      verified++;
      if (scenario==='timeout') throw Error('timeout');
      const ts=Date.now()-(scenario==='old'?60000:0);
      const row={uid:8,lastTS:ts,unreadMsgCount:0,itemType:0,chatStatus:0,name:item.bossName,brandName:item.company,
        encryptJobId:scenario==='other-job'?'b':item.id,encryptBossId:scenario==='other-hr'?'hr-b':item.bossId,
        lastMsg:'测试招呼',lastMessageInfo:{msgTime:ts,msgId:42,showText:'测试招呼',
          fromId:scenario==='incoming'?8:6,toId:scenario==='incoming'?6:8}};
      return {code:0,list:scenario==='duplicate'?[row,row]:[row]};
    }});
    if (scenario==='success') {
      assert.equal(await action,'contacted');
      assert.equal(reason,LIMIT_REASON);
    } else {
      await assert.rejects(action,{message:LIMIT_REASON});
      assert.equal(reason,undefined);
    }
    assert.equal(verified,1);
    assert.equal(p.events.filter(e=>e==='click').length,1);
    assert.equal(getDailyUsage(p.options.env).platform.kind,'limit');
  }
});

test('长时间暂停后确认提醒触发的发出消息，必须同时符合原岗成功弹窗与会话原文',async()=>{
  const item={...job,bossId:'hr-a',bossName:'招聘负责人'};
  const ts=Date.now();
  const row={uid:8,lastTS:ts,unreadMsgCount:0,itemType:0,chatStatus:0,name:item.bossName,brandName:item.company,
    encryptJobId:item.id,encryptBossId:item.bossId,lastMsg:'简短的测试招呼',
    lastMessageInfo:{msgTime:ts,msgId:42,showText:'简短的测试招呼',fromId:6,toId:8}};
  for (const mode of ['ok','changed','wrong-page','no-dialog','before']) {
    const evaluate=async(_,expr)=>expr===INBOX_API_EXPR ? {code:0,list:[row]} : {
      ...after,href:mode==='wrong-page'?href.replace('demo','other'):href,
      live:mode==='no-dialog'?[]:[{modal:true,receipt:true,text:'已向BOSS发送消息\n'+
        (mode==='changed'?'另一条消息':'简短的测试招呼')+'\n留在此页继续沟通'}],
    };
    const at=mode==='before'?ts+60000:ts-60000;
    assert.equal(await pausedPlatformReceipt({},item,recruiterKey(item),at,evaluate),mode==='ok');
  }
});
