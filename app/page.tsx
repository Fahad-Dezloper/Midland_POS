import Link from "next/link";

import { catalogSize } from "@/lib/catalog";
import SaleTerminal from "./sale-terminal";

export default async function Home() {
  const size = await catalogSize();

  return (
    <main className="mx-auto flex w-full min-h-0 max-w-[1800px] flex-1 flex-col overflow-hidden px-3 py-3 sm:px-5 lg:px-6 xl:px-8 xl:py-5">
      <header className="mb-3 flex shrink-0 items-start justify-between gap-4 xl:mb-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight xl:text-3xl">
            Midland <span className="text-accent">Sales Report</span>
          </h1>
          <p className="mt-0.5 text-xs text-neutral-500 xl:text-sm">
            Scan a title, set the quantity and discount, then complete the sale.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Link
            href="/books"
            className="rounded-xl border border-accent/40 px-3 py-2 text-sm font-medium text-accent transition hover:bg-accent/5"
          >
            Manage books
          </Link>
          <Link
            href="/bills"
            className="rounded-xl border border-accent/40 px-3 py-2 text-sm font-medium text-accent transition hover:bg-accent/5"
          >
            View bills
          </Link>
        </div>
      </header>

      <SaleTerminal catalogSize={size} />
    </main>
  );
}
