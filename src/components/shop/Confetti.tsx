import { motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

const COLORS = [
  "bg-primary",
  "bg-secondary",
  "bg-warning",
  "bg-success",
  "bg-primary-deep",
  "bg-cream",
];

/** Short Ready celebration — center blast + falling sprinkles (~3.5s). */
export function Confetti() {
  const reduce = useReducedMotion();
  if (reduce) return null;

  return (
    <div className="pointer-events-none fixed inset-0 z-[60] overflow-hidden" aria-hidden>
      {/* Soft flash */}
      <motion.div
        className="absolute inset-0 bg-secondary/25"
        initial={{ opacity: 0 }}
        animate={{ opacity: [0, 0.55, 0] }}
        transition={{ duration: 0.7, ease: "easeOut" }}
      />

      {/* Center blast */}
      {Array.from({ length: 28 }).map((_, i) => {
        const angle = (i / 28) * Math.PI * 2;
        const dist = 120 + (i % 5) * 36;
        const x = Math.cos(angle) * dist;
        const y = Math.sin(angle) * dist;
        return (
          <motion.span
            key={`blast-${i}`}
            className={cn(
              "absolute left-1/2 top-[38%] h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full",
              COLORS[i % COLORS.length],
            )}
            initial={{ x: 0, y: 0, scale: 0.4, opacity: 1 }}
            animate={{ x, y: y + 40, scale: [0.4, 1.15, 0.6], opacity: [1, 1, 0] }}
            transition={{ duration: 1.1, ease: "easeOut", delay: (i % 7) * 0.02 }}
          />
        );
      })}

      {/* Falling sprinkles / glitter */}
      {Array.from({ length: 48 }).map((_, i) => {
        const glitter = i % 3 === 0;
        return (
          <motion.span
            key={`fall-${i}`}
            className={cn(
              "absolute top-0",
              glitter ? "h-1.5 w-1.5 rounded-full" : "h-3 w-1.5 rounded-[2px]",
              COLORS[i % COLORS.length],
            )}
            style={{ left: `${(i * 17 + 5) % 100}%` }}
            initial={{ y: -24, rotate: 0, opacity: 0, scale: glitter ? 0.6 : 1 }}
            animate={{
              y: "110vh",
              rotate: glitter ? 180 : 540 + (i % 4) * 90,
              opacity: [0, 1, 1, 0],
              scale: glitter ? [0.6, 1.3, 0.8] : 1,
            }}
            transition={{
              duration: 3.2 + (i % 6) * 0.12,
              delay: 0.05 + (i % 12) * 0.04,
              ease: "easeIn",
            }}
          />
        );
      })}
    </div>
  );
}
