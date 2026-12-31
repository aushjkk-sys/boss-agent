import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickPort, buildLaunchArgs, findChrome, browserKind } from '../src/core/chrome.mjs';
import { ensureChrome } from '../src/core/auth.mjs';
import { profileDir } from '../src/core/paths.mjs';
import { readRuntime, writeRuntime, clearRuntime } from '../src/core/runtime.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

test('pickPort 在 win32 跳过 9201-9300', async () => {
  const tried = [];
  const port = await pickPort({
    platform: 'win32',
    start: 9199,
    end: 9305,
    probe: async (p) => {
      tried.push(p);
      return p === 9301;
    },
  });
  assert.equal(port, 9301);
  assert.ok(!tried.includes(9222));
});

test('pickPort 范围内全占用时回退随机高位端口', async () => {
  const port = await pickPort({ start: 9400, end: 9401, probe: async p => p===35000, random: () => 0.5 });
  assert.equal(port,35000);
  let tries=0;
  await assert.rejects(pickPort({start:9400,end:9401,probe:async()=>{tries++;return false;}}),/没有找到可用.*BOSS_JOB_PORT/);
  assert.equal(tries,22);
});

test('pickPort 优先使用 preferredPort（BOSS_JOB_PORT），被占用时明确报错', async () => {
  const port = await pickPort({ preferredPort: '9555', probe: async (p) => p === 9555 });
  assert.equal(port, 9555);
  await assert.rejects(
    pickPort({ preferredPort: '9555', probe: async () => false }),
    /BOSS_JOB_PORT=9555 已被占用/,
  );
  await assert.rejects(
    pickPort({ preferredPort: '80', probe: async () => true }),
    /无效的端口配置/,
  );
});

test('buildLaunchArgs 带专用 profile 与调试端口', () => {
  const args = buildLaunchArgs({ profileDir: 'D:/p', port: 9410, url: 'https://www.zhipin.com' });
  assert.ok(args.includes('--user-data-dir=D:/p'));
  assert.ok(args.includes('--remote-debugging-port=9410'));
  assert.equal(args.at(-1), 'https://www.zhipin.com');
});

test('findChrome 找不到时返回 null', () => {
  assert.equal(findChrome({ platform: 'win32', exists: () => false, env: {} }), null);
});

test('findChrome 优先 CHROME_PATH 并在无 Chrome 时回退 Edge', () => {
  assert.equal(
    findChrome({
      platform: 'win32',
      env: { CHROME_PATH: 'D:\\custom\\chrome.exe' },
      exists: (p) => p === 'D:\\custom\\chrome.exe',
    }),
    'D:\\custom\\chrome.exe',
  );
  const edgeWin = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  assert.equal(
    findChrome({ platform: 'win32', env: {}, exists: (p) => p === edgeWin }),
    edgeWin,
  );
  const edgeMac = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
  assert.equal(
    findChrome({ platform: 'darwin', env: {}, exists: (p) => p === edgeMac }),
    edgeMac,
  );
});

test('Windows 从自定义安装盘和注册表查找指定浏览器，仅接受本地同名程序',()=>{
  const edge='D:\\应用 工具\\Edge\\msedge.exe';
  const chrome='E:\\软件\\Google\\Chrome\\Application\\chrome.exe';
  const checked=[];
  const options={platform:'win32',env:{ProgramFiles:'E:\\软件'},exists:p=>{
    checked.push(p);
    return p===edge || p===chrome;
  },registry:exe=>exe==='msedge.exe' ? ['\\\\host\\msedge.exe','D:\\run.exe',edge+' --other',edge] : []};
  assert.equal(findChrome(options),chrome);
  assert.equal(findChrome({...options,preferred:'edge'}),edge);
  assert.ok(!checked.some(p=>p.startsWith('\\\\') || p.endsWith('run.exe') || p.includes('--other')));
  assert.equal(findChrome({...options,preferred:'edge',registry:()=>[]}),chrome);
});

test('runtime 读写清', () => {
  const env = { BOSS_JOB_HOME: mkdtempSync(tmpdir() + '/bj-') };
  assert.equal(readRuntime(env), null);
  writeRuntime({ port: 9410, pid: 123, profileDir: 'D:/p' }, env);
  assert.equal(readRuntime(env).port, 9410);
  clearRuntime(env);
  assert.equal(readRuntime(env), null);
});

test('Edge 的 UA 同时含 Chrome，优先识别 Edge，尊重程序路径和已安装的浏览器', () => {
  const ua = 'Mozilla/5.0 Chrome/159.0 Safari/537.36 Edg/159.0';
  assert.equal(browserKind(ua), 'edge');
  assert.equal(browserKind({Browser:'Chrome/159', 'User-Agent':ua}), 'edge');
  assert.equal(browserKind('HeadlessChrome/159.0'), 'chrome');
  assert.equal(browserKind('Firefox/120.0'), undefined);
  const opts = { platform:'win32', env:{}, exists:()=>true, preferred:'edge' };
  assert.equal(browserKind(findChrome(opts)), 'edge');
  assert.equal(browserKind(findChrome({...opts, exists:p=>p.endsWith('\\chrome.exe')})), 'chrome');
  assert.equal(findChrome({...opts,env:{CHROME_PATH:'custom.exe'}}), 'custom.exe');
});

test('旧 Chrome 仍在运行时从 Edge 登录，新开独立 Edge，后续业务复用，切回 Chrome 不重开', async t => {
  const env = {BOSS_JOB_HOME:mkdtempSync(tmpdir() + '/bj-')};
  t.after(()=>rmSync(env.BOSS_JOB_HOME,{recursive:true,force:true}));
  writeRuntime({port:9400,pid:40,profileDir:profileDir(env)},env);
  const launches = [];
  const options = {env, choosePort:async()=>9401, probe:async port=>({Browser:port===9400?'Chrome/159':'Edg/159'}),
    launch:args=>{ launches.push(args); return {pid:41}; }};
  const edge = await ensureChrome({...options,chromePath:'msedge.exe',preferredBrowser:'edge'});
  assert.deepEqual(edge,{port:9401,pid:41,browserKind:'edge',reused:false});
  assert.equal(launches[0].profileDir, profileDir(env,'edge'));
  assert.equal(readRuntime(env).alternate.browserKind,'chrome');
  assert.equal((await ensureChrome({...options,chromePath:'chrome.exe'})).port,9401);
  const chrome = await ensureChrome({...options,chromePath:'chrome.exe',preferredBrowser:'chrome'});
  assert.equal(chrome.reused,true);
  assert.equal(chrome.port,9400);
  assert.equal(readRuntime(env).alternate.browserKind,'edge');
  assert.equal(readRuntime(env).alternate.alternate,undefined);
  assert.equal(launches.length,1);
});

test('旧版专用 Edge 占用旧目录时 Chrome 使用独立目录，启动失败保留运行记录', async t => {
  const env = {BOSS_JOB_HOME:mkdtempSync(tmpdir() + '/bj-')};
  t.after(()=>rmSync(env.BOSS_JOB_HOME,{recursive:true,force:true}));
  const old = {port:9400,pid:40,profileDir:profileDir(env)};
  writeRuntime(old,env);
  const opts = {env, chromePath:'chrome.exe', preferredBrowser:'chrome', choosePort:async()=>9401,
    probe:async port=>({Browser:port===9400?'Edg/159':'Chrome/159'})};
  await assert.rejects(ensureChrome({...opts,launch:()=>{throw new Error('无法启动');}}),/无法启动/);
  assert.deepEqual(readRuntime(env),old);
  await ensureChrome({...opts,launch:args=>{assert.equal(args.profileDir,profileDir(env,'chrome'));return {pid:41};}});
  assert.equal(readRuntime(env).alternate.browserKind,'edge');
});

test('沿用旧版 Edge 后记住原目录，再次启动不会丢失已有专用配置', async t => {
  const env = {BOSS_JOB_HOME:mkdtempSync(tmpdir() + '/bj-')};
  t.after(()=>rmSync(env.BOSS_JOB_HOME,{recursive:true,force:true}));
  writeRuntime({port:9400,pid:40,profileDir:profileDir(env)},env);
  const opts = {env, chromePath:'msedge.exe', preferredBrowser:'edge', choosePort:async()=>9401,
    probe:async()=>({Browser:'Edg/159'}),launch:args=>{assert.equal(args.profileDir,profileDir(env));return {pid:41};}};
  assert.equal((await ensureChrome(opts)).reused,true);
  assert.equal(readRuntime(env).browserKind,'edge');
  const reopened = await ensureChrome({...opts,probe:async port=>{
    if (port===9400) throw new Error('closed');
    return {Browser:'Edg/159'};
  }});
  assert.equal(reopened.port,9401);
  assert.equal(readRuntime(env).profileDir,profileDir(env));
});
