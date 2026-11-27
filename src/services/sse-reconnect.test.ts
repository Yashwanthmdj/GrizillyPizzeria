import { describe, expect, it } from "vitest";
import { sseReconnectDelayMs } from "./sse-reconnect";

describe("sseReconnectDelayMs", () => {
  it("grows exponentially then caps at 15s base", () => {
    expect(sseReconnectDelayMs(0, 0)).toBe(700);
    expect(sseReconnectDelayMs(1, 0)).toBe(1400);
    expect(sseReconnectDelayMs(2, 0)).toBe(2800);
    expect(sseReconnectDelayMs(5, 0)).toBe(15_000);
    expect(sseReconnectDelayMs(10, 0)).toBe(15_000);
  });

  it("adds bounded jitter so clients desynchronize", () => {
    expect(sseReconnectDelayMs(0, 1)).toBe(700 + 600);
    expect(sseReconnectDelayMs(3, 0.5)).toBe(5600 + 300);
  });
});
