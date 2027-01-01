import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { MCP_TOOL_HANDLERS } from '../mcp.mjs';
import { BrowserRuntimeError } from '../core/cdp.mjs';
import { browserKind } from '../core/chrome.mjs';
import { AI_DEFAULTS, AiConfigError, aiStatus, resetAiConfig, saveAiConfig, testAiConfig } from '../core/ai-config.mjs';
import { withApplyLock } from '../core/apply-lock.mjs';
import { retryLocalStorage, StorageError, storageStatus } from '../core/database.mjs';
import { createUpdater, UpdateError } from '../core/updates.mjs';
import { dashboardId } from './launcher.mjs';
import { loadResume, saveResume } from '../core/resume.mjs';
import { resumeImage, saveResumeImage, removeResumeImage, ResumeImageError } from '../core/resume-image.mjs';
import { GREETING_DEFAULTS, GreetingError, loadGreetingSettings, saveGreetingSettings,
  validateGreetingSettings, prepareGreeting, settingsVersion, generateTaskKeywords, generateSearchQueries, usesModelApi } from '../core/greetings.mjs';
import { check, keywordSuggestions, searchSuggestions } from './task-rules.mjs';
import { programKeywords, uniqueTerms } from './task-keywords.js';
import { disablePlatformGreeting, readPlatformGreeting } from '../core/greeting-guard.mjs';
import { createFollowups } from '../core/followups.mjs';
import { listWorkbench, saveWorkbench, WorkbenchError } from '../core/workbench.mjs';
import { workbenchQuery } from './workbench-pages.mjs';
import { importWorkbench, pendingImport, resolveImport } from '../core/workbench-import.mjs';
import { FollowupError } from '../core/followup-page.mjs';
import { attachDetail, createWorkspace, InputError, persistPrefs, validatePrefs } from './workspace.mjs';
import { unfiltered } from './job-types.js';
import { createApplications } from './applications.mjs';
import { createTaskCenter } from './task-center.mjs';
import { exceptionStatus, ExceptionSettingsError, saveExceptionSettings, reviewExceptions } from '../core/task-exceptions.mjs';
import { classifyFailure, diagnosticScope, failure, identify, record, recordLoginState, readDiagnostics, readExceptionLog, readRetainedTrace } from '../core/diagnostics.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/workbench.js', ['workbench.js', 'text/javascript']],
  ['/workbench.css', ['workbench.css', 'text/css']],
  ['/workbench-list.js', ['workbench-list.js', 'text/javascript']],
  ['/feedback.js', ['feedback.js', 'text/javascript']],
  ['/updates.js', ['updates.js', 'text/javascript']],
  ['/update-progress.js', ['update-progress.js', 'text/javascript']],
  ['/release-notes.js', ['release-notes.js', 'text/javascript']],
  ['/updates.css', ['updates.css', 'text/css']],
  ['/ai-config.js', ['ai-config.js', 'text/javascript']],
  ['/ai-config.css', ['ai-config.css', 'text/css']],
  ['/activity.js', ['activity.js', 'text/javascript']],
  ['/exclusions.js', ['exclusions.js', 'text/javascript']],
  ['/resume-image.js', ['resume-image.js', 'text/javascript']],
  ['/resume-image.css', ['resume-image.css', 'text/css']],
  ['/guide.js', ['guide.js', 'text/javascript']],
  ['/diagnostics.js', ['diagnostics.js', 'text/javascript']],
  ['/delivery.js', ['delivery.js', 'text/javascript']],
  ['/guide.css', ['guide.css', 'text/css']],
  ['/mode-notices.js', ['mode-notices.js', 'text/javascript']],
  ['/tasks.js', ['tasks.js', 'text/javascript']],
  ['/task-exceptions.js', ['task-exceptions.js', 'text/javascript']],
  ['/exception-log.js', ['exception-log.js', 'text/javascript']],
  ['/exception-log.css', ['exception-log.css', 'text/css']],
  ['/task-keywords.js', ['task-keywords.js', 'text/javascript']],
  ['/job-types.js', ['job-types.js', 'text/javascript']],
  ['/tasks.css', ['tasks.css', 'text/css']],
  ['/applications.js', ['applications.js', 'text/javascript']],
  ['/apply-speed.js', ['apply-speed.js', 'text/javascript']],
  ['/applications.css', ['applications.css', 'text/css']],
  ['/greetings.js', ['greetings.js', 'text/javascript']],
  ['/platform-greeting.js', ['platform-greeting.js', 'text/javascript']],
  ['/greetings.css', ['greetings.css', 'text/css']],
  ['/followups.js', ['followups.js', 'text/javascript']],
  ['/core/followup-plan.mjs', ['../core/followup-plan.mjs', 'text/javascript']],
  ['/core/workbench-model.mjs', ['../core/workbench-model.mjs', 'text/javascript']],
  ['/followups.css', ['followups.css', 'text/css']],
  ['/icons.js', ['icons.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/mark.svg', ['mark.svg', 'image/svg+xml']],
]);

// Strict allowlist. In particular, never replay /start, /next or an import.
const localReadsAndEdits = new Set(['workbench','workbench/save','history','tasks/list','preview']);

async function jsonBody(req, limit = 1024 * 1024) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new InputError('请求必须为 JSON');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new InputError(limit > 1024 * 1024 ? '图片简历最大 5 MB' : '请求超过 1 MB');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* Report a generic parse error without echoing local data. */ }
  throw new InputError('请求格式无效');
}

function browserError(error) {
  if (error?.code==='BROWSER_NOT_FOUND') return '无法使用指定的浏览器，请改选「自动」或检查浏览器安装和 CHROME_PATH 设置。原连接未更改。';
  if (error instanceof BrowserRuntimeError) return error.message;
  const msg = String(error?.message || '');
  if (/超时|timed? ?out/i.test(msg)) return '等待专用浏览器响应超时，请检查窗口是否打开、网络是否正常';
  if (/ECONNREFUSED|ECONNRESET|socket closed|fetch failed/i.test(msg)) return '专用浏览器连接中断，请检查窗口和网络连接';
  if (/登录|cookie/i.test(msg)) return '请打开 BOSS 登录窗口，完成扫码后刷新连接状态';
  if (/当日沟通人数上限|今日沟通人数已达上限/.test(msg)) return 'BOSS 提示今日沟通已达上限，已停止本次操作，请明天再试';
  if (/验证|风控|限制/.test(msg)) return '请在专用浏览器中检查 BOSS 的安全提示';
  if (/无法识别城市/.test(msg)) return '无法识别城市，请检查城市名';
  if (/未找到 Chrome/.test(msg)) return '请先安装 Chrome 或 Edge';
  return '未能完成浏览器操作，请检查专用窗口中的页面和提示';
}

export function publicError(err) {
  if (err instanceof StorageError) return {status:500,code:'filesystem',error:err.message};
  if (err instanceof InputError || err instanceof ExceptionSettingsError || err instanceof WorkbenchError || err instanceof UpdateError || err instanceof AiConfigError ||
      err instanceof GreetingError || err instanceof FollowupError || err instanceof ResumeImageError) {
    const code = err instanceof AiConfigError ? 'ai' : classifyFailure(err.message);
    return {status:400,error:err.message,code:code === 'exception' ? 'input' : code};
  }
  if (err?.code === 'ENOSPC') return {status:500,code:'filesystem',error:'本机磁盘空间不足，请先清理空间，再核对保存结果'};
  if (['EACCES','EPERM','EROFS','ENOTDIR','EISDIR','EBUSY','ENOENT','EIO'].includes(err?.code)) {
    return {status:500,code:'filesystem',error:'本地读写失败，请检查数据目录、文件占用和读写权限'};
  }
  const code = classifyFailure(String(err?.message || ''));
  if (code === 'connection' || code === 'timeout') return {status:500,code,error:browserError(err)};
  return {status:500,code:'internal',error:'管理台处理请求时出现异常，请查看本次日志，核对操作是否完成'};
}

export function createWebServer({ env = process.env, handlers = MCP_TOOL_HANDLERS,
  probe = readPlatformGreeting, disableGreeting = disablePlatformGreeting, generate, extractKeywords = generateTaskKeywords,
  expandKeywords = generateSearchQueries,
  followupOptions, applicationOptions, taskOptions, updateOptions, onUpdated, workbenchInbox } = {}) {
  const workspace = createWorkspace(env);
  const applications = createApplications({ generate, ...applicationOptions, env, workspace });
  const followups = createFollowups({ ...followupOptions, env, port:() => server.address()?.port });
  let busy = false;
  let generating = false;
  let extracting = false;
  let testing = false;
  const tasks = createTaskCenter({ generate, ...taskOptions, env, port:() => server.address()?.port,
    available:() => !busy && !applications.status().activeRunId && !followups.running() });
  let requests = 0, closing = false, startingUpdate = false;
  const updates = createUpdater({ ...updateOptions, env, managed:typeof onUpdated==='function',
    idle:() => !closing && server.listening && !requests && !busy && !generating && !extracting && !testing &&
      !tasks.active() && !applications.status().activeRunId && !followups.running() });
  function restart() {
    if (closing) return;
    closing = true;
    server.close(() => onUpdated(updates.status().installed));
  }
  // One timer per managed service, independent of how many tabs are open.
  // A busy service only checks its local locks between remote checks.
  let idleTimer, idleRunning=false;
  function scheduleIdle() {
    clearTimeout(idleTimer);
    if (!onUpdated || closing || !server.listening || startingUpdate || idleRunning) return;
    const info=updates.status();
    if (info.mode!=='idle' || info.installing || info.installed || info.checking) return;
    const delay=info.waitingForIdle ? Math.min(5000,info.nextCheckInMs) : info.token ? 0 : info.nextCheckInMs;
    idleTimer=setTimeout(runIdle,delay);
    idleTimer.unref();
  }
  async function runIdle() {
    if (closing || !server.listening || idleRunning || updates.status().mode!=='idle') return;
    idleRunning=true;
    try {
      await diagnosticScope(env,'web','updates/idle',async()=>{
        await updates.inspect();
        // The user can change mode or start a job while Git is checking.
        const info=updates.status();
        if (closing || !server.listening || info.mode!=='idle' || !info.token) return;
        await updates.install({token:info.token,confirm:true});
        restart();
      },{quiet:true});
    } catch { /* The updater keeps the cause for the next status request. */ }
    finally { idleRunning=false; scheduleIdle(); }
  }
  const browserActions = new Set(['/api/login','/api/search','/api/detail','/api/greetings/platform','/api/greetings/disable',
    '/api/applications/start','/api/applications/next','/api/followups/sync','/api/followups/scan',
    '/api/followups/start','/api/followups/next','/api/workbench/import']);
  let importing;
  function importStatus() {
    if (importing?.state === 'reading') return {...importing};
    const draft = pendingImport(env);
    if (!draft) return importing;
    return draft.id === importing?.id ? {...importing,pending:draft.pending} : draft;
  }
  function startImport() {
    check(!busy && !applications.status().activeRunId,'专用浏览器正忙，请先结束其他操作');
    check(!pendingImport(env),'请先导入或放弃上次同步的临时结果');
    busy = true;
    const job = importing = {id:randomUUID(),state:'reading',page:1,count:0,startedAt:Date.now()};
    const cancelled = () => closing || !!job.cancelling;
    diagnosticScope(env,'worker','workbench/import',async ctx=>{
      job.trace = ctx.trace;
      try {
        return await withApplyLock(env,()=>importWorkbench({
          env,history:workspace.history,inbox:workbenchInbox,cancelled,id:job.id,trace:ctx.trace,startedAt:job.startedAt,
          onProgress:progress=>Object.assign(job,progress),
        }));
      } catch (err) {
        if (cancelled() && err instanceof FollowupError && /已取消/.test(err.message)) {
          record('workbench.cancel','info',{page:job.page,count:job.count,confirmed:job.staged || 0});
          return;
        }
        if (/^已有投递在执行/.test(err.message)) throw new InputError('专用浏览器正忙，请等其他投递或跟进结束后再同步');
        throw err;
      }
    },{runId:job.id}).then(counts=>{
      job.state = counts ? 'done' : 'cancelled';
      job.counts = counts;
    },err=>{
      const {error,code} = publicError(err);
      Object.assign(job,{state:'failed',reason:error,code});
    }).finally(()=>{ busy=false; scheduleIdle(); });
    return {...job};
  }
  async function decideImport(data) {
    check(data.confirm === true && ['import','discard'].includes(data.action),'请确认如何处理上次同步的岗位');
    check(!busy && importing?.state !== 'reading','正在同步或处理其他操作，请稍后再试');
    identify({runId:data.id});
    try {
      return await withApplyLock(env,()=>{
        const counts = resolveImport(env,workspace.history,data.id,data.action);
        importing = {id:data.id,state:counts?'done':'discarded',partial:true,counts};
        return {...importing};
      });
    } catch (err) {
      if (/^已有投递在执行/.test(err.message)) throw new InputError('本机正在执行其他任务，请稍后再处理临时结果');
      throw err;
    }
  }
  function syncBlock() {
    if (tasks.active()) return {view:'tasks',reason:'自动海投正在使用专用浏览器。请等海投结束，或先到任务中心暂停，再同步会话。'};
    if (applications.status().activeRunId) return {view:'jobs',reason:'一键海投尚未结束。请先在岗位筛选页结束本轮，再同步会话。'};
    if (busy) return {reason:'专用浏览器正在处理其他操作，结束后即可同步会话。'};
    return null;
  }
  // A passive check never creates or navigates a tab. Share only in-flight
  // reads across dashboards, without taking the lock needed for user actions.
  let checkingConnection;
  function connection() {
    if (checkingConnection) return checkingConnection;
    const read = Promise.resolve().then(() => handlers.boss_doctor({}, { env, passive:true }))
      .catch(err => { failure('boss_doctor',err); throw new InputError(browserError(err)); })
      .finally(() => { if (checkingConnection === read) checkingConnection = undefined; });
    checkingConnection = read;
    return read;
  }
  async function browser(name, params = {}, preferredBrowser, requireBrowser=false) {
    if (busy) throw new InputError('浏览器正在处理上一次操作，请稍后再试');
    busy = true;
    try { return await handlers[name](params, { env, ...(preferredBrowser ? { preferredBrowser,requireBrowser } : {}) }); }
    catch (err) { failure(name,err); throw new InputError(browserError(err)); }
    finally {
      if (name === 'boss_login') checkingConnection = undefined;
      busy = false;
    }
  }

  async function api(route, data, preferredBrowser) {
    if (route === '/api/updates/status') return updates.status();
    // A browser may already be open when the CLI starts. Don't initialize an
    // editable dashboard with the old JS while a startup upgrade is running.
    if (route === '/api/state' && (startingUpdate || updates.busy())) return {startupUpdate:updates.status()};
    if (updates.busy()) throw new InputError('管理台正在更新，请稍候再操作');
    if (route === '/api/updates/notes') return updates.notes({local:data.local===true});
    if (route === '/api/updates/whats-new') return updates.takeNotes(data.current);
    if (['/api/updates/check','/api/updates/save','/api/updates/install'].includes(route)) {
      try {
        if (route.endsWith('/save')) return updates.save(data.mode);
        if (route.endsWith('/check')) return await updates.inspect({force:data.force===true,foreground:data.foreground===true});
        return await updates.install({token:data.token,confirm:data.confirm});
      } finally { scheduleIdle(); }
    }
    if (browserActions.has(route) && tasks.active()) throw new InputError('自动海投正在使用专用浏览器，请先到任务中心暂停');
    if (browserActions.has(route) && route !== '/api/followups/next' && followups.running()) {
      throw new InputError('HR 跟进正在使用专用浏览器，请先暂停或等待同步完成');
    }
    if (['/api/followups/start','/api/followups/scan','/api/followups/sync'].includes(route) ||
        (route === '/api/followups/control' && data.action === 'resume')) {
      if (busy || tasks.active() || applications.status().activeRunId) throw new InputError('专用浏览器正忙，请先结束其他操作');
    }
    switch (route) {
      case '/api/exceptions': return { ...exceptionStatus(env), running:tasks.active() || followups.running() ||
        applications.running() };
      case '/api/exceptions/save': return saveExceptionSettings(env,data);
      case '/api/exceptions/review': return reviewExceptions(env,data);
      case '/api/exceptions/log': {
        const {days,kind,outcome,query,page} = data;
        check(days === undefined || [1,7,14].includes(days),'请选择今天、近 7 天或近 14 天');
        check(kind === undefined || ['','tasks','applications','followups','verification'].includes(kind),'任务类型无效');
        check(outcome === undefined || ['','continue','threshold','critical'].includes(outcome),'异常处理结果无效');
        check(query === undefined || (typeof query === 'string' && query.length <= 200),'搜索内容最多 200 个字符');
        check(page === undefined || (Number.isSafeInteger(page) && page > 0 && Number.isSafeInteger(page*20)),'页码无效');
        // Never acknowledge exceptions which arrived while the files were being read.
        const status = exceptionStatus(env);
        return {...await readExceptionLog(env,{days,kind,outcome,query,page}),status};
      }
      case '/api/ai/config': return { ...aiStatus(env), defaults:AI_DEFAULTS };
      case '/api/ai/test': {
        check(!testing, '正在测试 AI 连接，请稍候');
        testing = true;
        try { return await testAiConfig(data,env); }
        finally { testing = false; }
      }
      case '/api/ai/save':
      case '/api/ai/reset': {
        check(!testing && !generating && !extracting && !tasks.active() && !applications.status().activeRunId && !followups.running(),
          '请先等待当前操作结束或暂停后台任务，再修改 AI 配置');
        try {
          return await withApplyLock(env, () => route === '/api/ai/save' ? saveAiConfig(data,env) : resetAiConfig(data,env));
        } catch (error) {
          if (error instanceof AiConfigError) throw error;
          throw new InputError('AI 配置未修改，请检查其他任务和本机数据目录权限');
        }
      }
      case '/api/diagnostics': {
        const {trace,runId,limit,errorsOnly} = data;
        for (const id of [trace,runId]) check(id === undefined || (typeof id === 'string' && /^[a-f0-9-]{1,64}$/.test(id)), '诊断编号无效');
        check(limit === undefined || (Number.isInteger(limit) && limit > 0 && limit <= 250), '读取条数应为 1 到 250');
        if (data.retained === true) {
          check(typeof trace === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(trace),'请指定完整的操作编号');
          return readRetainedTrace(env,trace,limit);
        }
        return {...readDiagnostics(env,{trace,runId,limit,errorsOnly:errorsOnly===true}),storage:storageStatus(env)};
      }
      case '/api/tasks/list': return { ...tasks.list(data), followup:followups.summary() };
      case '/api/tasks/expand':
      case '/api/tasks/extract': {
        const expand = route === '/api/tasks/expand';
        const prefs = validatePrefs({ keywords:data.keywords, jobTypes:expand ? data.jobTypes : [] });
        const keywords = uniqueTerms(prefs.keywords);
        check(keywords.length, '请先填写搜索关键词');
        if (!expand && data.source === 'local') return keywordSuggestions(programKeywords(keywords));
        check(data.source === 'ai' && data.confirmRemote === true, expand ? '请明确选择使用 AI 扩展搜索词' : '请明确选择使用 AI 提取关键词');
        if (expand) check(keywords.length < 60,'搜索词已达 60 个，请先删除部分搜索词');
        const model = aiStatus(env);
        check(model.available, model.error || '请先在「AI 配置」设置模型服务');
        check(data.apiVersion === undefined || data.apiVersion === model.version,'AI 设置已变化，请刷新后再试');
        check(!extracting, '正在处理关键词，请稍候');
        extracting = true;
        try {
          if (expand) {
            const includeFilters = data.includeFilters === true;
            // Before the first combined extraction the type picker can still
            // be empty, even when the user's query names the hiring type.
            const jobTypes = prefs.jobTypes.length ? prefs.jobTypes : programKeywords(keywords).jobTypes;
            const result = await expandKeywords({keywords,jobTypes,includeFilters},env);
            const expanded = searchSuggestions(result,keywords,jobTypes);
            if (includeFilters) {
              expanded.filters = keywordSuggestions(result,keywords);
              if (jobTypes.length) expanded.filters.jobTypes = jobTypes;
            }
            record('ai.expand','ok',{total:result.suggestions.length,count:expanded.suggestions.length});
            return expanded;
          }
          return keywordSuggestions(await extractKeywords(keywords, env), keywords);
        } catch (err) {
          failure(expand ? 'ai.expand' : 'ai.keywords',err);
          if (err instanceof InputError || err instanceof GreetingError || err instanceof AiConfigError) throw err;
          if (expand) throw new InputError('AI 扩展失败，已保留原来的搜索词。请重试或手动添加');
          throw new InputError('AI 提取失败，未改动筛选条件。请重试或切换到程序提取');
        } finally { extracting = false; }
      }
      case '/api/tasks/preview': return tasks.preview(data);
      case '/api/tasks/start': return tasks.start(data);
      case '/api/tasks/control': return tasks.control(data);
      case '/api/state': return { ...workspace.state(), taskActive:tasks.active(), followupActive:followups.summary()?.state === 'running' };
      case '/api/preview': return { jobs: workspace.preview(data.source, data.prefs) };
      case '/api/history': return { jobs: workspace.history() };
      case '/api/workbench': {
        const errors=[];
        const result=data.action!==undefined ? await workbenchQuery(env,workspace.history,data) :
          {rows:listWorkbench(env,workspace.history(),message=>errors.push(message))};
        if (data.action && data.action!=='page') return result;
        let status;
        try { status=importStatus(); }
        catch (err) {
          if (!(err instanceof WorkbenchError)) throw err;
          return {...result,warning:err.message};
        }
        return {...result,importStatus:status,...(errors.length && {warning:errors.length+' 条记录未显示。'+errors[0]})};
      }
      case '/api/workbench/import':
        check(data.confirm === true,'请在投递工作台确认同步 BOSS 历史投递');
        return startImport();
      case '/api/workbench/import-decision': return decideImport(data);
      case '/api/workbench/import-status': {
        const status=importStatus();
        check(status && data.id === status.id,'本次同步已结束或管理台已重启，请刷新工作台');
        if (data.cancel === true && importing?.state === 'reading') importing.cancelling = true;
        return status.state === 'reading' ? {...importing} : status;
      }
      case '/api/workbench/save': return saveWorkbench(env,data,workspace.history);
      case '/api/applications/preview': return applications.preview(data);
      case '/api/applications/start':
        check(!busy,'专用浏览器正忙，请稍后再启动投递');
        return applications.start(data);
      case '/api/applications/control': return applications.control(data);
      case '/api/applications/status': return applications.status(data);
      case '/api/applications/next': {
        if (busy) throw new InputError('专用浏览器忙，请暂停后继续投递');
        busy = true;
        try { return await applications.next(data); }
        finally { busy = false; }
      }
      case '/api/followups/config': return {...followups.config(),syncBlock:syncBlock()};
      case '/api/followups/availability': return {syncBlock:syncBlock()};
      case '/api/followups/save': return followups.save(data);
      case '/api/followups/scan': return followups.beginScan(data);
      case '/api/followups/scan-status': return followups.scanStatus(data);
      case '/api/followups/sync': {
        if (busy) throw new InputError('浏览器正在执行其他操作，请稍后再同步');
        busy = true;
        try { return await followups.sync(data); }
        finally { busy = false; }
      }
      case '/api/followups/preview': return followups.preview(data);
      case '/api/followups/start': return followups.start(data);
      case '/api/followups/status': return followups.status(data);
      case '/api/followups/control': return followups.control(data);
      case '/api/followups/next': {
        if (busy) throw new InputError('专用浏览器忙，请暂停后继续跟进');
        busy = true;
        try { return await followups.next(data); }
        finally { busy = false; }
      }
      case '/api/greetings': {
        const settings = loadGreetingSettings(env);
        const model = aiStatus(env);
        return { settings, version: settingsVersion(settings), defaults: GREETING_DEFAULTS,
          modelAvailable:model.available, modelLabel:model.label, apiVersion:model.version, examples: workspace.greetingExamples() };
      }
      case '/api/greetings/save': {
        if (data.version !== settingsVersion(loadGreetingSettings(env))) throw new InputError('设置已在其他窗口更新，请重新载入后编辑');
        const settings = saveGreetingSettings(data.settings, env);
        return { settings, version: settingsVersion(settings) };
      }
      case '/api/greetings/platform': {
        if (busy) throw new InputError('浏览器正在执行其他操作，请稍后再检测');
        busy = true;
        try {
          const result = await probe(env, { includeSample: true });
          record('greeting.platform','info',{result:typeof result === 'string' ? result : result?.status});
          return typeof result === 'string' ? { status: result } : result;
        }
        finally { busy = false; }
      }
      case '/api/greetings/disable': {
        check(data.confirm === true && ['settings','applications','tasks'].includes(data.source),
          '请点击「一键关闭 BOSS 自动招呼」确认修改当前账号');
        const hasToken = typeof data.token === 'string' && !!data.token;
        const hasId = typeof data.id === 'string' && !!data.id;
        check(data.source === 'settings' ? data.token === undefined && data.id === undefined :
          (hasToken && data.id === undefined) || (data.source === 'tasks' && hasId && data.token === undefined),
          '请重新核对当前投递预览');
        check(!busy && !applications.running() && !applications.status().activeRunId,
          '专用浏览器正忙，请先结束一键海投或等待当前操作完成');
        const verifyScope = account => {
          if (data.source === 'applications') applications.verifyGreetingAccount(data,account);
          if (data.source === 'tasks') tasks.verifyGreetingAccount(data,account);
        };
        busy = true;
        try {
          const result = await withApplyLock(env, () => disableGreeting(env,{verifyScope}));
          check(result?.status === 'off', '未能确认关闭，请先检测开关');
          record('greeting.platform.disabled','ok',{result:result.changed ? 'closed' : 'already_off'});
          return {status:'off',changed:result.changed === true};
        } catch (err) {
          if (/^已有投递在执行/.test(err.message)) throw new InputError('专用浏览器正忙，请等投递或跟进结束后再关闭自动招呼');
          throw err;
        } finally { busy = false; }
      }
      case '/api/greetings/preview': {
        const settings = validateGreetingSettings(data.settings);
        const { job, draft } = data.source || data.id ? workspace.greetingExample(data.source, data.id) :
          { job: { id: 'example', title: 'Java 后端工程师', company: '示例科技', city: '杭州' } };
        const allowRemote = usesModelApi(settings) && data.generate === true;
        if (allowRemote && data.apiVersion !== undefined) check(data.apiVersion === aiStatus(env).version, 'AI 设置已变化，请刷新后再生成');
        if (allowRemote && generating) throw new InputError('正在生成预览，请稍后再试');
        if (allowRemote) generating = true;
        try { return await prepareGreeting(settings, job, { env, draft, generate, allowRemote }); }
        finally { if (allowRemote) generating = false; }
      }
      case '/api/preferences': return { prefs: persistPrefs(data.prefs, env) };
      case '/api/resume': return { text: loadResume(env) };
      case '/api/resume/image': return { image:resumeImage(env,data.includeData === true) };
      case '/api/resume/image/save': return { image:saveResumeImage(env,data) };
      case '/api/resume/image/remove':
        removeResumeImage(env,data.id);
        return { image:null };
      case '/api/resume/save': {
        if (typeof data.text !== 'string' || !data.text.trim() || data.text.length > 200000) throw new InputError('简历不能为空，最多 20 万字');
        saveResume(data.text, env);
        return { text: loadResume(env) };
      }
      case '/api/connection':
      case '/api/login': {
        if (route === '/api/login' && applications.status().activeRunId) {
          throw new InputError('一键海投正在使用专用浏览器，请先结束本轮再登录');
        }
        const choice=route==='/api/login' ? data.browserChoice ?? 'auto' : 'auto';
        if (!['auto','chrome','edge'].includes(choice)) throw new InputError('请选择自动、Chrome 或 Edge');
        const state = await (route === '/api/login'
          ? withApplyLock(env, () => browser('boss_login', {}, choice==='auto' ? preferredBrowser : choice, choice!=='auto')).catch(err => {
            if (/^已有投递在执行/.test(err.message)) throw new InputError('专用浏览器正在处理其他任务，请等任务结束后再登录');
            throw err;
          }) : connection());
        recordLoginState(state.connectionState);
        const kind = state.browserKind;
        return { loggedIn: !!state.loggedIn, open: !!(state.devtoolsAlive || state.port),
          ...(['signedIn','guest','closed','disconnected','expired','unverified','verify'].includes(state.connectionState)
            ? {connectionState:state.connectionState} : {}),
          ...(['edge','chrome'].includes(kind) ? { browser:kind } : {}) };
      }
      case '/api/search': {
        const prefs = validatePrefs(data.prefs);
        const queries = prefs.keywords.length ? prefs.keywords : prefs.directions;
        const cities = prefs.cities;
        if (!queries.length || !cities.length) throw new InputError('请先填写岗位方向和工作城市');
        if (queries.length * cities.length > 12) throw new InputError('城市和搜索词最多组合成 12 组');
        const pages = data.pages ?? 1;
        if (!Number.isInteger(pages) || pages < 1 || pages > 3) throw new InputError('每组搜索 1～3 页');
        const result = await browser('boss_search', { queries, cities, pages, onlyNew: !unfiltered(prefs) && data.onlyNew === true });
        const source = workspace.addSearch(result);
        return { source, warning: result.warnings?.length ? '部分结果未能获取，请检查城市名和浏览器提示' : '' };
      }
      case '/api/detail': {
        const card = workspace.card(data.source, data.id);
        const result = await browser('boss_detail', { ids: [card.id], limit: 1, jdMaxChars: 0 });
        const j = result.jobs?.find(item => item.id === card.id);
        if (!j?.jd) throw new InputError('未读到岗位描述，请检查该岗位是否仍在招聘');
        attachDetail(card, j);
        return { jd: card.jd };
      }
      default: return undefined;
    }
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    function json(status, data) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    }
    try {
      const host = req.headers.host;
      const port = server.address()?.port;
      if (!['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
          (req.headers.origin && req.headers.origin !== 'http://' + host)) {
        return json(403, { error: '仅限本机同源访问' });
      }
      const route = req.url.split('?')[0];
      if (req.method === 'HEAD' && route === '/' && req.headers['x-boss-local'] === '1') {
        res.setHeader('X-Boss-Instance',dashboardId(env));
        return res.end();
      }
      if (req.method === 'GET' && assets.has(route)) {
        const [file, mime] = assets.get(route);
        const bytes = readFileSync(new URL(file, import.meta.url));
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
        return res.end(bytes);
      }
      if (req.method !== 'POST' || !route.startsWith('/api/')) return json(404, { error: '未找到资源' });
      if (req.headers['x-boss-local'] !== '1') return json(403, { error: '请从本地管理台操作' });
      const operation = route.slice(5);
      const quiet = ['state','updates/status','updates/notes','updates/whats-new','tasks/list','applications/status','followups/status','followups/config','followups/availability','followups/scan-status','history',
        'resume','resume/image','greetings','connection','preview','diagnostics','ai/config','workbench','exceptions',
        'workbench/import-status'].includes(operation);
      const run = async ctx => {
        if (ctx) res.setHeader('X-Boss-Trace',ctx.trace);
        const body = await jsonBody(req,route === '/api/resume/image/save' ? 7 * 1024 * 1024 : undefined);
        if (body.runId && !operation.startsWith('ai/')) identify({runId:body.runId});
        if (operation === 'tasks/control') identify({taskId:body.id});
        if (operation === 'search') {
          const terms = list => Array.isArray(list) ? list.filter(v => typeof v === 'string').join('，') : undefined;
          identify({query:terms(body.prefs?.keywords) || terms(body.prefs?.directions),city:terms(body.prefs?.cities)});
        }
        const track = !operation.startsWith('updates/');
        if (track) requests++;
        let result;
        const execute=()=>api(route,body, route === '/api/login' ? browserKind(req.headers['user-agent']) : undefined);
        try {
          result=localReadsAndEdits.has(operation)
            ? await retryLocalStorage(execute,{cancelled:()=>closing || res.destroyed}) : await execute();
        }
        finally { if (track) requests--; }
        if (operation==='updates/install' && result?.installed) {
          // Do not lose a completed installation when the initiating tab closes.
          if (res.destroyed) restart();
          else res.once('close',restart);
        }
        if (result?.runId) identify({runId:result.runId});
        if (operation === 'tasks/start' || operation === 'tasks/control') identify({taskId:result?.id});
        if (result?.warning) record('warning','warn',{reason:result.warning});
        return result;
      };
      const result = ['diagnostics','exceptions/log'].includes(operation) ? await run() :
        await diagnosticScope(env,'web',operation,run,{quiet});
      if (result === undefined) return json(404, { error: '接口不存在' });
      return json(200, result);
    } catch (err) {
      const {status,error,code} = publicError(err);
      return json(status,{error,code});
    }
  });
  server.once('listening', () => {
    const {mode,justUpdated}=updates.status();
    if (!onUpdated || !['auto','idle'].includes(mode) || justUpdated) return scheduleIdle();
    startingUpdate = true;
    diagnosticScope(env,'web','updates/auto',async () => {
      const info = await updates.inspect();
      if (closing || !server.listening || info.mode!==mode || !info.token) return;
      await updates.install({token:info.token,confirm:true});
      restart();
    }).catch(()=>{}).finally(()=>{startingUpdate=false; scheduleIdle();});
  });
  server.on('close', () => { closing = true; clearTimeout(idleTimer); followups.close(); tasks.close(); });
  return server;
}

export async function startWeb({ port = 3721, ...options } = {}) {
  const server = createWebServer(options);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
