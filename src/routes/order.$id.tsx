import { createFileRoute, Link } from "@tanstack/react-router";
import { QRCodeSVG } from "qrcode.react";
import { Download, MessageCircle, Share2, Timer } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PageHead, ShopLayout, seo } from "@/components/shop/ShopLayout";
import { BillLines, Row } from "@/components/shop/Bill";
import { OrderTracker } from "@/components/shop/OrderTracker";

const Confetti = lazy(() =>
  import("@/components/shop/Confetti").then((m) => ({ default: m.Confetti })),
);
import { useDB } from "@/services/store";
import { confirmRazorpayPayment, getCustomerOrder, identifyCustomer, resumeRazorpayCheckout, verifyRazorpayPayment } from "@/services/api";
import { customerFacingError } from "@/lib/customer-facing-error";
import { openRazorpayCheckout } from "@/components/shop/razorpay-checkout";
import { collectionTicketPhase, isCollectionQrVisible } from "@/services/collection-qr";
import { paymentCaption } from "@/services/payment-status";
import { inr } from "@/services/pricing";
import { minutesPerOrder, minutesUntil, trackingDeadline, waitForOrder } from "@/services/wait";
import type { Order, OrderStatus } from "@/services/types";

export const Route = createFileRoute("/order/$id")({
  head: () => ({
    ...seo("Your order · Grizzly Pizzeria", "Track your Grizzly Pizzeria order live."),
    meta: [
      ...seo("Your order · Grizzly Pizzeria", "Track your Grizzly Pizzeria order live.").meta,
      { name: "robots", content: "noindex" },
    ],
  }),
  component: OrderPage,
});

const IST: Intl.DateTimeFormatOptions = { timeZone: "Asia/Kolkata" };

function formatWhen(at: number, withDate = true) {
  if (!Number.isFinite(at)) return "";
  return new Date(at).toLocaleString(
    "en-IN",
    withDate
      ? { ...IST, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }
      : { ...IST, hour: "numeric", minute: "2-digit" },
  );
}

function slotMinutes(order: Order, orders: Order[], outletId: string, perOrder: number) {
  if (typeof order.readyInMinutes === "number" && Number.isFinite(order.readyInMinutes)) {
    return Math.max(0, Math.round(order.readyInMinutes));
  }
  const fallback = waitForOrder(orders, outletId, order.id, perOrder);
  return Number.isFinite(fallback) ? Math.max(0, Math.round(fallback)) : 0;
}

function useTrackingMinutes(order: Order | undefined, slot: number, active: boolean) {
  const deadline = useRef(0);
  const seenSlot = useRef<number | null>(null);
  const seenId = useRef<string | undefined>(undefined);
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!order) return;
    if (seenId.current === order.id && seenSlot.current === slot && deadline.current > 0) return;
    seenId.current = order.id;
    seenSlot.current = slot;
    deadline.current = trackingDeadline(order, slot, Date.now());
    setLeft(minutesUntil(deadline.current, Date.now()));
  }, [order, slot]);
  useEffect(() => {
    if (!active) return;
    const tick = () => setLeft(minutesUntil(deadline.current, Date.now()));
    tick();
    const id = window.setInterval(tick, 15_000);
    return () => window.clearInterval(id);
  }, [active, slot, order?.id]);
  return left;
}

const MSG: Record<OrderStatus, (o: Order) => string> = {
  Placed: (o) => `🐻 Hi ${o.customerName}! Order #${o.number} received. Total ${inr(o.total)}.`,
  Accepted: (o) => `✅ Order #${o.number} accepted. The ovens are warming up.`,
  Preparing: () => `🔥 Your pizza is in the oven. Smells illegal.`,
  Ready: (o) =>
    `🍕 Order #${o.number} is READY! Show your QR to collect.`,
  Collected: (o) => `🎉 Enjoy! You earned ${o.pointsEarned} points.`,
  Rejected: (o) => `😔 Sorry, order #${o.number} couldn't be accepted: ${o.rejectReason ?? ""}`,
};


async function retryPayment(order: Order, setPaying: (busy: boolean) => void) {
  setPaying(true);
  try {
    // Uncertain prior outcome: verify server-side before opening Razorpay again.
    const confirmedFirst = await confirmRazorpayPayment(order.id);
    if (confirmedFirst.paid) {
      toast.success(`Order #${confirmedFirst.number} paid!`);
      return;
    }
    const session = await resumeRazorpayCheckout(order.id);
    if (session.alreadyPaid) {
      toast.success(`Order #${session.number} is already paid.`);
      return;
    }
    const outcome = await openRazorpayCheckout(
      {
        keyId: session.keyId,
        razorpayOrderId: session.razorpayOrderId,
        amountPaise: session.amountPaise,
        currency: "INR",
        description: `Order #${session.number}`,
        prefillName: session.prefillName,
        prefillContact: session.prefillContact,
      },
      async (response) => {
        const paid = await verifyRazorpayPayment({
          orderId: session.orderId,
          razorpayOrderId: response.razorpay_order_id,
          razorpayPaymentId: response.razorpay_payment_id,
          razorpaySignature: response.razorpay_signature,
        });
        if (!paid.paid) throw new Error("Payment is not confirmed yet.");
        toast.success(`Order #${paid.number} paid!`);
      },
    );
    if (outcome.result === "paid") return;
    const confirmed = await confirmRazorpayPayment(order.id);
    if (confirmed.paid) {
      toast.success(`Order #${confirmed.number} paid!`);
      return;
    }
    const testHint =
      outcome.result === "failed" && session.keyId.startsWith("rzp_test_")
        ? " Real UPI and cards are declined while Razorpay is in test mode."
        : "";
    if (outcome.result === "failed") toast.error(`${customerFacingError(outcome.message)}${testHint}`.trim());
    if (outcome.result === "dismissed") {
      toast("Payment was not completed. We checked with the bank first — try again only if no charge was confirmed.");
    }
  } catch (error) {
    toast.error(customerFacingError(error));
  } finally {
    setPaying(false);
  }
}

function OrderPage() {
  const { id } = Route.useParams();
  const db = useDB();
  const o = db.orders.find((x) => x.id === id);
  const prev = useRef<OrderStatus | undefined>(undefined);
  const celebrated = useRef(false);
  const [party, setParty] = useState(false);
  const [paying, setPaying] = useState(false);
  const [phase, setPhase] = useState<"loading" | "in" | "out" | "missing">("loading");
  const outlet = db.outlets.find((x) => x.id === o?.outletId);
  const perOrder = minutesPerOrder(outlet);
  const awaitingPayment = !!o && o.payment === "online" && !o.paid;
  const slot = o ? slotMinutes(o, db.orders, o.outletId, perOrder) : 0;
  const live = !!o && !["Collected", "Rejected"].includes(o.status);
  const minutesLeft = useTrackingMinutes(
    o,
    slot,
    live && !awaitingPayment && o?.status !== "Ready",
  );
  useEffect(() => {
    let stop = false;
    async function load() {
      try {
        await getCustomerOrder(id);
        if (!stop) setPhase("in");
      } catch (error) {
        if (stop) return;
        const msg = error instanceof Error ? error.message : "";
        if (/sign in/i.test(msg)) setPhase("out");
        else if (/not found/i.test(msg)) setPhase("missing");
      }
    }
    void load();
    const timer = window.setInterval(() => void load(), 8000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [id]);
  useEffect(() => {
    if (!o) return;
    const becameReady = o.status === "Ready" && prev.current !== undefined && prev.current !== "Ready";
    // Also celebrate once if the shopper opens the page already on Ready (first paint).
    const openedReady = o.status === "Ready" && prev.current === undefined && !celebrated.current;
    let timer: number | undefined;
    if ((becameReady || openedReady) && !celebrated.current) {
      celebrated.current = true;
      setParty(true);
      toast.success("Your order is ready! 🍕");
      timer = window.setTimeout(() => setParty(false), 3800);
    }
    prev.current = o.status;
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [o?.status, o]);
  if (!o) {
    return (
      <ShopLayout>
        <PageHead
          title={phase === "missing" ? "Order not found" : phase === "out" ? "Sign in to see this order" : "Finding your order"}
          sub={
            phase === "missing"
              ? "That order number isn't in our books."
              : phase === "out"
                ? "Use the name and phone from checkout. Payment is not taken again."
                : "Checking payment and the kitchen."
          }
        />
        <div className="mx-auto max-w-md px-4 py-10">
          {phase === "out" ? <RecoverOrder id={id} /> : null}
          {phase === "missing" ? (
            <div className="text-center">
              <Button asChild>
                <Link to="/orders">My orders</Link>
              </Button>
            </div>
          ) : null}
        </div>
      </ShopLayout>
    );
  }
  const showQr = isCollectionQrVisible(o);
  const ticketPhase = collectionTicketPhase(o);
  const qrValue = JSON.stringify({ id: o.id, o: o.outletId, t: o.qrToken });
  const waitLabel = o.status === "Ready" ? "Ready" : minutesLeft <= 0 ? "Any minute" : `${minutesLeft} min`;
  const leftover = o.lines.filter((l) => l.lineStatus !== "collected");

  return (
    <ShopLayout>
      {party && (
        <Suspense fallback={null}>
          <Confetti />
        </Suspense>
      )}
      <PageHead
        eyebrow={outlet?.name}
        title={`Order #${o.number}`}
        sub={
          awaitingPayment
            ? "Payment isn't complete yet. The kitchen starts after Razorpay confirms it."
            : ticketPhase === "collected"
              ? "Collected — thank you. This order’s QR is no longer valid."
              : live
                ? o.status === "Ready"
                  ? showQr
                    ? "Ready now — show your QR to collect"
                    : "Ready now — tell them your order number"
                  : `Order will be ready in ${waitLabel}`
                : `Status: ${o.status}`
        }
      />
      <div className="mx-auto max-w-5xl space-y-6 px-4 py-10 sm:px-6 print:max-w-none print:space-y-0 print:px-0 print:py-0">
        {live && (
          <div className="flex flex-wrap items-center gap-3 rounded-3xl bg-cocoa p-5 text-cream print:hidden">
            <Timer className="size-8 text-secondary" />
            <div className="flex-1">
              <p className="text-sm text-cream/70">
                {awaitingPayment ? "Payment" : o.status === "Ready" ? "Status" : "Order will be ready in"}
              </p>
              <p className="font-display text-4xl tabular-nums" aria-live="polite">
                {awaitingPayment ? "Waiting" : waitLabel}
              </p>
            </div>
            {o.status !== "Ready" ? (
              <p className="text-sm text-cream/70">
                {perOrder} min per order · updates as the queue moves
              </p>
            ) : null}
          </div>
        )}
        <div className="print:hidden">
          <OrderTracker order={o} />
        </div>
        <ul className="grid gap-2 rounded-3xl bg-card p-5 shadow-warm sm:grid-cols-2 print:hidden">
          {o.lines.map((l) => (
            <li key={l.lineId || l.key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
              <span className="min-w-0">
                {l.qty}× {l.name}
                {l.size ? ` (${l.size})` : ""}
              </span>
              <span className="font-semibold capitalize">
                {l.lineStatus === "ready"
                  ? showQr
                    ? "Ready — show QR"
                    : "Ready"
                  : l.lineStatus === "collected"
                    ? "Handed over"
                    : l.lineStatus}
              </span>
            </li>
          ))}
        </ul>
        <div className="grid gap-6 md:grid-cols-2 print:block">
          <div className="ticket rounded-3xl bg-secondary p-6 text-center text-cocoa shadow-warm print:hidden">
            {ticketPhase === "show_qr" ? (
              <>
                <p className="text-sm font-bold uppercase tracking-widest text-primary-deep">
                  Show this to collect
                </p>
                <div className="mx-auto mt-4 w-full max-w-[240px] rounded-2xl bg-card p-4">
                  <QRCodeSVG
                    id="order-qr"
                    value={qrValue}
                    size={210}
                    className="h-auto w-full"
                    fgColor="#2A1412"
                    bgColor="transparent"
                    level="M"
                  />
                </div>
                <p className="mt-3 font-display text-3xl">#{o.number}</p>
                <p className="text-sm">
                  {leftover.length
                    ? leftover.some((l) => l.lineStatus === "ready")
                      ? "Show this for items that are ready. Come back for the rest."
                      : "Kitchen is still on it — QR works as soon as something is ready."
                    : "All items handed over ✓"}
                </p>
                <div className="mt-4 flex justify-center gap-2">
                  <Button size="sm" onClick={() => downloadQR(o.number)}>
                    <Download /> Download
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => share(o)}>
                    <Share2 /> Share
                  </Button>
                </div>
              </>
            ) : ticketPhase === "awaiting_payment" ? (
              <div className="py-8">
                <p className="font-display text-5xl">#{o.number}</p>
                <p className="mt-3 text-lg font-semibold">{paymentCaption(o)}</p>
                <p className="text-sm">Pay to send this order to the kitchen.</p>
                <Button
                  className="mt-4"
                  disabled={paying}
                  onClick={() => void retryPayment(o, setPaying)}
                >
                  {paying ? "Opening payment…" : `Pay ${inr(o.total)}`}
                </Button>
              </div>
            ) : ticketPhase === "collected" ? (
              <div className="py-10">
                <p className="font-display text-5xl">#{o.number}</p>
                <p className="mt-3 text-lg font-semibold">Collected — enjoy your order</p>
                <p className="text-sm">
                  The collection QR for this order is no longer valid. Start a new order anytime from
                  the menu.
                </p>
              </div>
            ) : ticketPhase === "awaiting_ready" ? (
              <div className="py-10">
                <p className="font-display text-5xl">#{o.number}</p>
                <p className="mt-3 text-lg font-semibold">Your pickup QR is on its way.</p>
                <p className="text-sm">
                  It appears here when the kitchen marks this order ready.
                </p>
              </div>
            ) : ticketPhase === "rejected" ? (
              <div className="py-10">
                <p className="font-display text-5xl">#{o.number}</p>
                <p className="mt-3 text-lg font-semibold">This order was not accepted.</p>
                <p className="text-sm">{o.rejectReason || "Please place a new order from the menu."}</p>
              </div>
            ) : (
              <div className="py-10">
                <p className="font-display text-5xl">#{o.number}</p>
                <p className="mt-3 text-lg font-semibold">Tell the kitchen your order number.</p>
                <p className="text-sm">They will hand this order over when it is ready.</p>
              </div>
            )}
          </div>
          <div
            className="rounded-3xl bg-card p-6 shadow-warm print:mx-auto print:w-full print:max-w-[170mm] print:rounded-none print:bg-white print:p-0 print:shadow-none"
            id="bill"
          >
            <div className="border-b border-cocoa/15 pb-3 text-center">
              <p className="font-display text-2xl">Grizzly Pizzeria</p>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                100% vegetarian · Madhapur
              </p>
            </div>
            <div className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-6 gap-y-1">
              <h2 className="font-display text-3xl leading-none">#{o.number}</h2>
              <p className="pt-1 text-right text-sm text-muted-foreground">
                {formatWhen(o.createdAt)}
              </p>
              <p className="text-sm text-muted-foreground">{outlet?.short ?? outlet?.name}</p>
              <p className="text-right text-sm font-semibold">{paymentCaption(o)}</p>
            </div>
            <p className="mt-2 text-sm">
              {o.customerName}
              {o.phone ? ` · ${o.phone}` : ""}
            </p>
            <div className="my-4">
              <BillLines lines={o.lines} />
            </div>
            <div className="ml-auto w-full max-w-xs border-t border-cocoa/15 pt-3">
              <Row k="Subtotal" v={inr(o.subtotal)} />
              {o.discount - (o.couponDiscount ?? 0) > 0 && (
                <Row k="Reward discount" v={`- ${inr(o.discount - (o.couponDiscount ?? 0))}`} />
              )}
              {(o.couponDiscount ?? 0) > 0 && (
                <Row k={`Coupon ${o.couponCode ?? ""}`} v={`- ${inr(o.couponDiscount ?? 0)}`} />
              )}
              <Row k={`GST (${db.settings.taxPercent}%)`} v={inr(o.tax)} />
              <Row k="Total" v={inr(o.total)} bold />
              {o.pointsUsed > 0 && <Row k="Points used" v={`${o.pointsUsed}`} />}
              <Row
                k={o.status === "Collected" ? "Points earned" : "Points on pickup"}
                v={`+${o.pointsEarned}`}
              />
            </div>
            <div className="mt-4 flex flex-wrap gap-2 print:hidden">
              <Button size="sm" variant="outline" onClick={() => window.print()}>
                <Download /> Download PDF
              </Button>
              <Button
                size="sm"
                variant="success"
                onClick={() => {
                  const text = `Grizzly Pizzeria order #${o.number}. Total ${inr(o.total)}.`;
                  window.open(
                    `https://wa.me/?text=${encodeURIComponent(text)}`,
                    "_blank",
                    "noopener,noreferrer",
                  );
                }}
              >
                <MessageCircle /> Share on WhatsApp
              </Button>
            </div>
          </div>
        </div>
        <div className="rounded-3xl bg-card p-6 shadow-warm print:hidden">
          <div className="flex items-center gap-2">
            <h2 className="text-2xl font-bold">Order updates</h2>
          </div>
          <div className="mt-4 space-y-2 rounded-2xl bg-muted p-4">
            {o.history.map((h, i) => (
              <div
                key={i}
                className="max-w-[85%] rounded-2xl rounded-tl-sm bg-card px-4 py-2 text-sm shadow-warm"
              >
                {MSG[h.status](o)}
                <span className="mt-1 block text-right text-[10px] text-muted-foreground">
                  {formatWhen(h.at, false)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </ShopLayout>
  );
}

function RecoverOrder({ id }: { id: string }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await identifyCustomer({ name: name.trim(), phone });
      await getCustomerOrder(id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not open this order.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3 rounded-3xl bg-card p-5 shadow-warm">
      <label className="block text-sm font-semibold">
        Name
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="name"
          className="mt-1 h-12 w-full rounded-2xl border border-cocoa/15 bg-background px-4"
          required
          minLength={2}
        />
      </label>
      <label className="block text-sm font-semibold">
        Phone
        <input
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          inputMode="numeric"
          autoComplete="tel"
          className="mt-1 h-12 w-full rounded-2xl border border-cocoa/15 bg-background px-4"
          required
          minLength={10}
        />
      </label>
      <Button type="submit" className="w-full" disabled={busy}>
        {busy ? "Opening order…" : "Show my order"}
      </Button>
    </form>
  );
}

function downloadQR(n: number) {
  const svg = document.getElementById("order-qr");
  if (!svg) return;
  const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `grizzly-order-${n}.svg`;
  a.click();
}
async function share(o: Order) {
  const text = `My Grizzly Pizzeria order #${o.number}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: text, url: location.href });
    } catch {
      /* cancelled */
    }
  } else {
    await navigator.clipboard.writeText(location.href);
    toast.success("Link copied");
  }
}
