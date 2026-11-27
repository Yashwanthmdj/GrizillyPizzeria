import os from "node:os";
import path from "node:path";

export function dataDir() {
  // Isolated test / tooling data root (never the production bind mount).
  const override = process.env["GRIZZLY_DATA_DIR"]?.trim();
  if (override) return path.resolve(override);
  // Vercel can write only under /tmp, and that disk belongs to one instance.
  if (process.env["VERCEL"]) return path.join(os.tmpdir(), "grizzly-data");
  return path.join(process.cwd(), "data");
}

export function dbFile() {
  return path.join(dataDir(), "grizzly.db");
}
