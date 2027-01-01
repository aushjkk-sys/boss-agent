import { applyFilters } from '../core/filter.mjs';
import { filterPrefs, JOB_TYPES } from '../core/matching.mjs';
import { checkSearchText, classifyJobType, loadGreetingSettings, validateGreetingSettings, settingsVersion } from '../core/greetings.mjs';
import { failure, record } from '../core/diagnostics.mjs';
import { ItemError } from '../core/task-exceptions.mjs';
import { loadResume } from '../core/resume.mjs';
import { aiStatus } from '../core/ai-config.mjs';
import { imageId, requireImage } from '../core/resume-image.mjs';
import { InputError, validatePrefs, typeHints, publicJob } from './workspace.mjs';
import { applySpeed } from './apply-pacing.mjs';
import { defaultDirections, programKeywords, suggestedJobType, uniqueTerms } from './task-keywords.js';
import { combinedHiringTypes, effectivePrefs, typeMode, typeReason, unfiltered } from './job-types.js';

export function check(ok, msg) { if (!ok) throw new InputError(msg); }
const normalize = s => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '');
export const cityKey = city => normalize(city).replace(/市$/, '');
export { companyKey } from '../core/company.mjs';
function unique(list, key = normalize) {
  const seen = new Set();
  return list.filter(s => !seen.has(key(s)) && seen.add(key(s)));
}

function suggestedTypes(value, requested) {
  // A validated search scope takes precedence over the model's optional echo.
  if (requested.length) return requested;
  const list = typeof value === 'string' ? [value] : value;
  check(Array.isArray(list) && list.length <= 60,'AI 返回的招聘类型格式异常，请选择招聘类型后重新扩展或手动填写');
  const types = list.map(suggestedJobType);
  check(types.every(Boolean),'AI 返回的招聘类型无法识别，请选择招聘类型后重新扩展或手动填写');
  return types;
}

export function keywordSuggestions(data, search, requestedTypes = []) {
  check(Array.isArray(data?.directions), '提取结果格式异常，请重新提取或手动填写');
  check(data.directions.every(s => typeof s === 'string' && !/[,，、;；\r\n<>{}\u0000-\u001f]|https?:|www\.|@|1[3-9]\d{9}/i.test(s)),
    '提取结果含无效词语，请重新提取或手动填写');
  const original = search && programKeywords(search);
  const model = validatePrefs({ directions:data.directions, jobTypes:suggestedTypes(data.jobTypes,requestedTypes) });
  const directions = original ? defaultDirections(original.directions, model.directions) : uniqueTerms(model.directions);
  check(directions.length, '未提取到岗位方向，请补充具体岗位或改为手动填写');
  const jobTypes = !requestedTypes.length && original?.jobTypes.length ? original.jobTypes : model.jobTypes;
  if (search && (!Array.isArray(data.jobTypes) || data.jobTypes.length !== jobTypes.length ||
      jobTypes.some((type,i)=>type !== data.jobTypes[i]))) {
    record('ai.jobTypes','info',{jobTypes:jobTypes.join('、'),
      result:requestedTypes.length || original.jobTypes.length ? 'preserved' : 'normalized'});
  }
  const changed = original && (data.directions.length !== directions.length || directions.some((word,i) => word !== data.directions[i]));
  return { directions, jobTypes, ...(changed ? { modelDirections:[...data.directions] } : {}) };
}

export function searchSuggestions(data, keywords, jobTypes) {
  check(Array.isArray(data?.suggestions), 'AI 未返回搜索词列表，请重试或手动添加');
  const words = validatePrefs({keywords:data.suggestions}).keywords;
  checkSearchText(words);
  const allowed = jobTypes.length ? jobTypes : programKeywords(keywords).jobTypes;
  const candidates = uniqueTerms([...keywords,...words]).slice(keywords.length).filter(word => {
    const parsed = programKeywords([word]);
    if (!parsed.directions.length) return false;
    if (!allowed.length) return !parsed.jobTypes.length;
    return parsed.jobTypes.length && parsed.jobTypes.every(type => allowed.includes(type) ||
      (allowed.includes('校招') && ['春招','秋招'].includes(type)));
  });
  return { suggestions:candidates.slice(0,Math.min(9,60-keywords.length)) };
}

export function taskConfig(input) {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  check(name && name.length <= 60 && !/[\r\n]/.test(name), '请填写任务名称，最多 60 个字');
  const prefs = validatePrefs(effectivePrefs(input.prefs));
  const keywordSource = unfiltered(prefs) ? 'manual' : input.keywordSource ?? 'manual';
  check(['manual','local','ai'].includes(keywordSource), '请选择关键词提取方式');
  prefs.directions = unique(prefs.directions);
  prefs.keywords = unique(prefs.keywords.length ? prefs.keywords : prefs.directions);
  const { searchSources } = input;
  if (searchSources !== undefined) {
    check(Array.isArray(searchSources) && searchSources.length === prefs.keywords.length &&
      searchSources.every(source => ['original','manual','ai','saved'].includes(source)), '搜索词来源已变化，请重新核对');
  }
  if (keywordSource === 'local' && !prefs.directions.length) {
    const parsed = keywordSuggestions(programKeywords(prefs.keywords));
    prefs.directions = parsed.directions;
    if (!prefs.jobTypes.length && input.prefs.jobTypes == null) prefs.jobTypes = parsed.jobTypes;
  }
  if (keywordSource === 'ai') check(prefs.directions.length, '请先提取并核对 AI 关键词');
  if (!prefs.directions.length) prefs.directions = [...prefs.keywords];
  prefs.cities = unique(prefs.cities, cityKey);
  check(prefs.cities.length && prefs.cities.every(cityKey) && prefs.keywords.length, '请填写工作城市和搜索关键词');
  for (const value of [input.limit, input.pages]) {
    check(value == null || (Number.isSafeInteger(value) && value >= 1), '投递数量和每组页数应为正整数，留空表示不限');
  }
  check(['platform','template','sequence','ai'].includes(input.mode), '请选择招呼语模式');
  check(input.ai == null || typeof input.ai === 'boolean', '请检查 AI 判断选项');
  // An older open form may still request a narrower scope. Never discard that
  // limit silently. New and copied forms no longer submit the option.
  check(input.onePerCompany == null || input.onePerCompany === false, '新版已取消按公司去重，请刷新页面并重新核对投递范围');
  const picture = imageId(input.imageId);
  return { name, prefs, mode:input.mode, speed:applySpeed(input.speed), ...(searchSources ? {searchSources} : {}), keywordSource,
    ai:!unfiltered(prefs) && input.ai === true, limit:input.limit ?? null,
    pages:input.pages ?? null, ...(picture ? {imageId:picture} : {}) };
}

export function settingsFor(config, env) {
  requireImage(env,config.imageId);
  const base = loadGreetingSettings(env);
  if (config.mode === 'sequence') check(base.sequence, '请先在招呼语设置中保存组合模板');
  const model = config.mode === 'ai' || config.ai || typeMode(config.prefs) === 'smart' ? aiStatus(env) : null;
  if (model) check(model.available, model.error || '请先在「AI 配置」设置模型服务');
  const settings = validateGreetingSettings({ ...base, mode:config.mode,
    provider:config.mode === 'ai' ? 'api' : base.provider });
  const resume = config.mode === 'ai' ? loadResume(env) : '';
  if (config.mode === 'ai') check(resume.trim(), '请先保存本地简历，再使用 AI 招呼语');
  return { settings, version:settingsVersion({ config, settings, resume, apiVersion:model?.version }), modelLabel:model?.label };
}

export const totalGroups = config => config.prefs.cities.length * config.prefs.keywords.length;
export function groupAt(config, index) {
  const { cities, keywords } = config.prefs;
  return { city:cities[Math.floor(index / keywords.length)], query:keywords[index % keywords.length] };
}

function directionMatches(card, directions) {
  const text = [card.title, ...card.tags].join(' ').normalize('NFKC').toLowerCase();
  return directions.some(direction => {
    // A BOSS search can contain unrelated recommendations. The search term
    // by itself is never evidence that the card matches it.
    const target = normalize(direction);
    const content = target.includes('java') && !target.includes('javascript') ? text.replace(/javascript/g, '') : text;
    // "Java 后端" and "Java后端" should cover a Java developer posting
    // even when the title omits 后端. Do not match incidental JavaScript.
    const backend = target.match(/^([a-z][a-z0-9+#.]*)(?:后端|服务端|后台)(?:研发|开发)?(?:工程师)?$/);
    if (backend) {
      const language = backend[1];
      const title = normalize(card.title).replace(/javascript/g, '');
      if (!normalize(content).includes(language)) return false;
      if (/测试|培训|讲师|销售|运维|客服/.test(title)) return false;
      if (/后端|服务端|后台/.test(title)) return true;
      return title.includes(language) && (/开发|工程师|研发/.test(title) ||
        /后端|服务端|后台/.test(content));
    }
    return normalize(content).includes(target) ||
      direction.trim().split(/\s+/).every(word => normalize(content).includes(normalize(word)));
  });
}

export function taskCard(raw) {
  if (!raw || typeof raw.id !== 'string' || !/^[\w~-]+$/.test(raw.id) ||
      Object.hasOwn(Object.prototype, raw.id) || raw.simulationOnly || raw.valid === false) return null;
  const card = publicJob(raw);
  if (!card.title || !card.company || !card.city ||
      ![raw.bossId,raw.bossName].every(value => typeof value === 'string' && value.trim())) return null;
  // Keep only what is needed to recheck the live posting. No JD, URL tokens,
  // cookies, résumé or greeting content belong in a checkpoint.
  delete card.jd;
  return { ...card, bossId:raw.bossId, bossName:raw.bossName };
}

export function filterCard(card, config, group) {
  const { prefs, ai } = config;
  if (unfiltered(prefs)) return '';
  if (group.city !== '全国' && cityKey(card.city) !== cityKey(group.city)) return '工作城市不符';
  const { rejected } = applyFilters([card], filterPrefs(prefs, { mode:'broad' }));
  if (rejected.length) return rejected[0].reasons.join('，');
  if (!ai && !directionMatches(card, prefs.directions)) return '标题和标签未匹配岗位方向';
  return ai ? '' : typeReason(prefs, typeHints(card, prefs));
}

function checkedTypes(result) {
  check(Array.isArray(result?.types) && result.types.every(t => JOB_TYPES.includes(t)), 'AI 判断结果无效，本轮已停止');
  return result.types;
}

export function decisionReason(result, prefs, card) {
  check(typeof result?.matches === 'boolean', 'AI 判断结果无效，本轮已停止');
  const types = checkedTypes(result);
  if (!result.matches) return 'AI 判断岗位方向不符';
  const combined = combinedHiringTypes(card);
  if (combined.length) return typeReason(prefs, [...types,...combined], true);
  // Never discard explicit evidence on the card merely because the JD returned no type.
  return typeReason(prefs, !types.length && typeMode(prefs) !== 'strict' ? typeHints(card, prefs) : types, true);
}

export async function judgeMissingType(live, prefs, env, judgeType = classifyJobType) {
  try {
    const types = checkedTypes(await judgeType(live, env));
    const reason = typeReason(prefs, types, true);
    record('ai.jobType', 'info', { result:types.join('、') || '未标明', reason });
    return reason;
  } catch (err) {
    failure('ai.jobType', err);
    throw new ItemError('AI 判断失败，未投递该岗位');
  }
}
