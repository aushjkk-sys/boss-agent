// Both editors use the same fields. Keep the old category list editable when
// present, without asking new users to enter two identical title/tag rules.
export const exclusions = [
  ['excludeKeywords', 'taskExcludeKeywords', '通用关键词', '标题、标签或职位描述包含任意一个词就跳过'],
  ['excludeCompanies', 'taskCompanies', '公司名称', '公司简称或全名中的文字'],
  ['excludeLocations', 'taskLocations', '工作地点', '例如 上海、余杭区、张江'],
  ['excludeTitles', 'taskTitles', '仅岗位标题', '例如 销售、助理'],
  ['excludeJdKeywords', 'taskJd', '仅职位描述（JD）', '例如 长期出差、需要轮岗'],
  ['avoid', 'taskAvoid', '标题或标签', '例如 电话客服、夜班'],
  ['excludeIndustries', 'taskIndustries', '公司行业', '例如 教育培训、房地产'],
  ['excludeCategories', 'taskCategories', '旧版排除类目（标题或标签）', '保留旧版设置，清空即可移除'],
];

export function exclusionEditor(root, split, task = false) {
  const fields = root.querySelector('.exclusion-fields');
  const inputs = new Map();
  for (const [key, taskId, label, example] of exclusions) {
    const id = task ? taskId : key;
    const group = document.createElement('div');
    group.className = 'field';
    const caption = document.createElement('label');
    caption.htmlFor = id;
    caption.textContent = label;
    const input = document.createElement('input');
    input.id = id;
    input.placeholder = example;
    input.autocomplete = 'off';
    group.append(caption, input);
    fields.append(group);
    inputs.set(key, input);
  }
  const generic = inputs.get('excludeKeywords');
  const shortcuts = document.createElement('div');
  shortcuts.className = 'exclusion-shortcuts';
  generic.after(shortcuts);
  const read = () => Object.fromEntries([...inputs].map(([key, input]) => [key, split(input.value)]));
  function refresh() {
    const values = read();
    const count = Object.values(values).flat().length;
    root.querySelector('summary span').textContent = count ? '已设置 ' + count + ' 个词' : '未设置';
    root.classList.toggle('has-exclusions', count > 0);
    for (const button of shortcuts.children) {
      button.setAttribute('aria-pressed', String(values.excludeKeywords.includes(button.textContent)));
    }
  }
  for (const word of ['外包', '驻场', '单休', '夜班', '销售', '培训']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = word;
    button.addEventListener('click', () => {
      const current = split(generic.value);
      generic.value = (current.includes(word) ? current.filter(item => item !== word) : [...current, word]).join('，');
      generic.dispatchEvent(new Event('input', { bubbles:true }));
    });
    shortcuts.append(button);
  }
  root.addEventListener('input', refresh);
  function fill(prefs) {
    for (const [key, input] of inputs) input.value = (prefs[key] || []).join('，');
    inputs.get('excludeCategories').parentElement.hidden = !prefs.excludeCategories?.length;
    refresh();
  }
  return { read, fill };
}
