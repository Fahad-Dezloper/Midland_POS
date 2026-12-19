import {
  type CustomBook,
  normalizeBookRecord,
} from "./book-input";
import { createJsonStore } from "./json-store";

/**
 * Store for books the shop adds itself (individually or by spreadsheet upload),
 * on top of the read-only master stock sheet.
 *
 * Data structure — the same one a POS like Shopify uses for barcode scanning:
 * an in-memory hash index keyed by the normalised ISBN, so a lookup during
 * billing is O(1) and instant. The index is held in process memory and only
 * re-read from disk/Blob when it goes stale (a short TTL) or right after a
 * write, so scanning an uploaded book never pays a storage round-trip.
 *
 * Durability mirrors the bills store: one serialized write queue, atomic
 * file writes locally (or Vercel Blob when deployed), and a corrupt document is
 * backed up rather than destroyed so one bad file can never crash billing.
 */

if (typeof window !== "undefined") {
  throw new Error("lib/custom-books.ts must never be imported into client code");
}

const STORE_VERSION = 1;
const store = createJsonStore({
  fileName: "custom-books.json",
  blobBase: "midland/custom-books",
});

/** How long an in-memory index is trusted before it is re-read. */
const CACHE_TTL_MS = 5_000;

const toRupees = (paise: number) => Number((paise / 100).toFixed(2));

export class CustomBookError extends Error {}

type StoredBook = {
  isbn: string;
  name: string;
  /** Rupees, for a human-readable file. */
  price: number;
  qty: number;
};

type Cache = { map: Map<string, CustomBook>; loadedAt: number };
let cache: Cache | null = null;

function toStored(book: CustomBook): StoredBook {
  return {
    isbn: book.isbn,
    name: book.name,
    price: toRupees(book.pricePaise),
    qty: book.stockQty,
  };
}

/** Parse + re-validate the document so a hand-edited file can never crash us. */
function parseStore(raw: string | null): Map<string, CustomBook> {
  const map = new Map<string, CustomBook>();
  if (!raw || !raw.trim()) return map;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SyntaxError("custom-books store is not valid JSON");
  }

  const books = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { books?: unknown })?.books)
      ? (parsed as { books: unknown[] }).books
      : [];

  for (const entry of books) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const result = normalizeBookRecord({
      name: e.name,
      isbn: e.isbn,
      // Accept the rupee field `price`, or a legacy paise field defensively.
      price: e.price ?? (typeof e.pricePaise === "number" ? Number(e.pricePaise) / 100 : undefined),
      qty: e.qty,
    });
    if (result.ok) map.set(result.book.isbn, result.book);
  }
  return map;
}

/** Reads the whole store, backing up (not deleting) a corrupt document. */
async function readMap(): Promise<Map<string, CustomBook>> {
  const raw = await store.read();
  try {
    return parseStore(raw);
  } catch {
    if (raw) await store.backupCorrupt(raw);
    return new Map();
  }
}

/** Returns the index, using the cache when it is still fresh. */
async function getMap(force = false): Promise<Map<string, CustomBook>> {
  const now = Date.now();
  if (!force && cache && now - cache.loadedAt < CACHE_TTL_MS) {
    return cache.map;
  }
  const map = await readMap();
  cache = { map, loadedAt: now };
  return map;
}

// ---- Serialized writes ----

let writeQueue: Promise<unknown> = Promise.resolve();

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run as Promise<T>;
}

async function persist(map: Map<string, CustomBook>) {
  const books = [...map.values()].map(toStored);
  await store.write(JSON.stringify({ version: STORE_VERSION, books }, null, 2));
  // Refresh the cache immediately so the very next scan sees the new books.
  cache = { map, loadedAt: Date.now() };
}

// ---- Public API ----

/**
 * Looks up one book by ISBN. On a miss it forces one fresh read before giving
 * up, so a book uploaded on another serverless instance is still found the
 * instant it is scanned.
 */
export async function getCustomByIsbn(isbn: string): Promise<CustomBook | null> {
  const map = await getMap();
  const hit = map.get(isbn);
  if (hit) return hit;
  // Cache may be stale relative to a very recent upload — confirm against disk.
  if (cache && Date.now() - cache.loadedAt > 0) {
    const fresh = await getMap(true);
    return fresh.get(isbn) ?? null;
  }
  return null;
}

/** The whole index as an array (name-sorted) — used to merge into the catalog. */
export async function listCustomBooks(): Promise<CustomBook[]> {
  const map = await getMap();
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** A snapshot Map for O(1) merge into catalog lookups. Pass `force` to bypass
 *  the cache and re-read storage (used for a genuine lookup miss). */
export async function getCustomBooksMap(
  force = false,
): Promise<Map<string, CustomBook>> {
  return getMap(force);
}

export async function customBooksCount(): Promise<number> {
  return (await getMap()).size;
}

/** Adds or updates one book (upsert by ISBN). Throws `CustomBookError`. */
export async function addCustomBook(raw: {
  name?: unknown;
  isbn?: unknown;
  price?: unknown;
  qty?: unknown;
}): Promise<CustomBook> {
  const result = normalizeBookRecord(raw);
  if (!result.ok) throw new CustomBookError(result.error);
  const book = result.book;

  return withLock(async () => {
    const map = new Map(await readMap());
    map.set(book.isbn, book);
    await persist(map);
    return book;
  });
}

export type BulkAddResult = { added: number; updated: number; total: number };

/** Adds or updates many already-validated books in one atomic write. */
export async function addCustomBooksBulk(
  books: CustomBook[],
): Promise<BulkAddResult> {
  return withLock(async () => {
    const map = new Map(await readMap());
    let added = 0;
    let updated = 0;
    for (const book of books) {
      // Re-validate defensively; skip anything that no longer checks out.
      const result = normalizeBookRecord({
        name: book.name,
        isbn: book.isbn,
        price: book.pricePaise / 100,
        qty: book.stockQty,
      });
      if (!result.ok) continue;
      if (map.has(result.book.isbn)) updated++;
      else added++;
      map.set(result.book.isbn, result.book);
    }
    await persist(map);
    return { added, updated, total: map.size };
  });
}

/** Removes one book by ISBN. Returns whether it existed. */
export async function deleteCustomBook(isbn: string): Promise<boolean> {
  return withLock(async () => {
    const map = new Map(await readMap());
    const existed = map.delete(isbn);
    if (existed) await persist(map);
    return existed;
  });
}

/** Test-only: drop the in-memory cache so the next read hits storage. */
export function __resetCustomBooksCache() {
  cache = null;
}
