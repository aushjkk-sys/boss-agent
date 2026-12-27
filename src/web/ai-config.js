const $ = id => document.getElementById(id);
const presets = {
  official:'首次使用只需粘贴密钥，测试成功后点击「保存配置」。',
  custom:'使用兼容 OpenAI Chat Completions 的服务。按服务商提供的地址、密钥和模型名称填写。',
  local:'先启动本机模型服务。默认使用 Ollama 的本机地址，请填写已安装的模型名称。',
};
const localBase = 'http://127.0.0.1:11434/v1';

function parseAddress() {
  try {
    const url = new URL($('aiBaseUrl').value.trim());
    const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash ||
        (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) return null;
    const baseUrl = url.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '').replace(/\/+$/, '');
    return { baseUrl, local };
  } catch { return null; }
}

export function createAiPanel({ api, click, listen, modal, closeDialog, toast, alertUser, onError }) {
  const buttons = [...document.querySelectorAll('[data-ai-preset]')];
  let saved, defaults, preset, revision = 0, busy = false;
  function status(text = '', kind = '') {
    $('aiResult').hidden = !text;
    $('aiResult').dataset.kind = kind;
    $('aiResult').textContent = text;
  }
  function update() {
    const address = parseAddress();
    const same = address?.baseUrl === saved.baseUrl;
    const keep = same && saved.hasKey && !$('aiClearKey').checked;
    const changed = !same || $('aiModel').value.trim() !== saved.model ||
      Number($('aiTimeout').value) !== saved.timeoutSeconds || !!$('aiKey').value || $('aiClearKey').checked;
    for (const button of buttons) button.setAttribute('aria-pressed',String(button.dataset.aiPreset === preset));
    $('aiPresetHelp').textContent = presets[preset];
    $('aiGetKey').hidden = preset !== 'official';
    $('aiUrlField').hidden = preset === 'official';
    $('aiKeyState').textContent = keep ? (saved.keySource === 'environment' ? '已从环境变量读取' : '已保存在本机') :
      address?.local ? '本机可留空' : '必填';
    $('aiKey').placeholder = keep ? '留空沿用原密钥，填写可替换' : address?.local ? '不需要密钥时留空' : '粘贴 API Key';
    $('aiKeyHelp').textContent = !same && saved.hasKey ? '已切换地址，原密钥不会发送到新地址。' :
      keep ? '管理台不会回显已有密钥。' : '密钥只用于请求下方接口，请勿粘贴到模型名称或地址中。';
    $('aiClearRow').hidden = !(address?.local && same && saved.hasKey);
    $('aiKey').disabled = $('aiClearKey').checked;
    $('aiEndpoint').textContent = address ? '请求地址　' + address.baseUrl + '/chat/completions' : '请输入有效的 HTTPS 地址或本机 HTTP 地址';
    $('aiState').textContent = saved.error ? '配置异常' : changed ? '未保存' :
      !saved.available ? '未配置' : saved.source === 'file' ? '已保存' : '来自环境变量';
    $('aiState').dataset.ready = String(!changed && saved.available);
    $('aiFields').disabled = busy || !!saved.error;
    $('aiSave').disabled = busy || !!saved.error || !changed;
    $('aiTest').disabled = busy || !!saved.error;
    $('aiReset').disabled = busy || saved.source === 'environment';
  }
  function fill(data) {
    saved = data;
    defaults = data.defaults ?? defaults;
    $('aiKey').value = '';
    $('aiClearKey').checked = false;
    $('aiBaseUrl').value = data.baseUrl;
    $('aiModel').value = data.model;
    $('aiTimeout').value = data.timeoutSeconds;
    preset = data.baseUrl === defaults.baseUrl ? 'official' : parseAddress()?.local ? 'local' : 'custom';
    status(data.error || '', 'error');
    if (data.error) alertUser({title:'AI 配置无法读取',detail:data.error});
    update();
  }
  function choose(next) {
    if (!saved || preset === next) return;
    preset = next;
    alertUser();
    const sameSaved = (next === 'official' && saved.baseUrl === defaults.baseUrl) ||
      (next === 'local' && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(saved.baseUrl)) ||
      (next === 'custom' && saved.baseUrl !== defaults.baseUrl && !/^http:/.test(saved.baseUrl));
    $('aiBaseUrl').value = sameSaved ? saved.baseUrl : next === 'official' ? defaults.baseUrl : next === 'local' ? localBase : '';
    $('aiModel').value = sameSaved ? saved.model : next === 'official' ? defaults.model : '';
    $('aiKey').value = '';
    $('aiClearKey').checked = false;
    status();
    update();
    $(next === 'official' ? 'aiKey' : next === 'local' ? 'aiModel' : 'aiBaseUrl').focus();
  }
  async function submit(action) {
    if (busy || !saved) return;
    if (action !== 'reset') {
      const address = parseAddress();
      const missing = !address ? ['aiBaseUrl','请填写完整的 HTTPS 地址，本机服务也可使用 HTTP。'] :
        !address.local && !$('aiKey').value.trim() && !(saved.hasKey && saved.baseUrl === address.baseUrl) ?
          ['aiKey','请粘贴此接口的 API 密钥。'] :
        !$('aiModel').value.trim() ? ['aiModel','请填写模型名称。'] :
        !$('aiTimeout').value || !$('aiTimeout').validity.valid ? ['aiTimeout','请填写 5 到 180 之间的整数秒数。'] : null;
      if (missing) {
        status(missing[1],'error');
        onError(Object.assign(new Error(missing[1]),{field:missing[0],route:'ai/'+action}));
        return;
      }
    }
    const stamp = revision;
    const data = action === 'reset' ? { version:saved.version, confirm:true } : {
      version:saved.version, baseUrl:$('aiBaseUrl').value.trim(), model:$('aiModel').value.trim(),
      timeoutSeconds:Number($('aiTimeout').value), apiKey:$('aiKey').value.trim(), clearKey:$('aiClearKey').checked,
    };
    busy = true;
    update();
    status(action === 'test' ? '正在向上方接口发送测试文字…' : '正在更新本机配置…');
    try {
      const result = await api('ai/' + action, data);
      if (stamp !== revision) return;
      if (action === 'test') {
        status('连接成功 · ' + result.elapsedMs + ' 毫秒。' + ($('aiState').textContent === '未保存' ? '请点击「保存配置」使修改生效。' : ''), 'ok');
      } else {
        fill(result);
        const message = action === 'reset' ? '已清除本机配置。' + (result.available ? '当前使用环境变量。' : '当前未配置模型。') :
          '配置已保存，后续 AI 请求立即生效。';
        if (!result.error) status(message,'ok');
        toast(message);
      }
    } catch (error) {
      if (stamp === revision) {
        status(error.message,'error');
        onError(error);
      }
    } finally {
      if (stamp === revision) { busy = false; update(); }
    }
  }
  for (const button of buttons) listen(button,'click',() => choose(button.dataset.aiPreset));
  listen($('aiFields'),'input', event => {
    if (!saved) return;
    alertUser();
    status();
    if (event.target === $('aiBaseUrl')) {
      if ($('aiKey').value) status('接口地址已修改，请重新填写对应密钥。');
      $('aiKey').value = '';
      $('aiClearKey').checked = false;
    }
    if ($('aiClearKey').checked) $('aiKey').value = '';
    update();
  });
  click('aiTest',() => submit('test'));
  click('aiSave',() => submit('save'));
  click('aiReset',() => {
    modal('清除本机 AI 配置', '<p>将删除本机保存的接口、模型和密钥。若启动时设置了环境变量，将自动恢复使用它们。此操作不会撤销服务商的密钥。</p>',
      '<button id="aiCancelReset" class="btn">取消</button><button id="aiConfirmReset" class="btn primary">确认清除</button>');
    click('aiCancelReset',closeDialog);
    click('aiConfirmReset',() => { closeDialog(); return submit('reset'); });
  });
  const leave = () => { revision++; $('aiKey').value = ''; saved = null; };
  window.addEventListener('pagehide',leave);
  return { leave, async open() {
    const stamp = ++revision;
    busy = false;
    $('aiKey').value = '';
    $('aiState').textContent = '读取中';
    $('aiFields').disabled = $('aiTest').disabled = $('aiSave').disabled = $('aiReset').disabled = true;
    status();
    const data = await api('ai/config');
    if (stamp === revision) fill(data);
  } };
}
