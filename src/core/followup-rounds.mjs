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
