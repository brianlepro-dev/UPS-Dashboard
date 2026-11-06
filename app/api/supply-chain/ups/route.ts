import { NextResponse } from "next/server";
import { auth } from "@/auth";
import payload from "@/data/supply-chain/ups_series_zone.json";

/** GET /api/supply-chain/ups — see supply_chain/build_portal_data.py. Same sign-in gate as the app. */
export async function GET() {
  const session = await auth();
  const anyLinked = session?.linked?.microsoft || session?.linked?.asana;
  if (!session || !anyLinked) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  return NextResponse.json(payload, { headers: { "Cache-Control": "private, max-age=300" } });
}
