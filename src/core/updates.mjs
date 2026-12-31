import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { rootCertificates } from 'node:tls';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { acquireApplyLock, applyOwner } from './apply-lock.mjs';
import { dataDir } from './paths.mjs';
import { currentTrace, record } from './diagnostics.mjs';
import { publicRelease, receiveProgress, remoteReason, retryTransports } from './update-remote.mjs';
import { changesBetween, compareVersions, latestRelease, parseChangelog, releaseInbox, stable, UpdateError } from './releases.mjs';
export { compareVersions, latestRelease, UpdateError };

const exec = promisify(execFile);
const appRoot = fileURLToPath(new URL('../../', import.meta.url));
const official = /^(?:https:\/\/gitee\.com\/|git@gitee\.com:|ssh:\/\/git@gitee\.com\/)cccrobin\/boss-agent(?:\.git)?\/?$/i;
const minute = 60 * 1000;
const checkInterval = 5 * minute;
const readPackage = root => JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
const modes = ['notify','auto','idle','manual'];
const check = (ok, reason) => { if (!ok) throw new UpdateError(reason); };
const taskBusy = '有投递、跟进或其他操作尚未结束，请在空闲时更新';
const notClone = '没有找到本项目的 Git 仓库，请用 Git 克隆 Gitee 项目后再更新';

export async function runGit(root,args,onReceive,transport='default') {
  const env = {...process.env, GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'never',
    GIT_SSH_COMMAND:'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes'};
  for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY']) delete env[key];
  // The config override also works before Git learned merge --no-autostash.
  if (onReceive) Object.assign(env,{LC_ALL:'C',LANGUAGE:'C'});
  const config=['-c','submodule.recurse=false','-c','merge.autoStash=false'];
  let certDir;
  try {
    if (['fetch','ls-remote'].includes(args[0])) {
      delete env.GIT_SSL_NO_VERIFY;
      config.push('-c','http.sslVerify=true','-c','http.https://gitee.com/.sslVerify=true',
        '-c','http.https://gitee.com/cccrobin/boss-agent.git.sslVerify=true','-c','fetch.fsckObjects=true');
      if (transport!=='default') config.push('-c','http.version=HTTP/1.1');
      if (transport==='windows' || transport==='bundled') {
        delete env.GIT_SSL_CAINFO;
        delete env.GIT_SSL_CAPATH;
        if (transport==='windows') {
          config.push('-c','http.sslBackend=schannel','-c','http.schannelUseSSLCAInfo=false','-c','http.schannelCheckRevoke=true');
        } else {
          // Node's built-in public roots are independent of an outdated Git
          // installation. Only this one git child gets the temporary CA file.
          certDir=mkdtempSync(join(tmpdir(),'boss-ca-'));
          env.GIT_SSL_CAINFO=join(certDir,'roots.pem');
          writeFileSync(env.GIT_SSL_CAINFO,rootCertificates.join('\n')+'\n',{flag:'wx',mode:0o600});
          if (process.platform==='win32') config.push('-c','http.sslBackend=openssl');
        }
      }
    }
    const job = exec('git',[...config,...args],{
      cwd:root,env,windowsHide:true,timeout:args[0]==='fetch' ? 60000 : 12000,maxBuffer:2*1024*1024,
    });
    if (onReceive) job.child.stderr?.on('data',receiveProgress(onReceive));
    return (await job).stdout.trimEnd();
  } finally {
    if (certDir) rmSync(certDir,{recursive:true,force:true,maxRetries:3,retryDelay:100});
  }
}

// No URL, directory, refspec, shell or command is supplied by the browser.
export function createUpdater({env=process.env,root=appRoot,git=runGit,now=Date.now,request=fetch,
  idle=()=>true,managed=true,justUpdated}={}) {
  const running = readPackage(root);
  const current = 'v' + running.version;
  const folder = dataDir(env), file = join(folder,'updates.json');
  const inbox = releaseInbox(folder,current,justUpdated);
  let history = [];
  try {
    history = parseChangelog(readFileSync(join(root,'CHANGELOG.md'),'utf8'))
      .filter(v=>stable.test(current) && compareVersions(v.tag,current)<=0);
  } catch { /* Older checkouts may have no local release notes. */ }
  let mode = 'notify', settingsIssue = '';
  try {
    const saved = JSON.parse(readFileSync(file,'utf8'));
    check(modes.includes(saved.mode),'更新设置无效');
    mode = saved.mode;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      mode = 'manual';
      settingsIssue = '无法读取本机更新设置，已关闭自动更新。请重新选择更新方式。';
    }
  }
  let pending, release, checkedAt, issue='', blocked='', token='', installing=false, installed='';
  let progress;
  function step(stage,startedAt=progress?.startedAt ?? now()) {
    progress={stage,startedAt};
  }
  function snapshot() {
    return progress && {...progress,elapsedMs:progress.elapsedMs ?? Math.max(0,now()-progress.startedAt)};
  }
  function failed() {
    progress={...snapshot(),failed:true,trace:currentTrace()};
  }
  // The worker that installed this version has just verified the remote.
  if (mode==='idle' && justUpdated===current) checkedAt=now();
  const call = (...args) => git(root,args);
  const available = () => !!release && stable.test(current) && compareVersions(release.tag,current)>0 && !installed;
  // The service owns both the cache and the schedule. A visible page can
  // resume midway through an interval, or after a laptop wakes from sleep.
  function checkDelay(foreground=false) {
    if (checkedAt===undefined) return 0;
    const elapsed=now()-checkedAt;
    if (elapsed<0) return 0;
    return Math.max(0,(issue || foreground ? minute : checkInterval)-elapsed);
  }
  const occupied = () => {
    const owner = applyOwner(env);
    return !idle() || !!(owner && !owner.dead);
  };
  function status() {
    const waiting = managed && available() && !blocked && !issue && !installing && occupied();
    const reason = !managed ? '请通过 npm run web 启动管理台后安装更新' :
      blocked || (waiting ? taskBusy : '');
    return {current, latest:release?.tag, checkSource:release?.source, available:available(), mode, checkedAt, checking:!!pending, justUpdated:justUpdated===current,
      waitingForIdle:mode==='idle' && waiting,
      nextCheckInMs:mode==='manual' ? null : checkDelay(), checkOnReturn:mode!=='manual' && checkDelay(true)===0,
      installing, installed, progress:snapshot(), issue:issue || settingsIssue, blocked:reason, managed, notesPending:inbox.pending(),
      token:available() && !issue && !reason && !pending && !installing ? token : ''};
  }
  function save(value) {
    check(modes.includes(value),'请选择有效的更新方式');
    check(!installing,'正在更新，请稍候');
    check(managed || !['auto','idle'].includes(value),'请通过 npm run web 启动管理台后开启自动更新');
    mkdirSync(folder,{recursive:true});
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(tmp,JSON.stringify({mode:value})+'\n',{flag:'wx',mode:0o600});
      renameSync(tmp,file);
    } finally { rmSync(tmp,{force:true}); }
    if (value!==mode && value!=='manual') checkedAt=undefined;
    mode = value;
    settingsIssue = '';
    return status();
  }
  async function verifyOrigin() {
    const top = await call('rev-parse','--show-toplevel').catch(err=>{
      throw new UpdateError(err.code==='ENOENT' ? '没有找到 Git，请安装 Git 后重试' : notClone);
    });
    check(top && realpathSync(top)===realpathSync(root),notClone);
    const origin = await call('remote','get-url','origin').catch(()=>null);
    check(origin && official.test(origin),'origin 未指向 Gitee 的 cccrobin/boss-agent，已停用在线更新');
    return origin;
  }
  async function verifyCheckout() {
    const branch = await call('symbolic-ref','--quiet','HEAD').catch(err=>{
      if (err.code===1) return ''; // Detached HEAD.
      throw err;
    });
    check(branch==='refs/heads/master','当前不在 master 分支。请保留本地工作，切回 master 后再更新');
    const dir = await call('rev-parse','--absolute-git-dir');
    check(!['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','BISECT_LOG','rebase-apply','rebase-merge','sequencer']
      .some(name=>existsSync(join(dir,name))),'Git 正在进行合并或其他操作，请先处理完毕');
    check(!await call('status','--porcelain','--untracked-files=normal'),'项目有本地改动或未跟踪的文件。请先提交或妥善保存，再重新检查');
    check(readPackage(root).version===running.version,'磁盘上的版本已改变，请重新启动管理台');
    return call('rev-parse','HEAD');
  }
  // Only network reads of the verified public repository can be retried.
  // Local changes (especially update-ref and merge) are always single-shot.
  async function transfer(origin,dir,args,onReceive) {
    try { return await git(dir,args,onReceive); }
    catch (first) {
      if (!/^https:/i.test(origin) || !official.test(origin)) throw first;
      let last=first;
      for (const transport of retryTransports(first)) {
        if (!retryTransports(last).includes(transport)) break;
        check(await verifyOrigin()===origin,'更新来源已变化，请重新检查');
        if (onReceive && progress?.stage==='download') {
          progress.transport=transport;
          delete progress.downloadPercent;
        }
        record('updates.retry','warn',{transport,step:args[0],reason:remoteReason(last)});
        try {
          const result=await git(dir,args,onReceive,transport);
          record('updates.retry','ok',{transport,step:args[0]});
          return result;
        } catch (err) { last=err; }
      }
      throw last;
    }
  }
  async function remote() {
    check(stable.test(current),'本地版本号不属于正式版，无法自动比较，请手动核对版本');
    const origin = await verifyOrigin();
    let refs;
    try { refs = await transfer(origin,root,['ls-remote','origin','refs/tags/v*']); }
    catch (err) {
      if (err instanceof UpdateError) throw err;
      const reason = remoteReason(err);
      record('updates.remote','warn',{transport:'git',reason,exitCode:Number.isInteger(err.code) ? err.code : undefined});
      // Only the verified public HTTPS origin may use the anonymous endpoint.
      // An SSH checkout should continue to respect its own access settings.
      if (!/^https:/i.test(origin)) throw new UpdateError('Git 查询失败：'+reason);
      try { return {...await publicRelease(request),source:'https'}; }
      catch (fallback) {
        const other = remoteReason(fallback);
        record('updates.remote','warn',{transport:'https',reason:other});
        throw new UpdateError(reason===other ? 'Git 和 HTTPS 查询均失败：'+reason :
          'Git 查询失败：'+reason+'。HTTPS 复查失败：'+other);
      }
    }
    const latest = latestRelease(refs);
    check(latest,'没有找到可安装的正式版本');
    return {...latest,source:'git'};
  }
  // Preview only when the user opens the version panel. Reuse the clone's Git
  // credentials, and fetch objects without writing tags, branches or FETCH_HEAD.
  async function previewWithLegacyGit(origin,target) {
    // Git < 2.29 cannot suppress FETCH_HEAD. Never save and restore the user's
    // file: another fetch might legitimately change it during this preview.
    const dir=mkdtempSync(join(tmpdir(),'boss-update-notes-'));
    try {
      await git(dir,['init','--bare','--quiet','--template=']);
      await transfer(origin,dir,['fetch','--no-tags','--no-recurse-submodules','--depth=1',origin,'refs/tags/'+target.tag]);
      return await git(dir,['show',target.commit+':CHANGELOG.md']);
    } finally {
      rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});
    }
  }
  let preview;
  async function previewNotes(target) {
    const read = () => call('show',target.commit+':CHANGELOG.md');
    let source;
    try { source = await read(); }
    catch {
      const origin=await verifyOrigin();
      try {
        await transfer(origin,root,['fetch','--no-tags','--no-recurse-submodules','--no-write-fetch-head','origin','refs/tags/'+target.tag]);
        source = await read(); // Always the inspected SHA, even if the tag moved.
      } catch (err) {
        if (err.code!==129 || !err.stderr?.includes('write-fetch-head')) throw err;
        source=await previewWithLegacyGit(origin,target);
      }
    }
    return changesBetween(parseChangelog(source),current,target.tag);
  }
  async function notes({local=false}={}) {
    if (local || !available() || issue) return {history};
    const target = release;
    if (preview?.commit!==target.commit || preview.tag!==target.tag) {
      const result = previewNotes(target).catch(()=>{
        if (preview?.result===result) preview=undefined;
        record('updates.notes','warn',{reason:'无法读取目标正式版的更新说明',result:target.tag});
        return [];
      });
      preview = {commit:target.commit,tag:target.tag,result};
    }
    const entries = await preview.result;
    if (target.commit!==release?.commit || target.tag!==release?.tag || !available()) return {history};
    return {history,latest:target.tag,entries};
  }
  async function inspect({force=false,foreground=false}={}) {
    if (pending) { await pending; return status(); }
    if (installing || installed || (!force && (mode==='manual' || checkDelay(foreground)>0))) return status();
    step('check',now());
    pending = (async()=>{
      try {
        const next = await remote();
        if (next.object!==release?.object || next.tag!==release?.tag || next.commit!==release?.commit || !token) token=randomUUID();
        release = next;
        issue = blocked = '';
        if (available()) {
          step('prepare');
          try { await verifyCheckout(); }
          catch (err) { blocked = err instanceof UpdateError ? err.message : '无法核对 Git 工作区，请检查本地仓库'; }
        }
        record('updates.checked',blocked ? 'warn' : 'ok',{result:release.tag,transport:release.source,reason:blocked || undefined});
      } catch (err) {
        release = undefined;
        token = blocked = '';
        issue = err instanceof UpdateError ? err.message : '未能核实更新来源，请检查本地项目目录和 Git 安装';
        record('updates.checked','warn',{reason:issue});
      } finally {
        checkedAt=now();
        if (issue || blocked) failed();
        else progress=undefined;
      }
    })();
    try { await pending; } finally { pending=null; }
    return status();
  }

  async function install({confirm,token:approved}={}) {
    check(managed && !pending && !installing && !installed && !issue && !blocked && available() && token &&
      approved===token && confirm===true,'请先检查新版本，再确认本次更新');
    check(!occupied(),taskBusy);
    installing=true;
    step('prepare',now());
    const target=release;
    let lease;
    try {
      try { lease=acquireApplyLock(env); } catch { throw new UpdateError(taskBusy); }
      const head=await verifyCheckout();
      const latest=await remote();
      check(latest.tag===target.tag && latest.object===target.object && latest.commit===target.commit,
        '远端版本已变化，请重新检查后再更新');
      const tag='refs/tags/'+target.tag;
      // Verify the downloaded tag before creating a local ref. A tag moved
      // in transit must not leave a conflicting local tag behind.
      step('download');
      try {
        const active=progress;
        await transfer(await verifyOrigin(),root,['fetch','--progress','--no-tags','--no-recurse-submodules','origin',
          tag,'refs/heads/master:refs/remotes/origin/master'],percent=>{ active.downloadPercent=percent; });
      } catch (err) {
        throw new UpdateError('已查到 '+target.tag+'，但 Git 下载失败：'+remoteReason(err)+'。当前版本未更改。');
      }
      step('install');
      check(await call('rev-parse','FETCH_HEAD')===target.object &&
        await call('rev-parse','FETCH_HEAD^{commit}')===target.commit,'下载的版本与预览不一致，请重新检查');
      const ancestor=(a,b)=>call('merge-base','--is-ancestor',a,b).then(()=>true,()=>false);
      check(await ancestor(target.commit,'refs/remotes/origin/master'),'正式标签不在 Gitee 的 master 历史中，未更新');
      check(await ancestor(head,target.commit),'本地有独立提交或历史不完整，无法快进更新。请先核对分支，不会覆盖本地提交');
      const pkg=JSON.parse(await call('show',target.commit+':package.json'));
      check(pkg.name===running.name && 'v'+pkg.version===target.tag,'标签与项目名称或版本号不一致，未更新');
      check(['dependencies','optionalDependencies','engines'].every(k=>JSON.stringify(pkg[k])===JSON.stringify(running[k])),
        '新版运行环境或依赖有变化，请按发布说明手动升级');
      await verifyOrigin();
      const localTag=await call('for-each-ref','--format=%(objectname)',tag);
      check(!localTag || localTag===target.object,'本地存在同名标签，但内容不同，请先核对，未覆盖本地标签');
      if (!localTag) await call('update-ref','--no-deref',tag,target.object,'0'.repeat(target.object.length));
      check(await verifyCheckout()===head && idle(),'更新期间工作区或任务状态已变化，请重新检查');
      await call('merge','--ff-only','--no-overwrite-ignore','--no-edit',target.commit);
      check(await call('rev-parse','HEAD')===target.commit && readPackage(root).version===pkg.version,
        'Git 操作已结束，请核对本地版本并重新启动管理台');
      installed=target.tag;
      step('restart');
      inbox.installed(installed);
      record('updates.installed','ok',{result:installed});
      return {...status(),installing:false};
    } catch (err) {
      failed();
      blocked=err instanceof UpdateError ? err.message : 'Git 无法完成更新。请检查网络、仓库权限和本地标签，再重新检查版本';
      token='';
      record('updates.install','warn',{reason:blocked,step:progress.stage,elapsedMs:progress.elapsedMs});
      throw new UpdateError(blocked);
    } finally { installing=false; lease?.release(); }
  }
  return {status,save,inspect,install,notes,takeNotes:tag=>inbox.take(tag,history),busy:()=>installing || !!installed};
}
