const $ = id => document.getElementById(id);
const labels = { online:'仅在线', today:'今日活跃（含在线）' };
const days = ['3','7','30'];

export function activityLabel(prefs) {
  return labels[prefs.activeStatus] || (prefs.activeDays ? prefs.activeDays + ' 天内活跃' : '不限');
}

export function activityPicker(selectId, inputId) {
  const select = $(selectId), input = $(inputId);
  for (const [value,text] of [['','不限'],...Object.entries(labels),
    ...days.map(day => [day,day+' 天内活跃']),['custom','自定义天数']]) select.add(new Option(text,value));
  function toggle() {
    input.hidden = input.disabled = select.value !== 'custom';
    input.required = !input.disabled;
  }
  select.addEventListener('input',toggle);
  return {
    fill(p) {
      const value = String(p.activeDays || '');
      select.value = p.activeStatus || (value && !days.includes(value) ? 'custom' : value);
      input.value = select.value === 'custom' ? value : '';
      toggle();
    },
    read() {
      const value = select.value;
      const activeDays = value === 'custom' ? input.valueAsNumber : days.includes(value) ? Number(value) : null;
      return { activeStatus:labels[value] ? value : '', activeDays };
    },
  };
}
