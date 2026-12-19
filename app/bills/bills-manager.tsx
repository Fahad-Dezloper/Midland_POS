"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { type BillSource, billSourceLabel } from "@/lib/bill-source";
import { categoryLabel } from "@/lib/categories";
import {
  MAX_DISCOUNT_PERCENT,
  MAX_QTY,
  clampDiscountPercent,
  clampQty,
  formatPaise,
  lineAmounts,
  paiseToRupeesInput,
  parseRupeesToPaise,
} from "@/lib/money";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/payment";
import { type ReceiptBill, downloadReceipt } from "@/lib/receipt";

type Bill = ReceiptBill;

/** A line while it is being edited, with raw draft strings for each field. */
type EditLine = {
  isbn: string;
  name: string;
  category: Bill["lines"][number]["category"];
  qty: number;
  qtyDraft: string;
  unitPricePaise: number;
  priceDraft: string;
  discountPercent: number;
  discountDraft: string;
  /** GST rate for stationery, preserved on edit (not editable here). */
  gstPercent: number | null;
};

type EditState = {
  orderId: string;
  paymentMethod: PaymentMethod;
  lines: EditLine[];
  saving: boolean;
  error: string | null;
};

function toEditLines(bill: Bill): EditLine[] {
  return bill.lines.map((l) => ({
    isbn: l.isbn,
    name: l.name,
    category: l.category,
    qty: l.qty,
    qtyDraft: String(l.qty),
    unitPricePaise: l.unitPricePaise,
    priceDraft: paiseToRupeesInput(l.unitPricePaise),
    discountPercent: l.discountPercent,
    discountDraft: String(l.discountPercent),
    gstPercent: l.gstPercent ?? null,
  }));
}

async function fetchBills(): Promise<Bill[]> {
  const res = await fetch("/api/bills", { cache: "no-store" });
  if (!res.ok) throw new Error("Could not load bills");
  const data: { bills?: Bill[] } = await res.json();
  return Array.isArray(data.bills) ? data.bills : [];
}

/** Local calendar day of a bill as YYYY-MM-DD, so date filters match the
 *  cashier's own timezone rather than UTC. Sorts lexically. */
function localDateKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

type SourceFilter = "all" | BillSource;

function billTotals(lines: { unitPricePaise: number; qty: number; discountPercent: number }[]) {
  let before = 0;
  let discount = 0;
  let units = 0;
  for (const l of lines) {
    const { gross, off } = lineAmounts(l.unitPricePaise, l.qty, l.discountPercent);
    before += gross;
    discount += off;
    units += l.qty;
  }
  return { before, discount, after: before - discount, units };
}

export default function BillsManager() {
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters (all client-side over the already-loaded list).
  // Dates have a draft (what's in the inputs) and an applied value (what the
  // list + export actually use); they commit only when "Apply" is clicked.
  const [fromDraft, setFromDraft] = useState("");
  const [toDraft, setToDraft] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");

  const reload = useCallback(async () => {
    try {
      setBills(await fetchBills());
      setLoadError(null);
    } catch {
      setBills([]);
      setLoadError("Could not load bills.");
    }
  }, []);

  // Load once on mount. State is only touched after the awaited fetch resolves.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await fetchBills();
        if (!cancelled) {
          setBills(data);
          setLoadError(null);
        }
      } catch {
        if (!cancelled) {
          setBills([]);
          setLoadError("Could not load bills.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const startEdit = (bill: Bill) => {
    setNotice(null);
    setEdit({
      orderId: bill.orderId,
      paymentMethod: bill.paymentMethod,
      lines: toEditLines(bill),
      saving: false,
      error: null,
    });
  };

  const cancelEdit = () => setEdit(null);

  /**
   * Downloads the currently filtered bills as one CSV via the server export
   * endpoint. The applied date range is sent as inclusive epoch-ms bounds
   * computed in the browser's timezone, so the file matches the on-screen list
   * exactly (independent of the server's timezone).
   */
  const downloadFiltered = () => {
    const params = new URLSearchParams();
    if (sourceFilter !== "all") params.set("source", sourceFilter);
    if (fromDate) {
      params.set("from", String(new Date(`${fromDate}T00:00:00`).getTime()));
    }
    if (toDate) {
      params.set("to", String(new Date(`${toDate}T23:59:59.999`).getTime()));
    }
    const qs = params.toString();
    const anchor = document.createElement("a");
    anchor.href = qs ? `/api/bills/export?${qs}` : "/api/bills/export";
    anchor.download = "";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  const patchEditLine = (index: number, patch: (line: EditLine) => EditLine) => {
    setEdit((current) =>
      current
        ? {
            ...current,
            lines: current.lines.map((l, i) => (i === index ? patch(l) : l)),
          }
        : current,
    );
  };

  const editPreview = useMemo(
    () => (edit ? billTotals(edit.lines) : null),
    [edit],
  );

  const saveEdit = async () => {
    if (!edit || edit.saving) return;
    if (edit.lines.length === 0) {
      setEdit({ ...edit, error: "A bill needs at least one line." });
      return;
    }

    setEdit({ ...edit, saving: true, error: null });
    try {
      const res = await fetch(`/api/bills/${encodeURIComponent(edit.orderId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paymentMethod: edit.paymentMethod,
          lines: edit.lines.map((l) => ({
            isbn: l.isbn,
            name: l.name,
            category: l.category,
            qty: l.qty,
            unitPricePaise: l.unitPricePaise,
            discountPercent: l.discountPercent,
            gstPercent: l.gstPercent,
          })),
        }),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setEdit((c) =>
          c ? { ...c, saving: false, error: data.error ?? "Could not save." } : c,
        );
        return;
      }

      const updated: Bill = await res.json();
      setBills((current) =>
        current
          ? current.map((b) => (b.orderId === updated.orderId ? updated : b))
          : current,
      );
      setEdit(null);
      setNotice(`Bill ${updated.orderId} updated.`);
    } catch {
      setEdit((c) =>
        c ? { ...c, saving: false, error: "Network error. Try again." } : c,
      );
    }
  };

  const deleteBill = async (orderId: string) => {
    if (deletingId) return;
    if (!window.confirm(`Delete bill ${orderId}? This cannot be undone.`)) return;

    setDeletingId(orderId);
    setNotice(null);
    try {
      const res = await fetch(`/api/bills/${encodeURIComponent(orderId)}`, {
        method: "DELETE",
      });
      if (!res.ok && res.status !== 404) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setNotice(data.error ?? "Could not delete the bill.");
        return;
      }
      setBills((current) =>
        current ? current.filter((b) => b.orderId !== orderId) : current,
      );
      if (edit?.orderId === orderId) setEdit(null);
      setNotice(`Bill ${orderId} deleted.`);
    } catch {
      setNotice("Network error. Try again.");
    } finally {
      setDeletingId(null);
    }
  };

  const filteredBills = useMemo(() => {
    if (!bills) return null;
    return bills.filter((b) => {
      const src = b.source ?? "store";
      if (sourceFilter !== "all" && src !== sourceFilter) return false;
      if (fromDate || toDate) {
        const key = localDateKey(b.soldAt);
        if (fromDate && key < fromDate) return false;
        if (toDate && key > toDate) return false;
      }
      return true;
    });
  }, [bills, sourceFilter, fromDate, toDate]);

  const filtersActive =
    sourceFilter !== "all" || fromDate !== "" || toDate !== "";

  // Drafted dates that haven't been applied yet.
  const datesPending = fromDraft !== fromDate || toDraft !== toDate;

  const applyDates = () => {
    setFromDate(fromDraft);
    setToDate(toDraft);
  };

  const clearFilters = () => {
    setSourceFilter("all");
    setFromDraft("");
    setToDraft("");
    setFromDate("");
    setToDate("");
  };

  const grandTotal = useMemo(
    () =>
      filteredBills ? filteredBills.reduce((s, b) => s + b.totals.afterPaise, 0) : 0,
    [filteredBills],
  );

  const fieldClass =
    "w-full rounded-md border border-neutral-300 bg-white px-2 py-1 text-right tnum outline-none transition focus:border-accent focus:bg-accent/5 focus:ring-2 focus:ring-accent/30";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-neutral-500">
          {bills === null
            ? "Loading…"
            : `${filteredBills?.length ?? 0}${
                filtersActive ? ` of ${bills.length}` : ""
              } bill${
                (filteredBills?.length ?? 0) === 1 ? "" : "s"
              } · ${formatPaise(grandTotal)} total`}
        </div>
        <div className="flex items-center gap-3">
          {notice && <span className="text-sm text-neutral-500">{notice}</span>}
          <button
            type="button"
            onClick={downloadFiltered}
            disabled={!filteredBills || filteredBills.length === 0}
            title={
              filtersActive
                ? "Download the filtered bills as Excel/CSV"
                : "Download all bills as Excel/CSV"
            }
            className="rounded-lg border border-accent/40 px-3 py-1.5 text-sm font-medium text-accent transition hover:bg-accent/5 disabled:opacity-40"
          >
            {filtersActive ? "Download Excel (filtered)" : "Download Excel"}
          </button>
          <button
            type="button"
            onClick={() => void reload()}
            className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm text-neutral-600 transition hover:bg-neutral-100"
          >
            Refresh
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex shrink-0 flex-wrap items-center gap-3 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-medium uppercase tracking-wide text-neutral-500">
            Source
          </span>
          {(
            [
              ["all", "All"],
              ["store", "Store"],
              ["event", "Event"],
            ] as const
          ).map(([value, label]) => {
            const selected = sourceFilter === value;
            const isEvent = value === "event";
            return (
              <button
                key={value}
                type="button"
                onClick={() => setSourceFilter(value)}
                className={`rounded-lg border-2 px-3 py-1 text-sm font-medium transition ${
                  selected
                    ? isEvent
                      ? "border-discount bg-discount text-white"
                      : "border-accent bg-accent text-white"
                    : "border-neutral-200 bg-white text-neutral-600 hover:border-accent/40"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <label
            htmlFor="from-date"
            className="text-xs font-medium uppercase tracking-wide text-neutral-500"
          >
            From
          </label>
          <input
            id="from-date"
            type="date"
            value={fromDraft}
            max={toDraft || undefined}
            onChange={(e) => setFromDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") applyDates();
            }}
            className="rounded-lg border border-neutral-300 bg-white px-2 py-1 text-sm tnum outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/30"
          />
          <label
            htmlFor="to-date"
            className="text-xs font-medium uppercase tracking-wide text-neutral-500"
          >
            To
          </label>
          <input
            id="to-date"
            type="date"
            value={toDraft}
            min={fromDraft || undefined}
            onChange={(e) => setToDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") applyDates();
            }}
            className="rounded-lg border border-neutral-300 bg-white px-2 py-1 text-sm tnum outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/30"
          />
          <button
            type="button"
            onClick={applyDates}
            disabled={!datesPending}
            className="rounded-lg border-2 border-accent bg-accent px-3 py-1 text-sm font-medium text-white transition hover:bg-accent/90 disabled:cursor-default disabled:border-neutral-200 disabled:bg-neutral-200 disabled:text-neutral-400"
          >
            Apply
          </button>
          {datesPending && (
            <span className="text-xs text-neutral-400">not applied yet</span>
          )}
        </div>

        {filtersActive && (
          <button
            type="button"
            onClick={clearFilters}
            className="rounded-lg border border-neutral-300 px-3 py-1 text-sm text-neutral-600 transition hover:bg-neutral-100"
          >
            Clear filters
          </button>
        )}
      </div>

      {loadError && (
        <p className="shrink-0 rounded-lg bg-discount/10 px-3 py-2 text-sm text-discount">
          {loadError}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        {bills && bills.length === 0 && !loadError && (
          <div className="rounded-2xl border border-neutral-200 bg-white p-10 text-center text-neutral-400">
            No bills yet.
          </div>
        )}

        {bills &&
          bills.length > 0 &&
          filteredBills &&
          filteredBills.length === 0 && (
            <div className="rounded-2xl border border-neutral-200 bg-white p-10 text-center text-neutral-400">
              No bills match these filters.
            </div>
          )}

        <ul className="flex flex-col gap-3">
          {filteredBills?.map((bill) => {
            const isEditing = edit?.orderId === bill.orderId;
            return (
              <li
                key={bill.orderId}
                className="rounded-2xl border border-neutral-200 bg-white shadow-sm"
              >
                {/* Header row */}
                <div className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="tnum text-sm font-semibold text-accent">
                        {bill.orderId}
                      </span>
                      {(bill.source ?? "store") === "event" && (
                        <span className="rounded-full bg-discount/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-discount">
                          {billSourceLabel("event")}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-neutral-500">
                      {new Date(bill.soldAt).toLocaleString("en-IN", {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                      {bill.updatedAt && " · edited"}
                      {" · "}
                      {bill.paymentMethod}
                      {" · "}
                      {bill.totals.units} item{bill.totals.units === 1 ? "" : "s"}
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <div className="tnum text-lg font-bold text-accent">
                      {formatPaise(bill.totals.afterPaise)}
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => downloadReceipt(bill)}
                        className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm text-neutral-600 transition hover:bg-neutral-100"
                      >
                        Receipt
                      </button>
                      <button
                        type="button"
                        onClick={() => (isEditing ? cancelEdit() : startEdit(bill))}
                        className="rounded-lg border border-accent/40 px-3 py-1.5 text-sm font-medium text-accent transition hover:bg-accent/5"
                      >
                        {isEditing ? "Close" : "Edit"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteBill(bill.orderId)}
                        disabled={deletingId === bill.orderId}
                        className="rounded-lg border border-discount/40 px-3 py-1.5 text-sm font-medium text-discount transition hover:bg-discount/10 disabled:opacity-40"
                      >
                        {deletingId === bill.orderId ? "Deleting…" : "Delete"}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Read-only line summary when not editing */}
                {!isEditing && (
                  <div className="border-t border-neutral-100 px-4 py-2">
                    <ul className="text-sm text-neutral-600">
                      {bill.lines.map((l, i) => (
                        <li
                          key={`${l.isbn}-${i}`}
                          className="flex justify-between gap-4 py-0.5"
                        >
                          <span className="min-w-0 truncate">
                            {l.qty} × {l.name}
                            {l.discountPercent > 0 && (
                              <span className="text-discount">
                                {" "}
                                (−{l.discountPercent}%)
                              </span>
                            )}
                            {l.gstPercent != null && (
                              <span className="text-accent">
                                {" "}
                                · GST {l.gstPercent}%
                              </span>
                            )}
                          </span>
                          <span className="tnum shrink-0">
                            {formatPaise(l.netPaise)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Editor */}
                {isEditing && edit && (
                  <div className="border-t border-neutral-100 p-4">
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[720px] border-collapse text-sm">
                        <thead>
                          <tr className="text-xs uppercase tracking-wide text-accent">
                            <th className="border border-neutral-300 px-2 py-1.5 text-left font-semibold">
                              Item
                            </th>
                            <th className="w-20 border border-neutral-300 px-2 py-1.5 text-center font-semibold">
                              Qty
                            </th>
                            <th className="w-28 border border-neutral-300 px-2 py-1.5 text-right font-semibold">
                              Price
                            </th>
                            <th className="w-24 border border-neutral-300 px-2 py-1.5 text-right font-semibold text-discount">
                              Disc %
                            </th>
                            <th className="w-32 border border-neutral-300 px-2 py-1.5 text-right font-semibold">
                              Line total
                            </th>
                            <th className="w-10 border border-neutral-300 px-1 py-1.5" />
                          </tr>
                        </thead>
                        <tbody>
                          {edit.lines.map((l, i) => {
                            const { net } = lineAmounts(
                              l.unitPricePaise,
                              l.qty,
                              l.discountPercent,
                            );
                            return (
                              <tr key={`${l.isbn}-${i}`} className="align-top">
                                <td className="border border-neutral-200 px-2 py-1">
                                  <div className="font-medium">{l.name}</div>
                                  <div className="tnum text-xs text-neutral-400">
                                    {l.isbn || "—"} · {categoryLabel(l.category)}
                                  </div>
                                </td>
                                <td className="border border-neutral-200 px-1.5 py-1">
                                  <input
                                    type="number"
                                    min={1}
                                    max={MAX_QTY}
                                    step={1}
                                    value={l.qtyDraft}
                                    onChange={(e) =>
                                      patchEditLine(i, (line) => ({
                                        ...line,
                                        qtyDraft: e.target.value,
                                        qty:
                                          e.target.value.trim() === ""
                                            ? 1
                                            : clampQty(Number(e.target.value)),
                                      }))
                                    }
                                    onFocus={(e) => e.currentTarget.select()}
                                    onBlur={() =>
                                      patchEditLine(i, (line) => ({
                                        ...line,
                                        qtyDraft: String(line.qty),
                                      }))
                                    }
                                    className={`${fieldClass} text-center`}
                                  />
                                </td>
                                <td className="border border-neutral-200 px-1.5 py-1">
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    value={l.priceDraft}
                                    onChange={(e) =>
                                      patchEditLine(i, (line) => ({
                                        ...line,
                                        priceDraft: e.target.value,
                                        unitPricePaise: parseRupeesToPaise(
                                          e.target.value,
                                        ),
                                      }))
                                    }
                                    onFocus={(e) => e.currentTarget.select()}
                                    onBlur={() =>
                                      patchEditLine(i, (line) => ({
                                        ...line,
                                        priceDraft: paiseToRupeesInput(
                                          line.unitPricePaise,
                                        ),
                                      }))
                                    }
                                    className={fieldClass}
                                  />
                                </td>
                                <td className="border border-neutral-200 px-1.5 py-1">
                                  <input
                                    type="number"
                                    min={0}
                                    max={MAX_DISCOUNT_PERCENT}
                                    step="0.5"
                                    value={l.discountDraft}
                                    onChange={(e) =>
                                      patchEditLine(i, (line) => ({
                                        ...line,
                                        discountDraft: e.target.value,
                                        discountPercent: clampDiscountPercent(
                                          e.target.value.trim() === ""
                                            ? 0
                                            : Number(e.target.value),
                                        ),
                                      }))
                                    }
                                    onFocus={(e) => e.currentTarget.select()}
                                    onBlur={() =>
                                      patchEditLine(i, (line) => ({
                                        ...line,
                                        discountDraft: String(line.discountPercent),
                                      }))
                                    }
                                    className={fieldClass}
                                  />
                                </td>
                                <td className="border border-neutral-200 px-2 py-1 text-right tnum font-semibold">
                                  {formatPaise(net)}
                                </td>
                                <td className="border border-neutral-200 px-1 text-center align-middle">
                                  <button
                                    type="button"
                                    aria-label={`Remove ${l.name}`}
                                    onClick={() =>
                                      setEdit((c) =>
                                        c
                                          ? {
                                              ...c,
                                              lines: c.lines.filter(
                                                (_, j) => j !== i,
                                              ),
                                            }
                                          : c,
                                      )
                                    }
                                    className="rounded-md px-2 py-1 text-neutral-400 transition hover:bg-discount/10 hover:text-discount"
                                  >
                                    ✕
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
                      <div>
                        <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500">
                          Payment method
                        </label>
                        <div className="mt-1 flex gap-1.5">
                          {PAYMENT_METHODS.map((method) => (
                            <button
                              key={method}
                              type="button"
                              onClick={() =>
                                setEdit((c) =>
                                  c ? { ...c, paymentMethod: method } : c,
                                )
                              }
                              className={`rounded-lg border-2 px-3 py-1.5 text-sm font-medium transition ${
                                edit.paymentMethod === method
                                  ? "border-accent bg-accent text-white"
                                  : "border-neutral-200 text-neutral-600 hover:border-accent/40"
                              }`}
                            >
                              {method}
                            </button>
                          ))}
                        </div>
                      </div>

                      {editPreview && (
                        <div className="text-right text-sm">
                          <div className="text-neutral-500">
                            Before {formatPaise(editPreview.before)} · Discount{" "}
                            <span className="text-discount">
                              −{formatPaise(editPreview.discount)}
                            </span>
                          </div>
                          <div className="tnum text-xl font-bold text-accent">
                            {formatPaise(editPreview.after)}
                          </div>
                        </div>
                      )}
                    </div>

                    {edit.error && (
                      <p className="mt-3 rounded-lg bg-discount/10 px-3 py-2 text-sm text-discount">
                        {edit.error}
                      </p>
                    )}

                    <div className="mt-3 flex gap-2">
                      <button
                        type="button"
                        onClick={() => void saveEdit()}
                        disabled={edit.saving || edit.lines.length === 0}
                        className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-accent/90 disabled:opacity-40"
                      >
                        {edit.saving ? "Saving…" : "Save changes"}
                      </button>
                      <button
                        type="button"
                        onClick={cancelEdit}
                        className="rounded-xl border border-neutral-300 px-4 py-2 text-sm text-neutral-600 transition hover:bg-neutral-100"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
