import { isClosed, isInterview, isDeliveryOnly, isOffer, stageName, stageText } from '../core/workbench-model.mjs';

export const scopes = {
  all:['全部记录','layers',() => true],
  next:['有安排','history',r => !!(r.nextAt || r.nextAction)],
  interviews:['面试中','message',r => isInterview(r.stage)],
  offers:['已获 Offer','check',r => isOffer(r.stage)],
  failed:['未通过','x',r => r.stage === 'failed'],
  archived:['已归档','file',r => r.archived],
};

export const originName = row => row.manual ? '手动添加' : row.imported ? '历史同步' : '自动收录';
export function scoped(rows,scope) {
  return rows.filter(row => !!row.archived === (scope === 'archived') && scopes[scope][2](row));
}
export function searchable(row) {
  return [row.title,row.company,row.city,row.salary,row.channel,row.reason,row.note,row.nextAction,
    row.jobType,stageText(row)].join(' ').toLowerCase();
}
export function filterRows(rows,{scope='all',query='',channel,stage,jobType,origin,from,until,sort}) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const selected = scoped(rows,scope).filter(row => {
    if (channel && channel !== row.channel || jobType && jobType !== row.jobType) return false;
    if (origin && origin !== (row.manual ? 'manual' : row.imported ? 'imported' : 'boss')) return false;
    if (stage === 'active' ? isClosed(row.stage) || isDeliveryOnly(row.stage) :
      stage === 'done' ? !isClosed(row.stage) : stage && row.stage !== stage) return false;
    if ((from || until) && (!row.appliedOn || (from && row.appliedOn < from) || (until && row.appliedOn > until))) return false;
    if (!words.length) return true;
    const haystack = searchable(row);
    return words.every(word => haystack.includes(word));
  });
  if (sort === 'next') selected.sort((a,b)=>Number(!a.nextAt)-Number(!b.nextAt) || (a.nextAt || '').localeCompare(b.nextAt || ''));
  if (sort === 'applied') selected.sort((a,b)=>(b.appliedOn || '').localeCompare(a.appliedOn || ''));
  if (sort === 'oldest') selected.sort((a,b)=>(a.appliedOn || '9999').localeCompare(b.appliedOn || '9999'));
  return selected;
}

function counts(values) {
  const map = new Map();
  for (const value of values) map.set(value,(map.get(value) || 0) + 1);
  return [...map].sort((a,b) => b[1]-a[1]);
}
export function insights(rows) {
  const confirmed = rows.filter(r => !isDeliveryOnly(r.stage));
  const failed = confirmed.filter(r => r.stage === 'failed');
  const interviews = confirmed.filter(r => r.reachedInterview ?? reachedInterview(r));
  const offers = confirmed.filter(r => r.reachedOffer ?? reachedOffer(r));
  const channels = counts(confirmed.map(r=>r.channel));
  return { total:confirmed.length, interviews:interviews.length, offers:offers.length, channels,
    reasons:counts(failed.map(r=>r.reason)), failedStages:counts(failed.map(r=>stageName(r.failedAt) || '未注明环节')) };
}

export const reachedInterview = r=>[r.stage,r.failedAt,r.status,...r.events.map(e=>e.stage)].some(isInterview);
export const reachedOffer = r=>isOffer(r.stage) || r.events.some(e=>isOffer(e.stage));

export function workbenchCsv(rows) {
  const escapeCell = v => {
    let text = String(v ?? '');
    if (/^\s*[=+\-@]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"','""') + '"';
  };
  const data = [['公司','岗位','渠道','来源','岗位性质','投递日期','工作地点','薪资','当前进度','未通过环节','未通过原因',
    '下次安排时间','下次安排','备注与复盘','岗位链接','归档','最近更新','组合消息已确认','组合消息计划'],
    ...rows.map(r=>[r.company,r.title,r.channel,originName(r),r.jobType,r.appliedOn,r.city,r.salary,
      stageName(r.stage),stageName(r.failedAt),r.reason,r.nextAt?.replace('T',' '),r.nextAction,r.note,r.url,
      r.archived?'是':'否',r.updatedAt,r.greetingProgress?.confirmed,r.greetingProgress?.total])];
  return '\ufeff' + data.map(cells => cells.map(escapeCell).join(',')).join('\r\n');
}
