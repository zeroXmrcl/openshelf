<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.png">
  <img src=".github/assets/banner-light.png" alt="openshelf" width="100%">
</picture>

A public shelf with a 3D cover gallery, a rating list and an admin panel.

<img src=".github/assets/screenshot-dark.png" alt="openshelf library view" width="100%">

## Features

- Public library with gallery, shelf and rating views
- Book details with a 3D cover, quotes and back-cover text
- Admin panel for books, covers, profile, avatar and banner
- MCP endpoint for adding and editing books from an AI client
- Read-only public books API

## Quick start

```bash
npm install
cp .env.example .env.local   # set MCP_API_TOKEN (16+ random characters)
npm run dev
```

Open http://localhost:3000 and sign in at `/admin` with the same token. An empty data directory starts with the example shelf.

Or with Docker:

```bash
cp .env.example .env   # set MCP_API_TOKEN
docker compose up -d --build
```

## Stack

Next.js 15, React 19, Tailwind CSS 4, local disk storage

## License

[PolyForm Noncommercial 1.0.0](LICENSE), © zeroXmrcl
