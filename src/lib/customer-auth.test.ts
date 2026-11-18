import { describe, expect, it } from "vitest";
import {
  customerPasswordIssue,
  emailIssue,
  normalizeEmail,
  normalizePhone,
  phoneIssue,
  usernameIssue,
} from "./customer-auth";

describe("customer identity rules", () => {
  it("accepts a strong password and rejects a short one", () => {
    expect(customerPasswordIssue("Ronaldo@2025")).toBeNull();
    expect(customerPasswordIssue("Ab1!")).toMatch(/8–64/);
  });

  it("normalizes phone, email and username before they are stored", () => {
    expect(normalizePhone("919398884972")).toBe("9398884972");
    expect(normalizePhone("09398884972")).toBe("9398884972");
    expect(phoneIssue("9398884972")).toBeNull();
    expect(phoneIssue("12345")).toMatch(/10-digit/);
    expect(normalizeEmail("  Bear@Grizzly.com ")).toBe("bear@grizzly.com");
    expect(emailIssue("not-an-email")).toMatch(/valid email/);
    expect(usernameIssue("Grizzly_1")).toBeNull();
    expect(usernameIssue("ab")).toMatch(/3–24/);
    expect(usernameIssue("has space")).toMatch(/3–24/);
  });
});