import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Img, VegDot } from "@/components/brand";
import { useKitchenOutletId } from "@/components/staff/StaffShell";
import { useDB } from "@/services/store";
import { setMenuAvailability } from "@/services/api";
import { itemPrice } from "@/services/pricing";
import { CATEGORIES } from "@/services/types";

export const Route = createFileRoute("/kitchen/menu")({ component: KMenu });

/**
 * Kitchen menu board: availability for this outlet only.
 * Create / edit / delete / pricing stay on the owner admin menu.
 */
function KMenu() {
  const db = useDB();
  const outletId = useKitchenOutletId();
  const [cat, setCat] = useState<string>("All");
  const list = db.menu.filter((m) => cat === "All" || m.category === cat);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-3xl font-bold">
          Menu · {db.outlets.find((o) => o.id === outletId)?.short}
        </h1>
        <div className="flex flex-wrap gap-1">
          {["All", ...CATEGORIES].map((c) => (
            <Button
              key={c}
              size="sm"
              variant={cat === c ? "default" : "ghost"}
              onClick={() => setCat(c)}
            >
              {c}
            </Button>
          ))}
        </div>
      </div>
      <p className="mb-3 text-sm text-muted-foreground">
        Mark items sold out for this den. Catalog changes are owner-only.
      </p>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {list.map((m) => {
          const on = !!m.availability[outletId];
          return (
            <div key={m.id} className="flex gap-3 rounded-2xl bg-card p-3 shadow-warm">
              <Img src={m.image} alt="" className={`size-20 rounded-xl ${on ? "" : "grayscale"}`} />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 font-semibold">
                  <VegDot veg={m.veg} />
                  <span className="truncate">{m.name}</span>
                </p>
                <p className="text-xs text-muted-foreground">{m.category}</p>
                <p className="mt-2 text-sm font-bold">Rs {itemPrice(m, outletId)}</p>
              </div>
              <div className="flex flex-col items-end justify-between">
                <label className="flex items-center gap-2 text-xs font-semibold">
                  {on ? "Available" : "Sold out"}
                  <Switch
                    checked={on}
                    onCheckedChange={async (v) => {
                      try {
                        await setMenuAvailability(m.id, outletId, v);
                        toast(`${m.name} ${v ? "back on" : "marked sold out"}`);
                      } catch (err) {
                        toast.error((err as Error).message);
                      }
                    }}
                  />
                </label>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
