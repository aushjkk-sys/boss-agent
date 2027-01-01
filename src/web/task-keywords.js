// Shared by the dashboard and the local preview endpoint. Search terms stay intact.
const markers = new Map([
  ['校园招聘','校招'], ['秋季招聘','秋招'], ['春季招聘','春招'], ['社会招聘','社招'],
  ['应届毕业生','校招'], ['应届生','校招'], ['应届','校招'], ['实习生','实习'],
  ...['校招','实习','社招','秋招','春招'].map(t => [t,t]),
]);
const marker = new RegExp([...markers.keys()].join('|'), 'g');
// Match a complete model label only. Never infer a type from a fragment
// such as “非实习” or change the user's saved filters.
export function suggestedJobType(value) {
  if (typeof value !== 'string' || value.length > 100) return undefined;
  const label = value.normalize('NFKC').trim();
  return markers.get(label) ?? markers.get(label.replace(/(?:岗位?|招聘)$/,''));
}
const key = word => word.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
export function uniqueTerms(list) {
  const seen = new Set();
  return list.map(word => word.trim()).filter(word => word && !seen.has(key(word)) && seen.add(key(word)));
}

// Search queries are executed in order. Keep their provenance separate from
// the method used to derive the direction filter (keywordSource).
export function createSearchDraft(words = [], sources = []) {
  let items = uniqueTerms(words).map((word,i) => ({ word,
    source:['original','manual','ai'].includes(sources?.[i]) ? sources[i] : 'saved' }));
  const removed = new Set();
  return {
    get items() { return items; },
    preview(input = []) {
      const original = items.map(item => item.word);
      const keywords = uniqueTerms([...original,...input]);
      const searchSources = keywords.map((_,i) => items[i]?.source ?? (items.length ? 'manual' : 'original'));
      const error = keywords.length > 60 ? '最多可添加 60 个搜索词，请减少后再试。' :
        keywords.some(word => word.length > 100) ? '每个搜索词最多 100 个字符，请缩短后再试。' : '';
      return { keywords, searchSources, error };
    },
    add(input) {
      const { keywords, searchSources, error } = this.preview(input);
      if (error) return { error };
      const added = keywords.length - items.length;
      items = keywords.map((word,i) => ({word,source:searchSources[i]}));
      return { added };
    },
    expand(suggestions) {
      const words = items.map(item => item.word);
      const added = uniqueTerms([...words,...suggestions]).slice(items.length)
        .filter(word => !removed.has(key(word))).slice(0, Math.min(9,60-items.length));
      items = [...items,...added.map(word => ({word,source:'ai'}))];
      return added.length;
    },
    remove(index) {
      if (!items[index]) return;
      removed.add(key(items[index].word));
      items = items.filter((_,i) => i !== index);
    },
    clearAI() { items = items.filter(item => item.source !== 'ai'); },
  };
}

export function programKeywords(terms) {
  const types = new Set();
  const directions = terms.map(term => {
    const text = term.normalize('NFKC').replace(marker, token => {
      types.add(markers.get(token));
      return ' ';
    });
    return text.replace(/\(\s*\)|【\s*】|\[\s*\]/g,' ')
      .replace(/^[\s·|:—_-]+|[\s·|:—_-]+$/g,'').replace(/\s+/g,' ');
  });
  return { directions:uniqueTerms(directions), jobTypes:[...types] };
}

// A shorter term already covers the same term with a title appended. Only
// process model suggestions here, never manual edits or saved selections.
const extraTitle = /^(?:(?:开发|研发)?工程师|开发|研发|专员|助理|专家|方向|engineer|developer)(?:岗位?)?$|^岗位?$/i;
export function defaultDirections(originals, suggestions) {
  const aliases = programKeywords(suggestions).directions;
  const originalKeys = new Set(originals.map(key));
  const bases = [...originalKeys,...aliases.map(key)];
  const keepTitle = originals.length && originals.every(word => /(?:工程师|engineer)(?:岗位?)?$/i.test(key(word)));
  const keepDevelopment = originals.length && originals.every(word => /开发|研发/.test(word));
  const title = keepDevelopment ? /工程师(?:岗位?)?$|\s+engineer$/i : /(?:开发|研发)?\s*工程师(?:岗位?)?$|\s+engineer$/i;
  const short = [];
  for (const word of aliases) {
    const term = key(word);
    if (originalKeys.has(term) || extraTitle.test(term)) continue;
    if (bases.some(base => term.startsWith(base) && extraTitle.test(term.slice(base.length)))) continue;
    // Keep intact role names such as 产品经理 and 设计师. Don't strip user-entered titles.
    const alias = keepTitle ? word : word.replace(title,'').trim();
    if (alias && !extraTitle.test(key(alias))) short.push(alias);
  }
  return uniqueTerms([...originals,...short]).slice(0,60);
}

// An already running dashboard can serve the new UI with its old, model-only
// response. Never reapply defaults to a saved selection.
export function createDirectionDraft(terms, directions, reused = false, modelDirections) {
  const originals = programKeywords(terms).directions;
  const originalKeys = new Set(originals.map(key));
  const raw = modelDirections ?? directions;
  const modelKeys = new Set(raw.map(key));
  const defaults = reused || modelDirections ? uniqueTerms(directions) : defaultDirections(originals,raw);
  const initial = defaults.map(word => {
    const term = key(word);
    const source = originalKeys.has(term) ? 'original' : modelKeys.has(term) ? 'ai' : 'shortened';
    return { word, source:reused ? 'saved' : source };
  });
  let items = initial;
  return {
    reused,
    modelDirections:reused ? null : [...raw],
    get label() {
      if (reused) return this.changed ? '复用后手动修改' : '复用已保存的词';
      if (this.changed) return 'AI 提取后手动修改';
      if (!originals.length) return 'AI 建议';
      return initial.some(item => item.source !== 'original') ? '原词 + AI 扩词' : '仅原词';
    },
    get items() { return items; },
    get directions() { return items.map(item => item.word); },
    get missing() {
      const selected = new Set(items.map(item => key(item.word)));
      return originals.filter(word => !selected.has(key(word)));
    },
    get changed() { return items.length !== initial.length || items.some((item,i) => item !== initial[i]); },
    add(words) {
      const added = uniqueTerms([...this.directions,...words]).slice(items.length);
      if (added.some(word => word.length > 100)) return { error:'每个筛选词最多 100 个字符，请缩短后再添加。' };
      if (items.length + added.length > 60) return { error:'最多可选 60 个筛选词，请减少后再添加。' };
      items = [...items, ...added.map(word => ({ word, source:'manual' }))];
      return { added:added.length };
    },
    remove(index) { items = items.filter((_,i) => i !== index); },
    restore() { items = initial; },
  };
}

// Only suggest expansion for a new draft. Reusing a plan must not replace
// its reviewed terms or trigger another model request.
export function initialKeywordSource(config, available) {
  if (config.keywordSource) return config.keywordSource;
  const { directions = [], keywords = [] } = config.prefs;
  if (config.name || (directions.length && keywords.length &&
      JSON.stringify(directions) !== JSON.stringify(keywords))) return 'manual';
  return available ? 'ai' : 'local';
}

export function aiPreset({ keywordSource, ai, mode, prefs }) {
  if (!ai && prefs?.jobTypeMode === 'smart' && prefs.jobTypes?.length) return 'custom';
  const extract = keywordSource === 'ai', greet = mode === 'ai';
  if (!greet && !ai) return extract ? 'keywords' : 'off';
  if (ai && !greet && !extract) return 'jd';
  return ai && greet && extract ? 'all' : 'custom';
}

export function presetOptions(preset, mode) {
  const remoteKeywords = preset === 'keywords' || preset === 'all';
  return {
    keywordSource:remoteKeywords ? 'ai' : 'local',
    ai:preset === 'jd' || preset === 'all',
    mode:preset === 'all' ? 'ai' : mode === 'ai' ? 'template' : mode,
  };
}
