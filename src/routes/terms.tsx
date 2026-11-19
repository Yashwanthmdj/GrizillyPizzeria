import { createFileRoute, Link } from "@tanstack/react-router";
import { LegalLayout } from "@/components/shop/LegalLayout";
import { seo } from "@/components/shop/ShopLayout";

export const Route = createFileRoute("/terms")({
  head: () =>
    seo(
      "Terms · Grizzly Pizzeria",
      "Pickup orders, bills and accounts at Grizzly Pizzeria, Madhapur.",
      "/terms",
    ),
  component: () => (
    <LegalLayout title="Terms">
      <p>
        These terms cover orders placed on this website with Grizzly Pizzeria, Madhapur. Placing an
        order means you accept them.
      </p>
      <h2>Pickup</h2>
      <p>
        Orders are for pickup at the outlet you choose. We do not deliver from this website. The
        wait shown is an estimate from the queue and the minutes set for that outlet. It is not a
        guaranteed clock time. Items can be handed over as they are ready.
      </p>
      <h2>The bill</h2>
      <p>
        Prices are in rupees. GST is 5% of the food total after any reward or coupon. We do not add
        a packaging charge. The total on the bill is the amount to pay. Menu prices, coupons, the
        minimum order and loyalty rules can be changed by the shop, and the change applies to the
        next order.
      </p>
      <h2>Your account</h2>
      <p>
        A phone number, email and username can be registered once. You are responsible for keeping
        the password private. Online orders are sent to the kitchen only after Razorpay confirms the
        payment. Counter orders are paid when you collect, by telling the counter your order number.
      </p>
      <h2>Food and the kitchen</h2>
      <p>
        The kitchen is vegetarian. If an item is marked unavailable at your outlet, it cannot be
        ordered there. If the kitchen cannot make an accepted order, we follow the{" "}
        <Link to="/refund-policy" className="font-semibold text-primary underline">
          refund
        </Link>{" "}
        and{" "}
        <Link to="/cancellation-policy" className="font-semibold text-primary underline">
          cancellation
        </Link>{" "}
        pages.
      </p>
      <p>
        Food safety registration is published on the{" "}
        <Link to="/fssai" className="font-semibold text-primary underline">
          FSSAI
        </Link>{" "}
        page.
      </p>
    </LegalLayout>
  ),
});
