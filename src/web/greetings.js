import { icon } from './icons.js';
import { greetingNotice, sequenceGap } from './mode-notices.js';
import { platformAction, wirePlatformAction } from './platform-greeting.js';

const $ = id => document.getElementById(id);
const labels = { platform:'BOSS 平台', template:'随机模板', fallback:'备用模板', ai:'AI 文案' };
const modes = [...document.querySelectorAll('input[name="greetMode"]')];
const pair = ['您好，我想应聘贵公司的{岗位}。', '想请教一下，新同事入职后会先参与哪些项目？'];

export function createGreetingPanel({ api, toast, alertUser, listen, click, modal, closeDialog, onError }) {
  let saved, draft, version, defaults, examples = [], remoteAvailable = false, modelLabel, apiVersion;
  let probe = { status:'unknown' }, activeRow = 0, timer, sequence = 0, loading = 0, saving = false;
  let copyText = '';
  const combined = () => draft.mode === 'sequence';
  const intervalValid = () => Number.isInteger(draft.intervalSeconds) && draft.intervalSeconds >= 0 && draft.intervalSeconds <= 60;
  const selectionValid = () => draft.sequence?.length >= 2 && draft.sequence.length <= 3 && intervalValid();
  const intervalError = '请设置 0～60 秒的整数间隔。';
  function showIntervalHint() {
    const hint = $('sequenceHint');
    hint.textContent = !intervalValid() ? intervalError : draft.intervalSeconds === 0 ?
      '已设为 0 秒。确认上一条后立即继续，连续发送可能触发平台限制。' :
      '请设置发给同一位 HR 的消息间隔（0～60 秒，默认 5 秒）。设为 0 秒仍会逐条核对回执。';
    hint.classList.toggle('warn', !intervalValid() || draft.intervalSeconds === 0);
  }
  function settings() {
    const data = structuredClone(draft);
    if (!combined() && !selectionValid()) {
      delete data.sequence;
      delete data.intervalSeconds;
    }
    return data;
  }
  const dirty = () => saved && JSON.stringify(saved) !== JSON.stringify(settings());
  const rows = () => [...$('templateRows').querySelectorAll('textarea')];
  const remote = () => draft.mode === 'ai' && draft.provider === 'api';
  function buttons() {
    $('saveGreeting').disabled = saving || !dirty() || (combined() && !selectionValid());
    $('revertGreeting').disabled = saving || !dirty();
    $('addTemplate').disabled = draft.templates.length >= 20;
    $('templateCount').textContent = draft.templates.length + ' / 20';
    if (combined()) $('sequenceCount').textContent = '已选 ' + draft.sequence.length + ' / 3 条';
  }
  function message(text, source, note = '', canCopy = false, interval) {
    const parts = Array.isArray(text) ? text : [text];
    const holder = $('greetText');
    holder.replaceChildren();
    copyText = parts.join('\n');
    parts.forEach((part, i) => {
      if (i) {
        const gap = document.createElement('small');
        gap.textContent = sequenceGap(interval);
        holder.append(gap);
      }
      const bubble = document.createElement('div');
      bubble.className = 'greet-bubble';
      bubble.textContent = part;
      holder.append(bubble);
    });
    $('greetSource').textContent = source;
    $('previewNote').textContent = note;
    $('copyGreeting').hidden = !canCopy;
  }
  function platformInfo() {
    const status = probe.status;
    const platform = draft.mode === 'platform';
    const title = { on:'BOSS 自动招呼已开启', off:'BOSS 自动招呼已关闭', unknown:'尚未检测', unavailable:'未能确认开关状态' };
    $('greetPlatformState').textContent = title[status];
    $('greetProbeDot').dataset.status = status === 'unknown' ? '' :
      (platform && status === 'on') || (!platform && status === 'off') ? 'ok' : 'warn';
    $('greetInstruction').textContent = platform ?
      '平台默认只点「立即沟通」。关闭后，BOSS 不会自动发消息，助手也不会代发。' :
      '自定义招呼需要关闭平台自动招呼。投递前会再次检测，确认关闭且原岗位有空白招呼框才会发送。';
    if (platform) {
      const hint = status === 'off' ? '平台自动招呼已关闭，当前模式不会代发文案。' :
        status === 'unavailable' ? '请在专用浏览器登录 BOSS 后重新检测。' : '点击「检测开关」查看平台当前的招呼语示例。';
      message(probe.sample || hint, probe.sample ? 'BOSS 模板示例' : '由平台决定文案',
        probe.sample ? '示例中的学校、学历或职位由 BOSS 在沟通时替换。' : '');
    }
  }
  const switchRoot = $('greetSwitchAction');
  switchRoot.innerHTML = platformAction();
  const switchAction = wirePlatformAction(switchRoot, { api, scope:{source:'settings'}, controls:[$('probeGreeting')],
    onError, clearError:() => alertUser(), onState:result => { probe = result; platformInfo(); } });
  async function preview(generate = false) {
    clearTimeout(timer);
    const seq = ++sequence;
    if (draft.mode === 'platform') { alertUser(null,'greeting-preview'); platformInfo(); return; }
    if (combined() && !selectionValid()) {
      alertUser(null,'greeting-preview');
      const count = draft.sequence.length;
      return message(count < 2 ? (count ? '再选一条模板即可预览组合。' : '勾选 2～3 条模板，预览分条发送的效果。') :
        intervalError, '组合发送 · 已选 ' + count + ' 条', '对方回复后将停止发送剩余消息。');
    }
    const item = examples[Number($('greetExample').value)];
    $('generateGreeting').disabled = generate || !remoteAvailable || !item?.hasJd;
    if (generate) message('正在根据简历和职位描述撰写…', 'AI 生成中');
    try {
      const data = await api('greetings/preview', { settings:settings(), id:item?.id, source:item?.source, generate, apiVersion });
      if (seq !== sequence) return;
      alertUser(null,'greeting-preview');
      if (data.source === 'sequence') {
        return message(data.messages, '组合发送 · ' + data.messages.length + ' 条',
          '逐条确认后再发送下一条。对方回复或回执不明时，停止发送。', true, data.intervalSeconds);
      }
      const note = remote() && !generate && !item?.hasJd ? '请先在岗位详情读取完整 JD，再生成预览。' :
        data.note || (data.source === 'ai' && !remote() ? '来自所选岗位的本地 AI 报告，仅用于预览。' :
          data.source === 'template' ? '同一岗位和模板列表会选中同一条。' : '');
      message(data.text, labels[data.source] + ' · ' + [...data.text].length + ' 字', note, true);
    } catch (err) {
      if (seq === sequence) {
        message('暂时无法预览', '请检查文案', err.message);
        if (!$('greetings').hidden) onError(err,generate ? 'user' : 'greeting-preview');
      }
    } finally {
      if (seq === sequence) $('generateGreeting').disabled = !remoteAvailable || !item?.hasJd;
    }
  }
  function changed(immediate = false) {
    clearTimeout(timer);
    sequence++;
    buttons();
    if (immediate) return preview();
    $('copyGreeting').hidden = true;
    timer = setTimeout(() => preview(), 220);
  }
  function selectRow(el, index) {
    const order = draft.sequence;
    const position = order.indexOf(index);
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = position >= 0;
    box.disabled = !box.checked && order.length >= 3;
    box.setAttribute('aria-label', '选择模板 ' + (index + 1));
    el.querySelector('.template-index').replaceWith(box);
    box.addEventListener('change', () => {
      if (box.checked && order.length < 3) order.push(index);
      else if (!box.checked && position >= 0) order.splice(position, 1);
      renderRows();
      $('templateRows').children[index].querySelector('input').focus({ preventScroll:true });
      changed(true);
    });
    if (position < 0) return;
    el.classList.add('selected');
    const controls = document.createElement('div');
    controls.className = 'sequence-order';
    controls.textContent = '第 ' + (position + 1) + ' 条';
    for (const offset of [-1, 1]) {
      const to = position + offset;
      const action = document.createElement('button');
      action.className = 'icon-btn';
      action.disabled = to < 0 || to >= order.length;
      action.title = '第 ' + (position + 1) + ' 条' + (offset < 0 ? '上移' : '下移');
      action.setAttribute('aria-label', action.title);
      action.innerHTML = icon(offset < 0 ? 'up' : 'down', 16);
      action.addEventListener('click', () => {
        [order[position], order[to]] = [order[to], order[position]];
        renderRows();
        $('templateRows').children[index].querySelector('.sequence-order button:enabled').focus({ preventScroll:true });
        changed(true);
      });
      controls.append(action);
    }
    el.append(controls);
  }
  function renderRows() {
    const holder = $('templateRows');
    holder.classList.toggle('multi', combined());
    holder.replaceChildren();
    draft.templates.forEach((text, index) => {
      const el = document.createElement('div');
      el.className = 'template-row';
      el.innerHTML = '<div class="template-index">' + String(index + 1).padStart(2,'0') + '</div>' +
        '<textarea rows="2" maxlength="200" placeholder="请输入招呼语" aria-label="模板 ' + (index+1) + '"></textarea>' +
        '<button class="icon-btn" aria-label="删除模板 ' + (index+1) + '" title="删除模板">' + icon('trash',16) + '</button>';
      const input = el.querySelector('textarea');
      input.value = text;
      input.addEventListener('focus', () => { activeRow = index; });
      input.addEventListener('input', () => { draft.templates[index] = input.value; changed(); });
      const remove = el.querySelector('button');
      remove.disabled = draft.templates.length === 1;
      remove.addEventListener('click', () => {
        if (draft.templates.length < 2) return;
        draft.templates.splice(index, 1);
        if (draft.sequence) draft.sequence = draft.sequence.filter(i => i !== index).map(i => i > index ? i - 1 : i);
        activeRow = Math.min(index, draft.templates.length - 1);
        renderRows();
        rows()[activeRow].focus();
        changed(true);
      });
      if (combined()) selectRow(el, index);
      holder.append(el);
    });
    buttons();
  }
  function render() {
    for (const radio of modes) radio.checked = radio.value === draft.mode;
    const platform = draft.mode === 'platform';
    $('greetProvider').value = draft.provider;
    $('greetAI').hidden = draft.mode !== 'ai';
    $('greetTemplates').hidden = $('greetSelect').hidden = platform;
    $('sequenceOptions').hidden = $('sequenceGuard').hidden = !combined();
    if (combined()) {
      draft.sequence ??= [];
      draft.intervalSeconds ??= 5;
      $('sequenceInterval').value = Number.isFinite(draft.intervalSeconds) ? draft.intervalSeconds : '';
      showIntervalHint();
    }
    $('templateTitle').textContent = draft.mode === 'ai' ? '备用模板' : '招呼语模板';
    $('generateGreeting').hidden = $('greetAiLink').hidden = !remote();
    $('providerNote').textContent = remote() ?
      (remoteAvailable ? '点击生成或授权投递时，会将简历片段和 JD 发送给 ' + modelLabel + '，可能产生费用。生成失败时使用备用模板。' :
        '请先打开「AI 配置」设置模型。未配置时将使用备用模板。') :
      '由当前 Agent 根据简历和 JD 撰写。预览可查看本地报告已有的文案。没有可用文案时，使用下方备用模板。';
    platformInfo();
    renderRows();
    return changed(true);
  }
  async function open(jobId) {
    const request = ++loading;
    $('greetModes').disabled = true;
    $('saveGreeting').disabled = $('revertGreeting').disabled = true;
    $('probeGreeting').disabled = true;
    switchRoot.hidden = true;
    const data = await api('greetings');
    if (request !== loading) return;
    if (!dirty()) {
      saved = data.settings;
      draft = structuredClone(saved);
      version = data.version;
    } else if (version !== data.version) {
      alertUser('其他窗口已更改招呼语。你的草稿仍在，点击「还原」可载入最新设置。');
    }
    probe = { status:'unknown' };
    defaults = data.defaults;
    remoteAvailable = data.modelAvailable;
    modelLabel = data.modelLabel;
    apiVersion = data.apiVersion;
    const selected = jobId || examples[Number($('greetExample').value)]?.id;
    examples = data.examples;
    const selector = $('greetExample');
    selector.replaceChildren();
    examples.forEach((job, i) => {
      const prefix = job.hasDraft ? '含 AI 文案 · ' : job.demo ? '回测 · ' : '';
      selector.add(new Option(prefix + [job.title,job.company].filter(Boolean).join(' · '),i));
    });
    selector.add(new Option('示例岗位 · Java 后端工程师', '-1'));
    if (selected) {
      const index = examples.findIndex(item => item.id === selected);
      if (index >= 0) selector.value = String(index);
    }
    $('greetModes').disabled = false;
    $('probeGreeting').disabled = switchAction.pending;
    switchRoot.hidden = false;
    switchAction.reset();
    await render();
  }

  modes.forEach(r => listen(r,'change', () => {
    if (!r.checked) return;
    draft.mode = r.value;
    toast(greetingNotice(draft.mode,draft.provider));
    return render();
  }));
  listen($('greetProvider'),'change', () => {
    draft.provider = $('greetProvider').value;
    toast(greetingNotice(draft.mode,draft.provider));
    return render();
  });
  listen($('greetExample'),'change', () => preview());
  click('generateGreeting', () => preview(true));
  listen($('sequenceInterval'), 'input', () => {
    draft.intervalSeconds = $('sequenceInterval').valueAsNumber;
    showIntervalHint();
    changed();
  });
  click('sequenceExample', () => {
    const list = [...draft.templates];
    const key = s => s.normalize('NFKC').replace(/\s/g, '');
    const order = pair.map(part => {
      const previous = list.findIndex(s => key(s) === key(part));
      return previous >= 0 ? previous : list.push(part) - 1;
    });
    if (list.length > 20) return alertUser('模板库最多 20 条，请先删除不用的模板');
    draft.templates = list;
    draft.sequence = order;
    renderRows();
    changed(true);
    $('templateRows').children[order[0]].scrollIntoView({ block:'nearest' });
  });
  click('addTemplate', () => {
    if (draft.templates.length >= 20) return;
    activeRow = draft.templates.push('') - 1;
    renderRows();
    rows()[activeRow].focus();
    changed();
  });
  for (const button of document.querySelectorAll('[data-var]')) {
    button.addEventListener('click', () => {
      const field = rows()[activeRow] || rows()[0];
      const token = '{' + button.dataset.var + '}';
      if (field.value.length - field.selectionEnd + field.selectionStart + token.length > 200) return toast('模板最多 200 字');
      field.setRangeText(token, field.selectionStart, field.selectionEnd, 'end');
      field.focus();
      field.dispatchEvent(new Event('input'));
    });
  }
  click('resetTemplates', () => {
    modal('恢复示例模板', '<p>将替换当前草稿中的模板，保存设置后生效。</p>',
      '<button class="btn" id="cancelReset">取消</button><button class="btn primary" id="confirmReset">恢复示例</button>');
    click('cancelReset', closeDialog);
    click('confirmReset', () => {
      closeDialog();
      draft.templates = [...defaults.templates];
      if (draft.sequence) draft.sequence = [];
      activeRow = 0;
      renderRows();
      return changed(true);
    });
  });
  click('copyGreeting', async () => {
    await navigator.clipboard.writeText(copyText);
    toast('已复制招呼语');
  });
  click('probeGreeting', async () => {
    if (switchAction.pending) return;
    const btn = $('probeGreeting');
    btn.disabled = true;
    btn.classList.add('spinning');
    $('greetPlatformState').textContent = '正在检查专用浏览器…';
    try {
      const result = await api('greetings/platform');
      probe = result.status === 'unknown' ? { status:'unavailable' } : result;
    } catch (err) {
      probe = { status:'unavailable' };
      throw err;
    } finally {
      btn.disabled = false;
      btn.classList.remove('spinning');
      switchAction.detected(probe.status === 'off');
      platformInfo();
    }
  });
  click('revertGreeting', async () => {
    draft = structuredClone(saved);
    alertUser();
    await open();
  });
  click('saveGreeting', async () => {
    if (saving || !dirty() || (combined() && !selectionValid())) return;
    saving = true;
    buttons();
    const pending = settings();
    try {
      const result = await api('greetings/save', { settings:pending, version });
      saved = result.settings;
      version = result.version;
      if (JSON.stringify(settings()) === JSON.stringify(pending)) {
        draft = structuredClone(saved);
        // Keep the current preview, including an explicitly generated draft.
        renderRows();
      }
      alertUser();
      toast('招呼语设置已保存，下次授权投递时生效');
    } finally { saving = false; buttons(); }
  });
  window.addEventListener('beforeunload', event => {
    if (dirty()) { event.preventDefault(); event.returnValue = ''; }
  });
  return { open };
}
