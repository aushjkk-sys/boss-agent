const $ = id => document.getElementById(id);
const logLink = '<a class="notice-action" href="/#exceptions" target="_blank" rel="noopener">查看异常日志 ↗</a>';
const rule = n => n ? '本轮累计 ' + n + ' 次可跳过异常后停止' : '本轮不因可跳过异常的次数停止';
const sourceNames = {tasks:'自动海投',applications:'一键海投',followups:'HR 跟进'};

export function exceptionPreview(policy) {
  if (!Number.isSafeInteger(policy?.stopAfter)) return '';
  const due = policy.due && Number.isSafeInteger(policy.unread);
  return '<div class="exception-preview">' + rule(policy.stopAfter) + '。账号、验证或收件人异常仍会立即停下。' +
    (due ? '<div role="status">本机累计 ' + policy.unread + ' 次任务异常未查看，可照常启动。' + logLink + '</div>' : '') +
    (policy.warning ? '<div>本机异常设置或计数读取失败，请检查数据目录。仍可启动任务。</div>' : '') + '</div>';
}

export function exceptionSummary(run) {
  const stats = run?.exceptions;
  if (!stats || !['done','stopped','paused'].includes(run.state) || run.working || !(stats.count || stats.critical)) return '';
  return [stats.count && '可跳过异常 ' + stats.count + ' 次',stats.critical && '需处理异常 ' + stats.critical + ' 次']
    .filter(Boolean).join(' · ');
}

// Observe successful responses only. A reminder never participates in
// admission, never advances a task, and never reappears on a history poll.
export function createExceptionNotices({api,alertUser}) {
  const tracked = new Map();
  let revision = 0;
  function clear() {
    revision++;
    alertUser(null,'exception-reminder');
  }
  function watch(route,data) {
    const [kind,action] = route.split('/');
    if (!Object.hasOwn(sourceNames,kind)) return;
    let run = data;
    if (route === 'tasks/list') {
      run = data.activeId ? {id:data.activeId,state:'running'} : data.items?.find(t=>t.id===tracked.get(kind));
    } else if (!['start','next','status','control'].includes(action)) return;
    const id = run?.runId || run?.id;
    if (!id) return;
    if (['running','pausing','stopping'].includes(run.state) || run.working) {
      if (tracked.get(kind) !== id) clear();
      tracked.set(kind,id);
      return;
    }
    if (tracked.get(kind) !== id || !['done','stopped'].includes(run.state)) return;
    tracked.delete(kind);
    const stamp = ++revision;
    return api('exceptions').then(status=>{
      if (stamp !== revision || status.running || !status.due) return;
      const summary = exceptionSummary(run);
      alertUser({eventId:id,title:sourceNames[kind] + '已结束 · 累计 ' + status.unread + ' 次异常未查看',
        detail:(summary ? '本次' + summary + '。' : '') + '可以先查看本机日志，也可以继续启动新任务。',
        summary:'本机累计 ' + status.unread + ' 次异常未查看，不影响新任务启动。',reviewTotal:status.total},'exception-reminder');
    }).catch(()=>{}); // The next preview independently reads the current count.
  }
  return {watch,clear};
}

export function wireExceptionSettings({api,toast,click,listen,modal,closeDialog,clear,onStatus}) {
  function statusText(data) {
    return '自上次标记以来，本机累计 ' + data.unread + ' 次任务异常。';
  }
  function renderStatus(node,data) {
    node.innerHTML = '<span>' + statusText(data) + '</span>' + logLink +
      (data.unread ? '<button type="button" class="notice-action" data-review-total="'+data.total+'">标为已查看</button>' : '');
  }
  click('exceptionSettings',async()=>{
    const data = await api('exceptions');
    if ($('dialog').open) return;
    const row = (id,label,hint,n) => '<label class="exception-row" for="'+id+'"><span><strong>'+label+
      '</strong><small>'+hint+'</small></span><span><input id="'+id+'" type="number" min="0" max="9999" step="1" required value="'+n+'"> 次</span></label>';
    modal('任务异常设置',
      '<p>自动海投、一键海投和 HR 跟进共用。修改后从下一次预览生效，已启动的任务沿用原停止次数。</p>' +
      '<form id="exceptionForm" novalidate>' +
      row('exceptionStop','单次任务累计多少次异常后停止','同一岗位或 HR 的一次失败只计一次。暂停后继续累计。填 0 不按次数停止。',data.stopAfter) +
      row('exceptionRemind','跨任务累计多少次异常后提醒','仅在启动前和结束后提醒查看日志，不影响启动。填 0 关闭提醒。',data.remindAfter) +
      '<div id="exceptionValidation" role="alert" hidden></div></form>' +
      '<div id="exceptionStatus" class="exception-status"></div>' +
      (data.warning ? '<div class="notice warn">异常设置或计数文件无法读取，请检查本机数据目录。</div>' : '') +
      '<div class="exception-help"><strong>哪些情况会继续？</strong>单岗详情加载失败、AI 判断失败等会跳过当前对象。筛除、去重和 HR 已回复不计异常。' +
      '<br><strong>哪些情况会立即停下？</strong>登录失效、平台验证、额度用尽、收件人不明或无法安全保存防重记录。待核实的消息不会补发。</div>',
      '<button class="btn" id="exceptionCancel">取消</button><button class="btn primary" id="exceptionSave" type="submit" form="exceptionForm">保存设置</button>');
    renderStatus($('exceptionStatus'),data);
    click('exceptionCancel',closeDialog);
    $('exceptionForm').addEventListener('submit',event=>event.preventDefault());
    listen($('exceptionForm'),'submit',async()=>{
      const stop = $('exceptionStop'), remind = $('exceptionRemind'), btn = $('exceptionSave');
      if (btn.disabled) return;
      const bad = [stop,remind].find(field=>!field.validity.valid);
      if (bad) {
        $('exceptionValidation').textContent = '请填写 0～9999 的整数。';
        $('exceptionValidation').hidden = false;
        bad.focus();
        return;
      }
      btn.disabled = true;
      try {
        const status = await api('exceptions/save',{stopAfter:stop.valueAsNumber,remindAfter:remind.valueAsNumber});
        onStatus(status);
        clear();
        if (btn.isConnected && $('dialog').open) closeDialog();
        toast('已保存异常设置，下次预览时使用');
      } finally { btn.disabled = false; }
    });
  });
  listen(document,'click',async event=>{
    const btn = event.target.closest('button[data-review-total]');
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    try {
      const data = await api('exceptions/review',{total:Number(btn.dataset.reviewTotal)});
      clear();
      if ($('exceptionStatus')) renderStatus($('exceptionStatus'),data);
      logStatus(data);
      onStatus(data);
      toast(data.unread ? '已标记，另有 ' + data.unread + ' 次新异常' : '待查看次数已清零，原日志仍保留');
    } finally { if (btn.hasAttribute('data-review-total')) btn.disabled = false; }
  });
  function logStatus(data) {
    const area = $('diagExceptions');
    area.hidden = !data.unread;
    area.querySelector('span').textContent = statusText(data);
    area.querySelector('button').dataset.reviewTotal = data.total;
  }
  return {logStatus};
}
