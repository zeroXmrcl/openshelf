# openshelf

openshelf is a self-hosted reading library: a public shelf, a 3D cover gallery, a rating list, and an `/admin` panel. The app is Next.js 15 with Tailwind 4 and no native dependencies.

This repository is licensed under the PolyForm Noncommercial License 1.0.0. See `LICENSE`.

## Features

- Public library page with gallery, shelf, and rating views
- Book details, quotes, and back-cover text
- `/admin` for adding, editing, and deleting books, uploading covers, and editing the profile, avatar, and banner
- MCP endpoint at `POST /api/mcp` (Streamable HTTP, JSON-RPC 2.0) with `Authorization: Bearer $MCP_API_TOKEN`
- Read-only public books API at `GET /api/public/books`
- Local disk storage for the library JSON and uploaded images

MCP tools: `list_books`, `get_book`, `add_book`, `update_book`, `add_quote` (max 3), `delete_book`, `get_reading_stats`.

## Local setup

```bash
npm install
cp .env.example .env.local
# set MCP_API_TOKEN to a random value of 16+ characters
# placeholders such as change-me are rejected
npm run dev
```

Open http://localhost:3000. Sign in at `/admin` with the same token.

If `DATA_DIR` is unset, the app uses `./data`. When `books.json` or `profile.json` is missing there, it copies the example files from `data/examples/` once. Existing files are never overwritten.

## Environment variables

Copy `.env.example` and fill in the values. The app reads:

| Variable | Required | Purpose |
| --- | --- | --- |
| `MCP_API_TOKEN` | yes | Admin login and MCP bearer token. Must be 16+ characters and not a known placeholder. |
| `PUBLIC_ORIGIN` | recommended | Canonical public origin for CSRF checks, no trailing slash. Local example: `http://localhost:3000`. If unset, local development falls back to the request host. |
| `DATA_DIR` | no | Directory for `books.json`, `profile.json`, uploads, and the cover cache. Default: `./data`. |
| `BOOKS_AUTH_FAIL_WINDOW_MS` | no | Failed-login window in milliseconds. Production default is 15 minutes. Values below 500 are ignored. Intended for tests. |
| `NODE_ENV` | set by Next.js | `production` enables HSTS and secure cookies. |

`PORT` and `HOSTNAME` are the usual Next.js listen settings. Docker sets `HOSTNAME=0.0.0.0` and `PORT=3000`.

Persistent layout:

| Path | Contents |
| --- | --- |
| `$DATA_DIR/books.json` | Library |
| `$DATA_DIR/profile.json` | Profile |
| `$DATA_DIR/uploads/` | Uploaded images, served at `/uploads/<file>` |
| `$DATA_DIR/cover-cache.json` | Local copies of external covers |

Example books and a sample profile live in `data/examples/`. They are used only when the matching runtime file does not exist. A deploy with an existing data directory keeps that data.

## Tests

Tests start the production server, so build first:

```bash
npm run lint
npx tsc --noEmit
npm run build
npm test
```

## Docker

```bash
cp .env.example .env
# set MCP_API_TOKEN and PUBLIC_ORIGIN
docker compose up -d --build
```

`docker-compose.yml` publishes port 3000 and stores library data in the `openshelf-data` volume mounted at `/data`. An empty volume is seeded from `data/examples/`. Later starts leave existing `books.json` and `profile.json` in place.

Put a reverse proxy in front if the site should be reachable on a public hostname, and set `PUBLIC_ORIGIN` to that origin. `PUBLIC_ORIGIN` is also the origin used for absolute cover URLs in `GET /api/public/books`; when it is unset, those URLs use `http://localhost:3000`.

## Public books API

`GET /api/public/books` is unauthenticated and read-only. It returns the public library in stored order. Write methods return `405`.

The response includes public fields only: id, title, author, status, finishedAt, pages, language, themes, coverUrl, spineColor, rating, and originalOrder. Private fields such as thoughts, quotes, owned, isbn, and backText are omitted.

`originalOrder` is the 0-based index in the stored library. Cover URLs are absolute links on the origin configured by `PUBLIC_ORIGIN`, under `/covers/` or `/uploads/`. External covers are downloaded once, stored locally, and then served from that origin. `GET /api/public/covers/<id>` serves the local copy.
