import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { dataDir, prefsFile } from '../core/paths.mjs';
import { DEFAULT_PREFS, loadPrefs, savePrefs } from '../core/prefs.mjs';
import { JOB_TYPES, broadDecision, filterPrefs } from '../core/matching.mjs';
import { applyFilters, salaryMinFrom } from '../core/filter.mjs';
import { EXCLUSION_KEYS } from '../core/exclusions.mjs';
import { readCityCache } from '../core/city.mjs';
import { getDailyUsage } from '../core/safety.mjs';
import { trackedHistory, loadTracker } from '../core/tracker.mjs';
import { combinedHiringTypes, DEFAULT_TYPE_MODE, TYPE_MODES, typeMode, typeReason, unfiltered } from './job-types.js';

export class InputError extends Error {}
const unique = values => [...new Set(values.filter(Boolean))];
const str = value => typeof value === 'string' ? value.trim() : '';
const key = value => str(value).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const stringList = values => Array.isArray(values) ? unique(values.map(str)) : [];
const check = (ok, msg) => { if (!ok) throw new InputError(msg); };
const fields = ['directions', 'cities', 'jobTypes', 'keywords', ...EXCLUSION_KEYS];

function current(env) {
  let damaged = false;
  const value = loadPrefs(env, { warn: () => { damaged = true; } });
  if (!value || typeof value !== 'object' || Array.isArray(value)) damaged = true;
  return { prefs: { ...DEFAULT_PREFS, ...value }, damaged };
}

export function editable(prefs, catalog = []) {
  const out = {};
  for (const field of fields) out[field] = stringList(prefs[field]);
  if (Array.isArray(prefs.cities)) {
    out.cities = unique(prefs.cities.map(c => str(c) || str(c?.name) ||
      catalog.find(item => item.code === String(c?.code))?.name || str(c?.code)));
  }
  const { floor = null, ceiling = null, mode } = prefs.salary || {};
  return { ...out, jobTypeMode:prefs.jobTypeMode ?? DEFAULT_TYPE_MODE,
    salary: { floor, ceiling, mode: mode === 'overlap' ? 'overlap' : 'floor' },
    maxRequiredMonths: prefs.maxRequiredMonths ?? null, activeDays: prefs.activeDays ?? null,
    ...(prefs.activeStatus ? {activeStatus:prefs.activeStatus} : {}) };
}

export function validatePrefs(data) {
  check(data && typeof data === 'object' && !Array.isArray(data), '请检查筛选条件');
  const clean = {};
  for (const field of fields) {
    const arr = data[field] ?? [];
    check(Array.isArray(arr) && arr.length <= 60 && arr.every(s => str(s) && s.length <= 100), '每项最多 60 个词，每个词限 100 个字符');
    clean[field] = stringList(arr);
  }
  check(clean.jobTypes.every(t => JOB_TYPES.includes(t)), '招聘类型无效');
  clean.jobTypeMode = data.jobTypeMode === undefined ? DEFAULT_TYPE_MODE : data.jobTypeMode;
  check(typeof clean.jobTypeMode === 'string' && Object.hasOwn(TYPE_MODES,clean.jobTypeMode), '招聘类型筛选模式无效');
  check(['','online','today'].includes(data.activeStatus ?? ''), '招聘者活跃状态无效');
  check(!data.activeStatus || data.activeDays == null, '请只选择一种活跃范围');
  if (data.activeStatus) clean.activeStatus = data.activeStatus;
  const { floor = null, ceiling = null, mode = 'floor' } = data.salary || {};
  check(['floor', 'overlap'].includes(mode), '薪资匹配方式无效');
  for (const n of [floor, ceiling, data.activeDays ?? null, data.maxRequiredMonths ?? null]) {
    check(n === null || (Number.isSafeInteger(n) && n >= 0 && n <= 100000000), '薪资和筛选项需为有效的非负数字');
  }
  check(floor === null || ceiling === null || (mode === 'floor' ? ceiling > floor : ceiling >= floor),
    mode === 'floor' ? '按起薪筛选时，最高值需大于最低值' : '最低薪资不能高于最高薪资');
  return { ...clean, salary: { floor, ceiling, mode }, maxRequiredMonths: data.maxRequiredMonths ?? null, activeDays: data.activeDays ?? null };
}

export function persistPrefs(data, env) {
  const { prefs, damaged } = current(env);
  check(!damaged, '原有偏好文件无法读取，请先修复 preferences.json，以免覆盖数据');
  const cache = readCityCache(env)?.cities || [];
  check(data && typeof data === 'object' && !Array.isArray(data), '请提供要保存的偏好');
  const base = editable(prefs, cache);
  const clean = validatePrefs({ ...base, ...data, salary: { ...base.salary, ...data.salary } });
  const oldNames = base.cities;
  const cities = clean.cities.map(name => {
    const prev = prefs.cities?.[oldNames.indexOf(name)];
    return prev && typeof prev === 'object' ? prev : name;
  });
  savePrefs({ ...prefs, ...clean, activeStatus:clean.activeStatus || '', cities, salary: { ...DEFAULT_PREFS.salary, ...prefs.salary, ...clean.salary } }, env);
  return clean;
}

// Discover only files produced by the project. Never accept file paths from the UI.
function discover(home) {
  const files = [];
  function walk(dir, depth, kind) {
    if (!existsSync(dir)) return;
    try {
      if (lstatSync(dir).isSymbolicLink()) return;
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const e of entries) {
        const file = join(dir, e.name);
        if (e.isDirectory() && depth && !['chrome-profile', 'browser-profiles', 'chats', 'node_modules', 'jobs'].includes(e.name)) {
          walk(file, depth - 1, kind);
        } else if (e.isFile() && (kind === 'search' ? /^(?:search-.*|details)\.json$/.test(e.name) : e.name === 'report.json')) {
          const stat = lstatSync(file);
          if (stat.size <= 20 * 1024 * 1024) files.push({ file, kind: e.name === 'details.json' ? 'detail' : kind, time: stat.mtimeMs });
        }
      }
    } catch { /* A missing or inaccessible batch does not hide other batches. */ }
  }
  walk(join(home, 'reports'), 2, 'report');
  walk(join(home, 'demo'), 4, 'demo');
  walk(join(home, 'jobs'), 1, 'search');
  return files.sort((a, b) => b.time - a.time);
}

// Keep cookies, profile paths, greetings, recruiter data and interview notes out of the UI.
export function publicJob(j) {
  const item = {};
  for (const field of ['id', 'title', 'company', 'area', 'degree', 'exp', 'jd', 'searchQuery', 'activeText']) item[field] = str(j[field]);
  for (const field of ['companyIndustry', 'address', 'legalCompany']) {
    if (str(j[field])) item[field] = str(j[field]);
  }
  item.city = str(j.city) || str(j.searchCity);
  item.salary = str(j.salaryRaw) || str(j.salary);
  item.salaryMin = salaryMinFrom(j);
  item.salaryMax = Number.isFinite(j.salaryMax) ? j.salaryMax : undefined;
  item.tags = stringList(j.tags);
  if (!item.activeText && j.bossOnline) item.activeText = '在线';
  return item;
}

// Keep the search brand and area even when the detail page only supplies
// the registered name and street. Either source can trigger an exclusion.
export function attachDetail(card, raw) {
  const detail = publicJob(raw);
  for (const field of ['jd', 'activeText', 'degree', 'exp', 'city', 'address']) {
    if (detail[field]) card[field] = detail[field];
  }
  if (!card.area && detail.area) card.area = detail.area;
  if (detail.company && detail.company !== card.company) card.legalCompany = detail.company;
  if (!card.companyIndustry && detail.companyIndustry) card.companyIndustry = detail.companyIndustry;
  card.tags = unique([...card.tags, ...detail.tags]);
}

// Only expose numeric counts. Older completed sequences used a fixed status
// note. Never copy free-form tracker notes or message bodies into the UI.
function publicProgress(job) {
  const { confirmed, total } = job.greetingProgress || {};
  if ([2, 3].includes(total) && Number.isInteger(confirmed) && confirmed >= 0 && confirmed <= total) {
    return { greetingProgress: { confirmed, total } };
  }
  const match = /^组合发送已确认 ([23]) 条$/.exec(str(job.note));
  return match && job.status === 'applied' ? { greetingProgress: { confirmed: +match[1], total: +match[1] } } : {};
}

function batch(id, kind, time, payload) {
  const rows = Array.isArray(payload) ? payload : payload?.jobs;
  if (!Array.isArray(rows)) return;
  const analyzed = payload?.matching?.mode === 'broad';
  const demo = kind === 'demo' || payload?.simulationOnly === true ||
    Object.values(payload?.evaluation || {}).some(e => e?.simulationOnly === true) ||
    rows.some(j => j?.simulationOnly === true);
  if (kind === 'demo' && (!analyzed || !payload.simulationOnly)) return;
  const jobs = new Map();
  const contacts = new Map();
  const drafts = new Map();
  for (const j of rows) {
    if (!str(j?.id) || !str(j.title) || jobs.has(j.id)) continue;
    const job = publicJob(j);
    contacts.set(job.id, { bossId: str(j.bossId), bossName: str(j.bossName),
      valid: j.valid !== false, trackStatus: str(j.trackStatus),
      declined: payload?.evaluation?.[job.id]?.shouldApply === false });
    const ev = analyzed ? payload.evaluation?.[job.id] : null;
    const greeting = str(payload.evaluation?.[job.id]?.greeting);
    if (greeting && kind !== 'demo') drafts.set(job.id, greeting);
    if (ev) job.analysis = { matchedDirections: stringList(ev.matchedDirections), jobTypes: stringList(ev.jobTypes),
      reason: str(ev.reason), shouldApply: ev.shouldApply === true };
    jobs.set(job.id, job);
  }
  const values = [...jobs.values()];
  const directions = analyzed ? stringList(payload.matching.directions) : unique(values.map(j => j.searchQuery));
  const cities = unique(values.map(j => j.city));
  const meta = { id, kind: demo ? 'demo' : kind, time, count: jobs.size, analyzed, directions, cities };
  return { meta, jobs, drafts, contacts };
}

// Respect an existing report classification. A missing type is not a refusal.
export function typeHints(job, prefs) {
  const strict = prefs?.jobTypeMode === 'strict';
  const combined = combinedHiringTypes(job);
  if (combined.length) return combined;
  if (job.analysis && (strict || job.analysis.jobTypes.length)) return job.analysis.jobTypes;
  // An internship often carries a generic 在校/应届 experience label.
  if (/实习/.test(job.title)) return ['实习'];
  const text = [job.title, job.exp, ...job.tags].join(' ');
  const types = JOB_TYPES.filter(t => text.includes(t));
  if (/应届|在校|校园招聘/.test(text) && !types.includes('校招')) types.push('校招');
  if (!strict) {
    for (const [label,alias] of [['社招','社会招聘'],['春招','春季招聘'],['秋招','秋季招聘']]) {
      if (text.includes(alias) && !types.includes(label)) types.push(label);
    }
  }
  // A range with a positive lower bound indicates experienced hiring. A ceiling
  // like "1年以内" or "0-1年" does not. Preserve the older rule for strict tasks.
  const experienced = strict ? /[1-9]\d*\s*年/.test(job.exp) :
    /^\s*[1-9]\d*\s*(?:[-~至–—]\s*\d+\s*)?年(?:以上)?\s*$/.test(job.exp);
  if (!types.length && experienced) types.push('社招');
  return types;
}

function reasonFor(job, types, prefs, source) {
  if (unfiltered(prefs)) return job.analysis?.shouldApply === false ? '报告中已排除此岗位' : '';
  const { rejected } = applyFilters([job], filterPrefs(prefs, { mode: 'broad' }));
  if (rejected.length) return rejected[0].reasons.join('，');
  const { directions } = prefs;
  if (job.analysis) {
    // Respect the report's direction and explicit refusal, then apply the Web type policy once.
    return broadDecision(job.analysis, { directions: directions.length ? directions : source.directions, jobTypes:[] }) ||
      typeReason(prefs, types);
  }
  const queries = prefs.keywords.length ? prefs.keywords : directions;
  if (queries.length && !queries.some(d => key(job.searchQuery) === key(d) ||
    key(job.title + ' ' + job.tags.join(' ')).includes(key(d)))) return '岗位标题、标签和搜索词未匹配方向';
  return typeReason(prefs, types);
}

export function createWorkspace(env) {
  const home = dataDir(env);
  const sources = new Map();
  const idFor = file => createHash('sha256').update(relative(home, file)).digest('hex').slice(0, 16);
  function refresh() {
    const files = discover(home);
    const found = [];
    for (const { file, kind, time } of files.filter(f => f.kind !== 'detail').slice(0, 50)) {
      const id = idFor(file);
      if (sources.get(id)?.meta.time !== time) {
        try {
          const value = batch(id, kind, time, JSON.parse(readFileSync(file, 'utf8')));
          if (!value || !value.jobs.size) continue;
          sources.set(id, value);
        } catch { continue; }
      }
      found.push(id);
      if (found.length >= 20) break;
    }
    for (const id of sources.keys()) if (!found.includes(id)) sources.delete(id);
    // The CLI stores full JDs separately. Reuse newer details only for the same
    // live card, and never augment a historical evaluation or simulation.
    const searches = [...sources.values()].filter(s => s.meta.kind === 'search');
    for (const { file, time } of files.filter(f => f.kind === 'detail').slice(0, 30)) {
      if (!searches.some(s => s.meta.time <= time)) break;
      try {
        const details = JSON.parse(readFileSync(file, 'utf8'));
        if (!Array.isArray(details)) continue;
        for (const j of details) {
          if (!str(j?.id) || !str(j.jd)) continue;
          for (const s of searches) {
            const item = s.jobs.get(j.id);
            if (item && !item.jd && s.meta.time <= time) attachDetail(item, j);
          }
        }
      } catch { /* Leave a card usable if a detail batch is incomplete. */ }
    }
    return found.map(id => sources.get(id).meta);
  }
  function get(id) {
    check(sources.has(id), '这批数据已失效，请刷新页面');
    return sources.get(id);
  }
  return {
    // Private, server-only lookup. Never accept a client-supplied job, URL,
    // greeting or recruiter for a real application.
    applicationBatch(source, ids, data) {
      refresh();
      const { meta, jobs, drafts, contacts } = get(source);
      check(Array.isArray(ids) && ids.length > 0 && new Set(ids).size === ids.length &&
        ids.every(id => typeof id === 'string' && jobs.has(id) && /^[\w~-]+$/.test(id) &&
          !Object.hasOwn(Object.prototype, id)), '请选择当前批次中的有效岗位，不能重复或跨批次投递');
      const prefs = validatePrefs(data);
      return { meta, prefs, greetings: Object.fromEntries(ids.map(id => [id, drafts.get(id) || ''])),
        jobs: ids.map(id => {
          const job = jobs.get(id);
          const contact = contacts.get(id);
          const types = typeHints(job, prefs);
          const excluded = reasonFor(job, types, prefs, meta) || (contact.declined ? '报告中已排除此岗位' : '');
          return { ...job, ...contact, excluded, needsTypeCheck:!excluded && typeMode(prefs) === 'smart' && !types.length };
        }) };
    },
    greetingExamples() {
      refresh();
      const examples = new Map();
      for (const { meta, jobs, drafts } of sources.values()) {
        for (const job of jobs.values()) {
          const previous = examples.get(job.id);
          const hasDraft = drafts.has(job.id);
          if (previous && (previous.hasDraft || (!hasDraft && (previous.hasJd || !job.jd)))) continue;
          examples.set(job.id, { source: meta.id, id: job.id, title: job.title, company: job.company,
            hasJd: !!job.jd, hasDraft, demo: meta.kind === 'demo' });
        }
      }
      return [...examples.values()].sort((a, b) => Number(b.hasDraft) - Number(a.hasDraft) ||
        Number(b.hasJd) - Number(a.hasJd)).slice(0, 500);
    },
    greetingExample(source, id) {
      const { jobs, drafts } = get(source);
      check(jobs.has(id), '未找到预览岗位，请刷新后重试');
      return { job: jobs.get(id), draft: drafts.get(id) };
    },
    state() {
      const list = refresh();
      const { prefs, damaged } = current(env);
      const catalog = readCityCache(env)?.cities || [];
      const draft = editable(prefs, catalog);
      const saved = existsSync(prefsFile(env));
      const initial = list.find(s => s.kind !== 'demo') || list[0];
      if (!saved && initial) {
        draft.directions = initial.directions;
        draft.cities = initial.cities;
      }
      return { prefs: draft, saved, damaged, sources: list, initialSource: initial?.id || '', cities: unique(catalog.map(c => str(c.name))),
        types: JOB_TYPES, usage: getDailyUsage(env) };
    },
    history(ids) {
      const warn=() => { throw new InputError('无法读取本机岗位记录，请检查文件格式和读写权限'); };
      const selected=ids && new Set(ids);
      const rows=ids ? Object.values(loadTracker(env,{ids,warn}).jobs).filter(j=>j.status!=='seen' && selected.has(j.id)) :
        trackedHistory(env,{warn});
      return rows.map(j =>
        ({ ...publicJob(j), ...publicProgress(j), status: j.status, updatedAt: j.updatedAt }));
    },
    preview(id, data) {
      const prefs = validatePrefs(data);
      if (!id) return [];
      const { meta, jobs } = get(id);
      const states = loadTracker(env,{ids:[...jobs.keys()]}).jobs;
      return [...jobs.values()].map(job => {
        const { analysis, ...item } = job;
        const types = typeHints(job, prefs);
        const excluded = reasonFor(job, types, prefs, meta);
        return { ...item, types, excluded, needsTypeCheck:!excluded && typeMode(prefs) === 'smart' && !types.length,
          reason: analysis?.reason || '', analyzed: !!analysis,
          status: meta.kind === 'demo' ? '' : states[job.id]?.status || '' };
      });
    },
    addSearch(result) {
      const id = idFor(result.file);
      // The MCP result contains compact cards. Only the local file retains the
      // recruiter identity needed to deduplicate the first contact.
      const b = batch(id, 'search', lstatSync(result.file).mtimeMs, JSON.parse(readFileSync(result.file, 'utf8')));
      b.meta.directions = result.queries;
      b.meta.cities = result.cities;
      sources.set(id, b);
      while (sources.size > 20) {
        const oldest = [...sources.values()].filter(s => s !== b).sort((a,c) => a.meta.time - c.meta.time)[0];
        sources.delete(oldest.meta.id);
      }
      return b.meta;
    },
    card(source, id) {
      const b = get(source);
      check(b.meta.kind === 'search' && b.jobs.has(id), '只能读取当前搜索结果中的岗位详情');
      return b.jobs.get(id);
    },
  };
}
