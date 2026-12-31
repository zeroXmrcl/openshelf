import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const TOKEN = "test-admin-token-32chars-ok";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const CACHED_FILE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00]);
const EXTERNAL_SOURCE = "https://covers.example.net/cached.jpg";

const FIXTURE_BOOKS = [
  {
    id: "local-cover",
    title: "Local Cover",
    author: "Ada Writer",
    status: "reading_list",
    finishedAt: null,
    pages: 10,
    language: "English",
    themes: [],
    owned: false,
    isbn: null,
    coverUrl: "/covers/example.jpg",
    spineColor: "#3b4a3f",
    rating: null,
    thoughts: "",
    quotes: [],
    addedAt: "2026-01-01",
    backText: "",
    backCoverUrl: null,
  },
  {
    id: "cached-cover",
    title: "Cached Cover",
    author: "Bea Writer",
    status: "reading_list",
    finishedAt: null,
    pages: 10,
    language: "English",
    themes: [],
    owned: false,
    isbn: null,
    coverUrl: EXTERNAL_SOURCE,
    spineColor: "#5a2f2a",
    rating: null,
    thoughts: "",
    quotes: [],
    addedAt: "2026-01-02",
    backText: "",
    backCoverUrl: null,
  },
  {
    id: "bad-path",
    title: "Bad Path",
    author: "Chi Writer",
    status: "reading_list",
    finishedAt: null,
    pages: 10,
    language: "English",
    themes: [],
    owned: false,
    isbn: null,
    coverUrl: "/admin",
    spineColor: "#2b2b2e",
    rating: null,
    thoughts: "",
    quotes: [],
    addedAt: "2026-01-03",
    backText: "",
    backCoverUrl: null,
  },
  {
    id: "nat64-cover",
    title: "NAT64 Cover",
    author: "Dee Writer",
    status: "reading_list",
    finishedAt: null,
    pages: 10,
    language: "English",
    themes: [],
    owned: false,
    isbn: null,
    coverUrl: "http://[64:ff9b::7f00:1]/cover.jpg",
    spineColor: "#2b2b2e",
    rating: null,
    thoughts: "",
    quotes: [],
    addedAt: "2026-01-04",
    backText: "",
    backCoverUrl: null,
  },
];

let child;
let base;
let origin;
let dataDir;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on("error", reject);
  });
}

async function waitForReady(url) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(url + "/api/public/books");
      if (res.ok) return;
    } catch {
      /* server not up yet */
    }
    await delay(250);
  }
  throw new Error("server did not become ready");
}

async function stopServer() {
  if (!child || child.killed) return;
  const pid = child.pid;
  try {
    if (pid) process.kill(-pid, "SIGTERM");
  } catch {
    try { child.kill("SIGTERM"); } catch { /* already gone */ }
  }
  const exited = await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    delay(3000).then(() => "timeout"),
  ]);
  if (exited === "timeout" && pid) {
    try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ }
  }
}

async function req(urlPath, { method = "GET", headers = {}, body } = {}) {
  return fetch(base + urlPath, { method, headers, body, redirect: "manual" });
}

function cacheKey(bookId, source) {
  return createHash("sha256").update(bookId + "\0" + source).digest("hex");
}

before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), "books-covers-"));
  await mkdir(path.join(dataDir, "uploads"), { recursive: true });
  await writeFile(path.join(dataDir, "uploads", CACHED_FILE), JPEG);
  await writeFile(path.join(dataDir, "books.json"), JSON.stringify(FIXTURE_BOOKS, null, 2) + "\n");
  await writeFile(
    path.join(dataDir, "profile.json"),
    await readFile(path.join(ROOT, "data", "examples", "profile.json"), "utf8")
  );
  await writeFile(
    path.join(dataDir, "cover-cache.json"),
    JSON.stringify({
      [cacheKey("cached-cover", EXTERNAL_SOURCE)]: {
        source: EXTERNAL_SOURCE,
        local: "/uploads/" + CACHED_FILE,
        failedAt: null,
      },
    }, null, 2) + "\n"
  );

  const port = await freePort();
  origin = "http://127.0.0.1:" + port;
  base = origin;
  child = spawn(process.execPath, [NEXT_BIN, "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: ROOT,
    detached: true,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PUBLIC_ORIGIN: origin,
      MCP_API_TOKEN: TOKEN,
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.resume();
  child.stderr.resume();
  await waitForReady(base);
});

after(async () => {
  await stopServer();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

describe("cached and restricted public covers", () => {
  test("an existing external cover is served from the local cache", async () => {
    const books = await req("/api/public/books");
    assert.equal(books.status, 200);
    const body = await books.json();
    const cached = body.books.find((b) => b.id === "cached-cover");
    assert.equal(cached.coverUrl, origin + "/uploads/" + CACHED_FILE);

    const first = await req("/api/public/covers/cached-cover");
    const second = await req("/api/public/covers/cached-cover");
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.match(first.headers.get("content-type") ?? "", /image\/jpeg/);
    const bytes = Buffer.from(await first.arrayBuffer());
    assert.equal(bytes.subarray(0, 3).toString("hex"), "ffd8ff");
  });

  test("relative cover paths outside /covers and /uploads are rejected", async () => {
    const books = await req("/api/public/books");
    const body = await books.json();
    const bad = body.books.find((b) => b.id === "bad-path");
    assert.equal(bad.coverUrl, null);

    const proxy = await req("/api/public/covers/bad-path");
    assert.equal(proxy.status, 404);
    assert.equal(proxy.headers.get("location"), null);
  });

  test("NAT64 and other non-public cover addresses are not fetched", async () => {
    const books = await req("/api/public/books");
    const body = await books.json();
    const nat = body.books.find((b) => b.id === "nat64-cover");
    assert.equal(nat.coverUrl, null);
    const proxy = await req("/api/public/covers/nat64-cover");
    assert.equal(proxy.status, 404);
  });
});

describe("saving books stores covers locally", () => {
  test("admin rejects a private external cover URL", async () => {
    const res = await req("/api/admin/books", {
      method: "POST",
      headers: {
        authorization: "Bearer " + TOKEN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        title: "Private Cover",
        author: "Eve Writer",
        coverUrl: "http://127.0.0.1/secret.jpg",
      }),
    });
    assert.equal(res.status, 400);
  });

  test("admin keeps an allowlisted local cover path", async () => {
    const res = await req("/api/admin/books", {
      method: "POST",
      headers: {
        authorization: "Bearer " + TOKEN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        id: "saved-local-cover",
        title: "Saved Local Cover",
        author: "Fay Writer",
        coverUrl: "/covers/example.jpg",
      }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.book.coverUrl, "/covers/example.jpg");
  });

  test("MCP rejects a private external cover URL", async () => {
    const res = await req("/api/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer " + TOKEN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "add_book",
          arguments: {
            title: "MCP Private Cover",
            author: "Gus Writer",
            coverUrl: "http://169.254.169.254/latest/meta-data",
          },
        },
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.result.isError, true);
  });

  test("admin rejects a relative cover path outside /covers and /uploads", async () => {
    const res = await req("/api/admin/books", {
      method: "PUT",
      headers: {
        authorization: "Bearer " + TOKEN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        id: "local-cover",
        coverUrl: "/admin",
      }),
    });
    assert.equal(res.status, 400);
  });
});
