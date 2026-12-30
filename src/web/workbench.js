import { icon } from './icons.js';
import { canFollow, deliveryStates, isClosed, isDeliveryOnly, isInterview, isOffer, localDay, stageName, stageText, stages } from '../core/workbench-model.mjs';
import { originName, scopes } from './workbench-list.js';

const $ = id => document.getElementById(id);
const channels = ['企业官网','内推','BOSS 直聘','猎聘','智联招聘','前程无忧','拉勾','实习僧','招聘会','邮件投递','猎头推荐'];
const types = ['社招','校招','实习','兼职','劳务派遣','其他'];
const reasons = ['原因未知','简历筛选未通过','经验不匹配','技术能力','项目深度','沟通表现','薪资不匹配','名额已满','岗位调整'];
const unique = list => [...new Set(list.filter(Boolean))];
const time = value => value ? new Date(value).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}) : '';
const stageColor = s => s==='failed' ? 'red' : isOffer(s) ? 'green' : isInterview(s) ? 'purple' :
  isClosed(s) || s==='ignored' ? 'gray' : ['waiting','pending','negotiating'].includes(s) ? 'orange' : 'blue';
const shownDate = value => value?.replace('T',' ') || '';
const originalJob = row => ({id:row.jobId,title:row.title,company:row.company,city:row.city,salary:row.salary,
  status:row.status,greetingProgress:row.greetingProgress});

export function createWorkbench({api,toast,alertUser,listen,click,modal,closeDialog,esc,emblem,starred,toggleFavorite,progressText,openTrace,login}) {
  let result, chunk = [], page = 1, scope = 'all', request = 0, debounce;
  const selected = new Set();
  const options = pairs => pairs.map(([value,label])=>'<option value="'+esc(value)+'">'+esc(label)+'</option>').join('');
  const values = items => items.map(s=>[s,s]);
  const filters = {query:'wbQuery',channel:'wbChannel',stage:'wbStage',sort:'wbSort',jobType:'wbType',origin:'wbOrigin',from:'wbFrom',until:'wbUntil'};
  function settings() {
    return {scope,...Object.fromEntries(Object.entries(filters).map(([k,id])=>[k,$(id).value]))};
  }
  function fillSelect(id,label,pairs) {
    const select = $(id), prev = select.value;
    select.innerHTML = options([['',label],...pairs]);
    if (pairs.some(([key])=>key===prev)) select.value=prev;
  }
  function populate() {
    fillSelect('wbChannel','全部渠道',values(result.channels));
    fillSelect('wbType','全部性质',values(unique([...types,...result.types])));
    const extra = result.stages.filter(s=>/^r\d+$/.test(s) && !Object.hasOwn(stages,s));
    fillSelect('wbStage','全部进度',[['active','进行中'],['done','已结束'],...Object.entries(stages),
      ...extra.map(s=>[s,stageName(s)]),...Object.entries(deliveryStates)]);
  }
  const line = (text,cls='') => '<span class="truncate '+cls+'" title="'+esc(text)+'">'+esc(text || '—')+'</span>';
  function rowMarkup(row,index) {
    const {key,company,title,channel,stage,appliedOn,city,salary,jobType,nextAction,nextAt,note,reason} = row;
    const details = [company || '公司未标明',city,jobType].filter(Boolean).join(' · ');
    const progress = progressText(row);
    const checked = selected.has(key);
    const favorite = !row.manual && starred(originalJob(row));
    const status = stageText(row);
    const last = time(row.updatedAt);
    const glance = reason || nextAction || note;
    const due = nextAt && new Date(nextAt).getTime() < Date.now();
    const badge = '<span class="wb-badge '+stageColor(stage)+'" title="'+esc(status)+'">'+esc(status)+'</span>';
    return '<tr data-row="'+index+'"'+(checked?' class="selected"':'')+'>'+
      '<td class="check-cell"><input type="checkbox" aria-label="选择'+esc(company)+' '+esc(title)+'"'+(checked?' checked':'')+'></td>'+
      '<td><div class="job-main">'+emblem(row)+'<div class="job-copy"><button class="job-name" title="'+esc(title)+'">'+esc(title || '未命名岗位')+'</button>'+
      line(details,'company')+'</div></div></td>'+
      '<td>'+line(channel)+'<small>'+originName(row)+'</small></td>'+
      '<td>'+badge+(progress ? line(progress,'wb-small') : '')+'</td>'+
      '<td>'+(nextAt ? line(shownDate(nextAt),due?'wb-due':'wb-time') : '')+
        line(glance?.split('\n')[0] || (nextAt?'待办事项':''),nextAt?'wb-small':reason?'wb-reason':'')+'</td>'+
      '<td>'+line(appliedOn)+(salary ? line(salary,'wb-small') : '')+'</td>'+
      '<td><div class="action-pair">'+(row.manual ? '' : '<button class="bookmark'+(favorite?' active':'')+'" aria-label="'+
        (favorite?'取消收藏':'收藏')+esc(title)+'" aria-pressed="'+favorite+'">'+icon('bookmark',16)+'</button>')+
      '<button class="detail-link" title="最近更新 '+esc(last)+'">'+(isDeliveryOnly(stage)?'查看':'更新进度')+'</button></div></td></tr>';
  }
  function render() {
    const s = settings();
    $('wbOverview').innerHTML = Object.entries(scopes).map(([name,[label,shape]])=>
      '<button data-scope="'+name+'" aria-pressed="'+(scope===name)+'"><span>'+icon(shape,16)+label+'</span><b>'+
      result.overview[name]+'</b></button>').join('');
    const extras = [s.origin,s.jobType,s.from,s.until].filter(Boolean).length;
    $('wbMore').classList.toggle('wb-highlight',!!extras);
    $('wbMore').innerHTML = icon('tune',16)+'更多筛选'+(extras?' ('+extras+')':'');
    const pages = Math.ceil(result.total/result.pageSize);
    const hasRows = result.overview.all + result.overview.archived > 0;
    $('wbExportLabel').textContent = selected.size ? '导出已选 ('+selected.size+')' : '导出';
    $('wbExport').disabled = !result.total;
    $('wbStats').disabled = !result.total;
    $('wbPager').hidden = !chunk.length;
    if (!chunk.length) {
      const invalid = s.from && s.until && s.from>s.until;
      $('wbList').innerHTML = '<div class="empty">'+icon('briefcase',34)+'<h3>'+
        (invalid?'起始日期不能晚于结束日期':hasRows?'没有符合条件的记录':'还没有投递记录')+'</h3><p>'+
        (hasRows?'可以切换进度或清除筛选，再查看其他记录。':'点击上方「同步 BOSS 历史投递」导入曾主动沟通的岗位，也可以手动添加其他渠道的记录。')+
        '</p><button class="btn" data-empty>'+ (hasRows?'清除筛选':'手动添加第一条')+'</button></div>';
      return;
    }
    $('wbList').innerHTML = '<table><thead><tr><th class="check-cell"><input type="checkbox" id="wbAll" aria-label="选择本页"></th>'+
      '<th>岗位 / 公司</th><th>投递渠道</th><th>当前进度</th><th>下次安排 / 备注</th><th>投递日期 / 薪资</th><th>操作</th>'+
      '</tr></thead><tbody>'+chunk.map(rowMarkup).join('')+'</tbody></table>';
    const count = chunk.filter(r=>selected.has(r.key)).length;
    $('wbAll').checked = count===chunk.length;
    $('wbAll').indeterminate = count>0 && count<chunk.length;
    const pager = (number,text,off=false)=>'<button data-go="'+number+'"'+(off?' disabled':'')+'>'+text+'</button>';
    $('wbPager').innerHTML = '<span>共 '+result.total+' 条'+(selected.size?' · 已选 '+selected.size+' 条':'')+'</span>'+
      (pages<=1?'':'<div class="pages">'+pager(1,'首页',page===1)+pager(page-1,'上一页',page===1)+
      '<span>'+page+' / '+pages+'</span>'+pager(page+1,'下一页',page===pages)+pager(pages,'末页',page===pages)+'</div>');
  }
  function clearFilters() {
    for (const id of Object.values(filters)) $(id).value = id==='wbSort' ? 'updated' : '';
    scope='all';
    page=1;
    selected.clear();
  }
  function reset() { clearFilters(); return open(); }
  async function open(key) {
    clearTimeout(debounce);
    const current = ++request;
    $('wbList').inert=true;
    $('wbReload').disabled = true;
    $('wbStats').disabled = $('wbExport').disabled = true;
    try {
      const filters=settings();
      const chosen=[...selected];
      const data = await api('workbench',{action:'page',filters,page,selected:chosen,key});
      if (current !== request) return;
      result=data;
      populate();
      if (filters.channel!==$('wbChannel').value || filters.jobType!==$('wbType').value ||
          filters.stage!==$('wbStage').value) return open(key);
      const allowed=new Set(data.matches);
      for(const id of chosen) if(!allowed.has(id)) selected.delete(id);
      page=data.page;
      chunk=data.rows;
      render();
      showImport(data.importStatus);
      if (!$('workbench').hidden) alertUser(data.warning,'workbench-files');
      return data;
    } finally {
      if (request===current) {
        $('wbReload').disabled=false;
        $('wbList').inert=false;
      }
    }
  }
  let syncJob, dismissed, timer, generation=0;
  function showImport(job) {
    clearTimeout(timer);
    const current = ++generation;
    syncJob = job;
    const running = job?.state === 'reading';
    const pending = !!job?.pending;
    $('wbImport').disabled = running || pending;
    $('wbImport').title = pending ? '请先处理上次同步的临时结果' : '';
    $('wbSync').hidden = !job || (!pending && dismissed === job.id);
    if ($('wbSync').hidden) return;
    $('wbSync').dataset.state = job.state;
    $('wbStopSync').hidden = !running;
    $('wbStopSync').disabled = !!job.cancelling;
    $('wbUsePartial').hidden = $('wbDiscardPartial').hidden = !pending;
    $('wbImported').hidden = job.state !== 'done' || !result?.overview.imported;
    $('wbSyncLogin').hidden = job.state !== 'failed' || !/登录 BOSS|登录态失效|扫码/.test(job.reason);
    $('wbSyncTrace').hidden = !job.trace || !(job.state === 'failed' || job.state === 'interrupted' || job.counts?.readErrors);
    $('wbHideSync').hidden = running || pending;
    const title = $('wbSyncTitle'), details = $('wbSyncDetails');
    if (running) {
      title.textContent = job.cancelling ? '正在取消同步…' : job.waitingForPage ? '等待专用浏览器加载 BOSS…' : '正在核对历史投递…';
      details.textContent = '第 '+job.page+' 页 · 已读取 '+job.count+' 段会话 · 已暂存 '+(job.staged || 0)+' 个新岗位 · 已用 '+
        Math.max(0,Math.floor((Date.now()-job.startedAt)/1000))+' 秒。同步期间请保持专用浏览器打开。';
      timer = setTimeout(async()=>{
        if ($('workbench').hidden) return;
        try {
          const status = await api('workbench/import-status',{id:job.id});
          if (current !== generation) return;
          if (status.state === 'done') await open();
          else showImport(status);
        } catch (err) {
          if (current !== generation) return;
          title.textContent = '暂时无法获取同步进度';
          details.textContent = err.message+' 请点击上方「刷新」核对结果。';
        }
      },800);
    } else if (pending) {
      title.textContent = (job.state === 'cancelled' ? '已取消同步' : '同步中断')+' · '+job.pending+' 个已核实岗位待处理';
      details.textContent = (job.reason ? job.reason.replace(/[。！]$/,'')+'。' : '')+
        time(job.startedAt)+' 开始同步，结果已暂存在本机。导入时会保留已有记录。';
    } else if (job.state === 'done') {
      const {total,added,existing,hr,unknown,duplicates,readErrors} = job.counts;
      title.textContent = (job.partial ? '已导入部分结果' : '同步完成')+' · 新增 '+added+' 个岗位';
      details.textContent = '读取 '+total+' 段会话 · 本地已有 '+existing+' · HR 先发 '+hr+' · 无法核实 '+unknown+' · 重复 '+duplicates+
        (readErrors ? '。其中 '+readErrors+' 段会话读取异常，下次同步会重新核对。' : '。')+
        (job.partial ? '其余岗位可重新同步补录。' : '');
    } else if (job.state === 'discarded') {
      title.textContent = '已放弃本次同步结果';
      details.textContent = '本地投递记录保持不变。需要时可以重新同步。';
    } else if (job.state === 'cancelled') {
      title.textContent = '已取消同步';
      details.textContent = '本次没有新增记录。';
    } else {
      title.textContent = '历史投递同步未完成';
      details.textContent = job.reason;
    }
  }
  function confirmImport() {
    modal('同步 BOSS 历史投递','<div class="wb-import-info">'+
      '<p>从专用浏览器当前登录的 BOSS 账号读取会话，核对谁先发消息。只导入<strong>你主动沟通</strong>的岗位，跳过 HR 先发和无法核实的会话。</p>'+
      '<p>新记录标为<strong>已投递</strong>，渠道为「BOSS 自动导入」。已有记录保持不变。日期取首次主动沟通时间，缺失的信息可以稍后补充。</p>'+
      '<p>每次都从第一页开始读取会话列表，已有岗位跳过聊天历史。只保存岗位基本信息，不保存聊天正文，不发送消息。</p>'+
      '<p>同步完成后自动导入。取消或中断后，可选择导入已核实岗位或放弃本次结果。</p></div>',
      '<button class="btn" id="wbBack">取消</button><button class="btn primary" id="wbBegin">开始同步</button>');
    click('wbBack',closeDialog);
    click('wbBegin',async()=>{
      const button=$('wbBegin');
      if (button.disabled) return;
      button.disabled=true;
      try {
        const job=await api('workbench/import',{confirm:true});
        if (button.isConnected && $('dialog').open) closeDialog();
        showImport(job);
      } finally { button.disabled=false; }
    });
  }
  function confirmPartial(action) {
    const {id,pending} = syncJob;
    const use = action === 'import';
    const title = use ? '导入已核实岗位' : '放弃本次结果';
    const copy = use ? '将暂存的 '+pending+' 个岗位补录到投递工作台。导入时会再次去重，保留本地记录。' :
      '将删除本次暂存的 '+pending+' 个岗位。已在工作台的记录不受影响，以后可以重新同步。';
    modal(title,'<p class="wb-import-info">'+esc(copy)+'</p>',
      '<button class="btn" id="wbBack">返回</button><button class="btn primary" id="wbDecide">'+(use?'确认导入':'确认放弃')+'</button>');
    click('wbBack',closeDialog);
    click('wbDecide',async()=>{
      const button=$('wbDecide');
      if (button.disabled) return;
      button.disabled=true;
      try {
        await api('workbench/import-decision',{id,action,confirm:true});
        if (button.isConnected && $('dialog').open) closeDialog();
        await open();
      } finally { button.disabled=false; }
    });
  }
  async function exportRows() {
    const {count,csv}=await api('workbench',{action:'export',filters:settings(),selected:[...selected]});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    a.download = '投递工作台-'+localDay()+'-'+count+'条.csv';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    toast('已导出 '+count+' 条投递记录，可用 Excel 打开');
  }
  async function analyze() {
    const stamp=request;
    const {info}=await api('workbench',{action:'analyze',filters:settings()});
    if (stamp!==request || $('workbench').hidden || $('dialog').open) return;
    const rate = n=>info.total ? (100*n/info.total).toFixed(1)+'%' : '—';
    const list = (label,pairs)=>'<h3>'+label+'</h3>'+(pairs.length?pairs.map(([key,n])=>
      '<div class="wb-breakdown"><span>'+esc(key)+'</span><strong>'+n+'</strong></div>').join(''):'<p>暂无相关记录</p>');
    modal('投递分析','<div class="wb-report"><p>按当前筛选统计，待核实和已忽略的记录不计入投递数。</p>'+
      '<div class="wb-numbers"><span>已投递<b>'+info.total+'</b></span><span>进入面试<b>'+info.interviews+'</b>'+rate(info.interviews)+
      '</span><span>获得 Offer<b>'+info.offers+'</b>'+rate(info.offers)+'</span></div>'+
      '<p>面试和 Offer 按已记录的历史阶段去重，占比以投递数为基数。跳过的阶段不会自动补算。</p>'+
      list('渠道分布',info.channels)+list('未通过环节',info.failedStages)+list('未通过原因',info.reasons)+'</div>','',true);
  }

  const label = (name,input,wide=false) => '<label'+(wide?' class="wb-wide"':'')+'><span>'+name+'</span>'+input+'</label>';
  const input = (name,value,attrs='') => '<input name="'+name+'" id="wb-'+name+'" value="'+esc(value)+'" '+attrs+'>';
  const select = (name,pairs) => '<select id="wb-'+name+'" name="'+name+'">'+options(pairs)+'</select>';
  const datalist = (id,list)=>'<datalist id="'+id+'">'+options(values(list))+'</datalist>';
  function timeline(row) {
    if (!row.events?.length && !row.appliedOn) return '';
    return '<section class="wb-log"><h3>进度时间线</h3><ol>'+row.events.map((e,i)=>{
      const prev = row.events[i-1];
      const change = e.archived ? '归档 · ' : prev?.archived ? '恢复 · ' : '';
      const detail = [e.reason, [shownDate(e.nextAt),e.nextAction].filter(Boolean).join(' '),
        prev?.note!==e.note && e.note].filter(Boolean).join('\n');
      return '<li><div><b>'+esc(change+stageText(e))+'</b><time>'+esc(time(e.at))+'</time></div>'+
        (detail?'<p>'+esc(detail)+'</p>':'')+'</li>';
    }).reverse().join('')+(row.appliedOn?'<li><div><b>投递日期</b><time>'+esc(row.appliedOn)+'</time></div></li>':'')+'</ol></section>';
  }
  function edit(row) {
    const creating=!row;
    row ??= { key:'manual-'+crypto.randomUUID(), revision:'', manual:true, stage:'applied', appliedOn:localDay(), events:[] };
    const jobLink = row.url ? '<a href="'+esc(row.url)+'" class="wb-link" target="_blank" rel="noopener noreferrer">'+
      icon('link',15)+(row.manual?'查看原岗位':'查看 BOSS 原岗位')+'</a>' : '';
    const summary = !creating ? '<div class="wb-summary"><div class="job-main">'+emblem(row)+'<div class="job-copy"><strong>'+
      esc(row.title || '未命名岗位')+'</strong><span>'+esc([row.company,row.channel,row.city,row.salary].filter(Boolean).join(' · '))+
      '</span></div></div>'+jobLink+'</div>' : '';
    const receipt = row.greetingProgress ? '<div class="wb-receipt">组合消息 · '+esc(progressText(row))+'</div>' : '';
    if (isDeliveryOnly(row.stage)) {
      modal('投递详情',summary+receipt+'<div class="notice warn"><strong>'+stageName(row.stage)+'</strong>'+
        (row.stage==='pending'?'请先到 BOSS 原会话核实沟通结果，避免重复发送。':'本机已忽略此岗位。')+
        '这条记录不计入投递分析。</div>'+timeline(row),'',true);
      return;
    }
    const common = unique([...channels,...(result?.manualChannels || [])]).filter(s=>s!=='__custom');
    const editable = row.manual || row.imported;
    const manual = editable ? '<div class="wb-grid">'+
      label('公司名称 *',input('company',row.company,'required maxlength="120" placeholder="公司或机构名称"'))+
      label(row.manual?'岗位名称 *':'岗位名称',input('title',row.title,(row.manual?'required ':'')+'maxlength="160" placeholder="填写岗位名称"'))+
      (row.manual ? label('投递渠道 *',select('source',[['','请选择渠道'],...values(common),['__custom','自定义渠道…']]))+
      '<label id="wbCustom" hidden><span>自定义渠道 *</span>'+input('channel','','maxlength="60" placeholder="例如，行业交流群"')+'</label>' : '')+
      label('岗位性质',input('jobType',row.jobType,'maxlength="40" list="wbTypes" placeholder="社招、校招、实习等"'))+
      label('工作地点',input('city',row.city,'maxlength="100" placeholder="城市或远程"'))+
      label('薪资待遇',input('salary',row.salary,'maxlength="100" placeholder="例如，20–30K"'))+
      (row.manual ? label('岗位链接',input('url',row.url,'type="url" maxlength="2048" placeholder="https://…"'),true) : '')+'</div>' : '';
    const rounds = Object.entries(stages);
    const extra = unique([row.stage,row.failedAt,...row.events.map(e=>e.stage)]).filter(s=>/^r\d+$/.test(s) && !Object.hasOwn(stages,s));
    rounds.splice(rounds.findIndex(([s])=>s==='hr'),0,...extra.map(s=>[s,stageName(s)]),['otherRound','更多面试轮次…']);
    const failedOptions=rounds.filter(([s])=>!isOffer(s) && !isClosed(s) && s!=='otherRound');
    const body = '<form id="wbForm">'+summary+receipt+manual+datalist('wbTypes',types)+
      (editable?'<h3>投递进度</h3>':'')+'<div class="wb-grid">'+
      (row.imported ? label('投递日期',input('appliedOn',row.appliedOn,'type="date"')) :
        label('投递日期 *',input('appliedOn',row.appliedOn || localDay(),'type="date" required')))+
      label('当前进度 *',select('stage',rounds))+
      (!editable ? label('岗位性质',input('jobType',row.jobType,'maxlength="40" list="wbTypes" placeholder="社招、校招、实习等"')) : '')+
      '<label id="wbRound" hidden><span>面试轮次 *</span>'+input('round','6','type="number" min="1" max="99" step="1"')+'</label>'+
      '<div id="wbFailure" class="wb-grid wb-wide" hidden>'+
      label('未通过环节',select('failedAt',[['','暂不确定'],...failedOptions]))+
      label('未通过原因',input('reason',row.reason,'list="wbReasons" maxlength="300" placeholder="选择或自己填写"'))+
      datalist('wbReasons',reasons)+'</div>'+
      '<div id="wbSchedule" class="wb-grid wb-wide">'+
      label('下次安排时间',input('nextAt',row.nextAt,'type="datetime-local"'))+
      label('下次安排',input('nextAction',row.nextAction,'maxlength="200" placeholder="例如，线上技术面"'))+'</div>'+
      label('备注与复盘','<textarea id="wb-note" name="note" rows="3" maxlength="5000" placeholder="记录面试题、反馈、薪资或后续计划">'+esc(row.note)+'</textarea>',true)+
      '</div><div id="wbHint"></div>'+(creating?'':timeline(row))+'</form>';
    modal(creating?'手动添加投递':'更新投递进度',body,
      (creating?'':'<button id="wbArchive" class="wb-archive">'+(row.archived?'恢复记录':'归档记录')+'</button>')+
      '<button id="wbCancel" class="btn">取消</button><button type="submit" form="wbForm" id="wbSubmit" class="btn primary">'+
      (creating?'添加记录':'保存进度')+'</button>',true);
    const form=$('wbForm'), stage=$('wb-stage'), round=$('wb-round');
    stage.value=row.stage;
    const prevStage=[row.stage,...row.events.map(e=>e.stage).reverse()].find(s=>
      !['waiting','applied','contacted','resume'].includes(s) && failedOptions.some(([key])=>key===s));
    $('wb-failedAt').value=row.failedAt || prevStage || '';
    if (row.manual) {
      const source=$('wb-source');
      source.required=true;
      source.value=row.channel || '';
      if (row.channel==='__custom') $('wb-channel').value=row.channel;
      const updateSource = ()=>{
        const custom=source.value==='__custom';
        $('wbCustom').hidden=!custom;
        $('wb-channel').required=custom;
        if (custom) $('wb-channel').focus();
      };
      listen(source,'change',updateSource);
      updateSource();
    }
    function updateStage() {
      const closed=isClosed(stage.value);
      $('wbSchedule').hidden=closed;
      $('wbFailure').hidden=stage.value!=='failed';
      $('wbRound').hidden=stage.value!=='otherRound';
      round.disabled=$('wbRound').hidden;
      round.required=!round.disabled;
      $('wbHint').textContent=row.manual ? '仅保存在本机。手动记录不会发起投递或发送消息。' :
        row.status==='interview' || !canFollow({stage:stage.value,archived:row.archived}) ?
          '该 BOSS 岗位将从 HR 批量跟进中排除。' : '进度仅保存在本机，不会改变 BOSS 原会话或发送消息。';
    }
    listen(stage,'change',updateStage);
    updateStage();
    click('wbCancel',closeDialog);
    let saving=false;
    async function save(archiveOnly) {
      if (saving) return;
      const data=Object.fromEntries(new FormData(form));
      if (data.stage==='otherRound') data.stage='r'+Number(data.round);
      if (row.manual && data.source!=='__custom') data.channel=data.source;
      const payload={key:row.key,revision:row.revision,archived:!!row.archived,...data};
      delete payload.source;
      delete payload.round;
      if (archiveOnly) payload.archived=!row.archived;
      const saveButton=$('wbSubmit'), archiveButton=$('wbArchive');
      saving=saveButton.disabled=true;
      if (archiveButton) archiveButton.disabled=true;
      try {
        await api('workbench/save',payload);
        if (form.isConnected && $('dialog').open) closeDialog();
        if (creating) clearFilters();
        else if (archiveOnly) {scope=payload.archived?'archived':'all';page=1;}
        const updated=await open(row.key);
        toast(archiveOnly?(payload.archived?'已归档，可在「已归档」中恢复':'已恢复记录'):
          creating?'已添加到投递工作台':updated?.includesKey!==false?'已保存投递进度':'已保存，该记录已移出当前筛选范围');
      } finally {
        saving=saveButton.disabled=false;
        if (archiveButton) archiveButton.disabled=false;
      }
    }
    form.addEventListener('submit',e=>e.preventDefault());
    listen(form,'submit',()=>save(false));
    if (!creating) click('wbArchive',()=>{ if(form.reportValidity()) return save(true); });
  }

  click('wbAdd',()=>edit());
  click('wbImport',confirmImport);
  click('wbUsePartial',()=>confirmPartial('import'));
  click('wbDiscardPartial',()=>confirmPartial('discard'));
  click('wbSyncLogin',login);
  click('wbSyncTrace',()=>openTrace(syncJob.trace));
  click('wbStopSync',async()=>{
    const id=syncJob.id;
    const status=await api('workbench/import-status',{id,cancel:true});
    if (syncJob?.id !== id) return;
    if (status.state==='done') await open();
    else showImport(status);
  });
  click('wbHideSync',()=>{ dismissed=syncJob.id; $('wbSync').hidden=true; });
  click('wbImported',()=>{ clearFilters(); $('wbOrigin').value='imported'; $('wbExtra').hidden=false;
    $('wbMore').setAttribute('aria-expanded','true'); return open(); });
  click('wbReload',async()=>{ await open(); toast('已刷新本机投递记录'); });
  click('wbStats',analyze);
  click('wbExport',exportRows);
  click('wbOverview',e=>{
    const target=e.target.closest('[data-scope]');
    if (!target) return;
    scope=target.dataset.scope;
    $('wbStage').value='';
    if (scope==='next') $('wbSort').value='next';
    else if ($('wbSort').value==='next') $('wbSort').value='updated';
    page=1;
    selected.clear();
    return open();
  });
  click('wbMore',()=>{
    $('wbExtra').hidden=!$('wbExtra').hidden;
    $('wbMore').setAttribute('aria-expanded',String(!$('wbExtra').hidden));
  });
  click('wbReset',reset);
  for (const id of Object.values(filters)) listen($(id),id==='wbQuery'?'input':'change',()=>{
    if (id==='wbStage' && scope!=='archived') scope='all';
    page=1;
    if (id!=='wbQuery') return open();
    ++request;
    $('wbList').inert=true;
    clearTimeout(debounce);
    $('wbStats').disabled=$('wbExport').disabled=true;
    debounce=setTimeout(()=>open().catch(err=>alertUser(err.message,'workbench-files')),180);
  });
  click('wbPager',async e=>{
    const button=e.target.closest('[data-go]');
    if (!button) return;
    page=Number(button.dataset.go);
    await open();
    $('workbench').scrollIntoView({block:'start'});
  });
  click('wbList',async e=>{
    if (e.target.closest('[data-empty]')) return result.overview.all+result.overview.archived ? reset() : edit();
    const tr=e.target.closest('[data-row]');
    if (e.target.id==='wbAll') {
      for (const row of chunk) e.target.checked ? selected.add(row.key) : selected.delete(row.key);
    } else if (tr) {
      const row=chunk[Number(tr.dataset.row)];
      if (e.target.closest('.check-cell')) selected.has(row.key) ? selected.delete(row.key) : selected.add(row.key);
      else if (e.target.closest('.bookmark')) toggleFavorite(originalJob(row));
      else {
        const stamp=request;
        const detail=await api('workbench',{action:'detail',key:row.key});
        if (stamp===request && !$('workbench').hidden && !$('dialog').open) edit(detail.row);
        return;
      }
    } else return;
    render();
  });
  return {open};
}
