import Link from "next/link";

import BooksManager from "./books-manager";

export default function BooksPage() {
  return (
    <main className="mx-auto flex w-full min-h-0 max-w-[1800px] flex-1 flex-col overflow-hidden px-3 py-3 sm:px-5 lg:px-6 xl:px-8 xl:py-5">
      <header className="mb-3 flex shrink-0 items-start justify-between gap-4 xl:mb-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight xl:text-3xl">
            Manage <span className="text-accent">Books</span>
          </h1>
          <p className="mt-0.5 text-xs text-neutral-500 xl:text-sm">
            Add books one by one or upload an Excel/CSV. Uploaded books are sellable instantly by scanning their ISBN.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Link
            href="/"
            className="rounded-xl border border-accent/40 px-3 py-2 text-sm font-medium text-accent transition hover:bg-accent/5"
          >
            Back to till
          </Link>
          <Link
            href="/bills"
            className="rounded-xl border border-neutral-300 px-3 py-2 text-sm font-medium text-neutral-600 transition hover:bg-neutral-100"
          >
            View bills
          </Link>
        </div>
      </header>

      <BooksManager />
    </main>
  );
}
