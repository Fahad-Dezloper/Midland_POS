import type { NextRequest } from "next/server";

import { buildCsv, listBills } from "@/lib/bills";
import { clientKey, rateLimit } from "@/lib/rate-limit";

const LIMIT = 30;
const WINDOW_MS = 60_000;

const pad = (n: number) => String(n).padStart(2, "0");

/** Parse an epoch-millisecond query param, or null when absent/invalid. */
function parseMs(value: string | null): number | null {
  if (!value) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Download bills as a single CSV (opens in Excel). Honours the same filters as
 * the bills screen via query params:
 *   - `from` / `to`: inclusive epoch-ms day bounds (computed in the cashier's
 *     timezone by the client, so the file matches exactly what is on screen).
 *   - `source`: "store" or "event" to restrict to one register.
 */
export async function GET(request: NextRequest) {
  const gate = rateLimit(`export:${clientKey(request)}`, LIMIT, WINDOW_MS);
  if (!gate.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfter) } },
    );
  }

  const params = request.nextUrl.searchParams;
  const fromMs = parseMs(params.get("from"));
  const toMs = parseMs(params.get("to"));
  const sourceParam = params.get("source");
  const source =
    sourceParam === "store" || sourceParam === "event" ? sourceParam : null;

  const bills = await listBills();
  const filtered = bills.filter((bill) => {
    if (source && (bill.source ?? "store") !== source) return false;
    if (fromMs !== null || toMs !== null) {
      const t = new Date(bill.soldAt).getTime();
      if (Number.isNaN(t)) return false;
      if (fromMs !== null && t < fromMs) return false;
      if (toMs !== null && t > toMs) return false;
    }
    return true;
  });

  // Report reads best oldest-first (chronological).
  const ordered = filtered.sort((a, b) => (a.soldAt < b.soldAt ? -1 : 1));

  // A leading BOM makes Excel read the file as UTF-8 (₹ and quoted names intact).
  const csv = "﻿" + buildCsv(ordered);

  const now = new Date();
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="sales_report-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
