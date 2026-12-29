import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { createAutoApply } from '../src/core/auto-apply.mjs';
import { planApply, withApplyLock } from '../src/core/apply.mjs';
import { loadTracker, markJobStatus } from '../src/core/tracker.mjs';
import { getDailyUsage, updateSafetyConfig, recordGreetUsage } from '../src/core/safety.mjs';
import { savePrefs } from '../src/core/prefs.mjs';
import { saveResume } from '../src/core/resume.mjs';
import { saveGreetingSettings, GREETING_DEFAULTS } from '../src/core/greetings.mjs';
import { handleMessage } from '../src/mcp.mjs';
import { main } from '../src/cli.mjs';

const posting = id => ({ id, title: '后端开发', company: '示例', jd: '编写接口', salary: '12-16K', city: '杭州' });
const approved = { shouldApply: true, score: 4, riskFlags: [], reason: '经验匹配' };

function fixture(jobs = ['a', 'b', 'c'].map(posting), overrides = {}) {
  const home = mkdtempSync(join(tmpdir(), 'bj-auto-'));
  const env = { BOSS_JOB_HOME: home };
  const input = join(home, 'details.json');
  writeFileSync(input, JSON.stringify(jobs));
  saveResume('模拟简历', env);
  let time = new Date(2026, 9, 1, 12).getTime();
  const calls = [], waits = [];
  const run = createAutoApply({
    env, getIdentity: async () => 'session', now: () => time,
    wait: async ms => { waits.push(ms); time += ms; },
    contact: async (job, { reserve }) => {
      reserve();
      calls.push(job.id);
      return 'contacted';
    },
    ...overrides,
  });
  const options = { input, limit: 2, minScore: 4 };
  const start = (args = {}) => run.start({ ...options, confirm: true, ...args });
  const step = (s, decision = {}) => run.decide({ runId: s.runId, jobId: s.next.id, ...approved, ...decision });
  return { home, env, input, options, run, start, step, calls, waits, tick: ms => { time += ms; }, now: () => time };
}

test('逐岗 Agent 跳过平台拒绝的岗位，保留间隔和剩余名额',async()=>{
  const f=fixture(undefined,{contact:async(job,o)=>{
    o.reserve();
    return job.id==='a' ? 'experience_mismatch' : 'contacted';
  }});
  const next=await f.step(await f.start({limit:1}));
  assert.equal(next.used,0);
  assert.equal(next.last.status,'skipped');
  assert.match(next.last.reason,/工作经历不匹配/);
  assert.equal(next.next.id,'b');
  assert.equal(loadTracker(f.env).jobs.a.status,'ignored');
  const done=await f.step(next);
  assert.equal(done.done,true);
  assert.equal(done.used,1);
  assert.equal(done.last.status,'contacted');
  assert.equal(f.waits.length,1);
  assert.ok(f.waits[0]>=8000);
});

test('逐岗 Agent 核实了最后一次发送后直接结束，不再给出下一岗',async()=>{
  const f=fixture(undefined,{contact:async(_,o)=>{
    o.reserve();
    o.stopAfterContact('今日最后一次沟通');
    return 'contacted';
  }});
  const done=await f.step(await f.start());
  assert.equal(done.done,true);
  assert.equal(done.stopReason,'今日最后一次沟通');
  assert.equal(done.last.status,'contacted');
  assert.equal(done.next,undefined);
  assert.equal(loadTracker(f.env).jobs.a.status,'applied');
});

test('自动任务默认预演，字符串确认或后续 confirm 不能升级为真实执行', async () => {
  const f = fixture(undefined, { getIdentity: fail, contact: fail });
  function fail() { throw new Error('预演不应连接浏览器'); }
  const files = readdirSync(f.home);
  for (const confirm of [undefined, false, 'true', 'false', 1]) {
    const s = await f.run.start({ ...f.options, confirm });
    assert.equal(s.dryRun, true);
    const next = await f.step(s, { confirm: true });
    assert.equal(next.last.status, 'would_contact');
    assert.equal(f.run.stop(next).done, true);
  }
  assert.deepEqual(readdirSync(f.home), files);
  assert.equal(getDailyUsage(f.env).greets, 0);
  assert.deepEqual(loadTracker(f.env).jobs, {});
});

test('逐岗模式支持超过 50 岗的清单，不受历史投递次数限制', async () => {
  const f = fixture(Array.from({ length: 55 }, (_, i) => posting('job-' + i)));
  recordGreetUsage(100, f.env, f.now());
  let state = await f.start({ limit: 55, confirm: false });
  while (!state.done) state = await f.step(state);
  assert.equal(state.used, 55);
  assert.equal(state.results.filter(item => item.status === 'would_contact').length, 55);
  assert.equal(getDailyUsage(f.env, f.now()).greets, 100);
  assert.deepEqual(f.calls, []);
});

test('逐岗组合预演与执行使用同一顺序，忽略额外 AI 文案并按岗位计数', async () => {
  const received = [];
  const f = fixture([posting('a')], { contact: async (_, opts) => {
    opts.reserve();
    received.push(opts.sequence);
    return 'contacted';
  } });
  saveGreetingSettings({ mode: 'sequence', templates: ['方便沟通吗？', '您好，想应聘{岗位}。'],
    sequence: [1, 0], intervalSeconds: 9 }, f.env);
  const s = await f.start({ confirm: false });
  assert.equal(s.needsGreeting, false);
  assert.equal(s.messageCount, 2);
  const preview = await f.step(s, { greeting: '忽略此条' });
  assert.deepEqual(preview.last.greetingMessages, ['您好，想应聘后端开发。', '方便沟通吗？']);
  assert.equal(received.length, 0);
  const real = await f.step(await f.start(), { greeting: '忽略此条' });
  assert.deepEqual(received, [{ messages: preview.last.greetingMessages, intervalSeconds: 9 }]);
  assert.equal(real.last.confirmedCount, 2);
  assert.equal(real.used, 1);
  assert.equal(getDailyUsage(f.env, f.now()).greets, 1);
});

test('逐岗任务按本机模式决定唯一的首条文案，Agent 不提供时使用模板', async () => {
  const ai = '您好，我有相关接口开发经历，请问这个岗位的主要业务是什么？';
  for (const [mode, greeting, expected] of [
    ['platform', ai, ''], ['template', ai, '你好，后端开发'], ['ai', ai, ai], ['ai', '', '你好，后端开发'],
  ]) {
    const sent = [];
    const f = fixture([posting('a')], { contact: async (_, opts) => {
      opts.reserve();
      sent.push(opts.greeting);
      return 'contacted';
    } });
    saveGreetingSettings({ mode, provider: 'agent', templates: ['你好，{岗位}'] }, f.env);
    const preview = await f.start({ confirm: false });
    assert.equal(preview.needsGreeting, mode === 'ai');
    assert.equal((await f.step(preview, { greeting })).last.greeting, expected);
    assert.deepEqual(sent, []);
    const s = await f.start();
    assert.equal(s.greetingMode, mode);
    const result = await f.step(s, { greeting });
    assert.equal(result.last.status, 'contacted');
    assert.deepEqual(sent, [expected]);
    assert.equal((await f.start()).done, true);
    assert.deepEqual(sent, [expected]);
  }
});

test('判定期间更改招呼设置需要重新预演，否决和预演不会调用远端模型', async () => {
  let calls = 0;
  const f = fixture(undefined, { generate: async () => { calls++; return '外部文案'; } });
  const started = await f.start();
  saveGreetingSettings({ ...GREETING_DEFAULTS, mode: 'ai', provider: 'deepseek' }, f.env);
  assert.match((await f.step(started)).stopReason, /招呼语设置/);
  const dry = await f.start({ confirm: false, limit: 1 });
  assert.equal(dry.needsGreeting, false);
  assert.equal((await f.step(dry)).last.greetingSource, 'fallback');
  const second = await f.step(await f.start(), { shouldApply: false });
  assert.equal(second.last.status, 'skipped');
  assert.equal(calls, 0);
  assert.deepEqual(f.calls, []);
});

test('命中后立即执行，不等待下一条评分；全程共用次数上限及间隔', async () => {
  const f = fixture();
  const s = await f.start();
  const second = await f.step(s);
  assert.equal(second.next.id, 'b');
  assert.deepEqual(f.calls, ['a']);
  assert.equal(loadTracker(f.env).jobs.a.status, 'applied');
  assert.equal(getDailyUsage(f.env, f.now()).greets, 1);
  assert.equal(f.waits.length, 0);
  const result = await f.step(second);
  assert.deepEqual(f.calls, ['a', 'b']);
  assert.deepEqual(result.results.map(r => r.status), ['contacted', 'contacted']);
  assert.equal(result.done, true);
  assert.match(result.stopReason, /上限/);
  assert.equal(f.waits.length, 1);
  assert.ok(f.waits[0] >= 8000 && f.waits[0] <= 15000);
  await assert.rejects(f.step(second), /任务不存在/);
});

test('只提供匹配所需字段，隐藏页面令牌、招聘者姓名和历史判断', async () => {
  const f = fixture([{ ...posting('a'), bossName: '示例', url: 'private', securityId: 'token', shouldApply: true }]);
  const s = await f.start({ confirm: false });
  assert.deepEqual(s.next, posting('a'));
});

test('偏好与统计配置结构损坏时拒绝启动', async () => {
  for (const prefs of [{ avoid: '外包' }, { excludeCompanies:'某公司' }, { excludeLocations:[''] },
    { excludeIndustries:[null] }, { excludeKeywords:[42] }, { cities: [null] }, { salary: { floor: 'xxx' } }]) {
    const f = fixture();
    savePrefs(prefs, f.env);
    await assert.rejects(f.start(), /偏好/);
  }
  for (const invalid of [null, { daily: [] }, { daily: 0 }, { daily: { '2026-10-01': { greets: -1 } } }]) {
    const f = fixture();
    writeFileSync(join(f.home, 'safety.json'), JSON.stringify(invalid));
    await assert.rejects(f.start(), /安全配置|计数/);
  }
});

test('否决、漏评、无依据、越界分和风险项均跳过且不消耗名额', async () => {
  const bad = [{ shouldApply: false }, { shouldApply: 'true' }, { shouldApply: undefined },
    { score: undefined }, { score: null }, { score: '5' }, { score: 3.9 }, { score: 100 },
    { score: Number.NaN }, { score: Infinity }, { riskFlags: ['外包'] }, { riskFlags: undefined },
    { riskFlags: '无' }, { reason: ' ' }];
  const f = fixture([...bad.map((_, i) => posting('j' + i)), posting('ok')]);
  let s = await f.start();
  for (const d of bad) {
    s = await f.step(s, d);
    assert.equal(s.last.status, 'skipped');
    assert.equal(s.used, 0);
  }
  assert.deepEqual(f.calls, []);
  assert.equal((await f.step(s)).used, 1);
  assert.deepEqual(f.calls, ['ok']);
});

test('锁定清单快照，错误会话、伪造 ID、重复决定和手动停止后均不发起沟通', async () => {
  const f = fixture();
  const s = await f.start();
  writeFileSync(f.input, JSON.stringify([posting('outside')]));
  await assert.rejects(f.start(), /已有任务/);
  await assert.rejects(f.step(s, { runId: 'other' }), /不匹配/);
  await assert.rejects(f.step(s, { jobId: 'outside' }), /当前 JD/);
  const second = await f.step(s, { shouldApply: false });
  assert.equal(second.next.id, 'b');
  await assert.rejects(f.step(s), /当前 JD/);
  assert.match(f.run.stop(second).stopReason, /手动/);
  await assert.rejects(f.step(second), /任务不存在/);
  assert.deepEqual(f.calls, []);
});

test('缺少必要授权参数、无效 ID 或无简历时拒绝真实任务', async () => {
  const f = fixture();
  for (const limit of [undefined, null, -1, 0, 1.2, '2', Number.MAX_SAFE_INTEGER + 1]) await assert.rejects(f.start({ limit }), /上限/);
  for (const minScore of [null, undefined, 0, 6, '4', Number.NaN]) await assert.rejects(f.start({ minScore }), /最低分/);
  saveResume('', f.env);
  await assert.rejects(f.start(), /简历/);
  for (const jobs of [[posting('a'), posting('a')], [posting('../x')], [posting('constructor')], []]) {
    await assert.rejects(fixture(jobs).start(), /岗位/);
  }
  await assert.rejects(fixture(undefined, { getIdentity: async () => null }).start(), /登录/);
});

test('无每日上限时仍检查岗位条件、跟踪状态、JD、薪资与本地最低分', async () => {
  const f = fixture([{ ...posting('external'), jd: '外包' }, { ...posting('blank'), jd: '' },
    { ...posting('unknown'), salary: '面议' }, posting('before'), posting('ignored'), posting('pending'),
    posting('low'), posting('ok'), posting('x')]);
  savePrefs({ salary: { floor: 10000 }, excludeJdKeywords: ['外包'] }, f.env);
  for (const [id, status] of [['before','applied'], ['ignored','ignored'], ['pending','pending']]) {
    markJobStatus([id], status, { env: f.env });
  }
  updateSafetyConfig({ minScore: 4.5 }, f.env);
  recordGreetUsage(93, f.env, f.now());
  const s = await f.start();
  assert.equal(s.next.id, 'low');
  assert.equal(s.limit, 2);
  assert.equal(s.minScore, 4.5);
  const good = await f.step(s);
  assert.equal(good.next.id, 'ok');
  const more = await f.step(good, { score: 4.5 });
  assert.equal(more.next.id, 'x');
  const done = await f.step(more, { score: 4.5 });
  assert.equal(done.done, true);
  assert.deepEqual(f.calls, ['ok','x']);
  assert.equal(getDailyUsage(f.env, f.now()).greets, 95);
});

test('过期、配置变化和并发标记会即时阻止执行', async () => {
  for (const change of [
    f => f.tick(30 * 60 * 1000), f => savePrefs({ cities: ['上海'] }, f.env),
    f => saveResume('变更后的简历', f.env),
    f => markJobStatus(['a'], 'ignored', { env: f.env }),
    f => writeFileSync(join(f.home, 'safety.json'), '{'),
    f => writeFileSync(join(f.home, 'tracker.json'), '{}'),
  ]) {
    const f = fixture();
    const s = await f.start();
    change(f);
    const result = await f.step(s);
    assert.equal(result.done, true);
    assert.equal(result.last.status, 'stopped');
    assert.deepEqual(f.calls, []);
  }
});

test('点击结果未知时停止并保留 pending；不重复联系，不向后补投', async () => {
  const f = fixture(undefined, { contact: async (job, { reserve }) => { reserve(); throw new Error('无法确认'); } });
  const result = await f.step(await f.start());
  assert.equal(result.done, true);
  assert.equal(result.last.status, 'pending');
  assert.equal(getDailyUsage(f.env, f.now()).greets, 1);
  assert.equal(loadTracker(f.env).jobs.a.status, 'pending');
  assert.equal(loadTracker(f.env).jobs.a.url, 'https://www.zhipin.com/job_detail/a.html');
  assert.equal((await f.start()).next.id, 'b');
  assert.equal(planApply({ jobs: [posting('a')], evaluation: { a: approved }, env: f.env }).selectedCount, 0);
});

test('同进程重入、跨进程锁、接触前异常均不重复点击', async () => {
  const f = fixture();
  const s = await f.start();
  const [a, b] = await Promise.allSettled([f.step(s), f.step(s)]);
  assert.equal(a.status, 'fulfilled');
  assert.equal(b.status, 'rejected');
  assert.deepEqual(f.calls, ['a']);
  const result = await withApplyLock(f.env, () => f.step(a.value));
  assert.match(result.stopReason, /已有投递/);
  assert.deepEqual(f.calls, ['a']);
  const errors = fixture(undefined, { contact: async () => { throw new Error('安全验证'); } });
  assert.equal((await errors.step(await errors.start())).last.status, 'stopped');
  assert.equal(getDailyUsage(errors.env, errors.now()).greets, 0);
});

test('MCP 三个调用共用同一上下文，其他 MCP 会话无法使用授权', async () => {
  const f = fixture();
  const ctx = { env: f.env };
  const call = async (name, args, target = ctx) => {
    const msg = { id: 1, method: 'tools/call', params: { name, arguments: args } };
    const result = (await handleMessage(msg, target)).result;
    return JSON.parse(result.content[0].text);
  };
  const s = await call('boss_auto_start', f.options);
  assert.equal(s.next.jd, '编写接口');
  const decision = { runId: s.runId, jobId: 'a', ...approved };
  assert.match((await call('boss_auto_decide', decision, { env: f.env })).error, /不匹配/);
  const next = await call('boss_auto_decide', decision);
  assert.equal(next.last.status, 'would_contact');
  assert.equal((await call('boss_auto_stop', { runId: s.runId })).done, true);
  assert.match((await call('boss_auto_decide', decision)).error, /任务不存在/);
});

test('既有入口跳过缺分或明确否决，空 ids 不扩大到全量，--confirm=false 只预演', async () => {
  const f = fixture();
  writeFileSync(f.input, JSON.stringify({ jobs: ['a','b','c'].map(posting),
    evaluation: { a: { score: 5, shouldApply: false }, b: { score: 4.2 } } }));
  let output = '';
  await main(['apply', '--input', f.input, '--confirm=false', '--json'], {
    env: f.env, stdout: value => { output += value; },
  });
  assert.equal(JSON.parse(output).dryRun, true);
  assert.deepEqual(JSON.parse(output).selected.map(j => j.id), ['b']);
  const response = await handleMessage({ id: 1, method: 'tools/call', params: {
    name: 'boss_apply_run', arguments: { input: f.input, ids: [], confirm: true },
  } }, { env: f.env });
  assert.equal(JSON.parse(response.result.content[0].text).selectedCount, 0);
});
