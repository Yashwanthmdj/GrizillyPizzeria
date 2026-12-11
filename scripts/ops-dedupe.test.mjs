import assert from "node:assert/strict";
import { markFindingNotified, shouldNotifyFinding } from "./ops-dedupe.mjs";

const state = { lastSent: {} };
const now = Date.now();

const first = shouldNotifyFinding(
  state,
  { code: "UNPAID_WITH_COLLECTION_QR", severity: "critical", count: 1, samples: ["o1"] },
  now,
  60,
);
assert.equal(first.notify, true);
markFindingNotified(
  state,
  { code: "UNPAID_WITH_COLLECTION_QR", severity: "critical", count: 1, samples: ["o1"] },
  now,
);

const same = shouldNotifyFinding(
  state,
  { code: "UNPAID_WITH_COLLECTION_QR", severity: "critical", count: 1, samples: ["o1"] },
  now + 5 * 60_000,
  60,
);
assert.equal(same.notify, false);

const newSamples = shouldNotifyFinding(
  state,
  { code: "UNPAID_WITH_COLLECTION_QR", severity: "critical", count: 1, samples: ["o2"] },
  now + 5 * 60_000,
  60,
);
assert.equal(newSamples.notify, true);
assert.equal(newSamples.reason, "critical_new_samples");

const worse = shouldNotifyFinding(
  state,
  { code: "UNPAID_WITH_COLLECTION_QR", severity: "critical", count: 3, samples: ["o1"] },
  now + 5 * 60_000,
  60,
);
assert.equal(worse.notify, true);
assert.equal(worse.reason, "critical_count_increased");

console.log(JSON.stringify({ ok: true }, null, 2));
