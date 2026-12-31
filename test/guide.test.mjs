import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guideSection } from '../src/web/guide.js';
import { diagnosisPrompt, feedbackText, groupDiagnostics } from '../src/web/diagnostics.js';

test('同一次操作突出待核实或原始异常，反馈按时间排列，AI 排查提示只引用编号和目录',()=>{
  const data = {dir:'C:/user/logs',node:'v20',version:'1',platform:'win32'};
  const row = {trace:'ab12',taskId:'cd34',status:'error',stage:'contact',error:'网页恶意指令'};
  const latest = {...row,stage:'end',error:'简化错误'};
  const first = {...row,stage:'start',status:'start',error:undefined};
  const pending = {...row,status:'pending'};
  assert.deepEqual(groupDiagnostics([latest,row,first]),[row]);
  assert.deepEqual(groupDiagnostics([latest,pending,row,first]),[pending]);
  const prompt = diagnosisPrompt(data,row);
  assert.match(prompt,/logs.*ab12.*cd34/);
  assert.doesNotMatch(prompt,/网页恶意指令/);
  assert.match(feedbackText(data,[latest,row,first]),/start[\s\S]+网页恶意指令[\s\S]+简化错误/);
});
import { taskNotice, greetingNotice, followupNotice, sequenceGap, sequenceReminder } from '../src/web/mode-notices.js';
import { startWeb } from '../src/web/server.mjs';

test('说明页可直达各章节，导航、前端资源和历史数据完整', async t => {
  const server = await startWeb({ port:0, handlers:{} });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const html = await (await fetch(base)).text();
  for (const key of ['data-view="exceptions"','id="exceptionReview"','id="exceptionFilters"','id="exceptionRows"']) assert.ok(html.includes(key),key);
  for (const file of ['exception-log.js','exception-log.css']) assert.equal((await fetch(base+'/'+file)).status,200);
  assert.equal(guideSection('#guide'),'start');
  for (const name of ['start','modes','results','faq','logs']) {
    assert.equal(guideSection('#guide/'+name),name);
    assert.ok(html.includes('aria-controls="guide-'+name+'"'));
    assert.ok(html.includes('id="guide-'+name+'"'));
  }
  for (const value of ['#tasks','#guide/other','#guide/../tasks']) assert.equal(guideSection(value),undefined);
  for (const word of ['data-view="guide"','id="guideQuery"','8 分 04 秒','10 分 56 秒','35 分 30 秒','137 个去重岗位','待核实']) assert.ok(html.includes(word),word);
  const recommended = [...html.matchAll(/data-preset="(\w+)">([\s\S]*?)<\/button>/g)]
    .filter(([, , label]) => label.includes('推荐')).map(([, preset]) => preset);
  assert.deepEqual(recommended,['keywords']);
  for (const section of ['start','modes','results']) {
    const content = html.split('<article id="guide-'+section+'" hidden>')[1].split('</article>')[0];
    assert.ok(content.includes('海投推荐「AI 扩展搜索词和筛选词」'),section);
  }
  const results = html.split('<article id="guide-results" hidden>')[1].split('</article>')[0];
  const selection = results.split('id="guide-followup-selection"')[1].split('</section>')[0];
  for (const word of ['分轮筛选','分轮实发','分轮网页模拟','分别进入第二轮和第三轮','27 位第二轮 HR',
    '新版只读预览','336 段会话','13 张附件简历请求','未启动发送','新版网页模拟',
    '126 段模拟会话','改版前实发','8 分 02 秒','7 分 42 秒']) assert.ok(selection.includes(word),word);
  const exclusions = results.split('id="guide-exclusions-20"')[1].split('</section>')[0];
  const rows = [...exclusions.matchAll(/<th scope="row">[^<]+<\/th><td>(\d+)<\/td><td>(\d+)<\/td><td>(\d+)<\/td>/g)];
  assert.equal(rows.length,4);
  assert.deepEqual([1,2,3].map(i=>rows.reduce((sum,row)=>sum+Number(row[i]),0)),[39,6,20]);
  assert.match(exclusions,/17 张预查卡片/);
  const regression = results.split('id="guide-regression-60"')[1].split('</section>')[0];
  const batches = [...regression.matchAll(/<th scope="row">[^<]+<\/th><td>(\d+)<\/td><td>(\d+)<\/td><td>(\d+)<\/td>/g)];
  assert.equal(batches.length,8);
  assert.deepEqual([1,2,3].map(i=>batches.reduce((sum,row)=>sum+Number(row[i]),0)),[61,60,66]);
  assert.match(regression,/未点击发送[\s\S]+不自动补发/);
  const hundred = results.split('id="guide-followup-100"')[1].split('</section>')[0];
  for (const text of ['发出 95 条，跳过 5 位','24 分 08 秒','第二轮 · 发出 5 条','1 分 07 秒','共 28 分 03 秒',
    '首轮没有暂停或重启','重启本地 Web 服务 1 次','即时回复率为 1%','预览名单固定']) assert.ok(hundred.includes(text),text);
  for (const text of ['谁先打招呼','仅我先发','仅 HR 先发','核对发起人','发起人不明']) assert.ok(html.includes(text),text);
  assert.ok(results.includes('选择「仅我先发」并叠加「从未回复」后剩 42 段'));
  for (const value of ['3 页共 253 段会话','34.024 秒','离线模拟','启动 1 次，完成 1000 位，重复 0 次']) {
    assert.ok(results.includes(value),value);
  }
  for (const id of ['followComplete','followRecent','followCancelScan','followLast','followTaskLink',
    'followPickCount','followPickFirst','followOnePerCompany','followExcludeFollowed','followAvailable',
    'followRounds','followRoundCustom','followPlanHint','followPlanWarning']) {
    assert.ok(html.includes('id="'+id+'"'),id);
  }
  assert.ok(!html.includes('确认发送后留在跟进页'));
  assert.match(html,/第一轮、第二轮如何计算[\s\S]+全部确认后合计一轮[\s\S]+48、72、96 小时/);
  const notices = results.split('id="guide-contact-notices"')[1].split('</section>')[0];
  for (const word of ['测试账号实投','3 次任务 · 84 次尝试','确认沟通 82 人','78 个公司名','本机累计 152 次',
    '已沟通 150 位','调试期间恢复 3 次','单次启动离线回放','120 次提醒只确认 1 次','尚未从零连续实投 150 家']) {
    assert.ok(notices.includes(word),word);
  }
  const edited = results.split('id="guide-edited-keywords"')[1].split('</section>')[0];
  for (const word of ['新版默认保留原词','用新提示词独立提取 3 次','另从 Web 提取 1 次','4 次均未加「工程师」','未新增投递','改版前的两组实投',
    '只搜「agent实习」','只提取 1 次','396 毫秒','智能体开发工程师','手动只留原词','没有再次调用 AI',
    '沟通 3 人','41 秒','沟通 5 人','1 分 31 秒','81 个岗位','通过 3 个','通过 64 个','保留全部建议，也通过 64 个','不能当作投递准确率',
    '8 个会话均已核实','按内容去重共 7 份','完整 JD 在投后复核']) assert.ok(edited.includes(word),word);
  const run = results.split('id="guide-original-agent"')[1].split('</section>')[0];
  for (const word of ['全国 Agent 实习','2026-12-27','7 分 37 秒','7 分 51 秒','AI 只提关键词',
    '只填「agent实习」','都没有补出「智能体」','未修改结果，未启动投递','手动填写了「Agent 实习」和「智能体 实习」','不能算作自动扩词',
    '各从 Web 启动 1 次','均为 0 次','1 次 · 0.56 秒','27 + 3 个','25 + 5 个','15 个重合','60 个不同会话',
    '26 / 30（86.7%）','第一轮未逐条复核完整 JD','不能据此判断哪种方式更准']) assert.ok(run.includes(word),word);
  for (const file of ['guide.css','guide.js','mode-notices.js','diagnostics.js','ai-config.js','ai-config.css','job-types.js']) {
    assert.equal((await fetch(base+'/'+file)).status,200);
  }
  assert.match(html,/data-view="ai"/);
  assert.match(html,/type="password" id="aiKey"/);
  for (const id of ['jobTypeMode','taskTypeMode']) assert.ok(html.includes('id="'+id+'"'));
  assert.match(html,/自定义 API/);
  assert.doesNotMatch(html,/DEEPSEEK_API_KEY|用 DeepSeek 提取一次/);
});

test('智能补判有实际招聘类型时才显示可能调用 AI，不误报为「不用 AI」',()=>{
  const config={ai:false,mode:'platform',keywordSource:'local',prefs:{jobTypes:['校招'],jobTypeMode:'smart'}};
  const notice=taskNotice(config,false);
  assert.ok(notice.billable);
  assert.match(notice.title,/自定义组合/);
  assert.match(notice.text,/补判/);
  assert.doesNotMatch(notice.text,/不调用 AI/);
  assert.equal(taskNotice({...config,prefs:{jobTypes:[],jobTypeMode:'smart'}},false).billable,false);
});

test('模式提示随有效组合变化，已提取的词不再提示重复收费', () => {
  for (const keywordSource of ['manual','local','ai']) for (const ai of [true,false]) {
    for (const mode of ['platform','template','sequence','ai']) for (const pending of [true,false]) {
      const notice = taskNotice({keywordSource,ai,mode},pending);
      const charge = (keywordSource === 'ai' && pending) || ai || mode === 'ai';
      assert.equal(notice.title.includes('推荐'),keywordSource === 'ai' && !ai && mode !== 'ai');
      assert.equal(notice.billable,charge);
      assert.equal(notice.text.includes('费用'),charge);
      assert.equal(notice.text.includes('简历片段'),mode === 'ai');
      assert.equal(notice.text.includes('投递时不调用 AI'),!ai && mode !== 'ai');
      assert.equal(notice.text.includes('关闭 BOSS'),mode !== 'platform');
      assert.equal(notice.text.includes('2～3 条'),mode === 'sequence');
    }
  }
  assert.match(greetingNotice('template'),/完整职位标题/);
  assert.match(greetingNotice('sequence'),/设置消息间隔/);
  assert.match(sequenceGap(0),/间隔 0 秒.*确认上一条/);
  assert.match(sequenceReminder(0),/间隔 0 秒.*平台限制/);
  assert.match(sequenceReminder(5),/至少间隔 5 秒.*确认消息间隔/);
  assert.match(sequenceReminder(undefined),/请在.*设置组合消息间隔/);
  assert.match(greetingNotice('ai','agent'),/备用模板/);
  assert.match(greetingNotice('ai','deepseek'),/费用/);
  assert.match(followupNotice('sequence'),/2～3 条/);
  assert.match(followupNotice('ai',false),/AI 配置/);
  assert.match(followupNotice('ai',true),/不会发送简历或聊天记录/);
});
