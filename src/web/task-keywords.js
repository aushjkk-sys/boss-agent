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
