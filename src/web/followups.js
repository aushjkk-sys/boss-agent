import { icon } from './icons.js';
import { followupNotice } from './mode-notices.js';
import { chosenImage, imageReview } from './resume-image.js';

const $ = id => document.getElementById(id);
const formatTime = t => new Date(t).toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false });
const keyName = 'boss-agent.followup-run';
const modes = { fixed:'固定模板', random:'随机模板', sequence:'组合发送', ai:'AI 定制' };
const origins = { me:'我先发', hr:'HR 先发', unknown:'发起人不明' };
const originLabel = who => who === 'me' ? '仅我先发' : who === 'hr' ? '仅 HR 先发' : '发起人不限';
function originTag(who) {
  if (!who) return '';
  const kind = who === 'me' || who === 'hr' ? who : 'unknown';
  return '<span class="fu-origin-tag ' + kind + '">' + origins[kind] + '</span>';
}
const outcomes = { waiting:'待发送', sending:'正在核对', sent:'发送成功', skipped:'已跳过', pending:'待核实', failed:'失败' };

export function createFollowupPanel({ api, toast, alertUser, listen, click, modal, closeDialog, esc, onError }) {
  const call = (name, data) => api('followups/' + name, data);
  let config, settings, list = [], filter = 'all', syncedAt = 0, focus = 0;
  let historyChecked = false, initiatorChecked = false, checkingInitiator = false;
  let job, timer, nextAt = 0, busy = false, inFlight = false, controlling = false, visible = false;
  const chosen = new Set();
  const selected = () => list.filter(e => chosen.has(e.key));
  const neverReplied = e => e.direction === 'outgoing' && e.replyHistory === 'never';
  const matchesOrigin = e => settings.initiator === 'any' || (initiatorChecked && e.initiator === settings.initiator);
  const onlyImage = () => $('followImage').value === 'only';
  const count = () => chosen.size * (onlyImage() ? 1 :
    (settings.mode === 'sequence' ? settings.templates.length : 1) + Number(!!$('followImage').value));
  const canAI = () => onlyImage() || settings.mode !== 'ai' || config.aiAvailable;
  const valid = () => ['followHours','followInterval'].every(id => $(id).value && $(id).checkValidity()) &&
    (onlyImage() || (settings.templates.every(t => t.trim()) && (settings.mode !== 'sequence' || settings.templates.length >= 2)));
  function eligibility(item) {
    if (item.reason) return { group:'manual', label:'需人工', hint:item.reason };
    if (item.direction === 'incoming') {
      const allowed = $('followReplies').checked && (onlyImage() || settings.mode !== 'ai');
      return { group:'incoming', label:'已回复', hint:allowed ? '' : '请先查看回复，普通回复可手动开启选择' };
    }
    if (!Number.isInteger(settings.waitHours) || settings.waitHours < 0 || settings.waitHours > 720) {
      return { group:'waiting', label:'等待中', hint:'请填写有效时长' };
    }
    const left = item.time + settings.waitHours * 3600000 - Date.now();
    if (left > 0) {
      const duration = left >= 3600000 ? Math.ceil(left / 3600000) + ' 小时' : Math.ceil(left / 60000) + ' 分钟';
      return { group:'waiting', label:'等待中', hint:'还需 ' + duration };
    }
    return { group:'due', label:'可跟进', hint:'' };
  }
  function filtered() {
    const q = $('followSearch').value.trim().toLowerCase();
    return list.filter(e => {
      const { group, hint } = eligibility(e);
      const show = {
        all:true, due:!hint, waiting:e.direction === 'outgoing' && !e.reason, never:neverReplied(e),
        incoming:e.direction === 'incoming', manual:group === 'manual',
      }[filter];
      return show && matchesOrigin(e) && [e.bossName, e.company, e.title, e.bossTitle].join(' ').toLowerCase().includes(q);
    });
  }
  function buttons() {
    $('followSync').disabled = busy || !!job;
    for (const b of $('followFilters').children) b.disabled = busy || !config;
    for (const b of $('followInitiator').querySelectorAll('button')) {
      b.disabled = busy || !config;
      if (b.dataset.initiator) b.setAttribute('aria-pressed', String(b.dataset.initiator === settings?.initiator));
    }
    $('followCheckInitiator').hidden = initiatorChecked || checkingInitiator || settings?.initiator !== 'any';
    $('followFields').disabled = busy;
    $('followSave').disabled = busy || onlyImage() || !config || !valid() || JSON.stringify(settings) === JSON.stringify(config.settings);
    $('followPreview').disabled = busy || !chosen.size || !config || !valid() || !canAI();
    $('followClear').disabled = busy || !chosen.size;
    $('followChosen').textContent = '已选 ' + chosen.size + ' 位';
    if (!config) return;
    $('followEstimate').textContent = '预计 ' + count() + ' 条';
    $('followQuota').textContent = '今日回复与跟进尝试 ' + config.quota.used + ' 条';
    $('followPreview').querySelector('span').textContent = busy ? '正在处理…' :
      (onlyImage() ? '预览图片简历' : settings.mode === 'ai' ? '生成并预览' : '预览跟进消息') + (chosen.size ? ' · ' + chosen.size + ' 位' : '');
  }
  function renderList() {
    if (!config) return;
    for (const e of selected()) {
      if (!matchesOrigin(e) || eligibility(e).hint || (filter === 'never' && !neverReplied(e))) chosen.delete(e.key);
    }
    const rows = filtered();
    const available = rows.filter(e => !eligibility(e).hint);
    const picked = available.filter(e => chosen.has(e.key)).length;
    const note = $('followOriginHint');
    note.hidden = !checkingInitiator && !initiatorChecked && settings.initiator === 'any';
    if (checkingInitiator) note.textContent = '正在查找每段对话的第一条有效消息…';
    else if (initiatorChecked) {
      const me = list.filter(e => e.initiator === 'me').length, hr = list.filter(e => e.initiator === 'hr').length;
      note.textContent = '全部会话中，我先发 ' + me + ' 位，HR 先发 ' + hr + ' 位，发起人不明 ' + (list.length - me - hr) + ' 位。' +
        (settings.initiator === 'any' ? '' : '已排除发起人不明的会话。');
    } else note.textContent = '发起人尚未核实，请重新同步。';
    $('followTotal').textContent = rows.length + ' 位';
    $('followAll').disabled = busy || !available.length;
    $('followAll').checked = !!available.length && picked === available.length;
    $('followAll').indeterminate = picked > 0 && picked < available.length;
    $('followRows').innerHTML = rows.map(e => {
      const { group, label, hint } = eligibility(e);
      const name = e.bossName || '未知招聘者';
      const title = [e.company, e.title || e.bossTitle].filter(Boolean).join(' · ');
      const preview = (e.direction === 'outgoing' ? '我：' : '') + e.lastMsg;
      return '<label class="fu-row ' + group + (chosen.has(e.key) ? ' checked' : '') + '" title="' + esc(hint || title) + '">' +
        '<input type="checkbox" data-contact="' + esc(e.key) + '" aria-label="选择' + esc(name + ' ' + title) + '" ' +
        (chosen.has(e.key) ? 'checked ' : '') + (hint || busy ? 'disabled' : '') + '>' +
        '<span class="fu-initial" aria-hidden="true">' + esc([...name][0]) + '</span><span class="fu-contact">' +
        '<span class="fu-name"><strong>' + esc(name) + (e.followed ? '<em>已跟进</em>' : '') +
        '</strong><span>' + esc(title) + '</span></span>' +
        '<span class="fu-last" title="' + esc(preview) + '">' + originTag(e.initiator) + esc(preview || '暂无消息') + '</span>' +
        (group === 'manual' ? '<small>' + esc(hint) + '</small>' : '') + '</span>' +
        '<span class="fu-info"><span class="fu-status">' + esc(label) + '</span><time title="' +
        esc(e.time ? formatTime(e.time) : '') + '">' +
        esc(group === 'waiting' ? hint : e.time ? formatTime(e.time) : '时间未知') + '</time></span></label>';
    }).join('') || '<div class="fu-empty">' + icon('followups',32) + '<strong>' +
      (!syncedAt ? (busy ? (filter === 'never' || checkingInitiator ? '正在核对聊天历史…' : '正在同步会话…') : '尚未同步会话') :
        list.length ? '没有符合筛选条件的会话' : '暂时没有会话') +
      '</strong><span>' + (!syncedAt ? '登录 BOSS 后同步最近的聊天。' : '可调整筛选条件或重新同步。') + '</span></div>';
    const hints = [];
    if (filter === 'never') {
      hints.push(settings.initiator === 'hr' ? 'HR 先发的会话不属于「从未回复」，可切换到「全部」。' :
        '仅显示 HR 从未回复的会话。职位卡片和平台 PK 提示不算回复。');
      const unknown = list.filter(e => matchesOrigin(e) && e.direction === 'outgoing' && !e.reason && e.replyHistory !== 'replied' && !neverReplied(e));
      if (unknown.length) hints.push(unknown.length + ' 位历史不完整，已排除。');
    } else if (filter === 'waiting') hints.push('最后一条消息由我发出，包含此前回复过的 HR。');
    if (rows.length && !available.length && rows.some(e => eligibility(e).group === 'waiting')) {
      hints.push('尚未达到等待时长，设为 0 小时可取消等待。');
    }
    $('followListHint').textContent = hints.join('') || '最近会话最多显示 50 位。发送前请核对已选名单。';
    buttons();
  }
  function renderTemplates() {
    const { mode, templates } = settings;
    const ai = mode === 'ai';
    $('followModes').hidden = onlyImage();
    $('followCopy').hidden = ai || onlyImage();
    $('followModeHint').textContent = onlyImage() ? '每人只发一张图片，不生成文字，也不调用 AI。' :
      followupNotice(mode,config.aiAvailable) + ($('followImage').value ? ' 最后一条文字确认后，再按间隔发一张图片。' : '');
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
    $('followHours').value = settings.waitHours;
    $('followInterval').value = settings.intervalSeconds;
    for (const input of $('followModes').querySelectorAll('input')) input.checked = settings.mode === input.value;
    renderTemplates();
    renderList();
  }
  async function sync({ checkInitiator = initiatorChecked || settings?.initiator !== 'any' } = {}) {
    if (busy || job) return;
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
    try {
      const data = await call('sync', { checkHistory, checkInitiator });
      list = data.items;
      historyChecked = checkHistory;
      initiatorChecked = checkInitiator;
      config.quota = data.quota;
      syncedAt = data.now;
    } finally {
      busy = checkingInitiator = false;
      $('followSyncTime').textContent = syncedAt ? '同步于 ' + formatTime(syncedAt) : '同步未完成';
      renderList();
    }
  }

  async function preview() {
    if (busy || !chosen.size || !valid() || !canAI()) return;
    busy = true;
    renderList();
    alertUser();
    try {
      const image = await chosenImage(api,!!$('followImage').value);
      const imageOnly = onlyImage();
      const data = await call('preview', { keys:selected().map(e => e.key), settings, imageId:image?.id, imageOnly,
        neverRepliedOnly:filter === 'never', includeReplies:$('followReplies').checked, generateAI:!imageOnly && settings.mode === 'ai' });
      if (!visible) return;
      const eligible = data.entries.filter(e => !e.reason).length;
      const body = '<div class="fu-review"><strong>' + originLabel(data.initiator) + ' · ' + (filter === 'never' ? '从未回复 · ' : '') +
        (imageOnly ? '仅图片' : modes[settings.mode]) + ' · ' + eligible + ' 位 HR · ' +
        data.count + ' 条消息</strong><p>最短间隔 ' + data.intervalSeconds + ' 秒，跳过 ' +
        (data.entries.length - eligible) + ' 位。' + (data.count ? '确认后会向以下真实会话发送消息。' : '本次没有可发送的消息。') + '</p></div>' +
        imageReview(eligible ? image : null,'每位可发送的招聘者将收到一张图片，请核对隐私信息。') +
        data.entries.map(e => '<section class="fu-review-row">' + originTag(e.initiator) + '<strong>' + esc(e.bossName) + '</strong> · ' +
          esc([e.company,e.title].filter(Boolean).join(' · ')) + '<p>' + (e.direction === 'incoming' ? 'HR：' : '我：') + esc(e.lastMsg) + '</p>' +
          (e.reason ? '<div class="fu-skip">跳过 · ' + esc(e.reason) + '</div>' :
            e.messages.map(msg => '<div class="fu-bubble">' + esc(msg) + '</div>').join('') +
            (e.hasImage ? '<div class="fu-bubble">图片简历 × 1</div>' : '')) + '</section>').join('');
      modal('确认跟进名单', body, '<button class="btn" id="cancelFollow">返回编辑</button>' +
        (data.token ? '<button class="btn primary" id="confirmFollow">确认发送 ' + data.count + ' 条</button>' : ''));
      click('cancelFollow', closeDialog);
      if (data.token) click('confirmFollow', async () => {
        if (job || busy) return;
        $('confirmFollow').disabled = true;
        busy = true;
        try {
          const result = await call('start', { token:data.token, confirm:true, imageId:image?.id });
          $('followImage').value = '';
          renderTemplates();
          closeDialog();
          setJob(result);
          if (visible) schedule();
          else await control('pause');
        } finally { busy = false; buttons(); }
      });
    } finally { busy = false; renderList(); }
  }

  function setJob(data) {
    job = data;
    nextAt = Date.now() + job.delayMs;
    try { sessionStorage.setItem(keyName, job.runId); } catch { /* No persistent credentials required. */ }
    config.quota = job.quota;
    const running = job.state === 'running', paused = job.state === 'paused';
    $('followLayout').hidden = true;
    $('followProgress').hidden = false;
    $('followSync').disabled = true;
    $('followRunTitle').textContent = { running:'正在跟进', paused:'跟进已暂停', done:'跟进完成', stopped:'跟进已停止' }[job.state];
    if (job.initiator && job.initiator !== 'any') $('followRunTitle').textContent += ' · ' + originLabel(job.initiator);
    $('followPause').hidden = $('followStop').hidden = !running && !paused;
    $('followPause').disabled = controlling || paused && (inFlight || job.working);
    $('followPause').innerHTML = icon(paused ? 'play' : 'pause',15) + (paused ? '继续' : '暂停');
    $('followDone').hidden = running || paused || inFlight || job.working;
    const n = s => job.entries.filter(e => e.status === s).length;
    const sent = job.entries.reduce((sum,e) => sum + e.confirmed,0);
    $('followTally').textContent = '已发 ' + sent + ' 条 · 完成 ' + n('sent') + ' 位 · 跳过 ' + n('skipped') +
      ' 位 · 失败 ' + n('failed') + ' 位 · 待核实 ' + n('pending') + ' 位';
    $('followBar').max = job.entries.length;
    $('followBar').value = job.entries.length - n('waiting') - n('sending');
    $('followRunReason').textContent = job.reason || (paused ? '已确认的消息不会重复发送。' : '');
    $('followCountdown').textContent = '';
    $('followResults').innerHTML = job.entries.map(e => '<div class="fu-result"><strong>' + esc(e.bossName) +
      '</strong><span>' + esc(e.company) + (e.hasImage ? ' · 含图片' : '') + '</span><span class="fu-outcome ' + e.status + '">' +
      (job.state === 'stopped' && e.status === 'waiting' ? '未执行' : outcomes[e.status]) +
      (e.total ? ' · ' + e.confirmed + '/' + e.total : '') + '</span>' +
      (e.reason ? '<small>' + esc(e.reason) + '</small>' : '') + '</div>').join('');
  }
  function schedule() {
    clearTimeout(timer);
    if (!visible || inFlight || controlling || !job) return;
    if (job.working) {
      const runId = job.runId;
      timer = setTimeout(async () => {
        try {
          const state = await call('status', { runId });
          if (!visible || controlling || inFlight || job?.runId !== runId) return;
          setJob(state);
          if (state.working) schedule();
        } catch (error) { onError(error); }
      }, 750);
      return;
    }
    if (job.state !== 'running') return;
    const delay = nextAt - Date.now();
    if (delay > 0) {
      $('followCountdown').textContent = '下一条约 ' + Math.ceil(delay / 1000) + ' 秒后核对';
      timer = setTimeout(schedule, Math.min(1000, delay));
    } else timer = setTimeout(() => step().catch(onError), 60);
  }
  async function step() {
    if (!visible || controlling || inFlight || job?.state !== 'running') return;
    inFlight = true;
    $('followCountdown').textContent = '正在核对会话和回执…';
    try {
      const result = await call('next', { runId:job.runId, ticket:job.ticket });
      if (!controlling) setJob(result);
    } catch (err) {
      // Never replay an uncertain request. Only read progress or request a pause.
      const state = await call('status', { runId:job.runId });
      setJob(state);
      if (state.state === 'running') await control('pause');
      throw err;
    } finally {
      inFlight = false;
      if (job && !controlling) {
        if (job.working) schedule();
        $('followPause').disabled = !!job.working;
        $('followDone').hidden = ['running','paused'].includes(job.state) || job.working;
      }
    }
    schedule();
  }
  async function control(action) {
    if (!job || controlling) return;
    clearTimeout(timer);
    controlling = true;
    try {
      const updated = await call('control', { runId:job.runId, action });
      setJob(updated);
    } finally {
      controlling = false;
      $('followPause').disabled = job.working || inFlight;
    }
    schedule();
  }
  function leave() {
    visible = false;
    clearTimeout(timer);
    if (job?.state === 'running') control('pause').catch(onError);
  }
  async function open() {
    visible = true;
    if (!config) {
      config = await call('config');
      if (!config.settings.initiator) {
        config = null;
        throw new Error('当前管理台服务版本较旧，请重启本地 Web 服务后再核对发起人');
      }
      settings = structuredClone(config.settings);
      renderForm();
    }
    let runId = job?.runId || config.activeRunId;
    delete config.activeRunId;
    try { runId ||= sessionStorage.getItem(keyName); } catch { /* Not available. */ }
    if (runId) {
      try {
        setJob(await call('status', { runId }));
        if (job.state === 'running') await control('pause');
        else if (job.working) schedule();
        return;
      } catch (err) {
        if (!err.message.includes('任务不存在')) throw err;
        job = null;
        try { sessionStorage.removeItem(keyName); } catch { /* Not available. */ }
      }
    }
    $('followLayout').hidden = false;
    $('followProgress').hidden = true;
    if (!syncedAt || Date.now() - syncedAt > 5 * 60000) await sync();
    else renderList();
  }
  click('followSync', () => sync());
  click('followSave', async () => {
    if (busy || !settings) return;
    busy = true;
    buttons();
    try {
      config = await call('save', { settings, version:config.version });
      settings = structuredClone(config.settings);
      alertUser();
      renderForm();
      toast('跟进方案已保存到本机');
    } finally { busy = false; renderList(); }
  });
  listen($('followSearch'), 'input', renderList);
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
    e.target.checked ? chosen.add(key) : chosen.delete(key);
    renderList();
    $('followRows').querySelector('[data-contact="' + key + '"]')?.focus({ preventScroll:true });
  });
  listen($('followAll'),'change',e => {
    for (const item of filtered()) if (!eligibility(item).hint) e.target.checked ? chosen.add(item.key) : chosen.delete(item.key);
    renderList();
  });
  click('followClear', () => { chosen.clear(); renderList(); });
  listen($('followReplies'),'change', renderList);
  listen($('followImage'),'change',() => {
    renderTemplates();
    renderList();
    toast($('followImage').value ? '图片仅对本轮生效。请在预览中核对图片和收件人。' : '本轮只发送文字');
  });
  for (const [id, key] of [['followHours','waitHours'],['followInterval','intervalSeconds']]) {
    listen($(id),'input',() => { settings[key] = $(id).valueAsNumber; renderList(); });
  }
  listen($('followModes'),'change',e => {
    settings.mode = e.target.value;
    toast(followupNotice(settings.mode,config.aiAvailable));
    if (settings.mode === 'ai' || settings.mode === 'fixed') {
      settings.templates = settings.templates.filter((text, i) => text.trim() || (!i && settings.mode === 'fixed'));
      if (!settings.templates.length) settings.templates = [...config.settings.templates];
    }
    if (settings.mode === 'sequence' && settings.templates.length < 2) settings.templates.push('');
    renderTemplates();
    renderList();
  });
  listen($('followTemplates'),'focusin', e => { if (e.target.matches('textarea')) focus = Number(e.target.dataset.copy); });
  listen($('followTemplates'),'input',e => {
    const field = e.target;
    settings.templates[Number(field.dataset.copy)] = field.value;
    field.parentElement.querySelector('.fu-length').textContent = [...field.value].length + '/200';
    buttons();
  });
  click('followTemplates',e => {
    const action = e.target.closest('[data-move]');
    if (!action) return;
    const i = Number(action.closest('.fu-template').querySelector('textarea').dataset.copy);
    const to = i + (action.dataset.move === 'up' ? -1 : 1);
    const list = settings.templates;
    if (action.dataset.move === 'remove') list.splice(i, 1);
    else [list[i], list[to]] = [list[to], list[i]];
    renderTemplates();
    buttons();
  });
  click('followAdd', () => {
    if (settings.templates.length >= 3) return;
    settings.templates.push('');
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
    syncedAt = 0;
    try { sessionStorage.removeItem(keyName); } catch { /* Not available. */ }
    await open();
  });
  window.addEventListener('pagehide', leave);
  return { open, leave };
}
