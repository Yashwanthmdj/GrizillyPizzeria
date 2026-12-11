import { describe, expect, it } from "vitest";
import {
  collectionTicketPhase,
  isCollectionComplete,
  isCollectionQrVisible,
} from "./collection-qr";

describe("collection QR visibility", () => {
  const base = {
    payment: "online" as const,
    paid: true,
    status: "Ready" as const,
    qrToken: "tok_abc",
    qrUsed: false,
  };

  it("shows QR only when paid online, Ready, and unused", () => {
    expect(isCollectionQrVisible(base)).toBe(true);
    expect(collectionTicketPhase(base)).toBe("show_qr");
  });

  it("hides QR before verified payment", () => {
    expect(isCollectionQrVisible({ ...base, paid: false })).toBe(false);
    expect(isCollectionQrVisible({ ...base, payment: "counter", paid: false })).toBe(false);
    expect(collectionTicketPhase({ ...base, paid: false })).toBe("awaiting_payment");
  });

  it("hides QR before Ready status", () => {
    expect(isCollectionQrVisible({ ...base, status: "Placed" })).toBe(false);
    expect(isCollectionQrVisible({ ...base, status: "Preparing" })).toBe(false);
    expect(collectionTicketPhase({ ...base, status: "Preparing" })).toBe("awaiting_ready");
  });

  it("removes QR phase after collection — never leaves a usable or “on its way” QR", () => {
    expect(isCollectionQrVisible({ ...base, qrUsed: true })).toBe(false);
    expect(isCollectionQrVisible({ ...base, status: "Collected", qrUsed: true })).toBe(false);
    expect(isCollectionQrVisible({ ...base, qrToken: undefined })).toBe(false);
    expect(isCollectionComplete({ status: "Collected", qrUsed: true })).toBe(true);
    expect(collectionTicketPhase({ ...base, status: "Collected", qrUsed: true })).toBe("collected");
    expect(collectionTicketPhase({ ...base, status: "Ready", qrUsed: true })).toBe("collected");
  });
});
