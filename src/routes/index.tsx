import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Gift, MapPin, QrCode, ShoppingBag, Smile } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { BearMark, Reveal } from "@/components/brand";
import { AnnouncementRail, AnnouncementStrip } from "@/components/shop/AnnouncementRail";
import { BirthdayOffer } from "@/components/shop/BirthdayDecor";
import { WelcomeCrisp } from "@/components/shop/WelcomeCrisp";
import { ShopLayout, seo } from "@/components/shop/ShopLayout";
import { MenuCard } from "@/components/shop/MenuCard";
import { OutletCard } from "@/components/shop/OutletCard";
import { useDB, useSession, useStoreReady } from "@/services/store";
import { selectOutlet } from "@/services/api";

export const Route = createFileRoute("/")({
  head: () =>
    seo(
      "Grizzly Pizzeria · 100% vegetarian pizza, Madhapur",
      "A 100% pure vegetarian kitchen. Hand-stretched pizza for pickup from two Madhapur dens — no meat, no egg, no compromise.",
    ),
  component: Home,
});

const POINTS = [
  "Birthday duo · 2 pizzas + fries · Rs 549",
  "100% pure vegetarian",
  "Hand-stretched daily",
  "Wood-fired flavour",
  "Skip the queue",
  "Earn points every bite",
  "Fresh dough, made to order",
];

function ReadyNotice({
  orders,
}: {
  orders: { id: string; number: number; payment: string }[];
}) {
  const storeReady = useStoreReady();
  const seen = useRef(new Set<string>());
  const primed = useRef(false);

  useEffect(() => {
    if (!storeReady) return;
    if (!primed.current) {
      primed.current = true;
      for (const order of orders) seen.current.add(order.id);
      return;
    }
    for (const order of orders) {
      if (seen.current.has(order.id)) continue;
      seen.current.add(order.id);
      toast.success(`Your order #${order.number} is ready`);
    }
  }, [orders, storeReady]);

  if (!orders.length) return null;

  return (
    <div className="bg-secondary px-4 py-4 text-cocoa sm:px-6" role="status" aria-live="polite">
      <div className="mx-auto flex max-w-7xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-2xl font-bold sm:text-3xl">Your order is ready</p>
          <p className="text-sm text-cocoa/80">
            {orders.length === 1
              ? `Order #${orders[0]?.number} is ready for pickup.`
              : `${orders.length} orders are ready for pickup.`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {orders.map((order) => (
            <Button key={order.id} asChild>
              <Link to="/order/$id" params={{ id: order.id }}>
                {order.payment === "online" ? `Show QR · #${order.number}` : `View #${order.number}`}
              </Link>
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}

function Home() {
  const db = useDB();
  const s = useSession();
  const nav = useNavigate();
  const reduce = useReducedMotion();
  const favourites = db.menu.filter((m) => m.veg && m.badge === "Bestseller");
  const readyOrders = s.phone
    ? db.orders.filter((o) => o.phone === s.phone && o.status === "Ready")
    : [];

  return (
    <ShopLayout>
      <WelcomeCrisp />
      <AnnouncementStrip />
      <AnnouncementRail />
      <ReadyNotice orders={readyOrders} />
      <section className="relative flex items-center overflow-x-clip bg-hero grain text-primary-foreground md:min-h-[calc(100svh-8.25rem)]">
        <BirthdayOffer
          actions={
            <>
              <Button
                variant="hero"
                size="lg"
                className="h-12 min-w-0 flex-1 px-3 lg:flex-none lg:min-w-44 lg:px-6"
                onClick={() => nav({ to: s.outletId ? "/menu" : "/outlets" })}
              >
                Order now <ArrowRight />
              </Button>
              <Button
                variant="heroOutline"
                size="lg"
                className="h-12 min-w-0 flex-1 px-3 lg:flex-none lg:min-w-44 lg:px-6"
                asChild
              >
                <Link to="/outlets">
                  <MapPin />{" "}
                  {s.outletId
                    ? db.outlets.find((o) => o.id === s.outletId)?.short
                    : "Choose outlet"}
                </Link>
              </Button>
            </>
          }
        />
      </section>

      <div
        className="relative w-full max-w-full overflow-hidden border-y-4 border-primary-deep bg-secondary py-3 text-primary-deep [contain:inline-size]"
        aria-hidden
      >
        <div className="marquee flex w-max max-w-none gap-10 whitespace-nowrap font-display text-xl font-semibold will-change-transform">
          {[...POINTS, ...POINTS].map((p, i) => (
            <span key={i} className="flex items-center gap-10">
              {p} <span className="text-primary">✦</span>
            </span>
          ))}
        </div>
      </div>

      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6">
        <Reveal className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
          <div className="min-w-0">
            <p className="text-sm font-bold uppercase tracking-widest text-primary">
              Crowd favourites
            </p>
            <h2 className="text-3xl font-bold sm:text-5xl">The bear's best</h2>
          </div>
          <Link
            to="/menu"
            className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-primary hover:underline sm:text-base"
          >
            Full menu <ArrowRight className="size-4" />
          </Link>
        </Reveal>
        <div className="no-scrollbar -mx-4 mt-8 flex snap-x snap-mandatory gap-4 overflow-x-auto overflow-y-clip px-4 pb-6 pt-1 sm:gap-5 sm:px-6">
          {favourites.map((m, i) => (
            <div
              key={m.id}
              className="w-[min(16.5rem,calc(100vw-3.5rem))] shrink-0 snap-start overflow-hidden sm:w-72"
            >
              <MenuCard item={m} outletId={s.outletId} index={i} />
            </div>
          ))}
        </div>
      </section>

      <section className="border-b bg-card">
        <div className="mx-auto max-w-5xl px-4 py-14 text-center sm:px-6 sm:py-20">
          <Reveal>
            <p className="text-xs font-bold uppercase tracking-[0.28em] text-primary">
              From our kitchen
            </p>
            <h2 className="mt-3 text-3xl font-bold sm:text-5xl">A purely vegetarian table.</h2>
            <p className="mx-auto mt-4 max-w-xl text-base text-muted-foreground sm:text-lg">
              Every pizza, sandwich, bread and dip is made in a 100% vegetarian kitchen — the way
              this den was always meant to be.
            </p>
            <ul className="mx-auto mt-10 grid max-w-3xl gap-4 text-left sm:grid-cols-3">
              {[
                { t: "No meat", d: "Not on the board. Not in the fryer. Not a maybe." },
                { t: "No egg", d: "Dough, sauces and breads are made without egg." },
                { t: "No compromise", d: "The full kitchen is vegetarian, every hour we are open." },
              ].map((x, i) => (
                <motion.li
                  key={x.t}
                  className="rounded-3xl border border-border bg-background px-5 py-6 shadow-warm"
                  animate={reduce ? { y: 0 } : { y: [0, -8, 0] }}
                  transition={
                    reduce
                      ? { duration: 0.2 }
                      : {
                          duration: 4.2 + i * 0.45,
                          repeat: Infinity,
                          ease: "easeInOut",
                          delay: 0.2 + i * 0.35,
                        }
                  }
                >
                  <p className="font-display text-lg text-primary">{x.t}</p>
                  <p className="mt-2 text-sm text-muted-foreground">{x.d}</p>
                </motion.li>
              ))}
            </ul>
          </Reveal>
        </div>
      </section>

      <section className="bg-muted py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Reveal>
            <h2 className="text-center text-3xl font-bold sm:text-5xl">How it works</h2>
          </Reveal>
          <ol className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { icon: MapPin, t: "Choose outlet", d: "Pick the den nearest you." },
              { icon: ShoppingBag, t: "Order", d: "Build your box and pay online." },
              {
                icon: QrCode,
                t: "Collect",
                d: "When the kitchen marks it ready, show your QR and collect.",
              },
              { icon: Smile, t: "Enjoy", d: "Eat. Earn points. Repeat." },
            ].map((x, i) => (
              <Reveal key={x.t} delay={i * 0.1}>
                <li className="relative h-full rounded-3xl bg-card p-6 shadow-warm">
                  <span className="absolute right-5 top-4 font-display text-5xl text-muted">
                    {i + 1}
                  </span>
                  <motion.span
                    whileHover={{ rotate: -10, scale: 1.1 }}
                    className="grid size-14 place-items-center rounded-2xl bg-primary text-primary-foreground"
                  >
                    <x.icon className="size-6" />
                  </motion.span>
                  <h3 className="mt-4 text-xl font-bold">{x.t}</h3>
                  <p className="mt-1 text-muted-foreground">{x.d}</p>
                </li>
              </Reveal>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6">
        <Reveal>
          <div className="relative overflow-hidden rounded-[2rem] bg-cocoa p-8 text-cream shadow-lift sm:p-12">
            <BearMark className="absolute -bottom-6 right-4 h-48 w-auto opacity-25 sm:h-64" />
            <Gift className="size-10 text-secondary" />
            <h2 className="mt-4 max-w-lg text-3xl font-bold sm:text-5xl">
              Every bite earns points.
            </h2>
            <p className="mt-3 max-w-md text-cream/75">
              {db.loyalty.pointsPerHundred} points per Rs 100. Hit {db.loyalty.steps.at(-1)?.points}{" "}
              and the next {db.loyalty.steps.at(-1)?.label.toLowerCase()} is on us.
            </p>
            <Button variant="hero" className="mt-6" asChild>
              <Link to="/rewards">See my rewards</Link>
            </Button>
          </div>
        </Reveal>
      </section>

      <section className="mx-auto max-w-7xl px-4 pb-20 sm:px-6">
        <Reveal>
          <h2 className="text-3xl font-bold sm:text-5xl">Find a den</h2>
        </Reveal>
        <div className="mt-8 grid gap-5 md:grid-cols-2">
          {db.outlets.map((o, i) => (
            <Reveal key={o.id} delay={i * 0.1}>
              <OutletCard
                outlet={o}
                orders={db.orders}
                selected={s.outletId === o.id}
                onSelect={() => {
                  selectOutlet(o.id);
                  nav({ to: "/menu" });
                }}
              />
            </Reveal>
          ))}
        </div>
      </section>
    </ShopLayout>
  );
}
