import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const ALLOWED_FIELDS = [
  "id",
  "title",
  "author",
  "status",
  "finishedAt",
  "pages",
  "language",
  "themes",
  "coverUrl",
  "spineColor",
  "rating",
  "originalOrder",
];
const PRIVATE_FIELDS = [
  "thoughts",
  "quotes",
  "owned",
  "isbn",
  "backText",
  "backCoverUrl",
  "addedAt",
];
const PRIVATE_MARKERS = [
  "SECRET_THOUGHTS_SHOULD_NOT_LEAK",
  "SECRET_QUOTE_SHOULD_NOT_LEAK",
  "SECRET_BACK_TEXT_SHOULD_NOT_LEAK",
  "978-3-947726-00-4",
];

const FIXTURE_BOOKS = [
  {
    id: "alpha-book",
    title: "Alpha Book",
    author: "Ada Writer",
    status: "reading_list",
    finishedAt: null,
    pages: 111,
    language: "English",
    themes: ["Mindset"],
    owned: true,
    isbn: "978-3-947726-00-4",
    coverUrl: "/covers/example.jpg",
    spineColor: "#3b4a3f",
    rating: 4,
    thoughts: "SECRET_THOUGHTS_SHOULD_NOT_LEAK",
    quotes: [{ text: "SECRET_QUOTE_SHOULD_NOT_LEAK", page: 12 }],
    addedAt: "2026-01-01",
    backText: "SECRET_BACK_TEXT_SHOULD_NOT_LEAK",
    backCoverUrl: "/covers/example.jpg",
  },
  {
    id: "bravo-book",
    title: "Bravo Book",
    author: "Bea Writer",
    status: "reading",
    finishedAt: null,
    pages: null,
    language: "German",
    themes: ["History"],
    owned: false,
    isbn: null,
    coverUrl: "http://127.0.0.1/bravo.jpg",
    spineColor: "#5a2f2a",
    rating: null,
    thoughts: "SECRET_THOUGHTS_SHOULD_NOT_LEAK",
    quotes: [],
    addedAt: "2026-01-02",
    backText: "SECRET_BACK_TEXT_SHOULD_NOT_LEAK",
    backCoverUrl: null,
  },
  {
    id: "charlie-book",
    title: "Charlie Book",
    author: "Chi Writer",
    status: "read",
    finishedAt: "2026-12-19",
    pages: 256,
    language: "English",
    themes: ["Finance & Business", "Mindset"],
    owned: true,
    isbn: null,
    coverUrl: "http://localhost:3000/covers/example.jpg",
    spineColor: "#2b2b2e",
    rating: 5,
    thoughts: "",
    quotes: [],
    addedAt: "2026-01-03",
    backText: "",
    backCoverUrl: null,
  },
];

let child;
let base;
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

before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), "books-public-"));
  await mkdir(path.join(dataDir, "uploads"), { recursive: true });

  await writeFile(
    path.join(dataDir, "profile.json"),
    await readFile(path.join(ROOT, "data", "examples", "profile.json"), "utf8")
  );

  const port = await freePort();
  base = "http://127.0.0.1:" + port;
  // Absolute cover URL on this site's own origin must be treated as a local cover.
  for (const b of FIXTURE_BOOKS) {
    if (b.coverUrl === "http://localhost:3000/covers/example.jpg") b.coverUrl = base + "/covers/example.jpg";
  }
  await writeFile(path.join(dataDir, "books.json"), JSON.stringify(FIXTURE_BOOKS, null, 2) + "\n");
  child = spawn(process.execPath, [NEXT_BIN, "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: ROOT,
    detached: true,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PUBLIC_ORIGIN: base,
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

describe("GET /api/public/books", () => {
  test("returns publicly displayed books without authentication", async () => {
    const res = await req("/api/public/books");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /application\/json/i);
    const body = await res.json();
    assert.equal(typeof body, "object");
    assert.ok(body && !Array.isArray(body));
    assert.deepEqual(Object.keys(body), ["books"]);
    assert.ok(Array.isArray(body.books));
    assert.equal(body.books.length, FIXTURE_BOOKS.length);
  });

  test("returns books in original library order with a 0-based originalOrder", async () => {
    const res = await req("/api/public/books");
    const body = await res.json();
    assert.deepEqual(
      body.books.map((b) => b.id),
      FIXTURE_BOOKS.map((b) => b.id)
    );
    body.books.forEach((book, index) => {
      assert.equal(book.originalOrder, index);
      assert.equal(book.id, FIXTURE_BOOKS[index].id);
      assert.equal(book.title, FIXTURE_BOOKS[index].title);
      assert.equal(book.author, FIXTURE_BOOKS[index].author);
      assert.equal(book.status, FIXTURE_BOOKS[index].status);
    });
    // Fixture order is not the homepage status sort (reading, read, reading_list).
    assert.notEqual(body.books[0].status, "reading");
  });

  test("returns only allowlisted fields and the documented JSON types", async () => {
    const res = await req("/api/public/books");
    const body = await res.json();
    for (const book of body.books) {
      assert.deepEqual(Object.keys(book).sort(), [...ALLOWED_FIELDS].sort());
      assert.equal(typeof book.id, "string");
      assert.equal(typeof book.title, "string");
      assert.equal(typeof book.author, "string");
      assert.ok(["read", "reading", "reading_list"].includes(book.status));
      assert.ok(book.finishedAt === null || typeof book.finishedAt === "string");
      assert.ok(book.pages === null || Number.isInteger(book.pages));
      assert.ok(book.language === null || typeof book.language === "string");
      assert.ok(Array.isArray(book.themes));
      assert.ok(book.coverUrl === null || typeof book.coverUrl === "string");
      assert.ok(book.spineColor === null || typeof book.spineColor === "string");
      assert.ok(book.rating === null || Number.isInteger(book.rating));
      assert.equal(typeof book.originalOrder, "number");
    }

    const alpha = body.books[0];
    assert.equal(alpha.finishedAt, null);
    assert.equal(alpha.pages, 111);
    assert.equal(alpha.language, "English");
    assert.deepEqual(alpha.themes, ["Mindset"]);
    assert.equal(alpha.spineColor, "#3b4a3f");
    assert.equal(alpha.rating, 4);

    const charlie = body.books[2];
    assert.equal(charlie.finishedAt, "2026-12-19");
    assert.equal(charlie.rating, 5);
  });

  test("excludes private fields even when they are stored on the book", async () => {
    const res = await req("/api/public/books");
    const raw = await res.text();
    for (const marker of PRIVATE_MARKERS) {
      assert.equal(raw.includes(marker), false, "response leaked " + marker);
    }
    const body = JSON.parse(raw);
    for (const book of body.books) {
      for (const field of PRIVATE_FIELDS) {
        assert.equal(Object.hasOwn(book, field), false, "response included private field " + field);
      }
    }
  });

  test("rewrites cover URLs onto the configured PUBLIC_ORIGIN", async () => {
    const res = await req("/api/public/books");
    const body = await res.json();
    assert.equal(body.books[0].coverUrl, base + "/covers/example.jpg");
    assert.equal(body.books[1].coverUrl, null);
    assert.equal(body.books[2].coverUrl, base + "/covers/example.jpg");
    for (const book of body.books) {
      if (!book.coverUrl) continue;
      const url = new URL(book.coverUrl);
      assert.equal(url.origin, base);
    }
  });

  test("does not require or accept the MCP token as a gate", async () => {
    const open = await req("/api/public/books");
    assert.equal(open.status, 200);
    const withBearer = await req("/api/public/books", {
      headers: { authorization: "Bearer not-a-real-token-value" },
    });
    assert.equal(withBearer.status, 200);
  });
});

describe("GET /api/public/books write methods", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    test(method + " /api/public/books is rejected", async () => {
      const res = await req("/api/public/books", {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Nope" }),
      });
      assert.equal(res.status, 405);
      assert.match(res.headers.get("allow") ?? "", /GET/);
    });
  }
});

describe("public cover proxy", () => {
  test("same-origin covers redirect on the configured PUBLIC_ORIGIN", async () => {
    const res = await req("/api/public/covers/alpha-book");
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), base + "/covers/example.jpg");
  });

  test("unknown cover ids return 404", async () => {
    const res = await req("/api/public/covers/missing-book");
    assert.equal(res.status, 404);
  });

  test("POST /api/public/covers/:id is rejected", async () => {
    const res = await req("/api/public/covers/alpha-book", { method: "POST" });
    assert.equal(res.status, 405);
  });

  test("private or loopback stored covers are not fetched", async () => {
    const started = Date.now();
    const first = await req("/api/public/covers/bravo-book");
    const second = await req("/api/public/covers/bravo-book");
    assert.equal(first.status, 404);
    assert.equal(second.status, 404);
    assert.ok(Date.now() - started < 4000, "blocked cover lookups should fail closed without hanging");
  });
});
