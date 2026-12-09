import { motion, useReducedMotion } from "framer-motion";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

const EASE = [0.22, 1, 0.36, 1] as const;

const BAND = [
  { emoji: "🎈", style: { right: "7%", top: "16%" }, duration: 6.4 },
  { emoji: "🎉", style: { right: "18%", bottom: "18%" }, duration: 7 },
  { emoji: "🎂", style: { right: "4%", bottom: "14%" }, duration: 6.8 },
];

const CREAM = "#FBF3EA";
const BEIGE = "#EEC6A2";
const GOLD = "#E8B15C";

const CONFETTI = [
  { left: "3%", top: "46%", color: CREAM, w: 12, h: 7, rot: -18, delay: 0.1 },
  { left: "91%", top: "34%", color: GOLD, w: 8, h: 15, rot: 24, delay: 0.4 },
  { left: "84%", top: "72%", color: BEIGE, w: 13, h: 6, rot: 16, delay: 0.2 },
  { left: "96%", top: "58%", color: CREAM, w: 7, h: 14, rot: -28, delay: 0.55 },
  { left: "73%", top: "22%", color: GOLD, w: 11, h: 6, rot: 12, delay: 0.3 },
  { left: "62%", top: "78%", color: BEIGE, w: 6, h: 13, rot: -8, delay: 0.7 },
  { left: "18%", top: "86%", color: CREAM, w: 10, h: 5, rot: 32, delay: 0.15 },
  { left: "6%", top: "78%", color: GOLD, w: 5, h: 12, rot: 40, delay: 0.85 },
] as const;

/** Shot out to the right of the price, clear of the digits, the headline, and the offer pill. */
const BLAST = [
  { x: 214, y: -18, rot: -22, w: 16, h: 7, color: CREAM },
  { x: 248, y: 8, rot: 18, w: 8, h: 16, color: GOLD },
  { x: 196, y: 22, rot: 36, w: 14, h: 6, color: BEIGE },
  { x: 286, y: -8, rot: -12, w: 7, h: 15, color: CREAM },
  { x: 232, y: -36, rot: 24, w: 12, h: 6, color: GOLD },
  { x: 310, y: 16, rot: -28, w: 15, h: 7, color: BEIGE },
  { x: 268, y: 34, rot: 14, w: 8, h: 14, color: "#FFFFFF" },
  { x: 188, y: -6, rot: 42, w: 9, h: 9, color: GOLD },
  { x: 336, y: -22, rot: -16, w: 13, h: 6, color: CREAM },
  { x: 220, y: 40, rot: 8, w: 6, h: 13, color: BEIGE },
] as const;

/** Birthday bits that stay inside a red page band, clear of prices and buttons. */
export function BirthdayBand() {
  const reduce = useReducedMotion();
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden print:hidden">
      {BAND.map((bit, i) =>
        reduce ? (
          <span key={i} className="absolute text-xl opacity-80 sm:text-2xl" style={bit.style}>
            {bit.emoji}
          </span>
        ) : (
          <motion.span
            key={i}
            className="absolute text-xl opacity-90 drop-shadow-sm sm:text-2xl"
            style={bit.style}
            animate={{ y: [0, -10, 0], rotate: [0, 8, -6, 0] }}
            transition={{
              duration: bit.duration,
              delay: i * 0.2,
              repeat: Infinity,
              ease: "easeInOut",
            }}
          >
            {bit.emoji}
          </motion.span>
        ),
      )}
    </div>
  );
}

function ConfettiField({ reduce }: { reduce: boolean | null }) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {CONFETTI.map((bit, i) => (
        <motion.span
          key={`${bit.left}-${bit.top}`}
          className="absolute rounded-[2px]"
          style={{
            left: bit.left,
            top: bit.top,
            width: bit.w,
            height: bit.h,
            background: bit.color,
          }}
          initial={reduce ? false : { opacity: 0, y: -12, rotate: 0 }}
          animate={
            reduce
              ? { opacity: 0.8, y: 0, rotate: bit.rot }
              : { opacity: [0, 1, 1, 0.85], y: [-16, 0, 10, 0], rotate: [0, bit.rot, bit.rot + 12, bit.rot] }
          }
          transition={
            reduce
              ? { duration: 0.01 }
              : { duration: 3.8, delay: bit.delay, repeat: Infinity, ease: "easeInOut" }
          }
        />
      ))}
    </div>
  );
}

function Spark({
  className,
  reduce,
  delay,
}: {
  className?: string;
  reduce: boolean | null;
  delay: number;
}) {
  return (
    <motion.svg
      viewBox="0 0 24 24"
      aria-hidden
      className={cn("absolute w-4 text-secondary drop-shadow-sm lg:w-5", className)}
      initial={reduce ? false : { scale: 0.4, opacity: 0 }}
      animate={reduce ? { scale: 1, opacity: 0.9 } : { scale: [0.85, 1.15, 0.85], opacity: [0.7, 1, 0.7], rotate: [0, 20, 0] }}
      transition={reduce ? { duration: 0.01 } : { duration: 2.4, delay, repeat: Infinity, ease: "easeInOut" }}
    >
      <path
        fill="currentColor"
        d="M12 1.2 L13.7 9.2 L21.8 12 L13.7 14.8 L12 22.8 L10.3 14.8 L2.2 12 L10.3 9.2 Z"
      />
    </motion.svg>
  );
}

function Balloon({
  className,
  color,
  reduce,
  delay,
}: {
  className?: string;
  color: string;
  reduce: boolean | null;
  delay: number;
}) {
  return (
    <motion.svg
      viewBox="0 0 40 68"
      aria-hidden
      className={cn("absolute w-8 drop-shadow-md sm:w-10", className)}
      animate={reduce ? { y: 0 } : { y: [0, -16, 0], rotate: [-4, 5, -4] }}
      transition={
        reduce ? { duration: 0.01 } : { duration: 4.2, delay, repeat: Infinity, ease: "easeInOut" }
      }
    >
      <ellipse cx="20" cy="18" rx="13" ry="16" fill={color} />
      <path d="M20 34 L17 41 H23 Z" fill={color} />
      <path d="M20 41 C16 50 26 56 20 66" stroke={CREAM} strokeWidth="1.2" fill="none" />
    </motion.svg>
  );
}

function DuoPrice({ reduce }: { reduce: boolean | null }) {
  const [value, setValue] = useState(reduce ? 549 : 0);
  useEffect(() => {
    if (reduce) return;
    let frame = 0;
    const start = performance.now();
    const run = (now: number) => {
      const t = Math.min(1, (now - start) / 1100);
      const eased = 1 - (1 - t) ** 3;
      setValue(Math.round(549 * eased));
      if (t < 1) frame = requestAnimationFrame(run);
    };
    frame = requestAnimationFrame(run);
    return () => cancelAnimationFrame(frame);
  }, [reduce]);

  return (
    <div className="relative inline-block">
      <div className="pointer-events-none absolute left-1/2 top-1/2 -z-10 size-0" aria-hidden>
        {BLAST.map((bit, i) => (
          <motion.span
            key={`${bit.x}-${bit.y}`}
            className="absolute block rounded-[2px]"
            style={{
              width: bit.w,
              height: bit.h,
              background: bit.color,
              marginLeft: -bit.w / 2,
              marginTop: -bit.h / 2,
            }}
            initial={
              reduce
                ? { x: bit.x, y: bit.y, rotate: bit.rot, opacity: 0.9 }
                : { x: 40, y: 0, rotate: 0, opacity: 0, scale: 0.2 }
            }
            animate={
              reduce
                ? { x: bit.x, y: bit.y, rotate: bit.rot, opacity: 0.9, scale: 1 }
                : { x: bit.x, y: [bit.y, bit.y - 7, bit.y], rotate: bit.rot, opacity: 0.95, scale: 1 }
            }
            transition={
              reduce
                ? { duration: 0.01 }
                : {
                    x: { duration: 0.7, delay: 0.35 + i * 0.03, ease: EASE },
                    opacity: { duration: 0.35, delay: 0.35 + i * 0.03 },
                    scale: { duration: 0.7, delay: 0.35 + i * 0.03, ease: EASE },
                    rotate: { duration: 0.7, delay: 0.35 + i * 0.03 },
                    y: { duration: 2.6, delay: 1.05 + i * 0.05, repeat: Infinity, ease: "easeInOut" },
                  }
            }
          />
        ))}
      </div>
      <p className="birthday-price origin-center font-display text-[clamp(5.4rem,20vw,9.25rem)] font-bold leading-[0.78] tracking-tight text-secondary tabular-nums lg:origin-left">
        <span className="mr-1 align-top text-[0.38em] font-semibold">₹</span>
        {value}
      </p>
    </div>
  );
}

const OFFER_PARTS = ["2 pizzas", "+", "Cheese Peri Peri Fries"] as const;

function OfferLine({ reduce }: { reduce: boolean | null }) {
  return (
    <p className="mx-auto mt-4 inline-flex max-w-full flex-nowrap items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-primary-deep/35 px-3 py-2 text-[clamp(0.78rem,3.35vw,1.2rem)] font-bold uppercase tracking-[0.03em] text-secondary ring-1 ring-secondary/45 lg:mx-0 lg:justify-start lg:px-4">
      {OFFER_PARTS.map((part, i) => (
        <motion.span
          key={part}
          className={part === "+" ? "text-primary-foreground/80" : undefined}
          initial={reduce ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: reduce ? 0 : 0.4 + i * 0.14, duration: 0.45, ease: EASE }}
        >
          {part}
        </motion.span>
      ))}
    </p>
  );
}

function Bear({ reduce, className }: { reduce: boolean | null; className?: string }) {
  return (
    <motion.div
      className={cn("relative", className)}
      animate={reduce ? { y: 0, rotate: 0 } : { y: [0, -8, 0], rotate: [-2, 2, -2] }}
      transition={
        reduce ? { duration: 0.01 } : { duration: 3.2, repeat: Infinity, ease: "easeInOut" }
      }
    >
      <img
        src="/brand/hero/birthday-bear.png"
        alt=""
        width={699}
        height={986}
        className="h-full w-auto drop-shadow-[0_14px_16px_rgba(42,20,18,0.28)]"
      />
    </motion.div>
  );
}

function Dish({
  src,
  alt,
  label,
  reduce,
  delay,
  priority = false,
}: {
  src: string;
  alt: string;
  label: string;
  reduce: boolean | null;
  delay: number;
  priority?: boolean;
}) {
  return (
    <motion.figure
      className="w-[6.35rem] shrink-0 sm:w-[7.5rem] lg:w-[7.75rem] xl:w-[9rem]"
      initial={reduce ? false : { opacity: 0, y: 18, scale: 0.9 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ delay: reduce ? 0 : delay, duration: 0.5, ease: EASE }}
    >
      <div className={cn(!reduce && "birthday-drift")} style={{ animationDelay: `${delay}s` }}>
        <div className="aspect-square overflow-hidden rounded-full shadow-[0_16px_26px_rgba(42,20,18,0.38)] ring-4 ring-secondary/90">
          <img
            src={src}
            alt={alt}
            width={1536}
            height={1024}
            draggable={false}
            {...(priority ? { fetchPriority: "high" as const } : {})}
            className="size-full origin-center scale-[2.05] object-cover"
          />
        </div>
      </div>
      <figcaption className="mt-2 whitespace-nowrap text-center text-[9px] font-semibold uppercase tracking-[0.14em] text-secondary sm:text-[11px]">
        {label}
      </figcaption>
    </motion.figure>
  );
}

function FoodRow({ reduce }: { reduce: boolean | null }) {
  return (
    <div className="flex items-end justify-center gap-2.5 sm:gap-4 lg:gap-3">
      <Dish
        src="/brand/hero/margherita.webp"
        alt="Margherita pizza"
        label="Margherita"
        reduce={reduce}
        delay={0.2}
        priority
      />
      <Dish
        src="/brand/hero/devil.webp"
        alt="Devil pizza"
        label="Devil"
        reduce={reduce}
        delay={0.32}
      />
      <Dish
        src="/brand/hero/cheese-peri-peri.webp"
        alt="Cheese Peri Peri Fries"
        label="Cheese fries"
        reduce={reduce}
        delay={0.44}
      />
    </div>
  );
}

const DEEP = "#7E1519";
const COCOA = "#2A1412";

const RAIN = [
  { left: "4%", delay: 0, duration: 11, color: CREAM, w: 11, h: 6, rot: 160, drift: 18 },
  { left: "11%", delay: 2.2, duration: 13, color: GOLD, w: 7, h: 14, rot: -140, drift: -12 },
  { left: "18%", delay: 0.8, duration: 10, color: DEEP, w: 9, h: 9, rot: 200, drift: 10 },
  { left: "27%", delay: 3.4, duration: 12, color: CREAM, w: 6, h: 13, rot: -90, drift: 22 },
  { left: "36%", delay: 1.1, duration: 14, color: COCOA, w: 12, h: 5, rot: 120, drift: -16 },
  { left: "48%", delay: 4.1, duration: 11, color: GOLD, w: 8, h: 8, rot: 240, drift: 8 },
  { left: "57%", delay: 0.4, duration: 13, color: BEIGE, w: 5, h: 12, rot: -160, drift: 14 },
  { left: "66%", delay: 2.8, duration: 10.5, color: DEEP, w: 13, h: 6, rot: 80, drift: -20 },
  { left: "74%", delay: 1.6, duration: 12.5, color: GOLD, w: 7, h: 15, rot: -110, drift: 12 },
  { left: "83%", delay: 3.8, duration: 11, color: COCOA, w: 10, h: 6, rot: 190, drift: -8 },
  { left: "91%", delay: 0.6, duration: 13.5, color: CREAM, w: 6, h: 12, rot: -200, drift: 16 },
  { left: "96%", delay: 2.4, duration: 10, color: DEEP, w: 9, h: 9, rot: 150, drift: -14 },
] as const;

const TWINKLES = [
  { left: "7%", top: "18%", delay: 0.2 },
  { left: "22%", top: "72%", delay: 1.1 },
  { left: "78%", top: "14%", delay: 0.6 },
  { left: "92%", top: "68%", delay: 1.6 },
  { left: "50%", top: "8%", delay: 0.9 },
  { left: "38%", top: "88%", delay: 0.3 },
] as const;

function Sunburst({ className, reduce }: { className?: string; reduce: boolean | null }) {
  return (
    <div
      aria-hidden
      className={cn("absolute h-80 w-80 opacity-50 sm:h-[26rem] sm:w-[26rem]", !reduce && "party-spin", className)}
      style={{
        background:
          "repeating-conic-gradient(from 0deg, transparent 0 14deg, rgba(251,243,234,0.55) 14deg 15.4deg)",
        maskImage: "radial-gradient(circle, transparent 20%, #000 46%, transparent 72%)",
        WebkitMaskImage: "radial-gradient(circle, transparent 20%, #000 46%, transparent 72%)",
      }}
    />
  );
}

function Orbit({
  className,
  reverse,
  reduce,
}: {
  className?: string;
  reverse?: boolean;
  reduce: boolean | null;
}) {
  const dots = [0, 40, 80, 120, 160, 200, 240, 280, 320];
  return (
    <div className={cn("absolute", className)} aria-hidden>
      <svg
        viewBox="0 0 400 400"
        className={cn("h-full w-full", !reduce && (reverse ? "party-spin-rev" : "party-spin"))}
      >
        <circle cx="200" cy="200" r="186" fill="none" stroke={CREAM} strokeWidth="1.4" strokeDasharray="2 12" opacity="0.55" />
        <circle cx="200" cy="200" r="142" fill="none" stroke={GOLD} strokeWidth="1.2" strokeDasharray="14 16" opacity="0.4" />
        {dots.map((deg) => {
          const a = (deg * Math.PI) / 180;
          const ring = deg % 80 === 0 ? 142 : 186;
          return (
            <circle
              key={deg}
              cx={200 + Math.cos(a) * ring}
              cy={200 + Math.sin(a) * ring}
              r={deg % 80 === 0 ? 5 : 3.2}
              fill={deg % 80 === 0 ? GOLD : CREAM}
              opacity="0.8"
            />
          );
        })}
      </svg>
    </div>
  );
}

function Ribbon({ className, flip, reduce }: { className?: string; flip?: boolean; reduce: boolean | null }) {
  return (
    <div className={cn("absolute h-[82%] w-14 sm:w-20", flip && "-scale-x-100", className)} aria-hidden>
      <svg viewBox="0 0 80 460" className={cn("h-full w-full origin-top", !reduce && "party-sway")}>
        <path
          d="M42 0 C8 80 74 150 28 230 C-4 300 72 360 34 460"
          stroke={BEIGE}
          strokeWidth="9"
          fill="none"
          strokeLinecap="round"
          opacity="0.55"
        />
        <path
          d="M54 0 C24 90 82 160 46 240 C16 310 78 380 50 460"
          stroke={GOLD}
          strokeWidth="3.5"
          fill="none"
          strokeLinecap="round"
          opacity="0.85"
        />
      </svg>
    </div>
  );
}

function Gift({ className, reduce }: { className?: string; reduce: boolean | null }) {
  return (
    <motion.svg
      viewBox="0 0 48 52"
      aria-hidden
      className={cn("absolute w-9 opacity-70 sm:w-11", className)}
      animate={reduce ? { y: 0, rotate: -8 } : { y: [0, -12, 0], rotate: [-8, 6, -8] }}
      transition={reduce ? { duration: 0.01 } : { duration: 5.2, repeat: Infinity, ease: "easeInOut" }}
    >
      <rect x="6" y="22" width="36" height="24" rx="2" fill={BEIGE} />
      <rect x="4" y="16" width="40" height="8" rx="1.5" fill={GOLD} />
      <rect x="21" y="16" width="6" height="30" fill={CREAM} />
      <path d="M24 17 C16 4 6 10 14 18" stroke={CREAM} strokeWidth="2.4" fill="none" strokeLinecap="round" />
      <path d="M24 17 C32 4 42 10 34 18" stroke={CREAM} strokeWidth="2.4" fill="none" strokeLinecap="round" />
    </motion.svg>
  );
}

/** Motion-graphics layer. No type — shapes only. */
export function HeroBackdrop({ mixed = false, splash = false }: { mixed?: boolean; splash?: boolean }) {
  const reduce = useReducedMotion();
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div
        className={cn(
          "absolute left-1/2 top-1/2 h-[150%] w-[150%] opacity-70",
          reduce ? "-translate-x-1/2 -translate-y-1/2" : "party-sheen",
        )}
        style={{
          background:
            "conic-gradient(from 0deg, transparent 0 62%, rgba(251,243,234,0.16) 74%, transparent 86%, rgba(232,177,92,0.12) 92%, transparent 100%)",
        }}
      />
      <div className={cn("absolute -left-16 top-[18%] h-64 w-64 rounded-full bg-[#EEC6A2]/20 blur-2xl", !reduce && "party-glow")} />
      <div
        className={cn("absolute -right-20 bottom-[8%] h-72 w-72 rounded-full bg-[#E8B15C]/15 blur-2xl", !reduce && "party-glow")}
        style={{ animationDelay: "-3s" }}
      />
      <div
        className={cn("absolute left-[38%] top-[40%] h-48 w-48 rounded-full bg-white/10 blur-3xl", !reduce && "party-glow")}
        style={{ animationDelay: "-6s" }}
      />
      <Sunburst className="-left-28 -top-24" reduce={reduce} />
      <Sunburst className="-bottom-28 -right-24 [animation-direction:reverse]" reduce={reduce} />
      <Orbit className="-left-[34%] top-[-12%] h-[38rem] w-[38rem] opacity-50" reduce={reduce} />
      <Orbit className="-right-[32%] -bottom-[24%] h-[34rem] w-[34rem] opacity-45" reverse reduce={reduce} />
      <Ribbon className={cn("left-0 top-[6%]", splash ? "opacity-90" : "opacity-50 sm:opacity-80")} reduce={reduce} />
      <Ribbon className={cn("right-0 top-[4%]", splash ? "opacity-90" : "opacity-50 sm:opacity-80")} flip reduce={reduce} />
      <Gift className={cn("left-[4%] top-[12%]", !splash && "hidden xl:block")} reduce={reduce} />
      <Gift className={cn("right-[5%] bottom-[14%]", !splash && "hidden xl:block")} reduce={reduce} />
      {splash && (
        <>
          <Balloon className="left-[7%] top-[22%] w-12 sm:w-16" color={BEIGE} reduce={reduce} delay={0.1} />
          <Balloon className="right-[8%] top-[16%] w-14 sm:w-16" color={GOLD} reduce={reduce} delay={0.4} />
          <Balloon className="left-[12%] bottom-[12%] w-10 sm:w-14" color={CREAM} reduce={reduce} delay={0.2} />
          <Balloon className="right-[11%] bottom-[18%] w-12 sm:w-16" color={BEIGE} reduce={reduce} delay={0.6} />
        </>
      )}
      {RAIN.map((bit, i) => (
        <span
          key={bit.left}
          className={cn("absolute rounded-[2px]", !reduce && (splash ? "party-float" : "party-fall"))}
          style={{
            left: bit.left,
            top: reduce || splash ? `${10 + (i % 6) * 13}%` : "-6%",
            width: bit.w,
            height: bit.h,
            background: mixed || (bit.color !== DEEP && bit.color !== COCOA) ? bit.color : BEIGE,
            opacity: 0.8,
            animationDelay: `${bit.delay}s`,
            animationDuration: `${bit.duration}s`,
            ["--party-rot" as string]: `${bit.rot}deg`,
            ["--party-drift" as string]: `${bit.drift}px`,
          }}
        />
      ))}
      {TWINKLES.map((star) => (
        <svg
          key={`${star.left}-${star.top}`}
          viewBox="0 0 24 24"
          className={cn("absolute w-3.5 text-secondary sm:w-4", !reduce && "party-twinkle")}
          style={{ left: star.left, top: star.top, animationDelay: `${star.delay}s` }}
        >
          <path fill="currentColor" d="M12 1.2 L13.7 9.2 L21.8 12 L13.7 14.8 L12 22.8 L10.3 14.8 L2.2 12 L10.3 9.2 Z" />
        </svg>
      ))}
    </div>
  );
}

/** Same celebration, held back so it can sit behind every customer page. */
export function SitePartyWash() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-[5] overflow-hidden opacity-40 print:hidden">
      <HeroBackdrop mixed />
    </div>
  );
}

/** Built hero: large type, a birthday burst, and a small neat row of food. */
export function BirthdayOffer({ actions }: { actions: ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <div className="relative z-10 mx-auto w-full max-w-6xl px-3 py-5 sm:px-6 sm:py-10 lg:px-8 lg:py-8">
      <ConfettiField reduce={reduce} />
      <Balloon className="left-[60%] top-[16%] hidden lg:block" color={BEIGE} reduce={reduce} delay={0.2} />
      <Balloon className="right-[9%] top-[20%] hidden lg:block" color={GOLD} reduce={reduce} delay={0.55} />
      <Spark className="left-[62%] top-[34%] hidden lg:block" reduce={reduce} delay={0.2} />
      <Spark className="right-[5%] top-[42%] hidden lg:block" reduce={reduce} delay={0.7} />
      <div className="relative grid items-center gap-5 sm:gap-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:gap-8">
        <div className="relative z-10 min-w-0 text-center lg:text-left">
          <motion.p
            className="text-xs font-bold uppercase tracking-[0.32em] text-secondary sm:text-sm"
            initial={reduce ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: EASE }}
          >
            You're invited
          </motion.p>
          <h1 className="mt-2 font-display text-[clamp(2.35rem,10vw,3.4rem)] font-bold leading-[0.92] lg:text-6xl xl:text-7xl">
            <span className="block">Grizzly</span>
            <span className="block text-secondary">Birthday Duo</span>
          </h1>
          <DuoPrice reduce={reduce} />
          <OfferLine reduce={reduce} />
          <div className="mt-7 hidden flex-wrap gap-3 lg:flex">{actions}</div>
        </div>
        <div className="relative z-10 flex flex-col items-center gap-4 lg:gap-3">
          <div
            aria-hidden
            className="absolute left-1/2 top-[46%] -z-10 h-56 w-56 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle,rgba(251,243,234,0.18),transparent_68%)] sm:h-72 sm:w-72"
          />
          <Bear reduce={reduce} className="h-40 sm:h-48 lg:h-56" />
          <FoodRow reduce={reduce} />
        </div>
        <div className="relative z-10 flex w-full gap-2.5 lg:hidden">
          {actions}
        </div>
      </div>
    </div>
  );
}
