import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { record } from './diagnostics.mjs';

const number = '(?:0|[1-9][0-9]{0,7})';
export const stable = new RegExp('^v(' + number + ')\\.(' + number + ')\\.(' + number + ')$');
export class UpdateError extends Error {}

export function compareVersions(a,b) {
  const left = stable.exec(a), right = stable.exec(b);
  if (!left || !right) throw new UpdateError('版本号格式不正确');
  for (let i=1; i<=3; i++) {
    const delta = Number(left[i]) - Number(right[i]);
    if (delta) return delta;
  }
  return 0;
}

// Annotated tags have an object ID and a peeled commit. Lightweight tags
// have just the commit. Pre-releases and arbitrary ref names are not installs.
export function latestRelease(output) {
  const tags = new Map();
  for (const line of output.split(/\r?\n/)) {
    const match = /^([a-f0-9]{40}|[a-f0-9]{64})\trefs\/tags\/(v[0-9.]+)(\^\{\})?$/.exec(line);
    if (!match || !stable.test(match[2])) continue;
    const [,hash,tag,peeled] = match;
    if (!tags.has(tag)) tags.set(tag,{tag});
    tags.get(tag)[peeled ? 'commit' : 'object'] = hash;
  }
  const latest = [...tags.values()].filter(t=>t.object).sort((a,b)=>compareVersions(b.tag,a.tag))[0];
  return latest && {...latest,commit:latest.commit || latest.object};
}

// Only the fork's dated release headings and plain, categorized bullet points.
// Never turn remote Markdown into HTML or include upstream / unreleased sections.
export function parseChangelog(source) {
  const versions = new Map();
  let entry, section;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '# Upstream boss-job-agent') break;
    if (line.startsWith('## ')) {
      entry = section = undefined;
      const match = /^## \[([0-9.]+)\] - (\d{4}-\d{2}-\d{2})$/.exec(line);
      if (!match) continue;
      const tag = 'v'+match[1];
      if (!stable.test(tag) || versions.has(tag)) continue;
      entry = {tag, date:match[2], groups:[]};
      versions.set(tag,entry);
    } else if (entry && line.startsWith('### ')) {
      const title = line.slice(4);
      section = ['新增','优化','修复'].includes(title) ? {title,items:[]} : undefined;
    } else if (section && line.startsWith('- ') && line.length <= 502) {
      if (!section.items.length) entry.groups.push(section);
      section.items.push(line.slice(2));
    }
  }
  return [...versions.values()].filter(v=>v.groups.length).sort((a,b)=>compareVersions(b.tag,a.tag));
}

export function changesBetween(entries,from,to) {
  return entries.filter(v=>compareVersions(v.tag,from)>0 && compareVersions(v.tag,to)<=0);
}

// Keep this separate from update preferences. A failed receipt write must never
// turn a successful fast-forward into an installation error.
export function releaseInbox(folder,current,justUpdated) {
  const file = join(folder,'release-notes.json');
  let receipt;
  try { receipt = JSON.parse(readFileSync(file,'utf8')); } catch { /* First run or unreadable receipt. */ }
  function save(value) {
    receipt = value;
    const tmp = file+'.'+randomUUID()+'.tmp';
    try {
      mkdirSync(folder,{recursive:true});
      writeFileSync(tmp,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});
      renameSync(tmp,file);
    } catch {
      record('updates.notes','warn',{reason:'无法保存本次更新说明的阅读状态'});
    } finally { try { rmSync(tmp,{force:true}); } catch { /* Nonessential cache. */ } }
  }
  // v1.2.1 passes the destination tag at restart but has no source-version receipt.
  if (justUpdated===current && receipt?.to!==current) save({to:current,seen:false});
  const pending = () => receipt?.to===current && receipt.seen===false;
  function previous() {
    const from = receipt?.from;
    return typeof from==='string' && stable.test(from) && stable.test(current) && compareVersions(from,current)<0 ? from : '';
  }
  return {
    pending,
    installed(to) { save({from:pending() && previous() || current,to,seen:false}); },
    take(tag,history) {
      if (tag!==current || !pending()) return {};
      const from = previous();
      const entries = from ? changesBetween(history,from,current) : history.filter(v=>v.tag===current);
      save({from,to:current,seen:true});
      return {from,current,entries};
    },
  };
}
