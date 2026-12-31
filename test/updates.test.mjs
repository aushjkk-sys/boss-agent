
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { acquireApplyLock } from '../src/core/apply-lock.mjs';
import { createUpdater, latestRelease, runGit } from '../src/core/updates.mjs';
import { publicRelease, receiveProgress, remoteReason, retryTransports } from '../src/core/update-remote.mjs';
import { progressView } from '../src/web/update-progress.js';
import { readDiagnostics } from '../src/core/diagnostics.mjs';
import { changesBetween, parseChangelog, releaseInbox } from '../src/core/releases.mjs';
import { startWeb } from '../src/web/server.mjs';
import { versionNotice } from '../src/web/updates.js';

const origin = 'https://gitee.com/cccrobin/boss-agent.git';
const hash = n => String(n).repeat(40);
const ref = (id,tag) => hash(id)+'\trefs/tags/'+tag;

function homeForTest(t) {
  const base = mkdtempSync(join(tmpdir(),'boss updates '));
  t.after(()=>rmSync(base,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
  const home = join(base,'用户数据');
  mkdirSync(home);
  return {base,home,env:{BOSS_JOB_HOME:home}};
}

// Use a real, disposable Git history. Redirect only the two network operations
// to this fixture so a regression cannot write to the project's own checkout.
function fixture(t) {
  const {base,env,home} = homeForTest(t);
  const source = join(base,'release'), root = join(base,'local');
  const command = cwd => (...args) => execFileSync('git',['-c','user.name=Fixture','-c','user.email=test@example.invalid',
    '-c','commit.gpgSign=false','-c','tag.gpgSign=false','-c','core.autocrlf=false',...args],
    {cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true}).trimEnd();
  mkdirSync(source);
  const publish = command(source), local = command(root);
  function release(version,changes={}) {
    writeFileSync(join(source,'package.json'),JSON.stringify({name:'dsh-boss-job',version,engines:{node:'>=20'},...changes})+'\n');
    publish('add','package.json');
    publish('commit','-qm',version);
    return publish('rev-parse','HEAD');
  }
  publish('init','-q','-b','master');
  const start = release('1.2.0');
  publish('tag','v1.2.0');
  command(base)('clone','-q','--no-local',source,root);
  local('config','core.autocrlf','false');
  local('remote','set-url','origin',origin);
  const calls = [];
  function git(dir,args,onReceive) {
    assert.equal(dir,root);
    calls.push(args);
    if (['ls-remote','fetch'].includes(args[0])) {
      assert.ok(args.includes('origin'));
      args = args.map(arg=>arg==='origin' ? source : arg);
    }
    return runGit(dir,args,onReceive);
  }
  const options = {root,git,env,request:async()=>{throw new Error('offline');}};
  function changelog(text) {
    writeFileSync(join(source,'CHANGELOG.md'),text);
    publish('add','CHANGELOG.md');
  }
  return {home,root,source,env,local,publish,release,changelog,start,calls,options,make:extra=>createUpdater({...options,...extra})};
}

const logEntry = (version,title='新增',item='变更 '+version) =>
  '## ['+version+'] - 2026-12-28\n\n### '+title+'\n- '+item+'\n';

const media='application/x-git-upload-pack-advertisement';
function wireRefs(lines) {
  const frame = s => (Buffer.byteLength(s)+4).toString(16).padStart(4,'0')+s;
  return frame('# service=git-upload-pack\n')+'0000'+frame(hash(1)+' HEAD\0multi_ack agent=server\n')+
    lines.map(line=>frame(line.replace('\t',' ')+'\n')).join('')+'0000';
}
const response = data=>new Response(data,{headers:{'content-type':media}});

test('只读取本地 Git 接收对象的百分比，忽略远端输出、乱码、重复和跨块回退',()=>{
  const rows=[];
  const write=receiveProgress(value=>rows.push(value));
  write('remote: Counting objects: 100%\rremote: Receiving objects: 70%\nReceiv');
  write('ing objects:   0% (0/113)\rReceiving objects:  3');
  write('7% (42/113)\rReceiving objects:  35%\rReceiving objects: 37%\n');
  write('Receiving objects: 120%\rReceiving objects: 100% (113/113), done.\nResolving deltas: 2%\n');
  assert.deepEqual(rows,[0,37,100]);
});

test('真实 Git fetch 通过管道报告接收进度，下载对象不切换本地版本',async t=>{
  const f=fixture(t), seen=[];
  for (let i=0;i<110;i++) writeFileSync(join(f.source,'obj'+i),String(i));
  f.publish('add','.');
  f.release('1.3.0');
  await runGit(f.root,['fetch','--progress','--no-tags',f.source,'master'],percent=>seen.push(percent));
  assert.equal(seen.at(-1),100);
  assert.equal(f.local('rev-parse','HEAD'),f.start);
});

test('公开 HTTPS 只接受完整的 Git 标签列表，不采信登录页、重定向、截断或过大的响应',async()=>{
  const data=wireRefs([hash(1)+'\trefs/heads/测试',ref(1,'v1.2.1'),ref(2,'v1.10.1'),
    ref(3,'v1.10.1^{}'),ref(4,'v1.11.0-rc')]);
  assert.deepEqual(await publicRelease(async()=>response(data)),{tag:'v1.10.1',object:hash(2),commit:hash(3)});
  for (const body of [data.slice(0,-4),data.slice(0,-7),'html',data+'0000',wireRefs([]),
    wireRefs([ref(1,'v1.2.0'),ref(2,'v1.2.0')]),'x'.repeat(2*1024*1024+1)]) {
    await assert.rejects(publicRelease(async()=>response(body)),/标签数据/);
  }
  await assert.rejects(publicRelease(async()=>new Response(data)),/标签数据/);
  await assert.rejects(publicRelease(async()=>new Response('',{status:302})),/HTTP 302/);
});

test('更新提示区分超时、代理、证书、域名和访问权限，隐藏原始错误',()=>{
  for (const [err,pattern] of [[{killed:true},/超时/],[{stderr:'Could not resolve proxy'},/代理/],
    [{stderr:'SSL certificate problem'},/验证/],[{cause:{code:'ENOTFOUND'}},/域名/],
    [{stderr:'Authentication failed'},/权限/],[{stderr:'returned error: 429'},/频繁/]]) {
    const text=remoteReason({...err,message:'https://private-secret@example.invalid'});
    assert.match(text,pattern);
    assert.doesNotMatch(text,/private-secret/);
  }
});

test('Git 查询失败后管理台通过固定 HTTPS 地址复查，失败时清空旧令牌并记录两条原因，恢复后优先使用 Git',async t=>{
  const f=fixture(t);
  const secret='hidden-credential';
  let badGit=true,badWeb=false,requests=0;
  const options={...f.options,now:()=>100000,git:async(dir,args)=>{
    if(badGit && args[0]==='ls-remote') throw Object.assign(new Error(secret),{code:128,stderr:'Could not resolve proxy: '+secret});
    return f.options.git(dir,args);
  },request:async(url,init)=>{
    requests++;
    assert.equal(url,origin+'/info/refs?service=git-upload-pack');
    assert.equal(init.redirect,'error');
    assert.equal(init.credentials,'omit');
    if (badWeb) throw Object.assign(new Error(secret),{cause:{code:'ENOTFOUND'}});
    return response(wireRefs([ref(2,'v1.3.0')]));
  }};
  const {post}=await serve(t,f,{updateOptions:options,onUpdated:()=>assert.fail('检查不应重启')});
  const check=()=>post('updates/check',{force:true,url:'https://example.invalid',request:'bad'});
  f.local('remote','set-url','origin','https://gitee.com/other/repo.git');
  assert.match((await check()).issue,/origin/);
  assert.equal(requests,0);
  f.local('remote','set-url','origin',origin);
  const ok=await check();
  assert.equal(ok.latest,'v1.3.0');
  assert.equal(ok.checkSource,'https');
  assert.equal(ok.issue,'');
  assert.ok(ok.token);
  assert.equal(ok.nextCheckInMs,300000);
  badWeb=true;
  const failed=await check();
  assert.match(failed.issue,/代理.*HTTPS.*域名/);
  assert.equal(failed.latest,undefined);
  assert.equal(failed.available,false);
  assert.equal(failed.token,'');
  assert.equal(failed.nextCheckInMs,60000);
  const log=JSON.stringify(readDiagnostics(f.env));
  assert.match(log,/updates.remote/);
  assert.match(log,/代理/);
  assert.match(log,/域名/);
  assert.doesNotMatch(log+JSON.stringify(failed),/hidden-credential/);
  badGit=false;
  const restored=await check();
  assert.equal(restored.latest,'v1.2.0');
  assert.equal(restored.checkSource,'git');
  assert.equal(restored.issue,'');
  assert.equal(requests,2);
});

test('HTTPS 复查后安装仍须 Git 下载、核验注释标签和提交；下载失败保留原版',async t=>{
  const f=fixture(t);
  const target=f.release('1.3.0');
  f.publish('tag','-a','v1.3.0','-m','stable');
  const tag=f.publish('rev-parse','refs/tags/v1.3.0');
  let download=false,claimed=hash(2);
  const u=f.make({git:async(dir,args)=>{
    if (args[0]==='ls-remote') throw new Error('offline');
    if (!download && args[0]==='fetch') throw Object.assign(new Error('timeout'),{killed:true});
    return f.options.git(dir,args);
  },request:async()=>response(wireRefs([tag+'\trefs/tags/v1.3.0',claimed+'\trefs/tags/v1.3.0^{}']))});
  const install=async()=>u.install({confirm:true,token:(await u.inspect({force:true})).token});
  await assert.rejects(install(),/Git 下载失败.*超时/);
  const failure=u.status().progress;
  assert.equal(failure.stage,'download');
  assert.equal(failure.failed,true);
  assert.deepEqual(u.status().progress,failure);
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  assert.equal(existsSync(join(f.home,'apply.lock')),false);
  download=true;
  await assert.rejects(install(),/预览不一致/);
  assert.equal(u.status().progress.stage,'install');
  assert.equal(u.status().progress.failed,true);
  assert.equal(f.local('tag','-l','v1.3.0'),'');
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  claimed=target;
  assert.equal((await install()).installed,'v1.3.0');
  assert.equal(u.status().progress.stage,'restart');
  assert.ok(!u.status().progress.failed);
  assert.equal(f.local('rev-parse','HEAD'),target);
});

test('Git 安全重试仅适用于临时传输和证书问题，拒绝代理、权限、限流及吊销错误',()=>{
  const fallback=stderr=>retryTransports({stderr},'win32');
  assert.deepEqual(fallback('SSL certificate problem: unable to get local issuer certificate'),['windows','bundled']);
  assert.deepEqual(fallback('curl 92 HTTP/2 stream error'),['http1']);
  for (const reason of ['SSL certificate revoked','proxy SSL certificate','HTTP 403','HTTP 429',
    'authentication failed','schannel: certificate revocation check failed','pinned public key','local checkout failed']) {
    assert.deepEqual(fallback(reason),[],reason);
  }
  assert.match(progressView({stage:'download',transport:'windows'}).title,/Windows 证书/);
  assert.match(progressView({stage:'download',transport:'bundled'}).title,/内置证书/);
});

test('证书异常可重试版本查询、变更预览和安装，仅快进一次且保留 Git 配置与旧设置',async t=>{
  const f=fixture(t);
  f.changelog(logEntry('1.3.0'));
  const target=f.release('1.3.0');
  f.publish('tag','-a','v1.3.0','-m','release');
  const config=f.local('config','--local','--list');
  const prefs=join(f.home,'preferences.json');
  writeFileSync(prefs,'{"directions":["Java"]}');
  const attempts=[];
  const updater=f.make({git:async(dir,args,receive,transport)=>{
    if (['ls-remote','fetch'].includes(args[0])) {
      attempts.push([args[0],transport,!!receive]);
      if (transport!=='bundled') throw Object.assign(Error('certificate error'),{code:128});
      return runGit(dir,args.map(a=>a==='origin'?f.source:a),receive,transport);
    }
    assert.equal(transport,undefined);
    return f.options.git(dir,args,receive);
  }});
  const plan=await updater.inspect({force:true});
  assert.equal(plan.latest,'v1.3.0');
  assert.equal((await updater.notes()).entries[0].tag,'v1.3.0');
  assert.equal((await updater.install({confirm:true,token:plan.token})).installed,'v1.3.0');
  assert.equal(f.local('rev-parse','HEAD'),target);
  assert.equal(f.local('config','--local','--list'),config);
  assert.equal(readFileSync(prefs,'utf8'),'{"directions":["Java"]}');
  assert.equal(f.calls.filter(a=>a[0]==='merge').length,1);
  assert.deepEqual(attempts.filter(a=>a[1]==='bundled').map(([cmd,,progress])=>[cmd,progress]),
    [['ls-remote',false],['fetch',false],['ls-remote',false],['fetch',true]]);
});

test('重试前复核来源，切换仓库、证书持续失败或权限被拒均不覆盖当前安装',async t=>{
  const f=fixture(t);
  f.release('1.3.0');
  f.publish('tag','v1.3.0');
  for (const [mode,reason] of [['denied',/权限/],['cert',/证书/],['changed',/origin 未指向 Gitee/],['switched',/来源已变化/]]) {
    f.local('remote','set-url','origin',origin);
    let count=0;
    const u=f.make({git:async(dir,args,onReceive)=>{
      if (args[0]!=='fetch') return f.options.git(dir,args,onReceive);
      count++;
      if (mode==='changed') f.local('remote','set-url','origin','https://example.invalid/repo');
      if (mode==='switched') f.local('remote','set-url','origin','git@gitee.com:cccrobin/boss-agent.git');
      throw Error(mode==='denied'?'HTTP 403':'SSL certificate error test-secret');
    }});
    const {token}=await u.inspect({force:true});
    await assert.rejects(u.install({confirm:true,token}),reason);
    assert.equal(count,mode==='cert' ? (process.platform==='win32'?3:2) : 1);
    assert.equal(f.local('rev-parse','HEAD'),f.start);
    assert.equal(f.local('tag','-l','v1.3.0'),'');
    assert.equal(existsSync(join(f.home,'apply.lock')),false);
    assert.doesNotMatch(JSON.stringify(u.status()),/test-secret/);
  }
});

test('更新日志只接收二开版正式章节，按数值排序并限定升级范围',()=>{
  const entries=parseChangelog([logEntry('1.9.0'),logEntry('1.10.0','修复','<b>不会当作网页渲染</b>'),
    '### 优化\n- 第二项',logEntry('1.9.0'),logEntry('1.8.0'),logEntry('1.11.0'),logEntry('1.12.0-rc'),
    logEntry('1.13.0','未知'),logEntry('01.14.0'),logEntry('1.15.0','新增','x'.repeat(501)),
    '# Upstream boss-job-agent',logEntry('0.8.1')].join('\n').replaceAll('\n','\r\n'));
  assert.deepEqual(entries.map(v=>v.tag),['v1.11.0','v1.10.0','v1.9.0','v1.8.0']);
  assert.deepEqual(changesBetween(entries,'v1.8.0','v1.10.0').map(v=>v.tag),['v1.10.0','v1.9.0']);
  assert.deepEqual(entries[1].groups,[{title:'修复',items:['<b>不会当作网页渲染</b>']},{title:'优化',items:['第二项']}]);
});

test('升级说明在未打开管理台时保留，连续升级合并；旧版重启和损坏的记录能降级',t=>{
  const {home}=homeForTest(t);
  const history=parseChangelog(['1.2.0','1.2.1','1.3.0'].map(v=>logEntry(v)).join('\n'));
  const open=(version,justUpdated)=>releaseInbox(home,version,justUpdated);
  assert.equal(open('v1.2.0').pending(),false);
  open('v1.2.0').installed('v1.2.1');
  open('v1.2.1').installed('v1.3.0');
  const upgraded=open('v1.3.0');
  assert.deepEqual(upgraded.take('v1.2.1',history),{});
  assert.deepEqual(upgraded.take('v1.3.0',history).entries.map(v=>v.tag),['v1.3.0','v1.2.1']);
  assert.equal(open('v1.3.0','v1.3.0').pending(),false);
  writeFileSync(join(home,'release-notes.json'),'{');
  assert.equal(open('v1.3.0').pending(),false);
  assert.deepEqual(open('v1.3.0','v1.3.0').take('v1.3.0',history).entries.map(v=>v.tag),['v1.3.0']);
});

test('Git 2.20 可检查分支、隔离预览并快进更新，仍拒绝分离的 HEAD',async t=>{
  const f=fixture(t);
  f.changelog(logEntry('1.3.0'));
  const target=f.release('1.3.0');
  f.publish('tag','-a','v1.3.0','-m','release');
  const fetchHead=join(f.root,'.git','FETCH_HEAD');
  writeFileSync(fetchHead,'本地下载记录');
  let scratch;
  const u=f.make({git:async(dir,args)=>{
    assert.ok(!args.includes('--show-current') && !args.includes('--no-autostash'));
    if (args.includes('--no-write-fetch-head')) {
      throw Object.assign(new Error('usage'),{code:129,stderr:"error: unknown option 'no-write-fetch-head'"});
    }
    if (dir===f.root) return f.options.git(dir,args);
    if (args[0]==='init') {
      assert.ok(args.includes('--bare'));
      scratch=dir;
    }
    assert.equal(dir,scratch);
    if (args[0]==='fetch') {
      assert.ok(args.includes(origin) && args.includes('refs/tags/v1.3.0'));
      args=args.map(arg=>arg===origin ? f.source : arg);
    }
    return runGit(dir,args);
  }});
  f.local('checkout','--detach','-q',f.start);
  const detached=await u.inspect();
  assert.match(detached.blocked,/master/);
  assert.equal(detached.progress.stage,'prepare');
  assert.ok(detached.progress.failed);
  assert.equal(detached.token,'');
  f.local('checkout','-q','master');
  const plan=await u.inspect({force:true});
  assert.equal(plan.progress,undefined);
  assert.ok(plan.token);
  assert.deepEqual((await u.notes()).entries.map(v=>v.tag),['v1.3.0']);
  assert.ok(scratch && !existsSync(scratch));
  assert.equal(readFileSync(fetchHead,'utf8'),'本地下载记录');
  assert.equal(f.local('tag','-l','v1.3.0'),'');
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  assert.equal((await u.install({confirm:true,token:plan.token})).installed,'v1.3.0');
  assert.equal(f.local('rev-parse','HEAD'),target);
});

test('预览读取目标提交的跨版说明，复用并发下载，不改分支、标签、工作区或 FETCH_HEAD；安装后只展示一次',async t=>{
  const f=fixture(t);
  const notes=['1.2.0','1.2.1','1.3.0','1.4.0'].map(v=>logEntry(v)).join('\n');
  f.changelog(notes);
  f.release('1.3.0');
  f.publish('tag','-a','v1.3.0','-m','release');
  f.changelog(logEntry('1.4.0'));
  f.release('1.4.0');
  const fetchHead=join(f.root,'.git','FETCH_HEAD');
  writeFileSync(fetchHead,'保留本地下载记录');
  const u=f.make();
  const {token}=await u.inspect();
  assert.deepEqual(await u.notes({local:true}),{history:[]});
  assert.equal(f.calls.some(([cmd])=>cmd==='fetch'),false);
  const [a,b]=await Promise.all([u.notes(),u.notes()]);
  assert.deepEqual(a,b);
  assert.deepEqual(a.entries.map(v=>v.tag),['v1.3.0','v1.2.1']);
  assert.equal(f.calls.filter(([cmd])=>cmd==='fetch').length,1);
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  assert.equal(f.local('rev-parse','origin/master'),f.start);
  assert.equal(f.local('tag','-l','v1.3.0'),'');
  assert.equal(f.local('status','--porcelain'),'');
  assert.equal(readFileSync(fetchHead,'utf8'),'保留本地下载记录');
  assert.equal(u.status().token,token);
  await u.install({confirm:true,token});
  const {post}=await serve(t,f,{updateOptions:{...f.options,justUpdated:'v1.3.0'}});
  assert.equal((await post('updates/status')).notesPending,true);
  await post('updates/whats-new',{current:'v1.3.0'},403,'https://example.com');
  assert.deepEqual(await post('updates/whats-new',{current:'v1.2.0'}),{});
  const results=await Promise.all([1,2].map(()=>post('updates/whats-new',{current:'v1.3.0'})));
  assert.deepEqual(results.filter(r=>r.entries).map(r=>r.entries),[a.entries]);
  assert.equal((await post('updates/status')).notesPending,false);
  assert.equal(f.make().status().notesPending,false);
  const history=await post('updates/notes',{local:true});
  assert.deepEqual(history.history.map(v=>v.tag),['v1.3.0','v1.2.1','v1.2.0']);
});

test('查看说明失败可重试，不泄露 Git 错误、不影响安装；不接受浏览器指定远端或文件',async t=>{
  const f=fixture(t);
  f.changelog(logEntry('1.3.0'));
  f.release('1.3.0');
  f.publish('tag','v1.3.0');
  let offline=true;
  const {post}=await serve(t,f,{onUpdated:()=>{},updateOptions:{...f.options,git:(root,args)=>{
    if (offline && args[0]==='fetch') throw new Error('private credential');
    return f.options.git(root,args);
  }}});
  const {token}=await post('updates/check');
  const failed=await post('updates/notes');
  assert.deepEqual(failed,{history:[],latest:'v1.3.0',entries:[]});
  assert.equal((await post('updates/status')).token,token);
  offline=false;
  const retried=await post('updates/notes',{tag:'v9.9.9',origin:'https://example.invalid',path:'resume.md'});
  assert.equal(retried.entries[0].tag,'v1.3.0');
  assert.equal((await post('updates/install',{confirm:true,token})).installed,'v1.3.0');
});

test('只认三段数字正式标签，按数值比较，区分带注释标签和普通标签',()=>{
  const tags = [ref(1,'v1.9.9'),ref(2,'v1.10.0'),ref(3,'v1.10.0^{}'),ref(4,'v2.0.0-rc1'),
    ref(5,'v2.0.0;bad'),ref(6,'v02.5.6'),ref(7,'v9.0.0^{}'),'bad\trefs/tags/v8.0.0'];
  assert.deepEqual(latestRelease(tags.reverse().join('\r\n')),{tag:'v1.10.0',object:hash(2),commit:hash(3)});
  assert.deepEqual(latestRelease(ref(4,'v1.2.1')),{tag:'v1.2.1',object:hash(4),commit:hash(4)});
  assert.equal(latestRelease(ref(8,'v1.2')),undefined);
  assert.match(versionNotice({current:'v1.2.0',latest:'v1.3.0',available:true,mode:'auto'},'v1.2.0'),/下次启动/);
  assert.match(versionNotice({current:'v1.3.0'},'v1.2.0'),/刷新页面/);
  assert.match(versionNotice({current:'v1.2.0',mode:'auto',issue:'网络异常'},'v1.2.0'),/跳过自动更新.*网络异常/);
  assert.equal(versionNotice({current:'v1.2.0'},'v1.2.0'),'');
});

test('默认只提醒，更新偏好按数据目录保存，损坏时禁止自动安装',t=>{
  const {env,home} = homeForTest(t);
  const updater = createUpdater({env});
  assert.equal(updater.status().mode,'notify');
  assert.throws(()=>updater.save('git pull'),/有效/);
  assert.equal(updater.save('auto').mode,'auto');
  assert.equal(createUpdater({env}).status().mode,'auto');
  assert.equal(updater.save('manual').mode,'manual');
  assert.deepEqual(JSON.parse(readFileSync(join(home,'updates.json'))),{mode:'manual'});
  writeFileSync(join(home,'updates.json'),'{bad');
  const fresh = createUpdater({env});
  assert.equal(fresh.status().mode,'manual');
  assert.match(fresh.status().issue,/无法读取/);
  assert.equal(fresh.save('notify').issue,'');
  assert.throws(()=>createUpdater({env,managed:false}).save('auto'),/npm run web/);
});

test('合并并发检查，缓存 5 分钟，失败后 1 分钟重试，不泄露 Git 错误或访问陌生仓库',async t=>{
  const {base,env} = homeForTest(t);
  writeFileSync(join(base,'package.json'),'{"name":"dsh-boss-job","version":"1.2.0"}');
  let remote = 'https://gitee.com/cccrobin/boss-agent.git.bad', count=0, fail=false, clock=10000;
  const updater = createUpdater({env,root:base,now:()=>clock,git:async (_,args)=>{
    if (args[0]==='rev-parse') return base;
    if (args[0]==='remote') return remote;
    assert.equal(args[0],'ls-remote');
    count++;
    if (fail) throw new Error('https://secret-password@example.invalid');
    return ref(1,'v1.2.0');
  }});
  assert.match((await updater.inspect()).issue,/origin/);
  assert.equal(count,0);
  remote='git@gitee.com:cccrobin/boss-agent.git';
  const [a,b]=await Promise.all([updater.inspect({force:true}),updater.inspect({force:true})]);
  assert.equal(a.available,false);
  assert.equal(a.checking,false);
  assert.equal(b.checking,false);
  assert.equal(count,1);
  assert.equal(a.nextCheckInMs,300000);
  assert.equal(a.checkOnReturn,false);
  clock+=300000-1;
  assert.equal(updater.status().nextCheckInMs,1);
  await updater.inspect();
  assert.equal(count,1);
  fail=true;
  clock++;
  const failed=await updater.inspect();
  assert.match(failed.issue,/连接 Gitee/);
  assert.doesNotMatch(JSON.stringify(failed),/secret-password/);
  assert.equal(count,2);
  assert.equal(failed.token,'');
  assert.equal(failed.nextCheckInMs,60000);
  fail=false;
  clock+=59999;
  await updater.inspect();
  assert.equal(count,2);
  clock++;
  const recovered=await updater.inspect();
  assert.equal(count,3);
  assert.equal(recovered.issue,'');
  assert.equal(recovered.nextCheckInMs,300000);
});

test('切到自动模式立即发现刚发布的标签，后台恢复有冷却，多页合并，手动模式仅响应主动检查',async t=>{
  const f=fixture(t);
  let clock=100000;
  const {post}=await serve(t,f,{onUpdated:()=>assert.fail('发现新版不能直接安装'),
    updateOptions:{...f.options,now:()=>clock}});
  const count=()=>f.calls.filter(([cmd])=>cmd==='ls-remote').length;
  const initial=await post('updates/check');
  assert.equal(initial.mode,'notify');
  assert.equal(initial.available,false);
  assert.equal(count(),1);
  f.release('1.2.1');
  f.publish('tag','v1.2.1');
  assert.equal((await post('updates/save',{mode:'auto'})).nextCheckInMs,0);
  const next=await post('updates/check');
  assert.equal(next.available,true);
  assert.equal(next.latest,'v1.2.1');
  assert.equal(count(),2);
  f.release('1.3.0');
  f.publish('tag','v1.3.0');
  clock+=59999;
  const foreground=()=>post('updates/check',{foreground:true});
  assert.equal((await foreground()).checkOnReturn,false);
  assert.equal(count(),2);
  clock++;
  assert.equal((await post('updates/status')).checkOnReturn,true);
  assert.equal((await post('updates/check')).latest,'v1.2.1');
  const pages=await Promise.all([foreground(),foreground(),foreground()]);
  assert.ok(pages.every(value=>value.latest==='v1.3.0'));
  assert.equal(count(),3);
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  assert.equal(f.calls.some(([cmd])=>cmd==='merge'||cmd==='fetch'),false);
  assert.equal((await post('updates/save',{mode:'manual'})).nextCheckInMs,null);
  clock+=3600000;
  assert.equal((await foreground()).checkOnReturn,false);
  await post('updates/check');
  assert.equal(count(),3);
  await post('updates/check',{force:true});
  assert.equal(count(),4);
  assert.equal((await post('updates/save',{mode:'notify'})).nextCheckInMs,0);
  await post('updates/check');
  assert.equal(count(),5);
  clock-=3600000;
  assert.equal((await post('updates/status')).nextCheckInMs,0);
});

test('真实 Git 快进至确认过的正式标签，不安装之后的 master 提交，保留用户数据',async t=>{
  const f=fixture(t);
  const target=f.release('1.3.0');
  f.publish('tag','-a','v1.3.0','-m','stable');
  const head=f.release('1.4.0');
  f.publish('tag','v1.4.0-beta');
  writeFileSync(join(f.home,'resume.md'),'用户简历');
  const u=f.make();
  const state=await u.inspect();
  assert.equal(state.latest,'v1.3.0',state.issue);
  assert.ok(state.token,state.blocked);
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  await assert.rejects(u.install({token:state.token}),/确认/);
  await assert.rejects(u.install({token:'other',confirm:true}),/确认/);
  const guard=acquireApplyLock(f.env);
  try {
    assert.equal(u.status().token,'');
    await assert.rejects(u.install({token:state.token,confirm:true}),/空闲/);
  } finally { guard.release(); }
  const install=u.install({token:state.token,confirm:true});
  assert.equal(u.busy(),true);
  await assert.rejects(u.install({token:state.token,confirm:true}),/确认/);
  assert.equal((await install).installed,'v1.3.0');
  assert.equal(f.local('rev-parse','HEAD'),target);
  assert.equal(f.local('rev-parse','origin/master'),head);
  assert.equal(f.local('rev-parse','v1.3.0^{commit}'),target);
  assert.equal(f.local('status','--porcelain'),'');
  assert.equal(existsSync(join(f.home,'apply.lock')),false);
  assert.equal(readFileSync(join(f.home,'resume.md'),'utf8'),'用户简历');
  assert.equal(f.make({justUpdated:'v1.3.0'}).status().justUpdated,true);
  assert.equal(f.calls.filter(([cmd])=>cmd==='merge').length,1);
});

test('切换分支、有未跟踪文件、检查后编辑、远端改版或本地独立提交时均不覆盖',async t=>{
  const f=fixture(t);
  f.release('1.3.0');
  f.publish('tag','v1.3.0');
  const u=f.make();
  const refresh=()=>u.inspect({force:true});
  const install=token=>u.install({token,confirm:true});
  f.local('checkout','-qb','work');
  assert.match((await refresh()).blocked,/master/);
  f.local('checkout','-q','master');
  const scratch=join(f.root,'note.txt');
  writeFileSync(scratch,'file');
  assert.match((await refresh()).blocked,/未跟踪/);
  rmSync(scratch);
  const fresh=await refresh();
  const file=join(f.root,'package.json'), pkg=readFileSync(file,'utf8');
  writeFileSync(file,pkg+'\n');
  await assert.rejects(install(fresh.token),/本地改动/);
  assert.equal(readFileSync(file,'utf8'),pkg+'\n');
  writeFileSync(file,pkg);
  const approved=await refresh();
  f.release('1.3.1');
  f.publish('tag','-f','v1.3.0');
  await assert.rejects(install(approved.token),/远端版本已变化/);
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  f.publish('tag','v1.3.1');
  f.local('commit','-q','--allow-empty','-m','local work');
  const own=f.local('rev-parse','HEAD');
  await assert.rejects(install((await refresh()).token),/独立提交/);
  assert.equal(f.local('rev-parse','HEAD'),own);
  assert.equal(existsSync(join(f.home,'apply.lock')),false);
  assert.equal(f.calls.some(([cmd])=>cmd==='merge'),false);
});

test('只允许 master 历史上的同项目正式版，依赖或版本不符时拒绝安装',async t=>{
  const f=fixture(t);
  const u=f.make();
  async function reject(message) {
    const info=await u.inspect({force:true});
    assert.ok(info.token,info.blocked||info.issue);
    await assert.rejects(u.install({confirm:true,token:info.token}),message);
    assert.equal(f.local('rev-parse','HEAD'),f.start);
    assert.equal(existsSync(join(f.home,'apply.lock')),false);
  }
  f.release('1.3.0');
  f.publish('tag','v1.3.1');
  await reject(/版本号不一致/);
  f.release('1.4.0',{dependencies:{example:'1.0.0'}});
  f.publish('tag','v1.4.0');
  await reject(/依赖有变化/);
  f.publish('checkout','-qb','outside');
  f.release('1.5.0');
  f.publish('tag','v1.5.0');
  f.publish('checkout','-q','master');
  await reject(/master 历史/);
  assert.equal(f.calls.some(([cmd])=>cmd==='merge'),false);
});

async function serve(t,f,options) {
  const server=await startWeb({port:0,env:f.env,updateOptions:f.options,...options});
  const url='http://127.0.0.1:'+server.address().port;
  t.after(async()=>{ if (server.listening) { server.close(); await once(server,'close'); } });
  const post=async (name,data={},status=200,origin=url)=>{
    const res=await fetch(url+'/api/'+name,{method:'POST',headers:{origin,'content-type':'application/json','x-boss-local':'1'},
      body:JSON.stringify(data)});
    const body=await res.json();
    assert.equal(res.status,status,body.error);
    return body;
  };
  return {server,url,post};
}

test('管理台更新接口只准本机同源操作，嵌入式服务、未确认请求都不能安装',async t=>{
  const f=fixture(t);
  f.release('1.3.0');
  f.publish('tag','v1.3.0');
  const {post,url}=await serve(t,f);
  await post('updates/save',{mode:'auto'},403,'https://example.com');
  await post('updates/save',{mode:'auto'},400);
  await post('updates/save',{mode:'idle'},400);
  assert.equal((await post('updates/status')).managed,false);
  assert.equal((await post('updates/check')).token,'');
  await post('updates/install',{confirm:true,token:'invented'},400);
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  for (const file of ['/updates.css','/updates.js','/release-notes.js']) assert.equal((await fetch(url+file)).status,200);
  assert.equal((await fetch(url+'/CHANGELOG.md')).status,404);
  assert.equal((await fetch(url+'/runtime.mjs')).status,404);
});

test('空闲时通过 Web 安装并重启，更新过程中拦截其他写操作并允许查询进度',async t=>{
  const f=fixture(t);
  const target=f.release('1.3.0');
  f.publish('tag','v1.3.0');
  let start,finish;
  const updating=new Promise(resolve=>{start=resolve;});
  const wait=new Promise(resolve=>{finish=resolve;});
  let clock=100;
  const opts={...f.options,now:()=>clock,git:async (root,args,report)=>{
    if (args[0]==='fetch') {
      assert.ok(args.includes('--progress'));
      report(46);
      start();
      await wait;
    }
    return f.options.git(root,args);
  }};
  let restarted='';
  const {post,server}=await serve(t,f,{updateOptions:opts,onUpdated:tag=>{restarted=tag;}});
  const {token}=await post('updates/check');
  assert.ok(token);
  await post('updates/install',{token,confirm:false},400);
  const closed=once(server,'close');
  const pending=post('updates/install',{token,confirm:true});
  await Promise.race([updating,pending.then(()=>assert.fail('未开始下载就结束了安装'))]);
  try {
    clock+=3700;
    const active=await post('updates/status');
    assert.equal(active.installing,true);
    assert.deepEqual(active.progress,{stage:'download',startedAt:100,elapsedMs:3700,downloadPercent:46});
    const opening=(await post('state')).startupUpdate;
    assert.equal(opening.installing,true);
    assert.deepEqual(opening.progress,active.progress);
    await post('resume/save',{text:'不能写入'},400);
    assert.equal(existsSync(join(f.home,'resume.md')),false);
  } finally { finish(); }
  const completed=await pending;
  assert.equal(completed.installed,'v1.3.0');
  assert.equal(completed.progress.stage,'restart');
  assert.equal(completed.progress.downloadPercent,undefined);
  await closed;
  assert.equal(restarted,'v1.3.0');
  assert.equal(f.local('rev-parse','HEAD'),target);
});

test('原启动时模式安装一次，重启后不循环',async t=>{
  const f=fixture(t);
  const target=f.release('1.3.0');
  f.publish('tag','v1.3.0');
  f.make().save('auto');
  let installed='';
  const {server,post}=await serve(t,f,{onUpdated:tag=>{installed=tag;}});
  assert.equal((await post('state')).startupUpdate.mode,'auto');
  await once(server,'close',{signal:AbortSignal.timeout(30000)});
  assert.equal(installed,'v1.3.0');
  assert.equal(f.local('rev-parse','HEAD'),target);
  const checks=f.calls.length;
  const second=await serve(t,f,{updateOptions:{...f.options,justUpdated:'v1.3.0'},onUpdated:()=>assert.fail('重启循环')});
  assert.equal((await second.post('updates/status')).justUpdated,true);
  assert.equal(f.calls.length,checks);
});

async function checked(post) {
  const until=Date.now()+10000;
  do {
    const value=await post('updates/status');
    if (value.checkedAt!=null && !value.checking) return value;
    await new Promise(resolve=>setTimeout(resolve,50));
  } while (Date.now()<until);
  assert.fail('未完成后台检查');
}

test('空闲模式切换后无需页面驱动即可发现新版，跟进锁释放后自动安装且只重启一次',async t=>{
  const f=fixture(t);
  const target=f.release('1.3.0');
  f.publish('tag','-a','v1.3.0','-m','release');
  const restarts=[];
  const {post,server}=await serve(t,f,{onUpdated:tag=>restarts.push(tag)});
  const lock=acquireApplyLock(f.env,{followupId:'busy'});
  try {
    assert.equal((await post('updates/save',{mode:'idle'})).mode,'idle');
    assert.equal(f.make().status().mode,'idle');
    const data=await checked(post);
    assert.ok(data.available && data.waitingForIdle);
    assert.equal(data.token,'');
    assert.match(versionNotice(data,data.current),/等待.*空闲/);
    assert.equal(f.calls.filter(([cmd])=>cmd==='ls-remote').length,1);
    assert.ok(!f.calls.some(([cmd])=>cmd==='fetch' || cmd==='merge'));
    assert.equal(f.local('rev-parse','HEAD'),f.start);
  } finally { lock.release(); }
  // Do not issue a status/check request after releasing the lock.
  await once(server,'close',{signal:AbortSignal.timeout(22000)});
  assert.deepEqual(restarts,['v1.3.0']);
  assert.equal(f.local('rev-parse','HEAD'),target);
  assert.equal(f.calls.filter(([cmd])=>cmd==='merge').length,1);
  assert.equal(f.calls.filter(([cmd])=>cmd==='ls-remote').length,2);
  const count=f.calls.length;
  const fresh=await serve(t,f,{onUpdated:()=>assert.fail('不能循环重启'),updateOptions:{...f.options,justUpdated:'v1.3.0'}});
  const status=await fresh.post('updates/status');
  assert.equal(status.mode,'idle');
  assert.ok(status.justUpdated && status.nextCheckInMs>290000);
  assert.equal(f.calls.length,count);
});

test('空闲模式启动后遇未完成的浏览器操作先等待，切换成提醒或手动会撤销待安装',async t=>{
  const f=fixture(t);
  f.make().save('idle');
  let started,release;
  const checking=new Promise(resolve=>{started=resolve;});
  const finish=new Promise(resolve=>{release=resolve;});
  const {post}=await serve(t,f,{onUpdated:()=>assert.fail('不能重启'),handlers:{
    boss_doctor:async()=>{started();await finish;return {};}
  }});
  assert.equal((await checked(post)).available,false);
  f.release('1.3.0');
  f.publish('tag','v1.3.0');
  const active=post('connection');
  await Promise.race([checking,active.then(()=>assert.fail('检查未开始'))]);
  try {
    const info=await post('updates/check',{force:true});
    assert.equal(info.waitingForIdle,true);
    assert.equal(info.token,'');
    assert.equal((await post('updates/save',{mode:'notify'})).waitingForIdle,false);
  } finally { release();await active; }
  assert.ok((await post('updates/check')).token);
  await post('updates/save',{mode:'manual'});
  assert.equal((await post('updates/status')).mode,'manual');
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  assert.ok(!f.calls.some(([cmd])=>cmd==='fetch' || cmd==='merge'));
});

test('空闲检查期间更换模式不安装，工作区有改动也不会重启',async t=>{
  const f=fixture(t);
  f.release('1.3.0');
  f.publish('tag','v1.3.0');
  let started,release;
  const checking=new Promise(resolve=>{started=resolve;});
  const finish=new Promise(resolve=>{release=resolve;});
  const git=async (root,args)=>{
    if (args[0]==='ls-remote') {started();await finish;}
    return f.options.git(root,args);
  };
  const {post}=await serve(t,f,{updateOptions:{...f.options,git},onUpdated:()=>assert.fail('不能重启')});
  await post('updates/save',{mode:'idle'});
  try {
    await checking;
    const status=await post('updates/status');
    assert.equal(status.checking,true);
    assert.equal(status.progress.stage,'check');
    await post('updates/save',{mode:'auto'});
  } finally { release(); }
  const stopped=await checked(post);
  assert.equal(stopped.mode,'auto');
  assert.ok(stopped.available && stopped.token);
  const draft=join(f.root,'draft.txt');
  writeFileSync(draft,'不能覆盖');
  await post('updates/save',{mode:'idle'});
  const blocked=await checked(post);
  assert.match(blocked.blocked,/本地改动/);
  assert.equal(blocked.waitingForIdle,false);
  assert.equal(blocked.token,'');
  assert.match(versionNotice(blocked,blocked.current),/跳过自动更新/);
  assert.equal(readFileSync(draft,'utf8'),'不能覆盖');
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  assert.ok(!f.calls.some(([cmd])=>cmd==='fetch' || cmd==='merge'));
});

test('启动时遇到任务锁或断网会跳过安装，手动模式完全不访问远端',async t=>{
  const f=fixture(t);
  f.release('1.3.0');
  f.publish('tag','v1.3.0');
  const onUpdated=()=>assert.fail('不应重启');
  const settle=async post=>{
    for (let i=0;i<150;i++) {
      const data=await post('state');
      if (!data.startupUpdate) return post('updates/status');
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.fail('启动检查没有结束');
  };
  f.make().save('auto');
  const lease=acquireApplyLock(f.env);
  try {
    const {post}=await serve(t,f,{onUpdated});
    const status=await settle(post);
    assert.match(status.blocked,/空闲/);
    assert.equal(status.token,'');
  } finally { lease.release(); }
  const offline=await serve(t,f,{onUpdated,updateOptions:{...f.options,git:async (dir,args)=>{
    if (args[0]==='ls-remote') throw new Error('offline');
    return f.options.git(dir,args);
  }}});
  assert.match((await settle(offline.post)).issue,/网络/);
  assert.ok((await offline.post('state')).usage);
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  assert.equal(f.calls.some(([name])=>name==='fetch'),false);
  const count=f.calls.length;
  await offline.post('updates/save',{mode:'manual'});
  const manual=await serve(t,f,{onUpdated});
  assert.equal((await settle(manual.post)).mode,'manual');
  assert.equal(f.calls.length,count);
});

test('查询与下载之间标签再次移动时，拒绝替换已核对的提交',async t=>{
  const f=fixture(t);
  f.release('1.3.0');
  f.publish('tag','v1.3.0');
  const u=f.make({git:async (dir,args)=>{
    if (args[0]==='fetch') {
      f.release('1.3.1');
      f.publish('tag','-f','v1.3.0');
    }
    return f.options.git(dir,args);
  }});
  const {token}=await u.inspect();
  await assert.rejects(u.install({token,confirm:true}),/预览不一致/);
  assert.equal(f.local('rev-parse','HEAD'),f.start);
  assert.equal(f.local('tag','-l','v1.3.0'),'');
  assert.equal(existsSync(join(f.home,'apply.lock')),false);
});
