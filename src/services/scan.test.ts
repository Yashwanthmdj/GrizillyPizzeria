import { describe, expect, it } from "vitest";
import { evaluateScan, type ScanOrder } from "./scan";

const ready: ScanOrder = {
  id: "ord_1",
  number: 142,
  outletId: "o1",
  status: "Ready",
  payment: "online",
  paid: true,
  qrToken: "abc",
  qrUsed: false,
};

describe("pickup QR", () => {
  it("accepts a matching token once, then blocks a reuse", () => {
    const raw = JSON.stringify({ id: "ord_1", o: "o1", t: "abc" });
    expect(evaluateScan([ready], raw, "o1").ok).toBe(true);
    const used = evaluateScan([{ ...ready, qrUsed: true }], raw, "o1");
    expect(used.ok).toBe(false);
    if (!used.ok) expect(used.reason).toMatch(/handed over|used/i);
  });

  it("rejects an invalid token and the wrong outlet", () => {
    const invalid = evaluateScan(
      [ready],
      JSON.stringify({ id: "ord_1", o: "o1", t: "nope" }),
      "o1",
    );
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.reason).toMatch(/invalid/i);
    const wrong = evaluateScan([ready], JSON.stringify({ id: "ord_1", o: "o1", t: "abc" }), "o2");
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.reason).toMatch(/outlet/i);
  });

  it("accepts a typed order number for a ready order", () => {
    expect(evaluateScan([ready], "142", "o1").ok).toBe(true);
  });

  it("lets kitchen look up a counter order by number with no QR token", () => {
    const counter = { ...ready, payment: "counter" as const, paid: false, qrToken: undefined };
    expect(evaluateScan([counter], "142", "o1").ok).toBe(true);
  });

  it("rejects unpaid online QR and collected QR reuse", () => {
    const unpaid = evaluateScan(
      [{ ...ready, paid: false }],
      JSON.stringify({ id: "ord_1", o: "o1", t: "abc" }),
      "o1",
    );
    expect(unpaid.ok).toBe(false);
    if (!unpaid.ok) expect(unpaid.reason).toMatch(/not paid/i);

    const early = evaluateScan(
      [{ ...ready, status: "Preparing" as const }],
      JSON.stringify({ id: "ord_1", o: "o1", t: "abc" }),
      "o1",
    );
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.reason).toMatch(/Ready/i);

    const used = evaluateScan(
      [{ ...ready, qrUsed: true, status: "Collected" as const }],
      JSON.stringify({ id: "ord_1", o: "o1", t: "abc" }),
      "o1",
    );
    expect(used.ok).toBe(false);
  });

  it("rejects online order-number handover before Ready (no Preparing bypass)", () => {
    const mixed = {
      ...ready,
      status: "Preparing" as const,
      lines: [{ lineStatus: "ready" as const }, { lineStatus: "preparing" as const }],
    };
    const blocked = evaluateScan([mixed], "142", "o1");
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toMatch(/Ready/i);
  });

  it("allows Ready-order remaining-line handover after a partial collect", () => {
    const partial = {
      ...ready,
      lines: [{ lineStatus: "collected" as const }, { lineStatus: "ready" as const }],
    };
    expect(evaluateScan([partial], "142", "o1").ok).toBe(true);
    const done = {
      ...ready,
      status: "Collected" as const,
      qrUsed: true,
      lines: [{ lineStatus: "collected" as const }, { lineStatus: "collected" as const }],
    };
    expect(evaluateScan([done], "142", "o1").ok).toBe(false);
  });

  it("lets counter orders use ready lines during Preparing by order number", () => {
    const mixed = {
      ...ready,
      payment: "counter" as const,
      paid: false,
      qrToken: undefined,
      status: "Preparing" as const,
      lines: [{ lineStatus: "ready" as const }, { lineStatus: "preparing" as const }],
    };
    expect(evaluateScan([mixed], "142", "o1").ok).toBe(true);
  });
});
