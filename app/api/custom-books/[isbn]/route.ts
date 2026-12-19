import type { NextRequest } from "next/server";

import { deleteCustomBook } from "@/lib/custom-books";
import { normalizeIsbn } from "@/lib/isbn";
import { clientKey, rateLimit } from "@/lib/rate-limit";

const LIMIT = 60;
const WINDOW_MS = 60_000;

/** Remove one shop-uploaded book. Does not touch the master stock sheet. */
export async function DELETE(
  request: NextRequest,
  ctx: RouteContext<"/api/custom-books/[isbn]">,
) {
  const gate = rateLimit(`cbooks-del:${clientKey(request)}`, LIMIT, WINDOW_MS);
  if (!gate.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfter) } },
    );
  }

  const { isbn } = await ctx.params;
  const normalized = normalizeIsbn(isbn);
  if (!normalized) {
    return Response.json({ error: "Invalid ISBN" }, { status: 400 });
  }

  try {
    const removed = await deleteCustomBook(normalized);
    if (!removed) {
      return Response.json({ error: "Book not found" }, { status: 404 });
    }
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[/api/custom-books DELETE] failed:", error);
    return Response.json({ error: "Could not delete the book" }, { status: 500 });
  }
}
