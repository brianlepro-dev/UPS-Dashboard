import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { isNetSuiteConfigured, NetSuiteError } from "@/lib/netsuite";
import { availableMonths, runRefresh, savedCheck, type RefreshResult } from "@/lib/so-match";

/**
 * /api/supply-chain/refresh — "Refresh from NetSuite" (see lib/so-match.ts).
 *
 * GET  -> { configured, canRefresh, months, last }   any signed-in user; `last` falls back
 *         to data/supply-chain/so_check/<M>.json, the check a Claude session ran through
 *         the Claude <> NetSuite connector (Brian 12.08.2026: no NetSuite tokens).
 * POST { month: "YYYY-MM" } -> RefreshResult         only emails listed in
 *      SUPPLY_CHAIN_REFRESH_USERS (comma-separated). Unset = nobody can run it.
 *
 * NetSuite: the server's TBA token (NETSUITE_* app settings) — read-only SELECT
 * only (lib/netsuite.ts assertReadOnly). Locked portal figures never change here.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Last result per month, for everyone who opens the page after a run. In-memory
// (lost on restart) — the locked figures do not depend on it.
const last = new Map<string, RefreshResult>();

function newest(a: RefreshResult | null, b: RefreshResult | null) {
  if (!a) return b;
  if (!b) return a;
  return a.ranAt >= b.ranAt ? a : b;
}

async function who() {
  const session = await auth();
  const anyLinked = session?.linked?.microsoft || session?.linked?.asana;
  if (!session || !anyLinked) return null;
  const email = (session.user?.email ?? "").toLowerCase();
  const allowed = (process.env.SUPPLY_CHAIN_REFRESH_USERS ?? "")
    .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return { email, canRefresh: Boolean(email) && allowed.includes(email) };
}

export async function GET(req: Request) {
  const u = await who();
  if (!u) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const month = new URL(req.url).searchParams.get("month");
  return NextResponse.json({
    configured: isNetSuiteConfigured(),
    canRefresh: u.canRefresh,
    months: await availableMonths(),
    // newest of: a run on this server, or the check a Claude session saved (connector)
    last: month ? newest(last.get(month) ?? null, await savedCheck(month)) : null,
  });
}

export async function POST(req: Request) {
  const u = await who();
  if (!u) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!u.canRefresh)
    return NextResponse.json({ error: "You are not on the refresh list.", detail: "Ask the portal owner to add your email to SUPPLY_CHAIN_REFRESH_USERS." }, { status: 403 });
  if (!isNetSuiteConfigured())
    return NextResponse.json({ error: "NetSuite is not connected on this server.", detail: "Add the five NETSUITE_* values to the Azure app settings." }, { status: 503 });
  const body = await req.json().catch(() => ({}));
  const month = String(body?.month ?? "");
  if (!(await availableMonths()).includes(month))
    return NextResponse.json({ error: `No UPS / Saddle Creek data for ${month || "that month"}.` }, { status: 400 });
  try {
    const result = await runRefresh(month, u.email);
    last.set(month, result);
    return NextResponse.json(result);
  } catch (e) {
    const status = e instanceof NetSuiteError ? e.status : 500;
    return NextResponse.json({ error: "Refresh stopped. Nothing changed.", detail: (e as Error).message }, { status: status >= 400 ? status : 500 });
  }
}
