import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyMessage,
  detectRiskState,
  getDailyUsage,
  randomApplyDelayMs,
  recordGreetUsage,
  recordReplyUsage,
  updateSafetyConfig,
} from '../src/core/safety.mjs';

test('忽略旧版每日上限，保留每日统计、随机投递间隔和评分设置', () => {
  const env = { BOSS_JOB_HOME: mkdtempSync(join(tmpdir(), 'bj-safe-')) };
  const day = '2026-11-29T08:00:00.000Z';

  const init = getDailyUsage(env, day);
  assert.equal(init.greets, 0);
  assert.deepEqual(init.applyIntervalSeconds, [8, 15]);
  assert.equal(randomApplyDelayMs(() => 0), 8000);
  assert.equal(randomApplyDelayMs(() => 0.5), 11500);
  assert.equal(randomApplyDelayMs(() => 1 - Number.EPSILON), 15000);
  const file = join(env.BOSS_JOB_HOME, 'safety.json');
  writeFileSync(file, JSON.stringify({ maxDailyGreets: 30, maxDailyReplies: 40, greetDelayMs: [8000, 15000],
    daily: { [init.day]: { greets: 79, replies: 99 } }, extra: 'keep' }));
  const original = readFileSync(file, 'utf8');
  assert.equal(getDailyUsage(env, day).greets, 79);
  assert.equal(readFileSync(file, 'utf8'), original);
  updateSafetyConfig({ minScore: 4.0 }, env);
  recordGreetUsage(3, env, day);
  const result = recordReplyUsage(2, env, day);
  assert.deepEqual(result, { day: init.day, greets: 82, replies: 101, applyIntervalSeconds: [8, 15], minScore: 4 });
  assert.equal(getDailyUsage(env, '2026-12-01').greets, 0);
  const saved = JSON.parse(readFileSync(file));
  assert.equal(saved.extra, 'keep');
  assert.doesNotMatch(JSON.stringify(saved), /maxDaily|greetDelayMs|replyDelayMs/);
});

test('detectRiskState 准确识别验证码、当日上限与登录失效', () => {
  assert.equal(detectRiskState({ body: '请完成安全验证后继续' }).type, 'captcha');
  const prompt = '您的账号可能存在异常访问行为';
  assert.equal(detectRiskState({body:prompt}).type,'captcha');
  assert.equal(detectRiskState({live:[{text:prompt}]}).type,'captcha');
  assert.equal(detectRiskState({body:prompt,limitBody:'招聘中',href:'https://www.zhipin.com/job_detail/a.html'}).risk,false);
  assert.equal(detectRiskState({body:prompt,href:'https://www.zhipin.com/web/geek/chat'}).risk,false);
  assert.equal(detectRiskState({ href: 'https://www.zhipin.com/web/user/security-check' }).type, 'captcha');
  assert.equal(detectRiskState({ body: '今日沟通人数已达上限，明天再试' }).type, 'daily_limit');
  for (const body of ['今日主动沟通人数已达到上限', '本日开聊次数已用完', '打招呼次数已耗尽', '今日发送消息已达上限']) {
    assert.equal(detectRiskState({ body }).type, 'daily_limit');
  }
  assert.equal(detectRiskState({ body: '发送过于频繁' }).type, 'captcha');
  assert.equal(detectRiskState({ body: '登录后查看更多岗位' }).type, 'login_required');
  assert.equal(detectRiskState({ body: '岗位职责：负责产品设计', href: 'https://www.zhipin.com/job_detail/a.html' }).risk, false);
});

test('classifyMessage 强制拦截面试、谈薪、要微信、单休与不合适', () => {
  assert.equal(classifyMessage('方便明天下午两点腾讯会议初试吗？').needsHuman, true);
  assert.equal(classifyMessage('方便明天下午两点腾讯会议初试吗？').category, 'interview');

  assert.equal(classifyMessage('请问您目前薪资和期望薪资是多少？').needsHuman, true);
  assert.equal(classifyMessage('请问您目前薪资和期望薪资是多少？').category, 'salary');

  assert.equal(classifyMessage('方便加个微信沟通吗？').needsHuman, true);
  assert.equal(classifyMessage('方便加个微信沟通吗？').category, 'contact_or_privacy');

  assert.equal(classifyMessage('这个岗位是大小周且驻场外包合同，能接受吗').needsHuman, true);
  assert.equal(classifyMessage('感谢关注，该岗位目前暂不匹配').needsHuman, true);

  const resumeReq = classifyMessage('您好，方便发一份附件简历看看吗？');
  assert.equal(resumeReq.needsHuman, false);
  assert.equal(resumeReq.category, 'resume_request');

  const routine = classifyMessage('您好，目前还在看机会吗？最快什么时候能到岗？');
  assert.equal(routine.needsHuman, false);
  assert.equal(routine.category, 'routine');
});
