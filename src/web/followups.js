import { icon } from './icons.js';
import { followupNotice } from './mode-notices.js';
import { chosenImage, imageReview } from './resume-image.js';
import { transientError } from './feedback.js';
import { exceptionPreview, exceptionSummary } from './task-exceptions.js';
import { matchesRound, planFor, roundGroup, roundGroups } from '../core/followup-plan.mjs';

const $ = id => document.getElementById(id);
const formatTime = t => new Date(t).toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false });
const keyName = 'boss-agent.followup-run';
const modes = { fixed:'固定模板', random:'随机模板', sequence:'组合发送', ai:'AI 定制' };
const origins = { me:'我先发', hr:'HR 先发', unknown:'发起人不明' };
const originLabel = who => who === 'me' ? '仅我先发' : who === 'hr' ? '仅 HR 先发' : '发起人不限';
function duration(seconds) {
  const h = Math.floor(seconds/3600), m = Math.floor(seconds%3600/60), s = seconds%60;
  return [h && h + ' 小时',m && m + ' 分钟',s && s + ' 秒'].filter(Boolean).join(' ') || '0 秒';
}
function originTag(who) {
  if (!who) return '';
  const kind = who === 'me' || who === 'hr' ? who : 'unknown';
  return '<span class="fu-origin-tag ' + kind + '">' + origins[kind] + '</span>';
}
const outcomes = { waiting:'待发送', sending:'正在核对', sent:'发送成功', skipped:'已跳过', pending:'待核实', failed:'失败' };
const roundNames = { all:'全部', '1':'第一轮', '2':'第二轮', '3':'第三轮', '4+':'第四轮及以上', review:'待核实' };
const roundHints = {
  all:'轮次指下一次跟进。首次招呼不计入，多条文字和图片全部确认后合计一轮。',
  '1':'第一轮仅显示本机没有跟进记录的 HR。首次打招呼不计入跟进。',
  '2':'第二轮仅显示已完整跟进 1 次的 HR。请使用与上次不同的文案。',
  '3':'第三轮仅显示已完整跟进 2 次的 HR。请使用与以往不同的文案。',
  '4+':'显示已完整跟进至少 3 次的 HR，每位的实际轮次见名单。',
  review:'上轮部分发送、回执待核实或旧记录不完整的会话仅供核对，不能批量发送。',
};
export function roundLabel(item) {
  return {pending:'回执待核实',partial:'部分发送',unknown:'轮次未知'}[item.roundState] ||
    (item.nextRound ? roundNames[item.nextRound] || '第 ' + item.nextRound + ' 轮' : '轮次未知');
}

export function suggestedPlan(round, settings) {
  const later = {
    '2':[48,'您好，请问这个岗位目前还有面试机会吗？如果需要补充材料，我可以再提供。'],
    '3':[72,'您好，想再确认一下{岗位}的招聘进度，方便时烦请告知，谢谢。'],
    '4+':[96,'您好，想请问{岗位}的招聘是否已经结束？谢谢您的时间。'],
  }[round];
  return later ? {mode:'fixed',waitHours:later[0],templates:[later[1]]} :
    {mode:settings.mode,waitHours:settings.waitHours,templates:[...settings.templates]};
}

export function messageEstimate(settings, rows, image) {
  let total = 0, ai = false;
  for (const item of rows) {
    const plan = planFor(settings,item);
    if (image) total++;
    if (image === 'only') continue;
    total += plan.mode === 'sequence' ? plan.templates.length : 1;
    if (plan.mode === 'ai') ai = true;
  }
  return { total, ai };
}

// Input is already ordered and filtered for eligibility. Keys are issued by
// the server so list selection and the final preview use the same company rule.
export function pickContacts(rows, { onePerCompany = false, preferred, limit = Infinity } = {}) {
  if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) return [];
  if (!onePerCompany) return rows.slice(0,limit);
  const byCompany = new Map();
  for (const item of rows) {
    if (!item.companyKey) continue;
    if (!byCompany.has(item.companyKey) || preferred?.has(item.key)) byCompany.set(item.companyKey,item);
  }
  return [...byCompany.values()].slice(0,limit);
}

export function createFollowupPanel({ api, toast, alertUser, listen, click, modal, closeDialog, esc, onError, navigate, outcome }) {
  const call = (name, data) => api('followups/' + name, data);
  let config, settings, list = [], filter = 'all', syncedAt = 0, focus = 0;
  let historyChecked = false, initiatorChecked = false, checkingInitiator = false;
  let job, timer, busy = false, controlling = false, visible = false, all = false, scanId, pages = 0, duplicates = 0;
  let generation = 0;
  let blocked, availabilityTimer, availabilityRevision = 0;
  function stopChecking() {
    clearTimeout(availabilityTimer);
    availabilityRevision++;
  }
  function showBlock(value) {
    blocked = value;
    $('followBlocked').hidden = !blocked || !!job;
    $('followBlockedReason').textContent = blocked?.reason || '';
    $('followBlockedLink').hidden = !blocked?.view;
    $('followBlockedLink').textContent = blocked?.view === 'tasks' ? '查看任务中心 →' : '查看一键海投 →';
    buttons();
  }
  // Only read availability. Never start a sync or a send on a timer.
  function checkAvailability() {
    stopChecking();
    if (!visible || job || !config) return;
    const stamp = availabilityRevision;
    availabilityTimer = setTimeout(async()=>{
      if (stamp !== availabilityRevision) return;
      try {
        const result = await call('availability');
        if (stamp !== availabilityRevision) return;
        alertUser(null,'follow-availability');
        if (result.syncBlock?.reason !== blocked?.reason) showBlock(result.syncBlock);
      } catch (err) {
        if (stamp !== availabilityRevision) return;
        onError(err,'follow-availability');
        if (!transientError(err)) return;
      }
      if (stamp === availabilityRevision) checkAvailability();
    },blocked ? 3000 : 10000);
  }
  const chosen = new Set();
  const disabledPlans = new Map();
  const selected = () => list.filter(e => chosen.has(e.key));
  function replaceSelection(rows) {
    chosen.clear();
    for (const e of rows) chosen.add(e.key);
  }
  const neverReplied = e => e.direction === 'outgoing' && e.replyHistory === 'never';
  const matchesOrigin = e => settings.initiator === 'any' || (initiatorChecked && e.initiator === settings.initiator);
  const onlyImage = () => $('followImage').value === 'only';
  const editing = () => settings.roundPlans?.[settings.round] || settings;
  const estimate = () => messageEstimate(settings,selected(),$('followImage').value);
  function invalidPlan() {
    for (const [key,plan] of Object.entries({all:settings,...settings.roundPlans})) {
      const name = key === 'all' ? '通用方案' : roundNames[key] + '独立方案';
      if (!Number.isInteger(plan.waitHours) || plan.waitHours < 0 || plan.waitHours > 720) return name + '的等待时间应为 0～720 小时。';
      if (!onlyImage() && (plan.templates.some(t => !t.trim()) || (plan.mode === 'sequence' && plan.templates.length < 2)))
        return '请补全' + name + '的文案，组合发送至少需要两条。';
    }
    return '';
  }
  const valid = () => !invalidPlan() && ['followHours','followInterval'].every(id => $(id).value && $(id).checkValidity());
  function eligibility(item) {
    if (item.reason) return { group:'manual', label:'需人工', hint:item.reason };
    const {mode,waitHours} = planFor(settings,item);
    if (item.direction === 'incoming') {
      const allowed = $('followReplies').checked && (onlyImage() || mode !== 'ai');
      return { group:'incoming', label:'已回复', hint:allowed ? '' : '请先查看回复，普通回复可手动开启选择' };
    }
    if (!Number.isInteger(waitHours) || waitHours < 0 || waitHours > 720) {
      return { group:'waiting', label:'等待中', hint:'请填写有效时长' };
    }
    const left = item.time + waitHours * 3600000 - Date.now();
    if (left > 0) {
      const duration = left >= 3600000 ? Math.ceil(left / 3600000) + ' 小时' : Math.ceil(left / 60000) + ' 分钟';
      return { group:'waiting', label:'等待中', hint:'还需 ' + duration };
    }
    return { group:'due', label:'可跟进', hint:'' };
  }
  function filtered() {
    const q = $('followSearch').value.trim().toLowerCase();
    const rows = list.filter(e => {
      const { group, hint } = eligibility(e);
      const show = {
        all:true, due:!hint, waiting:e.direction === 'outgoing' && !e.reason, never:neverReplied(e),
        incoming:e.direction === 'incoming', manual:group === 'manual',
      }[filter];
      return show && matchesOrigin(e) &&
        [e.bossName, e.company, e.title, e.bossTitle].join(' ').toLowerCase().includes(q);
    });
    const counts = {all:rows.length};
    for (const e of rows) {
      const group = roundGroup(e);
      counts[group] = (counts[group] || 0) + 1;
    }
    const current = settings.round || 'all';
    for (const button of $('followRounds').querySelectorAll('button')) {
      const key = button.dataset.round;
      button.setAttribute('aria-pressed',String(key === current));
      button.innerHTML = roundNames[key] + (syncedAt ? '<small>' + (counts[key] || 0) + '</small>' : '');
    }
    $('followRoundHint').textContent = roundHints[current];
    return rows.filter(e=>matchesRound(e,current) && !(settings.excludeFollowed && e.followed));
  }
  function buttons() {
    $('followSync').disabled = busy || !!job || !!blocked;
    $('followRecent').disabled = $('followComplete').disabled = busy || !config || !!blocked;
    $('followRecent').setAttribute('aria-pressed',String(!all));
    $('followComplete').setAttribute('aria-pressed',String(all));
    $('followLast').hidden = !!job || !config?.latestRunId || busy;
    $('followCancelScan').hidden = !scanId;
    if (!scanId) $('followScopeHint').textContent = all ?
      (syncedAt ? '共 ' + pages + ' 页 · ' + list.length + ' 位' + (duplicates ? ' · 已去重 ' + duplicates + ' 位' : '') : '自动读取所有可访问的会话') :
      '选择全部会话可自动翻页';
    for (const b of $('followFilters').children) b.disabled = busy || !config ||
      (!!blocked && b.dataset.fuFilter === 'never' && !historyChecked);
    for (const b of $('followInitiator').querySelectorAll('button')) {
      b.disabled = busy || !config || (!!blocked && !initiatorChecked && b.dataset.initiator !== 'any');
      if (b.dataset.initiator) b.setAttribute('aria-pressed', String(b.dataset.initiator === settings?.initiator));
    }
    $('followCheckInitiator').hidden = initiatorChecked || checkingInitiator || settings?.initiator !== 'any';
    $('followFields').disabled = busy;
    $('followSearch').disabled = busy || !config;
    for (const button of $('followRounds').querySelectorAll('button')) button.disabled = busy || !config;
    $('followOnePerCompany').disabled = busy || !config;
    $('followExcludeFollowed').disabled = busy || !config || (!!settings?.round && settings.round !== '1');
    $('followSave').disabled = busy || onlyImage() || !config || !valid() || JSON.stringify(settings) === JSON.stringify(config.settings);
    const {total,ai} = config ? estimate() : {};
    $('followPreview').disabled = busy || !!blocked || !chosen.size || !config || !valid() || (ai && !config.aiAvailable);
    $('followClear').disabled = busy || !chosen.size;
    $('followChosen').textContent = '已选 ' + chosen.size + ' 位';
    if (!config) return;
    $('followEstimate').textContent = '预计 ' + total + ' 条';
    const warning = invalidPlan() || (ai ? (config.aiAvailable ? '已选名单包含 AI 方案，生成预览时会调用模型。' : '已选名单包含 AI 方案，请先完成 AI 配置。') : '');
    $('followPlanWarning').hidden = !warning;
    $('followPlanWarning').textContent = warning;
    $('followQuota').textContent = '今日回复与跟进尝试 ' + config.quota.used + ' 条';
    $('followPreview').querySelector('span').textContent = busy ? '正在处理…' :
      (onlyImage() ? '预览图片简历' : ai ? 'AI 生成并预览' : '预览跟进消息') + (chosen.size ? ' · ' + chosen.size + ' 位' : '');
  }
  function renderList() {
    if (!config) return;
    const rows = filtered();
    const available = rows.filter(e => !eligibility(e).hint);
    // Never keep a recipient hidden by a new search, filter or wait time.
    replaceSelection(available.filter(e => chosen.has(e.key)));
    const candidates = pickContacts(available,settings);
    const picked = chosen.size;
    const note = $('followOriginHint');
    note.hidden = !checkingInitiator && !initiatorChecked && settings.initiator === 'any';
    if (checkingInitiator) note.textContent = '正在查找每段对话的第一条有效消息…';
    else if (initiatorChecked) {
      const me = list.filter(e => e.initiator === 'me').length, hr = list.filter(e => e.initiator === 'hr').length;
      note.textContent = '全部会话中，我先发 ' + me + ' 位，HR 先发 ' + hr + ' 位，发起人不明 ' + (list.length - me - hr) + ' 位。' +
        (settings.initiator === 'any' ? '' : '已排除发起人不明的会话。');
    } else note.textContent = '发起人尚未核实，请重新同步。';
    $('followTotal').textContent = rows.length + ' 位';
    $('followExcludedCount').textContent = syncedAt ? '本机记录 ' + list.filter(e => e.followed).length + ' 位' : '';
    $('followAll').disabled = busy || !candidates.length;
    $('followAll').checked = !!candidates.length && picked === candidates.length;
    $('followAll').indeterminate = picked > 0 && picked < candidates.length;
    $('followPickCount').disabled = busy;
    $('followPickFirst').disabled = busy || !candidates.length;
    $('followAvailable').textContent = syncedAt ? '可选 ' + candidates.length + ' 位' : '';
    $('followRows').innerHTML = rows.map(e => {
      const { group, label, hint } = eligibility(e);
      const name = e.bossName || '未知招聘者';
      const title = [e.company, e.title || e.bossTitle].filter(Boolean).join(' · ');
      const preview = (e.direction === 'outgoing' ? '我：' : '') + e.lastMsg;
      const pageTag = all && e.sourcePage ? '<span class="fu-page">第 ' + e.sourcePage + ' 页</span>' : '';
      return '<label class="fu-row ' + group + (chosen.has(e.key) ? ' checked' : '') + '" data-page="' + (e.sourcePage || 1) + '" title="' + esc(hint || title) + '">' +
        '<input type="checkbox" data-contact="' + esc(e.key) + '" aria-label="选择' + esc(name + ' ' + title) + '" ' +
        (chosen.has(e.key) ? 'checked ' : '') + (hint || busy ? 'disabled' : '') + '>' +
        '<span class="fu-initial" aria-hidden="true">' + esc([...name][0]) + '</span><span class="fu-contact">' +
        '<span class="fu-name"><strong>' + esc(name) + '<em class="' + (e.nextRound ? '' : 'review') + '" title="' +
        (e.nextRound ? '已完成 ' + e.completedRounds + ' 轮跟进' : esc(e.reason)) + '">' + esc(roundLabel(e)) + '</em>' +
        '</strong><span>' + esc(title) + '</span></span>' +
        '<span class="fu-last" title="' + esc(preview) + '">' + pageTag + originTag(e.initiator) + esc(preview || '暂无消息') + '</span>' +
        (group === 'manual' ? '<small>' + esc(hint) + '</small>' : '') + '</span>' +
        '<span class="fu-info"><span class="fu-status">' + esc(label) + '</span><time title="' +
        esc(e.time ? formatTime(e.time) : '') + '">' +
        esc(group === 'waiting' ? hint : e.time ? formatTime(e.time) : '时间未知') + '</time></span></label>';
    }).join('') || '<div class="fu-empty">' + icon('followups',32) + '<strong>' +
      (!syncedAt ? (busy ? (filter === 'never' || checkingInitiator ? '正在核对聊天历史…' : '正在同步会话…') : '尚未同步会话') :
        list.length ? '没有符合筛选条件的会话' : '暂时没有会话') +
      '</strong><span>' + (!syncedAt ? '登录 BOSS 后同步最近的聊天。' : '可调整筛选条件或重新同步。') + '</span></div>';
    const hints = [];
    if (settings.onePerCompany && available.length) hints.push('按公司显示名去重，可选 ' + candidates.length +
      ' 家。勾选同公司的其他 HR 会替换原选择。');
    if (filter === 'never') {
      hints.push(settings.initiator === 'hr' ? 'HR 先发的会话不属于「从未回复」，可切换到「全部」。' :
        '仅显示 HR 从未回复的会话。职位卡片和平台 PK 提示不算回复。');
      const unknown = list.filter(e => matchesOrigin(e) && e.direction === 'outgoing' && !e.reason && e.replyHistory !== 'replied' && !neverReplied(e));
      if (unknown.length) hints.push(unknown.length + ' 位历史不完整，已排除。');
    } else if (filter === 'waiting') hints.push('最后一条消息由我发出，包含此前回复过的 HR。');
    if (rows.length && !available.length && rows.some(e => eligibility(e).group === 'waiting')) {
      hints.push('尚未达到等待时长，设为 0 小时可取消等待。');
    }
    $('followListHint').textContent = hints.join('') || (all ? '全选将覆盖当前筛选范围内所有页面的可跟进会话。' :
      '显示最近 50 位。要跟进更早的会话，请选「全部会话」。');
    buttons();
  }
  function renderTemplates() {
    const { mode, templates } = editing();
    const ai = mode === 'ai';
    $('followModes').hidden = onlyImage();
    $('followAiLink').hidden = !ai || onlyImage();
    $('followCopy').hidden = ai || onlyImage();
    $('followModeHint').textContent = onlyImage() ? '每人只发一张图片，不生成文字，也不调用 AI。' :
      followupNotice(mode,config.aiAvailable,config.modelLabel) + ($('followImage').value ? ' 最后一条文字确认后，再按间隔发一张图片。' : '');
    $('followAdd').hidden = ai || mode === 'fixed' || templates.length >= 3;
    $('followTemplates').innerHTML = (mode === 'fixed' ? templates.slice(0,1) : templates).map((s, i) =>
      '<div class="fu-template"><textarea rows="3" maxlength="200" aria-label="跟进文案 ' + (i+1) + '" data-copy="' + i +
        '" placeholder="输入跟进文案，不含联系方式和链接">' + esc(s) + '</textarea><div class="fu-tools">' +
        (mode !== 'fixed' ? '<span>第 ' + (i+1) + ' 条</span>' : '') +
        '<span class="fu-length">' + [...s].length + '/200</span>' +
        (mode === 'sequence' ? ['up','down'].map((action, k) => '<button data-move="' + action +
          '" aria-label="第 ' + (i+1) + ' 条' + (k ? '下移' : '上移') + '" ' +
          ((!k && !i || k && i === templates.length-1) ? 'disabled' : '') + '>' + icon(action,16) + '</button>').join('') : '') +
        (mode !== 'fixed' && templates.length > 1 ? '<button data-move="remove" aria-label="删除第 ' + (i+1) + ' 条">' + icon('trash',14) + '</button>' : '') +
        '</div></div>').join('');
    focus = 0;
  }
  function renderForm() {
    const current = settings.round;
    const specific = roundGroups.includes(current);
    const custom = editing() !== settings;
    $('followPlanTitle').textContent = custom ? roundNames[current] + '跟进方案' : '通用跟进方案';
    $('followRoundToggle').hidden = !specific;
    $('followRoundCustom').checked = custom;
    $('followRoundCustomLabel').textContent = specific ? '为' + roundNames[current] + '单独设置' : '';
    const overrides = roundGroups.filter(k=>settings.roundPlans?.[k]).map(k=>roundNames[k]);
    $('followPlanHint').textContent = custom ? '仅调整本轮的等待时间、发送方式和文案。取消勾选后恢复通用方案。' :
      specific ? '当前使用通用方案。直接编辑会影响所有未单独设置的轮次。' :
      overrides.length ? overrides.join('、') + '使用独立方案，其余轮次沿用下方设置。' :
      '所有轮次共用下方设置。选择左侧具体轮次，可单独设置等待时间和文案。';
    $('followExcludeFollowed').checked = !!settings.excludeFollowed;
    $('followOnePerCompany').checked = !!settings.onePerCompany;
    $('followHours').value = editing().waitHours;
    $('followInterval').value = settings.intervalSeconds;
    for (const input of $('followModes').querySelectorAll('input')) input.checked = editing().mode === input.value;
    renderTemplates();
    renderList();
  }
  async function scanAll(options, existingId) {
    scanId = existingId || (await call('scan',options)).id;
    $('followCancelScan').disabled = false;
    buttons();
    for (;;) {
      const result = await call('scan-status',{id:scanId});
      if (result.state === 'done') return result.data;
      if (result.state === 'cancelled') return null;
      if (result.state !== 'reading') throw Object.assign(new Error(result.reason || '未能完整同步会话'),
        {trace:result.trace,route:'followups/scan'});
      $('followScopeHint').textContent = result.waitingForPage ? '等待 BOSS 页面加载 · ' + result.waitSeconds + ' 秒' :
        '第 ' + result.page + ' 页 · 已读取 ' + result.count + ' 位';
      await new Promise(resolve => setTimeout(resolve,800));
    }
  }
  async function sync({ checkInitiator = initiatorChecked || settings?.initiator !== 'any', existingId } = {}) {
    if (busy || job || (blocked && !existingId)) return;
    stopChecking();
    const checkHistory = filter === 'never' || checkInitiator;
    busy = true;
    checkingInitiator = checkInitiator;
    historyChecked = initiatorChecked = false;
    chosen.clear();
    list = [];
    syncedAt = 0;
    $('followSyncTime').textContent = checkHistory ? '正在核对聊天历史…' : '正在同步…';
    alertUser();
    renderList();
    const started = Date.now();
    const timer = !all && setInterval(() => {
      $('followSyncTime').textContent = '正在等待页面或读取会话 · ' + Math.floor((Date.now()-started)/1000) + ' 秒';
    },1000);
    try {
      const options = {checkHistory,checkInitiator:checkInitiator || (all && checkHistory)};
      const data = all ? await scanAll(options,existingId) : await call('sync',options);
      if (!data) return;
      list = data.items;
      pages = data.pages;
      duplicates = data.duplicates;
      historyChecked = data.checkHistory;
      initiatorChecked = data.checkInitiator;
      config.quota = data.quota;
      syncedAt = data.now;
    } catch (err) {
      if (err.code === 'browser_busy') {
        const state = await call('availability').catch(()=>null);
        if (state?.syncBlock) showBlock(state.syncBlock);
      }
      if (visible) throw err;
    } finally {
      if (timer) clearInterval(timer);
      scanId = null;
      busy = checkingInitiator = false;
      $('followSyncTime').textContent = syncedAt ? '同步于 ' + formatTime(syncedAt) : '同步未完成';
      renderList();
      checkAvailability();
    }
  }

  async function preview() {
    if (busy || !chosen.size || !valid() || (estimate().ai && !config.aiAvailable)) return;
    busy = true;
    renderList();
    alertUser();
    try {
      const image = await chosenImage(api,!!$('followImage').value);
      const imageOnly = onlyImage();
      const data = await call('preview', { background:true, apiVersion:config.apiVersion, keys:selected().map(e => e.key), settings, imageId:image?.id, imageOnly,
        neverRepliedOnly:filter === 'never', includeReplies:$('followReplies').checked, generateAI:estimate().ai });
      if (!visible) return;
      const eligible = data.entries.filter(e => !e.reason).length;
      const body = '<div class="fu-review"><strong>' + originLabel(data.initiator) + ' · ' + (filter === 'never' ? '从未回复 · ' : '') +
        (data.round === 'all' ? '全部轮次' : roundNames[data.round]) + ' · ' +
        (data.excludeFollowed ? '排除已跟进 · ' : '') +
        (data.onePerCompany ? '每家公司 1 位 · ' : '') +
        (imageOnly ? '仅图片' : [...new Set(data.entries.map(e=>modes[e.mode]))].join(' / ')) + ' · ' + eligible + ' 位 HR · ' +
        data.count + ' 条消息</strong><p>最短间隔 ' + data.intervalSeconds + ' 秒，跳过 ' +
        (data.entries.length - eligible) + ' 位。' + (data.count ? '确认一次后，后台会向以下真实会话发送消息。关闭管理台仍会继续。' : '本次没有可发送的消息。') + '</p></div>' +
        imageReview(eligible ? image : null,'每位可发送的招聘者将收到一张图片，请核对隐私信息。') +
        data.entries.map(e => '<section class="fu-review-row"><span class="fu-round-tag">' + esc(roundLabel(e)) + '</span>' +
          (e.sourcePage ? '<span class="fu-page">第 ' + e.sourcePage + ' 页</span>' : '') + originTag(e.initiator) + '<strong>' + esc(e.bossName) + '</strong> · ' +
          esc([e.company,e.title].filter(Boolean).join(' · ')) + '<p>' + (imageOnly ? '仅图片' : modes[e.mode]) +
          (e.direction === 'outgoing' ? ' · 等待至少 ' + e.waitHours + ' 小时' : '') + '</p><p>' +
          (e.direction === 'incoming' ? 'HR：' : '我：') + esc(e.lastMsg) + '</p>' +
          (e.reason ? '<div class="fu-skip">跳过 · ' + esc(e.reason) + '</div>' :
            e.messages.map(msg => '<div class="fu-bubble">' + esc(msg) + '</div>').join('') +
            (e.hasImage ? '<div class="fu-bubble">图片简历 × 1</div>' : '')) + '</section>').join('');
      modal('确认跟进名单', exceptionPreview(data.policy) + body, '<button class="btn" id="cancelFollow">返回编辑</button>' +
        (data.token ? '<button class="btn primary" id="confirmFollow">确认后台发送 ' + data.count + ' 条</button>' : ''));
      click('cancelFollow', closeDialog);
      if (data.token) click('confirmFollow', async () => {
        if (job || busy) return;
        $('confirmFollow').disabled = true;
        busy = true;
        try {
          const result = await call('start', { token:data.token, confirm:true, background:true, imageId:image?.id });
          $('followImage').value = '';
          renderTemplates();
          closeDialog();
          setJob(result);
          schedule();
        } finally { busy = false; buttons(); }
      });
    } finally { busy = false; renderList(); }
  }

  function countdown(delayMs) {
    $('followCountdown').textContent = job.state !== 'running' ? '' : delayMs > 0 ?
      '下一条约 ' + Math.ceil(delayMs / 1000) + ' 秒后核对' : '正在核对会话和回执…';
  }
  function setJob(data) {
    stopChecking();
    $('followBlocked').hidden = true;
    job = data;
    outcome('follow','HR 跟进',job,visible,'followups');
    config.latestRunId = job.runId;
    try { sessionStorage.setItem(keyName, job.runId); } catch { /* optional */ }
    config.quota = job.quota;
    const running = job.state === 'running', paused = job.state === 'paused';
    $('followLayout').hidden = true;
    $('followProgress').hidden = false;
    $('followLast').hidden = $('followSync').hidden = $('followSyncTime').hidden = true;
    $('followActive').hidden = !running;
    $('followRunTitle').textContent = { running:'正在后台跟进', paused:'跟进已暂停', done:'跟进完成', stopped:'跟进已停止' }[job.state];
    if (job.initiator && job.initiator !== 'any') $('followRunTitle').textContent += ' · ' + originLabel(job.initiator);
    $('followPause').hidden = $('followStop').hidden = job.external || (!running && !paused);
    $('followPause').disabled = controlling || (paused && job.working);
    $('followStop').disabled = controlling;
    $('followPause').innerHTML = icon(paused ? 'play' : 'pause',15) + (paused ? '继续' : '暂停');
    $('followDone').hidden = running || paused || job.working;
    const n = s => job.entries.filter(e => e.status === s).length;
    const sent = job.entries.reduce((sum,e) => sum + e.confirmed,0);
    const left = n('waiting') + n('sending');
    const messages = job.entries.reduce((sum,e) => sum + (['waiting','sending'].includes(e.status) ? e.total - e.confirmed : 0),0);
    const samples = sent > 0 && job.processingMs > 0;
    const seconds = Math.max(0,messages-1) * job.intervalSeconds + Math.ceil(job.delayMs/1000) +
      (samples ? Math.ceil(messages * job.processingMs / sent / 1000) : 0);
    const estimate = duration(seconds > 60 ? Math.ceil(seconds/60)*60 : seconds);
    $('followTally').textContent = '已发 ' + sent + ' 条 · 完成 ' + n('sent') + ' 位 · 跳过 ' + n('skipped') +
      ' 位 · 失败 ' + n('failed') + ' 位 · 待核实 ' + n('pending') + ' 位' + (exceptionSummary(job) ? ' · ' + exceptionSummary(job) : '');
    $('followBar').max = job.entries.length;
    $('followBar').value = job.entries.length - left;
    $('followRemaining').textContent = '名单共 ' + job.entries.length + ' 位 · ' + (job.state === 'stopped' ? '未执行 ' : '剩余 ') + left +
      ' 位' + (running && seconds ? (samples ? ' · 按已发速度预计还需 ' + estimate : ' · 仅发送间隔约 ' + estimate) : '') +
      (!running && !paused && job.updated ? ' · 耗时 ' + duration(Math.max(0,Math.round((job.updated-job.created)/1000))) : '') +
      (running ? '。可关闭管理台，请保持本地服务和专用浏览器运行。' : '');
    $('followRunReason').textContent = job.external ? '任务由本机端口 ' + job.ownerPort + ' 的服务执行，请在该管理台操作。' : job.reason || '';
    countdown(job.delayMs);
    $('followResults').innerHTML = job.entries.map(e => '<div class="fu-result"><strong>' + esc(e.bossName) +
      '</strong><span>' + (e.round ? esc(roundLabel({nextRound:e.round})) + ' · ' : '') +
      (e.sourcePage ? '第 ' + e.sourcePage + ' 页 · ' : '') + esc(e.company) + (e.hasImage ? ' · 含图片' : '') +
      '</span><span class="fu-outcome ' + e.status + '">' +
      (e.confirmed && e.confirmed < e.total && (e.status === 'skipped' || e.status === 'failed' || job.state === 'stopped' && e.status === 'waiting')
        ? '部分发送' : job.state === 'stopped' && e.status === 'waiting' ? '未执行' : outcomes[e.status]) +
      (e.total ? ' · 已确认 ' + e.confirmed + '/' + e.total + ' 条' : '') + '</span>' +
      (e.reason ? '<small>' + esc(e.reason) + '</small>' : '') + '</div>').join('');
  }

  // Polling never advances a send. Closing or reloading this tab is harmless.
  function schedule() {
    clearTimeout(timer);
    if (controlling || !job || (job.state !== 'running' && !job.working && !job.external)) return;
    const stamp = ++generation, runId = job.runId;
    timer = setTimeout(async () => {
      let poll = true;
      try {
        const data = await call('status',{runId,revision:job.revision});
        if (stamp !== generation || controlling || job?.runId !== runId) return;
        alertUser(null,'follow-sync');
        if (data.entries) setJob(data);
        else countdown(data.delayMs);
      } catch (err) {
        if (stamp !== generation || job?.runId !== runId) return;
        poll = transientError(err);
        $('followCountdown').textContent = poll ? '暂时无法刷新进度，正在重新连接…' :
          '进度刷新已停止，请重新打开 HR 跟进核对状态。';
        if (visible) onError(err,'follow-sync');
        if (!poll) {
          $('followPause').disabled = $('followStop').disabled = true;
          $('followDone').hidden = false;
          if (err.code === 'stale_run') {
            try { sessionStorage.removeItem(keyName); } catch { /* optional */ }
          }
        }
      } finally {
        if (poll && stamp === generation) schedule();
      }
    }, visible ? 1000 : 5000);
  }
  async function control(action) {
    if (!job || controlling) return;
    generation++;
    clearTimeout(timer);
    controlling = true;
    $('followPause').disabled = $('followStop').disabled = true;
    try {
      const updated = await call('control',{runId:job.runId,action,confirm:action === 'resume'});
      setJob(updated);
    } finally {
      controlling = false;
      $('followPause').disabled = job.state === 'paused' && job.working;
      $('followStop').disabled = false;
      schedule();
    }
  }
  function leave() {
    visible = false;
    stopChecking();
  }
  async function open(detail) {
    visible = true;
    if (busy) return;
    stopChecking();
    const fresh = await call('config');
    if (!visible) return;
    if (!fresh.background) throw new Error('服务版本较旧，请重启本地 Web 服务后使用后台跟进');
    if (!config) {
      config = fresh;
      settings = structuredClone(config.settings);
      renderForm();
    }
    config.latestRunId = fresh.latestRunId;
    let runId = fresh.activeRunId || (detail === 'latest' && fresh.latestRunId) || job?.runId;
    try { runId ||= sessionStorage.getItem(keyName); } catch { /* optional */ }
    if (runId) {
      try {
        setJob(await call('status',{runId}));
        schedule();
        return;
      } catch (err) {
        if (!err.message.includes('任务不存在')) throw err;
        job = null;
        try { sessionStorage.removeItem(keyName); } catch { /* optional */ }
      }
    }
    $('followSync').hidden = $('followSyncTime').hidden = false;
    $('followLayout').hidden = false;
    $('followProgress').hidden = true;
    showBlock(fresh.syncBlock);
    if (fresh.scanId) { all = true; await sync({existingId:fresh.scanId}); }
    else if (!blocked && (!syncedAt || Date.now() - syncedAt > 5 * 60000)) await sync();
    else { renderList(); checkAvailability(); }
  }
  click('followBlockedLink',()=>blocked?.view && navigate(blocked.view));
  click('followLast', async () => {
    setJob(await call('status',{runId:config.latestRunId}));
    schedule();
  });
  for (const [id,scope] of [['followRecent',false],['followComplete',true]]) {
    click(id,async () => {
      if (busy || job || (scope === all && syncedAt)) return;
      all = scope;
      await sync();
    });
  }
  click('followCancelScan',async () => {
    if (!scanId) return;
    $('followCancelScan').disabled = true;
    await call('scan-status',{id:scanId,cancel:true});
  });
  click('followSync', () => sync());
  click('followSave', async () => {
    if (busy || !settings) return;
    busy = true;
    buttons();
    try {
      config = await call('save', { settings, version:config.version });
      disabledPlans.clear();
      settings = structuredClone(config.settings);
      alertUser();
      renderForm();
      toast('跟进方案已保存到本机');
    } finally { busy = false; renderList(); }
  });
  listen($('followSearch'), 'input', renderList);
  listen($('followRoundCustom'),'change',e => {
    const round = settings.round;
    if (!roundGroups.includes(round)) return;
    if (e.target.checked) {
      settings.roundPlans ??= {};
      settings.roundPlans[round] = disabledPlans.get(round) || suggestedPlan(round,settings);
      disabledPlans.delete(round);
    } else {
      disabledPlans.set(round,editing());
      delete settings.roundPlans[round];
      if (!Object.keys(settings.roundPlans).length) delete settings.roundPlans;
    }
    renderForm();
  });
  click('followRounds',e => {
    const round = e.target.closest('[data-round]')?.dataset.round;
    if (!round || busy || !settings || job || round === (settings.round || 'all')) return;
    if (round === 'all') delete settings.round;
    else settings.round = round;
    if (settings.excludeFollowed && !['1','all'].includes(round)) {
      settings.excludeFollowed = false;
      toast('已取消「排除已跟进」，以便查看' + roundNames[round]);
    }
    renderForm();
  });
  listen($('followExcludeFollowed'),'change', e => {
    settings.excludeFollowed = e.target.checked;
    renderList();
  });
  listen($('followOnePerCompany'),'change', e => {
    settings.onePerCompany = e.target.checked;
    const before = chosen.size;
    replaceSelection(pickContacts(selected(), settings));
    if (chosen.size < before) toast('已按列表顺序保留每家公司第一位，移除 ' + (before - chosen.size) + ' 位');
    renderList();
  });
  click('followInitiator', async e => {
    const button = e.target.closest('button');
    if (!button || busy || !config || job) return;
    if (button.dataset.initiator) settings.initiator = button.dataset.initiator;
    if (!initiatorChecked && (settings.initiator !== 'any' || button.id === 'followCheckInitiator')) {
      if (chosen.size) toast('核对发起人后，请重新勾选跟进对象');
      return sync({ checkInitiator:true });
    }
    renderList();
  });
  click('followFilters', async e => {
    const button = e.target.closest('[data-fu-filter]');
    if (!button || busy || !config) return;
    filter = button.dataset.fuFilter;
    for (const b of $('followFilters').children) b.setAttribute('aria-pressed', String(b === button));
    if (filter === 'never' && !historyChecked) {
      if (chosen.size) toast('核对聊天历史后，请重新勾选跟进对象');
      return sync();
    }
    renderList();
  });
  listen($('followRows'),'change',e => {
    const key = e.target.dataset.contact;
    if (!key || busy) return;
    if (e.target.checked && settings.onePerCompany) {
      const item = list.find(row => row.key === key);
      const previous = selected().find(row => row.companyKey === item?.companyKey);
      if (previous) {
        chosen.delete(previous.key);
        toast('已替换同公司原先选中的 HR');
      }
    }
    e.target.checked ? chosen.add(key) : chosen.delete(key);
    renderList();
    $('followRows').querySelector('[data-contact="' + key + '"]')?.focus({ preventScroll:true });
  });
  listen($('followAll'),'change',e => {
    const rows = filtered().filter(item => !eligibility(item).hint);
    if (e.target.checked) replaceSelection(pickContacts(rows, { ...settings, preferred:chosen }));
    else for (const item of rows) chosen.delete(item.key);
    renderList();
  });
  function pickFirst() {
    if (busy || job || !config) return;
    const input = $('followPickCount');
    if (!input.reportValidity() || !Number.isSafeInteger(input.valueAsNumber)) {
      toast('请填写大于 0 的整数人数');
      return;
    }
    const limit = input.valueAsNumber;
    replaceSelection(pickContacts(filtered().filter(item => !eligibility(item).hint),{...settings,limit}));
    renderList();
    toast(chosen.size < limit ? '当前仅有 ' + chosen.size + ' 位可选，已全部选中' :
      '已按列表顺序选中前 ' + chosen.size + ' 位，请预览核对');
  }
  click('followPickFirst', pickFirst);
  listen($('followPickCount'),'keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); pickFirst(); }
  });
  click('followClear', () => { chosen.clear(); renderList(); });
  listen($('followReplies'),'change', renderList);
  listen($('followImage'),'change',() => {
    renderTemplates();
    renderList();
    toast($('followImage').value ? '图片仅对本轮生效。请在预览中核对图片和收件人。' : '本轮只发送文字');
  });
  for (const [id, key] of [['followHours','waitHours'],['followInterval','intervalSeconds']]) {
    listen($(id),'input',() => { (key === 'waitHours' ? editing() : settings)[key] = $(id).valueAsNumber; renderList(); });
  }
  listen($('followModes'),'change',e => {
    const plan = editing();
    plan.mode = e.target.value;
    toast(followupNotice(plan.mode,config.aiAvailable,config.modelLabel));
    if (plan.mode === 'ai' || plan.mode === 'fixed') {
      plan.templates = plan.templates.filter((text, i) => text.trim() || (!i && plan.mode === 'fixed'));
      if (!plan.templates.length) plan.templates = [...config.settings.templates];
    }
    if (plan.mode === 'sequence' && plan.templates.length < 2) plan.templates.push('');
    renderTemplates();
    renderList();
  });
  listen($('followTemplates'),'focusin', e => { if (e.target.matches('textarea')) focus = Number(e.target.dataset.copy); });
  listen($('followTemplates'),'input',e => {
    const field = e.target;
    editing().templates[Number(field.dataset.copy)] = field.value;
    field.parentElement.querySelector('.fu-length').textContent = [...field.value].length + '/200';
    buttons();
  });
  click('followTemplates',e => {
    const action = e.target.closest('[data-move]');
    if (!action) return;
    const i = Number(action.closest('.fu-template').querySelector('textarea').dataset.copy);
    const to = i + (action.dataset.move === 'up' ? -1 : 1);
    const list = editing().templates;
    if (action.dataset.move === 'remove') list.splice(i, 1);
    else [list[i], list[to]] = [list[to], list[i]];
    renderTemplates();
    buttons();
  });
  click('followAdd', () => {
    if (editing().templates.length >= 3) return;
    editing().templates.push('');
    renderTemplates();
    $('followTemplates').lastElementChild.querySelector('textarea').focus();
    buttons();
  });
  click('followCopy',e => {
    const name = e.target.dataset.fuVar;
    if (!name) return;
    const field = $('followTemplates').querySelectorAll('textarea')[focus];
    const token = '{' + name + '}';
    if (field.value.length - field.selectionEnd + field.selectionStart + token.length > 200) return toast('每条最多 200 字');
    field.setRangeText(token, field.selectionStart, field.selectionEnd, 'end');
    field.focus();
    field.dispatchEvent(new Event('input', { bubbles:true }));
  });
  click('followPreview', preview);
  click('followPause', () => control(job.state === 'paused' ? 'resume' : 'pause'));
  click('followStop', () => control('stop'));
  click('followDone', async () => {
    job = null;
    alertUser(null,'follow-sync');
    outcome('follow','HR 跟进',null,true);
    generation++;
    clearTimeout(timer);
    all = false;
    initiatorChecked = false;
    syncedAt = 0;
    try { sessionStorage.removeItem(keyName); } catch { /* Not available. */ }
    await open();
  });
  window.addEventListener('pagehide', leave);
  return { open, leave };
}
