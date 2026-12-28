// Shared by the local dashboard and server. Pipeline stages never replace
// BOSS delivery receipts or the tracker's deduplication status.
export const stages = {
  applied:'已投递', contacted:'已沟通', resume:'已发简历', assessment:'测评', exam:'笔试',
  interview:'面试中', r1:'一面', r2:'二面', r3:'三面', r4:'四面', r5:'五面', hr:'HR 面',
  waiting:'等待结果', negotiating:'谈薪', offer:'已获 Offer', accepted:'已接受 Offer',
  joined:'已入职', declined:'已拒绝 Offer', failed:'未通过', withdrawn:'主动放弃', closed:'岗位关闭',
};
export const deliveryStates = { pending:'待核实', ignored:'已忽略' };
export function stageName(stage) {
  if (Object.hasOwn(stages,stage)) return stages[stage];
  if (Object.hasOwn(deliveryStates,stage)) return deliveryStates[stage];
  return /^r[1-9]\d?$/.test(stage) ? '第 ' + stage.slice(1) + ' 面' : '';
}
export const isInterview = s => ['interview','hr'].includes(s) || /^r[1-9]\d?$/.test(s);
export const isOffer = s => ['offer','accepted','declined','joined'].includes(s);
export const isClosed = s => ['failed','withdrawn','closed','declined','joined'].includes(s);
export const isDeliveryOnly = s => Object.hasOwn(deliveryStates,s);
export const canFollow = row => !row.archived && ['applied','contacted','resume'].includes(row.stage);
export function stageText(row) {
  return row.stage === 'failed' && row.failedAt ? stageName(row.failedAt) + '未通过' : stageName(row.stage);
}
export function localDay(date = new Date()) {
  if (!Number.isFinite(date.getTime())) return '';
  return [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
}
