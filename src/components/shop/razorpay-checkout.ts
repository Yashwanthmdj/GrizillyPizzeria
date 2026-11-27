export type RazorpaySuccess = {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};

export type RazorpayCheckoutSession = {
  keyId: string;
  razorpayOrderId: string;
  amountPaise: number;
  currency: "INR";
  description: string;
  prefillName: string;
  prefillContact: string;
};

type RazorpayFailure = {
  error?: {
    description?: string;
    reason?: string;
  };
};

type RazorpayInstance = {
  open: () => void;
  on: (event: "payment.failed", handler: (response: RazorpayFailure) => void) => void;
};

export type RazorpayCheckoutResult = {
  result: "paid" | "dismissed" | "failed";
  message: string;
};

type RazorpayWindow = Window & {
  Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
};

let loading: Promise<boolean> | null = null;

function loadCheckoutScript() {
  if (typeof window === "undefined") return Promise.resolve(false);
  if ((window as RazorpayWindow).Razorpay) return Promise.resolve(true);
  if (!loading) {
    loading = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => {
        loading = null;
        resolve(false);
      };
      document.body.appendChild(script);
    });
  }
  return loading;
}

function razorpayContact(phone: string) {
  const digits = phone.replace(/\D/g, "");
  const local = digits.length > 10 ? digits.slice(-10) : digits;
  return local.length === 10 ? `+91${local}` : phone;
}

/** Opens Razorpay Checkout. A declined attempt stays inside the modal so the customer can retry. */
export async function openRazorpayCheckout(
  session: RazorpayCheckoutSession,
  onSuccess: (response: RazorpaySuccess) => Promise<void>,
): Promise<RazorpayCheckoutResult> {
  const ready = await loadCheckoutScript();
  const Razorpay = (window as RazorpayWindow).Razorpay;
  if (!ready || !Razorpay) throw new Error("Could not open Razorpay. Check your connection and try again.");

  return new Promise((resolve) => {
    let settled = false;
    let sawSuccess = false;
    let message = "";
    const finish = (result: RazorpayCheckoutResult["result"]) => {
      if (settled) return;
      settled = true;
      resolve({ result, message });
    };
    const checkout = new Razorpay({
      key: session.keyId,
      amount: session.amountPaise,
      currency: session.currency,
      name: "Grizzly Pizzeria",
      description: session.description,
      order_id: session.razorpayOrderId,
      prefill: { name: session.prefillName, contact: razorpayContact(session.prefillContact) },
      retry: { enabled: true, max_count: 4 },
      theme: { color: "#AF2225" },
      handler: (response: RazorpaySuccess) => {
        sawSuccess = true;
        void onSuccess(response)
          .then(() => finish("paid"))
          .catch((error: unknown) => {
            message = error instanceof Error && error.message ? error.message : "Payment could not be confirmed.";
            finish("failed");
          });
      },
      modal: {
        // Razorpay closes the modal as a payment succeeds, which also fires dismiss.
        ondismiss: () => {
          window.setTimeout(() => {
            if (sawSuccess || settled) return;
            finish(message ? "failed" : "dismissed");
          }, 800);
        },
        confirm_close: true,
        backdropclose: false,
      },
    });
    checkout.on("payment.failed", (response) => {
      const description = response?.error?.description?.trim();
      const reason = response?.error?.reason?.trim();
      message =
        description || (reason ? `Payment failed (${reason}).` : "Payment didn't go through. Try another method.");
    });
    checkout.open();
  });
}
