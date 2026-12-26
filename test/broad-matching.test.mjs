import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.mjs';
import { MCP_TOOL_HANDLERS as mcp } from '../src/mcp.mjs';
import { planApply } from '../src/core/apply.mjs';
import { createAutoApply } from '../src/core/auto-apply.mjs';
import { matchingPolicy } from '../src/core/matching.mjs';
import { savePrefs } from '../src/core/prefs.mjs';
import { markJobStatus } from '../src/core/tracker.mjs';
import { recordGreetUsage } from '../src/core/safety.mjs';

const matching = { mode: 'broad', directions: ['Java 后端'], jobTypes: [] };
const job = (id, jd = '负责 Java 接口，要求 5 年经验') => ({
  id, title: 'Java 开发', company: '示例', city: '杭州', exp: '5-10年', jd,
  url: 'https://www.zhipin.com/job_detail/' + id + '.html', salary: '8-12K',
});
const yes = { matchedDirections: ['java后端'], jobTypes: ['校招'], reason: 'Java 接口开发', shouldApply: true };
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'boss-broad-'));
  const env = { BOSS_JOB_HOME: dir };
  const input = join(dir, 'data.json');
  const write = payload => writeFileSync(input, JSON.stringify(payload));
  return { dir, env, input, write, ctx: { env } };
}

test('海投保留六类岗位要求，未评分、低分和提醒不影响入选及顺序', () => {
  const { env } = fixture();
  savePrefs({ cities: ['杭州'], experienceMonths: 7 }, env);
  const jobs = ['海外重点院校', '上海轮岗后常驻武汉', '只招 27 届', '2 年以上', '英语四级', '长期出差']
    .map((x, i) => job('j' + i, 'Java 后端开发，' + x));
  const evaluation = Object.fromEntries(jobs.map((j, i) => [j.id, { ...yes, riskFlags: [j.jd], score: i || undefined }]));
  const result = planApply({ jobs, matching, evaluation, env });
  assert.deepEqual(result.selected.map(j => j.id), jobs.map(j => j.id));
  assert.equal(result.threshold, null);
  assert.equal(planApply({ jobs, matching, evaluation, env, minScore: 4 }).selectedCount, 2);
  assert.equal(planApply({ jobs, evaluation, env }).selectedCount, 2);
});

test('招聘类型只在指定时限制，跨类型取并集，校招含秋招，秋招不含笼统校招', () => {
  const { env } = fixture();
  const types = [['实习'], ['校招'], ['社招'], ['秋招'], ['春招'], ['实习','校招'], []];
  const jobs = types.map((_,i) => job('j' + i));
  const evaluation = Object.fromEntries(jobs.map((j,i) => [j.id, { ...yes, jobTypes: types[i] }]));
  const ids = jobTypes => planApply({ jobs, evaluation, matching: { ...matching, jobTypes }, env }).selected.map(x => x.id);
  assert.equal(ids([]).length, 7);
  assert.deepEqual(ids(['校招']), ['j1','j3','j4','j5']);
  assert.deepEqual(ids(['秋招']), ['j3']);
  assert.deepEqual(ids(['校招','实习']), ['j0','j1','j3','j4','j5']);
  assert.deepEqual(ids(['社招']), ['j2']);
  assert.throws(() => ids(['失效类型']), /招聘类型/);
  assert.throws(() => matchingPolicy({ mode: 'broad' }), /岗位方向/);
});

test('方向不符、仅在 JD 中出现目标词、缺失判断和明确否决都不进入预览', () => {
  const { env } = fixture();
  const bad = [{}, { matchedDirections: ['技术支持'] }, { matchedDirections: [] },
    { shouldApply: false }, { shouldApply: 'true' }, { reason: ' ' }];
  const jobs = bad.map((_,i) => job('j' + i, 'Java 后端产品售后'));
  const evaluation = Object.fromEntries(jobs.slice(1).map((j,i) => [j.id, { ...yes, ...bad[i+1] }]));
  assert.equal(planApply({ jobs, evaluation, env, matching }).selectedCount, 0);
});

test('明确限制仍生效，历史经验与要求年限上限独立，列表阶段保留待分类岗位', async () => {
  const { env, ctx } = fixture();
  const jobs = [job('a'), job('b','Java 开发 外包'), { ...job('c'), city:'南京' }];
  const prefs = { experienceMonths: 7, cities: ['杭州'], excludeJdKeywords: ['外包'] };
  savePrefs(prefs, env);
  const evaluation = Object.fromEntries(jobs.map(j => [j.id,yes]));
  assert.equal((await mcp.boss_filter({jobs, matching}, ctx)).keptCount, 1);
  assert.equal((await mcp.boss_filter({jobs}, ctx)).keptCount, 0);
  assert.deepEqual(planApply({jobs, evaluation, env, matching}).selected.map(j=>j.id), ['a']);
  for (const extra of [{maxRequiredMonths:12}, {salary:{floor:9000}}, {excludeTitles:['Java']}]) {
    savePrefs({...prefs,...extra}, env);
    assert.equal(planApply({jobs, evaluation, env, matching}).selectedCount, 0);
  }
});

test('今日计数不影响海投，去重、忽略、待核实与单次上限仍有效', () => {
  const {env} = fixture();
  const jobs = ['a','a','b','c','d','e','f'].map(id=>job(id));
  const evaluation = Object.fromEntries(jobs.map(j=>[j.id,yes]));
  for (const [id,status] of [['b','applied'],['c','ignored'],['d','pending'],['f','interview']]) markJobStatus([id], status, {env});
  recordGreetUsage(97, env);
  const result = planApply({jobs, evaluation, env, matching});
  assert.equal(result.eligibleCount, 2);
  assert.equal(result.deferredCount, 0);
  assert.deepEqual(result.selected.map(j=>j.id), ['a','e']);
  const limited = planApply({ jobs, evaluation, env, matching, limit:1 });
  assert.equal(limited.deferredCount, 1);
  assert.deepEqual(limited.selected.map(j=>j.id), ['a']);
});

test('海投报告完整展示超过八条，CLI 与 MCP 预览一致，回测报告禁止真实执行', async () => {
  const {dir, env, ctx, write, input} = fixture();
  const jobs = Array.from({length:12}, (_,i)=>job('j'+i));
  const evaluation = Object.fromEntries(jobs.map(j=>[j.id,yes]));
  evaluation.j11 = {...yes, matchedDirections:['客服']};
  write({jobs, evaluation});
  const exp = await mcp.boss_export({input, matching, simulationOnly:true, outDir:dir},ctx);
  assert.match(readFileSync(exp.report,'utf8'), /符合（11）/);
  const html = readFileSync(exp.htmlReport,'utf8');
  const payload = JSON.parse(html.match(/id="report-data" type="application\/json">(.*?)<\/script>/s)[1]);
  assert.equal(payload.counts.main,11);
  assert.equal(payload.counts.rest,1);
  assert.equal(payload.simulationOnly,true);
  const args = {input:exp.jsonReport};
  const plan = await mcp.boss_apply_plan(args,ctx);
  assert.equal(plan.eligibleCount,11);
  assert.equal(plan.selectedCount,11);
  let out = '';
  const io = {env, stdout:s=>{out+=s;}};
  await main(['apply','--input',exp.jsonReport,'--json'],io);
  assert.deepEqual(JSON.parse(out).selected, plan.selected);
  await assert.rejects(main(['apply','--input',exp.jsonReport,'--mode','broad','--confirm'],io),/回测/);
  await assert.rejects(mcp.boss_apply_run({...args,matching,confirm:true},ctx),/回测/);
  await assert.rejects(mcp.boss_auto_start({...args,limit:11,matching,confirm:true},ctx),/回测/);
  assert(!existsSync(join(dir,'safety.json')));
  assert(!existsSync(join(dir,'tracker.json')));
});

test('逐岗海投无需最低分，拒绝错方向与错类型，保留风险提示且不访问浏览器',async()=>{
  const {env,write,input}=fixture();
  savePrefs({experienceMonths:7},env);
  write(['a','b','c'].map(id=>job(id)));
  const fail=()=>assert.fail('回测不能访问浏览器');
  const auto=createAutoApply({env,contact:fail,getIdentity:fail});
  let state=await auto.start({input,limit:3,matching:{...matching,jobTypes:['校招']}});
  assert.equal(state.dryRun,true);
  assert.equal(state.minScore,null);
  for(const decision of [{matchedDirections:['客服']},{jobTypes:['社招']},{riskFlags:['出差'],score:1}]){
    state=await auto.decide({...yes,...decision,runId:state.runId,jobId:state.next.id});
  }
  assert.deepEqual(state.results.map(x=>x.status),['skipped','skipped','would_contact']);
  assert.equal(state.used,1);
});
