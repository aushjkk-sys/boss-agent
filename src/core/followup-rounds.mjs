// A round belongs to one recipient in one approved task. Message hashes only
// prevent replay: several pieces (including a final image) can form one round.
export const hasFollowup = log => !!(log?.hashes.length || log?.picture || log?.pending || log?.rounds || log?.attempt);

export function roundInfo(log) {
  const completedRounds = log?.rounds ?? (hasFollowup(log) ? null : 0);
  const roundState = log?.pending ? 'pending' : log?.attempt ? 'partial' :
    completedRounds === null ? 'unknown' : 'ready';
  return { completedRounds, roundState, nextRound:roundState === 'ready' ? completedRounds + 1 : null };
}

export function roundProblem(log) {
  return {
    pending:'上次发送待核实，不会补发',
    partial:'上轮只发送了部分消息，请核实原会话，不会自动补发',
    unknown:'旧记录无法核实完整轮次，请核实原会话，不会自动跟进',
  }[roundInfo(log).roundState] || '';
}

export function reservePart(log, runId, entry, time, fingerprint) {
  const { confirmed, total } = entry;
  return { ...log, pending:true, time, rounds:log.rounds ?? 0, attempt:{runId,confirmed,total},
    ...(fingerprint ? {hashes:[...log.hashes,fingerprint]} : {picture:true}) };
}

export function confirmPart(log) {
  const { attempt, ...rest } = log;
  const confirmed = attempt.confirmed + 1;
  return confirmed === attempt.total ? { ...rest, pending:false, rounds:log.rounds + 1 } :
    { ...rest, pending:false, attempt:{ ...attempt, confirmed } };
}

// Old logs saved one hash per text and only a boolean for images. Match both
// the receipts and the final reservation time. A lone hash may also be part
// of an interrupted sequence, so missing evidence must never imply one round.
export function recoverRounds(log, receipts) {
  if (log.pending || log.rounds !== undefined || !Number.isSafeInteger(log.time) || !receipts.length) return null;
  let rounds = 0, texts = 0, picture = false, attempt, lastAt = 0, previous;
  const runs = new Set(), mids = new Set();
  for (const r of receipts) {
    const at = Date.parse(r.at);
    if (!Number.isFinite(at) || at < lastAt || !r.mid || mids.has(r.mid) || !r.runId ||
        !Number.isInteger(r.total) || r.total < 1 || r.total > 4 || typeof r.hasImage !== 'boolean' ||
        r.step !== r.confirmed || (r.hasImage && r.step !== r.total)) return null;
    if (!attempt) {
      if (runs.has(r.runId)) return null;
      runs.add(r.runId);
      attempt = { runId:r.runId, confirmed:0, total:r.total };
    } else if (r.previousMid !== previous.mid || r.index !== previous.index) return null;
    if (attempt.runId !== r.runId || attempt.total !== r.total || r.step !== attempt.confirmed + 1) return null;
    attempt.confirmed++;
    if (r.step === r.total) { rounds++; attempt = null; }
    if (!r.hasImage) texts++;
    picture = r.hasImage; // Older builds dropped the picture flag on the next text.
    mids.add(r.mid);
    previous = r;
    lastAt = at;
  }
  if (texts !== log.hashes.length || picture !== !!log.picture || lastAt < log.time || lastAt - log.time > 120000) return null;
  return { ...log, rounds, ...(attempt && {attempt}), ...(receipts.some(r=>r.hasImage) && {picture:true}) };
}
