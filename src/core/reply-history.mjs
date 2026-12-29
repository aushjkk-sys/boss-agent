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

// The full chat can appear before a new row reaches the inbox. An empty
// editor alone cannot distinguish this from an older conversation loading.
// Require the server's complete history to contain only platform cards and
// the exact outgoing messages already confirmed by this invocation.
export async function inspectFirstHistory(target, request = fetch) {
  const { bossId, jobId, uid, securityId, source, previous } = target;
  if (!bossId || !jobId || !securityId || !Number.isSafeInteger(uid) || uid <= 0 ||
      !Number.isInteger(source) || !Array.isArray(previous)) return 'unknown';
  const signal = AbortSignal.timeout(8000);
  const get = async (method, args) => {
    const query = new URLSearchParams({bossId, securityId, ...args});
    const res = await request('https://www.zhipin.com/wapi/zpchat/geek/' + method + '?' + query,
      {credentials:'same-origin',redirect:'error',signal,headers:{'x-requested-with':'XMLHttpRequest'}});
    if (!res.ok) return null;
    const data = await res.json();
    return data?.code === 0 ? data.zpData : null;
  };
  try {
    const details = await get('getBossData',{bossSource:source});
    if (!details) return 'blocked';
    const boss = details.data;
    if (boss?.bossId !== uid || boss.encryptBossId !== bossId || boss.encryptJobId !== jobId ||
        boss.bothTalked !== false) return 'changed';
    if (target.expectedCompany !== undefined &&
        (!target.expectedCompany || boss.companyName !== target.expectedCompany)) return 'changed';
    const history = await get('historyMsg',{src:source,maxMsgId:0,c:20,page:1});
    if (!history) return 'blocked';
    if (history.hasMore !== false || !Array.isArray(history.messages)) return 'unknown';
    const pending = new Set(previous.map(p => p.mid));
    if (pending.size !== previous.length) return 'changed';
    let result = 'matched';
    for (const m of history.messages) {
      if (m?.from?.uid === uid && m.uncount === 1 && (
        (m.type === 3 && m.bizType === 21050003 && m.body?.type === 8 && m.body.jobDesc) ||
        (m.type === 4 && m.bizType === 317 && m.body?.type === 16 &&
          JSON.stringify(m.body.articles || []).includes('你与该职位竞争者PK情况')))) continue;
      const known = previous.find(p => p.mid === String(m?.mid));
      if (!known || !pending.delete(known.mid) || m.to?.uid !== uid || m.uncount !== 0) return 'changed';
      if (known.unlisted) {
        // No inbox proof. Even a matching DOM bubble and server record can
        // only qualify for a pending reservation, never a successful send.
        if (known !== previous.at(-1) || !Number.isSafeInteger(m.from?.uid) || m.from.uid <= 0 ||
            m.from.uid === uid || (known.self !== undefined && m.from.uid !== known.self) ||
            !Number.isSafeInteger(m.time) || m.time <= 0) return 'changed';
        result = 'unlisted';
      } else if (m.from?.uid !== known.self || m.time !== known.time) return 'changed';
      if (known.expectedText !== undefined) {
        if ((m.type != null && m.type !== 1) || (m.body?.type != null && m.body.type !== 1) ||
            (m.status != null && ![1,2].includes(m.status))) return 'changed';
        if (typeof m.body?.text === 'string' && m.body.text !== known.expectedText) return 'text_mismatch';
        if (m.type !== 1 || m.body?.type !== 1 || m.status == null || typeof m.body.text !== 'string') {
          if (known !== previous.at(-1)) return 'unknown';
          result = 'unverified';
        }
      }
    }
    const last = previous.at(-1);
    if (pending.size === 1 && last?.expectedText !== undefined && pending.has(last.mid)) return 'missing';
    return pending.size ? 'unknown' : result;
  } catch { return 'blocked'; }
}

// Serialized into the signed-in page. Only the optional workbench import also
// returns basic job fields and the verified opening time, never the transcript.
// A reply check can finish early. Identifying the opener requires every page.
export async function inspectConversationHistory(target, request = fetch) {
  const { bossId, jobId, uid, self, mid, time, source, securityId, checkInitiator = false,
    direction = 'outgoing', checkCard = false } = target;
  const positive = n => Number.isSafeInteger(n) && n > 0;
  let card;
  const result = (replyHistory, initiator = 'unknown') => ({ replyHistory, initiator,
    ...(card && replyHistory === 'replied' ? { card } : {}) });
  if (!bossId || !jobId || !securityId || !Number.isInteger(source) || !positive(uid) ||
      !positive(self) || self === uid || !mid || !positive(time) ||
      !['incoming','outgoing'].includes(direction)) return result('unknown');
  const signal = AbortSignal.timeout(8000);
  const get = async (method, params) => {
    const query = new URLSearchParams({ bossId, ...params, securityId });
    const response = await request('https://www.zhipin.com/wapi/zpchat/geek/' + method + '?' + query, {
      credentials:'same-origin', redirect:'error', signal, headers:{ 'x-requested-with':'XMLHttpRequest' },
    });
    if (target.forWorkbench && [408,502,503,504].includes(response.status)) {
      throw Object.assign(new Error('HTTP '+response.status),{temporary:true});
    }
    if (!response.ok) return null;
    const payload = await response.json();
    return payload?.code === 0 ? payload.zpData : null;
  };
  try {
    const details = await get('getBossData', { bossSource:source });
    if (!details) return result('blocked');
    const boss = details.data;
    if (boss?.bossId !== uid || boss.encryptBossId !== bossId || boss.encryptJobId !== jobId ||
        typeof boss.bothTalked !== 'boolean') return result('unknown');
    if (!checkInitiator && !checkCard && boss.bothTalked) return result('replied');

    let cursor = 0, firstTime = Infinity, first = 'unknown', jobCard;
    const senders = new Set(), seen = new Set();
    const incoming = direction === 'incoming';
    for (let page = 1; ; page++) {
      const history = await get('historyMsg', { maxMsgId:cursor, c:20, page, src:source });
      if (!history) return result('blocked');
      const { messages, hasMore, minMsgId } = history;
      if (!Array.isArray(messages) || !messages.length || typeof hasMore !== 'boolean') return result('unknown');
      if (page === 1) {
        const hits = messages.filter(m => String(m?.mid) === mid);
        const latest = hits[0];
        if (hits.length !== 1 || latest.time !== time || latest.from?.uid !== (incoming ? uid : self) ||
            latest.to?.uid !== (incoming ? self : uid)) return result('unknown');
        if (checkCard) {
          if (!incoming || !positive(latest.mid) || latest.type !== 1 || latest.uncount !== 0 ||
              latest.body?.type !== 7 || !latest.body.dialog || messages.some(m => m?.time > time)) return result('unknown');
          const dialog = JSON.stringify(latest.body.dialog);
          const resume = latest.bizType === 13 && /附件简历/.test(dialog);
          const contact = /(?:交换|获取|索要|互换|请求添加).{0,8}(?:微信|电话|手机号|联系方式)/.test(dialog);
          if (resume === contact) return result('unknown');
          card = resume ? 'resume' : 'contact';
          if (!checkInitiator) return result('replied');
        }
      }
      for (const m of messages) {
        if (!positive(m?.mid) || seen.has(m.mid) || (cursor && m.mid >= cursor)) return result('unknown');
        seen.add(m.mid);
        const mine = m.from?.uid === self && m.to?.uid === uid;
        if (!mine && (m.from?.uid !== uid || m.to?.uid !== self)) return result('unknown');
        // BOSS attributes both the job card and the applicant comparison card
        // to the recruiter's uid. Match their full types, not text alone.
        if (m.uncount === 1 && m.type === 3 && m.bizType === 21050003 && m.body?.type === 8 && m.body.jobDesc) {
          if (target.forWorkbench) {
            const desc = m.body.jobDesc;
            if (desc.encryptJobId && desc.encryptJobId !== jobId) return result('unknown');
            jobCard ??= desc;
          }
          continue;
        }
        if (m.uncount === 1 && m.type === 4 && m.bizType === 317 && m.body?.type === 16 &&
            JSON.stringify(m.body.articles || []).includes('你与该职位竞争者PK情况')) continue;
        if (m.uncount !== 0 || !positive(m.time) || m.time > time) return result('unknown');
        if (!checkInitiator && !mine) return result('replied');
        const sender = mine ? 'me' : 'hr';
        senders.add(sender);
        if (m.time < firstTime) {
          firstTime = m.time;
          first = sender;
        } else if (m.time === firstTime && first !== sender) first = 'unknown';
      }
      if (!hasMore) {
        if (!senders.size || (boss.bothTalked && senders.size < 2)) return result('unknown');
        const replies = senders.has('hr') ? 'replied' : 'never';
        if (senders.size === 2 && !boss.bothTalked) return result(replies);
        const verified = result(replies, first);
        if (target.forWorkbench && checkInitiator && first === 'me') {
          const field = (...values) => values.find(v => typeof v === 'string' && v.trim())?.trim() || '';
          const job = boss.jobInfo || details.jobInfo;
          if (job?.encryptJobId && job.encryptJobId !== jobId) return result('unknown');
          verified.position = {
            firstTime,
            title:field(boss.jobName,boss.jobTitle,job?.jobName,job?.name,jobCard?.jobName,jobCard?.title),
            company:field(boss.companyName,boss.brandName,job?.brandName,jobCard?.brandName),
            city:field(boss.jobCityName,job?.cityName,jobCard?.cityName,jobCard?.city,boss.cityName),
            salary:field(boss.salaryDesc,boss.jobSalary,job?.salaryDesc,job?.salary,jobCard?.salaryDesc,jobCard?.salary),
          };
        }
        return verified;
      }
      if (!positive(minMsgId) || minMsgId !== Math.min(...messages.map(m => m.mid))) return result('unknown');
      cursor = minMsgId;
    }
  } catch (err) {
    if (target.forWorkbench) {
      if (err?.name === 'TimeoutError' || signal.aborted) return {...result('unknown'),readError:'timeout'};
      if (err?.temporary || (err?.name === 'TypeError' && /failed to fetch|networkerror/i.test(err.message))) {
        return {...result('unknown'),readError:'network'};
      }
    }
    return result(err?.name === 'TimeoutError' ? 'unknown' : 'blocked');
  }
}

export async function inspectReplyHistory(target, request = fetch) {
  return (await inspectConversationHistory(target, request)).replyHistory;
}
