import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const TOKEN = "test-admin-token-32chars-ok";
const BAD_BEARER = "wrong-admin-token-32chars-xx";
const BAD_COOKIE = "v2.9999999999.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa." + "bb".repeat(32);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const WINDOW_MS = 2000;

let child;
let base;
let origin;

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
      const res = await fetch(url + "/api/admin/auth");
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

async function req(urlPath, { ip, headers = {}, method = "GET", body } = {}) {
  const h = { ...headers };
  if (ip) h["cf-connecting-ip"] = ip;
  return fetch(base + urlPath, { method, headers: h, body });
}

async function failAdmin(ip, n) {
  for (let i = 1; i <= n; i++) {
    const res = await req("/api/admin/books", {
      ip,
      headers: { authorization: "Bearer " + BAD_BEARER },
    });
    assert.equal(res.status, 401, "admin failure " + i + " should be 401");
  }
}

async function failMcp(ip, n) {
  for (let i = 1; i <= n; i++) {
    const res = await req("/api/mcp", {
      ip,
      headers: { authorization: "Bearer " + BAD_BEARER },
    });
    assert.equal(res.status, 401, "mcp failure " + i + " should be 401");
  }
}

before(async () => {
  const port = await freePort();
  origin = "http://127.0.0.1:" + port;
  base = origin;
  child = spawn(process.execPath, [NEXT_BIN, "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: ROOT,
    detached: true,
    env: {
      ...process.env,
      MCP_API_TOKEN: TOKEN,
      PUBLIC_ORIGIN: origin,
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      BOOKS_AUTH_FAIL_WINDOW_MS: String(WINDOW_MS),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.resume();
  child.stderr.resume();
  await waitForReady(base);
});

after(async () => {
  await stopServer();
});

describe("BK-01 requireAdmin failed-login rate limit", () => {
  test("31st failed Bearer on GET /api/admin/books returns 429", async () => {
    const ip = "203.0.113.10";
    await failAdmin(ip, 30);
    const blocked = await req("/api/admin/books", {
      ip,
      headers: { authorization: "Bearer " + BAD_BEARER },
    });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get("retry-after"));
  });

  test("31st failed session cookie on GET /api/admin/books returns 429", async () => {
    const ip = "203.0.113.11";
    for (let i = 1; i <= 30; i++) {
      const res = await req("/api/admin/books", {
        ip,
        headers: { cookie: "books_admin_session=" + BAD_COOKIE },
      });
      assert.equal(res.status, 401, "failure " + i + " should be 401");
    }
    const blocked = await req("/api/admin/books", {
      ip,
      headers: { cookie: "books_admin_session=" + BAD_COOKIE },
    });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get("retry-after"));
  });

  test("opening admin without a session does not consume the failure limit", async () => {
    const ip = "203.0.113.12";
    for (let i = 1; i <= 40; i++) {
      const page = await req("/admin", { ip });
      assert.equal(page.status, 200, "admin page open " + i);
      const auth = await req("/api/admin/auth", { ip });
      assert.equal(auth.status, 200, "admin auth probe " + i);
      const body = await auth.json();
      assert.equal(body.authenticated, false);
      const books = await req("/api/admin/books", { ip });
      assert.equal(books.status, 401, "unauthenticated books request " + i);
    }
    await failAdmin(ip, 30);
    const blocked = await req("/api/admin/books", {
      ip,
      headers: { authorization: "Bearer " + BAD_BEARER },
    });
    assert.equal(blocked.status, 429);

    const stillOpen = await req("/api/admin/books", { ip });
    assert.equal(stillOpen.status, 401, "missing session stays 401 after the IP is limited");
    const authAfter = await req("/api/admin/auth", { ip });
    assert.equal(authAfter.status, 200);
  });

  test("a blocked IP gets 429 on /api/admin even with the correct token", async () => {
    const ip = "203.0.113.13";
    const other = "203.0.113.113";
    await failAdmin(ip, 30);
    const limited = await req("/api/admin/books", {
      ip,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get("retry-after"));

    const otherOk = await req("/api/admin/books", {
      ip: other,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(otherOk.status, 200);
    const json = await otherOk.json();
    assert.ok(Array.isArray(json.books));
  });

  test("a signed-in admin cookie on a blocked IP gets 429 until the window ends", async () => {
    const ip = "203.0.113.14";
    const login = await req("/api/admin/auth", {
      ip,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
        origin,
      },
      body: JSON.stringify({ token: TOKEN }),
    });
    assert.equal(login.status, 200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    const match = setCookie.match(/books_admin_session=([^;]+)/);
    assert.ok(match, "login should set the session cookie");
    const cookie = "books_admin_session=" + match[1];

    await failAdmin(ip, 30);
    const limited = await req("/api/admin/profile", {
      ip,
      headers: { cookie },
    });
    assert.equal(limited.status, 429);
  });
});

describe("MCP gate failed-login rate limit", () => {
  test("a blocked IP gets 429 on /api/mcp even with the correct token", async () => {
    const ip = "203.0.113.30";
    const other = "203.0.113.130";
    await failMcp(ip, 30);
    const limited = await req("/api/mcp", {
      ip,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get("retry-after"));

    const otherOk = await req("/api/mcp", {
      ip: other,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(otherOk.status, 200);
  });

  test("MCP requests without credentials do not count toward the failure limit", async () => {
    const ip = "203.0.113.31";
    for (let i = 1; i <= 40; i++) {
      const res = await req("/api/mcp", { ip });
      assert.equal(res.status, 401, "credential-less MCP request " + i);
    }
    await failMcp(ip, 30);
    const blocked = await req("/api/mcp", {
      ip,
      headers: { authorization: "Bearer " + BAD_BEARER },
    });
    assert.equal(blocked.status, 429);
    const stillUnauth = await req("/api/mcp", { ip });
    assert.equal(stillUnauth.status, 401);
  });
});

describe("shared admin and MCP failure bucket", () => {
  test("admin and MCP failures share one 30-failure bucket per IP", async () => {
    const ip = "203.0.113.40";
    const other = "203.0.113.140";
    await failAdmin(ip, 15);
    await failMcp(ip, 15);

    const adminBlocked = await req("/api/admin/books", {
      ip,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(adminBlocked.status, 429);

    const mcpBlocked = await req("/api/mcp", {
      ip,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(mcpBlocked.status, 429);

    const adminOther = await req("/api/admin/books", {
      ip: other,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(adminOther.status, 200);

    const mcpOther = await req("/api/mcp", {
      ip: other,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(mcpOther.status, 200);
  });
});

describe("failure limit window", () => {
  test("admin limit ends after the window", async () => {
    const ip = "203.0.113.50";
    await failAdmin(ip, 30);
    const limited = await req("/api/admin/books", {
      ip,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(limited.status, 429);
    await delay(WINDOW_MS + 500);
    const afterWindow = await req("/api/admin/books", {
      ip,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(afterWindow.status, 200);
  });

  test("MCP limit ends after the window", async () => {
    const ip = "203.0.113.51";
    await failMcp(ip, 30);
    const limited = await req("/api/mcp", {
      ip,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(limited.status, 429);
    await delay(WINDOW_MS + 500);
    const afterWindow = await req("/api/mcp", {
      ip,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(afterWindow.status, 200);
  });
});

describe("BK-03 GET /api/admin/auth cache header", () => {
  test("GET /api/admin/auth sends Cache-Control: no-store", async () => {
    const res = await req("/api/admin/auth", { ip: "203.0.113.20" });
    assert.equal(res.status, 200);
    const cache = res.headers.get("cache-control") ?? "";
    assert.match(cache, /(?:^|,\s*)no-store(?:\s*,|$)/i);
  });
});

describe("admin auth endpoint shares the failure limit", () => {
  test("GET on a blocked IP gives the same 429 for a wrong Bearer, a right Bearer, and a valid cookie", async () => {
    const ip = "203.0.113.60";
    const login = await req("/api/admin/auth", {
      ip,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
        origin,
      },
      body: JSON.stringify({ token: TOKEN }),
    });
    assert.equal(login.status, 200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    const match = setCookie.match(/books_admin_session=([^;]+)/);
    assert.ok(match, "login should set the session cookie");
    const cookie = "books_admin_session=" + match[1];

    await failAdmin(ip, 30);

    const wrong = await req("/api/admin/auth", {
      ip,
      headers: { authorization: "Bearer " + BAD_BEARER },
    });
    const right = await req("/api/admin/auth", {
      ip,
      headers: { authorization: "Bearer " + TOKEN },
    });
    const session = await req("/api/admin/auth", {
      ip,
      headers: { cookie },
    });
    assert.equal(wrong.status, 429);
    assert.equal(right.status, 429);
    assert.equal(session.status, 429);
    assert.equal(wrong.status, right.status);
    assert.equal(right.status, session.status);
    assert.ok(wrong.headers.get("retry-after"));
    assert.match(wrong.headers.get("cache-control") ?? "", /(?:^|,\s*)no-store(?:\s*,|$)/i);
  });

  test("30 failures on GET /api/admin/auth alone also block the other admin routes", async () => {
    const ip = "203.0.113.61";
    for (let i = 1; i <= 30; i++) {
      const res = await req("/api/admin/auth", {
        ip,
        headers: { authorization: "Bearer " + BAD_BEARER },
      });
      assert.equal(res.status, 200, "GET auth failure " + i);
      const body = await res.json();
      assert.equal(body.authenticated, false);
    }
    const books = await req("/api/admin/books", {
      ip,
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(books.status, 429);
  });

  test("GET /api/admin/auth without credentials 40 times stays 200", async () => {
    const ip = "203.0.113.62";
    for (let i = 1; i <= 40; i++) {
      const res = await req("/api/admin/auth", { ip });
      assert.equal(res.status, 200, "credential-less GET auth " + i);
      const body = await res.json();
      assert.equal(body.authenticated, false);
    }
  });

  test("POST /api/admin/auth answers the same for a wrong and a right Bearer", async () => {
    const ip = "203.0.113.63";
    const wrong = await req("/api/admin/auth", {
      ip,
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + BAD_BEARER,
      },
      body: JSON.stringify({ token: "not-the-token-value" }),
    });
    const right = await req("/api/admin/auth", {
      ip,
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + TOKEN,
      },
      body: JSON.stringify({ token: "not-the-token-value" }),
    });
    assert.equal(wrong.status, right.status);
  });

  test("DELETE /api/admin/auth answers the same for a wrong and a right Bearer", async () => {
    const ip = "203.0.113.64";
    const wrong = await req("/api/admin/auth", {
      ip,
      method: "DELETE",
      headers: { authorization: "Bearer " + BAD_BEARER },
    });
    const right = await req("/api/admin/auth", {
      ip,
      method: "DELETE",
      headers: { authorization: "Bearer " + TOKEN },
    });
    assert.equal(wrong.status, right.status);
  });

  test("sign-in and sign-out from the same origin still work", async () => {
    const ip = "203.0.113.65";
    const login = await req("/api/admin/auth", {
      ip,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
        origin,
      },
      body: JSON.stringify({ token: TOKEN }),
    });
    assert.equal(login.status, 200);
    const logout = await req("/api/admin/auth", {
      ip,
      method: "DELETE",
      headers: {
        "sec-fetch-site": "same-origin",
        origin,
      },
    });
    assert.equal(logout.status, 200);
  });

  test("sign-out from the same origin works on a blocked IP", async () => {
    const ip = "203.0.113.66";
    const login = await req("/api/admin/auth", {
      ip,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
        origin,
      },
      body: JSON.stringify({ token: TOKEN }),
    });
    assert.equal(login.status, 200);
    await failAdmin(ip, 30);
    const logout = await req("/api/admin/auth", {
      ip,
      method: "DELETE",
      headers: {
        "sec-fetch-site": "same-origin",
        origin,
      },
    });
    assert.equal(logout.status, 200);
  });
});
