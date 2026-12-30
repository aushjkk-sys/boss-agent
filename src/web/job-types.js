// Shared by the dashboard, local preview and both Web application paths.
export const TYPE_MODES = Object.freeze({
  loose:'宽松', strict:'严格', smart:'智能补判', off:'不限制',
});
export const DEFAULT_TYPE_MODE = 'loose';
export const TYPE_CONFLICT = '招聘类型不符';
export const TYPE_UNKNOWN = '招聘类型未标明';

// Only explicit recruiting labels count here. 在校/应届 is also the
// platform's generic experience field for internship-only listings.
export function combinedHiringTypes(job) {
  if (!/实习/.test(job?.title)) return [];
  const text = [job.title,...(job.tags || [])].join(' ');
  const campus = [];
  if (/校招|校园招聘/.test(text)) campus.push('校招');
  if (/春招|春季招聘/.test(text)) campus.push('春招');
  if (/秋招|秋季招聘/.test(text)) campus.push('秋招');
  return campus.length ? ['实习',...campus] : [];
}

export function typeMode(prefs) {
  return prefs?.jobTypes?.length ? prefs.jobTypeMode ?? DEFAULT_TYPE_MODE : 'off';
}

export function typeReason(prefs, types, afterAI = false) {
  const mode = typeMode(prefs);
  if (mode === 'off') return '';
  if (!types.length) return mode === 'strict' || (mode === 'smart' && afterAI) ? TYPE_UNKNOWN : '';
  return types.some(t => prefs.jobTypes.includes(t) ||
    (prefs.jobTypes.includes('校招') && ['春招','秋招'].includes(t))) ? '' : TYPE_CONFLICT;
}

export function typeModeHint(prefs, fullAI = false) {
  const mode = prefs.jobTypeMode ?? DEFAULT_TYPE_MODE;
  if (mode === 'off') return '忽略招聘类型，岗位方向、城市和其他筛选条件仍生效。';
  const text = {
    loose:'明确冲突才筛除。未标明招聘类型的岗位也会保留。',
    strict:'只保留符合所选类型的岗位。未标明类型也会筛除。',
    smart:fullAI ? '复用逐岗读 JD 的结果，不重复调用。仍无法确认类型时跳过。' :
      '仅在投递前把类型不明的岗位标题、经验和 JD 片段发给 AI。仍无法确认时跳过，可能产生费用。',
  }[mode];
  return prefs.jobTypes?.length ? text : '当前不限类型。选择招聘类型后，' + ({
    loose:'只筛除明确冲突的岗位。', strict:'未标明类型的岗位也会被筛除。', smart:'才会启用 AI 补判。',
  })[mode];
}

export function typeSummary(prefs) {
  const mode = typeMode(prefs);
  return mode === 'off' ? '不限制' : prefs.jobTypes.join('、') + ' · ' + TYPE_MODES[mode];
}

export function setupTypePicker(select) {
  for (const [key,label] of Object.entries(TYPE_MODES)) {
    const suffix = key === DEFAULT_TYPE_MODE ? '（默认）' : key === 'smart' ? ' · AI' : '';
    select.add(new Option(label + suffix, key));
  }
}

export function showTypePolicy(prefs, hint, buttons, { fullAI = false, available = true } = {}) {
  const missing = typeMode(prefs) === 'smart' && !available;
  hint.textContent = missing ? '请先在「AI 配置」中设置模型，或切换到宽松模式。' : typeModeHint(prefs, fullAI);
  hint.dataset.warn = String(missing);
  for (const button of buttons.children) button.disabled = prefs.jobTypeMode === 'off';
}
