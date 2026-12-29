import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');
const guides = ['README.md', 'README.en.md', 'docs/新手使用说明.md', '新手使用说明.html'];

test('public installation guides link to the installer without requiring an invitation', () => {
  for (const file of guides) {
    const text = read(file);
    assert.match(text, /一键安装\.bat/, file);
    assert.doesNotMatch(text, /私有仓库|仓库邀请|接受邀请|Gitee 邀请|有仓库权限|private repository|Gitee invitation/i, file);
  }
});

test('the public documentation has local targets for its links, images and explicit anchors', () => {
  const files = [...guides.filter(f => f.endsWith('.md')), 'PRIVACY.md', 'RISKS.md',
    'CONTRIBUTING.md', 'docs/reference.md', 'docs/reference.en.md'];
  for (const file of files) {
    const source = read(file).replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '');
    for (const [, href] of source.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:[a-z]+:|\/\/)/i.test(href)) continue;
      const target = new URL(href, new URL(file, root));
      const message = file + ' → ' + href;
      assert.ok(target.href.startsWith(root.href), message);
      assert.ok(statSync(target).isFile(), message);
      if (target.hash) {
        const anchor = decodeURIComponent(target.hash.slice(1));
        assert.ok(readFileSync(target, 'utf8').includes('id="' + anchor + '"'), message);
      }
    }
  }
});

test('the dashboard header links directly to both project repositories without sharing the local URL',()=>{
  const header = read('src/web/index.html').match(/<header>([\s\S]*?)<\/header>/)[1];
  assert.match(header,/点个 Star/);
  const links = [...header.matchAll(/<a\b([^>]*)>(Gitee|GitHub)<\/a>/g)];
  assert.equal(links.length,2);
  for (const [name,url] of [['Gitee','https://gitee.com/cccrobin/boss-agent'],['GitHub','https://github.com/aushjkk-sys/boss-agent']]) {
    const attrs=links.find(link=>link[2]===name)?.[1];
    assert.ok(attrs?.includes('href="'+url+'"'));
    assert.match(attrs,/target="_blank"/);
    assert.match(attrs,/rel="noopener noreferrer"/);
  }
});

test('guide links open the fork’s public documents without sending the dashboard URL', () => {
  const html = read('src/web/index.html');
  const base = 'https://gitee.com/cccrobin/boss-agent';
  const links = [...html.matchAll(/<a\b[^>]+>/g)].map(match => match[0]);
  for (const path of ['/blob/master/PRIVACY.md', '/blob/master/RISKS.md', '/blob/master/CONTRIBUTING.md', '/issues']) {
    const link = links.find(tag => tag.includes('href="' + base + path + '"'));
    assert.ok(link, path);
    assert.match(link, /rel="noopener noreferrer"/);
  }
});
