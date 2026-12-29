import { createReleaseNotes } from './release-notes.js';

const $ = id => document.getElementById(id);
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
const retryDelay = 60 * 1000;

export function shouldCheck(state,{force=false,foreground=false}={}) {
  if (state.checking || state.installed || state.installing) return false;
  return force || (state.mode!=='manual' && (state.checkedAt==null || state.nextCheckInMs===0 ||
    (foreground && state.checkOnReturn===true)));
}

export async function initialDashboard(api,progress) {
  const data=await api('state');
  if (!data.startupUpdate) return data;
  const previous=data.startupUpdate.current;
  for (let n=0;n<120;n++) {
    progress(data.startupUpdate.checking ? '正在检查新版本…' : '正在更新管理台，请保持终端打开…');
    await wait(1000);
    try {
      const value=await api('updates/status');
      if (value.current!==previous) {
        location.reload();
        return;
      }
      if (!value.checking && !value.installing && !value.installed) {
        const ready=await api('state');
        if (!ready.startupUpdate) { progress(''); return ready; }
      }
      data.startupUpdate=value;
    } catch (err) { if (err.code !== 'offline' && err.code !== 'invalid_response') throw err; }
  }
  throw new Error('暂时无法连接管理台，请检查终端后刷新页面。');
}

export function versionNotice(data, shown) {
  if (data.current !== shown) return '管理台已更新到 ' + data.current + '，保存当前编辑后刷新页面。';
  if (data.installing || data.installed) return '正在更新管理台，请稍候…';
  if (data.waitingForIdle) return '发现正式版 '+data.latest+'，正在等待当前任务或操作结束，空闲后自动安装。';
  if (['auto','idle'].includes(data.mode) && (data.issue || (data.available && data.blocked))) return '已跳过自动更新。' + (data.issue || data.blocked);
  if (data.mode==='idle' && data.available) return '发现正式版 '+data.latest+'，空闲时将自动安装并重启服务。';
  if (data.available) return '发现正式版 ' + data.latest + (data.mode === 'auto' && !data.blocked && !data.issue ?
    '，下次启动管理台时自动安装。' : '，当前使用 ' + shown + '。');
  if (data.justUpdated && data.notesPending!==false) return '已更新到 ' + data.current + '，本地设置和投递记录已保留。';
  return '';
}

export function wireUpdates({api,toast,click,listen,modal}) {
  const call = (action,data) => api('updates/' + action,data);
  let state, shown, busy=false, dismissed='', request=0, waiting=false;
  let timer, suspended=false, refreshing=false;
  let keepPage=false, reloading=false;
  // Share a wake-up only. Each tab reads the authoritative status from its
  // own server, never another tab's token, editor state or release metadata.
  let channel;
  function connectTabs() {
    if (channel || !window.BroadcastChannel) return;
    try {
      channel=new window.BroadcastChannel('boss-agent.updates');
      channel.onmessage=()=>quietly(false);
    } catch { /* Normal focus and timer checks remain available. */ }
  }
  connectTabs();
  const notes=createReleaseNotes({call,modal,click,openHistory:()=>open(true),onTaken:version=>{
    if (state.current===version) {
      state.notesPending=false;
      render();
    }
  }});
  const showNews=()=>notes.showIfReady(state,shown);
  const opened = () => $('dialog').open && !!$('releasePanel');
  // Each tab protects its own form contents, including credentials and
  // unsaved file selections. Never serialize drafts to disk or another tab.
  function protectEdits(event) {
    const target=event.target;
    if (target.closest?.('#releasePanel,#versionButton,#versionBanner') ||
        (opened() && target.closest?.('#dialog'))) return;
    if (event.type==='click' && !target.closest?.('button:not([data-view]),[data-remove],[data-city]')) return;
    keepPage=true;
  }
  for (const type of ['input','change','click']) document.addEventListener(type,protectEdits,true);
  const dismissKey = () => 'boss-agent.release.'+(state.available ? state.latest : state.current) +
    (state.available ? '.available' : '.installed');
  function render() {
    if (!state) return;
    const changed = shown!==state.current;
    const working = state.installing || !!state.installed;
    const newer = state.available && !changed;
    $('versionLabel').textContent = newer ? '新版 '+state.latest : state.current;
    $('versionButton').dataset.new = String(newer);
    const message = versionNotice(state,shown);
    let hidden = dismissed===dismissKey();
    try { hidden ||= sessionStorage.getItem(dismissKey())==='1'; } catch { /* Optional preference. */ }
    $('versionBanner').hidden = !message || (hidden && !changed && !working);
    $('versionMessage').textContent = message;
    $('versionReview').textContent = changed ? '刷新页面' : newer ? '查看更新' : '版本详情';
    $('versionDismiss').hidden = changed || working;
    if (!opened()) { showNews(); return; }
    notes.renderPanel(state);
    $('releaseCurrent').textContent = state.current;
    $('releaseLatest').textContent = state.latest || (state.justUpdated ? state.current : '暂未获取');
    $('releaseTime').textContent = state.checkedAt ? '上次检查 ' + new Date(state.checkedAt).toLocaleString('zh-CN',{hour12:false}) :
      state.justUpdated ? '刚刚完成更新' : '尚未检查';
    if (state.checkSource==='https') $('releaseTime').textContent += '（已通过 HTTPS 复查）';
    $('releaseMode').value = state.mode;
    $('releasePolicy').textContent = state.mode==='idle' ?
      '本地服务每 5 分钟检查一次，关闭网页也有效。发现新版后空闲时自动安装并重启，任务运行时会等待。编辑过的页面不会强制刷新。' :
      state.mode==='manual' ? '只在点击「检查更新」时查询 Gitee。' :
      '页面可见时每 5 分钟检查，回到窗口时按需检查。'+(state.mode==='auto' ?
        '使用期间只提醒，下次启动本地服务时自动安装。' : '发现新版后由你决定何时安装。');
    $('releaseMode').disabled = busy || working;
    for (const option of ['auto','idle']) $('releaseMode').querySelector('[value='+option+']').disabled = !state.managed;
    $('releaseCheck').disabled = busy || working || state.checking;
    $('releaseCheck').textContent = state.checking ? '检查中…' : '检查更新';
    $('releaseInstall').hidden = !changed && (!newer || state.mode==='idle');
    $('releaseLater').hidden = !newer || !!working || state.mode==='idle';
    $('releaseInstall').disabled = busy || !!working || state.checking || (!changed && !state.token);
    $('releaseInstall').textContent = changed ? '刷新页面' : '更新并重启';
    $('releaseCaution').hidden = !newer || !!working || state.mode==='idle';
    const problem = state.issue || (state.available && !state.waitingForIdle && state.blocked);
    const status = $('releaseStatus');
    status.dataset.warning = String(!!problem);
    status.textContent = working ? '正在安装，请保持终端打开，服务会在原端口重新启动。' :
      changed ? message : problem || (state.checking ? '正在检查 Gitee 正式标签…' : newer && state.mode==='idle' ? message :
        newer ? '可以更新到 ' + state.latest : state.latest ? '当前没有更高的正式版本。' : '点击「检查更新」查看 Gitee 上的正式版。');
  }
  function schedule(delay) {
    clearTimeout(timer);
    if (suspended || document.hidden || state?.mode==='manual' || state?.checking || state?.installed ||
        state?.installing || state?.current!==shown) return;
    timer=setTimeout(()=>quietly(false),Math.max(1000,delay ?? retryDelay));
  }
  function accept(value) {
    const discovered=value.available && (!state?.available || state.latest!==value.latest);
    const changed=state && state.current!==value.current;
    state=value;
    shown ||= state.current;
    if (changed || (discovered && value.mode==='idle')) channel?.postMessage('refresh');
    if (value.mode==='idle' && shown!==value.current && !value.installing && !value.installed) {
      if (!keepPage && !suspended && !document.hidden && (!document.querySelector('dialog[open]') || opened())) {
        if (!reloading) { reloading=true; location.reload(); }
        return;
      }
      if (changed && !document.hidden) toast(versionNotice(value,shown));
    }
    render();
    if (discovered && !document.hidden && !$('versionBanner').hidden && $('toast').hidden &&
        !document.querySelector('dialog[open]') && $('versionBanner').getBoundingClientRect().bottom<=0) {
      toast('发现新版 '+value.latest+'，可在页面顶部查看更新。');
    }
    // Only poll local state while the service is waiting or starting an
    // upgrade. The shared server cache still controls remote checks.
    const pending=value.mode==='idle' && (value.waitingForIdle || value.token);
    schedule(pending ? Math.min(value.nextCheckInMs,value.waitingForIdle ? 5000 : 1500) : value.nextCheckInMs);
  }
  async function refresh({force=false,foreground=false}={}) {
    if (busy) return;
    const id=++request;
    refreshing=true;
    clearTimeout(timer);
    try {
      let next=await call('status');
      if (id!==request) return;
      accept(next);
      if (shown===next.current && shouldCheck(next,{force,foreground})) {
        accept({...next,checking:true});
        next=await call('check',{force,foreground});
        if (id!==request) return;
        accept(next);
      }
      if (next.installing || next.installed || next.checking) await reconnect();
    } catch (err) {
      if (id===request) {
        if (state?.checking) accept({...state,checking:false,token:''});
        schedule(retryDelay);
      }
      throw err;
    } finally {
      if (id===request) refreshing=false;
    }
  }
  async function reconnect() {
    if (waiting) return;
    waiting=true;
    try {
      for (let n=0;n<100;n++) {
        await wait(1000);
        try {
          const value=await call('status');
          accept(value);
          if (!value.checking && !value.installing && !value.installed) return;
        } catch { /* The worker can be between two listeners on this port. */ }
      }
      if (state) accept({...state,issue:'尚未连接新版管理台，请查看终端并重新运行 npm run web。',installing:false,installed:'',token:''});
    } finally { waiting=false; }
  }
  async function open(history=false) {
    if (!state) accept(await call('status'));
    modal('版本与更新',
      '<section id="releasePanel"><div class="release-versions"><div>当前版本<strong id="releaseCurrent"></strong></div>'+
      '<div>最新正式版<strong id="releaseLatest"></strong></div></div>'+
      '<div class="release-meta"><span id="releaseTime"></span><button id="releaseHistoryLink" type="button">版本历史</button>'+
      '<a href="https://gitee.com/cccrobin/boss-agent/tags" target="_blank" rel="noopener noreferrer">Gitee 发布记录 ↗</a></div>'+
      '<p id="releaseStatus" role="status"></p>'+
      '<section id="releasePreview" hidden><h3>本次更新</h3><div id="releasePreviewList" aria-live="polite"></div></section>'+
      '<label for="releaseMode">更新方式</label><select id="releaseMode">'+
      '<option value="notify">有新版本时提醒我（默认）</option><option value="auto">启动管理台时自动更新</option>'+
      '<option value="idle">空闲时自动更新</option>'+
      '<option value="manual">仅手动检查</option></select>'+
      '<p id="releasePolicy" class="release-note"></p>'+
      '<p class="release-note">只安装本项目在 Gitee 发布的正式版。请使用 master 分支并保留干净的工作区。投递和跟进期间不会更新。</p>'+
      '<details id="releaseHistory"><summary>版本历史<span id="releaseHistoryCount"></span></summary>'+
      '<div id="releaseHistoryList">正在读取本地版本记录…</div></details></section>',
      '<button class="btn" id="releaseCheck">检查更新</button>'+
      '<span id="releaseCaution" hidden>请先保存表单，重启后重新核对投递预览。</span>'+
      '<button class="btn" id="releaseLater" hidden>稍后更新</button>'+
      '<button class="btn primary" id="releaseInstall" hidden>更新并重启</button>');
    render();
    function revealHistory() {
      $('releaseHistory').open=true;
      $('releaseHistory').querySelector('summary').focus({preventScroll:true});
      $('releaseHistory').scrollIntoView({block:'start'});
    }
    if (history) revealHistory();
    click('releaseHistoryLink',revealHistory);
    click('releaseCheck',()=>refresh({force:true}));
    click('releaseLater',()=>{ dismiss(); $('dialog').close(); });
    listen($('releaseMode'),'change',async e=>{
      request++;
      refreshing=false;
      busy=true;
      const mode=e.target.value;
      try {
        $('releaseMode').disabled=true;
        accept(await call('save',{mode}));
        channel?.postMessage('refresh');
        toast('更新方式已保存到本机');
      } finally { busy=false;render(); }
      if (mode!=='manual') await refresh();
    });
    click('releaseInstall',async()=>{
      if (busy) return;
      if (shown!==state.current) { location.reload();return; }
      const token=state.token;
      if (!token) return;
      request++;
      refreshing=false;
      busy=true;
      accept({...state,installing:true});
      try {
        accept(await call('install',{confirm:true,token}));
        await reconnect();
      } catch (err) {
        // An interrupted response is not proof of failure. Only read the status.
        if (err.code === 'offline' || err.code === 'invalid_response') await reconnect();
        else { accept(await call('status'));throw err; }
      } finally {busy=false;render();}
    });
    await refresh({foreground:true});
  }
  click('versionButton',()=>open());
  click('versionReview',()=>state?.current!==shown ? location.reload() : open());
  function dismiss() {
    dismissed=dismissKey();
    try { sessionStorage.setItem(dismissed,'1'); } catch { /* Kept for this page only. */ }
    render();
  }
  click('versionDismiss',dismiss);
  for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('close',showNews);
  function quietly(foreground) {
    if (suspended || document.hidden || refreshing || waiting || busy) return;
    refresh({foreground}).catch(()=>{ /* A failed background check is retried without blocking the dashboard. */ });
  }
  function resume() {
    if (document.hidden || suspended) return;
    showNews();
    quietly(true);
  }
  window.addEventListener('focus',resume);
  window.addEventListener('online',resume);
  window.addEventListener('pagehide',()=>{ suspended=true; clearTimeout(timer); channel?.close(); channel=undefined; });
  window.addEventListener('pageshow',()=>{ suspended=false; connectTabs(); resume(); });
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) clearTimeout(timer); else resume(); });
  resume();
}
