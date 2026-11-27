import { createFileRoute } from "@tanstack/react-router";
import {
  changesSince,
  filterSyncEvents,
  MAX_SYNC_LISTENERS,
  subscribeSync,
  syncAudienceFromIdent,
  syncListenerCount,
  type SyncEvent,
} from "@/data/sync-bus";
import { readIdentities } from "@/data/session";

/**
 * SSE change stream. Identity is read once at connect — no per-event DB queries.
 * Heartbeats keep proxies happy; missed events are replayed from the in-memory ring.
 * Do not gzip/buffer this path at the reverse proxy.
 */
export const Route = createFileRoute("/api/sync/stream")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (syncListenerCount() >= MAX_SYNC_LISTENERS) {
          return new Response(JSON.stringify({ error: "sync_capacity" }), {
            status: 503,
            headers: {
              "content-type": "application/json",
              "retry-after": "5",
              "cache-control": "no-store",
            },
          });
        }

        const url = new URL(request.url);
        const sinceRaw = Number(url.searchParams.get("since") ?? "0");
        const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? Math.floor(sinceRaw) : 0;

        const ident = await readIdentities();
        const audience = syncAudienceFromIdent(ident);

        const encoder = new TextEncoder();
        let closed = false;
        let unsubscribe: (() => void) | null = null;
        let heartbeat: ReturnType<typeof setInterval> | null = null;
        let cursor = since;

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const send = (payload: unknown, event?: string) => {
              if (closed) return;
              const lines = [
                event ? `event: ${event}` : null,
                `data: ${JSON.stringify(payload)}`,
                "",
              ].filter((l) => l !== null);
              controller.enqueue(encoder.encode(lines.join("\n") + "\n"));
            };

            const pushEvent = (event: SyncEvent) => {
              const [filtered] = filterSyncEvents([event], audience);
              if (!filtered) return;
              cursor = Math.max(cursor, filtered.v);
              send(filtered, "change");
            };

            const batch = changesSince(since);
            if (batch.gap) {
              send({ resync: true, version: batch.version }, "resync");
            } else {
              for (const event of filterSyncEvents(batch.events, audience)) {
                cursor = Math.max(cursor, event.v);
                send(event, "change");
              }
              send({ version: batch.version, cursor }, "ready");
            }

            try {
              unsubscribe = subscribeSync(pushEvent);
            } catch {
              closed = true;
              send({ error: "sync_capacity" }, "error");
              try {
                controller.close();
              } catch {
                /* ignore */
              }
              return;
            }
            heartbeat = setInterval(() => {
              send({ t: Date.now(), cursor }, "ping");
            }, 15000);

            request.signal.addEventListener("abort", () => {
              closed = true;
              if (heartbeat) clearInterval(heartbeat);
              heartbeat = null;
              unsubscribe?.();
              unsubscribe = null;
              try {
                controller.close();
              } catch {
                /* already closed */
              }
            });
          },
          cancel() {
            closed = true;
            if (heartbeat) clearInterval(heartbeat);
            heartbeat = null;
            unsubscribe?.();
            unsubscribe = null;
          },
        });

        return new Response(stream, {
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
            // Hint for Caddy: skip compression on this path (see ops/Caddyfile.staging.example).
            "x-content-type-options": "nosniff",
          },
        });
      },
    },
  },
});
