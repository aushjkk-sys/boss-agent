import { icon, hydrate } from './icons.js';
import { createGreetingPanel } from './greetings.js';
import { createFollowupPanel } from './followups.js';
import { createApplicationPanel } from './applications.js';
import { createWorkbench } from './workbench.js';
import { createTaskPanel } from './tasks.js';
import { createExceptionNotices, wireExceptionSettings } from './task-exceptions.js';
import { createExceptionLog } from './exception-log.js';
import { guideSection, openGuide, wireGuide } from './guide.js';
import { activityPicker } from './activity.js';
import { exclusionEditor } from './exclusions.js';
import { createImagePanel } from './resume-image.js';
import { createDiagnostics, createTraceViewer } from './diagnostics.js';
import { connectionHint, createFeedback, createLoginSync, requestApi } from './feedback.js';
import { createAiPanel } from './ai-config.js';
import { initialDashboard, wireUpdates } from './updates.js';
import { DEFAULT_TYPE_MODE, effectivePrefs, setupTypePicker, showTypePolicy, unfiltered } from './job-types.js';

const $ = id => document.getElementById(id);
const activity = activityPicker('activeStatus','activeDays');
const all = selector => [...document.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const split = text => [...new Set(text.split(/[,，、;；\n]/).map(s => s.trim()).filter(Boolean))];
const fmt = time => new Date(time).toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false });
const names = { jobs:'岗位筛选', tasks:'任务中心', favorites:'我的收藏', tracker:'投递工作台', history:'搜索历史', prefs:'偏好设置', resume:'我的简历', greetings:'招呼语设置', followups:'HR 跟进', guide:'使用说明', ai:'AI 配置', exceptions:'异常日志' };
const linkedViews = ['greetings','followups','tasks','ai','tracker','exceptions'];
let greetingPanel, followupPanel, applicationPanel, taskPanel, imagePanel, diagnostics, aiPanel, workbench;
let initialConnection, exceptionPanel, exceptionLog;
const statuses = { applied:'已投递', ignored:'已忽略', pending:'待核实', interview:'面试中', seen:'已浏览' };
const sourceNames = { demo:'本地回测', report:'筛选报告', search:'BOSS 搜索' };
const exclusions = exclusionEditor($('exclusions'), split);
const favoriteKey = 'boss-agent.favorites.v1';
const size = 10;
const state = {
  view:'jobs', tab:'kept', source:'', sources:[], rows:[], selected:new Set(),
  page:1, tags:{ directions:[], cities:[] }, types:[], cities:[], jobTypes:[], savedResume:null,
  favorites:[], connected:false, busy:false, advanced:false, expanded:false,
};
try {
  const saved = JSON.parse(localStorage.getItem(favoriteKey) || '[]');
  if (Array.isArray(saved)) state.favorites = saved.filter(j => typeof j?.id === 'string');
} catch { /* Storage may be unavailable in a private browser. */ }

const openTrace = createTraceViewer(requestApi);
const feedback = createFeedback({navigate,login:()=>login(true),openTrace});
const {alertUser,onError} = feedback;
const exceptionNotices = createExceptionNotices({api:requestApi,alertUser});
async function api(route, data) {
  const payload = await requestApi(route,data);
  feedback.resolved(route);
  exceptionNotices.watch(route,payload);
  return payload;
}
let toastTimer;
function toast(message) {
  clearTimeout(toastTimer);
  if (!message) { $('toast').hidden = true; return; }
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => $('toast').hidden = true, message.length > 26 ? 5600 : 3100);
}
function listen(node, type, fn) {
  node.addEventListener(type, event => Promise.resolve().then(() => fn(event)).catch(onError));
}
function click(id, fn) { listen($(id), 'click', fn); }
function modal(title, html, foot = '', drawer = false) {
  feedback.clearDialog();
  $('dialogTitle').textContent = title;
  $('dialogBody').innerHTML = html;
  $('dialogFoot').innerHTML = foot;
  $('dialog').classList.toggle('drawer', drawer);
  $('dialog').showModal();
  $('dialogBody').scrollTop = 0;
}
function closeDialog() { $('dialog').close(); }
function source() { return state.sources.find(s => s.id === state.source); }
function sourceTitle(s) {
  return [...s.cities, ...s.directions].join(' · ') || sourceNames[s.kind];
}
function fillSources() {
  $('source').innerHTML = state.sources.map(s => '<option value="' + esc(s.id) + '">' + esc(sourceNames[s.kind] + ' · ' + sourceTitle(s) + ' · ' + s.count + ' 条 · ' + fmt(s.time)) + '</option>').join('');
  $('source').value = state.source;
  $('sourceBox').hidden = !source() || state.view !== 'jobs';
  $('sourceLabel').textContent = source() ? sourceNames[source().kind] + ' · ' + source().count + ' 条' : '本地数据';
  $('sourceBox').title = source() ? sourceTitle(source()) + ' · ' + fmt(source().time) + '，点击切换批次' : '';
}
function setAdvanced(open) {
  state.expanded = open;
  $('advanced').hidden = !open;
  $('advancedButton').setAttribute('aria-expanded', String(open));
}
function drawTags(field) {
  const input = $(field);
  const values = state.tags[field];
  input.placeholder = values.length ? '' : field === 'cities' ? '输入城市后回车' : '输入方向后回车';
  input.closest('.tag-input').querySelector('.tag-box').innerHTML = values.map((value,i) =>
    '<span class="tag">' + esc(value) + '<button aria-label="移除' + esc(value) + '" data-remove="' + i + '">' + icon('x',13) + '</button></span>').join('');
}
function addTag(field, value = $(field).value) {
  if (!value.trim()) return;
  state.tags[field] = [...new Set([...state.tags[field], ...split(value)])];
  $(field).value = '';
  drawTags(field);
  schedulePreview();
}
function cityHints() {
  const typed = $('cities').value.trim();
  const popular = ['全国','杭州','上海','北京','深圳','广州','成都','南京','苏州','武汉','西安','重庆','长沙'];
  const cities = [...new Set([...popular, ...state.cities])].filter(c => !state.tags.cities.includes(c) && c.includes(typed)).slice(0,popular.length);
  $('cityList').innerHTML = cities.map(c => '<button data-city="' + esc(c) + '">' + esc(c) + '</button>').join('');
  $('cityList').hidden = !cities.length;
}
function drawTypes() {
  $('types').innerHTML = ['', ...state.types].map(type =>
    '<button data-type="' + esc(type) + '" aria-pressed="' + (type ? state.jobTypes.includes(type) : !state.jobTypes.length) + '">' + esc(type || '不限') + '</button>').join('');
}
function populate(p) {
  for (const field of ['directions','cities']) {
    state.tags[field] = [...(p[field] || [])];
    $(field).value = '';
    drawTags(field);
  }
  state.jobTypes = [...(p.jobTypes || [])];
  $('jobTypeMode').value = p.jobTypeMode ?? DEFAULT_TYPE_MODE;
  drawTypes();
  for (const field of ['floor','ceiling']) $(field).value = p.salary?.[field] == null ? '' : p.salary[field] / 1000;
  $('mode').value = p.salary?.mode || 'floor';
  $('maxRequiredMonths').value = p.maxRequiredMonths ?? '';
  activity.fill(p);
  $('keywords').value = (p.keywords || []).join('，');
  exclusions.fill(p);
  updateAdvanced();
}
function updateAdvanced() {
  const choice = {jobTypes:state.jobTypes,jobTypeMode:$('jobTypeMode').value};
  showTypePolicy(choice, $('jobTypeHint'), $('types'));
  const skip = unfiltered(choice);
  for (const id of ['floor','ceiling','mode','maxRequiredMonths','activeStatus','onlyNew']) $(id).disabled = skip;
  $('activeDays').disabled = skip || $('activeStatus').value !== 'custom';
  $('exclusions').hidden = skip;
  $('salaryNote').textContent = $('mode').value === 'floor' ? '起薪须达到最低值，且低于最高值。面议岗位保留。' : '岗位薪资与期望区间有交集即保留，含端点。面议岗位保留。';
  state.advanced = $('mode').value !== 'floor' || ['keywords','activeStatus','maxRequiredMonths'].some(id => $(id).value.trim());
  $('advancedButton').classList.toggle('active', state.advanced);
}
function number(id, factor = 1) {
  const field = $(id);
  if (field.validity.badInput || field.validity.rangeUnderflow || field.validity.rangeOverflow) {
    throw Object.assign(new Error(id === 'maxRequiredMonths' ?
      '经验上限请填写非负整数月。' : '月薪请填写 0 到 100000 之间的数。'),{field:id});
  }
  if (!field.value) return null;
  return factor === 1 ? Number(field.value) : Math.round(Number(field.value) * factor);
}
function prefs(includeInactive = false) {
  const search = { ...state.tags, keywords:split($('keywords').value), jobTypeMode:$('jobTypeMode').value };
  if (!includeInactive && unfiltered(search)) return effectivePrefs(search);
  if (!$('activeDays').disabled && !$('activeDays').validity.valid) throw Object.assign(new Error('招聘者活跃天数应为正整数'),{field:'activeDays'});
  const p = { ...search, jobTypes:state.jobTypes,
    salary:{ floor:number('floor',1000), ceiling:number('ceiling',1000), mode:$('mode').value },
    maxRequiredMonths:number('maxRequiredMonths'), ...activity.read() };
  return { ...p, ...exclusions.read() };
}
function commitTags() { addTag('directions'); addTag('cities'); }
let timer;
let revision = 0;
function resetPage(tab = 'kept') {
  state.page = 1;
  state.tab = tab;
  state.selected.clear();
}
function schedulePreview() {
  clearTimeout(timer);
  revision++;
  updateAdvanced();
  if (state.view === 'jobs') timer = setTimeout(() => preview().catch(onError), 140);
}
async function preview(keepPosition = false) {
  clearTimeout(timer);
  const stamp = ++revision;
  alertUser();
  try {
    const result = await api('preview', { source:state.source, prefs:prefs() });
    if (stamp !== revision) return;
    state.rows = result.jobs.map(j => ({ ...j, source:state.source, kind:source()?.kind }));
    if (!keepPosition) resetPage();
    if (state.view === 'jobs') display();
  } catch (err) {
    if (stamp !== revision) return;
    state.rows = [];
    if (state.view === 'jobs') display();
    throw err;
  }
}
async function selectBatch(id, reset = false) {
  state.source = id;
  fillSources();
  if (reset && source()) populate({ directions:source().directions, cities:source().cities, ...exclusions.read() });
  await preview();
}
function loginPrompt() { return $('dialog').open && $('loginStatus'); }
function browserName(kind) { return kind === 'edge' ? 'Edge' : kind === 'chrome' ? 'Chrome' : ''; }
function loginHint(text) {
  const hint = loginPrompt();
  if (hint && hint.textContent !== text) hint.textContent = text;
}
const loginSync = createLoginSync({
  read: () => api('connection'),
  enabled: () => !state.busy && !$('connect').disabled &&
    (loginPrompt() || !['#exceptions','#guide/logs'].includes(location.hash)),
  update(result, waiting) {
    const prompt = loginPrompt();
    state.connected = result.loggedIn;
    state.connectionState = result.connectionState;
    const name = browserName(result.browser);
    const [status,hint] = connectionHint(result);
    const label = status + (name && state.connected ? ' · ' + name : '');
    $('connect').title = name ? '专用 ' + name + ' 窗口。' + hint : hint;
    if ($('connection').textContent !== label) $('connection').textContent = label;
    $('dot').classList.toggle('on', state.connected);
    if (state.connected) {
      if (prompt) closeDialog();
      if (waiting && !$('dialog').open) toast('BOSS 登录成功');
    } else if (prompt && (!result.open || ['verify','unverified','expired'].includes(result.connectionState))) {
      loginHint(hint);
    } else if (prompt) {
      loginHint(waiting ? '正在等待手机确认，登录成功后这里会自动关闭。' :
        '还没检测到登录。请在专用窗口扫码，完成手机确认后再点击下方按钮。');
    }
  },
  expired: () => loginHint('已停止自动检查。完成手机确认后，请点击下方按钮检查登录状态。'),
  onFailure: () => loginHint('暂时无法检查登录状态，请确认管理台服务仍在运行。'),
});
async function refreshConnection(show = false) {
  if (state.busy) return;
  $('check').classList.add('spinning');
  $('check').disabled = true;
  try {
    const result = await loginSync.check();
    if (show && !loginPrompt()) toast(connectionHint(result)[1]);
    return result;
  } finally {
    $('check').disabled = false;
    $('check').classList.remove('spinning');
  }
}
const browserChoiceKey='boss.loginBrowser';
function savedBrowser() {
  try {
    const choice=localStorage.getItem(browserChoiceKey);
    if (['chrome','edge'].includes(choice)) return choice;
  } catch {}
  return 'auto';
}
function chooseBrowser() {
  if (state.busy || $('connect').disabled) return;
  modal('选择登录浏览器',
    '<label class="login-choice">BOSS 专用窗口<select id="loginChoice"><option value="auto">自动（优先使用当前浏览器）</option><option value="edge">Microsoft Edge</option><option value="chrome">Google Chrome</option></select></label>' +
    '<p>只在此管理台记住选择。两个专用窗口的登录资料分别保留，切换后请核对 BOSS 账号。投递和跟进期间不能切换。</p>',
    '<button class="btn" id="browserCancel">取消</button><button class="btn primary" id="browserOpen">打开登录窗口</button>');
  $('loginChoice').value=savedBrowser();
  click('browserCancel',closeDialog);
  click('browserOpen',()=>login(true,$('loginChoice').value));
}
async function login(force = false, choice = savedBrowser()) {
  if (state.busy || $('connect').disabled) return;
  $('connect').disabled = true;
  try {
    if (state.connected && !force) return await refreshConnection(true);
    // A click may beat the debounced focus check after a successful scan.
    // Check first so reopening the login page cannot interrupt that session.
    if (loginSync.needsCheck && (await loginSync.check()).loggedIn && !force) return toast('BOSS 登录状态正常');
    if (!force && state.connectionState==='verify') return await refreshConnection(true);
    const result = await api('login',{browserChoice:choice});
    if ($('dialog').open && $('loginChoice')) closeDialog();
    try { localStorage.setItem(browserChoiceKey,choice); } catch {}
    if (result.loggedIn && (await refreshConnection())?.loggedIn) return toast('BOSS 登录状态正常');
    state.connected=false;
    state.connectionState=result.connectionState;
    $('dot').classList.remove('on');
    $('connection').textContent=connectionHint(result)[0];
    if (result.connectionState==='verify') {
      return toast(connectionHint(result)[1]);
    }
    const name = browserName(result.browser);
    const target = name ? '专用 ' + name + ' 窗口' : '专用窗口';
    modal('登录 BOSS 直聘', '<p>请在助手刚打开的<strong>' + target + '</strong>扫码，并在手机上确认登录。请保留这个窗口，日常浏览器里的登录状态不会同步过来。</p>' +
      '<p id="loginStatus" role="status">正在等待手机确认，登录成功后这里会自动关闭。</p>',
      '<button class="btn primary" id="retry">我已登录，刷新状态</button>');
    loginSync.waitForScan();
    click('retry', () => refreshConnection(true));
  } finally {
    $('connect').disabled = false;
    loginSync.schedule();
  }
}
async function search() {
  if (state.busy) return;
  commitTags();
  const draft = prefs();
  if (!draft.cities.length) throw Object.assign(new Error('请先填写工作城市，也可选择「全国」。'),{field:'cities'});
  if (!draft.directions.length && !draft.keywords.length) throw Object.assign(new Error('请先填写岗位方向或搜索关键词。'),{field:'directions'});
  if (!state.connected) { await refreshConnection(); if (!state.connected) return login(); }
  state.busy = true;
  alertUser();
  applicationPanel.update();
  $('search').disabled = true;
  $('search').querySelector('span').textContent = '搜索中…';
  $('search').classList.add('spinning');
  try {
    const result = await api('search', { prefs:draft, pages:Number($('searchPages').value), onlyNew:$('onlyNew').checked });
    state.sources = [result.source,...state.sources.filter(s => s.id !== result.source.id)].slice(0,20);
    if (state.view === 'jobs') await selectBatch(result.source.id);
    else if (state.view === 'history') renderHistory();
    if (result.warning) alertUser({title:'已获取 ' + result.source.count + ' 个岗位，部分结果未返回',
      detail:result.warning,trace:result.warningTrace});
    else toast('本次搜索获取 ' + result.source.count + ' 个岗位');
  } finally {
    state.busy = false;
    loginSync.schedule();
    applicationPanel.update();
    $('search').classList.remove('spinning');
    $('search').querySelector('span').textContent = '搜索岗位';
  }
}
// Decorative company identicons are generated locally, without third-party logos.
const marks = [
  '<path d="M12 2 22 8l-5 3-5-3-8 5V7Z"/><path d="m2 16 10-6 5 3-10 6Z" opacity=".76"/><path d="m9 20 13-8v5l-8 5Z"/>',
  '<path d="M3 5h8l6 6-5 5Z"/><path d="m12 17 9-11v8l-9 8L2 11V6Z" opacity=".72"/>',
  '<path d="M5 18V8l5-3v13l-5 3Zm7 2V4l5-3v16Zm7-3V7l3-2v10Z"/>',
  '<path d="M12 20C3 15 2 10 4 5c4 2 6 5 8 15Zm0 0C21 15 22 10 20 5c-4 2-6 5-8 15Zm0-5C8 8 9 5 12 1c3 4 4 7 0 14ZM2 13l9 8H6c-3 0-5-3-4-8Zm20 0-9 8h5c3 0 5-3 4-8Z"/>',
  '<path d="m12 2 10 6-10 6L2 8Z"/><path d="m2 11 9 5v6l-9-5Zm20 0-9 5v6l9-5Z" opacity=".7"/>',
  '<path d="M3 4h18l-3 5H6ZM7 11h10l-5 10Z"/><path d="M2 7h4l5 13H8Z" opacity=".6"/>',
  '<path d="M3 4h8v8H3Zm10 0h8v8h-8ZM3 14h8v7H3Z"/><circle cx="17" cy="17" r="4" opacity=".66"/>',
  '<path d="M12 2a10 10 0 1 0 10 10H12Z"/><path d="M14 1v9h9a10 10 0 0 0-9-9Z" opacity=".56"/>',
];
function emblem(j) {
  const name = j.company || j.title || '';
  const i = [...name].reduce((sum,c) => (sum * 72 + c.codePointAt(0)) % 213, 0) % marks.length;
  return '<span class="emblem e' + i + '"><svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' + marks[i] + '</svg></span>';
}
function keyOf(j) { return (j.kind === 'demo' ? 'demo:' : 'job:') + j.id; }
function starred(j) { return state.favorites.some(f => keyOf(f) === keyOf(j)); }
function toggleFavorite(j) {
  const old = starred(j);
  const next = old ? state.favorites.filter(f => keyOf(f) !== keyOf(j)) : [j,...state.favorites];
  try { localStorage.setItem(favoriteKey, JSON.stringify(next)); }
  catch { throw new Error('当前浏览器无法保存收藏，请检查本地存储空间'); }
  state.favorites = next;
  $('favoriteCount').textContent = next.length;
  if (state.view !== 'tracker') display();
  if (!$('dialog').open) toast(old ? '已取消收藏' : '已加入我的收藏');
}
function progressText(j) {
  const p = j.greetingProgress;
  return p ? '已确认 ' + p.confirmed + '/' + p.total + ' 条' : '';
}
function chips(j) {
  if (j.needsTypeCheck) return '<span class="chip campus">待 AI 补判</span>';
  if (!j.types?.length) return '<span class="chip">未标明</span>';
  return j.types.map(t => '<span class="chip ' + (t === '社招' ? 'social' : t === '实习' ? 'intern' : 'campus') + '">' + esc(t) + '</span>').join('');
}
function locationOf(j) {
  const parts = (j.area || j.city || '').split(/[·•]/);
  if (j.city && !parts[0].includes(j.city)) parts.unshift(j.city);
  return parts.filter(Boolean).slice(0,2).join(' · ') || '未标明';
}
function qualifications(j) { return [j.exp,j.degree].filter(Boolean).join(' / ') || '未标明'; }
function salary(j) { return '<span class="salary">' + esc(j.salary || '面议') + '</span>'; }
function row(j, index) {
  const star = starred(j);
  const title = j.title || '未命名岗位';
  const checked = state.selected.has(keyOf(j));
  const second = qualifications(j);
  return '<tr data-index="' + index + '" class="' + (checked ? 'selected' : '') + '">' +
    '<td class="check-cell"><input type="checkbox" aria-label="选择' + esc(title) + '" ' + (checked ? 'checked' : '') + '></td>' +
    '<td class="job-cell"><div class="job-main">' + emblem(j) + '<div class="job-copy"><button class="job-name" title="' + esc(title) + '">' + esc(title) + '</button>' +
    '<div class="company" title="' + esc(j.company) + '">' + esc(j.company || '公司未标明') +
    (j.status && j.status !== 'seen' && statuses[j.status] ? '<span class="apply-mark">' + esc(statuses[j.status]) + '</span>' : '') + '</div>' +
    (state.view === 'jobs' && j.excluded ? '<small class="excluded-reason truncate" title="' + esc(j.excluded) + '">' + esc(j.excluded) + '</small>' : '') +
    '<div class="mobile-meta">' + salary(j) + chips(j) + '<small>' + esc(locationOf(j) + ' · ' + second) + '</small></div></div></div></td>' +
    '<td class="salary-cell">' + salary(j) + '</td><td class="area-cell"><span class="truncate" title="' + esc(j.area) + '">' + esc(locationOf(j)) + '</span></td>' +
    '<td class="exp-cell"><span class="truncate" title="' + esc(second) + '">' + esc(second) + '</span></td><td class="type-cell">' + chips(j) + '</td>' +
    '<td class="action-cell"><div class="action-pair"><button class="bookmark' + (star ? ' active' : '') + '" aria-label="' + (star ? '取消收藏' : '收藏') + esc(title) + '" aria-pressed="' + star + '" title="' + (star ? '取消收藏' : '收藏岗位') + '">' + icon('bookmark',18) + '</button>' +
    '<button class="detail-link">详情</button></div></td></tr>';
}
function empty(title, text, action = '') {
  return '<div class="empty">' + icon('briefcase',35) + '<h3>' + esc(title) + '</h3><p>' + esc(text) + '</p>' + action + '</div>';
}
function renderPages(total, count) {
  const page = state.page;
  let pages = '';
  let gap = false;
  for (let i = 1; i <= count; i++) {
    if (count > 6 && Math.abs(page-i) > 1 && i !== 1 && i !== count) {
      if (!gap) pages += '<span>…</span>';
      gap = true;
    } else {
      gap = false;
      pages += '<button data-page="' + i + '" ' + (i === page ? 'aria-current="page"' : '') + '>' + i + '</button>';
    }
  }
  const chosen = state.selected.size;
  $('pager').innerHTML = '<span>共 ' + total + ' 个岗位' + (chosen ? ' · 已选 ' + chosen + ' 个' : '') + '</span>' +
    (count > 1 ? '<div class="pages"><button data-page="' + (page-1) + '" ' + (page === 1 ? 'disabled' : '') + '>上一页</button>' + pages + '<button data-page="' + (page+1) + '" ' + (page >= count ? 'disabled' : '') + '>下一页</button></div>' : '');
}
function display() {
  const jobs = state.view === 'jobs';
  const kept = state.rows.filter(j => !j.excluded);
  const hidden = state.rows.filter(j => j.excluded);
  $('kept').textContent = kept.length;
  $('rejected').textContent = hidden.length;
  $('tabs').hidden = !jobs;
  for (const tab of all('[data-tab]')) tab.setAttribute('aria-pressed', String(tab.dataset.tab === state.tab));
  $('sourceBox').hidden = !jobs || !source();
  const note = jobs && source() && !source().analyzed ? '关键词初筛 · 当前未使用 AI 判断。招聘类型根据岗位卡片估计，详情中可查看已有的 JD。' :
    jobs && source()?.analyzed && state.tags.directions.length && !state.tags.directions.some(t => source().directions.some(d => d.replace(/\s+/g,'').toLowerCase() === t.replace(/\s+/g,'').toLowerCase())) ?
      '当前报告只评估过「' + source().directions.join('、') + '」。请点击「搜索岗位」查询新方向。' : '';
  $('resultNote').textContent = note;
  $('resultNote').hidden = !note;
  const rows = jobs ? (state.tab === 'kept' ? kept : hidden) : [...state.favorites];
  const mode = $('sort').value;
  if (mode === 'high' || mode === 'low') rows.sort((a,b) => {
    if (a.salaryMin == null || b.salaryMin == null) return (a.salaryMin == null) - (b.salaryMin == null);
    return (a.salaryMin - b.salaryMin) * (mode === 'high' ? -1 : 1);
  });
  if (mode === 'city') rows.sort((a,b) => locationOf(a).localeCompare(locationOf(b),'zh-CN'));
  state.visible = rows;
  state.selected = new Set(rows.map(keyOf).filter(k => state.selected.has(k)));
  applicationPanel.update();
  $('export').disabled = !rows.length;
  $('export').innerHTML = icon('export') + (state.selected.size ? '导出已选 (' + state.selected.size + ')' : '导出');
  $('pager').hidden = !rows.length;
  if (!rows.length) {
    const msg = !jobs ? ['还没有收藏岗位','在岗位列表中点击书签，即可保存在当前浏览器。'] :
      !source() ? ['还没有搜索记录','填写岗位方向和工作城市，点击「搜索岗位」开始。'] :
      state.tab === 'rejected' ? ['没有筛除岗位','这批岗位都符合当前条件。'] :
      ['没有符合条件的岗位','可以放宽筛选条件、查看已筛除岗位，或重新搜索。'];
    $('table').innerHTML = empty(...msg, !jobs ? '<button class="btn" id="backToJobs">浏览岗位</button>' : '');
    if ($('backToJobs')) click('backToJobs', () => navigate('jobs'));
    return;
  }
  const pages = Math.ceil(rows.length / size);
  state.page = Math.min(state.page, pages);
  state.chunk = rows.slice((state.page-1)*size, state.page*size);
  const count = state.chunk.filter(j => state.selected.has(keyOf(j))).length;
  $('table').innerHTML = '<table><thead><tr><th class="check-cell"><input type="checkbox" id="allRows" aria-label="全选本页"></th>' +
    '<th class="job-cell">岗位 / 公司</th><th class="salary-cell">薪资待遇</th><th class="area-cell">工作地点</th><th class="exp-cell">经验 / 学历</th><th class="type-cell">招聘类型</th><th class="action-cell">操作</th></tr></thead><tbody>' +
    state.chunk.map(row).join('') + '</tbody></table>';
  $('allRows').checked = count === state.chunk.length;
  $('allRows').indeterminate = count > 0 && count < state.chunk.length;
  renderPages(rows.length, pages);
}
function exportRows() {
  const rows = state.visible.filter(j => !state.selected.size || state.selected.has(keyOf(j)));
  if (!rows.length) return;
  const cell = value => {
    let s = String(value ?? '');
    if (/^\s*[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"','""') + '"';
  };
  const data = [['岗位','公司','薪资','工作地点','经验','学历','招聘类型','来源','筛选说明','岗位链接'],
    ...rows.map(j => [j.title,j.company,j.salary,j.area || j.city,j.exp,j.degree,(j.types || []).join(' / '),sourceNames[j.kind] || '投递记录',j.excluded || j.reason || statuses[j.status] || '',jobUrl(j)])];
  const blob = new Blob(['\ufeff' + data.map(line => line.map(cell).join(',')).join('\r\n')], { type:'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = names[state.view] + '-' + rows.length + '条.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('已导出 ' + rows.length + ' 条岗位记录');
}
function jobUrl(job) { return 'https://www.zhipin.com/job_detail/' + encodeURIComponent(job.id) + '.html'; }
function detail(j) {
  const star = starred(j);
  const lead = j.greetingProgress ? '组合发送' : j.excluded ? '筛除原因' : j.analyzed ? '岗位匹配依据' : '筛选说明';
  const explanation = j.greetingProgress ? progressText(j) + (j.status === 'pending' ? '，请核实会话，不要重复发送。' : '。') :
    j.excluded || j.reason || (j.kind ? '仅根据搜索结果和职位卡片初筛，未使用 AI 判断。' : '本地投递记录');
  const canFetch = !j.jd && j.kind === 'search' && state.sources.some(s => s.id === j.source);
  modal('岗位详情',
    '<div class="job-main">' + emblem(j) + '<div class="job-copy"><h2 class="job-name">' + esc(j.title) + '</h2><div class="company">' + esc(j.company) + '</div></div></div>' +
    '<div class="salary">' + esc(j.salary || '面议') + '</div><div class="meta">' + esc([j.area || j.city,j.exp,j.degree,j.activeText].filter(Boolean).join(' · ')) + '</div>' +
    chips(j) + (j.kind === 'demo' ? '<span class="chip">仅供回测</span>' : '') +
    '<div class="notice ' + (j.excluded ? 'warn' : '') + '"><strong>' + lead + '</strong>' + esc(explanation) +
    (j.excluded && j.reason ? '<br>' + esc(j.reason) : '') + '</div>' +
    (j.tags?.length ? '<h3>岗位标签</h3>' + j.tags.map(t => '<span class="chip">' + esc(t) + '</span>').join('') : '') +
    '<h3>职位描述</h3>' + (j.jd ? '<p>' + esc(j.jd.replace(/^职位描述\s*[：:]?\s*/,'')) + '</p>' : canFetch ? '<button class="btn" id="fetchDetail">' + icon('file') + '从 BOSS 读取完整 JD</button>' : '<p>本地没有保存这条岗位的完整描述。</p>'),
    (j.source ? '<button class="btn" id="previewGreeting">' + icon('message',17) + '预览招呼语</button>' : '') +
    '<button class="btn" id="starDetail">' + icon('bookmark',17) + (star ? '取消收藏' : '收藏岗位') + '</button>' +
    '<a class="btn primary" target="_blank" rel="noreferrer noopener" href="' + esc(jobUrl(j)) + '">' + icon('link',17) + '查看 BOSS 原岗位</a>', true);
  if ($('previewGreeting')) click('previewGreeting', () => { closeDialog(); return navigate('greetings', j.id); });
  click('starDetail', () => {
    toggleFavorite(j);
    $('starDetail').innerHTML = icon('bookmark',17) + (starred(j) ? '取消收藏' : '收藏岗位');
  });
  if (canFetch) click('fetchDetail', async () => {
    const btn = $('fetchDetail');
    btn.disabled = true;
    btn.textContent = '正在读取…';
    try {
      const result = await api('detail', { source:j.source, id:j.id });
      j.jd = result.jd;
      if (state.view === 'jobs' && state.source === j.source) await preview(true);
      if ($('dialog').open && btn.isConnected) detail(state.rows.find(row => row.id === j.id && row.source === j.source) || j);
    } finally { btn.disabled = false; btn.textContent = '从 BOSS 读取完整 JD'; }
  });
}
function renderHistory() {
  $('history').innerHTML = state.sources.length ? state.sources.map(s =>
    '<div class="batch"><div><span class="emblem e1">' + icon(s.kind === 'search' ? 'search' : 'file',21) + '</span><div><strong>' + esc(sourceTitle(s)) +
    '</strong><small>' + esc(sourceNames[s.kind] + ' · ' + s.count + ' 个岗位 · ' + fmt(s.time)) + '</small></div></div>' +
    '<button class="btn" data-batch="' + esc(s.id) + '">查看岗位</button></div>').join('') : empty('暂无搜索历史','搜索过的岗位和本地报告会显示在这里。');
}
function resumeCount() { $('chars').textContent = $('resumeText').value.length.toLocaleString('zh-CN') + ' 字'; }
async function saveResume() {
  const text = $('resumeText').value;
  if (!text.trim()) throw Object.assign(new Error('请先填写简历，或导入本机的纯文本简历。'),{field:'resumeText'});
  const result = await api('resume/save', { text });
  state.savedResume = result.text;
  $('resumeText').value = result.text;
  resumeCount();
  toast('已保存到本机简历');
}
function menuClose() { document.body.classList.remove('menu-open'); $('shade').hidden = true; }
async function navigate(view, batchId) {
  menuClose();
  // Leaving the foreground application view pauses it. Inspect logs in a
  // separate tab while that queue is live, just like the preview link.
  if (view === 'exceptions' && state.view === 'jobs' && applicationPanel.running()) {
    window.open('/#exceptions','_blank','noopener');
    return;
  }
  toast('');
  clearTimeout(timer);
  revision++;
  feedback.reset();
  if (state.view === 'tasks' && view !== 'tasks') taskPanel.leave();
  if (state.view === 'followups' && view !== 'followups') followupPanel.leave();
  if (state.view === 'jobs' && view !== 'jobs') applicationPanel.leave();
  if (state.view === 'ai' && view !== 'ai') aiPanel.leave();
  if (state.view === 'exceptions' && view !== 'exceptions') exceptionLog.leave();
  state.view = view;
  if (view === 'guide') openGuide(batchId);
  else if (linkedViews.includes(view)) window.history.replaceState(null, '', '#' + view);
  else if (location.hash) window.history.replaceState(null, '', location.pathname + location.search);
  resetPage();
  const jobs = view === 'jobs';
  const settings = view === 'prefs';
  for (const el of all('nav [data-view]')) {
    if (el.dataset.view === view) el.setAttribute('aria-current','page');
    else el.removeAttribute('aria-current');
  }
  $('section').textContent = settings || ['resume','greetings','guide','ai','exceptions'].includes(view) ? '个人管理' : '工作台';
  $('crumb').textContent = $('title').textContent = names[view];
  document.title = names[view] + ' · Boss Agent';
  $('filters').hidden = $('actions').hidden = !jobs && !settings;
  $('prefNote').hidden = !settings;
  $('search').hidden = !jobs;
  $('searchOptions').hidden = !jobs;
  $('applyOpen').hidden = !jobs;
  $('applyRun').hidden = true;
  $('results').hidden = !['jobs','favorites'].includes(view);
  $('workbench').hidden = $('wbActions').hidden = view !== 'tracker';
  $('history').hidden = view !== 'history';
  $('resume').hidden = view !== 'resume';
  $('ai').hidden = view !== 'ai';
  $('greetings').hidden = $('greetActions').hidden = view !== 'greetings';
  $('followups').hidden = $('followActions').hidden = view !== 'followups';
  $('tasks').hidden = view !== 'tasks';
  $('guide').hidden = $('guideActions').hidden = view !== 'guide';
  $('exceptions').hidden = $('exceptionActions').hidden = view !== 'exceptions';
  $('taskActions').hidden = true;
  $('advancedButton').hidden = settings;
  setAdvanced(settings || state.advanced);
  window.scrollTo(0,0);
  loginSync.schedule();
  if (view === 'exceptions') return exceptionLog.open();
  if (view !== 'guide' || batchId !== 'logs') initialConnection ??= refreshConnection().catch(onError);
  if (view === 'guide' && batchId === 'logs') {
    api('exceptions').then(exceptionPanel.logStatus).catch(()=>{ $('diagExceptions').hidden = true; });
    await diagnostics.open();
  }
  if (view === 'ai') await aiPanel.open();
  if (view === 'greetings') await greetingPanel.open(batchId);
  if (view === 'followups') {
    // Finish the first status check before opening the inbox on older services.
    await initialConnection;
    if (state.view === 'followups') await followupPanel.open(batchId);
  }
  if (view === 'tasks') await taskPanel.open(batchId);
  if (view === 'resume') {
    await imagePanel.open();
    if (state.savedResume === null) {
      $('resumeText').disabled = true;
      try {
        const result = await api('resume');
        state.savedResume = result.text;
        $('resumeText').value = result.text;
      } finally { $('resumeText').disabled = false; }
    }
    resumeCount();
  }
  if (view === 'history') renderHistory();
  if (view === 'tracker') await workbench.open();
  if (view === 'favorites') display();
  if (jobs) {
    await selectBatch(batchId || state.source, !!batchId);
    await applicationPanel.open();
  }
}

function wireTags(field) {
  const input = $(field);
  const holder = input.closest('.tag-input');
  const city = field === 'cities';
  input.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (['Enter',',','，'].includes(e.key)) {
      e.preventDefault();
      addTag(field);
      if (city) $('cityList').hidden = true;
    } else if (e.key === 'Backspace' && !input.value && state.tags[field].length) {
      state.tags[field].pop();
      drawTags(field);
      schedulePreview();
    } else if (e.key === 'Escape') $('cityList').hidden = true;
  });
  input.addEventListener('blur', e => {
    if (!e.relatedTarget?.closest('[data-city]')) addTag(field);
  });
  holder.addEventListener('click', e => {
    const remove = e.target.closest('[data-remove]');
    const cityButton = e.target.closest('[data-city]');
    if (remove) {
      state.tags[field].splice(Number(remove.dataset.remove),1);
      drawTags(field);
      schedulePreview();
    } else if (cityButton) {
      addTag('cities', cityButton.dataset.city);
      $('cityList').hidden = true;
    } else {
      input.focus();
      if (city) cityHints();
      else if (e.target.closest('.tag-add')) addTag(field);
    }
  });
  if (city) {
    input.addEventListener('focus', cityHints);
    input.addEventListener('input', cityHints);
    document.addEventListener('click', e => { if (!holder.contains(e.target)) $('cityList').hidden = true; });
    holder.addEventListener('focusout', e => {
      if (!holder.contains(e.relatedTarget)) $('cityList').hidden = true;
    });
  }
}
function wire() {
  exceptionLog = createExceptionLog({api,click,listen,openTrace,esc});
  exceptionPanel = wireExceptionSettings({api,toast,click,listen,modal,closeDialog,clear:exceptionNotices.clear,onStatus:exceptionLog.showStatus});
  workbench = createWorkbench({api, toast, alertUser, listen, click, modal, closeDialog, esc, emblem, starred,
    toggleFavorite, progressText, openTrace, login:()=>login(true)});
  imagePanel = createImagePanel({ api, click, listen, modal, closeDialog, toast });
  aiPanel = createAiPanel({ api, click, listen, modal, closeDialog, toast, alertUser, onError });
  applicationPanel = createApplicationPanel({ api, toast, alertUser, listen, click, modal, closeDialog, esc, onError,clearDialog:feedback.clearDialog,
    state, source, prefs, keyOf, navigate, updateUsage, outcome:feedback.outcome, refresh:() => preview(true) });
  taskPanel = createTaskPanel({ api, toast, alertUser, listen, click, modal, closeDialog, esc, onError, clearDialog:feedback.clearDialog,
    state, prefs, updateUsage, split, fmt, outcome:feedback.outcome });
  greetingPanel = createGreetingPanel({ api, toast, alertUser, listen, click, modal, closeDialog, onError });
  followupPanel = createFollowupPanel({ api, toast, alertUser, listen, click, modal, closeDialog, esc, onError, navigate, outcome:feedback.outcome });
  for (const button of all('[data-view]')) listen(button, 'click', () => navigate(button.dataset.view,button.dataset.detail));
  listen(window,'hashchange',()=>{
    if (location.hash === '#exceptions' && state.view !== 'exceptions') return navigate('exceptions');
  });
  click('menu', () => {
    if (matchMedia('(max-width:1000px)').matches) {
      document.body.classList.add('menu-open');
      $('shade').hidden = false;
    } else document.body.classList.toggle('folded');
  });
  click('shade', menuClose);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') menuClose(); });
  function checkConnection() {
    initialConnection = refreshConnection(true).catch(onError);
    return initialConnection;
  }
  click('check',checkConnection);
  click('chooseBrowser',chooseBrowser);
  click('connect',()=>initialConnection ? login() : checkConnection());
  click('close', closeDialog);
  click('dialog', e => { if (e.target === $('dialog')) closeDialog(); });
  wireGuide({ navigate, listen, split });
  diagnostics = createDiagnostics({api,toast,click,listen});
  wireUpdates({api,toast,click,listen,modal,openTrace});
  click('salaryHelp', () => modal('薪资筛选说明','<p>输入 12 表示每月 12,000 元。留空表示不限。日薪按每月 22 天估算，时薪按每天 8 小时估算。面议等无法识别的薪资会保留。</p><h3>按岗位起薪</h3><p>起薪达到最低值且低于最高值。最低填 12K 时，10–15K 会被筛除。</p><h3>区间有交集</h3><p>薪资区间有重叠即可，包含端点。最低填 12K 时，10–15K 会保留。在「更多筛选」中切换。</p>'));
  wireTags('directions');
  wireTags('cities');
  listen($('jobTypeMode'), 'change', () => {
    schedulePreview();
    toast($('jobTypeHint').textContent);
  });
  click('types', e => {
    const type = e.target.closest('[data-type]')?.dataset.type;
    if (type === undefined) return;
    state.jobTypes = !type ? [] : state.jobTypes.includes(type) ? state.jobTypes.filter(t => t !== type) : [...state.jobTypes,type];
    drawTypes();
    schedulePreview();
  });
  for (const field of ['floor','ceiling','mode','activeStatus','activeDays','maxRequiredMonths','keywords','exclusions']) $(field).addEventListener('input',schedulePreview);
  click('advancedButton', () => setAdvanced(!state.expanded));
  click('reset', () => { populate({}); $('searchPages').value = '1'; $('onlyNew').checked = false; alertUser(); schedulePreview(); });
  click('save', async () => {
    commitTags();
    await api('preferences', { prefs:prefs(true) });
    alertUser();
    toast('偏好已保存到本机');
  });
  click('search', search);
  listen($('source'),'change', () => selectBatch($('source').value));
  listen($('sort'),'change', () => { $('sortLabel').textContent = $('sort').selectedOptions[0].textContent; state.page = 1; display(); });
  click('tabs', e => {
    const tab = e.target.closest('[data-tab]');
    if (tab) { resetPage(tab.dataset.tab); display(); }
  });
  click('table', e => {
    const row = e.target.closest('tr[data-index]');
    if (e.target.id === 'allRows' || (row && e.target.closest('.check-cell'))) {
      const jobs = row ? [state.chunk[Number(row.dataset.index)]] : state.chunk;
      const checked = row ? !state.selected.has(keyOf(jobs[0])) : e.target.checked;
      for (const job of jobs) checked ? state.selected.add(keyOf(job)) : state.selected.delete(keyOf(job));
      display();
    } else if (row) {
      const job = state.chunk[Number(row.dataset.index)];
      if (e.target.closest('.bookmark')) toggleFavorite(job);
      else detail(job);
    }
  });
  click('pager', e => {
    const page = e.target.closest('[data-page]');
    if (page) { state.page = Number(page.dataset.page); display(); $('results').scrollIntoView({block:'start'}); }
  });
  click('export', exportRows);
  click('history', e => {
    const batch = e.target.closest('[data-batch]');
    if (batch) return navigate('jobs', batch.dataset.batch);
  });
  click('import', () => $('file').click());
  listen($('file'), 'change', async () => {
    const file = $('file').files[0];
    if (!file) return;
    $('file').value = '';
    if (!/\.(txt|md|markdown)$/i.test(file.name) || file.size > 1000000) throw new Error('请导入不超过 1 MB 的 .md 或 .txt 文件');
    const text = await file.text();
    if (text.length > 200000 || text.includes('\0')) throw new Error('请使用 20 万字以内的纯文本简历');
    $('resumeText').value = text;
    resumeCount();
    toast('已载入草稿，点击「保存简历」后生效');
  });
  $('resumeText').addEventListener('input',resumeCount);
  click('saveResume', () => {
    if (!state.savedResume?.trim()) return saveResume();
    modal('更新本地简历', '<p>保存后将替换本机已有简历，不会同步到 BOSS 直聘。</p>',
      '<button class="btn" id="cancelResume">取消</button><button class="btn primary" id="confirmResume">确认保存</button>');
    click('cancelResume',closeDialog);
    click('confirmResume', () => { closeDialog(); return saveResume(); });
  });
}
function updateUsage(usage) {
  $('used').textContent = usage.greets;
  $('sendInterval').textContent = usage.applyIntervalSeconds.join('～');
  const hint = usage.platform;
  const time = at => new Date(at).toLocaleTimeString('zh-CN',{ hour:'2-digit',minute:'2-digit',hour12:false });
  $('platformUsage').dataset.kind = hint?.kind || '';
  $('platformCount').textContent = Number.isSafeInteger(hint?.count) ?
    hint.count + ' 次 · ' + time(hint.countAt) : '次数未知';
  const status = { reminder:'收到次数提醒', last:'最后一次沟通', limit:'已达沟通上限' }[hint?.kind];
  $('platformState').textContent = Number.isSafeInteger(hint?.remaining) ?
    '提示时还剩 ' + hint.remaining + ' 次' : status ? time(hint.at) + ' ' + status : '暂未收到次数提示';
  $('platformUsage').title = '仅显示本数据目录今天收到的 BOSS 提示，不根据本机尝试次数推算剩余额度';
}
async function init() {
  hydrate();
  const data = await initialDashboard(api);
  if (!data) return;
  state.sources = data.sources;
  state.source = data.initialSource || data.sources[0]?.id || '';
  state.types = data.types;
  state.cities = data.cities;
  $('favoriteCount').textContent = state.favorites.length;
  updateUsage(data.usage);
  setupTypePicker($('jobTypeMode'));
  populate(data.prefs);
  wire();
  $('followActive').hidden = !data.followupActive;
  if (data.taskActive && location.hash !== '#tasks') taskPanel.refresh().catch(onError);
  if (['#exceptions','#guide/logs'].includes(location.hash)) $('connection').textContent = '检查登录';
  const section = guideSection(location.hash);
  if (section) await navigate('guide',section);
  else await navigate(linkedViews.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'jobs');
  if (data.damaged) alertUser('偏好文件无法读取，已暂停保存偏好。请检查 preferences.json。');
}
init().catch(onError);
