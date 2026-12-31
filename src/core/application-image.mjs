import { sleep } from './cdp.mjs';
import { readFollowupInbox, FollowupError, FollowupSkip } from './followup-page.mjs';
import { contactRecruiterKey, recruiterKey } from './tracker.mjs';
import { sendPicture } from './image-delivery.mjs';
import { ResumeImageError } from './resume-image.mjs';
import { failure, record } from './diagnostics.mjs';
import { ItemError, ItemReceiptError } from './task-exceptions.mjs';

// The first contact has already been confirmed and recorded. A failed picture
// must never turn it into a retryable application or an unconfirmed greeting.
export async function attachAfterContact({ env, job, draft, startedAt, now, identity, verify, id, verifiedGreeting,
  canSend = () => true, isPageOpen = () => true, accountKey = value => value, inbox = readFollowupInbox, deliver, wait = sleep }) {
  let reserved = false;
  const guard = () => {
    if (!canSend()) throw new FollowupSkip('任务已暂停或停止，未发送图片');
    if (!isPageOpen()) throw new FollowupError('原 BOSS 标签页已关闭，未发送图片，任务已停止');
    verify();
  };
  try {
    record('image.afterContact','start');
    guard();
    const key = contactRecruiterKey(job,env);
    if (!key) throw new FollowupSkip('无法核实招聘者，未发送图片');
    if (draft.intervalSeconds > 0) await wait(draft.intervalSeconds * 1000);
    let target, account;
    for (let i = 0; i < 3; i++) {
      if (i) await wait(800);
      guard();
      const snapshot = await inbox(env);
      account = snapshot.identity;
      if (!account || accountKey(account) !== identity) throw new FollowupError('登录账号已变化，未发送图片');
      const hits = snapshot.items.filter(e => e.jobId === job.id || recruiterKey(e) === key);
      record('image.lookup','info',{step:i+1,count:hits.length,mid:hits[0]?.mid,direction:hits[0]?.direction});
      if (!hits.length) continue;
      if (hits.length !== 1) throw new FollowupSkip('无法唯一定位会话，未发送图片');
      target = hits[0];
      break;
    }
    const lastText = draft.messages?.at(-1) || draft.text;
    const proof = verifiedGreeting;
    const matchesProof = target && proof && proof.text === lastText && proof.jobId === target.jobId &&
      proof.bossId === target.bossId && proof.uid === target.uid && proof.mid === target.mid &&
      proof.time === target.time && (target.lastMsg === proof.summary || target.lastMsg === proof.text);
    const mismatch = !target ? '最近会话中未找到本次沟通' :
      target.jobId !== job.id || recruiterKey(target) !== key ? '岗位或招聘者标识不一致' :
      target.company !== job.company || (job.bossName && target.bossName !== job.bossName) ? '公司或招聘者名称不一致' :
      target.direction !== 'outgoing' || target.reason ? '会话已变化或最后一条消息并非本人发出' :
      !target.mid || !target.lastMsg ? '无法核实最新消息' :
      proof ? (matchesProof ? '' : '最新消息与刚确认的招呼语回执不符') :
      !Number.isSafeInteger(target.time) || target.time < startedAt - 5000 || target.time > now() + 5000 ?
        '最新消息不在本次沟通时间内' : lastText && lastText !== target.lastMsg ? '最新消息与本次招呼语不一致' : '';
    if (mismatch) throw new FollowupSkip(mismatch + '，未发送图片');
    if (matchesProof) {
      try { await proof.verifyPage(); }
      catch (err) {
        failure('image.originalPage',err,{attempted:false});
        throw new FollowupError('无法核实原 BOSS 标签页或聊天状态，未发送图片，任务已停止');
      }
    }
    record('image.matched','ok',{mid:target.mid,direction:target.direction});
    const expected = {...target,title:job.title,...(matchesProof ? {verifiedText:lastText} : {})};
    await sendPicture({env,identity:account,expected,id,verify:guard,now,deliver,
      onReserve() { reserved = true; }});
    record('image.afterContact','ok',{imageStatus:'sent',attempted:true});
    return {status:'sent',reason:'图片简历已确认发送'};
  } catch (err) {
    if (err instanceof FollowupSkip && !reserved) record('image.skipped','skip',{reason:err.message,imageStatus:'skipped',attempted:false});
    else failure('image.afterContact',err,{pending:reserved,attempted:reserved,imageStatus:reserved ? 'pending' : 'failed'});
    if (reserved) return {status:'pending',reason:'图片发送结果待核实，请检查原会话，切勿补发',
      ...(err instanceof ItemReceiptError ? {isolated:true} : {})};
    if (err instanceof ItemError) return {status:'failed',reason:err.message,isolated:true};
    if (err instanceof FollowupSkip) return {status:'skipped',reason:err.message};
    return {status:'failed',reason:err instanceof FollowupError || err instanceof ResumeImageError
      ? err.message : '无法核实图片发送条件，任务已停止'};
  }
}
