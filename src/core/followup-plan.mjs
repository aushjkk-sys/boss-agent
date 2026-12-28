// Shared by the Web list and the worker. The filter always means the next
// round, while each row retains its exact number even in the 4+ group.
export const roundGroups = ['1','2','3','4+'];
export function roundGroup(item) {
  const n = item.nextRound;
  return Number.isSafeInteger(n) && n > 0 ? (n >= 4 ? '4+' : String(n)) : 'review';
}

export function matchesRound(item, round = 'all') {
  return round === 'all' || roundGroup(item) === round;
}

export function planFor(settings, item) {
  const plan = settings.roundPlans?.[roundGroup(item)];
  return plan ? { ...settings, ...plan } : settings;
}
