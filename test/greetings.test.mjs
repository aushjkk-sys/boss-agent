import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { GREETING_DEFAULTS, validateGreetingSettings, saveGreetingSettings, loadGreetingSettings,
  chooseGreeting, prepareGreeting, generateGreeting, cleanDraft } from '../src/core/greetings.mjs';
import { SETTINGS_EXPR, sendInitialGreeting } from '../src/core/greeting-guard.mjs';
import { saveResume } from '../src/core/resume.mjs';
import { withDatabase } from '../src/core/database.mjs';
import { alreadyAttempted, contactRecruiterKey, loadTracker, markJobStatus, recordSeen, reserveContact,
  reserveGreetingPart, importStatuses } from '../src/core/tracker.mjs';
import { contactJob } from '../src/core/auto-contact.mjs';
import { getDailyUsage } from '../src/core/safety.mjs';
import { INBOX_API_EXPR } from '../src/core/chat.mjs';
import { executeApply, planApply } from '../src/core/apply.mjs';

function local(t) {
  const home = mkdtempSync(join(tmpdir(), 'bj-greetings-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { BOSS_JOB_HOME: home };
}
const job = { id: 'java1', title: 'Java 后端', company: '示例', city: '杭州', jd: '负责交易链路的需求开发' };
const templates = ['您好，请问{公司}的{城市}{岗位}还在招聘吗？'];
const template = { mode: 'template', templates, provider: 'agent' };
const agent = { ...template, mode: 'ai' };
const remote = { ...agent, provider: 'deepseek' };

test('招呼配置按数据目录隔离，首次读取无写入，损坏时停止且不覆盖', t => {
  const env = local(t), other = local(t);
  assert.deepEqual(loadGreetingSettings(env), GREETING_DEFAULTS);
  assert.deepEqual(readdirSync(env.BOSS_JOB_HOME), []);
  saveGreetingSettings({ ...agent, templates: ['  ' + templates[0] + ' '] }, env);
  assert.deepEqual(loadGreetingSettings(env), agent);
  assert.equal(loadGreetingSettings(other).mode, 'platform');
  assert.deepEqual(readdirSync(env.BOSS_JOB_HOME), ['greetings.json']);
  const path = join(env.BOSS_JOB_HOME, 'greetings.json');
  writeFileSync(path, '{broken');
  assert.throws(() => loadGreetingSettings(env), /无法读取/);
  assert.throws(() => saveGreetingSettings(template, env), /无法读取/);
  assert.equal(readFileSync(path, 'utf8'), '{broken');
});

test('约束模板数量、变量、重复项、联系方式和长度，AI 文案同样校验', () => {
  for (const patch of [{ mode: 'always' }, { provider: 'other' }, { templates: [] },
    { templates: ['你好', '你 好'] }, { templates: Array.from({ length: 21 }, (_, i) => String(i)) },
    { templates: ['你好{姓名}'] }, { templates: ['您好{公司'] }]) {
    assert.throws(() => validateGreetingSettings({ ...template, ...patch }));
  }
  for (const bad of ['   ', '你好\n再见', '邮箱 x@test.example', '电话 13800000000', '微信：abc123',
    '访问 https://example.test', '长'.repeat(201), 'a\u200bb']) {
    assert.throws(() => validateGreetingSettings({ ...template, templates: [bad] }));
    assert.equal(cleanDraft(bad), '');
  }
  assert.equal(cleanDraft('<span>您好</span>'), '');
  assert.equal(cleanDraft('您好{岗位}'), '');
  assert.equal(cleanDraft('好'.repeat(200)).length, 200);
  assert.throws(() => chooseGreeting(template, { ...job, title: '字'.repeat(200) }), /没有可用模板/);
});

test('平台模式忽略旧开场白，模板模式选择稳定，AI 只在起草阶段回退', async () => {
  const draft = '您好，想了解交易链路的开发工作。';
  assert.deepEqual(chooseGreeting(GREETING_DEFAULTS, job, draft), { source: 'platform', text: '' });
  assert.deepEqual(chooseGreeting(template, job, draft), { source: 'template', text: '您好，请问示例的杭州Java 后端还在招聘吗？' });
  const random = { ...GREETING_DEFAULTS, mode: 'template' };
  const picks = new Set();
  for (let i = 0; i < 40; i++) {
    const j = { ...job, id: String(i) };
    const result = chooseGreeting(random, j);
    assert.deepEqual(result, chooseGreeting(random, j));
    picks.add(result.text);
  }
  assert.equal(picks.size, 3);
  assert.deepEqual(await prepareGreeting(agent, job, { draft }), { source: 'ai', text: draft });
  for (const invalid of ['', '如有意请联系 13800000000', '联系{微信}']) {
    const result = await prepareGreeting(agent, job, { draft: invalid });
    assert.equal(result.source, 'fallback');
    assert.equal(result.text, chooseGreeting(template, job).text);
  }
  let calls = 0;
  const generate = async () => { calls++; throw Error('private failure'); };
  const preview = await prepareGreeting(remote, job, { generate });
  assert.equal(calls, 0);
  assert.equal(preview.source, 'fallback');
  const failed = await prepareGreeting(remote, job, { generate, allowRemote: true });
  assert.equal(failed.source, 'fallback');
  assert.doesNotMatch(failed.note, /private failure/);
  assert.equal(calls, 1);
});

test('外部生成仅传必要片段，过滤联系方式，拒绝截断回答或失败响应', async t => {
  const env = { ...local(t), DEEPSEEK_API_KEY: 'private-key' };
  saveResume('姓名：小明\n简历项目为交易服务\n电话 13800000000\nx@example.test', env);
  let finish = 'stop';
  const mock = async (url, opts) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    assert.equal(opts.headers.Authorization, 'Bearer private-key');
    assert.equal(opts.redirect, 'error');
    assert.match(opts.body, /简历项目为交易服务/);
    assert.match(opts.body, /交易链路/);
    assert.doesNotMatch(opts.body, /小明|13800000000|x@example|private-|bossName|private-token/);
    return { ok: true, json: async () => ({ choices: [{ finish_reason: finish, message: { content: '您好，想了解交易服务。' } }] }) };
  };
  const item = { ...job, bossName: 'private-name', securityId: 'private-token' };
  assert.equal(await generateGreeting(item, env, mock), '您好，想了解交易服务。');
  finish = 'length';
  assert.equal(await generateGreeting(item, env, mock), '');
  await assert.rejects(generateGreeting(item, env, async () => ({ ok: false })), /unavailable/);
  await assert.rejects(generateGreeting(item, local(t), mock), /AI 配置/);
});

test('开关状态需页面、标签、选中状态及隐藏值一致，读取过程不操作开关', () => {
  const location = new URL('https://www.zhipin.com/web/geek/notify-set');
  const nav = { offsetWidth: 1, innerText: '设置打招呼语', classList: { contains: () => true } };
  let checked = true, value = '1';
  const sw = { offsetWidth: 1, parentElement: { innerText: '启用招呼语' },
    classList: { contains: () => checked }, querySelector: () => ({ value }) };
  const document = { querySelectorAll: sel => sel.startsWith('li.') ? [nav] : [sw] };
  const inspect = () => runInNewContext(SETTINGS_EXPR, { location, document });
  assert.equal(inspect(), 'on');
  value = '0';
  assert.equal(inspect(), 'unknown');
  checked = false;
  assert.equal(inspect(), 'off');
  sw.parentElement.innerText = '其他开关';
  assert.equal(inspect(), 'unknown');
  location.pathname = '/web/geek/chat';
  assert.equal(inspect(), 'unknown');
});

function dialog({ existing, prefilled = '', late, receipt = true, wrongPage, ambiguous } = {}) {
  let clicks = 0;
  const visible = { getBoundingClientRect: () => ({ width: 20, height: 20 }), closest: () => null };
  const main = { ...visible, innerText: '立即沟通', getAttribute: () => '0' };
  const field = { ...visible, value: prefilled, focus() {}, dispatchEvent() {
    if (late === 'message') root.innerText = '已发送';
    if (late === 'status') main.innerText = '继续沟通';
  } };
  const action = { ...visible, innerText: '发送', getAttribute: () => null, classList: { contains: () => false },
    click() { clicks++; if (receipt) root.innerText = '发送成功'; } };
  const root = { ...visible, classList: { contains: () => false }, innerText: existing ? '已发送' : '向招聘者打招呼', isConnected: true,
    dataset: {}, contains: e => e === field, matches: () => true, querySelector: () => null,
    querySelectorAll: selector => selector.startsWith('textarea') ? [field] :
      selector.startsWith('button') ? (ambiguous ? [action, action] : [action]) : [] };
  const context = { location: new URL('https://www.zhipin.com/job_detail/' + (wrongPage ? 'other' : job.id) + '.html'),
    document: { querySelector: () => null, querySelectorAll: selector => selector === '.btn-startchat' ? [main] : [root] },
    getComputedStyle: () => ({ visibility: 'visible' }), Event };
  const send = () => sendInitialGreeting({ job, text: '请问岗位还在招聘吗？', wait: async () => {},
    verify: async () => {}, evaluate: async (_, expr) => runInNewContext(expr, context, { timeout: 1000 }) });
  return { send, clicks: () => clicks, field };
}

test('同岗位空白招呼框只点一次发送，缺回执也绝不重试', async () => {
  for (const receipt of [true, false]) {
    const p = dialog({ receipt });
    if (receipt) await p.send();
    else await assert.rejects(p.send(), /发送结果/);
    assert.equal(p.field.value, '请问岗位还在招聘吗？');
    await assert.rejects(p.send());
    assert.equal(p.clicks(), 1);
  }
});

test('已有消息、输入框有字、跳转、按钮歧义和输入中平台抢先发送都不追加', async () => {
  for (const state of [{ existing: true }, { prefilled: '自己的草稿' }, { wrongPage: true },
    { ambiguous: true }, { late: 'message' }, { late: 'status' }]) {
    const p = dialog(state);
    await assert.rejects(p.send());
    assert.equal(p.clicks(), 0);
    if (state.prefilled) assert.equal(p.field.value, state.prefilled);
  }
});

test('跨模式、状态导入和重复批次均遵守岗位及招聘者的持久去重标记', async t => {
  const env = local(t);
  const a = { ...job, bossId: 'recruiter-1' }, b = { ...a, id: 'java2' };
  recordSeen([a, b], env);
  const base = { jobs: [a, b], evaluation: { java1: { score: 5, greeting: '旧报告文案' }, java2: { score: 5 } }, env };
  const plan = planApply(base);
  assert.equal(plan.selected[0].greeting, '');
  let attempts = 0;
  const run = selection => executeApply({ candidates: selection, jobs: base.jobs, env, getIdentity: async () => 'session',
    delay: async () => {}, contact: async (_, { reserve, greeting }) => {
      assert.equal(greeting, '');
      reserve();
      attempts++;
      throw Error('网络中断');
    } });
  assert.equal((await run(plan.selected)).results[0].status, 'pending');
  importStatuses({ java1: 'seen' }, { env });
  assert.equal((await run(plan.selected)).greetedCount, 0);
  saveGreetingSettings(agent, env);
  assert.equal(planApply(base).selectedCount, 0);
  assert.match((await run(plan.selected)).abortReason, /招呼语设置已变化/);
  assert.equal(attempts, 1);
  assert.equal(alreadyAttempted({ id: b.id }, loadTracker(env), env), true);
  assert.throws(() => reserveContact(b, env), /拦截/);
});

test('已标记为已投、面试或待核实的同一招聘者不会通过另一岗位再次联系', t => {
  const env = local(t);
  recordSeen([{ ...job, bossId: 'same-person' }], env);
  for (const status of ['applied', 'interview', 'pending']) {
    markJobStatus([job.id], status, { env });
    assert.equal(alreadyAttempted({ id: 'other', bossId: 'same-person' }, loadTracker(env), env), true);
  }
  assert.equal(alreadyAttempted({ id: 'other', bossId: 'different-person' }, loadTracker(env), env), false);
});

// Based on the live job_detail first-contact popup. The button below it can
// already display 继续沟通 even while the newly created conversation is empty.
function inlinePopup({ name = '示例招聘者', company = '示例科技', inbox = [], previous = false,
  receipt = '已发送', swap = false, disabled = false, inboxCode = 0, onInput, onSend } = {}) {
  const item = { ...job, bossName: '示例招聘者', company: '示例科技有限公司' };
  const messages = [];
  let clicks = 0;
  const visible = { getBoundingClientRect: () => ({ width: 88, height: 40 }), closest: () => null };
  const main = { ...visible, innerText: '继续沟通', getAttribute: () => 'true' };
  const editor = { ...visible, value: '', focus() {}, dispatchEvent() {
    if (swap) header.innerText = '其他人';
    onInput?.(clicks, messages);
  } };
  const header = { innerText: name };
  const action = { ...visible, innerText: '发送', getAttribute: () => null,
    classList: { contains: cls => cls === 'disable' && (disabled || !editor.value) },
    click() {
      const text = editor.value;
      editor.value = '';
      clicks++;
      const status = typeof receipt === 'function' ? receipt(clicks) : receipt;
      messages.push({ querySelector: k => ({ innerText: k === '.text' ? text : status }) });
      onSend?.(text);
    } };
  if (previous) messages.push({});
  const selectors = {
    '.startchat-title .boss-info .name': header,
    '.startchat-title .boss-info .position': { innerText: company + '·招聘经理' },
    '.startchat-content .message .message-list': { children: messages, innerText: '', querySelectorAll: () => messages },
    '.startchat-content .edit-area textarea.input-area': editor,
  };
  const root = { ...visible, classList: { contains: cls => cls === 'startchat-dialog' },
    innerText: '发送', isConnected: true, dataset: {}, contains: e => e === editor,
    querySelector: selector => selectors[selector] || null,
    querySelectorAll: selector => selector.startsWith('textarea') ? [editor] :
      selector === '.startchat-content .edit-area .send-message' ? [action] : [] };
  const context = { location: new URL('https://www.zhipin.com/job_detail/' + item.id + '.html'),
    document: { querySelector: () => null, querySelectorAll: selector => selector === '.btn-startchat' ? [main] : [root] },
    getComputedStyle: () => ({ visibility: 'visible' }), Event };
  const send = (recipientKey, options = {}) => sendInitialGreeting({ job: item, text: '您好，想了解工作内容。', recipientKey,
    verify: async inline => assert.equal(inline, true), wait: async () => {},
    evaluate: async (_, expr) => expr === INBOX_API_EXPR ? { code: inboxCode, list: inbox } :
      runInNewContext(expr, context, { timeout: 1000 }), ...options });
  return { send, clicks: () => clicks, context, editor, root, item, messages };
}

test('公司名不设字数门槛，首聊列表尚未同步时也能按核实过的品牌发送一次', async t => {
  const key = contactRecruiterKey({ ...job, bossId:'boss-a' }, local(t));
  for (const company of ['甲', '示例', '示例科技', '示例科技集团']) {
    const row = { encryptBossId:'boss-a', encryptJobId:job.id, name:'示例招聘者',
      brandName:company, chatStatus:0, unreadMsgCount:0 };
    for (const inbox of [[], [row]]) {
      const p = inlinePopup({ company, inbox });
      p.item.verifiedBrand = company;
      await p.send(key);
      await assert.rejects(p.send(key));
      assert.equal(p.clicks(), 1);
    }
  }
  for (const legal of ['示例', '示例有限公司', '示例有限责任公司', '示例股份有限公司']) {
    const p = inlinePopup({ company:'示例' });
    p.item.company = legal;
    await p.send(key);
    assert.equal(p.clicks(), 1);
  }
});

test('首聊拒绝身份冲突、重复会话、已有消息和未经核实的公司前缀', async t => {
  const env = local(t);
  const key = contactRecruiterKey({ ...job, bossId:'boss-a' }, env);
  const row = { encryptBossId:'boss-a', encryptJobId:job.id, name:'示例招聘者',
    brandName:'示例', chatStatus:0, unreadMsgCount:0 };
  for (const inbox of [[row,row], [{ ...row, brandName:'不同' }], [{ ...row, name:'其他人' }],
    [{ ...row, encryptBossId:'boss-b' }], [{ ...row, encryptJobId:'another' }], [{ ...row, lastMsg:'已发过' }],
    [{ ...row, chatStatus:1 }], [{ ...row, unreadMsgCount:1 }]]) {
    const p = inlinePopup({company:'示例',inbox});
    p.item.verifiedBrand = '示例';
    await assert.rejects(p.send(key));
    assert.equal(p.clicks(), 0);
  }
  for (const company of ['', '示', '示例', '示例科']) {
    const prefix = inlinePopup({ company });
    await assert.rejects(prefix.send(key));
    assert.equal(prefix.clicks(), 0);
  }
});

test('弹窗回执迟到只读复查，发送按钮只点击一次', async t => {
  const env = local(t);
  const key = contactRecruiterKey({ ...job, bossId:'boss-a' }, env);
  for (const late of [2000, 7500, 32000, 60000]) {
    let elapsed = 0;
    const p = inlinePopup({ receipt:'发送中' });
    await p.send(key, { wait:async ms => {
      elapsed += ms;
      if (elapsed >= late) p.messages[0].querySelector = s => ({ innerText:s === '.text' ? '您好，想了解工作内容。' : '已送达' });
    } });
    assert.ok(elapsed >= late);
    assert.equal(p.clicks(),1);
  }
  const p = inlinePopup({receipt:'发送中'});
  await assert.rejects(p.send(key,{verifyAccount:async()=>{throw Error('账号已变化');}}),/账号已变化/);
  assert.equal(p.clicks(),1);
});

test('弹窗迟滞时仅接受当前账号、同岗位同招聘者、相同文字的新发出消息', async t => {
  const key = contactRecruiterKey({ ...job, bossId:'boss-a' },local(t));
  for (const patch of [null, {text:'别的内容'}, {time:1}, {incoming:true}, {encryptBossId:'boss-b'},
    {encryptJobId:'else'}, {name:'其他人'}, {brandName:'其他公司'}, {duplicate:true}, {unreadMsgCount:1}]) {
    const inbox = [];
    const p = inlinePopup({ receipt:'发送中',inbox,onSend:text => {
      const time = patch?.time ?? Date.now();
      const row = { name:'示例招聘者',brandName:'示例科技',encryptBossId:'boss-a',encryptJobId:job.id,
        uid:2,lastTS:time,itemType:0,chatStatus:0,unreadMsgCount:0,lastMsg:patch?.text || text,
        lastMessageInfo:{fromId:patch?.incoming?2:1,toId:patch?.incoming?1:2,msgId:5,msgTime:time,showText:patch?.text || text},
        ...patch };
      inbox.push(row);
      if (patch?.duplicate) inbox.push(row);
    } });
    p.item.verifiedBrand = '示例科技';
    const send = () => p.send(key,{ verifyAccount:async()=>{} });
    if (patch) await assert.rejects(send(), /发送结果/);
    else await send();
    assert.equal(p.clicks(),1);
  }
});

test('真实首聊框按搜索记录核对招聘者，详细 JD 不需要携带原始招聘者 ID', async t => {
  const env = local(t);
  recordSeen([{ ...job, bossId: 'recruiter-a' }], env);
  const key = contactRecruiterKey(job, env);
  assert.equal(key.length, 64);
  assert.throws(() => contactRecruiterKey({ ...job, bossId: 'recruiter-b' }, env), /不一致/);
  const popup = inlinePopup();
  await popup.send(key);
  await assert.rejects(popup.send(key));
  assert.equal(popup.clicks(), 1);
  const unknown = inlinePopup({ receipt: '发送中' });
  await assert.rejects(unknown.send(key), /发送结果/);
  await assert.rejects(unknown.send(key));
  assert.equal(unknown.clicks(), 1);
});

test('真实首聊框遇到历史消息、其他岗位、收件箱异常、招聘者变化或禁用按钮均不发', async t => {
  const env = local(t);
  const key = contactRecruiterKey({ ...job, bossId: 'recruiter-a' }, env);
  const contact = { encryptBossId: 'recruiter-a', encryptJobId: job.id };
  for (const overrides of [
    { name: '错误招聘者' }, { company: '另一家公司' }, { previous: true }, { swap: true }, { disabled: true },
    { inboxCode: -1 }, { inbox: [{ ...contact, lastMsg: '先前打过招呼' }] },
    { inbox: [{ ...contact, encryptJobId: 'another' }] }, { inbox: [{ ...contact, unreadMsgCount: 1 }] },
    { inbox: [{ ...contact, encryptBossId: 'other' }] },
  ]) {
    const popup = inlinePopup(overrides);
    await assert.rejects(popup.send(key));
    assert.equal(popup.clicks(), 0);
  }
  const unidentified = inlinePopup();
  await assert.rejects(unidentified.send(''));
  assert.equal(unidentified.clicks(), 0);
});

const combination = { mode: 'sequence', provider: 'agent', intervalSeconds: 5,
  templates: ['团队在{城市}吗？', '方便交流吗？', '您好，我想应聘{岗位}。'], sequence: [2, 0, 1] };

test('读取组合招呼配置时保留原来设定的间隔', t => {
  const env = local(t);
  const path = join(env.BOSS_JOB_HOME,'greetings.json');
  for (const intervalSeconds of [0,1,2,3,4,5,12,60]) {
    const stored = JSON.stringify({ ...combination,intervalSeconds });
    writeFileSync(path,stored);
    assert.equal(loadGreetingSettings(env).intervalSeconds,intervalSeconds);
    assert.equal(readFileSync(path,'utf8'),stored);
  }
});

test('组合发送按选择顺序渲染，配置校验不允许重复、越界或错误间隔', t => {
  const env = local(t);
  const saved = saveGreetingSettings({ ...combination, intervalSeconds: undefined }, env);
  assert.deepEqual(saved, combination);
  assert.deepEqual(loadGreetingSettings(env), combination);
  assert.deepEqual(chooseGreeting(saved, job, '外部文案'), {
    source: 'sequence', text: '您好，我想应聘Java 后端。', intervalSeconds: 5,
    messages: ['您好，我想应聘Java 后端。', '团队在杭州吗？', '方便交流吗？'],
  });
  for (const sequence of [[], undefined, [0], [2, 0, 2], [1, 0, 2, 3], [-1, 0], ['1', 0], [0, 3], [0, 1.5]]) {
    assert.throws(() => validateGreetingSettings({ ...combination, sequence }));
  }
  for (const intervalSeconds of [null, '', false, -1, 61, 4.5, '0', '5', NaN]) {
    assert.throws(() => validateGreetingSettings({ ...combination, intervalSeconds }), /间隔/);
  }
  for (const templates of [['在{城市}', '在 杭州'], ['13800', '000000'], ['请问{岗位}', '另一条']]) {
    const bad = { ...combination, templates, sequence: [0, 1] };
    assert.throws(() => chooseGreeting(bad, { ...job, title: '长'.repeat(200) }));
  }
});

function sequenceFixture(t, overrides = {}) {
  const env = local(t);
  const sent = [], delays = [];
  const p = inlinePopup({ ...overrides, onSend: text => sent.push(text) });
  const item = { ...p.item, bossId: 'hr-a' };
  recordSeen([item], env);
  saveGreetingSettings({ ...combination, ...overrides.settings }, env);
  const plan = planApply({ jobs: [item], evaluation: { [item.id]: { score: 5 } }, env });
  let clicked = false;
  const base = { found: true, hasJd: true, href: p.context.location.href };
  const contact = (job, opts) => contactJob(job, {
    ...opts, probe: async () => overrides.probe?.(sent) || 'off',
    wait: async ms => {
      delays.push(ms);
      if (ms >= 3000) overrides.duringWait?.(p, env, sent);
    },
    inspect: async () => ({ ...base, label: clicked ? '继续沟通' : '立即沟通',
      ...(clicked ? overrides.afterClick?.(p, sent) : {}) }),
    evaluate: async (_, expr) => {
      if (expr === INBOX_API_EXPR) {
        const entry = { encryptBossId: item.bossId, encryptJobId: item.id, lastMsg: sent.at(-1), unreadMsgCount: 0 };
        return { code: 0, list: overrides.inboxList?.(entry, sent) || (sent.length ? [entry] : []) };
      }
      if (expr.includes("return { status: 'ready' }")) {
        if (expr.includes('if (!false)')) return { status: 'ready' };
        clicked = true;
        return { status: 'clicked' };
      }
      return runInNewContext(expr, p.context, { timeout: 1000 });
    },
  });
  const run = () => executeApply({ candidates: plan.selected, jobs: [item], env, contact, cdp: { send: async () => ({}) },
    getIdentity: async () => 'same-session', delay: async () => {} });
  return { env, plan, item, run, sent, delays, p, clicked: () => clicked };
}

test('详情页按钮暂时消失、弹窗迟到时只读等待，收到“送达”后仍可继续组合发送',async t=>{
  let reads=0;
  const f=sequenceFixture(t,{settings:{sequence:[0,1]},receipt:'送达',
    afterClick:(p,sent)=>{
      if (++reads === 1) return {found:false,hasComposer:false};
      const select=p.context.document.querySelectorAll;
      if (reads===2) p.context.document.querySelectorAll=key=>key==='.btn-startchat'?[]:select(key);
      return {found:sent.length===2,inline:true,hasComposer:true};
    }});
  const result=await f.run();
  assert.equal(result.aborted,false,result.abortReason);
  assert.equal(f.sent.length,2);
  assert.equal(f.delays.filter(d=>d===450).length,1);
});

test('组合间隔允许 0～60 秒，只在回执确认后等待，回执不明立即停止', async () => {
  const messages = ['您好，想了解这个岗位。', '团队主要负责哪些项目？', '期待回复。'];
  for (const intervalSeconds of [0,1,2,60]) {
    const events = [];
    await sendInitialGreeting({
      sequence:{messages,intervalSeconds},
      wait:async ms => events.push(ms),
      chatPart:async ({text}) => { events.push(text); await Promise.resolve(); },
      onConfirmed:count => events.push('确认' + count),
    });
    const gap = intervalSeconds ? [intervalSeconds * 1000] : [];
    assert.deepEqual(events, [messages[0],'确认1',...gap,messages[1],'确认2',...gap,messages[2],'确认3']);
  }
  const attempts = [];
  await assert.rejects(sendInitialGreeting({
    sequence:{messages,intervalSeconds:0},
    wait:async () => assert.fail('0 秒无需等待'),
    chatPart:async ({text}) => {
      attempts.push(text);
      if (attempts.length === 2) throw new Error('回执不明');
    },
  }), err => err.confirmedCount === 1 && /回执不明/.test(err.message));
  assert.deepEqual(attempts, messages.slice(0,2));
});

test('同一首聊框连续发送两条或三条，逐条核实，每位招聘者只计一次投递', async t => {
  for (const sequence of [[0, 2], [2, 0, 1]]) {
    const f = sequenceFixture(t, { settings: { sequence, intervalSeconds: 3 } });
    const expected = f.plan.selected[0].greetingMessages;
    assert.equal(f.plan.selected[0].intervalSeconds, 3);
    const result = await f.run();
    assert.equal(result.aborted, false, result.abortReason);
    assert.equal(result.results[0].confirmedCount, expected.length);
    assert.deepEqual(f.sent, expected);
    assert.deepEqual(f.delays.filter(ms => ms === 3000), sequence.slice(1).map(() => 3000));
    assert.equal(getDailyUsage(f.env).greets, 1);
    assert.equal(loadTracker(f.env).jobs[job.id].status, 'applied');
    recordSeen([f.item], f.env);
    assert.deepEqual(loadTracker(f.env).jobs[job.id].greetingProgress, { confirmed: expected.length, total: expected.length });
    assert.equal((await f.run()).greetedCount, 0);
    assert.deepEqual(f.sent, expected);
  }
});

test('组合遇到 HR 回复、回执不一致、弹框被替换、用户输入、开关或设置变化时停在第一条', async t => {
  for (const scenario of [
    { duringWait: p => p.messages.push({}) },
    { duringWait: p => { p.editor.value = '手动输入'; } },
    { duringWait: p => { p.root.dataset = {}; } },
    { duringWait: p => { p.messages[0] = { querySelector: () => null }; } },
    { duringWait: (_, env) => saveGreetingSettings(template, env) },
    { onInput: (clicks, rows) => { if (clicks) rows.push({}); } },
    { inboxList: (entry, sent) => sent.length ? [{ ...entry, unreadMsgCount: 1 }] : [] },
    { inboxList: (entry, sent) => sent.length ? [{ ...entry, lastMsg: '可否到岗' }] : [] },
    { inboxList: (entry, sent) => sent.length ? [{ ...entry, encryptJobId: 'other' }] : [] },
    { inboxList: (entry, sent) => sent.length ? [entry, entry] : [] },
    { inboxList: () => [] },
    { probe: sent => sent.length ? 'on' : 'off' },
  ]) {
    const f = sequenceFixture(t, scenario);
    const result = await f.run();
    assert.equal(result.results[0].status, 'pending', result.abortReason);
    assert.equal(result.results[0].confirmedCount, 1);
    assert.match(result.abortReason, /1\/3/);
    assert.equal(f.sent.length, 1);
    assert.match(loadTracker(f.env).jobs[job.id].note, /1\/3/);
    assert.deepEqual(loadTracker(f.env).jobs[job.id].greetingProgress, { confirmed: 1, total: 3 });
    await f.run();
    assert.equal(f.sent.length, 1);
  }
});

test('已有会话不点击，第二条回执不明时不补发，逐条标记不保留消息明文', async t => {
  const previous = sequenceFixture(t, { inboxList: entry => [{ ...entry, lastMsg: '旧会话' }] });
  assert.equal((await previous.run()).results[0].status, 'stopped');
  assert.equal(previous.clicked(), false);
  const f = sequenceFixture(t, { receipt: n => n === 2 ? '发送中' : '已读' });
  const result = await f.run();
  assert.equal(result.results[0].confirmedCount, 1);
  assert.equal(f.sent.length, 2);
  assert.equal(getDailyUsage(f.env).greets, 1);
  assert.throws(() => reserveGreetingPart(f.item, '  ' + f.sent[1], f.env), /重复/);
  const dir = join(f.env.BOSS_JOB_HOME, 'first-contacts');
  const markers = withDatabase(f.env,db => db ? db.prepare('SELECT * FROM first_contacts').all() :
    readdirSync(dir).map(id=>({id,attempted_at:readFileSync(join(dir,id),'utf8')})));
  assert.ok(markers.length>=3);
  for (const row of markers) {
    assert.match(row.id, /^[0-9a-f]{64}$/);
    assert.doesNotMatch(row.attempted_at, /您好|团队/);
  }
  await f.run();
  assert.equal(f.sent.length, 2);
});
