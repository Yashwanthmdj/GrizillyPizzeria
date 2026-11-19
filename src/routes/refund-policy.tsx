import { createFileRoute } from "@tanstack/react-router";
import { LegalLayout } from "@/components/shop/LegalLayout";
import { seo } from "@/components/shop/ShopLayout";
import { useDB } from "@/services/store";

export const Route = createFileRoute("/refund-policy")({
  head: () =>
    seo(
      "Refunds · Grizzly Pizzeria",
      "When Grizzly Pizzeria refunds an online payment, and when a counter order is not charged.",
      "/refund-policy",
    ),
  component: RefundPage,
});

function RefundPage() {
  const text = useDB().settings.refundText;
  return (
    <LegalLayout title="Refunds">
      <p>{text}</p>
      <h2>Online payments</h2>
      <p>
        If Razorpay does not confirm the payment, the order is not sent to the kitchen and you are
        not charged a completed payment. If the kitchen rejects an order that was already paid
        online, or cannot fulfil it, the amount is refunded to the same method. Banks usually show
        that refund in 3–5 working days. We do not refund to a different account.
      </p>
      <h2>Counter payments</h2>
      <p>
        Pay-at-counter orders are not taken until you collect the food. If the order is rejected
        before you pay, there is nothing to refund.
      </p>
      <h2>After you collect</h2>
      <p>
        Once the food has been handed over, we do not refund it because of a change of mind. If the
        order you received is wrong or not fit to eat, call or WhatsApp 7981104597 the same day and
        we will replace it or refund the affected items.
      </p>
    </LegalLayout>
  );
}
