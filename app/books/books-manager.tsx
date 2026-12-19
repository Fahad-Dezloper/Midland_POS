"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { formatPaise } from "@/lib/money";

type Book = {
  isbn: string;
  name: string;
  pricePaise: number;
  stockQty: number;
};

type UploadResult = {
  added: number;
  updated: number;
  total: number;
  skipped: number;
  duplicatesInFile: number;
  errors: { row: number; reason: string }[];
};

async function fetchBooks(): Promise<Book[]> {
  const res = await fetch("/api/custom-books", { cache: "no-store" });
  if (!res.ok) throw new Error("Could not load books");
  const data: { books?: Book[] } = await res.json();
  return Array.isArray(data.books) ? data.books : [];
}

function upsert(books: Book[], book: Book): Book[] {
  const next = books.filter((b) => b.isbn !== book.isbn);
  next.push(book);
  next.sort((a, b) => a.name.localeCompare(b.name));
  return next;
}

export default function BooksManager() {
  const [books, setBooks] = useState<Book[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Single-add form
  const [name, setName] = useState("");
  const [isbn, setIsbn] = useState("");
  const [price, setPrice] = useState("");
  const [qty, setQty] = useState("");
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formOk, setFormOk] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  // Bulk upload
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadResult, setUploadResult] = useState<UploadResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState("");
  const [deletingIsbn, setDeletingIsbn] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await fetchBooks();
        if (!cancelled) {
          setBooks(data);
          setLoadError(null);
        }
      } catch {
        if (!cancelled) {
          setBooks([]);
          setLoadError("Could not load books.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const reload = async () => {
    try {
      setBooks(await fetchBooks());
      setLoadError(null);
    } catch {
      setLoadError("Could not load books.");
    }
  };

  const addSingle = async (event: React.FormEvent) => {
    event.preventDefault();
    if (adding) return;
    setFormError(null);
    setFormOk(null);
    setAdding(true);
    try {
      const res = await fetch("/api/custom-books", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, isbn, price, qty }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        book?: Book;
        error?: string;
      };
      if (!res.ok || !data.book) {
        setFormError(data.error ?? "Could not save the book.");
        return;
      }
      setBooks((prev) => upsert(prev ?? [], data.book!));
      setFormOk(`Saved “${data.book.name}”. Ready to sell.`);
      setName("");
      setIsbn("");
      setPrice("");
      setQty("");
      nameRef.current?.focus();
    } catch {
      setFormError("Network error. Please try again.");
    } finally {
      setAdding(false);
    }
  };

  const onFileChosen = async (file: File | undefined) => {
    if (!file || uploading) return;
    setUploadError(null);
    setUploadResult(null);
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/custom-books/bulk", {
        method: "POST",
        body: form,
      });
      const data = (await res.json().catch(() => ({}))) as UploadResult & {
        error?: string;
      };
      if (!res.ok) {
        setUploadError(data.error ?? "Upload failed.");
        return;
      }
      setUploadResult(data);
      await reload();
    } catch {
      setUploadError("Network error during upload. Please try again.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const deleteBook = async (book: Book) => {
    if (deletingIsbn) return;
    if (!window.confirm(`Remove “${book.name}” (${book.isbn})?`)) return;
    setDeletingIsbn(book.isbn);
    try {
      const res = await fetch(`/api/custom-books/${encodeURIComponent(book.isbn)}`, {
        method: "DELETE",
      });
      if (res.ok || res.status === 404) {
        setBooks((prev) => (prev ? prev.filter((b) => b.isbn !== book.isbn) : prev));
      }
    } catch {
      // Keep it in the list; the user can retry.
    } finally {
      setDeletingIsbn(null);
    }
  };

  const downloadTemplate = () => {
    const csv =
      "Name,ISBN,Price,Qty\n" +
      "Example Book Title,9780000000001,299,10\n" +
      "Another Title,9780000000002,150,\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "book-upload-template.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const filtered = useMemo(() => {
    if (!books) return null;
    const q = query.trim().toLowerCase();
    if (!q) return books;
    return books.filter(
      (b) => b.name.toLowerCase().includes(q) || b.isbn.includes(q),
    );
  }, [books, query]);

  const inputClass =
    "w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/30";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto pb-4">
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Single add */}
        <section className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-accent">
            Add a book
          </h2>
          <p className="mt-0.5 text-xs text-neutral-500">
            Name, ISBN and price are required. Quantity is optional.
          </p>
          <form onSubmit={addSingle} className="mt-3 grid gap-3">
            <div>
              <label htmlFor="b-name" className="block text-xs font-medium text-neutral-500">
                Name <span className="text-discount">*</span>
              </label>
              <input
                id="b-name"
                ref={nameRef}
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="off"
                maxLength={200}
                placeholder="Book title"
                className={`mt-1 ${inputClass}`}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-1">
                <label htmlFor="b-isbn" className="block text-xs font-medium text-neutral-500">
                  ISBN / barcode <span className="text-discount">*</span>
                </label>
                <input
                  id="b-isbn"
                  value={isbn}
                  onChange={(e) => setIsbn(e.target.value)}
                  autoComplete="off"
                  inputMode="numeric"
                  spellCheck={false}
                  placeholder="9780000000000"
                  className={`mt-1 tnum ${inputClass}`}
                />
              </div>
              <div>
                <label htmlFor="b-price" className="block text-xs font-medium text-neutral-500">
                  Price (₹) <span className="text-discount">*</span>
                </label>
                <input
                  id="b-price"
                  type="number"
                  min={0}
                  step="0.01"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  placeholder="0.00"
                  className={`mt-1 text-right tnum ${inputClass}`}
                />
              </div>
              <div>
                <label htmlFor="b-qty" className="block text-xs font-medium text-neutral-500">
                  Qty (optional)
                </label>
                <input
                  id="b-qty"
                  type="number"
                  min={0}
                  step={1}
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  placeholder="—"
                  className={`mt-1 text-right tnum ${inputClass}`}
                />
              </div>
            </div>

            {formError && (
              <p className="rounded-lg bg-discount/10 px-3 py-2 text-sm text-discount">
                {formError}
              </p>
            )}
            {formOk && (
              <p className="rounded-lg bg-accent/10 px-3 py-2 text-sm text-accent">
                {formOk}
              </p>
            )}

            <button
              type="submit"
              disabled={adding}
              className="justify-self-start rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-accent/90 disabled:opacity-40"
            >
              {adding ? "Saving…" : "Add book"}
            </button>
          </form>
        </section>

        {/* Bulk upload */}
        <section className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-accent">
            Upload Excel / CSV
          </h2>
          <p className="mt-0.5 text-xs text-neutral-500">
            Columns: <b>Name</b>, <b>ISBN</b>, <b>Price</b> (required) and <b>Qty</b> (optional). Accepts .xlsx, .xls or .csv.
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label
              className={`cursor-pointer rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-accent/90 ${
                uploading ? "pointer-events-none opacity-40" : ""
              }`}
            >
              {uploading ? "Uploading…" : "Choose file"}
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.xlsx,.xls,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="hidden"
                onChange={(e) => void onFileChosen(e.target.files?.[0])}
              />
            </label>
            <button
              type="button"
              onClick={downloadTemplate}
              className="rounded-xl border border-accent/40 px-3 py-2 text-sm font-medium text-accent transition hover:bg-accent/5"
            >
              Download template
            </button>
          </div>

          {uploadError && (
            <p className="mt-3 rounded-lg bg-discount/10 px-3 py-2 text-sm text-discount">
              {uploadError}
            </p>
          )}
          {uploadResult && (
            <div className="mt-3 rounded-lg bg-accent/5 px-3 py-2 text-sm">
              <p className="font-medium text-accent">
                {uploadResult.added} added · {uploadResult.updated} updated
                {uploadResult.skipped > 0 && ` · ${uploadResult.skipped} skipped`}
              </p>
              <p className="text-xs text-neutral-500">
                {uploadResult.total} books now in the catalog
                {uploadResult.duplicatesInFile > 0 &&
                  ` · ${uploadResult.duplicatesInFile} duplicate ISBNs in file merged`}
              </p>
              {uploadResult.errors.length > 0 && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-xs text-discount">
                    {uploadResult.skipped} row{uploadResult.skipped === 1 ? "" : "s"} skipped — show first {uploadResult.errors.length}
                  </summary>
                  <ul className="mt-1 max-h-40 overflow-auto text-xs text-neutral-500">
                    {uploadResult.errors.map((e, i) => (
                      <li key={i}>
                        Row {e.row}: {e.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Existing custom books */}
      <section className="flex min-h-0 flex-1 flex-col rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-accent">
            Uploaded books{" "}
            <span className="text-neutral-400">
              ({books === null ? "…" : books.length})
            </span>
          </h2>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by name or ISBN"
            className="w-64 max-w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-sm outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/30"
          />
        </div>

        {loadError && (
          <p className="rounded-lg bg-discount/10 px-3 py-2 text-sm text-discount">
            {loadError}
          </p>
        )}

        <div className="min-h-0 flex-1 overflow-auto">
          {books !== null && books.length === 0 && !loadError && (
            <div className="rounded-xl border border-dashed border-neutral-200 p-8 text-center text-sm text-neutral-400">
              No uploaded books yet. Add one above or upload a sheet.
            </div>
          )}
          {filtered && filtered.length > 0 && (
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="sticky top-0 z-10 bg-neutral-50 text-xs uppercase tracking-wide text-accent">
                  <th className="border border-neutral-200 px-2 py-1.5 text-left font-semibold">ISBN</th>
                  <th className="border border-neutral-200 px-2 py-1.5 text-left font-semibold">Name</th>
                  <th className="w-28 border border-neutral-200 px-2 py-1.5 text-right font-semibold">Price</th>
                  <th className="w-20 border border-neutral-200 px-2 py-1.5 text-right font-semibold">Qty</th>
                  <th className="w-16 border border-neutral-200 px-1 py-1.5" />
                </tr>
              </thead>
              <tbody>
                {filtered.map((b) => (
                  <tr key={b.isbn} className="hover:bg-accent/[0.03]">
                    <td className="border border-neutral-200 px-2 py-1 tnum text-xs text-neutral-500">
                      {b.isbn}
                    </td>
                    <td className="border border-neutral-200 px-2 py-1 font-medium">{b.name}</td>
                    <td className="border border-neutral-200 px-2 py-1 text-right tnum">
                      {formatPaise(b.pricePaise)}
                    </td>
                    <td className="border border-neutral-200 px-2 py-1 text-right tnum text-neutral-500">
                      {b.stockQty || "—"}
                    </td>
                    <td className="border border-neutral-200 px-1 py-1 text-center">
                      <button
                        type="button"
                        onClick={() => void deleteBook(b)}
                        disabled={deletingIsbn === b.isbn}
                        aria-label={`Remove ${b.name}`}
                        className="rounded-md px-2 py-1 text-neutral-400 transition hover:bg-discount/10 hover:text-discount disabled:opacity-40"
                      >
                        {deletingIsbn === b.isbn ? "…" : "✕"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {filtered && filtered.length === 0 && books && books.length > 0 && (
            <div className="p-6 text-center text-sm text-neutral-400">
              No books match “{query}”.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
