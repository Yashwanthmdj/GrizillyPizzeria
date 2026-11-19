import { createFileRoute } from "@tanstack/react-router";
import { LegalLayout } from "@/components/shop/LegalLayout";
import { seo } from "@/components/shop/ShopLayout";

export const Route = createFileRoute("/privacy")({
  head: () =>
    seo(
      "Privacy · Grizzly Pizzeria",
      "What Grizzly Pizzeria keeps about your account, orders and payments.",
      "/privacy",
    ),
  component: () => (
    <LegalLayout title="Privacy">
      <p>
        Grizzly Pizzeria, Madhapur, collects only what we need to take a pickup order and run your
        account. We do not sell your data.
      </p>
      <h2>What we keep</h2>
      <p>
        When you register we store your name, username, email, phone number and a one-way hash of
        your password. We never store the password itself. An order stores the outlet, the items,
        the bill, and whether you pay online or at the counter. Messages you send from the contact
        form are kept so we can reply. Loyalty points are tied to your phone number.
      </p>
      <p>
        The cart stays on your device until you place the order. A signed-in session is an encrypted
        cookie. Signing out, or changing your password, ends that session.
      </p>
      <h2>Payments</h2>
      <p>
        Online payments are handled by Razorpay. We receive the payment status and Razorpay’s
        payment reference. We do not see or store your card, UPI PIN or net-banking password. Counter
        orders are paid at the outlet when you collect.
      </p>
      <h2>WhatsApp</h2>
      <p>
        Order messages and marketing notes are sent on WhatsApp only when that service is switched
        on, and marketing notes only if you opt in on your account. You can turn marketing off there
        at any time. We do not use your phone to sign you up with anyone else.
      </p>
      <h2>How long, and who can see it</h2>
      <p>
        Kitchen staff at the outlet you chose can see the ticket they need to cook and hand over.
        The owner can see orders, customers and messages to run the shop. We keep orders so you, the
        kitchen and the owner can look them up later. Ask us if you want a copy of your account
        details, a correction, or the account closed. Closing an account does not delete an order
        that was already placed.
      </p>
      <h2>Ask us</h2>
      <p>
        Email thegrizzlypizzeria@gmail.com or WhatsApp 7981104597. Say the phone number on the
        account so we can find it.
      </p>
    </LegalLayout>
  ),
});
