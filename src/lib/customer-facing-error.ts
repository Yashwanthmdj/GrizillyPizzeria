/**
 * Map transport / payment uncertainty into clear customer copy.
 * Never invents "paid" or kitchen progress from a timeout alone.
 */
export function customerFacingError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const msg = raw.trim() || "Something went wrong.";

  if (/forbidden in production|Synthetic payment/i.test(msg)) {
    return "Online payment is temporarily unavailable. Please try again in a moment.";
  }
  if (/already completed|place a new order/i.test(msg)) {
    return "That checkout was already finished. Refresh and place a new order — you will not be charged twice for the old one.";
  }
  if (/not confirmed yet|could not confirm|Could not confirm/i.test(msg)) {
    return "We could not confirm the payment yet. Checking with the bank — please wait a moment before trying again. You will not be asked to pay twice if the first payment succeeded.";
  }
  if (/Failed to fetch|NetworkError|network|timeout|aborted|AbortError|ECONNRESET|ETIMEDOUT|offline/i.test(msg)) {
    return "Connection was interrupted. Your cart is still saved. We will confirm any successful payment before asking you to pay again.";
  }
  if (/Could not open Razorpay|Check your connection/i.test(msg)) {
    return "Could not open the payment screen. Check your connection and try again — your cart is still here.";
  }
  if (/Sign in/i.test(msg)) {
    return "Please sign in with your name and phone to continue.";
  }
  // Keep server-authored business messages (sold out, outlet closed, etc.).
  if (msg.length <= 180 && !/^[A-Z_]+$/.test(msg) && !msg.includes(" at ")) {
    return msg;
  }
  return "Something went wrong while checking out. Your cart is saved. Try again — we never show payment success before the bank confirms it.";
}
