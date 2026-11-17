import { cn } from "@/lib/utils";
import { useDB } from "@/services/store";

export function ZomatoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn("size-4 shrink-0", className)}>
      <circle cx="12" cy="12" r="10" fill="#fff" />
      <text
        x="12"
        y="16.5"
        textAnchor="middle"
        fill="#E23744"
        fontSize="13"
        fontWeight="700"
        fontFamily="Georgia, serif"
      >
        Z
      </text>
    </svg>
  );
}

export function SwiggyMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn("size-4 shrink-0", className)}>
      <circle cx="12" cy="12" r="10" fill="#fff" />
      <text
        x="12"
        y="16.5"
        textAnchor="middle"
        fill="#FC8019"
        fontSize="13"
        fontWeight="700"
        fontFamily="Georgia, serif"
      >
        S
      </text>
    </svg>
  );
}

export function DeliveryMarks({ className }: { className?: string }) {
  const zomato = useDB().settings.zomatoUrl?.trim();
  const pill =
    "inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-bold text-white ring-1 ring-white/80";
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      {zomato ? (
        <a
          href={zomato}
          target="_blank"
          rel="noreferrer"
          aria-label="Order on Zomato"
          className={cn(pill, "pointer-events-auto bg-[#E23744]")}
        >
          <ZomatoMark /> Zomato
        </a>
      ) : (
        <span className={cn(pill, "bg-[#E23744]")}>
          <ZomatoMark /> Zomato
        </span>
      )}
      <span className={cn(pill, "bg-[#FC8019]")}>
        <SwiggyMark /> Swiggy
      </span>
    </span>
  );
}
