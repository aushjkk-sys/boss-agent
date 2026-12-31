import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeApply, planApply } from '../src/core/apply.mjs';
import { loadTracker, markJobStatus } from '../src/core/tracker.mjs';
import { saveGreetingSettings, GREETING_DEFAULTS } from '../src/core/greetings.mjs';
import { getDailyUsage } from '../src/core/safety.mjs';
import { savePrefs } from '../src/core/prefs.mjs';

test('已保存的反向条件也能否决旧评分清单里的满分岗位', () => {
  const env = { BOSS_JOB_HOME: mkdtempSync(join(tmpdir(), 'bj-exclude-')) };
  savePrefs({excludeCompanies:['轻舟']},env);
  const plan = planApply({env,jobs:[{id:'old',title:'开发',company:'轻舟科技'}],
    evaluation:{old:{score:5,shouldApply:true}},minScore:3});
  assert.deepEqual(plan.selected,[]);
  assert.match(plan.skipped[0].reason,/排除公司「轻舟」/);
});

test('planApply 自动去重已投/忽略岗位、按评分过滤并按单次上限截断', () => {
  const env = { BOSS_JOB_HOME: mkdtempSync(join(tmpdir(), 'bj-app-')) };
  saveGreetingSettings({ ...GREETING_DEFAULTS, mode: 'ai' }, env);
  markJobStatus(['done1'], 'applied', { env });
  markJobStatus(['ign1'], 'ignored', { env });

  const jobs = [
    { id: 'done1', title: '已投岗位', company: 'A', salary: '15-20K' },
    { id: 'ign1', title: '忽略岗位', company: 'B', salary: '15-20K' },
    { id: 'low1', title: '低分岗位', company: 'C', salary: '10-12K' },
    { id: 'ok1', title: '主投一', company: 'D', salary: '15-22K' },
    { id: 'ok2', title: '主投二', company: 'E', salary: '16-24K' },
  ];
  const evaluation = {
    done1: { score: 4.8 },
    ign1: { score: 4.5 },
    low1: { score: 2.5 },
    ok1: { score: 4.2, greeting: '您好，匹配主投一' },
    ok2: { score: 4.6, greeting: '您好，匹配主投二' },
  };

  const plan = planApply({ jobs, evaluation, minScore: 3.5, limit: 1, env });
  assert.equal(plan.selectedCount, 1);
  assert.equal(plan.selected[0].id, 'ok2');
  assert.equal(plan.selected[0].greeting, '您好，匹配主投二');
  assert.equal(plan.skippedCount, 4);
});

test('executeApply 跳过已沟通过的岗位，成功发送定制开场白并更新 tracker 与统计', async () => {
  const env = { BOSS_JOB_HOME: mkdtempSync(join(tmpdir(), 'bj-exec-')) };
  const fakeCdp = { send: async () => ({}) };
  saveGreetingSettings({ ...GREETING_DEFAULTS, mode: 'ai' }, env);
  const sent = [];

  const res = await executeApply({
    cdp: fakeCdp,
    candidates: [
      { id: 'old1', title: '老岗位', company: '甲', greeting: 'hi' },
      { id: 'new1', title: '新岗位', company: '乙', greeting: '您好，很有兴趣' },
    ],
    env,
    delay: async () => {},
    getIdentity: async () => 'session',
    contact: async (job, { reserve, greeting }) => {
      if (job.id === 'old1') return 'already_greeted';
      reserve();
      sent.push(greeting);
      return 'contacted';
    },
  });
  assert.deepEqual(sent, ['您好，很有兴趣']);

  assert.equal(res.aborted, false);
  assert.equal(res.greetedCount, 1);
  assert.equal(res.results[0].status, 'already_greeted');
  assert.equal(res.results[1].status, 'greeted_custom');
  assert.equal(getDailyUsage(env).greets, 1);
  assert.equal(loadTracker(env).jobs.new1.status, 'applied');
});

test('批量投递遇到经历不匹配后按原间隔继续，同一岗位或招聘者不会重试', async () => {
  const env = { BOSS_JOB_HOME: mkdtempSync(join(tmpdir(), 'bj-apply-mismatch-')) };
  const first = {id:'a',title:'开发',bossId:'hr-a'};
  const events = [];
  const result = await executeApply({
    env, candidates:[first,first,{...first,id:'b'},{...first,id:'c',bossId:'hr-c'}],
    getIdentity:async()=>'session',
    delay:async ms=>{assert.ok(ms>=8000 && ms<=15000);events.push('delay');},
    contact:async(job,{reserve})=>{
      reserve();
      events.push(job.id);
      return job.id==='a' ? 'experience_mismatch' : 'contacted';
    },
  });
  assert.equal(result.aborted,false);
  assert.equal(result.greetedCount,1);
  assert.deepEqual(events,['a','delay','c']);
  assert.deepEqual(result.results.map(r=>r.status),['skipped','skipped','skipped','greeted_default']);
  assert.match(result.results[0].reason,/工作经历不匹配/);
  assert.equal(result.quota.greets,2);
});

test('连续批量处理时一次开聊只等待一次，不因未点击的详情再次等待',async t=>{
  const env={BOSS_JOB_HOME:mkdtempSync(join(tmpdir(),'bj-gap-'))};
  t.after(()=>rmSync(env.BOSS_JOB_HOME,{recursive:true,force:true}));
  const events=[];
  const result=await executeApply({env,getIdentity:async()=>'account',
    candidates:['a','b','c','d'].map(id=>({id,title:'Java '+id,bossId:'boss-'+id,company:'测试'})),
    delay:async()=>events.push('wait'),contact:async(job,o)=>{
      events.push(job.id);
      if (job.id==='b') return 'filtered';
      if (job.id==='c') return 'already_greeted';
      o.reserve();
      return 'contacted';
    }});
  assert.equal(result.greetedCount,2);
  assert.deepEqual(events,['a','wait','b','c','d']);
});

test('executeApply 遇到今日沟通上限立刻熔断停止', async () => {
  const env = { BOSS_JOB_HOME: mkdtempSync(join(tmpdir(), 'bj-lim-')) };
  const fakeCdp = { send: async () => ({}) };

  const res = await executeApply({
    cdp: fakeCdp,
    candidates: [
      { id: 'j1', title: '一', company: 'A', greeting: '' },
      { id: 'j2', title: '二', company: 'B', greeting: '' },
    ],
    env,
    delay: async () => {},
    getIdentity: async () => 'session',
    contact: async (_, { reserve }) => {
      reserve();
      throw new Error('今日沟通人数已达上限，请明天再试');
    },
  });
  assert.equal(getDailyUsage(env).greets, 1);
  assert.equal(loadTracker(env).jobs.j1.status, 'pending');
  assert.equal(loadTracker(env).jobs.j2, undefined);

  assert.equal(res.aborted, true);
  assert.match(res.abortReason, /上限/);
  assert.equal(res.greetedCount, 0);
});
