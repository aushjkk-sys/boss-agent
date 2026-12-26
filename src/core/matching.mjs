import { applyFilters } from './filter.mjs';

export const JOB_TYPES = ['实习', '校招', '秋招', '春招', '社招'];
const text = value => typeof value === 'string' && value.trim() !== '';
const key = value => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

// A missing policy is the original score-based workflow. Broad matching is
// deliberately explicit so an old report cannot silently change its meaning.
export function matchingPolicy(options, prefs = {}) {
  if (options === undefined || options?.mode === 'scored') return undefined;
  if (options?.mode !== 'broad') throw new Error('匹配模式应为 broad 或 scored');
  const directions = options.directions ?? prefs.directions ?? [];
  const jobTypes = options.jobTypes ?? prefs.jobTypes ?? [];
  if (!Array.isArray(directions) || !directions.length || !directions.every(text)) {
    throw new Error('海投需要明确的岗位方向');
  }
  if (!Array.isArray(jobTypes) || !jobTypes.every(t => JOB_TYPES.includes(t))) {
    throw new Error('招聘类型应为实习、校招、秋招、春招或社招');
  }
  return { mode: 'broad', directions: [...new Set(directions.map(d => d.trim()))], jobTypes: [...new Set(jobTypes)] };
}

// Historical experienceMonths describes the candidate, not an instruction to
// discard jobs. Only an explicit maximum on required experience is a filter.
export function filterPrefs(prefs, matching) {
  if (matching?.mode !== 'broad') return prefs;
  const months = prefs.maxRequiredMonths ?? null;
  if (months !== null && (!Number.isFinite(months) || months < 0)) {
    throw new Error('岗位经验上限无效');
  }
  return { ...prefs, experienceMonths: months };
}

// The host reads the JD and classifies duties. No keyword dictionary, CV data,
// score or recruiter requirements are used to infer a candidate's wishes.
export function broadDecision(ev, matching) {
  if (!Array.isArray(ev?.matchedDirections) || !ev.matchedDirections.every(text) ||
      !ev.matchedDirections.some(d => matching.directions.some(target => key(d) === key(target)))) {
    return '岗位方向不符或未识别';
  }
  const types = ev.jobTypes ?? [];
  if (!Array.isArray(types) || !types.every(t => JOB_TYPES.includes(t))) return '招聘类型标注无效';
  const accepted = matching.jobTypes;
  if (accepted.length && !types.some(t => accepted.includes(t) ||
      (accepted.includes('校招') && ['秋招', '春招'].includes(t)))) return '招聘类型不符或未识别';
  if (!text(ev.reason)) return '缺少岗位方向依据';
  if (ev.shouldApply !== true) return '评估未明确同意投递';
  return '';
}

export function broadExclusion(job, ev, matching, prefs) {
  if (!text(job.id) || job.valid === false || !text(job.jd) || !text(job.title)) return '缺少有效岗位详情';
  const { rejected } = applyFilters([job], filterPrefs(prefs, matching));
  return rejected[0]?.reasons.join('，') || broadDecision(ev, matching);
}

export function assertExecutable(payload) {
  if (payload?.simulationOnly === true || Object.values(payload?.evaluation || {}).some(ev => ev?.simulationOnly === true)) {
    throw new Error('回测清单仅供预演，不能用于真实沟通');
  }
}

// A preview can reuse its own settings. Widening a real run must be explicit
// in the caller's arguments, never triggered by an input file alone.
export function planMatching(payload, requested, confirmed) {
  if (confirmed) {
    assertExecutable(payload);
    if (payload?.matching?.mode === 'broad' && requested?.mode !== 'broad') {
      throw new Error('海投清单需要明确指定 broad 模式才能执行');
    }
  }
  if (requested?.mode === 'broad' && payload?.matching?.mode === 'broad') {
    return { ...payload.matching, ...requested };
  }
  return requested ?? payload?.matching;
}
