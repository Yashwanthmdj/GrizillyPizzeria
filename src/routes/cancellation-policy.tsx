import { createFileRoute } from "@tanstack/react-router";
import { LegalLayout } from "@/components/shop/LegalLayout";
import { seo } from "@/components/shop/ShopLayout";
import { useDB } from "@/services/store";

export const Route = createFileRoute("/cancellation-policy")({
  head: () =>
    seo(
      "Cancellations · Grizzly Pizzeria",
      "How to cancel a Grizzly Pizzeria pickup order before the kitchen starts it.",
      "/cancellation-policy",
    ),
  component: CancelPage,
});

function CancelPage() {
  const text = useDB().settings.cancellationText;
  return (
    <LegalLayout title="Cancellations">
      <p>{text}</p>
      <h2>Before the kitchen accepts</h2>
      <p>
        Call or WhatsApp 7981104597 with your order number. If the kitchen has not accepted the
        order yet, we will cancel it. An online payment already captured is refunded as described on
        the refund page.
      </p>
      <h2>After the kitchen accepts</h2>
      <p>
        Food that is already in the oven cannot be cancelled. If you do not collect a ready order,
        we may still have to treat it as sold. The outlet can reject an order it cannot make, and
        that follows the refund page.
      </p>
    </LegalLayout>
  );
}
