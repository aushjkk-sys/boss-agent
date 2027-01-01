import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const windows = {skip:process.platform !== 'win32'};
const origin = 'https://gitee.com/cccrobin/boss-agent.git';
const installer = new URL('../boss投递助手一键安装.bat',import.meta.url);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'boss-setup-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
  const download = join(root,'下载 & 资料 !');
  const local = join(root,'本地 程序 & 测试 !');
  const dest = join(local,'BossAgent'), home = join(root,'用户数据');
  const source = join(root,'upstream'), batch = join(download,'boss投递助手一键安装.bat');
  for (const dir of [download,local,home,join(source,'src')]) mkdirSync(dir,{recursive:true});
  copyFileSync(installer,batch);
  copyFileSync(new URL('../boss投递助手一键启动.bat',import.meta.url),join(source,'boss投递助手一键启动.bat'));
  copyFileSync(new URL('../一键启动.bat',import.meta.url),join(source,'一键启动.bat'));
  writeFileSync(join(source,'package.json'),'{"name":"dsh-boss-job","type":"module"}');
  writeFileSync(join(source,'src','cli.mjs'),
    "import {appendFileSync} from 'node:fs'; import {join} from 'node:path';"+
    "appendFileSync(join(process.env.BOSS_JOB_HOME,'launch'),JSON.stringify(process.argv.slice(2))+'\\n');");
  const env = {SystemRoot:process.env.SystemRoot,ComSpec:process.env.ComSpec,Path:process.env.PATH,
    TEMP:root,TMP:root,USERPROFILE:root,LOCALAPPDATA:local,ProgramFiles:root,BOSS_JOB_HOME:home,
    // The legacy / unsupported-platform cases must never contact a live mirror.
    PROCESSOR_ARCHITECTURE:'x86',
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

test('独立安装与项目内启动使用同一套便携工具优先级和数据能力检测',()=>{
  const probes=file=>readFileSync(file,'utf8').match(/\r\n:find_git\r\n([\s\S]+?)\r\n:(?:portable_git|need_node)\r\n/)[1].trim();
  assert.equal(probes(installer),probes(new URL('../boss投递助手一键启动.bat',import.meta.url)));
});

test('已有 SQLite 数据或迁移标志时拒绝旧 Node，取消修复不克隆、不触碰历史文件',windows,t=>{
  const f=fixture(t), launch=join(f.source,'boss投递助手一键启动.bat');
  copyFileSync(f.batch,join(f.source,'boss投递助手一键安装.bat'));
  // Exercise the real checks without requiring an obsolete Node on every CI worker.
  for (const file of [launch,join(f.source,'boss投递助手一键安装.bat')]) {
    writeFileSync(file,readFileSync(file,'utf8').replace("process.getBuiltinModule?.('node:sqlite')?.DatabaseSync",'false'));
  }
  writeFileSync(join(f.home,'preferences.json'),'keep');
  assert.equal(f.run({},launch).status,0);
  for (const name of ['boss-agent.sqlite.ready','boss-agent.sqlite']) {
    writeFileSync(join(f.home,name),'preserved');
    const r=f.run({PROCESSOR_ARCHITECTURE:'AMD64'},launch,'N\r\n');
    assert.equal(r.status,1,r.stdout+r.stderr);
    assert.match(r.stdout,/SQLite.*已取消/s);
    assert.equal(readFileSync(join(f.home,name),'utf8'),'preserved');
    rmSync(join(f.home,name));
  }
  assert.equal(f.launches().length,1);
  assert.equal(readFileSync(join(f.home,'preferences.json'),'utf8'),'keep');
  assert.equal(existsSync(f.dest),false);
});

test('便携工具锁定两种架构的文件和哈希，只通过 HTTPS 下载并支持断点续传',()=>{
  const body=readFileSync(installer,'utf8');
  assert.deepEqual([...body.matchAll(/BA_PACKAGE=([^"]+)"/g)].map(m=>m[1]),[
    'MinGit-2.56.1.2-64-bit.zip','MinGit-2.56.1.2-arm64.zip',
    'node-v24.24.0-win-x64.zip','node-v24.24.0-win-arm64.zip',
  ]);
  assert.equal(new Set([...body.matchAll(/BA_HASH=([a-f0-9]{64})"/g)].map(m=>m[1])).size,4);
  assert.match(body,/Get-FileHash -InputStream \$stream -Algorithm SHA256/);
  assert.match(body,/['"]--proto','=https','--proto-redir','=https'/);
  assert.match(body,/'--continue-at','-'/);
  assert.doesNotMatch(body,/--insecure|setx |\bInvoke-Expression\b/i);
});

function mockDownload(f,script) {
  // Replace only the network boundary in a throwaway copy. Never run a real downloader in these tests.
  const body=readFileSync(f.batch,'utf8'), command='& $env:BA_CURL @options $url;';
  assert.ok(body.includes(command));
  writeFileSync(f.batch,body.replace(command,()=>script+';'));
}

test('旧 Git 不会被当作可用的更新工具，拒绝后保留原安装，2.29 起可直接启动',windows,t=>{
  const f=fixture(t);
  const body=readFileSync(f.batch,'utf8');
  const probe='.\\git.exe --version';
  assert.ok(body.includes(probe));
  const launchWith=version=>{
    // Only replace the version probe in the downloaded copy. Clone and verify using real Git.
    writeFileSync(f.batch,body.replace(probe,'echo git version '+version));
    return f.run({PROCESSOR_ARCHITECTURE:'AMD64'},f.batch,'N\r\n');
  };
  const initial=launchWith('2.29.0.windows.1');
  assert.equal(initial.status,0,initial.stdout+initial.stderr);
  writeFileSync(join(f.home,'settings.json'),'keep');
  for (const version of ['2.20.1.windows.1','2.28.0.windows.1']) {
    const r=launchWith(version);
    assert.equal(r.status,1,r.stdout+r.stderr);
    assert.match(r.stdout,/Git 版本较旧/);
    assert.match(r.stdout,/已取消/);
    assert.doesNotMatch(r.stdout,/Node\.js|正在下载/);
  }
  assert.equal(f.launches().length,1);
  assert.deepEqual(readdirSync(f.local),['BossAgent']);
  assert.equal(f.git(f.dest,'status','--porcelain'),'');
  assert.equal(readFileSync(join(f.home,'settings.json'),'utf8'),'keep');
  assert.equal(launchWith('3.0.0.windows.1').status,0);
});

test('缺少两项工具时只确认一次，拒绝后不下载也不启动备用安装',windows,t=>{
  const f=fixture(t);
  const r=f.run({Path:f.root,PROCESSOR_ARCHITECTURE:'AMD64'},f.batch,'N\r\n');
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.match(r.stdout,/Git.*\r?\n.*Node\.js/);
  assert.match(r.stdout,/已取消/);
  assert.deepEqual(readdirSync(f.local),[]);
});

test('ARM64 优先使用原生架构，两处镜像均校验失败时拒绝运行，保留其他文件',windows,t=>{
  const f=fixture(t);
  const folder=join(f.local,'BossAgentTools');
  mkdirSync(folder);
  writeFileSync(join(folder,'keep.txt'),'keep');
  mockDownload(f,"Write-Host $url; [IO.File]::WriteAllBytes($zip,[byte[]]@(1,2,3)); $global:LASTEXITCODE=0");
  writeFileSync(f.batch,readFileSync(f.batch,'utf8').replaceAll(/BA_SIZE=\d+/g,'BA_SIZE=3'));
  const r=f.run({Path:f.root,PROCESSOR_ARCHITEW6432:'ARM64'},f.batch,'Y\r\n');
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.match(r.stdout,/mirrors\.huaweicloud\.com\/.*MinGit-.*-arm64\.zip/);
  assert.match(r.stdout,/registry\.npmmirror\.com\/.*node-.*-win-arm64\.zip/);
  assert.equal(r.stdout.match(/https:\/\/mirrors\.tuna\.tsinghua\.edu\.cn\//g)?.length,2);
  assert.equal(r.stdout.match(/文件校验失败/g)?.length,4,r.stdout+r.stderr);
  assert.doesNotMatch(r.stdout,/正在解压/);
  assert.deepEqual(readdirSync(folder).sort(),['install.lock','keep.txt']);
  assert.equal(existsSync(f.dest),false);
  assert.deepEqual(f.launches(),[]);
});

test('主下载中断后备用源沿用进度，校验后启动，下次离线复用便携工具',windows,t=>{
  const f=fixture(t);
  const git=execFileSync('where.exe',['git.exe'],{encoding:'utf8'}).split(/\r?\n/)[0];
  const archive=join(f.root,'example.zip');
  // Windows PowerShell CreateFromDirectory uses backslashes. Match the official ZIP's forward slashes.
  const hash=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; "+
    "$z=[IO.Compression.ZipFile]::Open($env:TEST_ARCHIVE,'Create'); $dir='node-v24.24.0-win-x64/'; "+
    "try { [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,$env:TEST_NODE,($dir+'node.exe'),'NoCompression'); "+
    "[void]$z.CreateEntry($dir+'LICENSE'); [void]$z.CreateEntry($dir+'not-needed.txt') } finally { $z.Dispose() }; "+
    "(Get-FileHash -LiteralPath $env:TEST_ARCHIVE -Algorithm SHA256).Hash"],
    {windowsHide:true,encoding:'utf8',env:{...process.env,TEST_NODE:process.execPath,TEST_ARCHIVE:archive}}).trim();
  assert.match(hash,/^[A-F0-9]{64}$/);
  mockDownload(f,"if ($mirror -eq $env:BA_FIRST) { [IO.File]::WriteAllText($zip,'partial'); $global:LASTEXITCODE=28 } "+
    "else { if ([IO.File]::ReadAllText($zip) -ne 'partial') { throw 'missing partial file' }; "+
    "[IO.File]::Copy($env:TEST_ARCHIVE,$zip,$true); $global:LASTEXITCODE=0 }");
  writeFileSync(f.batch,readFileSync(f.batch,'utf8').replaceAll(/BA_HASH=[a-f0-9]+/g,'BA_HASH='+hash)
    .replaceAll(/BA_SIZE=\d+/g,'BA_SIZE='+statSync(archive).size));
  const env={Path:dirname(git),PROCESSOR_ARCHITECTURE:'AMD64'};
  const r=f.run({...env,TEST_ARCHIVE:archive},f.batch,'Y\r\n');
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.match(r.stdout,/自动换一个地址/);
  assert.doesNotMatch(r.stdout,/正在下载 git/);
  const tools=join(f.local,'BossAgentTools');
  assert.deepEqual(readdirSync(join(tools,'node')).sort(),['LICENSE','node.exe']);
  assert.equal(readdirSync(tools).some(name=>name.endsWith('.part')),false);
  const again=f.run({...env,GIT_ALLOW_PROTOCOL:'none'});
  assert.equal(again.status,0,again.stdout+again.stderr);
  assert.doesNotMatch(again.stdout,/按一下键盘|正在下载/);
  const gitBin=join(tools,'git','cmd');
  mkdirSync(gitBin,{recursive:true});
  // Git for Windows' cmd/git.exe is only a shim. Its copy cannot report a
  // version outside its installation. Stub that probe in the test checkout.
  const launcher=join(f.dest,'boss投递助手一键启动.bat');
  writeFileSync(join(gitBin,'git.exe'),'');
  writeFileSync(launcher,readFileSync(launcher,'utf8').replace('.\\git.exe --version','echo git version 2.45.1.windows.1'));
  writeFileSync(join(f.dest,'src','cli.mjs'),"console.log(process.execPath); console.log(process.env.PATH)");
  const direct=f.run({...env,Path:f.root},join(f.dest,'boss投递助手一键启动.bat'));
  assert.equal(direct.status,0,direct.stdout+direct.stderr);
  assert.ok(direct.stdout.includes(join(tools,'node','node.exe')));
  assert.ok(direct.stdout.includes(gitBin));
  const preferred=f.run({},join(f.dest,'boss投递助手一键启动.bat'));
  assert.equal(preferred.status,0,preferred.stdout+preferred.stderr);
  assert.ok(preferred.stdout.includes(join(tools,'node','node.exe')));
  assert.ok(preferred.stdout.includes(gitBin));
  assert.equal(f.launches().length,2);
  // A damaged tool directory can contain personal files. Repair beside it.
  rmSync(join(tools,'node','node.exe'));
  rmSync(join(gitBin,'git.exe'));
  writeFileSync(join(tools,'node','keep'),'unchanged');
  copyFileSync(f.batch,join(f.dest,'boss投递助手一键安装.bat'));
  const repair=f.run({...env,TEST_ARCHIVE:archive},join(f.dest,'boss投递助手一键启动.bat'),'Y\r\n');
  assert.equal(repair.status,0,repair.stdout+repair.stderr);
  assert.ok(repair.stdout.includes(join(tools,'node-repair','node.exe')),repair.stdout+repair.stderr);
  assert.equal(readFileSync(join(tools,'node','keep'),'utf8'),'unchanged');
  assert.doesNotMatch(repair.stdout,/正在下载 Boss Agent/);
});

test('单文件首次安装保留 master 跟踪关系并调用新启动脚本，再次双击离线复用',windows,t=>{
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

test('新安装脚本可离线复用更名前的项目，旧启动脚本仍须通过校验',windows,t=>{
  const f=fixture(t);
  f.git(f.source,'rm','-q','一键启动.bat');
  f.git(f.source,'mv','boss投递助手一键启动.bat','一键启动.bat');
  f.git(f.source,'commit','-qm','legacy layout');
  assert.equal(f.run().status,0);
  const offline=f.run({GIT_ALLOW_PROTOCOL:'none'});
  assert.equal(offline.status,0,offline.stdout+offline.stderr);
  writeFileSync(join(f.dest,'一键启动.bat'),'@echo unsafe>executed.txt\r\n');
  assert.equal(f.run().status,1);
  assert.equal(existsSync(join(f.dest,'executed.txt')),false);
  assert.equal(f.launches().length,2);
});

test('旧桌面安装文件和启动快捷方式继续可用，缺失或改动新启动脚本时不绕过校验',windows,t=>{
  const f=fixture(t);
  // Released desktop installers verify and invoke only the old filename.
  const desktop=join(dirname(f.batch),'一键安装.bat');
  writeFileSync(desktop,readFileSync(f.batch,'utf8').replace('BA_LAUNCHER=boss投递助手一键启动.bat','BA_LAUNCHER=一键启动.bat'));
  const first=f.run({},desktop);
  assert.equal(first.status,0,first.stdout+first.stderr);
  const shortcut=f.run({},join(f.dest,'一键启动.bat'));
  assert.equal(shortcut.status,0,shortcut.stdout+shortcut.stderr);
  const launcher=join(f.dest,'boss投递助手一键启动.bat');
  writeFileSync(launcher,'@echo unsafe>executed.txt\r\n');
  for (const file of [f.batch,desktop]) assert.equal(f.run({},file).status,1);
  assert.equal(existsSync(join(f.dest,'executed.txt')),false);
  rmSync(launcher);
  for (const file of [f.batch,desktop]) assert.equal(f.run({},file).status,1);
  assert.equal(f.launches().length,2);
});

test('从已克隆的项目内运行时直接复用，不重复下载到本地应用目录',windows,t=>{
  const f = fixture(t);
  f.git(f.source,'remote','add','origin',origin);
  const file = join(f.source,'boss投递助手一键安装.bat');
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
  for (const file of ['boss投递助手一键启动.bat','package.json','src/cli.mjs']) copyFileSync(join(f.source,file),join(f.dest,file));
  f.git(f.dest,'add','.');
  f.git(f.dest,'commit','-qm','other');
  assert.equal(f.run().status,1);
  f.git(f.dest,'remote','set-url','origin',origin);
  writeFileSync(join(f.dest,'boss投递助手一键启动.bat'),'@echo unsafe>executed.txt\r\n');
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
  // Keep PATH lookup and the real arguments, but never run a renamed executable
  // from TEMP. Some Windows configurations block launching such a WinGet stub.
  writeFileSync(join(tools,'winget.exe'),'');
  const body=readFileSync(f.batch,'utf8'), command='"%WINGET_EXE%" install ';
  assert.ok(body.includes(command));
  writeFileSync(f.batch,body.replace(command,()=>'"'+process.execPath+'" install '));
  const log = join(f.local,'packages.json');
  writeFileSync(join(f.local,'install'),[
    "const fs = require('node:fs'), path = require('node:path');",
    "if(process.env.WINGET_EXE!==path.join(process.env.TEMP,'模拟工具','winget.exe')) process.exit(2);",
    "fs.writeFileSync('packages.json',JSON.stringify(process.argv.slice(2)));",
    "if(process.argv[3]!=='OpenJS.NodeJS.LTS') process.exit(1);",
    "const target = path.join(process.env.ProgramFiles,'nodejs');",
    "fs.mkdirSync(target);",
    "fs.copyFileSync(process.execPath,path.join(target,'node.exe'));",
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
