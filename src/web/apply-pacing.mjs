import { randomApplyDelayMs } from '../core/safety.mjs';
import { InputError } from './workspace.mjs';

// Speed belongs to one reviewed Web run. An old client or checkpoint that
// omits the field always means normal. Never use truthiness to opt into fast.
export function applySpeed(value = 'normal') {
  if (value !== 'normal' && value !== 'fast') throw new InputError('请选择普通或极速投递');
  return value;
}

export function confirmSpeed(planned, approved) {
  if (applySpeed(planned) !== applySpeed(approved)) {
    throw new InputError('投递速度与预览不一致，请重新核对投递速度');
  }
}

// This deadline is only for moving on after a contact attempt. Page pacing,
// in-chat message intervals and receipt checks have independent timers.
export function afterAttempt(speed, now, random) {
  return applySpeed(speed) === 'fast' ? 0 : now() + randomApplyDelayMs(random);
}

// Only completed processing and active scheduled waits belong to the task.
// Never persist an in-progress timer across a pause or server restart.
const waitingSince = new WeakMap();
export function beginWait(run, at) {
  if (run.timing && run.nextAt > at && !waitingSince.has(run)) waitingSince.set(run,at);
}
export function finishWait(run, at) {
  if (!waitingSince.has(run)) return;
  run.timing.waitingMs += Math.max(0,Math.min(at,run.nextAt) - waitingSince.get(run));
  waitingSince.delete(run);
}
export function finishWork(run, start, end) {
  if (run.timing) run.timing.processingMs += Math.max(0,end-start);
}
