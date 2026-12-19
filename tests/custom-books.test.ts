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

test("same ISBN never creates a duplicate — it updates in place (dedup is by ISBN, not name)", async () => {
  const before = await cb.customBooksCount();

  // Re-add the existing book with a DIFFERENT name/price and a hyphenated ISBN
  // that normalises to the same key. It must update, not append.
  const updated = await cb.addCustomBook({
    name: "Totally Different Title",
    isbn: "978-0-14-333364-7", // normalises to 9780143333647
    price: "999",
  });
  assert.equal(updated.isbn, "9780143333647");
  assert.equal(await cb.customBooksCount(), before, "count must not grow for a known ISBN");

  const map = await cb.getCustomBooksMap(true);
  assert.equal(map.get("9780143333647")?.name, "Totally Different Title");
  assert.equal(map.get("9780143333647")?.pricePaise, 99900);

  // And the persisted file holds exactly one physical row for that ISBN.
  const parsed = JSON.parse(readFileSync(path.join(dir, "custom-books.json"), "utf8"));
  const rows = parsed.books.filter((b: { isbn: string }) => b.isbn === "9780143333647");
  assert.equal(rows.length, 1);
});

test("two different ISBNs with the SAME name are kept as separate entries", async () => {
  const before = await cb.customBooksCount();
  await cb.addCustomBooksBulk([
    { isbn: "9781111111111", name: "Same Name", pricePaise: 10000, stockQty: 0 },
    { isbn: "9782222222222", name: "Same Name", pricePaise: 20000, stockQty: 0 },
  ]);
  assert.equal(await cb.customBooksCount(), before + 2);
  const map = await cb.getCustomBooksMap(true);
  assert.equal(map.get("9781111111111")?.name, "Same Name");
  assert.equal(map.get("9782222222222")?.name, "Same Name");
});

test("a bulk upload repeating one ISBN collapses to a single entry (last wins)", async () => {
  const before = await cb.customBooksCount();
  const res = await cb.addCustomBooksBulk([
    { isbn: "9783333333333", name: "First", pricePaise: 10000, stockQty: 0 },
    { isbn: "978-3-333-33333-3", name: "Second wins", pricePaise: 15000, stockQty: 0 },
  ]);
  assert.equal(res.added, 1);
  assert.equal(res.updated, 1); // second row matched the first's normalised ISBN
  assert.equal(await cb.customBooksCount(), before + 1);
  const map = await cb.getCustomBooksMap(true);
  assert.equal(map.get("9783333333333")?.name, "Second wins");
  assert.equal(map.get("9783333333333")?.pricePaise, 15000);
});
