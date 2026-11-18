import { inr } from "@/services/pricing";
import type { CartLine } from "@/services/types";

export function Row({ k, v, bold }: { k: string; v: string; bold?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 py-1 ${bold ? "text-lg font-bold" : "text-sm"}`}>
      <span>{k}</span>
      <span className="tabular-nums">{v}</span>
    </div>
  );
}

const cols = "grid grid-cols-[minmax(0,1fr)_2.75rem_6.25rem] items-start gap-x-3";

export function BillLines({ lines }: { lines: CartLine[] }) {
  return (
    <div className="text-sm">
      <div className={`${cols} border-b border-cocoa/15 pb-1 text-[11px] font-bold uppercase tracking-wide text-muted-foreground`}>
        <span>Item</span>
        <span className="text-right">Qty</span>
        <span className="text-right">Amount</span>
      </div>
      <ul>
        {lines.map((l) => (
          <li key={l.lineId || l.key} className={`${cols} border-b border-cocoa/10 py-2`}>
            <span className="min-w-0">
              <span className="block font-semibold">{l.name}</span>
              {(l.size || l.toppings.length > 0 || l.note) && (
                <span className="block text-xs text-muted-foreground">
                  {[l.size, ...l.toppings, l.note].filter(Boolean).join(" · ")}
                </span>
              )}
            </span>
            <span className="text-right tabular-nums">{l.qty}</span>
            <span className="text-right tabular-nums">{inr(l.unitPrice * l.qty)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
