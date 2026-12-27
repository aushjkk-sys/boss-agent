import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AI_DEFAULTS, aiStatus, saveAiConfig, resetAiConfig, testAiConfig } from '../src/core/ai-config.mjs';
import { classifyTaskJob, generateGreeting, generateFollowup, loadGreetingSettings } from '../src/core/greetings.mjs';
import { saveResume } from '../src/core/resume.mjs';
import { acquireApplyLock } from '../src/core/apply-lock.mjs';
import { executeApply, planApply } from '../src/core/apply.mjs';
import { startWeb } from '../src/web/server.mjs';
import { settingsFor } from '../src/web/task-rules.mjs';

function isolated(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'boss-ai-settings-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  return { BOSS_JOB_HOME:dir, ...extra };
}

async function web(t, env, taskOptions) {
  const server = await startWeb({ port:0, env, handlers:{}, taskOptions });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  return async (route, body = {}, status = 200, origin = base) => {
    const response = await fetch(base + '/api/' + route, {
      method:'POST', headers:{ 'content-type':'application/json', 'x-boss-local':'1', origin },
      body:JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, route + ' ' + (result.error || ''));
    return result;
  };
}

async function mockApi(t) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push({ path:req.url, auth:req.headers.authorization, body });
    if (body.model === 'denied') {
      res.writeHead(401);
      return res.end('sensitive-error ' + req.headers.authorization);
    }
    if (body.model === 'redirect') {
      res.writeHead(307, { Location:'/other' });
      return res.end();
    }
    if (body.model === 'html') return res.end('<html>login</html>');
    if (body.model === 'empty') return res.end('{"choices":[]}');
    const fields = body.messages.length === 1 ? null : JSON.parse(body.messages[1].content);
    const content = !fields ? 'OK' : fields.keywords ?
      '\x60\x60\x60json\n{"directions":["agent","智能体"],"jobTypes":["实习"]}\n\x60\x60\x60' :
      fields.directions ? '{"matches":true,"types":["实习"]}' :
      fields.resume ? '您好，想请教一下团队的开发方向。' : '您好，请问这个岗位目前还在招聘吗？';
    res.end(JSON.stringify({ choices:[{ message:{ content }, finish_reason:'stop' }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { requests, url:'http://127.0.0.1:' + server.address().port };
}

test('默认仅需密钥，旧配置兼容，修改模型时保留环境变量引用并隔离不同地址的凭据', async t => {
  const env = isolated(t, { DEEPSEEK_API_KEY:'legacy-secret', BOSS_JOB_DEEPSEEK_MODEL:'legacy-model' });
  const old = aiStatus(env);
  assert.equal(old.model,'legacy-model');
  assert.equal(old.hasKey,true);
  assert.equal(old.apiKey,undefined);
  const path = join(env.BOSS_JOB_HOME,'ai-config.json');
  const next = saveAiConfig({ ...old, model:'next-model' },env);
  assert.equal(next.keySource,'environment');
  assert.doesNotMatch(readFileSync(path,'utf8'),/legacy-secret/);
  const requests = [];
  await testAiConfig(next, env, async (url, options) => {
    requests.push({ url, auth:options.headers.Authorization, body:JSON.parse(options.body) });
    return { ok:true, json:async () => ({choices:[{ message:{content:'OK'} }]}) };
  });
  assert.equal(requests[0].url,AI_DEFAULTS.baseUrl + '/chat/completions');
  assert.deepEqual(requests[0].body.thinking,{type:'disabled'});
  assert.equal(requests[0].auth,'Bearer legacy-secret');
  assert.equal(requests[0].body.model,'next-model');
  const other = 'https://gateway.example/v1';
  assert.throws(() => saveAiConfig({ ...next, baseUrl:other },env),/密钥/);
  assert.throws(() => saveAiConfig(old,env),/其他窗口/);
  const reset = resetAiConfig({ ...next, confirm:true },env);
  assert.deepEqual(reset,old);
  assert.equal(existsSync(path),false);
  env.BOSS_JOB_AI_BASE_URL = other;
  assert.equal(aiStatus(env).available,false);
  env.BOSS_JOB_AI_API_KEY = 'generic-secret';
  env.BOSS_JOB_AI_MODEL = 'generic-model';
  assert.equal(aiStatus(env).model,'generic-model');
  assert.equal(aiStatus(env).available,true);
  writeFileSync(join(env.BOSS_JOB_HOME,'greetings.json'),JSON.stringify({mode:'ai',provider:'deepseek',templates:['你好']}));
  assert.equal(loadGreetingSettings(env).provider,'api');
});

test('管理台试连不落盘，保存后四项功能立即使用新接口，读取配置和诊断不返回密钥', async t => {
  const env = isolated(t);
  const post = await web(t,env);
  const {url,requests} = await mockApi(t);
  const initial = await post('ai/config');
  assert.equal(initial.available,false);
  assert.deepEqual(initial.defaults,AI_DEFAULTS);
  const apiKey = 'local-test-secret';
  const input = { ...initial, baseUrl:url + '/vendor/v1/chat/completions/', model:'demo', apiKey, timeoutSeconds:10 };
  await post('ai/save',input,403,'https://elsewhere.example');
  await post('ai/test',input,403,'https://elsewhere.example');
  assert.equal(requests.length,0);
  saveResume('参与智能体研发，熟悉对话模块',env);
  const testResult = await post('ai/test',input);
  assert.equal(testResult.ok,true);
  assert.deepEqual(requests[0].body.messages,[{role:'user',content:'请只回复 OK'}]);
  assert.equal(existsSync(join(env.BOSS_JOB_HOME,'ai-config.json')),false);
  const saved = await post('ai/save',input);
  assert.equal(requests.length,1);
  assert.equal(saved.baseUrl,url + '/vendor/v1');
  assert.equal(saved.available,true);
  assert.equal(saved.keySource,'file');
  assert.equal(saved.apiKey,undefined);
  const loaded = await (await web(t,env))('ai/config');
  assert.deepEqual(loaded,{...saved,defaults:AI_DEFAULTS});
  const tasks = (await post('tasks/list')).defaults;
  const follow = await post('followups/config');
  const greet = await post('greetings');
  assert.ok(tasks.modelAvailable && follow.aiAvailable && greet.modelAvailable);
  for (const view of [tasks,follow,greet]) {
    assert.equal(view.modelLabel,saved.label);
    assert.equal(view.apiVersion,saved.version);
  }
  const query = { keywords:['agent实习'], source:'ai', confirmRemote:true };
  await post('tasks/extract',{...query,apiVersion:initial.version},400);
  assert.equal(requests.length,1);
  const extracted = await post('tasks/extract',{...query,apiVersion:saved.version});
  assert.deepEqual(extracted.directions,['agent','智能体']);
  const job = { title:'智能体实习', company:'测试公司', city:'杭州', jd:'开发智能体' };
  assert.deepEqual(await classifyTaskJob(job,extracted,env),{ matches:true, types:['实习'] });
  assert.match(await generateGreeting(job,env),/开发方向/);
  assert.match(await generateFollowup(job,env),/还在招聘/);
  assert.equal(requests.length,5);
  for (const { path, auth, body } of requests) {
    assert.equal(path,'/vendor/v1/chat/completions');
    assert.equal(auth,'Bearer ' + apiKey);
    assert.equal(body.model,'demo');
    assert.equal(body.thinking,undefined);
  }
  const results = [testResult,saved,loaded,tasks,follow,greet,await post('diagnostics')];
  assert.doesNotMatch(JSON.stringify(results),/local-test-secret/);
});

test('切换本地接口不沿用旧密钥，可免密、换密钥和清除，旧 AI 预览失效且本地任务不受影响', async t => {
  const env = isolated(t);
  const post = await web(t,env);
  const {url,requests} = await mockApi(t);
  const initial = await post('ai/config');
  const official = await post('ai/save',{ ...initial, apiKey:'original-secret' });
  const ai = { mode:'platform', ai:true }, local = { ...ai, ai:false };
  const previous = settingsFor(ai,env).version;
  const plain = settingsFor(local,env).version;
  const change = { ...official, baseUrl:url + '/v1', model:'local' };
  await post('ai/test',change);
  const saved = await post('ai/save',change);
  assert.equal(saved.available,true);
  assert.equal(saved.hasKey,false);
  assert.notEqual(settingsFor(ai,env).version,previous);
  assert.equal(settingsFor(local,env).version,plain);
  const key = await post('ai/save',{ ...saved, apiKey:'test-only-credential' });
  await post('ai/test',key);
  await post('ai/test',{...key,baseUrl:url + '/v2'});
  const cleared = await post('ai/save',{ ...key, clearKey:true });
  await post('ai/test',cleared);
  assert.deepEqual(requests.map(r => r.auth),[undefined,'Bearer test-only-credential',undefined,undefined]);
  await post('ai/reset',{...key,confirm:true},400);
  await post('ai/reset',cleared,400);
  assert.equal((await post('ai/reset',{...cleared,confirm:true})).available,false);
});

test('拒绝无效地址、密钥和超时值，错误响应不回显凭据也不跟随重定向', async t => {
  const env = isolated(t);
  const post = await web(t,env);
  const {url,requests} = await mockApi(t);
  const config = { ...await post('ai/config'), baseUrl:url, apiKey:'fake-credential' };
  for (const baseUrl of ['http://example.org','https://x:y@example.org','file:///tmp/x','https://host/x?a=secret',
    'http://localhost.example/v1','https://example.org/#secret','bad url']) {
    await post('ai/test',{...config,baseUrl},400);
  }
  for (const fields of [{timeoutSeconds:4},{timeoutSeconds:185},{timeoutSeconds:5.5},{model:' '},{apiKey:'bad\nkey'}]) {
    await post('ai/save',{...config,...fields},400);
  }
  assert.equal(requests.length,0);
  for (const [model,pattern] of [['denied',/401/],['redirect',/重定向/],['html',/JSON/],['empty',/文本/]]) {
    const {error} = await post('ai/test',{...config,model},400);
    assert.match(error,pattern);
    assert.doesNotMatch(error,/sensitive-error|fake-credential/);
  }
  assert.equal(requests.length,4);
  assert.doesNotMatch(JSON.stringify(await post('diagnostics')),/sensitive-error|fake-credential/);
  assert.equal(aiStatus(env).available,false);
});

test('配置文件损坏时本地规则和恢复入口仍然可用', async t => {
  const env = isolated(t);
  writeFileSync(join(env.BOSS_JOB_HOME,'ai-config.json'),'{broken');
  const post = await web(t,env);
  const broken = await post('ai/config');
  assert.equal(broken.source,'invalid');
  assert.equal(broken.available,false);
  const parsed = await post('tasks/extract',{source:'local',keywords:['Java实习']});
  assert.deepEqual(parsed.jobTypes,['实习']);
  assert.equal((await post('ai/reset',{version:broken.version,confirm:true})).source,'environment');
});

test('有投递锁时禁止换模型，切换后旧的 JD 判断、本地 API 招呼计划均需重新确认', async t => {
  const env = isolated(t);
  const getIdentity = async () => 'demo-account';
  const post = await web(t,env,{ getIdentity, connect:async () => assert.fail('不应打开浏览器') });
  const initial = await post('ai/config');
  const saved = await post('ai/save',{...initial,apiKey:'test-only-key'});
  const lease = acquireApplyLock(env,{taskId:'mock-task'});
  try {
    await post('ai/reset',{version:saved.version,confirm:true},400);
    await post('ai/save',{...saved,model:'second-model'},400);
    assert.equal(aiStatus(env).version,saved.version);
  } finally { lease.release(); }
  const plan = await post('tasks/preview',{
    prefs:{directions:['Java'],cities:['杭州']},name:'核对服务',mode:'platform',ai:true,
  });
  assert.equal(plan.modelLabel,saved.label);
  await post('ai/save',{...saved,model:'second-model'});
  const rejected = await post('tasks/start',{token:plan.token,confirm:true},400);
  assert.match(rejected.error,/AI 配置已更新/);
  const greeting = await post('greetings');
  await post('greetings/save',{version:greeting.version,settings:{...greeting.settings,mode:'ai',provider:'api'}});
  const jobs = [{id:'testjob',title:'Java 开发',company:'示例公司'}];
  const preview = planApply({jobs,env,evaluation:{testjob:{score:5}}});
  assert.equal(preview.selectedCount,1);
  await post('ai/save',{...aiStatus(env),model:'third-model'});
  let contacts = 0;
  const run = await executeApply({env,jobs,candidates:preview.selected,getIdentity,contact:async () => { contacts++; }});
  assert.match(run.abortReason,/AI 设置已变化/);
  assert.equal(contacts,0);
});
