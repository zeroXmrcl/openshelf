import { constants as fsConstants, promises as fs } from "fs";
import path from "path";

const DATA_ROOT = path.join(process.cwd(), "data");
const EXAMPLE_DIR = path.join(DATA_ROOT, "examples");

/** Persistent data root: `DATA_DIR` env, or `./data` in the repo. JSON + uploads live here. */
export function dataDir(): string {
  const env = process.env.DATA_DIR?.trim();
  return path.resolve(env || DATA_ROOT);
}

export function jsonPath(name: "books.json" | "profile.json"): string {
  return path.join(dataDir(), name);
}

export function uploadsDir(): string {
  return path.join(dataDir(), "uploads");
}

export function assertInside(dir: string, target: string): string {
  const root = path.resolve(dir) + path.sep;
  const resolved = path.resolve(target);
  if (resolved !== path.resolve(dir) && !resolved.startsWith(root)) {
    throw new Error("invalid path");
  }
  return resolved;
}

let ready: Promise<void> | null = null;

/**
 * Create DATA_DIR and seed books.json/profile.json from data/examples only when
 * those runtime files are missing. Existing files are never overwritten.
 */
export function ensureDataDir(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const dest = dataDir();
      await fs.mkdir(dest, { recursive: true });
      await fs.mkdir(uploadsDir(), { recursive: true });
      if (path.resolve(dest) === path.resolve(EXAMPLE_DIR)) return;
      for (const name of ["books.json", "profile.json"] as const) {
        const to = jsonPath(name);
        try {
          await fs.access(to);
          continue;
        } catch {
          /* missing runtime file */
        }
        try {
          await fs.copyFile(path.join(EXAMPLE_DIR, name), to, fsConstants.COPYFILE_EXCL);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "EEXIST") continue;
          /* readers fall back to defaults */
        }
      }
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}
