/**
 * Operator entry for scripts/interakt-contact-sync-bulk.mjs.
 * Reads GRIZZLY_CONTACT_SYNC_BULK JSON: { execute?: boolean, limit?: number }
 *
 * When that env is unset (normal vitest suite), uses an isolated empty DB.
 * When set by the CLI script, uses the process GRIZZLY_DATA_DIR / default data dir.
 */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("interakt contact sync bulk CLI", () => {
  const originalFetch = globalThis.fetch;
  const cliOptsRaw = process.env["GRIZZLY_CONTACT_SYNC_BULK"];
  const fromCli = Boolean(cliOptsRaw);
  let dataDir: string | undefined;

  beforeEach(async () => {
    if (!fromCli) {
      dataDir = path.join(
        process.cwd(),
        ".tmp-contact-sync-bulk",
        `run-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      mkdirSync(dataDir, { recursive: true });
      process.env["GRIZZLY_DATA_DIR"] = dataDir;
      const { resetDbClientForTests } = await import("./db");
      resetDbClientForTests();
    }
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    if (!fromCli && dataDir) {
      const { resetDbClientForTests } = await import("./db");
      resetDbClientForTests();
      try {
        rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  it("runs dry-run by default and never calls Interakt", async () => {
    const opts = JSON.parse(cliOptsRaw || "{}") as {
      execute?: boolean;
      limit?: number;
    };
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { runBulkContactSync } = await import("./interakt-contact-sync");
    const result = await runBulkContactSync({
      execute: opts.execute === true,
      ...(opts.limit != null ? { limit: opts.limit } : {}),
    });

    // eslint-disable-next-line no-console
    console.log(JSON.stringify(result, null, 2));

    if (!opts.execute) {
      expect(result.mode).toBe("dry-run");
      expect(fetchMock).not.toHaveBeenCalled();
      // eslint-disable-next-line no-console
      console.log("ok  dry-run complete — no Interakt API calls made");
    } else {
      expect(result.mode).toBe("execute");
      // eslint-disable-next-line no-console
      console.log("ok  execute pass finished (WhatsApp messages were not sent)");
    }
  });
});
