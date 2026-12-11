/** Test helper: seed hours are 12–24; CI/local runs before noon need forceOpen. */
export async function forceTestOutletOpen(outletId = "o1") {
  const { exec } = await import("./db");
  const rs = await exec("SELECT id, data FROM outlets WHERE id = ?", [outletId]);
  const row = rs.rows[0] as { data?: string } | undefined;
  if (!row?.data) throw new Error(`outlet ${outletId} missing after seed`);
  const data = JSON.parse(row.data) as Record<string, unknown>;
  data["forceOpen"] = true;
  data["isOpen"] = true;
  data["pauseOrders"] = false;
  await exec("INSERT OR REPLACE INTO outlets (id, data) VALUES (?, ?)", [outletId, JSON.stringify(data)]);
}
