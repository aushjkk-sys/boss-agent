import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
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
