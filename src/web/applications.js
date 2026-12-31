import { icon } from './icons.js';
import { activityLabel } from './activity.js';
import { typeModeHint, typeSummary, unfiltered } from './job-types.js';
import { chosenImage, imageReview } from './resume-image.js';
import { exceptionPreview, exceptionSummary } from './task-exceptions.js';
import { platformAction, wirePlatformAction } from './platform-greeting.js';
import { checkPreviewSpeed, speedLabel, speedPicker, speedSummary, timingLabel } from './apply-speed.js';
import { sequenceGap, sequenceReminder } from './mode-notices.js';

const $ = id => document.getElementById(id);
const modes = { platform:'平台默认', template:'随机模板', sequence:'组合发送', ai:'AI 智能' };
const labels = { waiting:'待投递', sending:'正在核对', sent:'已沟通', skipped:'已跳过', failed:'未投递', pending:'待核实' };
const active = job => job && ['running','paused'].includes(job.state);

export function createApplicationPanel({ api, toast, alertUser, listen, click, modal, closeDialog, esc, onError, clearDialog,
  state, source, prefs, keyOf, navigate, updateUsage, refresh, outcome }) {
  const call = (action, data) => api('applications/' + action, data);
  let job, timer, nextAt, inFlight = false, controlling = false, visible = false, opening = false;
  let dialogId = 0;
  let previewQueue = Promise.resolve();
  function update() {
    const button = $('applyOpen');
    button.hidden = state.view !== 'jobs' || state.tab !== 'kept';
    button.disabled = !state.visible?.length || !!active(job) || inFlight || job?.working || opening || state.busy;
    $('search').disabled = state.busy || !!active(job) || inFlight || !!job?.working;
    const label = source()?.kind === 'demo' ? '海投预演' : '一键海投';
    button.querySelector('span').textContent = state.selected.size ? label + ' (' + state.selected.size + ')' : label;
    button.title = state.selected.size ? '预览勾选的岗位' : '按列表顺序预览符合条件的全部岗位';
  }

  function reviewList(plan) {
    const { selected, skipped, mode, remote } = plan;
    const interval = selected[0]?.intervalSeconds;
    const rows = selected.map((item, i) => {
      const lines = item.messages.map(text => '<div class="apply-message">' + esc(text) + '</div>').join('');
      const note = item.greetingSource === 'fallback' ? (remote ? '备用模板' : '无可用的 Agent 文案，使用备用模板') :
        Number.isInteger(item.intervalSeconds) ? '共 ' + item.messages.length + ' 条 · ' + sequenceGap(item.intervalSeconds) : '';
      return '<li><span class="apply-index">' + String(i + 1).padStart(2,'0') + '</span><div><strong>' +
        esc(item.title) + '</strong><div class="apply-meta">' + esc([item.company,item.city,item.salary].filter(Boolean).join(' · ')) +
        '</div>' + (item.needsTypeCheck ? '<small>待 AI 补判招聘类型</small>' : '') +
        (note ? '<small>' + note + '</small>' : '') + lines + '</div></li>';
    }).join('');
    return '<div class="apply-bar apply-summary"><strong>本次将处理 ' + selected.length + ' 个岗位</strong>' +
      '<button id="applySettings">' + icon('message',16) + esc(modes[mode]) + ' · 修改</button></div>' +
      (mode === 'sequence' && selected.length ? '<div class="notice' + (interval === 0 ? ' warn' : '') +
        '">' + sequenceReminder(interval) + '可点「组合发送 · 修改」调整。</div>' : '') +
      '<p>筛选模式 · ' + esc(typeSummary(plan)) + '</p>' +
      (unfiltered(plan) ? '<div class="notice warn">' + esc(typeModeHint(plan)) + '</div>' : '') +
      (plan.typeChecks && !plan.demo ? '<div class="notice warn">' + plan.typeChecks +
        ' 个岗位待补判。确认后才会将这些岗位的标题、经验和 JD 片段发给 ' + esc(plan.modelLabel) +
        '，可能产生费用。类型不符或仍不明确时跳过。</div>' : '') +
      (mode === 'platform' ? '<p>点击「立即沟通」后，招呼语由 BOSS 的自动招呼设置决定。</p>' :
        '<p>自定义招呼须关闭 BOSS 自动招呼，发送前会再次核对。</p>' +
        (plan.token && !plan.demo ? platformAction() : '')) +
      (remote ? '<div class="notice warn">' + (plan.modelLabel ?
        '本次仅展示备用模板。确认后会将简历和 JD 片段发给 ' + esc(plan.modelLabel) + ' 生成实际文案，可能产生费用。生成失败时使用备用模板。' :
        '当前没有可用模型，本次将使用备用模板。如需 AI 生成，请先到「AI 配置」设置模型。') + '</div>' : '') +
      (skipped.length ? '<details class="apply-skips"' + (rows ? '' : ' open') + '><summary>跳过或暂缓 ' + skipped.length +
        ' 个岗位</summary>' + skipped.map(item => '<div><span>' + esc([item.title,item.company].filter(Boolean).join(' · ')) +
        '</span><span>' + esc(item.reason) + '</span></div>').join('') + '</details>' : '') +
      (rows ? '<ol class="apply-list">' + rows + '</ol>' : '<div class="apply-none">当前没有可投递岗位</div>');
  }

  function review() {
    if (opening || active(job) || state.busy || state.view !== 'jobs' || state.tab !== 'kept') return;
    const ids = state.visible.filter(j => !state.selected.size || state.selected.has(keyOf(j))).map(j => j.id);
    if (!ids.length) return;
    const data = { source:state.source, ids, prefs:prefs() };
    const epoch = ++dialogId;
    let sequence = 0, debounce, plan, submitting = false;
    alertUser();
    modal('海投预览',
      '<section class="apply-review"><div class="apply-config"><div><strong>' +
      (state.selected.size ? '已勾选 ' : '全部符合条件的 ') + ids.length + ' 个岗位</strong>' +
      '<span id="applyQuota">正在核对投递记录…</span></div><label>本次最多 <input id="applyLimit" aria-label="本次投递上限" ' +
      'type="number" min="1" max="' + ids.length + '" step="1" placeholder="全部"> 个</label></div>' +
      '<fieldset id="applySpeed"></fieldset>' +
      (data.prefs.activeStatus || data.prefs.activeDays ? '<p>招聘者须满足「' + esc(activityLabel(data.prefs)) + '」，投递时以最新详情为准，无法核实时跳过。</p>' : '') +
      '<label class="picture-choice"><input type="checkbox" id="applyImage" autocomplete="off">本次在招呼确认后追加图片简历</label>' +
      '<div id="applyPreview" aria-live="polite"></div></section>',
      '<div id="applyHint" role="status"></div><button class="btn" id="applyCancel">取消</button>' +
      '<button class="btn primary" id="applyConfirm" disabled>核对名单中…</button>');
    const dialog = $('dialog'), limit = $('applyLimit'), body = $('applyPreview'), confirm = $('applyConfirm');
    const speedRoot = $('applySpeed'), speed = speedPicker(speedRoot);
    const current = () => epoch === dialogId && dialog.open && limit.isConnected;
    const hint = $('applyHint');
    click('applyCancel', closeDialog);
    dialog.addEventListener('close', () => { clearTimeout(debounce); }, { once:true });
    // A new preview replaces the server's previous confirmation. Wait for any
    // slower account check, and drop obsolete edits before sending a new one.
    function load(stamp) {
      previewQueue = previewQueue.then(() => {
        if (current() && stamp === sequence) return loadLatest(stamp);
      }).catch(onError);
      return previewQueue;
    }
    async function loadLatest(stamp) {
      try {
        const image = await chosenImage(api,$('applyImage').checked);
        if (!current() || stamp !== sequence) return;
        const result = await call('preview', { ...data, speed:speed.value, imageId:image?.id, limit:limit.value ? Number(limit.value) : undefined });
        if (!current() || stamp !== sequence) return;
        checkPreviewSpeed(speed.value,result.speed);
        plan = result;
        updateUsage(plan.quota);
        $('applyQuota').textContent = speedSummary(plan.speed) + ' · BOSS 提示上限时停止';
        body.innerHTML = (plan.demo ? '' : exceptionPreview(plan.policy)) + imageReview(plan.selected.length && !plan.demo ? image : null,
          '仅限本次新联系且已确认招呼的招聘者，每人一张。') + reviewList(plan);
        click('applySettings', () => { closeDialog(); return navigate('greetings'); });
        hint.textContent = plan.demo ? '回测数据仅供预演' : !plan.selected.length ? '没有可投递的岗位' :
          !plan.token ? '请先登录 BOSS，再重新预览' : image ? '将真实联系招聘者并尝试发送图片' : '将真实联系招聘者，不发图片';
        confirm.textContent = plan.token ? (plan.speed === 'fast' ? '确认极速投递 ' : '确认投递 ') + plan.selected.length + ' 个' : plan.demo ? '仅预演' : '确认投递';
        confirm.disabled = !plan.token;
        wirePlatformAction(body, {api, scope:{source:'applications',token:plan.token},
          controls:[confirm,limit,speedRoot,$('applyImage'),$('applySettings')], onError,clearError:clearDialog});
      } catch (err) {
        if (current() && stamp === sequence) {
          $('applyQuota').textContent = '未能生成预览';
          confirm.textContent = '确认投递';
          hint.textContent = '请重新核对名单';
          onError(err);
        }
      }
    }
    function recheck() {
      clearTimeout(debounce);
      const stamp = ++sequence;
      plan = null;
      $('applyQuota').textContent = '正在核对投递记录…';
      confirm.disabled = true;
      confirm.textContent = '确认投递';
      body.replaceChildren();
      clearDialog();
      if (!limit.validity.valid) { hint.textContent = '留空投全部，或输入 1～' + ids.length + ' 的整数'; return; }
      hint.textContent = '正在更新名单…';
      debounce = setTimeout(() => load(stamp), 230);
    }
    listen(limit,'input',recheck);
    listen(speedRoot,'input',recheck);
    listen($('applyImage'),'change',recheck);
    click('applyConfirm', async () => {
      if (submitting || !plan?.token || !current()) return;
      submitting = opening = true;
      confirm.disabled = limit.disabled = speedRoot.disabled = $('applyImage').disabled = $('applyCancel').disabled = $('applySettings').disabled = true;
      confirm.textContent = '正在核对账号…';
      update();
      try {
        checkPreviewSpeed(speed.value,plan.speed);
        const started = await call('start', { token:plan.token, confirm:true, imageId:plan.imageId, speed:plan.speed });
        const proceed = current() && visible && state.view === 'jobs';
        if (current()) closeDialog();
        if (!proceed) {
          await call('control', { runId:started.runId, action:'pause' });
          if (visible) await open();
          return;
        }
        setJob(started);
        $('applyLog').open = true;
        $('applyRun').scrollIntoView({ block:'start', behavior:'smooth' });
      } catch (err) {
        if (current()) {
          $('applyCancel').disabled = false;
          confirm.textContent = '请重新预览';
          hint.textContent = '本次确认已失效';
        }
        // The start request may have reached the local service. Preserve its
        // trace and recovery advice even if the read-only status check fails.
        await open().catch(()=>{});
        throw err;
      } finally { opening = false; update(); }
    });
    return load(++sequence);
  }

  function render() {
    update();
    $('applyRun').hidden = !job || !visible;
    if (!job || !visible) return;
    const { entries, reason, working } = job;
    const paused = job.state === 'paused', live = active(job);
    const completed = entries.filter(e => !['waiting','sending'].includes(e.status));
    const sent = completed.filter(e => e.status === 'sent').length;
    const skipped = completed.filter(e => e.status === 'skipped').length;
    const current = entries.find(e => e.status === 'sending') || entries.find(e => e.status === 'waiting');
    $('applyRunTitle').textContent = { running:'正在海投', paused:'海投已暂停', stopped:'海投已停止', done:'海投完成' }[job.state] + ' · ' + speedLabel(job.speed);
    $('applyTiming').textContent = timingLabel(job.timing);
    const pending = completed.filter(e=>e.status === 'pending').length;
    const failed = completed.filter(e=>e.status === 'failed').length;
    const picturePending = completed.filter(e=>e.delivery?.image === 'pending').length;
    $('applyCounts').textContent = '已处理 ' + completed.length + ' / ' + entries.length + ' · 已沟通 ' + sent + ' · 跳过 ' + skipped +
      (pending ? ' · 沟通待核实 ' + pending : '') + (failed ? ' · 未投递 ' + failed : '') +
      (picturePending ? ' · 图片待核实 ' + picturePending : '') + (exceptionSummary(job) ? ' · ' + exceptionSummary(job) : '');
    $('applyPause').hidden = $('applyStop').hidden = !live;
    $('applyPause').innerHTML = icon(paused ? 'play' : 'pause',15) + (paused ? (job.speed === 'fast' ? '继续极速投递' : '继续投递') : '暂停');
    $('applyPause').disabled = controlling || (paused && (working || inFlight));
    $('applyStop').disabled = controlling;
    $('applyClose').hidden = live || inFlight || working;
    $('applyBar').max = entries.length;
    $('applyBar').value = completed.length;
    $('applyCurrent').textContent = reason || (paused ? (working ? '正在处理当前岗位，后续岗位已暂停' : '继续后从未处理的岗位开始') :
      current ? [current.title,current.company].filter(Boolean).join(' · ') : '本轮名单已处理完毕，可在投递工作台中查看。');
    $('applyEntries').innerHTML = entries.map((e,i) =>
      '<div class="apply-entry"><span class="apply-index">' + String(i + 1).padStart(2,'0') + '</span><div>' +
      esc(e.title) + '<span class="apply-meta"> · ' + esc(e.company) + '</span>' +
      (e.reason ? '<small>' + esc(e.reason) + '</small>' : '') + '</div><span class="apply-badge ' + esc(e.status) + '">' +
      (e.status === 'waiting' && !live ? '未处理' : labels[e.status]) +
      (e.delivery?.total && e.delivery.confirmed != null ? ' · 文字已确认 ' + e.delivery.confirmed + '/' + e.delivery.total : '') +
      '</span></div>').join('');
    $('applyCountdown').textContent = '';
    updateUsage(job.quota);
  }

  function setJob(data) {
    const ended = data && !active(data) && !data.working && (active(job) || job?.working);
    job = data;
    nextAt = Date.now() + (data?.delayMs || 0);
    render();
    if (visible || data?.issue) outcome('apply','一键海投',data,visible,'jobs');
    if (ended && visible) {
      state.selected.clear();
      refresh().catch(onError);
    }
    schedule();
  }
  function schedule() {
    clearTimeout(timer);
    if (!visible || !job || inFlight || controlling) return;
    if (job.working) {
      const id = job.runId;
      timer = setTimeout(async () => {
        try {
          const result = await call('status',{ runId:id });
          if (visible && !controlling && job?.runId === id) setJob(result);
        } catch (err) { onError(err); }
      },900);
      return;
    }
    if (job.state !== 'running') return;
    const delay = nextAt - Date.now();
    if (delay > 0) {
      $('applyCountdown').textContent = Math.ceil(delay / 1000) + ' 秒后核对下一岗';
      timer = setTimeout(schedule,Math.min(delay,1000));
    } else timer = setTimeout(() => step().catch(onError),0);
  }
  async function step() {
    if (!visible || controlling || inFlight || job?.state !== 'running') return;
    inFlight = true;
    $('applyCountdown').textContent = '正在核对岗位和沟通结果…';
    const { runId, ticket } = job;
    try {
      const result = await call('next',{ runId, ticket });
      if (!controlling && job?.runId === runId) setJob(result);
    } catch (err) {
      // An ambiguous HTTP response never triggers another application.
      clearTimeout(timer);
      job.state = 'paused';
      const actual = await call('status',{ runId }).catch(()=>null);
      if (actual?.state === 'running') await control('pause').catch(()=>{});
      else if (actual) setJob(actual);
      throw err;
    } finally {
      inFlight = false;
      render();
      schedule();
    }
  }
  async function control(action) {
    if (!job || controlling) return;
    clearTimeout(timer);
    controlling = true;
    render();
    try {
      const result = await call('control',{ runId:job.runId, action, speed:job.speed });
      setJob(result);
    } catch (err) {
      if (job) job.state = 'paused';
      const actual = await call('status',{ runId:job.runId }).catch(()=>null);
      if (actual && actual.state !== 'running') setJob(actual);
      throw err;
    } finally {
      controlling = false;
      render();
      schedule();
    }
  }
  async function open() {
    visible = state.view === 'jobs';
    if (!visible) return;
    const { activeRunId } = await call('status');
    if (!visible) return;
    if (!activeRunId) { setJob(null); return; }
    const current = await call('status', { runId:activeRunId });
    if (!visible) return;
    // Refreshing/reopening the page only recovers the queue. No send-on-load.
    job = current;
    if (current.state === 'running') await control('pause');
    else setJob(current);
  }
  function leave() {
    visible = false;
    clearTimeout(timer);
    if (job?.state === 'running') control('pause').catch(onError);
  }
  click('applyOpen', review);
  click('applyPause', () => control(job.state === 'paused' ? 'resume' : 'pause'));
  click('applyStop', () => control('stop'));
  click('applyClose', () => { setJob(null); toast('已收起，投递记录已保留'); });
  window.addEventListener('pagehide', leave);
  window.addEventListener('pageshow', event => { if (event.persisted) open().catch(onError); });
  return { open, leave, update, running:()=>job?.state === 'running' || !!job?.working };
}
