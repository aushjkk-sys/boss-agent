import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guideSection } from '../src/web/guide.js';
import { taskNotice, greetingNotice, followupNotice } from '../src/web/mode-notices.js';
import { startWeb } from '../src/web/server.mjs';

test('说明页可直达各章节，导航、前端资源和历史数据完整', async t => {
  const server = await startWeb({ port:0, handlers:{} });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const html = await (await fetch(base)).text();
  assert.equal(guideSection('#guide'),'start');
  for (const name of ['start','modes','results','faq']) {
    assert.equal(guideSection('#guide/'+name),name);
    assert.ok(html.includes('aria-controls="guide-'+name+'"'));
    assert.ok(html.includes('id="guide-'+name+'"'));
  }
  for (const value of ['#tasks','#guide/other','#guide/../tasks']) assert.equal(guideSection(value),undefined);
  for (const word of ['data-view="guide"','id="guideQuery"','8 分 04 秒','10 分 56 秒','35 分 30 秒','137 个去重岗位','待核实']) assert.ok(html.includes(word),word);
  for (const file of ['guide.css','guide.js','mode-notices.js']) assert.equal((await fetch(base+'/'+file)).status,200);
});

test('模式提示随有效组合变化，已提取的词不再提示重复收费', () => {
  for (const keywordSource of ['manual','local','ai']) for (const ai of [true,false]) {
    for (const mode of ['platform','template','sequence','ai']) for (const pending of [true,false]) {
      const notice = taskNotice({keywordSource,ai,mode},pending);
      const charge = (keywordSource === 'ai' && pending) || ai || mode === 'ai';
      assert.equal(notice.billable,charge);
      assert.equal(notice.text.includes('费用'),charge);
      assert.equal(notice.text.includes('简历片段'),mode === 'ai');
      assert.equal(notice.text.includes('投递时不调用 AI'),!ai && mode !== 'ai');
      assert.equal(notice.text.includes('关闭 BOSS'),mode !== 'platform');
      assert.equal(notice.text.includes('2～3 条'),mode === 'sequence');
    }
  }
  assert.match(greetingNotice('template'),/完整职位标题/);
  assert.match(greetingNotice('ai','agent'),/备用模板/);
  assert.match(greetingNotice('ai','deepseek'),/费用/);
  assert.match(followupNotice('sequence'),/2～3 条/);
  assert.match(followupNotice('ai',false),/DEEPSEEK_API_KEY/);
  assert.match(followupNotice('ai',true),/不会发送简历或聊天记录/);
});
