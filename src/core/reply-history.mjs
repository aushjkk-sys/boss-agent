// Match the exact inbox message on the server. Do not export chat text, image
// URLs or request credentials from the page. No automatic send or resend.
export async function inspectSavedImage(target, request = fetch) {
  const {bossId,securityId,source,self,uid,mid,time} = target;
  if (!bossId || !securityId || !Number.isInteger(source) || !Number.isSafeInteger(self) ||
      !Number.isSafeInteger(uid) || self === uid || !mid || !Number.isSafeInteger(time)) return 'unknown';
  try {
    const params = new URLSearchParams({bossId,securityId,src:source,maxMsgId:0,c:20,page:1});
    const res = await request('https://www.zhipin.com/wapi/zpchat/geek/historyMsg?' + params, {
      credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'x-requested-with':'XMLHttpRequest'},
    });
    if (!res.ok) return 'blocked';
    const data = await res.json();
    if (data?.code !== 0 || !Array.isArray(data.zpData?.messages)) return 'blocked';
    const found = data.zpData.messages.filter(m => String(m?.mid) === mid);
    const m = found[0];
    if (!found.length) return 'missing';
    const image = m.body?.image;
    return found.length === 1 && m.from?.uid === self && m.to?.uid === uid && m.time === time &&
      m.type === 1 && m.body?.type === 3 && (image?.originImage || image?.tinyImage) &&
      (m.status === 1 || m.status === 2) ? 'saved' : 'unknown';
  } catch { return 'blocked'; }
}

// Runs inside the signed-in BOSS page. No conversation is opened or marked
// read. Only a classification crosses back to Node, never the history bodies.
export async function inspectReplyHistory(target, request = fetch) {
  const { bossId, jobId, uid, self, mid, time, source, securityId } = target;
  if (!bossId || !jobId || !securityId || !Number.isInteger(source) ||
      !Number.isSafeInteger(self) || self === uid) return 'unknown';
  const signal = AbortSignal.timeout(8000);
  const get = async (method, params) => {
    const query = new URLSearchParams({ bossId, ...params, securityId });
    const response = await request('https://www.zhipin.com/wapi/zpchat/geek/' + method + '?' + query, {
      credentials:'same-origin', redirect:'error', signal, headers:{ 'x-requested-with':'XMLHttpRequest' },
    });
    if (!response.ok) return null;
    const payload = await response.json();
    return payload?.code === 0 ? payload.zpData : null;
  };
  try {
    const details = await get('getBossData', { bossSource:source });
    if (!details) return 'blocked';
    const boss = details.data;
    if (boss?.bossId !== uid || boss.encryptBossId !== bossId || boss.encryptJobId !== jobId) return 'unknown';
    if (boss.bothTalked === true) return 'replied';
    if (boss.bothTalked !== false) return 'unknown';

    let cursor = 0;
    for (let page = 1; ; page++) {
      const history = await get('historyMsg', { maxMsgId:cursor, c:20, page, src:source });
      if (!history) return 'blocked';
      const { messages, hasMore, minMsgId } = history;
      if (!Array.isArray(messages) || !messages.length || typeof hasMore !== 'boolean') return 'unknown';
      if (page === 1 && !messages.some(m => String(m?.mid) === mid && m.time === time &&
          m.from?.uid === self && m.to?.uid === uid)) return 'unknown';
      for (const m of messages) {
        if (!Number.isSafeInteger(m?.mid) || m.mid <= 0) return 'unknown';
        if (m.from?.uid === self && m.to?.uid === uid) continue;
        if (m.from?.uid !== uid || m.to?.uid !== self) return 'unknown';
        // BOSS attributes both the job card and the applicant comparison card
        // to the recruiter's uid. Match their full types, not text alone.
        if (m.uncount === 1 && m.type === 3 && m.bizType === 21050003 && m.body?.type === 8 && m.body.jobDesc) continue;
        if (m.uncount === 1 && m.type === 4 && m.bizType === 317 && m.body?.type === 16 &&
            JSON.stringify(m.body.articles || []).includes('你与该职位竞争者PK情况')) continue;
        return m.uncount === 0 ? 'replied' : 'unknown';
      }
      if (!hasMore) return 'never';
      if (!Number.isSafeInteger(minMsgId) || minMsgId <= 0 || (cursor && minMsgId >= cursor) ||
          minMsgId !== Math.min(...messages.map(m => m.mid))) return 'unknown';
      cursor = minMsgId;
    }
  } catch (err) {
    return err?.name === 'TimeoutError' ? 'unknown' : 'blocked';
  }
}
