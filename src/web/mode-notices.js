import { aiPreset } from './task-keywords.js';
import { typeMode, unfiltered } from './job-types.js';

const presets = { off:'不用 AI', keywords:'AI 扩展搜索词和筛选词（推荐）', jd:'AI 逐岗读 JD', all:'全程 AI', custom:'自定义组合' };
const greetingLabels = { platform:'平台默认', template:'随机模板', sequence:'组合发送', ai:'AI 招呼语' };

export function sequenceGap(seconds) {
  if (seconds === 0) return '间隔 0 秒，确认上一条后立即继续';
  return '至少间隔 ' + seconds + ' 秒';
}

export function sequenceReminder(seconds) {
  if (!Number.isInteger(seconds)) return '请在「招呼语设置」中设置组合消息间隔。';
  return '给同一位 HR 的消息' + sequenceGap(seconds) + '。' +
    (seconds === 0 ? '连续发送可能触发平台限制。' : '请确认消息间隔。');
}

export function greetingNotice(mode, provider = 'api') {
  if (mode === 'platform') return '平台默认只点「立即沟通」。如需自动发消息，请在 BOSS 开启自动招呼。';
  if (mode === 'sequence') return '每位 HR 会收到 2～3 条消息。请在「招呼语设置」中设置消息间隔、核对顺序，并关闭 BOSS 自动招呼。';
  const copy = {
    template:'随机模板每岗发一条，{岗位} 会替换为完整职位标题。',
    ai:provider === 'agent' ? '使用当前 Agent 的文案，缺少文案时用备用模板。' :
      '所选模型会读取岗位标题、JD 和简历片段，可能产生费用。',
  };
  return '请先在「平台自动招呼」中一键关闭 BOSS 自动招呼。' + copy[mode];
}

// Describe the effective settings, including combinations that have no preset.
export function taskNotice(config, pending) {
  if (unfiltered(config.prefs)) {
    return { title:'不筛选 · ' + greetingLabels[config.mode], billable:config.mode === 'ai',
      text:'不按方向、类型、薪资或排除项筛选，也不让 AI 读 JD 判断岗位。可在下方「筛选模式」切回宽松。' + greetingNotice(config.mode) };
  }
  const key = aiPreset(config);
  const extract = config.keywordSource === 'ai', write = config.mode === 'ai';
  const smart = typeMode(config.prefs) === 'smart';
  const live = config.ai || write || smart, billable = live || (extract && pending);
  const parts = [];
  if (extract) parts.push(pending ? '填一个岗位，点下方扩展按钮。AI 一次生成搜索词和筛选词，默认保留原词。' : '按已确认的词搜索和筛选。');
  if (config.ai) parts.push('逐岗发送方向、标题、经验和 JD 片段。');
  else if (smart) parts.push('本地判断方向，仅类型不明时发送标题、经验和 JD 片段给 AI 补判。');
  else if (config.prefs && typeMode(config.prefs) === 'off') parts.push('本地判断方向，不限制招聘类型。');
  else parts.push('用本地规则判断方向和招聘类型。');
  if (write) parts.push('生成招呼语会发送标题、JD 和简历片段。');
  if (billable) parts.push('调用模型可能产生费用。');
  if (!live) parts.push('投递时不调用 AI。');
  parts.push(config.mode === 'platform' ? '如需平台代发，请在 BOSS 开启自动招呼。' :
    '请在投递确认窗口一键关闭 BOSS 自动招呼。' + (config.mode === 'sequence' ? '每位 HR 会收到 2～3 条消息，请核对消息间隔。' : ''));
  const label = key === 'off' && config.searchSources?.includes('ai') ? 'AI 已扩展搜索词 · 本地筛选' : presets[key];
  return { title:label + ' · ' + greetingLabels[config.mode], text:parts.join(''), billable };
}

export function followupNotice(mode, available, modelLabel = '所选模型') {
  return ({
    fixed:'固定模板只使用第一条文案。请预览收件人和内容后再确认。',
    random:'随机模板为每位 HR 选一条，发送内容以预览为准。',
    sequence:'组合发送会向每位选中的 HR 分开发 2～3 条，请核对顺序和间隔。',
    ai:available ? '生成预览时会把岗位、公司和城市发送给 ' + modelLabel + '，可能产生费用。不会发送简历或聊天记录。' :
      '请先打开「AI 配置」设置模型，再使用 AI 跟进。',
  })[mode];
}
