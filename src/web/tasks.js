import { icon } from './icons.js';

const $ = id => document.getElementById(id);
const modes = { platform:'平台默认', template:'随机模板', sequence:'组合发送', ai:'AI 生成 · DeepSeek' };
const titles = { running:'运行中', paused:'已暂停', pausing:'暂停中', stopping:'停止中', stopped:'已停止', done:'已完成' };
const extras = { taskDirections:'directions', taskTitles:'excludeTitles', taskJd:'excludeJdKeywords',
  taskCategories:'excludeCategories', taskAvoid:'avoid' };
const active = task => ['running','pausing','stopping'].includes(task?.state);
const number = (id, scale = 1) => $(id).value ? Math.round(Number($(id).value) * scale) : null;
const set = (id, value) => { $(id).value = value ?? ''; };
const rendered = new WeakMap();
function setHtml(id, html) {
  const el = $(id);
  if (rendered.get(el) === html) return;
  el.innerHTML = html;
  rendered.set(el, html);
}
const clock = time => new Date(time).toLocaleTimeString('zh-CN',{ hour12:false });
const keywords = list => (list || []).join('，');

// A quantity-limited task can finish partway through its first search group.
export function taskProgress(task) {
  const limit = task.config.limit;
  if (limit && task.completed < task.total) {
    const value = task.counts.attempted;
    return { value, max:limit, text:'已尝试 ' + value + ' / ' + limit + ' 次',
      detail:'第 ' + (task.completed + 1) + ' / ' + task.total + ' 组' };
  }
  return { value:task.completed, max:task.total, text:'已完成 ' + task.completed + ' / ' + task.total + ' 组',
    detail:'已尝试 ' + task.counts.attempted + ' 次' };
}

export function createTaskPanel({ api, toast, alertUser, listen, click, modal, closeDialog, esc, onError,
  state, prefs, updateUsage, split, fmt }) {
  const call = (action, data) => api('tasks/' + action, data);
  let initialized = false, viewing = false, selected = '', editing = true, first = true;
  let types = [], timer, generation = 0, busy = false, data;
  function typeButtons() {
    $('taskTypes').innerHTML = ['不限', ...state.types].map((t,i) =>
      '<button type="button" aria-pressed="' + (i ? types.includes(t) : !types.length) +
      '" data-type="' + esc(i ? t : '') + '">' + esc(t) + '</button>').join('');
  }
  function fill(config) {
    const p = config.prefs;
    types = [...(p.jobTypes || [])];
    typeButtons();
    set('taskName',config.name);
    set('taskCities',keywords(p.cities));
    const terms = p.keywords?.length ? p.keywords : p.directions;
    set('taskKeywords',keywords(terms));
    set('taskSalary',p.salary?.mode || 'floor');
    set('taskFloor',p.salary?.floor == null ? '' : p.salary.floor/1000);
    set('taskCeiling',p.salary?.ceiling == null ? '' : p.salary.ceiling/1000);
    set('taskMonths',p.maxRequiredMonths);
    set('taskDays',p.activeDays || '');
    set('taskMode',config.mode || 'platform');
    set('taskPages',config.pages);
    set('taskLimit',config.limit);
    for (const [id,key] of Object.entries(extras)) set(id,keywords(p[key]));
    if (keywords(p.directions) === keywords(terms)) set('taskDirections','');
    $('taskAi').checked = !!config.ai;
    initialized = true;
    summary();
  }
  function read() {
    const cities = split($('taskCities').value), terms = split($('taskKeywords').value);
    const auto = [cities[0],terms[0]].filter(Boolean).join(' · ');
    $('taskName').placeholder = auto ? auto + ' 海投' : '根据城市和关键词自动命名';
    const p = { cities, keywords:terms, jobTypes:types, maxRequiredMonths:number('taskMonths'), activeDays:number('taskDays'),
      salary:{ mode:$('taskSalary').value, floor:number('taskFloor',1000), ceiling:number('taskCeiling',1000) } };
    for (const [id,key] of Object.entries(extras)) p[key] = split($(id).value);
    if (!p.directions.length) p.directions = terms;
    return { name:$('taskName').value.trim() || (auto + ' 海投').slice(0,60), prefs:p, mode:$('taskMode').value,
      limit:number('taskLimit'), pages:number('taskPages'), ai:$('taskAi').checked };
  }
  function fromPreferences() {
    const { mode, provider, modelAvailable } = data.defaults;
    fill({ prefs:prefs(), mode:mode === 'ai' && (provider !== 'deepseek' || !modelAvailable) ? 'platform' : mode });
  }
  function scope(config) {
    const p = config.prefs;
    const groups = p.cities.length * p.keywords.length;
    const value = (title, text) => '<div><dt>' + title + '</dt><dd>' + esc(text) + '</dd></div>';
    const salary = p.salary.floor == null && p.salary.ceiling == null ? '不限' :
      (p.salary.floor == null ? '不限' : p.salary.floor / 1000 + 'K') + ' ～ ' +
      (p.salary.ceiling == null ? '不限' : p.salary.ceiling / 1000 + 'K') + (p.salary.mode === 'floor' ? ' · 按起薪' : ' · 有交集');
    return '<div class="tc-total"><strong>' + groups + '</strong> 组搜索<span>' + p.cities.length +
      ' 个城市 × ' + p.keywords.length + ' 个关键词</span></div>' +
      '<dl class="tc-list">' +
      value('工作城市', keywords(p.cities) || '待填写') + value('搜索关键词',keywords(p.keywords) || '待填写') +
      (keywords(p.directions) !== keywords(p.keywords) ? value('岗位方向',keywords(p.directions)) : '') +
      value('招聘类型',keywords(p.jobTypes) || '不限') + value('薪资范围',salary) +
      value('每组页数',config.pages ? config.pages + ' 页' : '自动翻到末页') +
      value('投递数量',config.limit ? '最多 ' + config.limit + ' 个' : '不限') +
      value('招呼语',modes[config.mode]) + value('岗位判断',config.ai ? 'DeepSeek + 本地条件' : '本地规则') +
      (p.maxRequiredMonths != null ? value('经验上限',p.maxRequiredMonths + ' 个月') : '') +
      (p.activeDays != null ? value('活跃时间',p.activeDays + ' 天内') : '') +
      [['excludeTitles','排除标题'],['excludeJdKeywords','排除 JD'],['excludeCategories','排除类目'],['avoid','避开词']]
        .map(([k,title]) => p[k]?.length ? value(title,keywords(p[k])) : '').join('') + '</dl>';
  }
  function summary() {
    if (!data) return;
    const config = editing ? read() : data.task?.config;
    if (!config) return;
    $('taskSummaryTitle').textContent = editing ? '执行计划' : '本次设置';
    setHtml('taskSummary',scope(config) +
      '<div class="tc-footnote">' + icon('shield',17) +
      '<span>后台自动翻页，按岗位和招聘者去重。投递间隔 8～15 秒，遇到平台限制自动停止。</span></div>');
    if (!editing) return;
    const enabled = [...Object.keys(extras),'taskMonths','taskDays'].filter(id => $(id).value.trim()).length +
      Number($('taskSalary').value === 'overlap');
    $('taskExtraCount').textContent = enabled ? '已启用 ' + enabled + ' 项' : '';
    const defaults = data.defaults;
    $('taskAi').disabled = !defaults.modelAvailable && !config.ai;
    $('taskAiHint').textContent = !defaults.modelAvailable ?
      '默认用本地规则筛选。启用 AI 需在服务端配置 DEEPSEEK_API_KEY。' :
      config.ai ? '将岗位方向与 JD 片段发送给 DeepSeek，仅判断方向和招聘类型。' : '默认使用本地规则。开启后仅判断方向和招聘类型，不按学历或年限打分。';
    const options = $('taskMode').options;
    options[2].disabled = !defaults.hasSequence;
    options[2].textContent = defaults.hasSequence ? '组合发送' : '组合发送 · 先保存组合模板';
    options[3].disabled = !defaults.modelAvailable;
    $('taskPreview').disabled = !!data.activeId || !!defaults.settingsError || busy;
    $('taskPreview').title = data.activeId ? '请先暂停或结束当前任务' : '';
  }
  function monitor(task) {
    $('taskTitle').textContent = task.name;
    $('taskStatus').textContent = titles[task.state];
    $('taskStatus').dataset.status = task.state;
    const other = active(task) && task.port && task.port !== Number(location.port);
    const action = (key, name, shape, primary = '') => '<button class="btn ' + primary + '" data-control="' +
      key + '">' + icon(shape,15) + name + '</button>';
    let controls = '';
    if (other) controls = '<a class="btn" href="http://127.0.0.1:' + Number(task.port) + '/#tasks">到运行窗口操作</a>';
    else {
      if (task.state === 'running') controls += action('pause','暂停','pause');
      if (task.state === 'paused' && !data.activeId) controls += action('resume','继续投递','play','primary');
      if (['running','pausing'].includes(task.state) || (task.state === 'paused' && !data.activeId)) {
        controls += action('stop','停止','stop');
      }
      if (!active(task) && !data.activeId) controls += action('copy','复用条件','copy');
    }
    setHtml('taskControls',controls);
    const c = task.counts;
    setHtml('taskStats',[['已搜索',c.scanned],['已沟通',c.sent],['已筛除',c.filtered],['去重跳过',c.duplicates],['待核实',c.pending]]
      .map(([key,v]) => '<div><span>' + key + '</span><strong>' + v + '</strong></div>').join(''));
    const delay = Math.ceil(task.delayMs / 1000);
    const text = task.reason || (task.state === 'pausing' ? '正在暂停，等待当前操作结束' :
      task.state === 'stopping' ? '正在停止，不会开始下一岗' : (delay ? delay + ' 秒后' : '正在') +
      task.phase + (task.current ? ' · ' + task.current : ''));
    const progress = taskProgress(task);
    setHtml('taskProgress','<div class="tc-row"><strong>' + esc(task.city + ' · ' + task.query) + ' · 第 ' + task.page +
      ' 页</strong><span>' + esc(progress.text) + '</span></div>' +
      '<progress aria-label="' + esc(progress.text) + '" max="' + progress.max + '" value="' + progress.value + '"></progress>' +
      '<div class="tc-row tc-current"><span role="status">' + esc(text) + '</span><small>已查 ' + c.pages +
      ' 页 · ' + esc(progress.detail) + '</small></div>');
    setHtml('taskLog',task.log.map(e => '<div class="tc-log-item" data-kind="' + esc(e.kind) + '"><time>' +
      clock(e.at) + '</time><div>' + esc(e.title) + (e.note ? '<small>' + esc(e.note) + '</small>' : '') + '</div></div>').join(''));
  }
  function draw() {
    if (!viewing || !data) return;
    if (!initialized) fromPreferences();
    if (!data.task) editing = true;
    $('taskForm').hidden = !editing;
    $('taskMonitor').hidden = editing;
    $('taskActions').hidden = editing;
    $('taskNew').disabled = !!data.activeId;
    if (!editing) monitor(data.task);
    summary();
    setHtml('taskHistory', data.items.map(t => '<button data-id="' + esc(t.id) + '" aria-pressed="' +
      (!editing && t.id === data.task?.id) + '"><span class="tc-row"><b>' + esc(t.name) +
      '</b><span class="tc-badge" data-status="' + esc(t.state) + '">' + titles[t.state] +
      '</span></span><small>' + fmt(t.created) + ' · 已沟通 ' + t.counts.sent + ' 个</small></button>').join('') ||
      '<div class="tc-empty">' + icon('history',22) + '<p>还没有任务记录</p><small>启动后可在这里查看进度、复用条件</small></div>');
    if (data.damaged) alertUser('有 ' + data.damaged + ' 份任务记录无法读取，请核实本机任务文件。');
    if (data.defaults.settingsError) alertUser(data.defaults.settingsError);
  }
  async function refresh() {
    clearTimeout(timer);
    const stamp = ++generation;
    try {
      const next = await call('list',{ id:selected });
      if (stamp !== generation) return;
      data = next;
      $('taskActive').hidden = !data.activeId;
      updateUsage(data.usage);
      if (viewing) {
        if (first && data.task && (data.activeId || data.task.state === 'paused')) editing = false;
        first = false;
        if (editing && data.activeId) {
          editing = false;
          selected = data.activeId;
          if (next.task?.id !== selected) return refresh();
        }
        if (!editing && data.task) selected = data.task.id;
        draw();
      }
    } finally {
      if (stamp === generation && (viewing || data?.activeId)) {
        timer = setTimeout(() => refresh().catch(onError), data?.activeId && viewing ? 1000 : 5000);
      }
    }
  }
  async function operation(fn) {
    if (busy) return;
    busy = true;
    const btn = $('taskConfirm');
    if (btn) btn.disabled = true;
    try {
      const task = await fn();
      if (btn?.isConnected && $('dialog').open) closeDialog();
      selected = task.id;
      editing = false;
      alertUser();
      await refresh();
    } finally {
      busy = false;
      if (btn) btn.disabled = false;
    }
  }
  function confirmDialog(title, html, label, action) {
    modal(title,html,'<button class="btn" id="taskCancel">取消</button><button class="btn primary" id="taskConfirm">' +
      esc(label) + '</button>');
    click('taskCancel',closeDialog);
    click('taskConfirm',() => operation(action));
  }
  function review(config) {
    const remote = config.ai || config.mode === 'ai';
    return '<h3>' + esc(config.name) + '</h3>' + scope(config) +
      (config.mode !== 'platform' ? '<div class="notice">请先关闭 BOSS 自动招呼。发送前会再次核对开关。</div>' : '') +
      (remote ? '<div class="notice warn">本次会向 DeepSeek 发送' +
        (config.mode === 'ai' ? '简历及岗位片段' : '岗位方向及 JD 片段') +
        '，可能产生费用。' + (config.mode === 'ai' ? '招呼语生成失败时使用备用模板。' : '') + '</div>' : '') +
      '<div class="notice warn"><strong>将逐岗联系真实招聘者，不发简历附件。</strong>关闭管理台页面后，本机服务仍会继续执行。可在任务中心暂停或停止。已发出的消息无法撤回。</div>';
  }
  async function submit() {
    if (busy || data?.activeId) return;
    alertUser();
    busy = true;
    $('taskPreview').disabled = true;
    const stamp = ++generation;
    clearTimeout(timer);
    try {
      const preview = await call('preview',read());
      if (!viewing || stamp !== generation) return;
      const copy = preview.templates.length ? '<h3>' + (preview.mode === 'sequence' ?
        '组合发送 · 每条至少间隔 ' + preview.interval + ' 秒' : preview.mode === 'ai' ? '备用模板' : '模板库 · 每岗随机选一条') +
        '</h3><ol class="tc-templates">' + preview.templates.map(s=>'<li>' + esc(s) + '</li>').join('') + '</ol>' : '';
      confirmDialog('确认海投范围',review(preview.config) + copy,'确认启动海投',
        () => call('start',{token:preview.token,confirm:true}));
    } finally {
      busy = false;
      summary();
      if (viewing && stamp === generation) timer = setTimeout(() => refresh().catch(onError),5000);
    }
  }
  $('taskForm').addEventListener('submit', e => {
    e.preventDefault();
    submit().catch(onError);
  });
  listen($('taskForm'),'input',summary);
  click('taskTypes',e => {
    const type = e.target.closest('[data-type]')?.dataset.type;
    if (type === undefined) return;
    types = !type ? [] : types.includes(type) ? types.filter(t=>t!==type) : [...types,type];
    typeButtons(); summary();
  });
  click('taskImport',() => { fromPreferences(); toast('已带入岗位筛选条件'); });
  click('taskNew',() => {
    editing = true; selected = ''; fromPreferences(); draw(); alertUser(); $('taskName').focus();
  });
  click('tasksRefresh',refresh);
  click('taskHistory',async e => {
    const id = e.target.closest('button[data-id]')?.dataset.id;
    if (!id || busy) return;
    selected = id; editing = false; alertUser(); await refresh();
    $('tasks').scrollIntoView({ block:'start' });
  });
  click('taskControls',async e => {
    const action = e.target.closest('button[data-control]')?.dataset.control;
    if (!action || busy) return;
    const { id,config } = data.task;
    if (action === 'copy') {
      editing = true; selected = ''; fill(config); draw(); alertUser();
      $('taskName').focus(); return;
    }
    const run = () => call('control',{ id,action,confirm:true });
    if (action === 'resume') confirmDialog('确认继续投递',review(config),'继续投递',run);
    else if (action === 'stop') confirmDialog('停止海投任务','<p>剩余岗位将不再投递，已发出的消息无法撤回。停止后可以复用条件新建任务。</p>','确认停止',run);
    else await operation(run);
  });
  return {
    async open() { viewing = true; await refresh(); },
    leave() {
      viewing = false;
      ++generation;
      clearTimeout(timer);
      if (data?.activeId) timer = setTimeout(() => refresh().catch(onError),2000);
    },
    refresh,
  };
}
