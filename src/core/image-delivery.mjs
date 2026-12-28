import { deliverFollowup, FollowupError, FollowupSkip, imageMessage, sameThread } from './followup-page.mjs';
import { deliveryImage, imageAttempted, requireImage, reserveImage } from './resume-image.mjs';
import { recordReplyUsage } from './safety.mjs';
import { record } from './diagnostics.mjs';
import { withDatabase } from './database.mjs';

// Called under the same application lock as the associated text. The image is
// read only when needed, and its bytes never enter a job, log or task record.
export async function sendPicture({ env, identity, expected, id, verify, onReserve, now = Date.now,
  neverRepliedOnly = false, initiator = 'any', deliver = deliverFollowup }) {
  const image = deliveryImage(env,id);
  if (!image) throw new FollowupError('请选择图片简历');
  record('image.ready','ok',{imageType:image.type,size:image.size,width:image.width,height:image.height,previousMid:expected.mid});
  if (imageAttempted(env,expected,id)) throw new FollowupSkip('已尝试向该招聘者发送这张图片，已跳过');
  let confirm;
  const verifyImage = () => {
    verify();
    requireImage(env,id);
  };
  verifyImage();
  const latest = await deliver({env, identity, expected, image, parts:[], text:'', neverRepliedOnly, initiator, verifyImage,
    reserve() {
      if (confirm) throw new FollowupError('重复发送已拦截');
      withDatabase(env,()=>{
        verifyImage();
        confirm = reserveImage(env,expected,id);
        onReserve();
      },{write:true});
      record('image.reserved','ok',{attempted:true});
      recordReplyUsage(1,env,now());
    }});
  if (!confirm || !latest || !sameThread(latest,expected) || !latest.mid || latest.mid === expected.mid ||
      latest.reason || latest.direction !== 'outgoing' || !imageMessage(latest.lastMsg) || latest.imageSaved !== true) {
    throw new FollowupError('图片回执不一致，请在原会话核实');
  }
  confirm();
  record('image.confirmed','ok',{mid:latest.mid,history:latest.imageSaved});
  return latest;
}
