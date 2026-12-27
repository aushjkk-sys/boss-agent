import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseChangelog } from '../src/core/releases.mjs';
import { createReleaseNotes, renderEntries } from '../src/web/release-notes.js';
import { versionNotice } from '../src/web/updates.js';

test('正式版更新日志以当前包版本开头，所有中文条目可完整显示',()=>{
  const file = name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
  const log=file('CHANGELOG.md').split('# Upstream boss-job-agent')[0];
  const rows=parseChangelog(log);
  assert.equal(rows[0].tag,'v'+JSON.parse(file('package.json')).version);
  assert.ok(rows.some(row=>row.tag==='v1.2.1'));
  assert.equal(rows.length,log.match(/^## \[/gm).length);
  assert.equal(rows.flatMap(row=>row.groups.flatMap(group=>group.items)).length,log.match(/^- /gm).length);
});

function elements(t) {
  const node = tag=>({
    tag, children:[], dataset:{}, textContent:'',
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children=nodes; },
    set innerHTML(_) { assert.fail('不能将远端内容作为 HTML 插入'); },
  });
  const fields = {releaseSummary:node('p'),releaseChanges:node('div')};
  const doc = {hidden:false,dialog:false,querySelector:()=>doc.dialog, getElementById:id=>fields[id],
    createElement:node,createDocumentFragment:()=>node('fragment')};
  const original=globalThis.document;
  globalThis.document=doc;
  t.after(()=>{ if (original) globalThis.document=original; else delete globalThis.document; });
  return {doc,fields};
}

const current='v1.3.0';
const literal='<img src=x onerror=alert(1)>';
const entry={tag:current,date:'2026-12-28',groups:[{title:'新增',items:[literal]}]};

test('远端说明作为普通文字展示，缺失新版记录时明确降级，历史列表逐版展开',t=>{
  const {fields}=elements(t);
  const box=fields.releaseChanges;
  renderEntries(box,[entry],{target:'v1.3.1'});
  const [missing,block]=box.children[0].children;
  assert.match(missing.textContent,/v1.3.1 的更新说明暂不可用/);
  assert.equal(block.children[1].children[1].children[0].textContent,literal);
  renderEntries(box,[entry],{history:true});
  const history=box.children[0].children;
  assert.equal(history.length,1);
  assert.equal(history[0].tag,'details');
  assert.equal(history[0].children[0].tag,'summary');
});

test('后台页面、旧页面和其他对话框不抢首次说明，读到说明后等当前操作完成再展示',async t=>{
  const {doc,fields}=elements(t);
  const state={current,notesPending:true,justUpdated:true};
  let reads=0, shown=0,finish;
  const notes=createReleaseNotes({
    call:async(action,data)=>{
      reads++;
      assert.equal(action,'whats-new');
      assert.equal(data.current,current);
      return new Promise(resolve=>{finish=resolve;});
    },
    modal:title=>{assert.match(title,/已更新到 v1.3.0/);shown++;},
    click:()=>{},
    onTaken:()=>{state.notesPending=false;notes.showIfReady(state,current);},
  });
  const check=()=>notes.showIfReady(state,current);
  notes.showIfReady(state,'v1.2.1');
  doc.hidden=true;
  check();
  doc.hidden=false;
  doc.dialog=true;
  check();
  assert.equal(reads,0);
  doc.dialog=false;
  check();
  check();
  assert.equal(reads,1);
  doc.dialog=true;
  finish({from:'v1.2.1',current,entries:[entry]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(shown,0);
  doc.dialog=false;
  check();
  check();
  assert.equal(shown,1);
  assert.equal(reads,1);
  assert.match(fields.releaseSummary.textContent,/v1.2.1 → v1.3.0/);
  assert.equal(versionNotice(state,current),'');
});
