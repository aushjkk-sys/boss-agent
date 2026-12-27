// Each list is opt-in. Compare individual fields, so a match cannot span two
// unrelated tags or cross from a company name into the job description.
const rules = [
  ['excludeCompanies', '公司', ['company', 'verifiedBrand', 'legalCompany']],
  ['excludeLocations', '地点', ['city', 'area', 'address']],
  ['excludeIndustries', '行业', ['companyIndustry']],
  ['excludeKeywords', '关键词', ['title', 'tags', 'jd']],
  ['excludeTitles', '岗位', ['title']],
  ['excludeJdKeywords', ' JD 关键词', ['jd']],
  ['avoid', '词', ['title', 'tags']],
  ['excludeCategories', '类目', ['title', 'tags']],
];
export const EXCLUSION_KEYS = rules.map(([key]) => key);
const normalize = s => typeof s === 'string' ? s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ') : '';

export function exclusionReasons(job, prefs) {
  const reasons = [];
  for (const [key, label, fields] of rules) {
    const words = prefs[key];
    if (!Array.isArray(words) || !words.length) continue;
    const values = fields.flatMap(field => job[field] ?? []).map(normalize).filter(Boolean);
    const match = words.find(word => {
      const needle = normalize(word);
      if (!needle) return false;
      if (key === 'excludeLocations' && needle.length > 1 && needle.endsWith('市') && needle.slice(0,-1) === normalize(job.city)) return true;
      return values.some(value => value.includes(needle));
    });
    if (match) reasons.push('命中排除' + label + '「' + match.trim() + '」');
  }
  return reasons;
}

export const isExclusionReason = reason => reason.startsWith('命中排除');
