import type { NextRequest } from "next/server";

import {
  type BulkParseResult,
  normalizeBookList,
  parseBookRows,
} from "@/lib/book-input";
import { parseCsv } from "@/lib/csv";
import { addCustomBooksBulk } from "@/lib/custom-books";
import { clientKey, rateLimit } from "@/lib/rate-limit";

const LIMIT = 20;
const WINDOW_MS = 60_000;
/** Guard against a runaway upload — generous but bounded. */
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_ROWS = 200_000;

function storageUnavailable(): Response | null {
  if (process.env.VERCEL && !process.env.BLOB_READ_WRITE_TOKEN) {
    return Response.json(
      {
        error: "Could not save the books",
        detail:
          "Storage is not configured: BLOB_READ_WRITE_TOKEN is missing in this deployment. Add it in Vercel → Settings → Environment Variables, then redeploy.",
      },
      { status: 500 },
    );
  }
  return null;
}

/** Reads an uploaded CSV or XLSX file into a validated book list. */
async function parseUpload(file: File): Promise<BulkParseResult & { headerError?: string }> {
  const name = file.name.toLowerCase();
  const isXlsx =
    name.endsWith(".xlsx") ||
    name.endsWith(".xls") ||
    file.type.includes("spreadsheetml") ||
    file.type.includes("ms-excel");

  if (isXlsx) {
    const buffer = Buffer.from(await file.arrayBuffer());
    // xlsx is only needed here — import it lazily so it never weighs on billing.
    const XLSX = await import("xlsx");
    const workbook = XLSX.read(buffer, { type: "buffer" });
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) return { books: [], errors: [], duplicates: 0, headerError: "The spreadsheet has no sheets." };
    const sheet = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<string[]>(sheet, {
      header: 1,
      raw: false,
      defval: "",
      blankrows: false,
    }) as unknown as string[][];
    if (rows.length > MAX_ROWS) return { books: [], errors: [], duplicates: 0, headerError: `Too many rows (max ${MAX_ROWS}).` };
    return parseBookRows(rows);
  }

  // Default: treat as CSV / text.
  const text = await file.text();
  const rows = parseCsv(text);
  if (rows.length > MAX_ROWS) return { books: [], errors: [], duplicates: 0, headerError: `Too many rows (max ${MAX_ROWS}).` };
  return parseBookRows(rows);
}

/** Bulk add books from an uploaded file (multipart) or a JSON `{ books: [] }`. */
export async function POST(request: NextRequest) {
  const gate = rateLimit(`cbooks-bulk:${clientKey(request)}`, LIMIT, WINDOW_MS);
  if (!gate.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfter) } },
    );
  }

  const blocked = storageUnavailable();
  if (blocked) return blocked;

  const contentType = request.headers.get("content-type") ?? "";

  let parsed: BulkParseResult & { headerError?: string };

  try {
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        return Response.json({ error: "No file uploaded" }, { status: 400 });
      }
      if (file.size > MAX_FILE_BYTES) {
        return Response.json(
          { error: `File too large (max ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB)` },
          { status: 413 },
        );
      }
      parsed = await parseUpload(file);
    } else {
      const body = (await request.json()) as { books?: unknown };
      parsed = normalizeBookList(body?.books);
    }
  } catch (error) {
    console.error("[/api/custom-books/bulk] parse failed:", error);
    return Response.json(
      { error: "Could not read the file. Make sure it is a valid CSV or Excel file." },
      { status: 400 },
    );
  }

  if (parsed.headerError) {
    return Response.json({ error: parsed.headerError }, { status: 400 });
  }
  if (parsed.books.length === 0) {
    return Response.json(
      {
        error: "No valid books found in the file.",
        skipped: parsed.errors.length,
        errors: parsed.errors.slice(0, 50),
      },
      { status: 400 },
    );
  }

  try {
    const result = await addCustomBooksBulk(parsed.books);
    return Response.json(
      {
        added: result.added,
        updated: result.updated,
        total: result.total,
        skipped: parsed.errors.length,
        duplicatesInFile: parsed.duplicates,
        errors: parsed.errors.slice(0, 50),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("[/api/custom-books/bulk] save failed:", error);
    const detail = error instanceof Error ? error.message : "Unknown error";
    return Response.json(
      { error: "Could not save the books", detail },
      { status: 500 },
    );
  }
}
