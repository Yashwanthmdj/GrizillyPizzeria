export const CUSTOMER_PASSWORD_HINT = "8–64 characters, with a capital, a number and a symbol.";

const USERNAME_RE = /^[a-z0-9][a-z0-9_]{2,23}$/;
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const PHONE_RE = /^[6-9]\d{9}$/;

export function customerPasswordIssue(plain: string): string | null {
  if (plain.length < 8 || plain.length > 64) return "Use 8–64 characters.";
  if (!/[A-Z]/.test(plain)) return "Add a capital letter.";
  if (!/\d/.test(plain)) return "Add a number.";
  if (!/[^A-Za-z0-9]/.test(plain)) return "Add a symbol.";
  return null;
}

export function normalizeUsername(raw: string) {
  return raw.trim().toLowerCase();
}

export function usernameIssue(raw: string): string | null {
  const username = normalizeUsername(raw);
  if (!username) return "Enter a username.";
  if (!USERNAME_RE.test(username)) return "Use 3–24 letters, numbers or underscores.";
  return null;
}

export function normalizeEmail(raw: string) {
  return raw.trim().toLowerCase();
}

export function emailIssue(raw: string): string | null {
  const email = normalizeEmail(raw);
  if (!email) return "Enter an email.";
  if (email.length > 120 || !EMAIL_RE.test(email)) return "Enter a valid email.";
  return null;
}

/** Keep the last 10 digits of an Indian mobile, including a leading 0 or 91. */
export function normalizePhone(raw: string) {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

export function phoneIssue(raw: string): string | null {
  if (!PHONE_RE.test(normalizePhone(raw))) return "Enter a 10-digit mobile number.";
  return null;
}
