/**
 * Validation and parsing for books the shop adds itself — one at a time, or in
 * bulk from a spreadsheet. Pure: no Node and no DOM imports, so the exact same
 * rules run in the browser (upload preview), on the server (the API), and in the
 * test suite.
 *
 * A book needs a name, an ISBN/barcode and a price. Quantity is optional and
 * never blocks a sale — it is only recorded for reference.
 */

import { normalizeIsbn } from "./isbn";
import { MAX_PRICE_PAISE, rupeesToPaise } from "./money";

/** Longest book name we will store. */
export const MAX_BOOK_NAME = 200;

/** A validated, ready-to-store book. Prices are integer paise, like everywhere. */
export type CustomBook = {
  /** Normalised ISBN/barcode — the index key. */
  isbn: string;
  name: string;
  pricePaise: number;
  /** Units on hand; 0 when the uploader left quantity blank. */
  stockQty: number;
};

/** The raw shape coming from a form field or a spreadsheet cell (all loose). */
export type RawBook = {
  name?: unknown;
  isbn?: unknown;
  price?: unknown;
  qty?: unknown;
};

export type NormalizeResult =
  | { ok: true; book: CustomBook }
  | { ok: false; error: string };

/** Trims and caps a name; returns "" when there is nothing usable. */
function cleanName(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).trim().replace(/\s+/g, " ").slice(0, MAX_BOOK_NAME);
}

/**
 * Parses a price written as rupees (number or string, with optional "₹" and
 * thousands separators) into clamped integer paise. Returns null when the value
 * is missing or not a non-negative number.
 */
export function coercePriceToPaise(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  let text = String(value).trim();
  if (text === "") return null;
  // Tolerate "₹1,299.50", "Rs. 1299", "1 299" etc.
  text = text.replace(/[₹$]|rs\.?/gi, "").replace(/[,\s]/g, "").trim();
  const rupees = Number(text);
  if (!Number.isFinite(rupees) || rupees < 0) return null;
  return Math.min(rupeesToPaise(rupees), MAX_PRICE_PAISE);
}

/** Optional quantity → a whole, non-negative count. Anything invalid means 0. */
export function coerceQty(value: unknown): number {
  if (value === null || value === undefined || value === "") return 0;
  const n = Number(String(value).replace(/[,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/**
 * Validates one raw record into a `CustomBook`. Name, ISBN and price are
 * required; quantity is optional. The error message names the first problem.
 */
export function normalizeBookRecord(raw: RawBook): NormalizeResult {
  const name = cleanName(raw.name);
  if (!name) return { ok: false, error: "Name is required" };

  const isbn = normalizeIsbn(typeof raw.isbn === "number" ? String(raw.isbn) : String(raw.isbn ?? ""));
  if (!isbn) return { ok: false, error: "A valid ISBN/barcode (10–13 digits) is required" };

  const pricePaise = coercePriceToPaise(raw.price);
  if (pricePaise === null) return { ok: false, error: "A valid price is required" };

  return {
    ok: true,
    book: { isbn, name, pricePaise, stockQty: coerceQty(raw.qty) },
  };
}

// ---- Spreadsheet / CSV column detection ----

/** Header names we accept for each field (compared loosely). */
const COLUMN_SYNONYMS: Record<keyof RawBook, string[]> = {
  name: ["name", "title", "bookname", "book", "product", "productname", "description", "item"],
  isbn: ["isbn", "isbn13", "isbn10", "barcode", "ean", "code", "sku", "itemcode"],
  price: ["price", "mrp", "mrpfinal", "rate", "amount", "cost", "sellingprice", "listprice", "unitprice"],
  qty: ["qty", "quantity", "stock", "stockqty", "units", "count", "instock", "onhand"],
};

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export type ColumnMap = { name: number; isbn: number; price: number; qty: number };

export type DetectResult =
  | { ok: true; columns: ColumnMap }
  | { ok: false; error: string };

/**
 * Maps a header row to column indices. Name, ISBN and price must be present;
 * qty is optional (−1 when absent). The first matching column wins.
 */
export function detectColumns(header: string[]): DetectResult {
  const squashed = header.map((h) => squash(String(h ?? "")));
  const find = (field: keyof RawBook): number => {
    const names = COLUMN_SYNONYMS[field];
    for (let i = 0; i < squashed.length; i++) {
      if (names.includes(squashed[i])) return i;
    }
    return -1;
  };

  const columns: ColumnMap = {
    name: find("name"),
    isbn: find("isbn"),
    price: find("price"),
    qty: find("qty"),
  };

  const missing = (["name", "isbn", "price"] as const).filter(
    (f) => columns[f] === -1,
  );
  if (missing.length > 0) {
    return {
      ok: false,
      error: `Missing required column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. The sheet needs Name, ISBN and Price columns (Qty optional).`,
    };
  }
  return { ok: true, columns };
}

export type BulkParseResult = {
  books: CustomBook[];
  /** 1-based spreadsheet row number (counting the header as row 1) + reason. */
  errors: { row: number; reason: string }[];
  /** How many later rows overrode an earlier row with the same ISBN. */
  duplicates: number;
};

/**
 * Turns a full sheet (header row + data rows) into validated books. Invalid
 * rows are collected as errors rather than aborting the whole upload, and a
 * later row with an ISBN already seen replaces the earlier one (last wins).
 */
export function parseBookRows(rows: string[][]): BulkParseResult & { headerError?: string } {
  if (!rows || rows.length === 0) {
    return { books: [], errors: [], duplicates: 0, headerError: "The file is empty." };
  }

  const detected = detectColumns(rows[0]);
  if (!detected.ok) {
    return { books: [], errors: [], duplicates: 0, headerError: detected.error };
  }
  const { columns } = detected;

  const byIsbn = new Map<string, CustomBook>();
  const errors: { row: number; reason: string }[] = [];
  let duplicates = 0;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    // Skip fully blank lines silently.
    if (!row || row.every((c) => String(c ?? "").trim() === "")) continue;

    const result = normalizeBookRecord({
      name: row[columns.name],
      isbn: row[columns.isbn],
      price: row[columns.price],
      qty: columns.qty === -1 ? undefined : row[columns.qty],
    });

    if (!result.ok) {
      errors.push({ row: i + 1, reason: result.error });
      continue;
    }
    if (byIsbn.has(result.book.isbn)) duplicates++;
    byIsbn.set(result.book.isbn, result.book);
  }

  return { books: [...byIsbn.values()], errors, duplicates };
}

/** Validates an array of raw records (e.g. parsed client-side from xlsx). */
export function normalizeBookList(raw: unknown): BulkParseResult {
  const errors: { row: number; reason: string }[] = [];
  const byIsbn = new Map<string, CustomBook>();
  let duplicates = 0;

  if (!Array.isArray(raw)) return { books: [], errors, duplicates };

  raw.forEach((item, i) => {
    const result = normalizeBookRecord((item ?? {}) as RawBook);
    if (!result.ok) {
      errors.push({ row: i + 1, reason: result.error });
      return;
    }
    if (byIsbn.has(result.book.isbn)) duplicates++;
    byIsbn.set(result.book.isbn, result.book);
  });

  return { books: [...byIsbn.values()], errors, duplicates };
}
