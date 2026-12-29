import { createContext, runInContext } from 'node:vm';
import { contactJob } from '../../src/core/auto-contact.mjs';
import { searchTaskPage } from '../../src/core/search.mjs';

// Only the remote site and elapsed time are simulated. The Web task, search
// parser, detail verification, observer, dialog actions and receipts are real
// production code. No Chrome, credentials or network access to BOSS.
export const mismatchText = '工作经历不匹配\n\n您的工作经历与该岗位要求不匹配，得到回复的概率较低，建议您选择其他职位沟通。\n\n个人中心';

export function noticeReplay({ previous = 0, finalPrompt = '', duplicateCompanies = false, mismatchJobs = [], onStep = () => {} } = {}) {
  const clicks = [], actions = [], receipts = [], pages = [];
  let clock = new Date().setHours(8,0,0,0);
  const row = n => ({encryptJobId:'job'+n,encryptBossId:'hr'+n,
    brandName:'回放公司'+(duplicateCompanies && n%10===0 ? n-1 : n),
    jobName:'Agent 实习生 '+n,cityName:'杭州',bossName:'招聘者'+n,salaryDesc:'200-300元/天',jobValidStatus:1});
  const visible = {getBoundingClientRect:()=>({left:0,top:0,width:460,height:161}),closest:()=>null};
  function load(url) {
    const location = new URL(url);
    const job = row(Number(location.pathname.match(/job(\d+)\.html/)?.[1]));
    const fields = {'.job-name':job.jobName,'.job-sec-text':'开发 Agent 应用','.text-city':job.cityName,
      '.salary':job.salaryDesc,'.level-list .company-name':job.brandName,'.job-boss-info':job.bossName};
    let dialog, observe, contacted = false;
    function show(text, labels, accept) {
      const buttons = labels.map(innerText=>({...visible,innerText,matches:()=>false,
        click() {
          actions.push({at:previous+receipts.length,innerText});
          if (!accept) throw Error('不得点击发出消息后的回执按钮');
          accept();
        }}));
      dialog = {...visible,innerText:text,matches:()=>true,contains:()=>false,querySelector:()=>null,
        querySelectorAll:selector=>selector.startsWith('button') ? buttons : []};
      observe();
    }
    function confirm() {
      contacted = true;
      receipts.push(job);
      show('已向BOSS发送消息\n测试问候\n留在此页继续沟通',['关闭','留在此页','继续沟通']);
    }
    const button = {...visible,get innerText() { return contacted ? '继续沟通' : '立即沟通'; },
      getAttribute:key=>key === 'data-isfriend' ? String(Number(contacted)) : null,
      click() {
        clicks.push(job.encryptJobId);
        const used = previous + receipts.length;
        if (mismatchJobs.includes(job.encryptJobId)) return show(mismatchText,['个人中心']);
        // Captured just before BOSS created the 121st conversation. The
        // existing button still said 立即沟通. Only 好 completed the action.
        if (used === 120) show('温馨提示\n\n您今天已与120位BOSS沟通，还剩30次沟通机会哦\n\n好',['好'],confirm);
        else if (used === 149 && finalPrompt) show(finalPrompt,['好'],confirm);
        else if (used >= 150) show('您已达到沟通上限\n\n您今天已与150位BOSS沟通，休息一下，明天再来吧～\n\n确定',['确定']);
        else confirm();
      }};
    return createContext({
      location, getComputedStyle:()=>({visibility:'visible'}),
      document:{readyState:'complete',body:{innerText:'职位详情'},querySelector:sel=>fields[sel] ? {innerText:fields[sel]} : null,
        querySelectorAll(sel) {
          if (sel.includes('.btn-startchat')) return [button];
          return dialog && sel.includes('.dialog-wrap') ? [dialog] : [];
        }},
      MutationObserver:class { constructor(cb) { observe = cb; } observe(){} disconnect(){} },
      setTimeout:()=>1,clearTimeout:()=>{},
    });
  }
  let context = load('https://www.zhipin.com/');
  const cdp = {close(){}, async send(method,args) {
    if (method === 'Page.navigate') { context = load(args.url); return {}; }
    if (method === 'Page.captureScreenshot') return {};
    if (method !== 'Runtime.evaluate') throw Error(method);
    if (args.expression.includes('joblist.json')) {
      const page = Number(context.location.searchParams.get('page') || 1);
      pages.push(page);
      const list = Array.from({length:30},(_,i)=>row((page-1)*30+i+1));
      return {result:{value:{code:0,hasMore:page<6,list}}};
    }
    return {result:{value:runInContext(args.expression,context)}};
  }};
  const taskOptions = {
    now:()=>clock, random:()=>0, getIdentity:async ()=>'offline-replay',
    connect:async()=>({port:0,cdp}),
    search:opts=>searchTaskPage({...opts,ready:async()=>{}}),
    contact:(job,opts)=>contactJob(job,{...opts,wait:async()=>{}}),
    schedule(fn,delay) {
      const handle = setImmediate(async()=>{ clock+=delay; await fn(); onStep(); });
      return ()=>clearImmediate(handle);
    },
  };
  return {taskOptions,clicks,actions,receipts,pages};
}
