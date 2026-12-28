import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { contactJob } from '../src/core/auto-contact.mjs';
import { executeApply, planSelectedJobs } from '../src/core/apply.mjs';
import { CHAT_URL, INBOX_API_EXPR, conversation } from '../src/core/chat.mjs';
import { buildDetailUrl, INSPECT_STARTCHAT_EXPR } from '../src/core/contact-page.mjs';
import { diagnosticScope, readDiagnostics } from '../src/core/diagnostics.mjs';
import { saveGreetingSettings } from '../src/core/greetings.mjs';
import { PAGE_RISK_EXPR } from '../src/core/safety.mjs';
import { loadTracker } from '../src/core/tracker.mjs';
import { saveResumeImage } from '../src/core/resume-image.mjs';

const job = {id:'job1',bossId:'boss1',bossName:'王先生',title:'Agent 实习生',company:'甲乙',city:'杭州'};
const url = buildDetailUrl(job.id);
const templates = ['您好，我对{岗位}感兴趣。','想了解团队负责的项目。'];
const setup = (t,opts={}) => {
  const env = {BOSS_JOB_HOME:mkdtempSync(join(tmpdir(),'boss-first-chat-'))};
  t.after(()=>rmSync(env.BOSS_JOB_HOME,{recursive:true,force:true}));
  const mode = opts.mode || 'sequence';
  saveGreetingSettings({mode,templates,sequence:[0,1],intervalSeconds:5},env);
  const {selected} = planSelectedJobs({jobs:[job],env});
  const actions = [], messages = [], history = [];
  let href = url, clicked = false, switched = false;
  const source = {encryptJobId:job.id,encryptBossId:job.bossId,uid:17,name:job.bossName,
    brandName:opts.blankBrand ? '' : job.company,title:'研发负责人',chatStatus:0,itemType:0,unreadMsgCount:0};
  const boss = {...source,securityId:'secret-never-log',friendSource:0,unreadCount:0,...opts.boss};
  const view = {boss,loading:false,isToTop:true};
  const element = props => ({dataset:{},isConnected:true,getBoundingClientRect:()=>({width:80,height:25}),
    closest:()=>null,querySelector:()=>null,getAttribute:()=>null,...props});
  const label = innerText => ({innerText});
  const header = {children:[source.name,opts.headerBrand ?? job.company,'',source.title].map(label)};
  const sidebar = opts.blankBrand ? {children:[source.name,opts.sidebarBrand ?? ''].map(label)} : header;
  const record = element({__vue__:view});
  const friend = element({parentElement:{__vue__:{source}},querySelector:s=>s==='.name-box'?sidebar:null,
    click(){actions.push('open');switched=true;}});
  const editor = element({textContent:opts.draft || '',focus(){},dispatchEvent(){}});
  const button = element({innerText:'发送',classList:{contains:()=>false},click(){
    const text = editor.textContent, mid = 101+messages.length, time = Date.now();
    actions.push(text);
    editor.textContent='';
    messages.push(element({dataset:{mid:String(mid)},classList:{contains:k=>k==='item-myself'},
      querySelector:s=>s==='.text-content'?label(text):s==='.message-status'?label('送达'):null}));
    history.push({mid,time,from:{uid:7},to:{uid:17},uncount:0});
    if (!opts.noReceipt) Object.assign(source,{lastMsg:text,lastTS:time,
      lastMessageInfo:{msgId:mid,fromId:7,toId:17,msgTime:time,showText:text}});
  }});
  const root = element({querySelector:s=>({'.base-info':header,'.position-name':label(job.title),'.chat-record':record})[s],
    querySelectorAll:s=>s==='.im-list .message-item'?messages:s.includes('#chat-input')?[editor]:s.includes('btn-send')?[button]:[]});
  const active = () => !opts.fromDetail || switched;
  const document = {
    querySelector:s=>s==='.chat-conversation .chat-record'&&active()?record:
      s==='.chat-conversation .base-info'&&active()?header:null,
    querySelectorAll:s=>{
      if (s==='.chat-conversation .chat-record') return active()?[record]:[];
      if (s==='.chat-conversation') return active()?[root]:[];
      if (s.includes('.friend-content')) return (opts.noRow || (s.includes('.selected')&&!active()))?[]:[friend];
      return [];
    },
  };
  class Event { constructor(type) { this.type=type; } }
  const context = {document,Event,KeyboardEvent:Event,getComputedStyle:()=>({}),URLSearchParams,AbortSignal,
    window:{ChatWebsocket:{client:{isConnected:()=>true}}},
    fetch:async input=>{
      const path=new URL(input).pathname;
      const data=path.endsWith('getBossData')?{data:{bossId:17,encryptBossId:job.bossId,
        encryptJobId:job.id,bothTalked:false,...opts.server}}:
        {hasMore:false,messages:history,...opts.history};
      return {ok:true,json:async()=>({code:0,zpData:data})};
    }};
  const cdp={send:async(method,args)=>{
    assert.equal(method,'Page.navigate');
    actions.push(args.url===url?'detail':'chat');
    href=args.url;
    return {};
  }};
  const evaluate = async(_,expr)=>{
    if (expr===INSPECT_STARTCHAT_EXPR) return inspect();
    if (expr===PAGE_RISK_EXPR) return {href,live:[],history:[],body:opts.risk && clicked?'请完成安全验证':''};
    if (expr===INBOX_API_EXPR) return {code:0,list:clicked ?
      (opts.list?.(source,messages.length) ?? (opts.noRow&&!messages.length?[]:[source])) : (opts.old?[source]:[])};
    if (expr.includes("return { status: 'ready' }")) {
      if(expr.includes('if (!false)')) return {status:'ready'};
      clicked=true;actions.push('contact');
      href=opts.redirect || (opts.fromDetail?url:CHAT_URL+'?example=secret-never-log');
      return {status:'clicked'};
    }
    return runInNewContext(expr,{...context,location:new URL(href)},{timeout:1000});
  };
  const inspect = async()=>({href,found:!clicked||href===url,hasJd:href===url,
    hasComposer:false,label:!clicked?'立即沟通':href===url?'继续沟通':''});
  const wait=async ms=>{
    if(ms===5000 && messages.length) opts.between?.({source,history,editor,view,root,header});
  };
  const picture=opts.picture ? {
    id:saveResumeImage(env,{base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}).id,
    wait:async()=>{},
    inbox:async()=>({identity:'account',items:[conversation(source)]}),
    deliver:async({reserve,expected})=>{
      reserve();
      actions.push('image');
      return {...expected,mid:'501',lastMsg:'[图片]',imageSaved:true};
    },
  } : null;
  const run=()=>diagnosticScope(env,'web','applications/next',()=>executeApply({
    cdp,port:123,env,candidates:selected,jobs:[job],picture,getIdentity:async()=>'account',
    contact:(item,options)=>contactJob(item,{...options,inspect,evaluate,wait,
      probe:async()=>opts.probe?.(messages.length) || 'off'}),
  }));
  return {env,actions,messages,run,editor,diagnostics:()=>readDiagnostics(env,{limit:150}).records};
};

test('独立聊天页与仅新建空会话两种首聊路径都只点一次沟通，按顺序核实两次发出记录',async t=>{
  for (const opts of [{},{noRow:true},{fromDetail:true}]) {
    const f=setup(t,opts);
    const result=await f.run();
    assert.equal(result.aborted,false,result.abortReason);
    assert.equal(result.results[0].confirmedCount,2);
    assert.deepEqual(f.actions,['detail','contact',...(opts.fromDetail?['chat','open']:[]),
      '您好，我对Agent 实习生感兴趣。',templates[1]]);
    assert.equal(f.diagnostics().filter(r=>r.stage==='greeting.inbox').length,2);
    assert.equal(f.diagnostics().filter(r=>r.stage==='greeting.clicked').length,2);
    assert.doesNotMatch(JSON.stringify(f.diagnostics()),/secret-never-log/);
    assert.equal((await f.run()).greetedCount,0);
    assert.equal(f.messages.length,2);
  }
});

test('单条模板共用独立聊天页，而且没有详情页沟通按钮也能完成',async t=>{
  const f=setup(t,{mode:'template'});
  const result=await f.run();
  assert.equal(result.aborted,false,result.abortReason);
  assert.equal(f.messages.length,1);
});

test('首聊回执逐项记录招聘者、消息编号、摘要和时间差，保留同号冲突的实际原因',async t=>{
  for (const [fields,change] of [
    ['uid',r=>{ r.uid=r.lastMessageInfo.toId=99; }],
    ['mid',r=>{ r.lastMessageInfo.msgId=333; }],
    ['summary,time',r=>{ r.lastMsg=r.lastMessageInfo.showText='摘要'; r.lastTS=r.lastMessageInfo.msgTime-=9000; }],
  ]) {
    const f=setup(t,{list:(source,n)=>{
      const copy=structuredClone(source);
      if (n) change(copy);
      return [copy];
    }});
    await f.run();
    const row=f.diagnostics().find(r=>r.stage==='greeting.inbox'&&r.result==='mismatch');
    assert.equal(row.mismatchFields,fields);
    assert.equal(row.expectedUid,17);
    assert.equal(row.actualUid,fields==='uid'?99:17);
    assert.equal(row.mid===row.receipt,fields!=='mid');
    assert.ok(row.reason);
    if (fields.includes('summary')) {
      assert.match(row.reason,/摘要.*早超过 5 秒/);
      assert.ok(row.deltaMs < -5000);
      assert.equal(row.deltaMs,row.messageTime-row.clickTime);
      assert.ok(row.expectedLength>row.inboxLength);
    }
    assert.doesNotMatch(JSON.stringify(row),/secret-never-log|您好，我对/);
  }
});

test('模拟勾选图片时，只有全部文字核实成功才交给图片流程，未开始与发送失败独立记录',async t=>{
  for (const mode of ['template','sequence']) {
    for (const success of [true,false]) {
      const f=setup(t,{mode,picture:true,history:{hasMore:!success}});
      const result=await f.run();
      const rows=f.diagnostics().reverse();
      const stages=rows.map(r=>r.stage);
      assert.ok(stages.includes('image.planned'));
      assert.equal(stages.includes('image.reserved'),success);
      assert.equal(stages.includes('image.notStarted'),!success);
      assert.equal(f.actions.includes('image'),success);
      if (success) {
        assert.equal(result.results[0].attachment.status,'sent');
        assert.equal(f.actions.at(-1),'image');
        assert.ok(stages.lastIndexOf('greeting.receipt')<stages.indexOf('image.afterContact'));
        assert.ok(stages.indexOf('image.confirmed')>stages.indexOf('image.reserved'));
      } else {
        const failed=rows.find(r=>r.stage==='apply.failed');
        assert.equal(failed.greetingAttempted,false);
        assert.equal(failed.imageStatus,'not_started');
        assert.equal(result.results[0].status,'pending');
        assert.equal(rows.find(r=>r.stage==='greeting.surface').pagePath,'/web/geek/chat');
        assert.equal(rows.find(r=>r.stage==='image.notStarted').attempted,false);
        assert.ok(!stages.includes('image.afterContact'));
      }
    }
  }
});

test('首聊列表公司为空时，以原岗位、完整页头、同一选中行和服务器公司名核实单条与组合回执',async t=>{
  for (const mode of ['template','sequence']) {
    const f=setup(t,{mode,blankBrand:true,server:{companyName:job.company}});
    const result=await f.run();
    assert.equal(result.aborted,false,result.abortReason);
    assert.equal(f.actions.filter(a=>a==='contact').length,1);
    assert.equal(f.actions.includes('open'),false);
    assert.equal(f.messages.length,mode==='sequence'?2:1);
    assert.ok(f.diagnostics().some(r=>r.stage==='greeting.employer'&&r.status==='ok'));
  }
});

test('缺公司时任何身份歧义、非空历史、未读或缺少选中行都不发送',async t=>{
  for(const change of [
    {server:{}},{server:{companyName:'其他企业'}},{headerBrand:'别的公司'},{headerBrand:''},
    {sidebarBrand:'其他企业'},{noRow:true},{boss:{brandName:'另一家'}},{boss:{uid:99}},
    {server:{companyName:job.company,bothTalked:true}},{history:{hasMore:true}},
    {list:()=>[]},{list:r=>[{...r,brandName:'其他公司'}]},{list:r=>[{...r,title:'其他职位'}]},
    {list:r=>[{...r,unreadMsgCount:1}]},{list:r=>[{...r,encryptJobId:'other'}]},
  ]){
    const f=setup(t,{blankBrand:true,server:{companyName:job.company},...change});
    assert.equal((await f.run()).aborted,true,JSON.stringify(change));
    assert.deepEqual(f.actions.filter(a=>a!=='detail'),['contact']);
    assert.equal(f.messages.length,0);
  }
});

test('空公司列表的组合发送中，页头、服务器回执或招聘者身份变动立即停止',async t=>{
  for (const between of [
    ({header})=>{header.children[1].innerText='其他企业';},
    ({source})=>{source.uid=50;},
    ({source})=>{source.brandName='其他企业';},
    ({history})=>{history.push({mid:902,from:{uid:17},uncount:0});},
  ]) {
    const f=setup(t,{blankBrand:true,server:{companyName:job.company},between});
    const result=await f.run();
    assert.equal(result.aborted,true);
    assert.equal(f.messages.length,1);
  }
});

test('首聊未核实前从不发送，也不在其他页面、旧会话或未核实历史中寻找替代收件人',async t=>{
  for (const opts of [
    {redirect:CHAT_URL+'-other'},{redirect:'https://example.com/web/geek/chat'},{redirect:buildDetailUrl('other')},
    {fromDetail:true,noRow:true},{old:true},{boss:{encryptBossId:'other'}},{boss:{encryptJobId:'other'}},
    {boss:{lastText:'已有消息'}},{draft:'我自己的草稿'},{server:{bothTalked:true}},{server:{encryptJobId:'other'}},
    {history:{hasMore:true}},{history:{messages:[{from:{uid:17},uncount:0,mid:323}]}},
    {list:r=>[r,r]},{list:r=>[{...r,unreadMsgCount:1}]},{list:r=>[{...r,lastMsg:'平台招呼'}]},
    {list:r=>[{...r,encryptJobId:'other'}]},{risk:true},
  ]) {
    const f=setup(t,opts);
    const result=await f.run();
    assert.equal(result.aborted,true,JSON.stringify(opts));
    assert.equal(f.messages.length,0);
    assert.equal(f.actions.filter(a=>a==='contact').length,1);
    assert.equal(f.editor.textContent,opts.draft||'');
    assert.equal(f.diagnostics().find(r=>r.stage==='greeting.stopped').greetingAttempted,false);
  }
});

test('首条后收到回复、会话被替换、切换开关、出现草稿或缺回执，均不再发下一条',async t=>{
  for (const opts of [
    {between:({source})=>{source.unreadMsgCount=1;}},
    {between:({history})=>history.push({mid:123,from:{uid:17},uncount:0})},
    {between:({view})=>{view.boss.encryptJobId='other';}},
    {between:({editor})=>{editor.textContent='手动输入';}},
    {between:({root})=>{root.dataset={};}},
    {probe:n=>n?'on':'off'},{noReceipt:true},
  ]) {
    const f=setup(t,opts);
    const result=await f.run();
    assert.equal(result.aborted,true,result.abortReason);
    assert.equal(result.results[0].confirmedCount,opts.noReceipt?0:1,result.abortReason);
    assert.equal(result.results[0].attemptedCount,1);
    assert.equal(result.results[0].contactClicked,true);
    assert.equal(f.diagnostics().find(r=>r.stage==='greeting.stopped').attemptedCount,1);
    assert.equal(loadTracker(f.env).jobs[job.id].status,'pending');
    assert.equal((await f.run()).greetedCount,0);
    assert.equal(f.messages.length,1);
  }
});
