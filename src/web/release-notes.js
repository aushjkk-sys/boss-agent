// Remote change descriptions are untrusted text, even inside a private repo.
function element(tag,cls,value) {
  const node=document.createElement(tag);
  if (cls) node.className=cls;
  if (value) node.textContent=value;
  return node;
}

export function renderEntries(box,entries,{history=false,target}={}) {
  const fragment=document.createDocumentFragment();
  if (target && !entries.some(v=>v.tag===target)) {
    fragment.append(element('p','release-missing',target+' 的更新说明暂不可用，可稍后再试或查看 Gitee 发布记录。'));
  }
  if (history && !entries.length) fragment.append(element('p','release-missing','本地暂时没有版本记录。'));
  for (const {tag,date,groups} of entries) {
    const block=element(history ? 'details' : 'section','release-entry');
    const heading=element(history ? 'summary' : 'div','release-heading');
    heading.append(element('strong','',tag),element('time','',date));
    block.append(heading);
    for (const group of groups) {
      const row=element('div','release-group');
      const label=element('span','release-kind',group.title);
      label.dataset.kind=group.title;
      const list=element('ul');
      for (const item of group.items) list.append(element('li','',item));
      row.append(label,list);
      block.append(row);
    }
    fragment.append(block);
  }
  box.replaceChildren(fragment);
}

const $=id=>document.getElementById(id);

export function createReleaseNotes({call,modal,click,openHistory,onTaken}) {
  let reading=false, pending, localHistory, panel, key;
  function showIfReady(state,shown) {
    if (!state || state.current!==shown || state.installing || state.installed || document.hidden ||
        document.querySelector('dialog[open]')) return;
    if (pending?.current===shown) {
      const {from,current,entries}=pending;
      pending=undefined;
      modal('已更新到 '+current,
        '<section id="releaseIntro"><p id="releaseSummary"></p><div id="releaseChanges"></div></section>',
        '<button class="btn" id="releaseViewHistory">版本历史</button><button class="btn primary" id="releaseGotIt">我知道了</button>');
      $('releaseSummary').textContent=(from ? from+' → '+current+'　' : '')+'本地设置和投递记录已保留。';
      renderEntries($('releaseChanges'),entries,{target:current});
      click('releaseGotIt',()=>$('dialog').close());
      click('releaseViewHistory',openHistory);
      return;
    }
    if (!state.notesPending || reading) return;
    reading=true;
    call('whats-new',{current:shown}).then(value=>{
      pending=value.current===shown ? value : undefined;
      onTaken(shown);
    }).catch(()=>{ /* Retry on the next status refresh. */ }).finally(()=>{ reading=false; });
  }

  // Keep local history accessible while the remote preview is downloading.
  function renderPanel(state) {
    if (panel!==$('releasePanel')) {
      panel=$('releasePanel');
      key=undefined;
      const box=$('releaseHistoryList');
      const display=rows=>{
        renderEntries(box,rows,{history:true});
        if (box.isConnected) {
          $('releaseHistoryCount').textContent=rows.length+' 个版本';
          if ($('releaseHistory').open) $('releaseHistory').scrollIntoView({block:'start'});
        }
      };
      if (localHistory) display(localHistory);
      else call('notes',{local:true}).then(value=>{
        localHistory=value.history;
        display(localHistory);
      }).catch(()=>{ box.textContent='无法读取本地版本记录，请重新打开版本窗口。'; });
    }
    const preview=$('releasePreview');
    preview.hidden=!state.available;
    if (!state.available || state.checking || state.installing) return;
    const next=state.latest+'|'+state.checkedAt+'|'+state.issue;
    if (key===next) return;
    key=next;
    const box=$('releasePreviewList');
    box.textContent='正在读取更新说明…';
    const fallback=()=>renderEntries(box,[],{target:state.latest});
    if (state.issue) return fallback();
    call('notes').then(value=>{
      if (key!==next || !box.isConnected) return;
      renderEntries(box,value.latest===state.latest ? value.entries : [],{target:state.latest});
    }).catch(()=>{ if (key===next) fallback(); });
  }
  return {renderPanel,showIfReady};
}
