import assert from "node:assert/strict";
import { test } from "node:test";

import {
  coercePriceToPaise,
  coerceQty,
  detectColumns,
  normalizeBookList,
  normalizeBookRecord,
  parseBookRows,
} from "../lib/book-input";

test("coercePriceToPaise parses rupees in many shapes", () => {
  assert.equal(coercePriceToPaise("299"), 29900);
  assert.equal(coercePriceToPaise(299), 29900);
  assert.equal(coercePriceToPaise("₹1,299.50"), 129950);
  assert.equal(coercePriceToPaise("Rs. 150"), 15000);
  assert.equal(coercePriceToPaise("0"), 0);
  assert.equal(coercePriceToPaise(""), null);
  assert.equal(coercePriceToPaise("   "), null);
  assert.equal(coercePriceToPaise("abc"), null);
  assert.equal(coercePriceToPaise("-5"), null);
  assert.equal(coercePriceToPaise(undefined), null);
  assert.equal(coercePriceToPaise(null), null);
});

test("coerceQty is a whole, non-negative count defaulting to 0", () => {
  assert.equal(coerceQty(""), 0);
  assert.equal(coerceQty(undefined), 0);
  assert.equal(coerceQty("10"), 10);
  assert.equal(coerceQty(3.9), 3);
  assert.equal(coerceQty("-2"), 0);
  assert.equal(coerceQty("abc"), 0);
  assert.equal(coerceQty("1,000"), 1000);
});

test("normalizeBookRecord accepts a valid record", () => {
  const r = normalizeBookRecord({ name: "  The   Hobbit ", isbn: "978-0-261-10221-7", price: "₹499" });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.book.name, "The Hobbit");
    assert.equal(r.book.isbn, "9780261102217");
    assert.equal(r.book.pricePaise, 49900);
    assert.equal(r.book.stockQty, 0);
  }
});

test("normalizeBookRecord keeps an optional quantity", () => {
  const r = normalizeBookRecord({ name: "X", isbn: "9780143333647", price: "200", qty: "7" });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.book.stockQty, 7);
});

test("normalizeBookRecord reports the first missing/invalid field", () => {
  assert.equal(normalizeBookRecord({ isbn: "9780143333647", price: "1" }).ok, false);
  assert.equal(normalizeBookRecord({ name: "A", isbn: "123", price: "1" }).ok, false);
  assert.equal(normalizeBookRecord({ name: "A", isbn: "9780143333647" }).ok, false);
  const bad = normalizeBookRecord({ name: "", isbn: "9780143333647", price: "1" });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /Name/);
});

test("detectColumns maps headers by synonym, case and spacing", () => {
  const a = detectColumns(["Name", "ISBN", "Price", "Qty"]);
  assert.equal(a.ok, true);
  if (a.ok) assert.deepEqual(a.columns, { name: 0, isbn: 1, price: 2, qty: 3 });

  const b = detectColumns(["Title", "Barcode", "MRP Final"]);
  assert.equal(b.ok, true);
  if (b.ok) assert.deepEqual(b.columns, { name: 0, isbn: 1, price: 2, qty: -1 });

  const c = detectColumns([" BOOK NAME ", "isbn13", "Selling Price", "In Stock"]);
  assert.equal(c.ok, true);
  if (c.ok) assert.deepEqual(c.columns, { name: 0, isbn: 1, price: 2, qty: 3 });
});

test("detectColumns fails when a required column is missing", () => {
  const r = detectColumns(["Name", "Price"]);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /isbn/i);
});

test("parseBookRows collects valid rows, errors, and merges duplicates", () => {
  const rows = [
    ["Name", "ISBN", "Price", "Qty"],
    ["Book A", "9780143333647", "100", "5"],
    ["", "9780261102217", "200", ""], // missing name -> error
    ["Book C", "notanisbn", "50", ""], // bad isbn -> error
    ["Book A v2", "9780143333647", "150", "9"], // duplicate ISBN -> last wins
    ["   ", "", "", ""], // blank -> skipped silently
  ];
  const r = parseBookRows(rows);
  assert.equal(r.headerError, undefined);
  assert.equal(r.books.length, 1);
  assert.equal(r.books[0].name, "Book A v2");
  assert.equal(r.books[0].pricePaise, 15000);
  assert.equal(r.books[0].stockQty, 9);
  assert.equal(r.duplicates, 1);
  assert.equal(r.errors.length, 2);
  assert.deepEqual(r.errors.map((e) => e.row).sort(), [3, 4]);
});

test("parseBookRows surfaces a header error for a bad sheet", () => {
  const r = parseBookRows([["foo", "bar"], ["1", "2"]]);
  assert.match(r.headerError ?? "", /Missing required/);
  assert.equal(r.books.length, 0);
});

test("normalizeBookList validates a pre-parsed array", () => {
  const r = normalizeBookList([
    { name: "A", isbn: "9780143333647", price: 100 },
    { name: "B", isbn: "bad", price: 100 },
    { name: "A2", isbn: "9780143333647", price: 120 },
  ]);
  assert.equal(r.books.length, 1);
  assert.equal(r.books[0].name, "A2");
  assert.equal(r.errors.length, 1);
  assert.equal(r.duplicates, 1);
});

test("parseBookRows dedups by normalised ISBN, not by name", () => {
  const rows = [
    ["Name", "ISBN", "Price"],
    ["Clean Code", "9780143333647", "500"],
    ["Clean Code (reprint)", "978-0-14-333364-7", "550"], // same ISBN, hyphenated → merge
    ["Different Book", "9780261102217", "300"], // different ISBN → kept
    ["Clean Code", "9781111111111", "400"], // SAME NAME, different ISBN → kept
  ];
  const r = parseBookRows(rows);
  assert.equal(r.headerError, undefined);
  // 3 distinct ISBNs even though two rows share a name and two share an ISBN.
  assert.equal(r.books.length, 3);
  assert.equal(r.duplicates, 1);
  const byIsbn = new Map(r.books.map((b) => [b.isbn, b]));
  assert.equal(byIsbn.get("9780143333647")?.name, "Clean Code (reprint)"); // last wins
  assert.equal(byIsbn.get("9780143333647")?.pricePaise, 55000);
  assert.equal(byIsbn.get("9780261102217")?.name, "Different Book");
  assert.equal(byIsbn.get("9781111111111")?.name, "Clean Code");
  // No two books share an ISBN.
  assert.equal(new Set(r.books.map((b) => b.isbn)).size, r.books.length);
});
