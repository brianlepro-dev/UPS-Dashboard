import { NextResponse } from "next/server";
import { auth } from "@/auth";
import payload from "@/data/supply-chain/unit_cost.json";

/**
 * GET /api/supply-chain -> the locked unit-cost dataset (Freight & PPL by
 * SKU x channel x month). Same sign-in gate as the rest of the app.
 * Source + tie-out are in payload.meta.
 */
export async function GET() {
  const session = await auth();
  const anyLinked = session?.linked?.microsoft || session?.linked?.asana;
  if (!session || !anyLinked) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  return NextResponse.json(payload, {
    headers: { "Cache-Control": "private, max-age=300" },
  });
}
