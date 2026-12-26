/**
 * Hard filters are preference-driven on purpose: nothing about a job direction,
 * category or seniority is assumed by the code. Every rule below only runs when
 * the user's preferences ask for it, so the same build works for any industry.
 */

import { parseSalary } from './detail.mjs';

export const RECENT_ACTIVE_RE = /刚刚活跃|今日活跃|3日内活跃|在线/;

/**
 * Convert Boss recruiter activity strings (`在线`, `刚刚活跃`, `今日活跃`,
 * `昨日活跃`, `3日内活跃`, `本周活跃`, `本月活跃`, `半年前活跃`) into an upper-bound
 * day count. Returns null when the text is empty or unrecognized.
 */
export function parseActiveDays(activeText) {
  const text = String(activeText || '').trim();
  if (!text) return null;
  if (/^(?:当前|正在)?在线$|刚刚活跃|今日活跃|今天活跃/.test(text)) return 0;
  if (/昨日活跃/.test(text)) return 1;
  const days = text.match(/(\d+)\s*[日天]内活跃/);
  if (days) return parseInt(days[1], 10);
  if (/本周活跃/.test(text)) return 7;
  const weeks = text.match(/(\d+)\s*周内活跃/);
  if (weeks) return parseInt(weeks[1], 10) * 7;
  if (/本月活跃/.test(text)) return 30;
  const months = text.match(/(\d+)\s*个?月内活跃/);
  if (months) return parseInt(months[1], 10) * 30;
  if (/半年/.test(text)) return 180;
  if (/年前活跃|一年/.test(text)) return 365;
  return null;
}

// Search cards may omit the badge. The live detail must confirm any explicit limit.
export function activityReason(job, prefs, final = false) {
  const status = prefs.activeStatus;
  const limit = status === 'today' ? 0 : prefs.activeDays;
  if (!status && !(limit > 0)) return '';
  const text = String(job.activeText || (job.bossOnline === true ? '在线' : '')).trim();
  if (!text) return final ? '详情页未标明招聘者活跃状态' : '';
  if (status === 'online') return /^(?:当前|正在)?在线$/.test(text) ? '' : '招聘者当前未显示在线';
  const days = parseActiveDays(text);
  if (days === null) return '无法核实招聘者活跃状态';
  return days > limit ? '活跃度不足（要求' + (status === 'today' ? '今日活跃' : limit + ' 天内') + '）' : '';
}

/** Monthly CNY lower bound from a salary string such as `8-12K`, `7-10K·13薪`, or `150-200元/天`. */
export function salaryMinFrom(job) {
  if (job && typeof job.salaryMin === 'number') return job.salaryMin;
  return parseSalary(job?.salaryRaw || job?.salary).salaryMin;
}

/**
 * Lower bound of the experience a job asks for, in months. Understands the
 * strings Boss uses (`1-3年`, `3年以上`, `经验不限`, `在校/应届`, `1年以内`).
 * Returns null when the text cannot be parsed — callers must treat null as "unknown".
 */
export function requirementMonths(expText) {
  const text = String(expText || '').trim();
  if (!text) return null;
  if (/经验不限|不限经验|应届|在校/.test(text)) return 0;
  if (/年以内/.test(text)) return 0;
  const range = text.match(/(\d+)\s*[-~～至]\s*(\d+)\s*年/);
  if (range) return parseInt(range[1], 10) * 12;
  const above = text.match(/(\d+)\s*年\s*(以上|及以上|\+)/);
  if (above) return parseInt(above[1], 10) * 12;
  const single = text.match(/^(\d+)\s*年$/);
  if (single) return parseInt(single[1], 10) * 12;
  return null;
}

function includesAny(text, words) {
  if (!Array.isArray(words)) return false;
  return words.some((word) => typeof word === 'string' && word.length > 0 && text.includes(word));
}

function normalizeCity(name) {
  return String(name || '').trim().replace(/市$/, '');
}

export function applyFilters(jobs, prefs = {}) {
  const cities = (prefs.cities || []).map((c) => normalizeCity(typeof c === 'string' ? c : c?.name)).filter(Boolean);
  const floor = prefs.salary?.floor ?? null;
  const ceiling = prefs.salary?.ceiling ?? null;
  const months = prefs.experienceMonths ?? null;
  const kept = [];
  const rejected = [];

  for (const job of jobs || []) {
    const reasons = [];
    const cityText = String(job.city || '');
    const normalizedJobCity = normalizeCity(cityText);
    if (cities.length && !cities.includes('全国') && !cities.some((name) => normalizedJobCity.includes(name) || name.includes(normalizedJobCity) && normalizedJobCity.length > 0)) {
      reasons.push(`城市不符: ${cityText || '未知'}`);
    }

    const salaryMin = salaryMinFrom(job);
    if (prefs.salary?.mode === 'overlap') {
      const max = job.salaryMax ?? parseSalary(job.salaryRaw || job.salary).salaryMax;
      if (max !== null && floor !== null && max < floor) reasons.push(`薪资上限 ${max} 低于 ${floor}`);
      if (salaryMin !== null && ceiling !== null && salaryMin > ceiling) reasons.push(`薪资下限 ${salaryMin} 高于 ${ceiling}`);
    } else {
      if (salaryMin !== null && floor !== null && salaryMin < floor) {
        reasons.push(`薪资下限 ${salaryMin} 低于 ${floor}`);
      }
      if (salaryMin !== null && ceiling !== null && salaryMin >= ceiling) {
        reasons.push(`薪资下限 ${salaryMin} 达到上限 ${ceiling}`);
      }
    }

    if (months !== null) {
      const required = requirementMonths(job.exp);
      if (required !== null && required > months) {
        reasons.push(`经验要求偏高: 要求 ${job.exp || '未知'}，用户 ${months} 个月`);
      }
    }

    const inactive = activityReason(job,prefs);
    if (inactive) reasons.push(inactive);

    const title = String(job.title || '');
    const jd = String(job.jd || '');

    if (includesAny(title, prefs.excludeTitles)) {
      reasons.push('命中排除岗位');
    }

    const titleTags = `${title} ${(job.tags || []).join(' ')}`;
    if (includesAny(titleTags, prefs.excludeCategories)) {
      reasons.push('命中排除类目');
    }
    if (includesAny(titleTags, prefs.avoid)) {
      reasons.push('命中排除词');
    }
    if (includesAny(jd, prefs.excludeJdKeywords)) {
      reasons.push('命中排除 JD 关键词');
    }

    if (reasons.length) rejected.push({ job, reasons });
    else kept.push(job);
  }

  return { kept, rejected };
}
