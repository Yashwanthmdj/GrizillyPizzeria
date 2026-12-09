import { createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { CountUp, Skeleton } from "@/components/brand";
import { AdminError } from "@/components/admin/ui";
import { getAnalytics } from "@/services/api";
import type { Analytics, Period } from "@/services/analytics";
import { inr } from "@/services/pricing";
import { useDB } from "@/services/store";
import { cn } from "@/lib/utils";

const InsightCharts = lazy(() => import("@/components/admin/InsightCharts"));

export const Route = createFileRoute("/admin/")({
  component: Insights,
});

const PERIODS: { id: Period; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "dayBefore", label: "Day before" },
  { id: "week", label: "Last week" },
  { id: "month", label: "Month" },
  { id: "year", label: "Year" },
];

function Insights() {
  const db = useDB();
  const [outletId, setOutletId] = useState<string | "all">("all");
  const [period, setPeriod] = useState<Period>("today");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<Analytics | null>(null);
  const [status, setStatus] = useState<"loading" | "error" | "ready">("loading");
  const [message, setMessage] = useState("");
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setStatus("loading");
    const range =
      from && to
        ? { from: new Date(from).setHours(0, 0, 0, 0), to: new Date(to).setHours(23, 59, 59, 999) }
        : undefined;
    getAnalytics(outletId, period, range)
      .then((next) => {
        if (!live) return;
        setData(next);
        setStatus("ready");
      })
      .catch((error: Error) => {
        if (!live) return;
        setMessage(error.message);
        setStatus("error");
      });
    return () => {
      live = false;
    };
  }, [outletId, period, from, to, tick]);

  function exportCsv() {
    if (!data) return;
    const csv = data.exportRows
      .map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `grizzly-${period}.csv`;
    a.click();
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl sm:text-4xl">Insights</h1>
          <p className="text-sm text-muted-foreground">
            Both Madhapur outlets.
          </p>
        </div>
        <button
          type="button"
          onClick={exportCsv}
          disabled={!data}
          className="h-11 rounded-full bg-secondary px-4 text-sm font-semibold text-secondary-foreground disabled:opacity-50"
        >
          Export CSV
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {[
          { id: "all" as const, label: "All" },
          ...db.outlets.map((o) => ({ id: o.id, label: o.short })),
        ].map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={outletId === id}
            onClick={() => setOutletId(id)}
            className={cn(
              "h-11 rounded-full px-4 text-sm font-semibold",
              outletId === id ? "bg-primary text-primary-foreground" : "bg-card",
            )}
          >
            {label}
          </button>
        ))}
        <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto" role="tablist" aria-label="Period">
          {PERIODS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={period === item.id && !(from && to)}
              onClick={() => {
                setPeriod(item.id);
                setFrom("");
                setTo("");
              }}
              className={cn(
                "h-11 rounded-full px-4 text-sm font-semibold",
                period === item.id && !(from && to) ? "bg-cocoa text-cream" : "bg-muted",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 text-sm font-semibold sm:flex-none">
          From
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="mt-1 block h-11 w-full rounded-xl border-2 border-input bg-card px-3 sm:w-auto"
          />
        </label>
        <label className="min-w-0 flex-1 text-sm font-semibold sm:flex-none">
          To
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="mt-1 block h-11 w-full rounded-xl border-2 border-input bg-card px-3 sm:w-auto"
          />
        </label>
        <Link
          to="/admin/orders"
          className="h-11 rounded-full px-4 py-2.5 text-sm font-semibold text-primary underline"
        >
          Open the order list
        </Link>
      </div>
      {data?.notice && (
        <p className="rounded-2xl bg-warning/40 px-4 py-3 text-sm font-semibold" role="status">
          {data.notice}
        </p>
      )}
      {status === "loading" && !data && (
        <div className="grid gap-4 sm:grid-cols-4" aria-busy="true" aria-label="Loading insights">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      )}
      {status === "error" && <AdminError message={message} onRetry={() => setTick((n) => n + 1)} />}
      {data && status !== "error" && data.orders === 0 && !data.sample && (
        <>
          <p className="rounded-3xl border-2 border-dashed p-10 text-center font-display text-2xl">
            No orders in this range.
          </p>
          <MenuItemOrders items={data.menuItemOrders} />
        </>
      )}
      {data && (data.orders > 0 || data.sample) && status !== "error" && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Revenue" value={inr(data.revenue)} n={data.revenue} />
            <Kpi label="Orders" value={String(data.orders)} n={data.orders} />
            <Kpi label="Completed" value={String(data.completed)} n={data.completed} />
            <Kpi label="Rejected / cancelled" value={String(data.rejected)} n={data.rejected} />
            <Kpi
              label="Pending payments"
              value={String(data.pendingPayments)}
              n={data.pendingPayments}
            />
            <Kpi
              label="Average order"
              value={inr(data.averageOrderValue)}
              n={data.averageOrderValue}
            />
            <Kpi label="New vs repeat" value={`${data.newCustomers} / ${data.repeatCustomers}`} />
            <Kpi
              label="Online payments"
              value={String(data.online)}
              n={data.online}
              detail={inr(data.onlineAmount)}
            />
            <Kpi
              label="Offline payments"
              value={String(data.offline)}
              n={data.offline}
              detail={inr(data.offlineAmount)}
            />
          </div>
          <DailyPayments rows={data.dailyPayments} />
          <MenuItemOrders items={data.menuItemOrders} />
          <Suspense fallback={<Skeleton className="h-72" />}>
            <InsightCharts data={data} />
          </Suspense>
        </>
      )}
    </div>
  );
}

function Kpi({
  label,
  value,
  n,
  detail,
}: {
  label: string;
  value: string;
  n?: number;
  detail?: string;
}) {
  return (
    <article className="rounded-3xl bg-card p-4 shadow-warm">
      <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground">{label}</p>
      <p className="mt-2 font-display text-3xl text-primary">
        {n != null ? <CountUp value={n} /> : value}
      </p>
      {detail ? <p className="text-sm font-semibold">{detail}</p> : null}
      {!detail && n != null && (label === "Revenue" || label === "Average order") ? (
        <p className="text-xs text-muted-foreground">{value}</p>
      ) : null}
    </article>
  );
}

function MenuItemOrders({ items }: { items: Analytics["menuItemOrders"] }) {
  return (
    <section className="rounded-3xl bg-card p-4 shadow-warm">
      <h2 className="text-lg">Orders for each item</h2>
      <p className="text-sm text-muted-foreground">
        How many times each menu item was ordered in this period.
      </p>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {items.map((item, index) => (
          <li
            key={`${item.name}-${index}`}
            className="flex items-center justify-between gap-3 rounded-2xl bg-muted px-4 py-3"
          >
            <span className="min-w-0 font-semibold">{item.name}</span>
            <span className="shrink-0 font-display text-xl text-primary">
              {item.orders} {item.orders === 1 ? "order" : "orders"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function DailyPayments({ rows }: { rows: Analytics["dailyPayments"] }) {
  const totalOnline = rows.reduce((sum, row) => sum + row.onlineAmount, 0);
  const totalOffline = rows.reduce((sum, row) => sum + row.offlineAmount, 0);
  return (
    <section className="rounded-3xl bg-card p-4 shadow-warm">
      <h2 className="text-lg">Payments by day</h2>
      <p className="text-sm text-muted-foreground">
        Each order is counted once. A retried checkout is not added again.
      </p>
      {rows.length === 0 ? (
        <p className="mt-4 rounded-2xl border-2 border-dashed p-6 text-center text-muted-foreground">
          No payments in this range.
        </p>
      ) : (
        <>
        <ul className="mt-3 space-y-2 sm:hidden">
          {rows.map((row) => (
            <li key={row.date} className="rounded-2xl bg-muted px-3 py-3 text-sm">
              <p className="font-semibold">{row.date}</p>
              <p>Online {row.onlineCount} · {inr(row.onlineAmount)}</p>
              <p>Offline {row.offlineCount} · {inr(row.offlineAmount)}</p>
              <p className="font-semibold">Day total {inr(row.onlineAmount + row.offlineAmount)}</p>
            </li>
          ))}
        </ul>
        <div className="mt-3 hidden overflow-x-auto sm:block">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-xs uppercase tracking-widest text-muted-foreground">
              <tr>
                <th className="py-2 pr-3">Day</th>
                <th className="py-2 pr-3">Online</th>
                <th className="py-2 pr-3">Online amount</th>
                <th className="py-2 pr-3">Offline</th>
                <th className="py-2 pr-3">Offline amount</th>
                <th className="py-2">Day total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.date} className="border-t">
                  <td className="py-2 pr-3 font-semibold">{row.date}</td>
                  <td className="py-2 pr-3">{row.onlineCount}</td>
                  <td className="py-2 pr-3">{inr(row.onlineAmount)}</td>
                  <td className="py-2 pr-3">{row.offlineCount}</td>
                  <td className="py-2 pr-3">{inr(row.offlineAmount)}</td>
                  <td className="py-2 font-semibold">{inr(row.onlineAmount + row.offlineAmount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t font-semibold">
                <td className="py-2 pr-3">Total</td>
                <td className="py-2 pr-3">{rows.reduce((sum, row) => sum + row.onlineCount, 0)}</td>
                <td className="py-2 pr-3">{inr(totalOnline)}</td>
                <td className="py-2 pr-3">{rows.reduce((sum, row) => sum + row.offlineCount, 0)}</td>
                <td className="py-2 pr-3">{inr(totalOffline)}</td>
                <td className="py-2">{inr(totalOnline + totalOffline)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        </>
      )}
    </section>
  );
}
