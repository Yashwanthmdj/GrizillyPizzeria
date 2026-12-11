/**
 * Alert dedupe helpers — shared by ops-monitor (and unit-tested via node --test if needed).
 * Critical findings with new samples or higher counts bypass the cooldown.
 */

export function sampleSig(finding) {
  return (finding.samples || []).slice(0, 5).map(String).join(",");
}

/**
 * @param {{ lastSent?: Record<string, { at?: number, count?: number, sampleSig?: string }> }} state
 * @param {{ code: string, severity: string, count: number, samples?: string[] }} finding
 * @param {number} now
 * @param {number} cooldownMin
 */
export function shouldNotifyFinding(state, finding, now, cooldownMin) {
  const prev = state.lastSent?.[finding.code];
  if (!prev) return { notify: true, reason: "first_seen" };
  const ageOk = now - Number(prev.at || 0) >= cooldownMin * 60_000;
  if (finding.severity === "critical") {
    const sig = sampleSig(finding);
    if (Number(finding.count) > Number(prev.count || 0)) {
      return { notify: true, reason: "critical_count_increased" };
    }
    if (sig && sig !== String(prev.sampleSig || "")) {
      return { notify: true, reason: "critical_new_samples" };
    }
  }
  if (ageOk) return { notify: true, reason: "cooldown_elapsed" };
  return { notify: false, reason: "deduped" };
}

export function markFindingNotified(state, finding, now) {
  state.lastSent = state.lastSent || {};
  state.lastSent[finding.code] = {
    at: now,
    count: Number(finding.count) || 0,
    sampleSig: sampleSig(finding),
  };
}
