import { icon } from './icons.js';

const $ = id => document.getElementById(id);
const labels = { platform:'BOSS 平台', template:'随机模板', fallback:'备用模板', ai:'AI 文案' };
const modes = [...document.querySelectorAll('input[name="greetMode"]')];

export function createGreetingPanel({ api, toast, alertUser, listen, click, modal, closeDialog }) {
  let saved, draft, version, defaults, examples = [], remoteAvailable = false;
  let probe = { status:'unknown' }, activeRow = 0, timer, sequence = 0, loading = 0, saving = false;
  let copyText = '';
  function settings() {
    const data = structuredClone(draft);
    return data;
  }
  const dirty = () => saved && JSON.stringify(saved) !== JSON.stringify(settings());
  const rows = () => [...$('templateRows').querySelectorAll('textarea')];
  const remote = () => draft.mode === 'ai' && draft.provider === 'deepseek';
  function buttons() {
    $('saveGreeting').disabled = saving || !dirty();
    $('revertGreeting').disabled = saving || !dirty();
    $('addTemplate').disabled = draft.templates.length >= 20;
    $('templateCount').textContent = draft.templates.length + ' / 20';
  }
  function message(text, source, note = '', canCopy = false) {
    const holder = $('greetText');
    holder.replaceChildren();
    copyText = text;
    const bubble = document.createElement('div');
    bubble.className = 'greet-bubble';
    bubble.textContent = text;
    holder.append(bubble);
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
      '投递时只点击一次「立即沟通」，不再发送额外消息。请在 BOSS 网页端选择要使用的招呼语。' :
      '请在 BOSS 网页端关闭「启用招呼语」。每次投递前会重新检测，开启或无法确认时暂停沟通。只有原岗位出现空白招呼框时才会发送。';
    if (platform) {
      const hint = status === 'off' ? '平台自动招呼已关闭，当前模式不会代发文案。' :
        status === 'unavailable' ? '请在专用浏览器登录 BOSS 后重新检测。' : '点击「检测开关」查看平台当前的招呼语示例。';
      message(probe.sample || hint, probe.sample ? 'BOSS 模板示例' : '由平台决定文案',
        probe.sample ? '示例中的学校、学历或职位由 BOSS 在沟通时替换。' : '');
    }
  }
  async function preview(generate = false) {
    clearTimeout(timer);
    const seq = ++sequence;
    if (draft.mode === 'platform') { platformInfo(); return; }
    const item = examples[Number($('greetExample').value)];
    $('generateGreeting').disabled = generate || !remoteAvailable || !item?.hasJd;
    if (generate) message('正在根据简历和职位描述撰写…', 'AI 生成中');
    try {
      const data = await api('greetings/preview', { settings:settings(), id:item?.id, source:item?.source, generate });
      if (seq !== sequence) return;
      const note = remote() && !generate && !item?.hasJd ? '请先在岗位详情读取完整 JD，再生成预览。' :
        data.note || (data.source === 'ai' && !remote() ? '来自所选岗位的本地 AI 报告，仅用于预览。' :
          data.source === 'template' ? '同一岗位和模板列表会选中同一条。' : '');
      message(data.text, labels[data.source] + ' · ' + [...data.text].length + ' 字', note, true);
    } catch (err) {
      if (seq === sequence) message('暂时无法预览', '请检查文案', err.message);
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
  function renderRows() {
    const holder = $('templateRows');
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
        activeRow = Math.min(index, draft.templates.length - 1);
        renderRows();
        rows()[activeRow].focus();
        changed(true);
      });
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
    $('templateTitle').textContent = draft.mode === 'ai' ? '备用模板' : '招呼语模板';
    $('generateGreeting').hidden = !remote();
    $('providerNote').textContent = remote() ?
      (remoteAvailable ? '已检测到服务端密钥。' : '未检测到 DEEPSEEK_API_KEY，将使用备用模板。') +
      '点击生成或授权投递时，会将简历片段和 JD 发送给 DeepSeek，可能产生费用。生成失败时才使用备用模板。' :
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
    $('greetModes').disabled = $('probeGreeting').disabled = false;
    await render();
  }

  modes.forEach(r => listen(r,'change', () => { if (r.checked) { draft.mode = r.value; return render(); } }));
  listen($('greetProvider'),'change', () => { draft.provider = $('greetProvider').value; return render(); });
  listen($('greetExample'),'change', () => preview());
  click('generateGreeting', () => preview(true));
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
      platformInfo();
    }
  });
  click('revertGreeting', async () => {
    draft = structuredClone(saved);
    alertUser();
    await open();
  });
  click('saveGreeting', async () => {
    if (saving || !dirty()) return;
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
