import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * A tiny, durable, single-document JSON store with a pluggable backend — the
 * same design the bills store uses, factored out so the custom-books store gets
 * the identical durability guarantees:
 *
 *  - Local / writable disk → an atomic file under `data/` (temp file + rename,
 *    so a crash mid-write can never leave a half-written file).
 *  - Vercel (read-only FS) → Vercel Blob, selected automatically when
 *    `BLOB_READ_WRITE_TOKEN` is set.
 *
 * Reads distinguish "absent" (→ null, an empty store) from a real error
 * (→ thrown), so a transient failure can never be mistaken for "no data" and
 * overwrite good data with nothing.
 */

if (typeof window !== "undefined") {
  throw new Error("lib/json-store.ts must never be imported into client code");
}

const DATA_DIR = process.env.MIDLAND_DATA_DIR
  ? path.resolve(process.env.MIDLAND_DATA_DIR)
  : path.join(process.cwd(), "data");

export type JsonStore = {
  /** The stored string, or null when nothing has been written yet. */
  read(): Promise<string | null>;
  write(content: string): Promise<void>;
  /** Preserve an unparseable document for forensics; best effort. */
  backupCorrupt(content: string): Promise<void>;
};

let tmpCounter = 0;

async function ensureDir() {
  if (!existsSync(DATA_DIR)) await mkdir(DATA_DIR, { recursive: true });
}

async function atomicWrite(target: string, contents: string) {
  await ensureDir();
  const tmp = `${target}.tmp-${process.pid}-${tmpCounter++}`;
  await writeFile(tmp, contents, "utf8");
  await rename(tmp, target);
}

function createFsStore(fileName: string): JsonStore {
  const file = path.join(DATA_DIR, fileName);
  return {
    async read() {
      if (!existsSync(file)) return null;
      return readFile(file, "utf8");
    },
    async write(content) {
      await atomicWrite(file, content);
    },
    async backupCorrupt(content) {
      try {
        await atomicWrite(`${file}.corrupt-${Date.now()}`, content);
      } catch {
        // Best effort.
      }
    },
  };
}

function createBlobStore(blobBase: string): JsonStore {
  const isCorrupt = (pathname: string) => pathname.includes("corrupt");
  const privatePath = `${blobBase}.json`;
  const access: "public" | "private" =
    process.env.BLOB_ACCESS === "private" ? "private" : "public";

  return {
    async read() {
      const { list, get } = await import("@vercel/blob");
      if (access === "private") {
        const result = await get(privatePath, { access: "private", useCache: false });
        if (!result || result.statusCode !== 200 || !result.stream) return null;
        return new Response(result.stream).text();
      }
      const { blobs } = await list({ prefix: blobBase });
      const versions = blobs
        .filter((b) => !isCorrupt(b.pathname))
        .sort((a, b) => (a.uploadedAt < b.uploadedAt ? 1 : -1));
      if (versions.length === 0) return null;
      const res = await fetch(versions[0].url, { cache: "no-store" });
      if (!res.ok) throw new Error(`Blob fetch failed: ${res.status}`);
      return res.text();
    },
    async write(content) {
      const { list, put, del } = await import("@vercel/blob");
      if (access === "private") {
        await put(privatePath, content, {
          access: "private",
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: "application/json",
        });
        return;
      }
      const created = await put(`${blobBase}.json`, content, {
        access: "public",
        addRandomSuffix: true,
        contentType: "application/json",
      });
      try {
        const { blobs } = await list({ prefix: blobBase });
        const stale = blobs.filter(
          (b) => b.url !== created.url && !isCorrupt(b.pathname),
        );
        if (stale.length > 0) await del(stale.map((b) => b.url));
      } catch {
        // Leaving an old version behind is harmless — reads take the newest.
      }
    },
    async backupCorrupt(content) {
      try {
        const { put } = await import("@vercel/blob");
        await put(`${blobBase}.corrupt-${Date.now()}.json`, content, {
          access,
          addRandomSuffix: true,
          contentType: "application/json",
        });
      } catch {
        // Best effort.
      }
    },
  };
}

/** Picks the filesystem or Blob backend, matching how the bills store decides. */
export function createJsonStore(opts: {
  fileName: string;
  blobBase: string;
}): JsonStore {
  return process.env.BLOB_READ_WRITE_TOKEN
    ? createBlobStore(opts.blobBase)
    : createFsStore(opts.fileName);
}
