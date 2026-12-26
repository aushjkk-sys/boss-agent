import { sleep } from './cdp.mjs';
import { readFollowupInbox, FollowupError, FollowupSkip } from './followup-page.mjs';
import { contactRecruiterKey, recruiterKey } from './tracker.mjs';
import { sendPicture } from './image-delivery.mjs';
import { ResumeImageError } from './resume-image.mjs';
import { failure, record } from './diagnostics.mjs';

// The first contact has already been confirmed and recorded. A failed picture
// must never turn it into a retryable application or an unconfirmed greeting.
export async function attachAfterContact({ env, job, draft, startedAt, now, identity, verify, id,
  canSend = () => true, accountKey = value => value, inbox = readFollowupInbox, deliver, wait = sleep }) {
  let reserved = false;
  const guard = () => {
    if (!canSend()) throw new FollowupSkip('任务已暂停或停止，未发送图片');
    verify();
  };
  try {
    record('image.afterContact','start');
    guard();
    const key = contactRecruiterKey(job,env);
    if (!key) throw new FollowupSkip('无法核实招聘者，未发送图片');
    if (draft.intervalSeconds) await wait(draft.intervalSeconds * 1000);
    let target, account;
    for (let i = 0; i < 3; i++) {
      if (i) await wait(800);
      guard();
      const snapshot = await inbox(env);
      account = snapshot.identity;
      if (!account || accountKey(account) !== identity) throw new FollowupError('登录账号已变化，未发送图片');
      const hits = snapshot.items.filter(e => e.jobId === job.id || recruiterKey(e) === key);
      if (!hits.length) continue;
      if (hits.length !== 1) throw new FollowupSkip('无法唯一定位会话，未发送图片');
      target = hits[0];
      break;
    }
    const lastText = draft.messages?.at(-1) || draft.text;
    if (!target || target.jobId !== job.id || recruiterKey(target) !== key || target.company !== job.company ||
        (job.bossName && target.bossName !== job.bossName) || target.direction !== 'outgoing' || target.reason ||
        !target.mid || !target.lastMsg || !Number.isSafeInteger(target.time) || target.time < startedAt - 5000 ||
        target.time > now() + 5000 || (lastText && lastText !== target.lastMsg)) {
      throw new FollowupSkip('未核实本次招呼或会话已变化，未发送图片');
    }
    await sendPicture({env,identity:account,expected:{...target,title:job.title},id,verify:guard,now,deliver,
      onReserve() { reserved = true; }});
    return {status:'sent',reason:'图片简历已确认发送'};
  } catch (err) {
    if (err instanceof FollowupSkip && !reserved) record('image.skipped','skip',{reason:err.message});
    else failure('image.afterContact',err,{pending:reserved});
    if (reserved) return {status:'pending',reason:'图片发送结果待核实，请检查原会话，切勿补发'};
    if (err instanceof FollowupSkip) return {status:'skipped',reason:err.message};
    return {status:'failed',reason:err instanceof FollowupError || err instanceof ResumeImageError
      ? err.message : '无法核实图片发送条件，任务已停止'};
  }
}
