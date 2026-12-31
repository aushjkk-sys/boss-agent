const steps=[
  ['check','检查版本','正在检查新版本'],
  ['prepare','检查环境','正在核对本地文件和更新来源'],
  ['download','下载更新','正在下载更新'],
  ['install','校验安装','正在校验并安装更新'],
  ['restart','重启服务','正在等待新版管理台启动'],
];

// Each completed step fills one segment. Only Git can advance the download
// segment partway. Time spent waiting is never used to estimate completion.
export function progressView(progress,now=Date.now()) {
  if (!progress) return;
  const {stage,failed,downloadPercent,startedAt}=progress;
  const done=stage==='done';
  const index=done ? steps.length : steps.findIndex(([key])=>key===stage);
  if (index<0) return;
  const received=stage==='download' && Number.isInteger(downloadPercent) && downloadPercent>=0 && downloadPercent<=100;
  const percent=received ? downloadPercent : 0;
  const elapsed=failed || done ? progress.elapsedMs : now-startedAt;
  const seconds=Math.floor(Math.max(0,elapsed || 0)/1000);
  const position=done ? '已完成' : '第 '+(index+1)+' / '+steps.length+' 步';
  const retry=stage==='download' && ({windows:'正在用 Windows 证书重试',bundled:'正在用内置证书重试',http1:'连接中断，正在重试'})[progress.transport];
  const title=done ? '新版管理台已启动' : failed ? steps[index][1]+'未完成' :
    (retry || steps[index][2])+(received ? ' · 已接收 '+percent+'%' : '');
  return {index,position,title,failed:!!failed,done,elapsed:seconds ? '已用 '+seconds+' 秒' : '不足 1 秒',
    value:(index*100+percent)/steps.length};
}

export function paintProgress(box,view) {
  box.hidden=!view;
  if (!view) return;
  if (!box.firstElementChild) {
    box.innerHTML='<div class="update-heading"><strong role="status"></strong><span></span></div>'+
      '<progress max="100" aria-label="版本更新步骤"></progress><ol>'+
      steps.map(([,label],i)=>'<li><b aria-hidden="true">'+(i+1)+'</b>'+label+'</li>').join('')+'</ol>';
  }
  const {title,position,elapsed,value,failed,done,index}=view;
  box.dataset.state=failed ? 'failed' : done ? 'done' : 'active';
  const heading=box.querySelector('strong');
  if (heading.textContent!==title) heading.textContent=title;
  box.querySelector('span').textContent=position+'　'+elapsed;
  const bar=box.querySelector('progress');
  bar.value=value;
  bar.setAttribute('aria-valuetext',position+'，'+title);
  box.querySelectorAll('li').forEach((item,i)=>{
    item.dataset.step=i<index ? 'done' : i>index ? 'next' : failed ? 'failed' : 'current';
    item.firstElementChild.textContent=i<index ? '✓' : i===index && failed ? '×' : i+1;
  });
}
