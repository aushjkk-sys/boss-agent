import {test} from 'node:test';
import assert from 'node:assert/strict';
import {describeProblem,noticeQueue,outcomeNotice,requestApi,transientError} from '../src/web/feedback.js';
import {deliveryFacts,deliveryReason} from '../src/web/delivery.js';

test('响应包含完整编号和操作；登录失败提供入口，传输失败不自动重试',async()=>{
  const trace = '12345678-1234-1234-1234-123456789abc';
  const send = async()=>Response.json({error:'请先登录 BOSS 直聘，再核对任务',code:'session'},
    {status:400,headers:{'X-Boss-Trace':trace}});
  await assert.rejects(requestApi('tasks/preview',{},send),err=>{
    const notice = describeProblem(err);
    assert.equal(err.status,400);
    assert.equal(notice.trace,trace);
    assert.equal(notice.action,'login');
    assert.match(notice.title,/任务未启动/);
    assert.equal(transientError(err),false);
    return true;
  });
  for (const code of ['offline','invalid_response']) {
    let calls = 0;
    await assert.rejects(requestApi('applications/next',{},async()=>{
      calls++;
      if (code === 'offline') throw new TypeError('fetch failed');
      return new Response('<html>');
    }),err=>{
      assert.equal(err.code,code);
      assert.match(describeProblem(err).detail,/勿重复提交/);
      return true;
    });
    assert.equal(calls,1);
  }
  const bug = describeProblem(new TypeError('Cannot read private properties'));
  assert.doesNotMatch(bug.detail,/无法连接|private/);
  assert.equal(describeProblem({message:'按起薪筛选时，最高值需大于最低值',route:'tasks/preview'}).field,'taskCeiling');
  assert.equal(describeProblem({message:'请先到「我的简历」保存图片简历'}).action,'resume');
});

test('同一轮询错误只提示一次，手动重试可再次报错，后台刷新不覆盖用户的错误',()=>{
  const q = noticeQueue();
  const task = {title:'暂时无法刷新',trace:'a'};
  q.put('poll',task);
  const first = q.current();
  q.put('poll',{...task,trace:'b'});
  assert.equal(q.current(),first);
  q.put('user',{title:'请填写工作城市'});
  q.put('settings',{title:'本机设置无法读取'});
  assert.equal(q.current().source,'user');
  q.dismiss(q.current());
  assert.equal(q.current().source,'settings');
  q.dismiss(q.current());
  q.dismiss(first);
  q.put('poll',{...task,trace:'c'});
  assert.equal(q.current(),undefined);
  q.put('user',{title:'请填写工作城市'});
  assert.equal(q.current().source,'user');
  q.put('user',null);
  q.put('poll',null);
  q.put('poll',{...task,trace:'d'});
  assert.equal(q.current().issue.trace,'d');
  q.clear();
  assert.equal(q.current(),undefined);
});

test('保留不确定性，已预约不等于已点击，未收到文字回执不等于图片上传失败',()=>{
  const pending = deliveryFacts({status:'pending',greetingTotal:2,confirmedCount:0,imageStatus:'not_started'});
  const reason = deliveryReason('无法确认点击结果',pending);
  assert.match(reason,/是否已发起沟通待核实.*图片未启动发送/);
  assert.doesNotMatch(reason,/已点「立即沟通」|图片上传失败|第 1 条未开始/);
  const picture = deliveryFacts({status:'greeted_custom',greetingTotal:2,attachment:{status:'pending'}});
  assert.match(deliveryReason('',picture),/首次沟通已确认.*2\/2.*只需核对原会话中的图片/);
});

test('成功响应中包含的业务中断也提示，正常结束和用户手动暂停不报错',()=>{
  const issue = {trace:'run-step',label:'示例科技',delivery:{image:'pending',contact:'confirmed'}};
  const stopped = {runId:'run-1',state:'stopped',reason:'只需核对原会话中的图片',issue};
  const notice = outcomeNotice('自动海投',stopped);
  assert.match(notice.title,/图片待核实/);
  assert.match(notice.detail,/示例科技.*\n.*图片/);
  assert.equal(notice.trace,'run-step');
  for (const [state,reason] of [['paused','已暂停，进度已保存在本机'],['stopped','已手动停止'],['done','已达到本次指定投递数量']]) {
    assert.equal(outcomeNotice('HR 跟进',{state,reason}),null);
  }
  assert.ok(outcomeNotice('HR 跟进',{state:'paused',reason:'服务曾中断，请检查任务'}));
  assert.equal(transientError({status:400,code:'stale_run'}),false);
  assert.equal(transientError({status:500,code:'internal'}),false);
  assert.equal(transientError({code:'offline'}),true);
});
