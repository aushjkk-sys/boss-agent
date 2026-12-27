import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { acquireApplyLock, applyOwner } from './apply-lock.mjs';
import { dataDir } from './paths.mjs';
import { record } from './diagnostics.mjs';

const exec = promisify(execFile);
const appRoot = fileURLToPath(new URL('../../', import.meta.url));
const official = /^(?:https:\/\/gitee\.com\/|git@gitee\.com:|ssh:\/\/git@gitee\.com\/)cccrobin\/boss-agent(?:\.git)?\/?$/i;
const number = '(?:0|[1-9][0-9]{0,7})';
const stable = new RegExp('^v(' + number + ')\\.(' + number + ')\\.(' + number + ')$');
const sixHours = 6 * 60 * 60 * 1000;
const readPackage = root => JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
const modes = ['notify','auto','manual'];
export class UpdateError extends Error {}
const check = (ok, reason) => { if (!ok) throw new UpdateError(reason); };
const taskBusy = '有投递、跟进或其他操作尚未结束，请在空闲时更新';
const notClone = '没有找到本项目的 Git 仓库，请用 Git 克隆 Gitee 项目后再更新';

export function compareVersions(a,b) {
  const left = stable.exec(a), right = stable.exec(b);
  check(left && right,'版本号格式不正确');
  for (let i=1; i<=3; i++) {
    const delta = Number(left[i]) - Number(right[i]);
    if (delta) return delta;
  }
  return 0;
}

// Annotated tags have an object ID and a peeled commit. Lightweight tags
// have just the commit. Pre-releases and arbitrary ref names are not installs.
export function latestRelease(output) {
  const tags = new Map();
  for (const line of output.split(/\r?\n/)) {
    const match = /^([a-f0-9]{40}|[a-f0-9]{64})\trefs\/tags\/(v[0-9.]+)(\^\{\})?$/.exec(line);
    if (!match || !stable.test(match[2])) continue;
    const [,hash,tag,peeled] = match;
    if (!tags.has(tag)) tags.set(tag,{tag});
    tags.get(tag)[peeled ? 'commit' : 'object'] = hash;
  }
  const latest = [...tags.values()].filter(t=>t.object).sort((a,b)=>compareVersions(b.tag,a.tag))[0];
  return latest && {...latest,commit:latest.commit || latest.object};
}

export async function runGit(root,args) {
  const env = {...process.env, GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'never',
    GIT_SSH_COMMAND:'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes'};
  for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY']) delete env[key];
  const {stdout} = await exec('git',['-c','submodule.recurse=false',...args],{
    cwd:root,env,windowsHide:true,timeout:args[0]==='fetch' ? 60000 : 12000,maxBuffer:2*1024*1024,
  });
  return stdout.trimEnd();
}

// No URL, directory, refspec, shell or command is supplied by the browser.
export function createUpdater({env=process.env,root=appRoot,git=runGit,now=Date.now,
  idle=()=>true,managed=true,justUpdated}={}) {
  const running = readPackage(root);
  const current = 'v' + running.version;
  const folder = dataDir(env), file = join(folder,'updates.json');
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
  const call = (...args) => git(root,args);
  const available = () => !!release && stable.test(current) && compareVersions(release.tag,current)>0 && !installed;
  const occupied = () => {
    const owner = applyOwner(env);
    return !idle() || !!(owner && !owner.dead);
  };
  function status() {
    const reason = !managed ? '请通过 npm run web 启动管理台后安装更新' :
      blocked || (available() && !installing && occupied() ? taskBusy : '');
    return {current, latest:release?.tag, available:available(), mode, checkedAt, checking:!!pending, justUpdated:justUpdated===current,
      installing, installed, issue:issue || settingsIssue, blocked:reason, managed,
      token:available() && !issue && !reason && !pending && !installing ? token : ''};
  }
  function save(value) {
    check(modes.includes(value),'请选择有效的更新方式');
    check(!installing,'正在更新，请稍候');
    check(value!=='auto' || managed,'请通过 npm run web 启动管理台后开启自动更新');
    mkdirSync(folder,{recursive:true});
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(tmp,JSON.stringify({mode:value})+'\n',{flag:'wx',mode:0o600});
      renameSync(tmp,file);
    } finally { rmSync(tmp,{force:true}); }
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
  }
  async function verifyCheckout() {
    check(await call('branch','--show-current')==='master','当前不在 master 分支。请保留本地工作，切回 master 后再更新');
    const dir = await call('rev-parse','--absolute-git-dir');
    check(!['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','BISECT_LOG','rebase-apply','rebase-merge','sequencer']
      .some(name=>existsSync(join(dir,name))),'Git 正在进行合并或其他操作，请先处理完毕');
    check(!await call('status','--porcelain','--untracked-files=normal'),'项目有本地改动或未跟踪的文件。请先提交或妥善保存，再重新检查');
    check(readPackage(root).version===running.version,'磁盘上的版本已改变，请重新启动管理台');
    return call('rev-parse','HEAD');
  }
  async function remote() {
    check(stable.test(current),'本地版本号不属于正式版，无法自动比较，请手动核对版本');
    await verifyOrigin();
    const refs = await call('ls-remote','origin','refs/tags/v*');
    const latest = latestRelease(refs);
    check(latest,'没有找到可安装的正式版本');
    return latest;
  }
  async function inspect({force=false}={}) {
    if (pending) { await pending; return status(); }
    if (installing || installed || (!force && checkedAt && now()-checkedAt < (issue ? 60000 : sixHours))) return status();
    pending = (async()=>{
      try {
        const next = await remote();
        if (next.object!==release?.object || next.tag!==release?.tag || next.commit!==release?.commit || !token) token=randomUUID();
        release = next;
        issue = blocked = '';
        if (available()) {
          try { await verifyCheckout(); }
          catch (err) { blocked = err instanceof UpdateError ? err.message : '无法核对 Git 工作区，请检查本地仓库'; }
        }
        record('updates.checked','ok',{result:release.tag});
      } catch (err) {
        token = '';
        issue = err instanceof UpdateError ? err.message : '暂时无法连接 Gitee，请检查网络和 Git 访问权限后重试';
        record('updates.checked','warn',{reason:issue});
      } finally { checkedAt=now(); }
    })();
    try { await pending; } finally { pending=null; }
    return status();
  }

  async function install({confirm,token:approved}={}) {
    check(managed && !pending && !installing && !installed && !issue && !blocked && available() && token &&
      approved===token && confirm===true,'请先检查新版本，再确认本次更新');
    check(!occupied(),taskBusy);
    installing=true;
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
      await call('fetch','--no-tags','--no-recurse-submodules','origin',
        tag,'refs/heads/master:refs/remotes/origin/master');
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
      await call('merge','--ff-only','--no-autostash','--no-overwrite-ignore','--no-edit',target.commit);
      check(await call('rev-parse','HEAD')===target.commit && readPackage(root).version===pkg.version,
        'Git 操作已结束，请核对本地版本并重新启动管理台');
      installed=target.tag;
      record('updates.installed','ok',{result:installed});
      return {...status(),installing:false};
    } catch (err) {
      blocked=err instanceof UpdateError ? err.message : 'Git 无法完成更新。请检查网络、仓库权限和本地标签，再重新检查版本';
      token='';
      record('updates.install','warn',{reason:blocked});
      throw new UpdateError(blocked);
    } finally { installing=false; lease?.release(); }
  }
  return {status,save,inspect,install,busy:()=>installing || !!installed};
}
