const $ = id => document.getElementById(id);
const sources = {tasks:'自动海投',applications:'一键海投',followups:'HR 跟进',verification:'BOSS 安全验证'};
const outcomes = {continue:'跳过继续',threshold:'达到次数停止',critical:'需人工处理'};
const format = new Intl.DateTimeFormat('zh-CN',{
  month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false,
});

export function exceptionRow(row,esc) {
  const date = new Date(row.at);
  const when = Number.isFinite(date.getTime()) ? format.format(date) : '时间未知';
  const id = row.taskId || row.runId;
  const subject = [row.title,row.bossName].filter(Boolean).join(' · ');
  const company = row.company || (!subject && (row.jobId || row.bossId)) || '';
  const reason = row.reason || '请查看操作详情';
  const progress = row.outcome !== 'critical' && Number.isSafeInteger(row.count) ?
    '本轮 ' + row.count + (row.total ? ' / ' + row.total : '') + ' 次' : '';
  const text = (s,tag='span')=>s ? '<'+tag+' title="'+esc(s)+'">'+esc(s)+'</'+tag+'>' : '';
  const link = id ? '<button class="ex-run" data-ex-run="'+esc(id)+'" title="筛选本次任务 '+esc(id)+'">'+
    esc(sources[row.kind])+' · '+esc(String(id).slice(0,8))+'</button>' : text(sources[row.kind],'small');
  return '<tr><td>'+text(when)+link+'</td><td>'+text(company || subject || '未关联岗位','strong')+
    text(company && subject,'small')+'</td><td><div class="ex-reason" title="'+esc(reason)+'">'+esc(reason)+'</div></td>'+
    '<td><span class="ex-result" data-result="'+esc(row.outcome)+'">'+esc(outcomes[row.outcome])+'</span>'+
    text(progress,'small')+'</td><td><button class="notice-action" data-ex-trace="'+esc(row.trace)+
    '" aria-label="查看 '+esc(when)+' 的异常详情">详情</button></td></tr>';
}

export function createExceptionLog({api,click,listen,openTrace,esc}) {
  let revision = 0, statusRevision = 0, page = 1, outcome = '';
  const form = $('exceptionFilters');
  const buttons = [...document.querySelectorAll('#exceptions [data-outcome]')];
  const review = $('exceptionReview');
  function showStatus(status) {
    statusRevision++;
    $('exceptionUnread').textContent = status.unread;
    $('exceptionRule').textContent = status.remindAfter ? '累计 '+status.remindAfter+' 次提醒' : '已关闭跨任务提醒';
    review.disabled = !status.unread || !!status.warning;
    if (review.disabled) delete review.dataset.reviewTotal;
    else review.dataset.reviewTotal = status.total;
  }
  function showPage(data,filtered) {
    page = data.page;
    const pages = Math.max(1,Math.ceil(data.matches/data.pageSize));
    for (const btn of buttons) {
      btn.setAttribute('aria-pressed',String(btn.dataset.outcome===outcome));
      btn.querySelector('span').textContent = data.counts[btn.dataset.outcome || 'all'];
    }
    const warning = [data.status.warning,data.readError && '本机日志读取不完整，请检查目录权限。',
      data.writeError && '部分日志未能写入，请检查磁盘空间和目录权限。',
      data.skipped && '已跳过 '+data.skipped+' 行不完整的日志。'].filter(Boolean).join(' ');
    $('exceptionWarning').hidden = !warning;
    $('exceptionWarning').textContent = warning;
    $('exceptionRows').innerHTML = data.records.map(row=>exceptionRow(row,esc)).join('');
    $('exceptionEmpty').hidden = !!data.matches;
    $('exceptionEmpty').textContent = data.readError ? '暂时无法读取异常明细，请检查后刷新。' :
      filtered ? '没有符合条件的异常，试试重置筛选。' : '近 14 天没有可显示的任务异常。';
    $('exceptionMatches').textContent = '共 '+data.matches+' 条记录，按时间从新到旧排列';
    $('exceptionPages').hidden = pages<=1;
    $('exceptionPage').textContent = page+' / '+pages;
    $('exceptionPrev').disabled = page<=1;
    $('exceptionNext').disabled = page>=pages;
  }
  async function load(next=1) {
    const stamp = ++revision, statusStamp = statusRevision;
    const days = Number($('exceptionDays').value), kind = $('exceptionKind').value;
    const query = $('exceptionQuery').value.trim();
    $('exceptionReload').disabled = true;
    $('exceptionMatches').textContent = '正在读取本机日志…';
    try {
      const data = await api('exceptions/log',{days,kind,outcome,query,page:next});
      if (stamp !== revision) return;
      if (statusStamp === statusRevision) showStatus(data.status);
      showPage(data,days!==14 || kind || outcome || query);
    } catch (error) {
      if (stamp !== revision) return;
      $('exceptionMatches').textContent = '读取失败，请刷新后重试。';
      $('exceptionRows').replaceChildren();
      $('exceptionEmpty').hidden = $('exceptionPages').hidden = true;
      throw error;
    } finally { if (stamp === revision) $('exceptionReload').disabled = false; }
  }
  function reset() {
    form.reset();
    outcome = '';
    return load();
  }
  function turn(next) {
    form.scrollIntoView({block:'start'});
    return load(next);
  }
  form.addEventListener('submit',e=>e.preventDefault());
  listen(form,'submit',()=>load());
  for (const id of ['exceptionDays','exceptionKind']) listen($(id),'change',()=>load());
  for (const btn of buttons) listen(btn,'click',()=>{
    outcome = btn.dataset.outcome;
    return load();
  });
  click('exceptionRows',event=>{
    const trace = event.target.closest('button[data-ex-trace]');
    if (trace) return openTrace(trace.dataset.exTrace,{retained:true});
    const run = event.target.closest('button[data-ex-run]');
    if (run) {
      $('exceptionQuery').value = run.dataset.exRun;
      outcome = '';
      return turn(1);
    }
  });
  click('exceptionReset',reset);
  click('exceptionReload',()=>load(page));
  click('exceptionPrev',()=>turn(page-1));
  click('exceptionNext',()=>turn(page+1));
  return {open:reset,leave:()=>{ revision++; },showStatus};
}
