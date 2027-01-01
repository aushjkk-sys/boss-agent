import { icon } from './icons.js';
import { aiPreset, createDirectionDraft, createSearchDraft, initialKeywordSource, presetOptions, programKeywords } from './task-keywords.js';
import { greetingNotice, sequenceGap, sequenceReminder, taskNotice } from './mode-notices.js';
import { DEFAULT_TYPE_MODE, effectivePrefs, setupTypePicker, showTypePolicy, typeMode, typeModeHint, typeSummary, unfiltered } from './job-types.js';
import { activityPicker, activityLabel } from './activity.js';
import { exclusions, exclusionEditor } from './exclusions.js';
import { chosenImage, imageReview } from './resume-image.js';
import { transientError } from './feedback.js';
import { exceptionPreview, exceptionSummary } from './task-exceptions.js';
import { platformAction, wirePlatformAction } from './platform-greeting.js';
import { checkPreviewSpeed, speedLabel, speedPicker, speedSummary, speedWarning, timingLabel } from './apply-speed.js';

const $ = id => document.getElementById(id);
const modes = { platform:'平台默认', template:'随机模板', sequence:'组合发送', ai:'AI 生成' };
const sources = { manual:'手动填写', local:'程序提取', ai:'AI 提取模式' };
const termSources = { original:'原词', ai:'AI 建议', shortened:'AI 建议简化', manual:'手动添加', saved:'已保存' };
const titles = { running:'运行中', paused:'已暂停', pausing:'暂停中', stopping:'停止中', stopped:'已停止', done:'已完成' };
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
  if (limit) {
    const value = task.counts.sent;
    return { value, max:limit, text:'已确认沟通 ' + value + ' / ' + limit + (task.config.onePerCompany ? ' 家' : ' 个'),
      detail:'已尝试 ' + task.counts.attempted + ' 次 · 第 ' + Math.min(task.completed + 1,task.total) + ' / ' + task.total + ' 组' };
  }
  return { value:task.completed, max:task.total, text:'已完成 ' + task.completed + ' / ' + task.total + ' 组',
    detail:'已尝试 ' + task.counts.attempted + ' 次' };
}

export function createTaskPanel({ api, toast, alertUser, listen, click, modal, closeDialog, esc, onError, clearDialog,
  state, prefs, updateUsage, split, fmt, outcome }) {
  const call = (action, data) => api('tasks/' + action, data);
  const activity = activityPicker('taskActivity','taskDays');
  const speed = speedPicker($('taskSpeed'));
  const excluded = exclusionEditor($('taskExclusions'), split, true);
  setupTypePicker($('taskTypeMode'));
  let initialized = false, viewing = false, selected = '', editing = true, first = true;
  let types = [], timer, generation = 0, busy = false, data;
  let manualTypes = false, extracted = null, extracting = false, revision = 0, suggestedTypes = [];
  let lastLocalGreeting = 'template';
  let search = createSearchDraft(), searchFeedback = '', manualDirections = false;
  const searchInput = () => split($('taskKeywords').value);
  const searchPlan = () => search.preview(searchInput());
  const terms = () => searchPlan().keywords;
  const source = () => $('taskKeywordSource').value;
  const skipFilters = () => $('taskTypeMode').value === 'unfiltered';
  const aiFilters = () => !skipFilters() && source() === 'ai';
  const needsExtraction = () => aiFilters() && !extracted;
  const changedSearch = () => aiFilters() && extracted && extracted.key !== JSON.stringify(terms());
  const currentDraft = () => aiFilters() && extracted ? extracted.draft : null;
  const hasPendingTerm = () => !!currentDraft() && !!$('taskDirectionInput').value.trim();
  let termFeedback = '';
  function clearTermInput() {
    set('taskDirectionInput','');
    termFeedback = '';
  }
  function rememberDirections(originals,result,reused = false) {
    extracted = { key:JSON.stringify(terms()), jobTypes:[...result.jobTypes],
      draft:createDirectionDraft(originals,result.directions,reused,result.modelDirections) };
    $('taskModelWords').open = false;
    $('taskModelWords').hidden = reused;
    $('taskModelDirections').textContent = reused ? '' : keywords(extracted.draft.modelDirections) || '模型未返回方向';
    clearTermInput();
  }
  function applySuggestions(result) {
    set('taskDirections',keywords(result.directions));
    suggestedTypes = [...result.jobTypes];
    if (!manualTypes) {
      types = [...suggestedTypes];
      typeButtons();
    }
  }
  function syncKeywords(searchOnly = false) {
    revision++;
    // Editing the search plan must not discard an already reviewed filter.
    if (searchOnly && source() !== 'local') return;
    clearTermInput();
    if (source() === 'manual') { suggestedTypes = []; return; }
    if (source() === 'ai') {
      applySuggestions(extracted ? { directions:extracted.draft.directions, jobTypes:extracted.jobTypes } :
        { directions:[],jobTypes:[] });
      return;
    }
    const {keywords,searchSources} = searchPlan();
    const local = programKeywords(keywords);
    const seeds = keywords.filter((_,i) => searchSources[i] !== 'ai');
    if (seeds.length) local.jobTypes = programKeywords(seeds).jobTypes;
    if (searchOnly && manualDirections) local.directions = split($('taskDirections').value);
    else manualDirections = false;
    applySuggestions(local);
  }
  function renderSearch(available) {
    const { keywords, error } = searchPlan();
    const expanding = extracting === 'expand';
    const full = keywords.length >= 60;
    $('taskSearchCount').textContent = keywords.length + ' 个 · 每个词单独搜索';
    setHtml('taskSearchTags',search.items.map(({word,source},i) =>
      '<span class="tc-direction-tag" data-origin="' + source + '"><span>' + esc(word) + '</span>' +
      '<span class="tc-origin">' + termSources[source] + '</span>' +
      '<button type="button" data-remove-query="' + i + '" aria-label="删除搜索词 ' + esc(word) + '">' +
      icon('x',15) + '</button></span>').join(''));
    $('taskSearchClearAI').hidden = !search.items.some(item => item.source === 'ai');
    $('taskKeywords').placeholder = search.items.length ? '回车添加，多个用逗号分隔' : '例如 Java 校招，回车添加';
    $('taskSearchAdd').disabled = !searchInput().length || !!error;
    $('taskExpand').disabled = !available || !keywords.length || full || !!error || !!extracting || busy;
    $('taskExpandLabel').textContent = expanding ? '正在扩展…' : needsExtraction() ? 'AI 扩展搜索词和筛选词' : 'AI 扩展搜索词';
    $('taskSearchHint').textContent = full ? '最多 60 个搜索词，请先删除部分搜索词再扩展。' :
      !available ? '可直接手动添加。使用 AI 扩展请先在「AI 配置」设置模型。' :
      '只发送搜索词和招聘类型，可能收费。保留原词，最多新增 9 个搜索词。' +
      (needsExtraction() ? '同时生成筛选词，两组词都能增删。' : '不会自动投递。');
    const status = $('taskSearchStatus');
    status.textContent = error || searchFeedback;
    status.hidden = !status.textContent;
    status.dataset.warn = String(!!error);
  }
  function addSearch() {
    const result = search.add(searchInput());
    if (!result.error) {
      set('taskKeywords','');
      searchFeedback = result.added ? '' : '这个搜索词已在列表中。';
    }
    summary();
    $('taskKeywords').focus();
  }
  async function expandOnce() {
    if (!editing || !viewing || $('taskExpand').disabled || extracting || busy) return;
    const keywords = terms(), stamp = ++revision, includeFilters = needsExtraction(), activeDraft = search;
    const jobTypes = skipFilters() || $('taskTypeMode').value === 'off' ? [] : [...types];
    extracting = 'expand';
    searchFeedback = '';
    toast('');
    alertUser();
    summary();
    try {
      const result = await call('expand',{ source:'ai', keywords, jobTypes, includeFilters,
        confirmRemote:true, apiVersion:data.defaults.apiVersion });
      if (!viewing || !editing) return;
      if (revision !== stamp) {
        if (search === activeDraft) searchFeedback = '条件发生变化，未应用这次扩展。需要时请重新扩展。';
        return;
      }
      search.add(searchInput());
      set('taskKeywords','');
      const count = search.expand(result.suggestions);
      if (includeFilters) {
        rememberDirections(keywords,result.filters);
        applySuggestions({directions:extracted.draft.directions,jobTypes:extracted.jobTypes});
      } else if (count) syncKeywords(true);
      searchFeedback = (count ? '已新增 ' + count + ' 个搜索词，点 × 可删除。' : '没有新的合适搜索词，已保留现有列表。') +
        (includeFilters ? '已同时提取岗位方向和招聘类型。' : '');
    } finally { extracting = false; summary(); }
  }
  async function extractOnce() {
    if (!editing || !viewing || busy || extracting || !(needsExtraction() || changedSearch()) ||
        !data.defaults.modelAvailable || !terms().length) return;
    const keywords = terms(), stamp = ++revision;
    extracting = 'extract';
    toast('');
    alertUser();
    summary();
    try {
      const jobTypes = manualTypes && $('taskTypeMode').value !== 'off' ? [...types] : [];
      const result = await call('extract',{ source:'ai', keywords, jobTypes, confirmRemote:true, apiVersion:data.defaults.apiVersion });
      if (revision !== stamp || !viewing || !editing) return;
      rememberDirections(keywords,result);
      applySuggestions({directions:extracted.draft.directions,jobTypes:extracted.jobTypes});
    } finally { extracting = false; summary(); }
    const editor = $('taskDirectionEditor');
    if (document.activeElement === document.body || document.activeElement === $('taskExtract')) {
      editor.focus({ preventScroll:true });
      editor.scrollIntoView({ block:editor.offsetHeight > window.innerHeight - 40 ? 'start' : 'nearest' });
    }
  }
  function choosePreset(preset) {
    const next = presetOptions(preset,lastLocalGreeting);
    const resetSmart = !next.ai && $('taskTypeMode').value === 'smart';
    if (!resetSmart && aiPreset(read()) === preset && source() !== 'manual') return;
    if (resetSmart) set('taskTypeMode',DEFAULT_TYPE_MODE);
    if (next.keywordSource !== source()) {
      set('taskKeywordSource',next.keywordSource);
      syncKeywords();
    }
    set('taskMode',next.mode);
    $('taskAi').checked = next.ai;
    summary();
    if (resetSmart) toast('已关闭智能补判并切回宽松模式，类型未标明的岗位会保留。投递时不调用 AI。');
    else notifyMode();
  }
  function notifyMode(field) {
    const config = read();
    if (field === 'taskTypeMode') return toast($('taskTypeHint').textContent);
    if (field === 'taskMode') return toast(greetingNotice(config.mode));
    const notice = taskNotice(config, needsExtraction());
    toast(notice.title + '。' + notice.text);
  }
  function renderDirections(config) {
    const draft = currentDraft();
    $('taskDirectionEditor').hidden = !draft;
    if (!draft) return;
    const { items, missing, changed, reused } = draft;
    $('taskDirectionCount').textContent = items.length + ' 个';
    $('taskDirectionReset').textContent = reused ? '恢复已保存的词' : '恢复提取结果';
    $('taskDirectionReset').disabled = !changed;
    setHtml('taskDirectionTags',items.map(({word,source},i) =>
      '<span class="tc-direction-tag" data-origin="' + source + '"><span>' + esc(word) + '</span>' +
      '<span class="tc-origin">' + termSources[source] + '</span>' +
      '<button type="button" data-remove-term="' + i + '" aria-label="删除筛选词 ' + esc(word) + '">' +
      icon('x',15) + '</button></span>').join(''));
    $('taskDirectionMissing').hidden = !missing.length;
    setHtml('taskDirectionMissing',missing.length ? '<span>未选原词</span>' + missing.map((word,i) =>
      '<button type="button" data-add-original="' + i + '" aria-label="补回原词 ' + esc(word) + '">' +
      icon('plus',13) + esc(word) + '</button>').join('') : '');
    $('taskDirectionAdd').disabled = !hasPendingTerm();
    const status = $('taskDirectionStatus');
    const hint = config.ai ? 'AI 读 JD 时会参考这些方向。' : '标题或标签命中任一词即可。';
    status.textContent = termFeedback || (hasPendingTerm() ? '按回车或点「添加」加入筛选词，再核对计划。' :
      !items.length ? '请至少添加一个筛选词，或恢复之前的词。' : hint + '增删不会改变 BOSS 搜索词。');
    status.dataset.warn = String(!items.length || hasPendingTerm());
  }
  function editDirections(action, commitInput = false) {
    const draft = currentDraft();
    if (!draft) return;
    if (extracting === 'extract') revision++;
    const result = action(draft);
    if (result?.error) termFeedback = result.error;
    else {
      if (commitInput) clearTermInput();
      termFeedback = result?.added === 0 ? '这个筛选词已在列表中。' : '';
      set('taskDirections',keywords(draft.directions));
    }
    summary();
  }
  function addTerms() {
    const words = split($('taskDirectionInput').value);
    if (!words.length) { clearTermInput(); summary(); return; }
    editDirections(draft => draft.add(words),true);
    $('taskDirectionInput').focus();
  }
  function keywordState(config,available) {
    renderSearch(available);
    showTypePolicy(config.prefs, $('taskTypeHint'), $('taskTypes'), { fullAI:config.ai, available });
    $('taskModelInfo').textContent = available ? data.defaults.modelLabel : '尚未配置模型，仍可使用本地规则。';
    const skip = unfiltered(config.prefs);
    const preset = skip ? null : aiPreset(config);
    const pending = needsExtraction(), ai = aiFilters();
    for (const id of ['taskSourceField','taskExclusions','taskAdvanced']) $(id).hidden = skip;
    $('taskExtractHint').parentElement.hidden = skip;
    $('taskAi').closest('.tc-option').hidden = skip;
    $('taskFloor').closest('.field').hidden = skip;
    for (const id of ['taskFloor','taskCeiling','taskSalary','taskMonths','taskActivity']) $(id).disabled = skip;
    $('taskDays').disabled = skip || $('taskActivity').value !== 'custom';
    for (const button of $('taskPresets').querySelectorAll('[data-preset]')) {
      button.setAttribute('aria-pressed',String(button.dataset.preset === preset));
      button.disabled = skip || extracting || (!available && button.dataset.preset !== 'off');
      if (button.dataset.preset === 'off') button.textContent = config.searchSources.includes('ai') ? '本地筛选' : '不用 AI';
    }
    const notice = taskNotice(config,pending);
    $('taskAiStatus').textContent = notice.title;
    $('taskAiStatus').parentElement.dataset.remote = String(notice.billable);
    $('taskPresetHint').textContent = notice.text;
    $('taskKeywordSource').options[1].disabled = !available && !extracted;
    $('taskKeywordSource').disabled = skip || extracting;
    $('taskSourceField').classList.toggle('tc-full',ai);
    $('taskDirectionField').hidden = skip || ai;
    $('taskDirections').disabled = skip || ai;
    $('taskDirections').placeholder = source()==='manual' ? '留空使用搜索关键词' : '例如外卖员，配送骑手';
    $('taskExtract').hidden = !pending && !changedSearch();
    $('taskExtract').disabled = !available || !terms().length || !!searchPlan().error || !!extracting || hasPendingTerm();
    $('taskExtract').textContent = extracting === 'extract' ? '正在提取…' : pending ? '只提取筛选词' : '重新提取筛选词';
    let hint = ai ? pending ? '默认保留原词，AI 补充简短别称。仅发送搜索词，可能产生费用。不会发送简历或 JD。' :
      (extracted.draft.reused ? '已载入上次保存的筛选词。' : '默认保留原词，可删除任意词。') + '增删筛选词不会再次调用 AI。' :
      source() === 'manual' ? '不提取。岗位方向留空时，按完整搜索关键词匹配。' :
      manualDirections ? '已保留手动填写的岗位方向。增删搜索词后请核对方向。' :
      '程序会从搜索词里拆出岗位方向和招聘类型。修改岗位方向不会改变搜索词。';
    if (changedSearch()) hint = '搜索词已变，仍沿用下方筛选词。可直接增删，重新提取会调用 AI 并覆盖现有筛选词。';
    if (source() === 'local' && terms().length && !config.prefs.directions.length)
      hint = '请补充具体岗位方向，例如外卖员、配送骑手。';
    if (manualTypes && suggestedTypes.length && keywords(suggestedTypes) !== keywords(types))
      hint += ' 已保留手选类型，提取建议为「' + keywords(suggestedTypes) + '」。';
    $('taskExtractHint').textContent = hint;
    $('taskExtractHint').parentElement.dataset.remote = String(pending);
    renderDirections(config);
  }
  function typeButtons() {
    $('taskTypes').innerHTML = ['不限', ...state.types].map((t,i) =>
      '<button type="button" aria-pressed="' + (i ? types.includes(t) : !types.length) +
      '" data-type="' + esc(i ? t : '') + '">' + esc(t) + '</button>').join('');
  }
  function fill(config) {
    revision++;
    extracted = null;
    searchFeedback = '';
    manualDirections = false;
    clearTermInput();
    suggestedTypes = [];
    const p = config.prefs;
    types = [...(p.jobTypes || [])];
    set('taskTypeMode',p.jobTypeMode ?? DEFAULT_TYPE_MODE);
    manualTypes = types.length > 0 || !!config.keywordSource;
    typeButtons();
    set('taskName',config.name);
    set('taskCities',keywords(p.cities));
    const terms = p.keywords?.length ? p.keywords : p.directions || [];
    search = config.name ? createSearchDraft(terms,config.searchSources) : createSearchDraft();
    set('taskKeywords',config.name ? '' : keywords(terms));
    set('taskSalary',p.salary?.mode || 'floor');
    set('taskFloor',p.salary?.floor == null ? '' : p.salary.floor/1000);
    set('taskCeiling',p.salary?.ceiling == null ? '' : p.salary.ceiling/1000);
    set('taskMonths',p.maxRequiredMonths);
    activity.fill(p);
    set('taskMode',config.mode || 'platform');
    lastLocalGreeting = config.mode === 'ai' ? 'template' : $('taskMode').value;
    set('taskPages',config.pages);
    set('taskLimit',config.limit);
    speed.reset();
    excluded.fill(p);
    set('taskKeywordSource',initialKeywordSource(config,data.defaults.modelAvailable));
    manualDirections = source() === 'local' && !!config.name &&
      keywords(p.directions) !== keywords(programKeywords(terms).directions);
    if (config.keywordSource === 'ai') rememberDirections(terms,{ directions:p.directions, jobTypes:types },true);
    if (source() === 'local' && !config.keywordSource) syncKeywords();
    else set('taskDirections',keywords(p.directions));
    $('taskAi').checked = !!config.ai;
    $('taskImage').checked = false;
    initialized = true;
    summary();
  }
  function read() {
    const cities = split($('taskCities').value), {keywords:terms,searchSources} = searchPlan();
    const auto = [cities[0],terms[0]].filter(Boolean).join(' · ');
    $('taskName').placeholder = auto ? auto + ' 海投' : '根据城市和关键词自动命名';
    const p = effectivePrefs({cities, keywords:terms, jobTypeMode:$('taskTypeMode').value});
    const skip = unfiltered(p);
    if (!skip) {
      Object.assign(p, {jobTypes:types, maxRequiredMonths:number('taskMonths'), ...activity.read(), ...excluded.read(),
        salary:{ mode:$('taskSalary').value, floor:number('taskFloor',1000), ceiling:number('taskCeiling',1000) } });
      p.directions = currentDraft()?.directions ?? split($('taskDirections').value);
      if (!p.directions.length && source() === 'manual') p.directions = terms;
    }
    return { name:$('taskName').value.trim() || (auto + ' 海投').slice(0,60), prefs:p, mode:$('taskMode').value, speed:speed.value,
      searchSources, keywordSource:skip ? 'manual' : source(), limit:number('taskLimit'), pages:number('taskPages'), ai:!skip && $('taskAi').checked };
  }
  function fromPreferences() {
    const { mode, provider, modelAvailable } = data.defaults;
    // Import the draft, including temporarily inactive fields. read() strips
    // them only for the actual preview so switching back restores the values.
    fill({ prefs:prefs(true), mode:mode === 'ai' && (provider !== 'api' || !modelAvailable) ? 'platform' : mode });
  }
  function scope(config, withPicture = !!config.imageId) {
    const p = config.prefs;
    const sourceLabel = editing && config.keywordSource === 'ai' ?
      currentDraft()?.label || '待 AI 提取' : sources[config.keywordSource] || '手动填写';
    const groups = p.cities.length * p.keywords.length;
    const provenance = (config.searchSources || []).reduce((counts,s) => {
      counts[s] = (counts[s] || 0) + 1;
      return counts;
    },Object.create(null));
    const value = (title, text) => '<div><dt>' + title + '</dt><dd>' + esc(text) + '</dd></div>';
    const salary = p.salary.floor == null && p.salary.ceiling == null ? '不限' :
      (p.salary.floor == null ? '不限' : p.salary.floor / 1000 + 'K') + ' ～ ' +
      (p.salary.ceiling == null ? '不限' : p.salary.ceiling / 1000 + 'K') + (p.salary.mode === 'floor' ? ' · 按起薪' : ' · 有交集');
    return '<div class="tc-total"><strong>' + groups + '</strong> 组搜索<span>' + p.cities.length +
      ' 个城市 × ' + p.keywords.length + ' 个关键词</span></div>' +
      '<dl class="tc-list">' +
      value(unfiltered(p) ? '搜索城市' : '工作城市', keywords(p.cities) || '待填写') + value('搜索关键词',keywords(p.keywords) || '待填写') +
      (provenance.ai || provenance.manual ? value('搜索词来源',Object.entries(provenance).map(([s,n]) => termSources[s] + ' ' + n).join(' · ')) : '') +
      (unfiltered(p) ? value('筛选模式','不筛选 · 搜到什么投什么') : value('筛选词提取',sourceLabel) +
      value('岗位方向',keywords(p.directions) || (config.keywordSource === 'ai' && needsExtraction() ? '待提取' : '待填写')) +
      value('招聘类型',typeSummary(p)) + value('薪资范围',salary)) +
      value('每组页数',config.pages ? config.pages + ' 页' : '自动翻到末页') +
      value('投递数量',config.limit ? '确认沟通 ' + config.limit + (config.onePerCompany ? ' 家' : ' 个') : '不限') +
      value('投递速度',speedSummary(config.speed)) +
      value('去重规则',config.onePerCompany ? '旧任务每家公司限投 1 岗，复用条件新建可取消限制' :
        '同公司不同 HR 可分别投递，同一岗位或同一位 HR 不重复联系') +
      value('招呼语',modes[config.mode]) + value('岗位判断',unfiltered(p) ? '仅核实身份和去重' : config.ai ? 'AI + 本地条件' :
        typeMode(p) === 'smart' ? '本地规则 + AI 补判' : '本地规则') +
      value('图片简历',withPicture ? '招呼确认后发一张' : '不发送') +
      (p.maxRequiredMonths != null ? value('经验上限',p.maxRequiredMonths + ' 个月') : '') +
      (p.activeStatus || p.activeDays ? value('招聘者',activityLabel(p)) : '') +
      exclusions.map(([key,,title]) => p[key]?.length ? value('排除 · ' + title,keywords(p[key])) : '').join('') + '</dl>';
  }
  function summary() {
    if (!data) return;
    const config = editing ? read() : data.task?.config;
    if (!config) return;
    $('taskSummaryTitle').textContent = editing ? '执行计划' : '本次设置';
    setHtml('taskSummary',scope(config,editing ? $('taskImage').checked : !!config.imageId) +
      '<div class="tc-footnote">' + icon('shield',17) +
      '<span>后台逐岗处理并自动翻页。普通次数提醒自动确认，达到目标或平台上限即停止。</span></div>');
    if (!editing) return;
    const enabled = ['taskMonths','taskActivity'].filter(id => $(id).value.trim()).length +
      Number($('taskSalary').value === 'overlap');
    $('taskExtraCount').textContent = enabled ? '已启用 ' + enabled + ' 项' : '';
    const defaults = data.defaults;
    keywordState(config,defaults.modelAvailable);
    $('taskAi').disabled = unfiltered(config.prefs) || (!defaults.modelAvailable && !config.ai);
    $('taskAiHint').textContent = !defaults.modelAvailable ?
      '默认用本地规则筛选。启用 AI 请先打开「AI 配置」设置模型。' :
      config.ai ? '将岗位方向与 JD 片段发送给所选模型，仅判断方向和招聘类型。' : '默认使用本地规则。开启后仅判断方向和招聘类型，不按学历或年限打分。';
    const options = $('taskMode').options;
    options[2].disabled = !defaults.hasSequence;
    options[2].textContent = defaults.hasSequence ? '组合发送' : '组合发送 · 先保存组合模板';
    $('taskSequence').hidden = config.mode !== 'sequence';
    if (config.mode === 'sequence') {
      const text = sequenceReminder(defaults.sequenceInterval);
      if ($('taskSequenceHint').textContent !== text) $('taskSequenceHint').textContent = text;
    }
    options[3].disabled = !defaults.modelAvailable;
    const following = data.followup?.state === 'running';
    const missingModel = !defaults.modelAvailable && (config.ai || config.mode === 'ai' || typeMode(config.prefs) === 'smart');
    const searchError = searchPlan().error || (!config.prefs.keywords.length ? '请至少填写一个搜索词' : '');
    $('taskPreview').disabled = following || !!data.activeId || !!defaults.settingsError || busy || extracting || !!searchError ||
      missingModel || needsExtraction() || hasPendingTerm() || !config.prefs.directions.length;
    $('taskPreview').title = defaults.settingsError || searchError || (following ? '请先暂停 HR 跟进' : data.activeId ? '请先暂停或结束当前任务' :
      extracting ? '正在处理关键词，请稍候' : missingModel ? '请先在「AI 配置」中设置模型' : needsExtraction() ? '请先点「AI 扩展搜索词和筛选词」或「只提取筛选词」' :
      hasPendingTerm() ? '请先添加或清空输入中的筛选词' : !config.prefs.directions.length ? '请先填写搜索关键词和岗位方向' : '');
    const hint = $('taskPreview').title || '核对任务后才能发起真实沟通';
    if ($('taskPreviewHint').textContent !== hint) $('taskPreviewHint').textContent = hint;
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
      if (task.state === 'paused' && !data.activeId) controls += action('resume',task.speed === 'fast' ? '继续极速投递' : '继续投递','play','primary');
      if (['running','pausing'].includes(task.state) || (task.state === 'paused' && !data.activeId)) {
        controls += action('stop','停止','stop');
      }
      if (!active(task) && !data.activeId) controls += action('copy','复用条件','copy');
    }
    setHtml('taskControls',controls);
    const c = task.counts;
    setHtml('taskStats',[['已搜索',c.scanned],[task.config.onePerCompany ? '已沟通公司' : '已沟通',c.sent],['已筛除',c.filtered],['去重跳过',c.duplicates],['待核实',c.pending]]
      .map(([key,v]) => '<div><span>' + key + '</span><strong>' + v + '</strong></div>').join(''));
    const delay = Math.ceil(task.delayMs / 1000);
    const text = task.reason || (task.state === 'pausing' ? '正在暂停，等待当前操作结束' :
      task.state === 'stopping' ? '正在停止，不会开始下一岗' : (delay ? delay + ' 秒后' : '正在') +
      task.phase + (task.current ? ' · ' + task.current : ''));
    const progress = taskProgress(task);
    const typeStats = [['命中「不投哪些」',c.excluded],['类型不符筛除',c.typeConflict],['未标明筛除',c.typeUnknown],
      ['未标明保留',c.typeKept],['AI 补判',c.typeChecks]].filter(([,v]) => v).map(([k,v]) => k + ' ' + v).join(' · ');
    setHtml('taskProgress','<div class="tc-row"><strong>' + esc(task.city + ' · ' + task.query) + ' · 第 ' + task.page +
      ' 页</strong><span>' + esc(progress.text) + '</span></div>' +
      '<progress aria-label="' + esc(progress.text) + '" max="' + progress.max + '" value="' + progress.value + '"></progress>' +
      '<div class="tc-row tc-current"><span role="status">' + esc(text) + '</span><small>已查 ' + c.pages +
      ' 页 · ' + esc(progress.detail) + '</small></div>' +
      '<div class="tc-current">' + speedLabel(task.speed) + (task.timing ? ' · ' + timingLabel(task.timing) : '') + '</div>' +
      (typeStats ? '<div class="tc-current">' + esc(typeStats) + '</div>' : '') +
      (exceptionSummary(task) ? '<div class="tc-current">' + esc(exceptionSummary(task)) + '</div>' : '') +
      (c.pictures ? '<div class="tc-current">图片简历 · 已发 ' + esc(c.pictures.sent) + ' · 跳过 ' +
        esc(c.pictures.skipped) + ' · 待核实 ' + esc(c.pictures.pending) + ' · 失败 ' + esc(c.pictures.failed) +
        (c.pictures.notStarted ? ' · 未启动 ' + esc(c.pictures.notStarted) : '') + '</div>' : ''));
    setHtml('taskLog',task.log.map(e => '<div class="tc-log-item" data-kind="' + esc(e.kind) + '"><time>' +
      clock(e.at) + '</time><div>' + esc(e.title) + (e.note ? '<small>' + esc(e.note) + '</small>' : '') + '</div></div>').join(''));
  }
  let drawnHistory, drawnSelection, drawnActive;
  function historyButton(t) {
    return '<button data-id="' + esc(t.id) + '" aria-pressed="' +
      (!editing && t.id === data.task?.id) + '"><span class="tc-row"><b>' + esc(t.name) +
      '</b><span class="tc-badge" data-status="' + esc(t.state) + '">' + titles[t.state] +
      '</span></span><small>' + fmt(t.created) + (t.speed === 'fast' ? ' · 极速' : '') + ' · 已沟通 ' + t.counts.sent + (t.onePerCompany ? ' 家' : ' 个') + '</small></button>';
  }
  function draw() {
    if (!viewing || !data) return;
    const follow = data.followup;
    $('followTaskSummary').textContent = follow?.state === 'damaged' ? follow.reason : follow ? titles[follow.state] + ' · 成功 ' + follow.sent +
      ' / ' + follow.total + ' 位 · 剩余 ' + follow.remaining + ' 位' : '从历史会话创建后台跟进任务';
    if (!initialized) fromPreferences();
    if (!data.task) editing = true;
    $('taskForm').hidden = !editing;
    $('taskMonitor').hidden = editing;
    $('taskActions').hidden = editing;
    $('taskNew').disabled = !!data.activeId;
    if (!editing) monitor(data.task);
    summary();
    const highlight = !editing && data.task?.id;
    const current = data.activeItem || data.items.find(t=>t.id===data.activeId);
    const currentHtml = current && historyButton(current);
    if (!data.historyRevision || drawnHistory!==data.historyRevision || drawnSelection!==highlight) {
      drawnHistory=data.historyRevision;
      drawnSelection=highlight;
      $('taskHistory').innerHTML = data.items.map(historyButton).join('') ||
        '<div class="tc-empty">' + icon('history',22) + '<p>还没有任务记录</p><small>启动后可在这里查看进度、复用条件</small></div>';
    } else if (current && currentHtml!==drawnActive) {
      const button=$('taskHistory').querySelector('[data-id="'+CSS.escape(current.id)+'"]');
      if (button) button.outerHTML=currentHtml;
    }
    drawnActive=currentHtml;
    alertUser(data.damaged ? '有 ' + data.damaged + ' 份任务记录无法读取，请到「使用说明 → 排查日志」检查本机存储状态。' : null,'task-files');
    alertUser(data.defaults.settingsError,'task-settings');
    outcome('task','自动海投',editing ? null : data.task,true);
  }
  async function refresh() {
    clearTimeout(timer);
    const stamp = ++generation;
    let poll = true;
    try {
      const next = await call('list',{id:selected,historyRevision:data?.historyRevision,detailRevision:data?.detailRevision});
      if (stamp !== generation) return;
      alertUser(null,'task-sync');
      const previous = data?.activeId;
      if (!next.items) next.items=data.items;
      if (next.activeItem) next.items=next.items.map(item=>item.id===next.activeId ? next.activeItem : item);
      if (!Object.hasOwn(next,'task')) next.task={...data.task,delayMs:next.delayMs};
      data = next;
      $('taskActive').hidden = !data.activeId;
      $('followActive').hidden = data.followup?.state !== 'running';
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
      } else if (previous && !next.activeId) {
        const ended = next.items.find(item=>item.id === previous);
        if (ended) outcome('task','自动海投',ended,false,'tasks');
      }
    } catch (err) {
      if (stamp !== generation) return;
      poll = transientError(err);
      if (!poll) err.message += '。已停止刷新进度，请在任务中心手动刷新。';
      onError(err,'task-sync');
    } finally {
      if (poll && stamp === generation && (viewing || data?.activeId)) {
        timer = setTimeout(() => refresh().catch(onError), document.hidden ? 30000 : data?.activeId && viewing ? 1000 : 5000);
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
  function confirmDialog(title, html, label, action, scope) {
    modal(title,html,'<button class="btn" id="taskCancel">取消</button><button class="btn primary" id="taskConfirm">' +
      esc(label) + '</button>');
    click('taskCancel',closeDialog);
    click('taskConfirm',() => operation(action));
    if (scope) wirePlatformAction($('dialogBody'), { api, scope:{source:'tasks',...scope},
      controls:[$('taskConfirm')], onError, clearError:clearDialog });
  }
  function review(config,image,modelLabel = data.defaults.modelLabel) {
    const smart = typeMode(config.prefs) === 'smart';
    const remote = config.ai || config.mode === 'ai' || smart;
    const uses = [config.ai && '逐岗判断会发送岗位方向、标题、经验和 JD 片段。',
      smart && !config.ai && '仅类型不明时发送标题、经验和 JD 片段给 AI 补判，仍无法确认则跳过。',
      config.mode === 'ai' && '生成招呼语会发送简历、岗位标题和 JD 片段，生成失败时使用备用模板。'].filter(Boolean);
    return '<h3>' + esc(config.name) + '</h3>' +
      (config.speed === 'fast' ? '<div class="notice warn">' + speedWarning + '</div>' : '') + scope(config) +
      (!smart || config.ai ? '<div class="notice' + (unfiltered(config.prefs) ? ' warn' : '') + '">' + esc(typeModeHint(config.prefs,config.ai)) + '</div>' : '') +
      (config.mode !== 'platform' ? '<p>自定义招呼须关闭 BOSS 自动招呼，发送前会再次核对。</p>' + platformAction() : '') +
      (remote ? '<div class="notice warn">投递时将调用 ' + esc(modelLabel) + '，可能产生费用。' + uses.join('') + '</div>' :
        '<div class="notice">投递过程中不会调用 AI。' + (config.keywordSource === 'ai' ? '按上方确认的方向和类型在本地筛选。' : '') + '</div>') +
      imageReview(image,'每位新联系且确认招呼的招聘者将收到一张图片，请核对隐私信息。') +
      '<div class="notice warn"><strong>将逐岗联系真实招聘者' + (image ? '并尝试发送图片。' : '，不发图片。') +
      '</strong>关闭管理台页面后，本机服务仍会继续执行。可在任务中心暂停或停止。已发出的消息无法撤回。</div>';
  }
  async function submit() {
    if ($('taskPreview').disabled || busy || extracting || needsExtraction() || hasPendingTerm() || !read().prefs.directions.length || data?.activeId ||
        data?.followup?.state === 'running') return;
    alertUser();
    busy = true;
    $('taskPreview').disabled = true;
    const stamp = ++generation;
    clearTimeout(timer);
    try {
      const input = read();
      const image = await chosenImage(api,$('taskImage').checked);
      const preview = await call('preview',{...input,imageId:image?.id});
      if (!viewing || stamp !== generation) return;
      checkPreviewSpeed(speed.value,preview.config.speed);
      const copy = preview.templates.length ? '<h3>' + (preview.mode === 'sequence' ?
        '组合发送 · ' + sequenceGap(preview.interval) : preview.mode === 'ai' ? '备用模板' : '模板库 · 每岗随机选一条') +
        '</h3><ol class="tc-templates">' + preview.templates.map(s=>'<li>' + esc(s) + '</li>').join('') + '</ol>' : '';
      confirmDialog('确认海投范围',exceptionPreview(preview.policy) + review(preview.config,image,preview.modelLabel) + copy,
        preview.config.speed === 'fast' ? '确认极速投递' : '确认启动海投',
        () => call('start',{token:preview.token,confirm:true,imageId:image?.id,speed:preview.config.speed}), {token:preview.token});
    } finally {
      busy = false;
      summary();
      if (viewing && stamp === generation) timer = setTimeout(() => refresh().catch(onError),5000);
    }
  }
  $('taskForm').addEventListener('invalid',e=>{
    e.preventDefault();
    if (e.target !== $('taskForm').querySelector(':invalid')) return;
    const field = e.target.id;
    const message = {taskCities:'请填写工作城市，也可填「全国」。', taskKeywords:'请填写搜索关键词。',
      taskFloor:'最低月薪应为非负数，最多一位小数。',taskCeiling:'最高月薪应为非负数，最多一位小数。',
      taskLimit:'投递数量应为正整数，留空表示不限。',taskPages:'每组页数应为正整数，留空自动翻到末页。',
      taskMonths:'经验上限应为非负整数月。',taskDays:'招聘者活跃天数应为正整数。'}[field] || e.target.validationMessage;
    onError(Object.assign(new Error(message),{field,route:'tasks/preview'}));
  },true);
  $('taskForm').addEventListener('submit', e => {
    e.preventDefault();
    submit().catch(onError);
  });
  listen($('taskForm'),'input',e => {
    if (e.target.id === 'taskTypeMode') return;
    if (e.target.id === 'taskKeywords') { searchFeedback = ''; syncKeywords(true); }
    if (e.target.id === 'taskKeywordSource') syncKeywords();
    if (e.target.id === 'taskDirections') manualDirections = true;
    if (e.target.id === 'taskMode' && e.target.value !== 'ai') lastLocalGreeting = e.target.value;
    if (e.target.id === 'taskDirectionInput') {
      termFeedback = '';
      if (extracting === 'extract') revision++;
    }
    summary();
    if (['taskKeywordSource','taskMode','taskAi'].includes(e.target.id)) notifyMode(e.target.id);
    if (e.target.id === 'taskImage') toast(e.target.checked ? '本次会追加图片简历，启动前请核对图片。' : '本次不发送图片简历');
  });
  listen($('taskTypeMode'),'change',() => { revision++; summary(); notifyMode('taskTypeMode'); });
  click('taskExpand',expandOnce);
  click('taskSearchAdd',addSearch);
  $('taskKeywords').addEventListener('keydown',e => {
    if (e.isComposing || e.keyCode === 229 || !['Enter',',','，','、',';','；'].includes(e.key)) return;
    e.preventDefault();
    if (searchInput().length) addSearch();
  });
  function editSearch(change) {
    change();
    searchFeedback = '';
    syncKeywords(true);
    summary();
    $('taskKeywords').focus();
  }
  click('taskSearchTags',e => {
    const button = e.target.closest('[data-remove-query]');
    if (button) editSearch(() => search.remove(Number(button.dataset.removeQuery)));
  });
  click('taskSearchClearAI',() => editSearch(() => search.clearAI()));
  click('taskExtract',extractOnce);
  click('taskDirectionAdd',addTerms);
  $('taskDirectionInput').addEventListener('keydown',e => {
    if (e.isComposing || e.keyCode === 229 || !['Enter',',','，','、',';','；'].includes(e.key)) return;
    e.preventDefault();
    addTerms();
  });
  click('taskDirectionTags',e => {
    const button = e.target.closest('[data-remove-term]');
    if (!button) return;
    const index = Number(button.dataset.removeTerm);
    editDirections(draft => draft.remove(index));
    const buttons = $('taskDirectionTags').querySelectorAll('button');
    (buttons[index] || buttons[index-1] || $('taskDirectionInput')).focus();
  });
  click('taskDirectionMissing',e => {
    const button = e.target.closest('[data-add-original]');
    if (!button) return;
    editDirections(draft => draft.add([draft.missing[Number(button.dataset.addOriginal)]]));
    $('taskDirectionInput').focus();
  });
  click('taskDirectionReset',() => {
    clearTermInput();
    editDirections(draft => draft.restore());
    $('taskDirectionInput').focus();
  });
  click('taskPresets',e => {
    const button = e.target.closest('[data-preset]');
    if (button && !button.disabled) choosePreset(button.dataset.preset);
  });
  click('taskTypes',e => {
    const type = e.target.closest('[data-type]')?.dataset.type;
    if (type === undefined) return;
    revision++;
    manualTypes = true;
    types = !type ? [] : types.includes(type) ? types.filter(t=>t!==type) : [...types,type];
    typeButtons(); summary();
    if ($('taskTypeMode').value === 'smart') notifyMode('taskTypeMode');
  });
  click('taskImport',() => { fromPreferences(); toast('已带入岗位筛选条件'); });
  click('taskNew',() => {
    editing = true; selected = ''; fromPreferences(); draw(); alertUser(); $('taskName').focus();
  });
  listen(document,'visibilitychange',()=>{
    if (!viewing && !data?.activeId) return;
    clearTimeout(timer);
    if (!document.hidden) return refresh();
    timer=setTimeout(()=>refresh().catch(onError),30000);
  });
  click('tasksRefresh',()=>{alertUser(null,'task-sync');return refresh();});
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
    const run = () => call('control',{ id,action,confirm:true,imageId:config.imageId,speed:config.speed });
    if (action === 'resume') {
      const image = await chosenImage(api,!!config.imageId,config.imageId);
      if (viewing && !editing && data.task?.id === id) confirmDialog('确认继续投递',review(config,image),
        config.speed === 'fast' ? '继续极速投递' : '继续投递',run,{id});
    }
    else if (action === 'stop') confirmDialog('停止海投任务','<p>剩余岗位将不再投递，已发出的消息无法撤回。停止后可以复用条件新建任务。</p>','确认停止',run);
    else await operation(run);
  });
  return {
    async open(id) {
      viewing = true;
      if (id) { selected = id; editing = false; }
      await refresh();
    },
    leave() {
      viewing = false;
      revision++;
      ++generation;
      clearTimeout(timer);
      if (data?.activeId) timer = setTimeout(() => refresh().catch(onError),2000);
    },
    refresh,
  };
}
