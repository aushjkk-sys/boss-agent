import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderHtmlReport } from './report-html.mjs';
import { broadExclusion, matchingPolicy } from './matching.mjs';

const esc = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
const riskText = (risk) => (typeof risk === 'number' ? `${risk}/5` : '未评分');

function jobRow({ job, ev }) {
  const match = ev ? `${ev.score} · ${esc(ev.reason || '')}` : '未评分';
  const salary = esc(job.salary || job.salaryRaw || '未知');
  const active = esc(job.activeText || (job.bossOnline === true ? '在线' : '未知'));
  return `| ${esc(job.company)} | ${esc(job.title)} | ${salary} | ${active} | ${match} | ${riskText(ev?.risk)} | [打开](${job.url}) |`;
}

function table(rows) {
  return [
    '| 公司 | 岗位 | 薪资 | 活跃 | 匹配点 | 风险 | 链接 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}

export function splitMainAndRest(scored) {
  const numericScores = scored
    .map((s) => s.ev?.score)
    .filter((v) => typeof v === 'number' && !Number.isNaN(v));
  if (!numericScores.length) {
    return { main: [], rest: scored.slice() };
  }
  const maxScore = Math.max(...numericScores);
  const threshold = maxScore > 5 ? 70 : 3.5;
  const main = [];
  const rest = [];
  for (const item of scored) {
    const score = item.ev?.score;
    const allowed = !item.ev || !Object.hasOwn(item.ev, 'shouldApply') || item.ev.shouldApply === true;
    if (allowed && Number.isFinite(score) && score >= threshold && main.length < 8) {
      main.push(item);
    } else {
      rest.push(item);
    }
  }
  return { main, rest };
}

function groupJobs(jobs, evaluation, matching, prefs) {
  const rows = jobs.map((job, index) => ({ job, ev: evaluation[job.id], index }));
  if (!matching) {
    rows.sort((a, b) => (b.ev?.score ?? -1) - (a.ev?.score ?? -1) || a.index - b.index);
    return splitMainAndRest(rows);
  }
  const main = [], rest = [];
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.job.id)) continue;
    seen.add(row.job.id);
    const exclusion = broadExclusion(row.job, row.ev, matching, prefs);
    if (exclusion) {
      const reason = [exclusion, row.ev?.reason].filter(Boolean).join(' · ');
      rest.push({ ...row, ev: { ...row.ev, reason } });
    } else main.push(row);
  }
  return { main, rest };
}

function broadTable(rows) {
  return [
    '| 公司 | 岗位 | 招聘类型 | 薪资 | 判断依据 | 链接 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map(({ job, ev }) => {
      const types = Array.isArray(ev.jobTypes) ? ev.jobTypes.join(' / ') : '';
      return '| ' + [job.company, job.title, types || '未注明', job.salary || job.salaryRaw, ev.reason,
        `[原岗位](${job.url})`].map(esc).join(' | ') + ' |';
    }),
  ].join('\n');
}

function greetingBlocks(items) {
  const withNotes = items.filter(({ ev }) => ev && (ev.greeting || (Array.isArray(ev.missingSkills) && ev.missingSkills.length)));
  if (!withNotes.length) return [];
  const out = ['', '### 主投定制打招呼话术与短板提示', ''];
  for (const { job, ev } of withNotes) {
    out.push(`#### ${esc(job.title)} @ ${esc(job.company)}（${esc(job.salary || job.salaryRaw || '未知')}）`);
    if (Array.isArray(ev.missingSkills) && ev.missingSkills.length) {
      out.push(`- **简历待补短板**：${ev.missingSkills.map(esc).join('、')}`);
    }
    if (ev.greeting) {
      out.push('- **建议开场白**：');
      out.push(`  > ${String(ev.greeting).replace(/\r?\n/g, '\n  > ').trim()}`);
    }
    out.push('');
  }
  return out;
}

export function renderReport({
  prefs = {},
  matching,
  simulationOnly = false,
  jobs = [],
  evaluation = {},
  rejected = [],
  generatedAt = new Date().toISOString().slice(0, 10),
}) {
  const policy = matchingPolicy(matching, prefs);
  const { main, rest } = groupJobs(jobs, evaluation, policy, prefs);

  const cities = (prefs.cities || []).map((c) => (typeof c === 'string' ? c : c.name)).filter(Boolean).join('、') || '未设置';
  const directions = (prefs.directions || []).join('、') || '未设置';
  const floor = prefs.salary?.floor ?? '未设置';
  const ceiling = prefs.salary?.ceiling;
  const months = prefs.experienceMonths ?? '未填写';

  if (policy) {
    return [
      '# 海投筛选报告', '',
      [generatedAt, cities, policy.directions.join('、'), policy.jobTypes.join('、') || '招聘类型不限'].join(' · '),
      '', ...(simulationOnly ? ['仅供回测，未发起沟通。此清单不能执行真实投递。', ''] : []),
      '按方向、招聘类型与明确指定的条件筛选。符合数未扣除历史沟通记录。', '',
      `## 符合（${main.length}）`, '', broadTable(main), '',
      `## 未入选（${rest.length}）`, '', broadTable(rest), '',
      `## 已按明确偏好排除（${rejected.length}）`, '',
      ...rejected.map(r => `- ${esc(r.job?.title)} · ${esc(r.job?.company)} · ${esc(r.reasons?.join('、'))}`), '',
    ].join('\n');
  }

  const lines = [
    '# boss-job-agent 筛选报告',
    '',
    `生成时间：${generatedAt}`,
    '',
    '## 偏好摘要',
    '',
    `- 城市：${cities}`,
    `- 薪资下限：${floor}`,
    ...(ceiling ? [`- 薪资上限（下限达到即剔除）：${ceiling}`] : []),
    `- 方向：${directions}`,
    `- 经验：${months} 个月`,
    '',
    `## 主投（${main.length}）`,
    '',
    main.length ? table(main.map(jobRow)) : '无。',
    ...greetingBlocks(main),
    '',
  ];

  if (rest.length) {
    lines.push(`## 备选（${rest.length}）`, '', table(rest.map(jobRow)), '');
  }

  lines.push('## 剔除摘要', '');
  if (rejected.length) {
    lines.push(`硬筛剔除了 ${rejected.length} 个岗位，前 10 条：`, '');
    for (const item of rejected.slice(0, 10)) {
      lines.push(`- ${esc(item.job?.title)} @ ${esc(item.job?.company)}：${esc((item.reasons || []).join('；'))}`);
    }
  } else {
    lines.push('本报告基于已通过硬筛的岗位；剔除明细可运行 `dsh-boss-job filter` 或 `boss_filter` 查看。');
  }

  lines.push(
    '',
    '---',
    '免责声明：',
    '1. 数据来自 Boss 直聘公开页面，仅用于个人求职筛选，请遵守平台条款与用户协议。',
    '2. 评分与打招呼话术由宿主 AI 依据 JD 与本地简历生成，可能存在误判，投递前请自行核对岗位详情。',
    '3. 默认只读；如需使用打招呼投递或 AI 辅助回复，须由使用者显式确认。投递随机间隔 8～15 秒，遇平台限制停止，敏感议题请人工处理。',
    '',
  );
  return lines.join('\n');
}

export function exportReport({ outDir, format = 'md', ...data }) {
  mkdirSync(outDir, { recursive: true });
  const generatedAt = data.generatedAt || new Date().toISOString().slice(0, 10);
  const jobs = data.jobs || [];
  const evaluation = data.evaluation || {};
  const rejected = data.rejected || [];
  const prefs = data.prefs || {};
  const matching = matchingPolicy(data.matching, prefs);
  const simulationOnly = data.simulationOnly === true || Object.values(evaluation).some(ev => ev?.simulationOnly === true);
  const { main, rest } = groupJobs(jobs, evaluation, matching, prefs);
  const meta = { generatedAt, matching, simulationOnly: simulationOnly || undefined };
  const md = renderReport({ prefs, jobs, evaluation, rejected, ...meta });
  const html = renderHtmlReport({ prefs, main, rest, rejected, ...meta });
  const mdPath = join(outDir, 'report.md');
  const htmlPath = join(outDir, 'report.html');
  const jsonPath = join(outDir, 'report.json');

  writeFileSync(mdPath, md, 'utf8');
  writeFileSync(htmlPath, html, 'utf8');
  writeFileSync(
    jsonPath,
    JSON.stringify({ ...meta, evaluation, jobs, rejected }, null, 2) + '\n',
    'utf8',
  );
  if (format === 'json') return jsonPath;
  if (format === 'html') return htmlPath;
  return mdPath;
}
