import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');
const guides = ['README.md', 'README.en.md', 'docs/新手使用说明.md', '新手使用说明.html'];

test('实测记录与 README 逐行一致，区别历史投递、完成率和新版只读验证', () => {
  const readme = read('README.md').split('## 真实测试记录')[1].split('## 数据、实测')[0];
  const section = read('src/web/index.html').split('id="guide-week-20261228"')[1].split('</section>')[0];
  const rows = [...section.matchAll(/<tr><th scope="row">(.+?)<\/tr>/g)].map(([, cells]) =>
    [...('<th>' + cells).matchAll(/<t[hd]>([^<]+)<\/t[hd]>/g)].map(([, text]) => text));
  assert.equal(rows.length,8);
  assert.deepEqual(rows[0], ['12 月 31 日','全国 Java 实习 · 极速模式','150 / 150 岗',
    '8 分 26 秒','Web 启动 1 次，搜了 6 页，未暂停或重启']);
  for (const values of rows) {
    assert.equal(values.length,5);
    assert.ok(readme.includes('| ' + values.join(' | ') + ' |'));
  }
  for (const content of [readme,section,read('docs/reference.md').split('id="week-20261228"')[1]]) {
    for (const marker of ['496 次新沟通','62 次 HR 跟进','只填「Java实习」','间隔等待 0 秒',
      '145 / 150 个标题','标题命中率为 96.67%','未逐岗复核正文','未尝试第 151 次']) {
      assert.ok(content.includes(marker),marker);
    }
  }
  for (const content of [readme,section]) {
    for (const marker of ['手填 10 组搜索词','96% 是目标完成率',
      '82.5%','67 个','8 个仅正文接受 Java','未新增投递']) assert.ok(content.includes(marker),marker);
  }
  for (const file of guides) {
    const doc = read(file);
    for (const label of ['AI 扩展搜索词和筛选词','不限招聘类型','不筛选']) assert.ok(doc.includes(label),file + label);
  }
});

test('public installation guides link to the installer without requiring an invitation', () => {
  for (const file of guides) {
    const text = read(file);
    assert.match(text, /boss投递助手一键安装\.bat/, file);
    assert.match(text, /boss投递助手一键启动\.bat/, file);
    assert.doesNotMatch(text, /(?:\]\(|\/master\/)一键(?:安装|启动)\.bat/, file);
    assert.doesNotMatch(text, /私有仓库|仓库邀请|接受邀请|Gitee 邀请|有仓库权限|private repository|Gitee invitation/i, file);
  }
});

test('新手指南和管理台同步说明浏览器切换、登录异常、端口及原始数据保护',()=>{
  for (const file of ['docs/新手使用说明.md','新手使用说明.html','src/web/index.html']) {
    const source=read(file);
    for (const label of ['下拉箭头','待确认登录','待安全验证','端口','证书','迁移标记']) {
      assert.ok(source.includes(label),file+' 缺少 '+label);
    }
  }
  for (const file of ['README.md','README.en.md']) {
    for (const label of ['3721','3730','SQLite','WebSocket','20.10','BossAgentTools']) {
      assert.ok(read(file).includes(label),file+' 缺少 '+label);
    }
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
