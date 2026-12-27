// Only confirmed receipts count as sent. A reservation alone proves neither
// that BOSS opened the conversation nor that the next message was attempted.
export function deliveryFacts(entry) {
  const done = ['greeted_custom','greeted_default'].includes(entry.status);
  const total = entry.greetingTotal;
  const confirmed = done ? total : entry.confirmedCount;
  const attempted = done ? total : entry.attemptedCount ?? (entry.greetingAttempted === false ? 0 : undefined);
  return {
    contact:done ? 'confirmed' : entry.contactClicked ? 'clicked' : entry.status === 'pending' ? 'unknown' : 'not_started',
    total, confirmed, attempted, image:entry.attachment?.status || entry.imageStatus,
  };
}

export function textProgress({total,confirmed,attempted}) {
  if (!total) return '';
  if (attempted === 0 && !confirmed) return '自定义招呼尚未尝试发送（0/' + total + ' 条）';
  if (!Number.isInteger(confirmed)) return '文字发送进度待核实';
  let text = '文字已确认 ' + confirmed + '/' + total + ' 条';
  if (confirmed < total) {
    const next = confirmed + 1;
    if (attempted > confirmed) text += '，第 ' + next + ' 条已尝试发送，未收到确认';
    else if (attempted === confirmed) text += '，第 ' + next + ' 条未开始';
    else text += '，第 ' + next + ' 条是否发出待核实';
    if (attempted != null && next < total) text += '，后续未开始';
  }
  return text;
}

export function deliveryReason(reason, facts) {
  const { contact, image } = facts;
  const pending = contact === 'clicked' || contact === 'unknown';
  const parts = [];
  if (contact === 'confirmed') parts.push('首次沟通已确认');
  if (contact === 'clicked' && !facts.confirmed) parts.push('已点「立即沟通」，开聊结果待核实');
  else if (contact === 'unknown') parts.push('是否已发起沟通待核实');
  else if (contact === 'not_started') parts.push('尚未发起沟通');
  const receipt = facts.attempted > facts.confirmed && reason === '未收到可核实的发送回执，已停止';
  if (image !== 'pending' && !receipt) parts.push(reason);
  if (contact !== 'not_started') parts.push(textProgress(facts));
  if (image === 'not_started') parts.push('图片未启动发送');
  if (image === 'pending') parts.push('图片已尝试发送，未收到确认。只需核对原会话中的图片，请勿重投或补发');
  if (image === 'failed') parts.push('图片未发送，请勿重复投递');
  if (pending) parts.push('请核对 BOSS 原会话，勿补发');
  return parts.filter(Boolean).join('。');
}
