// Shared by the dashboard and the local preview endpoint. Search terms stay intact.
const markers = new Map([
  ['校园招聘','校招'], ['秋季招聘','秋招'], ['春季招聘','春招'], ['社会招聘','社招'],
  ['应届毕业生','校招'], ['应届生','校招'], ['应届','校招'], ['实习生','实习'],
  ...['校招','实习','社招','秋招','春招'].map(t => [t,t]),
]);
const marker = new RegExp([...markers.keys()].join('|'), 'g');
const key = word => word.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
export function uniqueTerms(list) {
  const seen = new Set();
  return list.map(word => word.trim()).filter(word => word && !seen.has(key(word)) && seen.add(key(word)));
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

// Keep the model response separate from the editable selection. Saved tasks
// contain the final words only, so their original sources are unknown.
export function createDirectionDraft(terms, directions, reused = false) {
  const originals = programKeywords(terms).directions;
  const originalKeys = new Set(originals.map(key));
  const initial = uniqueTerms(directions).map(word => ({
    word, source:reused ? 'saved' : originalKeys.has(key(word)) ? 'original' : 'ai',
  }));
  let items = initial;
  return {
    reused,
    get label() {
      if (reused) return this.changed ? '复用后手动修改' : '复用已保存的词';
      return this.changed ? 'AI 提取后手动修改' : 'AI 提取原样使用';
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

export function aiPreset({ keywordSource, ai, mode }) {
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
