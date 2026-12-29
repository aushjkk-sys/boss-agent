import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const windows = {skip:process.platform !== 'win32'};
const origin = 'https://gitee.com/cccrobin/boss-agent.git';
const installer = new URL('../一键安装.bat',import.meta.url);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'boss-setup-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
  const download = join(root,'下载 & 资料 !');
  const local = join(root,'本地 程序 & 测试 !');
  const dest = join(local,'BossAgent'), home = join(root,'用户数据');
  const source = join(root,'upstream'), batch = join(download,'一键安装.bat');
  for (const dir of [download,local,home,join(source,'src')]) mkdirSync(dir,{recursive:true});
  copyFileSync(installer,batch);
  copyFileSync(new URL('../一键启动.bat',import.meta.url),join(source,'一键启动.bat'));
  writeFileSync(join(source,'package.json'),'{"name":"dsh-boss-job","type":"module"}');
  writeFileSync(join(source,'src','cli.mjs'),
    "import {appendFileSync} from 'node:fs'; import {join} from 'node:path';"+
    "appendFileSync(join(process.env.BOSS_JOB_HOME,'launch'),JSON.stringify(process.argv.slice(2))+'\\n');");
  const env = {SystemRoot:process.env.SystemRoot,ComSpec:process.env.ComSpec,Path:process.env.PATH,
    TEMP:root,TMP:root,USERPROFILE:root,LOCALAPPDATA:local,ProgramFiles:root,BOSS_JOB_HOME:home,
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(root,'no-global-config'),GIT_TERMINAL_PROMPT:'0',
    GIT_ALLOW_PROTOCOL:'file',GIT_CONFIG_COUNT:'1',GIT_CONFIG_VALUE_0:origin,
    GIT_CONFIG_KEY_0:'url.'+pathToFileURL(source).href+'.insteadOf'};
  const git = (cwd,...args)=>execFileSync('git.exe',['-c','user.name=Fixture','-c','user.email=test@example.invalid',
    ...args],{env,cwd,windowsHide:true,encoding:'utf8'}).trim();
  git(source,'init','-q','-b','master');
  git(source,'add','.');
  git(source,'commit','-qm','initial');
  const run = (extra={},file=batch,input='\r\n')=>{
    const result = spawnSync(process.env.ComSpec,['/d','/s','/c','""'+file+'""'],{
      env:{...env,...extra},cwd:root,windowsHide:true,windowsVerbatimArguments:true,encoding:'utf8',input,timeout:25000,
    });
    assert.ifError(result.error);
    assert.doesNotMatch(result.stderr,/not recognized|不是内部或外部命令|syntax of the command|命令语法不正确/i);
    return result;
  };
  const launches = ()=>existsSync(join(home,'launch')) ? readFileSync(join(home,'launch'),'utf8').trim().split('\n') : [];
  return {root,local,dest,home,source,git,batch,run,launches};
}

test('单独分发的安装脚本固定使用 Gitee master，不写入令牌、不强制拉取或重置',()=>{
  const body = readFileSync(installer,'utf8');
  assert.ok(body.startsWith('@echo off\r\n'));
  assert.doesNotMatch(body,/(?<!\r)\n/);
  assert.ok(body.includes('REPO='+origin));
  assert.match(body,/clone --branch master/);
  assert.doesNotMatch(body,/仓库邀请|接受邀请|有仓库权限|登录 Git|Gitee 账号|私有仓库/);
  assert.doesNotMatch(body,/git (?:pull|reset|clean)|--force|https:\/\/[^/\s]+@|credential\.helper|executionpolicy/i);
  assert.match(body,/Git\.Git/);
  assert.match(body,/OpenJS\.NodeJS\.LTS/);
});

test('单文件首次安装保留 master 跟踪关系并调用原启动脚本，再次双击离线复用',windows,t=>{
  const f = fixture(t);
  const fresh = f.run();
  assert.equal(fresh.status,0,fresh.stdout+fresh.stderr);
  assert.ok(fresh.stdout.includes('安装位置 "'+f.dest+'"'));
  assert.equal(f.git(f.dest,'config','--local','--get','remote.origin.url'),origin);
  assert.equal(f.git(f.dest,'rev-parse','--abbrev-ref','@{upstream}'),'origin/master');
  assert.equal(f.git(f.dest,'status','--porcelain'),'');
  assert.deepEqual(f.launches(),['["web","--open"]']);
  assert.deepEqual(readdirSync(f.local),['BossAgent']);
  writeFileSync(join(f.dest,'note.txt'),'personal');
  writeFileSync(join(f.home,'settings.json'),'keep');
  const second = f.run({GIT_ALLOW_PROTOCOL:'none'});
  assert.equal(second.status,0,second.stdout+second.stderr);
  assert.match(second.stdout,/已安装/);
  assert.equal(readFileSync(join(f.dest,'note.txt'),'utf8'),'personal');
  assert.equal(readFileSync(join(f.home,'settings.json'),'utf8'),'keep');
  assert.equal(f.launches().length,2);
});

test('从已克隆的项目内运行时直接复用，不重复下载到本地应用目录',windows,t=>{
  const f = fixture(t);
  f.git(f.source,'remote','add','origin',origin);
  const file = join(f.source,'一键安装.bat');
  copyFileSync(installer,file);
  const result = f.run({GIT_ALLOW_PROTOCOL:'none'},file);
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.equal(f.launches().length,1);
  assert.equal(existsSync(f.dest),false);
});

test('下载被拒或仓库不完整时不启动、不占用正式安装目录，可直接重试',windows,t=>{
  const f = fixture(t);
  const rejected = f.run({GIT_ALLOW_PROTOCOL:'none'});
  assert.equal(rejected.status,1,rejected.stdout+rejected.stderr);
  assert.match(rejected.stdout,/下载失败。请检查网络连接.*仓库地址/);
  assert.ok(rejected.stdout.includes('仓库地址 '+origin));
  assert.match(rejected.stdout,/重新双击本脚本即可重试/);
  assert.equal(existsSync(f.dest),false);
  f.git(f.source,'rm','-q','src/cli.mjs');
  f.git(f.source,'commit','-qm','incomplete');
  const invalid = f.run();
  assert.equal(invalid.status,1,invalid.stdout+invalid.stderr);
  assert.match(invalid.stdout,/项目文件不完整/);
  assert.match(invalid.stdout,/未覆盖或运行/);
  assert.equal(existsSync(f.dest),false);
  assert.deepEqual(f.launches(),[]);
  f.git(f.source,'revert','--no-edit','HEAD');
  const retry = f.run();
  assert.equal(retry.status,0,retry.stdout+retry.stderr);
  assert.equal(f.launches().length,1);
});

test('不会覆盖同名目录、启动其他仓库或执行被替换的启动脚本',windows,t=>{
  const f = fixture(t);
  mkdirSync(f.dest);
  const note = join(f.dest,'keep.txt');
  writeFileSync(note,'keep');
  assert.equal(f.run().status,1);
  assert.equal(readFileSync(note,'utf8'),'keep');
  f.git(f.dest,'init','-q','-b','master');
  f.git(f.dest,'remote','add','origin','https://example.invalid/boss-agent.git');
  mkdirSync(join(f.dest,'src'));
  for (const file of ['一键启动.bat','package.json','src/cli.mjs']) copyFileSync(join(f.source,file),join(f.dest,file));
  f.git(f.dest,'add','.');
  f.git(f.dest,'commit','-qm','other');
  assert.equal(f.run().status,1);
  f.git(f.dest,'remote','set-url','origin',origin);
  writeFileSync(join(f.dest,'一键启动.bat'),'@echo unsafe>executed.txt\r\n');
  assert.equal(f.run().status,1);
  assert.equal(existsSync(join(f.dest,'executed.txt')),false);
  assert.deepEqual(f.launches(),[]);
});

test('无 WinGet 时分别提示缺失的环境和下载地址，不尝试克隆',windows,t=>{
  const f = fixture(t);
  const missingGit = f.run({Path:dirname(process.execPath)});
  assert.equal(missingGit.status,1,missingGit.stdout+missingGit.stderr);
  assert.match(missingGit.stdout,/git-scm\.com/);
  const git = execFileSync('where.exe',['git.exe'],{encoding:'utf8'}).split(/\r?\n/)[0];
  const missingNode = f.run({Path:dirname(git)});
  assert.equal(missingNode.status,1,missingNode.stdout+missingNode.stderr);
  assert.match(missingNode.stdout,/nodejs\.org/);
  assert.equal(existsSync(f.dest),false);
  assert.deepEqual(f.launches(),[]);
});

test('WinGet 需要逐项同意，安装后无需重开窗口即可识别 Node.js 并启动',windows,t=>{
  const f = fixture(t);
  const tools = join(f.root,'模拟工具');
  mkdirSync(tools);
  // Use Node as a local WinGet stand-in. Only the fixture's install script runs.
  copyFileSync(process.execPath,join(tools,'winget.exe'));
  const log = join(f.local,'packages.json');
  writeFileSync(join(f.local,'install'),[
    "const fs = require('node:fs'), path = require('node:path');",
    "fs.writeFileSync('packages.json',JSON.stringify(process.argv.slice(2)));",
    "if(process.argv[3]!=='OpenJS.NodeJS.LTS') process.exit(1);",
    "const target = path.join(process.env.ProgramFiles,'nodejs');",
    "fs.mkdirSync(target);",
    "fs.linkSync(process.execPath,path.join(target,'node.exe'));",
  ].join('\n'));
  const declined = f.run({Path:tools},f.batch,'N\r\n');
  assert.equal(declined.status,1,declined.stdout+declined.stderr);
  assert.match(declined.stdout,/按 Y 安装/,declined.stdout+declined.stderr);
  assert.equal(existsSync(log),false);
  const failed = f.run({Path:tools},f.batch,'Y\r\n');
  assert.equal(failed.status,1,failed.stdout+failed.stderr);
  assert.match(failed.stdout,/git-scm\.com/);
  assert.deepEqual(JSON.parse(readFileSync(log)),['--id','Git.Git','--exact','--source','winget']);
  assert.equal(existsSync(f.dest),false);
  const git = execFileSync('where.exe',['git.exe'],{encoding:'utf8'}).split(/\r?\n/)[0];
  const installed = f.run({Path:tools+';'+dirname(git)},f.batch,'Y\r\n');
  assert.equal(installed.status,0,installed.stdout+installed.stderr);
  assert.deepEqual(JSON.parse(readFileSync(log)),['--id','OpenJS.NodeJS.LTS','--exact','--source','winget']);
  assert.deepEqual(f.launches(),['["web","--open"]']);
});
