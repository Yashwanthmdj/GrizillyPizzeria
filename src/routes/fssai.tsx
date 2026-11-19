import { createFileRoute } from "@tanstack/react-router";
import { LegalLayout } from "@/components/shop/LegalLayout";
import { seo } from "@/components/shop/ShopLayout";

const REG_NO = "23626360000196";

export const Route = createFileRoute("/fssai")({
  head: () =>
    seo(
      "FSSAI · Grizzly Pizzeria",
      "FSSAI registration 23626360000196 for Grizzly Pizzeria, Madhapur.",
      "/fssai",
    ),
  component: () => (
    <LegalLayout title="FSSAI">
      <p>
        Grizzly Pizzeria holds an FSSAI registration under the Food Safety and Standards Act, 2006.
      </p>
      <dl className="grid gap-3 sm:grid-cols-[11rem_1fr]">
        <dt className="font-semibold">Registration number</dt>
        <dd>{REG_NO}</dd>
        <dt className="font-semibold">Business</dt>
        <dd>Grizzly Pizzeria</dd>
        <dt className="font-semibold">Kind of business</dt>
        <dd>Hawker (itinerant / mobile food vendor)</dd>
        <dt className="font-semibold">Registered premises</dt>
        <dd>
          Plot 1211, Ayyappa Society Main Road, near Tulsi Tiffin Centre, Ayyappa Society, Mega
          Hills, Madhapur, Hyderabad, Telangana 500081
        </dd>
        <dt className="font-semibold">Issued on</dt>
        <dd>9 October 2026</dd>
        <dt className="font-semibold">Fee paid up to</dt>
        <dd>8 October 2028</dd>
        <dt className="font-semibold">Issuing authority</dt>
        <dd>Greater Hyderabad Municipal Corporation</dd>
        <dt className="font-semibold">Food categories</dt>
        <dd>Ready-to-eat savouries, prepared foods, and beverages excluding dairy products.</dd>
      </dl>
      <p>
        <a
          href="/legal/fssai-registration.pdf"
          className="font-semibold text-primary underline"
          target="_blank"
          rel="noreferrer"
        >
          View the registration certificate (PDF)
        </a>
      </p>
      <p className="text-muted-foreground">
        This registration is for carrying on the food business named on the certificate. It is not a
        claim of ownership of the premises.
      </p>
    </LegalLayout>
  ),
});
