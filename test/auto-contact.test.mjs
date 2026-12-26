import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { contactJob } from '../src/core/auto-contact.mjs';
import { defaultInspectDetail } from '../src/core/apply.mjs';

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
    env: {}, identity: 'test', getIdentity: async () => 'test',
    reserve: () => events.push('reserve'), connect: async () => ({ cdp, port: 1234 }),
    inspect: async () => reads++ ? after : initial, wait: async () => {},
    evaluate: async (_, expr) => runInNewContext(expr, context, { timeout: 1000 }),
    ...overrides.options,
  };
  return { events, options, fields, run: () => contactJob(job, options) };
}

test('在模拟页面执行实际 JS，先核对、再预留、只点一次，看到继续沟通后才记成功', async () => {
  const p = page();
  assert.equal(await p.run(), 'contacted');
  assert.deepEqual(p.events, ['navigate', 'reserve', 'click', 'close']);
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
