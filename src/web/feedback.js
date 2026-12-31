// Local connection errors, rejected requests and JavaScript bugs have different
// recovery paths. Never retry a POST here: it may have already sent a message.
export async function requestApi(route, data = {}, send = fetch) {
  const options = {method:'POST', headers:{'Content-Type':'application/json','X-Boss-Local':'1'}, body:JSON.stringify(data)};
  let res;
  try { res = await send('/api/' + route,options); }
  catch (cause) {
    throw Object.assign(new Error('无法连接本地管理台，请确认运行 npm run web 的窗口仍然打开。',{cause}),
      {code:'offline',route});
  }
  const trace = res.headers.get('X-Boss-Trace');
  let payload;
  try { payload = await res.json(); }
  catch (cause) {
    throw Object.assign(new Error('管理台响应不完整，请检查本地服务和当前操作记录。',{cause}),
      {code:'invalid_response',status:res.status,trace,route});
  }
  if (!res.ok) throw Object.assign(new Error(payload?.error || '未能完成请求，请核对操作记录。'),
    {code:payload?.code,status:res.status,trace,route});
  if (payload?.warning && trace) payload.warningTrace = trace;
  return payload;
}

export function connectionHint(result) {
  if (result.loggedIn) return ['BOSS 已登录','BOSS 登录状态正常'];
  switch (result.connectionState) {
    case 'verify': return ['待安全验证','请先在专用窗口完成 BOSS 安全验证，再刷新连接状态。'];
    case 'expired': return ['重新登录','专用窗口显示登录已失效，请重新扫码并在手机上确认。'];
    case 'disconnected': return ['重新连接','连不上专用窗口，请检查窗口是否还开着，或点击「重新连接」。'];
    case 'unverified': return ['待确认登录','暂时无法确认登录。请在专用窗口打开 BOSS 聊天页，待页面加载后刷新状态。'];
    default: return ['登录 BOSS',result.open ? '请在专用窗口扫码，并在手机上确认登录' : '未连接专用窗口，请点击「登录 BOSS」'];
  }
}

// Only the read-only connection check may run automatically. A login, search
// or send always needs a separate user action.
export function createLoginSync({ read, update, expired, enabled, onFailure,
  win = window, doc = document, now = Date.now }) {
  let pending, timer, until = 0, wasOpen = false, suspended = false, recheck = false;
  let confirmed = false, retries = 0;
  const visible = () => !suspended && !doc.hidden && enabled();
  function schedule() {
    win.clearTimeout(timer);
    if (!visible() || pending) return;
    if (until && now() >= until) {
      until = 0;
      expired();
    }
    if (!until && !recheck && !retries) return;
    const delay = recheck ? 120 : until ? Math.min(2000, until - now()) : 2000;
    timer = win.setTimeout(() => {
      if (!visible()) return;
      if (!recheck && until && now() >= until) return schedule();
      check().catch(onFailure);
    }, delay);
  }
  function waitForScan() {
    retries = 0;
    until = now() + 5 * 60_000;
    wasOpen = true;
    schedule();
  }
  function check() {
    if (pending) return pending;
    win.clearTimeout(timer);
    recheck = false;
    pending = Promise.resolve().then(read).then(result => {
      const waiting = !!until;
      if (result.loggedIn) until = 0;
      // A reload during a scan should resume watching, without renewing the
      // deadline on every negative response from the same open browser.
      else if (result.open && !wasOpen && !until && !retries && !confirmed) waitForScan();
      // A foreground check can land in the middle of a page reload. Only
      // retry the passive read, twice. Don't start another five-minute scan.
      const transient = !until && !result.loggedIn && ['unverified','disconnected'].includes(result.connectionState);
      retries = transient ? (confirmed ? 2 : Math.max(0,retries-1)) : 0;
      confirmed = !!result.loggedIn;
      wasOpen = result.open;
      update(result, waiting);
      return result;
    },err=>{
      retries = Math.max(0,retries-1);
      throw err;
    }).finally(() => { pending = undefined; schedule(); });
    return pending;
  }
  function resume() {
    if (!visible()) return;
    recheck = true;
    schedule();
  }
  win.addEventListener('focus', resume);
  doc.addEventListener('visibilitychange', () => doc.hidden ? win.clearTimeout(timer) : resume());
  win.addEventListener('pagehide', () => { suspended = true; win.clearTimeout(timer); });
  win.addEventListener('pageshow', event => { suspended = false; if (event.persisted) resume(); });
  return { check, waitForScan, schedule, get needsCheck() { return !!(pending || recheck || until || retries); } };
}

const names = {
  'exceptions':'读取异常设置','exceptions/save':'保存异常设置','exceptions/review':'标记已查看',
  'exceptions/log':'读取异常日志',
  'workbench':'读取投递工作台','workbench/save':'保存投递记录',
  'workbench/import':'同步 BOSS 历史投递','workbench/import-status':'查看历史投递同步进度',
  'workbench/import-decision':'处理历史投递临时结果',
  'tasks/preview':'核对任务','tasks/start':'启动任务','tasks/control':'操作任务','tasks/list':'刷新任务进度',
  'tasks/extract':'提取关键词','tasks/expand':'扩展搜索词','ai/test':'测试 AI 连接','ai/save':'保存 AI 配置','ai/reset':'清除 AI 配置',
  'applications/preview':'生成海投预览','applications/start':'启动海投','applications/next':'确认投递结果',
  'applications/status':'刷新海投进度','followups/sync':'同步会话','followups/scan':'同步全部会话',
  'followups/status':'刷新跟进进度','followups/preview':'生成跟进预览','followups/start':'启动跟进',
  'followups/save':'保存跟进方案','resume/image/save':'保存图片简历','resume/save':'保存简历',
  'search':'搜索岗位','preview':'筛选岗位','preferences':'保存偏好','detail':'读取岗位描述',
  'connection':'检查登录状态','login':'打开登录窗口','greetings/save':'保存招呼语','greetings/preview':'预览招呼语',
  'greetings/platform':'检查平台招呼','greetings/disable':'关闭 BOSS 自动招呼','updates/check':'检查版本','updates/install':'安装更新',
  'updates/notes':'查看版本记录','updates/whats-new':'读取更新说明',
};
export function transientError(err) {
  return ['offline','timeout','connection'].includes(err.code) || [502,503,504].includes(err.status);
}

export function describeProblem(err) {
  if (!err || typeof err !== 'object') err = new Error('页面操作出现异常，请保留当前操作信息并反馈。');
  const {code,route,trace,field} = err;
  const title = Object.hasOwn(names,route) ? names[route] + '未完成' : '操作未完成';
  const message = err instanceof TypeError ? '页面处理数据时出现异常，请保留当前操作信息并反馈。' :
    err.message || '请检查当前设置和操作记录。';
  const issue = {title,detail:message,route,trace,field};
  if (['offline','invalid_response'].includes(code)) {
    issue.title = code === 'offline' ? '本地管理台连接中断' : '未收到完整的操作结果';
    if (route === 'greetings/disable') issue.detail += '开关可能已关闭，请先在「招呼语设置」检测状态。';
    if (/^(applications|tasks|followups)\/(start|control|next)$/.test(route)) {
      issue.detail += '操作可能已生效，请先核对任务进度和 BOSS 原会话，勿重复提交。';
    }
  } else if (code === 'browser_busy') {
    issue.title = '专用浏览器正在使用中';
    if (/自动海投|任务中心/.test(message)) issue.action = 'tasks';
    else if (/HR 跟进/.test(message)) issue.action = 'followups';
  } else if (code === 'session' && /请先登录|登录已失效|扫码登录|完成扫码|登录失效/.test(message)) {
    issue.action = 'login';
    if (route === 'tasks/preview') {
      issue.title = '尚未登录 BOSS，任务未启动';
      issue.detail = '请先扫码登录，再点「核对并启动」。已填写的条件会保留。';
    }
  } else if (/请先.*(图片简历|保存本地简历)/.test(message)) issue.action = 'resume';
  else if (/请先.*AI 配置|尚未配置模型/.test(message)) issue.action = 'ai';
  else if (/请先.*招呼语设置/.test(message)) issue.action = 'greetings';
  if (/最高值需大于最低值|最低薪资不能高于最高薪资/.test(message)) {
    issue.field = route === 'tasks/preview' ? 'taskCeiling' : 'ceiling';
  }
  if (route === 'tasks/preview' && /填写任务名称/.test(message)) issue.field = 'taskName';
  if (route === 'tasks/preview' && /填写工作城市/.test(message)) issue.field = 'taskCities';
  if (route === 'ai/test' && /401|密钥无效/.test(message)) issue.field = 'aiKey';
  return issue;
}

// User actions may repeat. Keep a dismissed background condition silent until
// it clears or changes, even if a poll gets a fresh request id every second.
export function noticeQueue() {
  const entries = new Map();
  return {
    put(source,issue) {
      const last = entries.get(source);
      if (!issue) return entries.delete(source);
      const key = JSON.stringify([issue.title,issue.detail,issue.eventId]);
      if (source !== 'user' && key === last?.key) return false;
      entries.delete(source);
      entries.set(source,{source,issue,key});
      return true;
    },
    current() {
      const list = [...entries.values()].filter(e=>!e.dismissed);
      return list.find(e=>e.source === 'user') || list.filter(e=>e.source !== 'exception-reminder').at(-1) || list.at(-1);
    },
    related(item) {
      const reminder = entries.get('exception-reminder');
      if (item?.issue.runId && !reminder?.dismissed && reminder?.issue.eventId === item.issue.runId) return reminder;
    },
    dismiss(item) { if (item) item.dismissed = true; },
    clear() { entries.clear(); },
  };
}

const $ = id=>document.getElementById(id);
const actionNames = {login:'去登录',tasks:'查看任务',followups:'查看跟进',ai:'AI 配置',resume:'我的简历',greetings:'招呼语设置'};
export function outcomeNotice(scope,run) {
  if (run?.working || !run?.reason || !['stopped','paused','done'].includes(run.state)) return null;
  const {issue} = run;
  if (!issue && !/待核实|服务.*中断|过期|无法保存/.test(run.reason)) return null;
  const facts = issue?.delivery;
  const status = run.state === 'paused' ? '已暂停' : run.state === 'done' ? '已完成' : '已停止';
  const subject = facts?.image === 'pending' ? '图片待核实' :
    facts?.image === 'failed' ? '图片未发出' :
    facts?.contact === 'clicked' || facts?.contact === 'unknown' ? '沟通待核实' : status;
  const action = !/待核实|勿补发/.test(run.reason) && /登录失效|登录已失效|请先登录/.test(run.reason) ? 'login' : undefined;
  return {title:scope + ' · ' + subject,detail:[issue?.label,run.reason].filter(Boolean).join('\n'),
    action,trace:issue?.trace,eventId:issue?.trace || run.id || run.runId,runId:run.id || run.runId};
}

export function createFeedback({navigate,login,openTrace}) {
  const queue = noticeQueue();
  const area = $('alert'), dialog = $('dialog'), modalArea = $('dialogAlert');
  let shown, related, marked;
  function unmark() {
    if (!marked) return;
    marked.removeAttribute('aria-invalid');
    marked.removeAttribute('aria-errormessage');
    marked = null;
  }
  function button(label,fn,style = 'notice-action') {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = style;
    node.textContent = label;
    if (fn) node.addEventListener('click',()=>Promise.resolve().then(fn).catch(onError));
    return node;
  }
  function paint(box,issue,dismiss) {
    box.replaceChildren();
    box.hidden = !issue;
    if (!issue) return;
    const mark = document.createElement('span'), main = document.createElement('div');
    mark.className = 'notice-mark';
    mark.setAttribute('aria-hidden','true');
    mark.textContent = '!';
    main.className = 'notice-main';
    const title = document.createElement('strong'), detail = document.createElement('p');
    title.textContent = issue.title;
    detail.textContent = issue.detail || '';
    if (issue.detail) main.append(title,detail);
    else main.append(title);
    const actions = document.createElement('div');
    actions.className = 'notice-actions';
    const field = issue.field && $(issue.field);
    if (field && box === area) {
      marked = field;
      field.setAttribute('aria-invalid','true');
      field.setAttribute('aria-errormessage',box.id);
      actions.append(button('定位输入框',()=>{
        const group = field.closest('details');
        if (group) group.open = true;
        field.focus({preventScroll:true});
        field.scrollIntoView({block:'center'});
      }));
    }
    if (Object.hasOwn(actionNames,issue.action)) {
      actions.append(button(actionNames[issue.action]+' →',async()=>{
        if (box === modalArea) dialog.close();
        dismiss();
        if (issue.action === 'login') await login();
        else await navigate(issue.action,issue.target);
      }));
    }
    if (issue.trace) {
      const log = button(issue.reviewTotal != null ? '本次详情' : '查看日志',()=>openTrace(issue.trace));
      const id = document.createElement('span');
      id.className = 'trace-id';
      id.textContent = '排查编号 ' + issue.trace.slice(0,8);
      actions.append(log,id);
    }
    if (issue.reviewTotal != null) {
      actions.append(button('查看异常日志',()=>{ dismiss(); return navigate('exceptions'); }));
      const reviewed = button('标为已查看');
      reviewed.dataset.reviewTotal = issue.reviewTotal;
      actions.append(reviewed);
    }
    if (actions.childElementCount) main.append(actions);
    const close = button('×',dismiss,'notice-dismiss');
    close.setAttribute('aria-label','关闭提示');
    box.append(mark,main,close);
  }
  function render() {
    const current = queue.current();
    const reminder = queue.related(current);
    if (current === shown && reminder === related) return;
    shown = current;
    related = reminder;
    unmark();
    const issue = reminder ? {...current.issue,reviewTotal:reminder.issue.reviewTotal,
      detail:current.issue.detail + '\n' + reminder.issue.summary} : current?.issue;
    paint(area,issue,()=>{queue.dismiss(current);queue.dismiss(reminder);render();});
  }
  function alertUser(value,source = 'user') {
    const issue = typeof value === 'string' && value ? {title:value} : value;
    if (queue.put(source,issue)) render();
  }
  function clearDialog() { paint(modalArea,null); }
  function onError(err,source = 'user') {
    const issue = describeProblem(err);
    if (dialog.open && source === 'user') paint(modalArea,issue,clearDialog);
    else alertUser(issue,source);
  }
  dialog.addEventListener('close',()=>{ if (!dialog.open) clearDialog(); });
  document.addEventListener('input',e=>{
    if (marked && (e.target === marked || (['ceiling','taskCeiling'].includes(marked.id) &&
        ['floor','taskFloor','mode','taskSalary'].includes(e.target.id)))) alertUser();
  });
  function resolved(route) {
    if (shown?.source === 'user' && shown.issue.route === route) alertUser();
  }
  function outcome(source,scope,run,visible,action) {
    const notice = outcomeNotice(scope,run);
    const link = $(source+'Trace');
    const trace = notice?.trace || (!run?.working && ['done','stopped'].includes(run?.state) && run.exceptions?.trace);
    link.hidden = !trace;
    if (trace) {
      link.textContent = (notice?.trace ? '查看本次日志 · ' : '查看最近一次异常 · ') + trace.slice(0,8);
      link.onclick = ()=>openTrace(trace);
    }
    if (notice && !visible && ['tasks','followups'].includes(action)) {
      notice.action = action;
      notice.target = run.id || 'latest';
    }
    alertUser(notice,source+'-outcome');
  }
  return {alertUser,onError,clearDialog,resolved,outcome,reset() {queue.clear();render();clearDialog();}};
}
