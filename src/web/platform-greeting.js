// Each confirmation window owns its controls. A late response must never enable
// the start button of another preview or replace a user's edits.
export function platformAction() {
  return '<div class="platform-action">' +
    '<div><button type="button" class="btn" data-disable-greeting>一键关闭 BOSS 自动招呼</button>' +
    '<span role="status" data-disable-result></span></div>' +
    '<small>修改当前 BOSS 账号，手动沟通也受影响。任务结束后仍保持关闭，可在 BOSS 设置中重新开启。</small></div>';
}

export function wirePlatformAction(root, { api, scope, controls = [], onState, onError, clearError }) {
  const button = root.querySelector('[data-disable-greeting]');
  if (!button) return;
  const status = root.querySelector('[data-disable-result]');
  const label = button.textContent;
  let pending = false;
  button.addEventListener('click', async () => {
    if (pending || button.disabled || controls.some(el => el.disabled)) return;
    pending = true;
    clearError?.();
    button.disabled = true;
    for (const el of controls) el.disabled = true;
    status.textContent = '正在检测并核对关闭结果…';
    status.dataset.state = 'busy';
    try {
      const result = await api('greetings/disable', { ...scope, confirm:true });
      if (!button.isConnected) return;
      if (result?.status !== 'off') throw new Error('未确认关闭，请先检测 BOSS 自动招呼开关');
      button.textContent = 'BOSS 自动招呼已关闭';
      status.textContent = result.changed ? '已重新打开设置并核实' : '原本已关闭，未改动';
      status.dataset.state = 'off';
      onState?.({status:'off'});
    } catch (err) {
      if (!button.isConnected) return;
      button.disabled = false;
      status.textContent = '未确认关闭，请核对开关';
      status.dataset.state = 'error';
      onState?.({status:'unavailable'});
      onError(err);
    } finally {
      pending = false;
      for (const el of controls) if (el.isConnected) el.disabled = false;
    }
  });
  return {
    reset() {
      if (pending) return;
      button.textContent = label;
      button.disabled = false;
      status.textContent = '';
    },
    detected(off) {
      if (pending) return;
      button.disabled = off;
      button.textContent = off ? 'BOSS 自动招呼已关闭' : label;
      status.textContent = '';
    },
    get pending() { return pending; },
  };
}
