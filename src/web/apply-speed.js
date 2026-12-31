export const speedLabel = speed => speed === 'fast' ? '极速模式' : '普通模式';
export const speedSummary = speed => speed === 'fast' ? '极速模式 · 逐岗核实后立即继续' : '普通模式 · 尝试沟通后间隔 8～15 秒';
export const speedWarning = '极速模式核实结果后立即处理下一岗。给同一位 HR 连发多条消息时，仍按设置的间隔发送。高频操作可能触发安全验证或账号限制。';

export function speedPicker(root) {
  const name = root.id;
  root.classList.add('speed-picker');
  root.setAttribute('aria-describedby',name + 'Hint');
  const choice = (value,detail) => '<label><input type="radio" autocomplete="off" name="' + name +
    '" value="' + value + '"' + (value === 'normal' ? ' checked' : '') + '><span>' +
    speedLabel(value) + '</span><small>' + detail + '</small></label>';
  root.innerHTML = '<legend>投递速度</legend><div>' + choice('normal','间隔 8～15 秒') +
    choice('fast','不额外等待') + '</div><div id="' + name + 'Hint" role="status"></div>';
  const normal = root.querySelector('[value="normal"]');
  const fast = root.querySelector('[value="fast"]');
  function show() {
    root.dataset.speed = fast.checked ? 'fast' : 'normal';
    root.querySelector('[role="status"]').textContent = fast.checked ? speedWarning :
      '仅尝试沟通后等待。查看详情后直接跳过的岗位不等待。';
  }
  root.addEventListener('input',show);
  show();
  return {
    get value() { return fast.checked ? 'fast' : 'normal'; },
    reset() { normal.checked = true; show(); },
  };
}

export function checkPreviewSpeed(requested, approved = 'normal') {
  if (requested !== approved) throw new Error('预览与选择的投递速度不一致，请重启管理台并刷新页面后重试。');
}

function duration(ms) {
  const tenths = Math.round(ms / 100);
  if (ms > 0 && !tenths) return '不足 0.1 秒';
  return (tenths >= 600 ? Math.floor(tenths/600) + ' 分 ' : '') + (tenths%600)/10 + ' 秒';
}
export function timingLabel(timing) {
  return timing ? '处理耗时 ' + duration(timing.processingMs) + ' · 间隔等待 ' + duration(timing.waitingMs) : '';
}
