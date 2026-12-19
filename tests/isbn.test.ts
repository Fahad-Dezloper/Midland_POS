import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeIsbn, normalizeQuery } from "../lib/isbn";

test("normalizeIsbn strips separators and keeps the digits", () => {
  assert.equal(normalizeIsbn("978-0-261-10221-7"), "9780261102217");
  assert.equal(normalizeIsbn("9780261102217"), "9780261102217");
  assert.equal(normalizeIsbn(" 9780261102217 "), "9780261102217");
  assert.equal(normalizeIsbn("014333364x"), "014333364X"); // trailing check digit uppercased
});

test("normalizeIsbn rejects implausible input", () => {
  assert.equal(normalizeIsbn("123"), null);
  assert.equal(normalizeIsbn(""), null);
  assert.equal(normalizeIsbn("not-an-isbn"), null);
  assert.equal(normalizeIsbn("x".repeat(40)), null);
});

test("normalizeQuery trims, caps and strips control chars", () => {
  assert.equal(normalizeQuery("  hello  "), "hello");
  assert.equal(normalizeQuery("a\u0000b"), "ab");
  assert.equal(normalizeQuery("x".repeat(100)).length, 64);
});
