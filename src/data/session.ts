import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getCookie, useSession } from "@tanstack/react-start/server";
import { dataDir } from "./paths";
import type { Staff } from "@/services/types";

export type AuthSession = {
  kind?: "staff" | "customer";
  username?: string;
  role?: Staff["role"];
  outletId?: string;
  staffName?: string;
  phone?: string;
  customerName?: string;
  /** Bumped when the password changes so older cookies stop working. */
  credentialVersion?: number;
};

const SECRET_FILE = "session.key";

function sessionPassword() {
  const fromEnv = process.env["GRIZZLY_SESSION_PASSWORD"]?.trim();
  if (fromEnv && fromEnv.length >= 32) return fromEnv;
  mkdirSync(dataDir(), { recursive: true });
  const file = path.join(dataDir(), SECRET_FILE);
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {
    /* first boot */
  }
  const generated = randomBytes(32).toString("hex");
  writeFileSync(file, generated, { mode: 0o600 });
  return generated;
}

const cookie = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env["NODE_ENV"] === "production",
  path: "/",
};

function options(name: string, maxAge: number) {
  return {
    name,
    password: sessionPassword(),
    maxAge,
    cookie,
  };
}

export async function customerAuth() {
  return useSession<AuthSession>(options("gp_customer", 60 * 60 * 24 * 30));
}

export async function staffAuth() {
  return useSession<AuthSession>(options("gp_staff", 60 * 60 * 12));
}

/** Previous single cookie — migrate once, then drop. */
async function legacyAuth() {
  return useSession<AuthSession>(options("gp_auth", 60 * 60 * 12));
}

function hasSessionCookie(name: string) {
  const value = getCookie(name);
  return typeof value === "string" && value.length > 0;
}

/**
 * Read a session only when its cookie is already on the request.
 * useSession mints a Set-Cookie when the cookie is missing. The live order
 * stream does that for every anonymous connect, and a late empty cookie
 * was replacing the customer session after checkout.
 */
async function readIfPresent(name: string, maxAge: number): Promise<AuthSession | null> {
  if (!hasSessionCookie(name)) return null;
  const session = await useSession<AuthSession>(options(name, maxAge));
  return session.data ?? null;
}

export async function readIdentities(): Promise<{
  customer: AuthSession | null;
  staff: AuthSession | null;
}> {
  const customerData = await readIfPresent("gp_customer", 60 * 60 * 24 * 30);
  const staffData = await readIfPresent("gp_staff", 60 * 60 * 12);
  let customer = customerData?.kind === "customer" && customerData.phone ? customerData : null;
  let staff = staffData?.kind === "staff" && staffData.username ? staffData : null;
  if ((!customer || !staff) && hasSessionCookie("gp_auth")) {
    const legacy = await legacyAuth();
    if (!customer && legacy.data.kind === "customer" && legacy.data.phone) {
      const customerSess = await customerAuth();
      await customerSess.update({ ...legacy.data, kind: "customer" });
      await legacy.clear();
      customer = customerSess.data.kind === "customer" ? customerSess.data : legacy.data;
    } else if (!staff && legacy.data.kind === "staff" && legacy.data.username) {
      const staffSess = await staffAuth();
      await staffSess.update({ ...legacy.data, kind: "staff" });
      await legacy.clear();
      staff = staffSess.data.kind === "staff" ? staffSess.data : legacy.data;
    }
  }
  return { customer, staff };
}
