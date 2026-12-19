import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

// Point the store at a throwaway dir and force the filesystem backend BEFORE
// importing the module (it reads these at load time). The import lives in a
// hook rather than at top level to avoid a top-level-await async module.
const dir = mkdtempSync(path.join(tmpdir(), "midland-cb-"));
let cb!: typeof import("../lib/custom-books");

before(async () => {
  process.env.MIDLAND_DATA_DIR = dir;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.VERCEL;
  cb = await import("../lib/custom-books");
});

after(() => rmSync(dir, { recursive: true, force: true }));

test("addCustomBook stores a valid book and indexes it by ISBN", async () => {
  const book = await cb.addCustomBook({ name: "Store Book", isbn: "9780143333647", price: "250", qty: "3" });
  assert.equal(book.isbn, "9780143333647");
  assert.equal(book.pricePaise, 25000);
  assert.equal(book.stockQty, 3);

  const map = await cb.getCustomBooksMap();
  assert.equal(map.get("9780143333647")?.name, "Store Book");
  assert.equal(await cb.customBooksCount(), 1);
});

test("addCustomBook rejects an invalid record", async () => {
  await assert.rejects(
    () => cb.addCustomBook({ name: "No ISBN", isbn: "nope", price: "10" }),
    cb.CustomBookError,
  );
});

test("the store file is human-readable rupees JSON", () => {
  const raw = readFileSync(path.join(dir, "custom-books.json"), "utf8");
  const parsed = JSON.parse(raw);
  assert.equal(parsed.version, 1);
  const entry = parsed.books.find((b: { isbn: string }) => b.isbn === "9780143333647");
  assert.equal(entry.price, 250); // rupees, not paise
});

test("addCustomBooksBulk adds new and updates existing in one write", async () => {
  const result = await cb.addCustomBooksBulk([
    { isbn: "9780261102217", name: "Bulk New", pricePaise: 49900, stockQty: 0 },
    { isbn: "9780143333647", name: "Store Book UPDATED", pricePaise: 30000, stockQty: 1 },
  ]);
  assert.equal(result.added, 1);
  assert.equal(result.updated, 1);
  assert.equal(result.total, 2);

  const map = await cb.getCustomBooksMap(true);
  assert.equal(map.get("9780143333647")?.name, "Store Book UPDATED");
  assert.equal(map.get("9780143333647")?.pricePaise, 30000);
});

test("getCustomByIsbn finds a book, returns null for unknown", async () => {
  assert.equal((await cb.getCustomByIsbn("9780261102217"))?.name, "Bulk New");
  assert.equal(await cb.getCustomByIsbn("9999999999999"), null);
});

test("deleteCustomBook removes and reports existence", async () => {
  assert.equal(await cb.deleteCustomBook("9780261102217"), true);
  assert.equal(await cb.deleteCustomBook("9780261102217"), false);
  assert.equal(await cb.customBooksCount(), 1);
});

test("data survives a cache reset (reloads from disk)", async () => {
  cb.__resetCustomBooksCache();
  const map = await cb.getCustomBooksMap();
  assert.equal(map.size, 1);
  assert.equal(map.get("9780143333647")?.name, "Store Book UPDATED");
});
