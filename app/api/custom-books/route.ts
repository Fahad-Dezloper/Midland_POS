import type { NextRequest } from "next/server";

import {
  CustomBookError,
  addCustomBook,
  listCustomBooks,
} from "@/lib/custom-books";
import { clientKey, rateLimit } from "@/lib/rate-limit";

const READ_LIMIT = 120;
const WRITE_LIMIT = 60;
const WINDOW_MS = 60_000;

/** Writes need a writable store; on Vercel that means a Blob token. */
function storageUnavailable(): Response | null {
  if (process.env.VERCEL && !process.env.BLOB_READ_WRITE_TOKEN) {
    return Response.json(
      {
        error: "Could not save the book",
        detail:
          "Storage is not configured: BLOB_READ_WRITE_TOKEN is missing in this deployment. Add it in Vercel → Settings → Environment Variables, then redeploy.",
      },
      { status: 500 },
    );
  }
  return null;
}

/** List every shop-uploaded book. */
export async function GET(request: NextRequest) {
  const gate = rateLimit(`cbooks:${clientKey(request)}`, READ_LIMIT, WINDOW_MS);
  if (!gate.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfter) } },
    );
  }

  const books = await listCustomBooks();
  return Response.json(
    { books, count: books.length },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/** Add (or update) a single book: { name, isbn, price, qty? }. */
export async function POST(request: NextRequest) {
  const gate = rateLimit(`cbooks-w:${clientKey(request)}`, WRITE_LIMIT, WINDOW_MS);
  if (!gate.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfter) } },
    );
  }

  const blocked = storageUnavailable();
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const payload = body as {
    name?: unknown;
    isbn?: unknown;
    price?: unknown;
    qty?: unknown;
  };

  try {
    const book = await addCustomBook(payload);
    return Response.json({ book }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof CustomBookError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    console.error("[/api/custom-books POST] failed:", error);
    const detail = error instanceof Error ? error.message : "Unknown error";
    return Response.json(
      { error: "Could not save the book", detail },
      { status: 500 },
    );
  }
}
