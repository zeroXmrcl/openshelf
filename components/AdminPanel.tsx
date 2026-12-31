"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { Book, Quote, Status } from "@/lib/books";
import type { Profile, SocialLink } from "@/lib/profile";
import { cssSafeUrl, sanitizeHttpUrl } from "@/lib/safe";

type Section = "books" | "profile";

const STATUS_OPTS: { value: Status; label: string }[] = [
  { value: "read", label: "Read" },
  { value: "reading", label: "Reading" },
  { value: "reading_list", label: "Reading List" },
];

const EMPTY_BOOK = (): Partial<Book> & { themesStr: string } => ({
  id: "",
  title: "",
  author: "",
  status: "reading_list",
  finishedAt: "",
  pages: null,
  language: "English",
  themesStr: "",
  owned: false,
  isbn: "",
  coverUrl: "",
  backCoverUrl: "",
  backText: "",
  spineColor: "#3a3f47",
  rating: null,
  thoughts: "",
  quotes: [],
});

const inputCls =
  "w-full rounded-md border border-hair bg-canvas px-3 py-2 text-[13px] text-ink placeholder:text-faint focus:border-ink/40 focus:outline-none";
const labelCls = "block font-mono text-[10px] uppercase tracking-[0.12em] text-faint mb-1.5";
const btnPrimary =
  "cursor-pointer rounded-md bg-ink px-4 py-2 text-[13px] font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-40";
const btnGhost =
  "cursor-pointer rounded-md border border-hair bg-surface-2 px-3 py-2 text-[12px] text-muted transition-colors hover:border-ink/25 hover:text-ink disabled:opacity-40";

export default function AdminPanel() {
  const [auth, setAuth] = useState<{ checked: boolean; authenticated: boolean; tokenConfigured: boolean }>({
    checked: false,
    authenticated: false,
    tokenConfigured: true,
  });
  const [tokenInput, setTokenInput] = useState("");
  const [loginErr, setLoginErr] = useState("");

  const [section, setSection] = useState<Section>("books");
  const [books, setBooks] = useState<Book[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [selectedId, setSelectedId] = useState<string | "new">("new");
  const [draft, setDraft] = useState<Partial<Book> & { themesStr: string }>(EMPTY_BOOK());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const flash = (kind: "ok" | "err", text: string) => {
    setNotice({ kind, text });
    setTimeout(() => setNotice((n) => (n?.text === text ? null : n)), 3500);
  };

  const loadData = useCallback(async () => {
    const [bRes, pRes] = await Promise.all([fetch("/api/admin/books"), fetch("/api/admin/profile")]);
    if (bRes.status === 401 || pRes.status === 401) {
      setAuth((a) => ({ ...a, authenticated: false }));
      return;
    }
    const bJson = (await bRes.json()) as { books: Book[] };
    const pJson = (await pRes.json()) as { profile: Profile };
    setBooks(bJson.books);
    setProfile(pJson.profile);
    if (bJson.books.length > 0) {
      const first = bJson.books[0];
      setSelectedId((prev) => {
        const match = prev !== "new" ? bJson.books.find((x) => x.id === prev) : null;
        const pick = match ?? first;
        setDraft({
          ...pick,
          finishedAt: pick.finishedAt ?? "",
          isbn: pick.isbn ?? "",
          coverUrl: pick.coverUrl ?? "",
          backCoverUrl: pick.backCoverUrl ?? "",
          themesStr: pick.themes.join(", "),
        });
        return pick.id;
      });
    }
  }, []);

  useEffect(() => {
    fetch("/api/admin/auth")
      .then((r) => r.json())
      .then((d: { authenticated: boolean; tokenConfigured: boolean }) => {
        setAuth({ checked: true, authenticated: d.authenticated, tokenConfigured: d.tokenConfigured });
        if (d.authenticated) loadData();
      })
      .catch(() => setAuth({ checked: true, authenticated: false, tokenConfigured: false }));
  }, [loadData]);

  const onLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginErr("");
    setBusy(true);
    try {
      const res = await fetch("/api/admin/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: tokenInput }),
      });
      const data = (await res.json()) as { authenticated?: boolean; error?: string };
      if (!res.ok) {
        setLoginErr(data.error ?? "Authentication failed");
      } else {
        setTokenInput("");
        setAuth((a) => ({ ...a, authenticated: true }));
        await loadData();
      }
    } finally {
      setBusy(false);
    }
  };

  const onLogout = async () => {
    await fetch("/api/admin/auth", { method: "DELETE" });
    setAuth((a) => ({ ...a, authenticated: false }));
  };

  const selectBook = (b: Book) => {
    setSelectedId(b.id);
    setDraft({
      ...b,
      finishedAt: b.finishedAt ?? "",
      isbn: b.isbn ?? "",
      coverUrl: b.coverUrl ?? "",
      backCoverUrl: b.backCoverUrl ?? "",
      themesStr: b.themes.join(", "),
    });
  };

  const startNewBook = () => {
    setSelectedId("new");
    setDraft(EMPTY_BOOK());
  };

  const saveBook = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const isNew = selectedId === "new";
      const payload = {
        ...draft,
        id: isNew ? undefined : selectedId,
        themes: draft.themesStr.split(",").map((s) => s.trim()).filter(Boolean),
      };
      const res = await fetch("/api/admin/books", {
        method: isNew ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { book?: Book; error?: string };
      if (!res.ok || !data.book) {
        flash("err", data.error ?? "Failed to save book");
        return;
      }
      const saved = data.book;
      setBooks((prev) => (isNew ? [...prev, saved] : prev.map((x) => (x.id === saved.id ? saved : x))));
      selectBook(saved);
      flash("ok", isNew ? "Book added" : "Book saved");
    } finally {
      setBusy(false);
    }
  };

  const deleteBook = async () => {
    if (selectedId === "new") return;
    if (!window.confirm('Delete "' + (draft.title ?? "") + '"?')) return;
    setBusy(true);
    try {
      const res = await fetch("/api/admin/books?id=" + encodeURIComponent(selectedId), { method: "DELETE" });
      if (!res.ok) {
        flash("err", "Failed to delete book");
        return;
      }
      const remaining = books.filter((x) => x.id !== selectedId);
      setBooks(remaining);
      if (remaining[0]) selectBook(remaining[0]);
      else startNewBook();
      flash("ok", "Book deleted");
    } finally {
      setBusy(false);
    }
  };

  const uploadImage = async (file: File, target: "cover" | "back-cover" | "avatar" | "banner") => {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("target", target);
      if (target === "cover" || target === "back-cover") {
        fd.append("slug", (selectedId !== "new" ? selectedId : draft.title) || "book");
      }
      const res = await fetch("/api/admin/upload", { method: "POST", body: fd });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        flash("err", data.error ?? "Upload failed");
        return;
      }
      if (target === "cover") setDraft((d) => ({ ...d, coverUrl: data.url }));
      else if (target === "back-cover") setDraft((d) => ({ ...d, backCoverUrl: data.url }));
      else if (target === "avatar") setProfile((p) => (p ? { ...p, avatarUrl: data.url! } : p));
      else if (target === "banner") setProfile((p) => (p ? { ...p, bannerUrl: data.url! } : p));
      flash("ok", "Image uploaded");
    } finally {
      setBusy(false);
    }
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setBusy(true);
    try {
      const res = await fetch("/api/admin/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profile),
      });
      const data = (await res.json()) as { profile?: Profile; error?: string };
      if (!res.ok || !data.profile) {
        flash("err", data.error ?? "Failed to save profile");
        return;
      }
      setProfile(data.profile);
      flash("ok", "Profile saved");
    } finally {
      setBusy(false);
    }
  };

  if (!auth.checked) {
    return <main className="mx-auto max-w-md px-6 py-28 font-mono text-xs text-faint">Loading…</main>;
  }

  if (!auth.authenticated) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-20">
        <Link href="/" className="font-mono text-[11px] uppercase tracking-[0.12em] text-faint hover:text-ink">
          ← Back to Library
        </Link>
        <h1 className="mt-6 font-serif text-3xl font-light">Admin</h1>
        <p className="mt-2 text-[13px] text-muted">
          Sign in with your <code className="font-mono text-ink">MCP_API_TOKEN</code> to manage books and profile.
        </p>
        {!auth.tokenConfigured && (
          <div className="mt-5 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-[12px] text-amber-200">
            <code>MCP_API_TOKEN</code> is not set in <code>.env.local</code>. Add it and restart the server.
          </div>
        )}
        <form onSubmit={onLogin} className="mt-6 space-y-4">
          <div>
            <label className={labelCls}>Token</label>
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="MCP_API_TOKEN"
              className={inputCls}
              autoFocus
            />
          </div>
          {loginErr && <p className="text-[12px] text-red-400">{loginErr}</p>}
          <button type="submit" disabled={busy || !tokenInput} className={btnPrimary + " w-full"}>
            {busy ? "Checking…" : "Sign in"}
          </button>
        </form>
      </main>
    );
  }

  const quotes: Quote[] = draft.quotes ?? [];

  return (
    <main className="mx-auto max-w-[1160px] px-5 py-8 pb-24 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-hair pb-5">
        <div className="flex items-center gap-5">
          <Link href="/" className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted hover:text-ink">
            ← Library
          </Link>
          <h1 className="font-serif text-2xl font-light">Admin</h1>
        </div>
        <div className="flex items-center gap-3">
          {notice && (
            <span className={"font-mono text-[11px] " + (notice.kind === "ok" ? "text-emerald-400" : "text-red-400")}>
              {notice.text}
            </span>
          )}
          <div className="flex rounded-md border border-hair bg-surface p-0.5">
            {(["books", "profile"] as Section[]).map((s) => (
              <button
                key={s}
                onClick={() => setSection(s)}
                className={"cursor-pointer rounded px-3 py-1 text-[12px] capitalize transition-colors " + (section === s ? "bg-surface-2 text-ink" : "text-muted hover:text-ink")}
              >
                {s}
              </button>
            ))}
          </div>
          <button onClick={onLogout} className={btnGhost}>Sign out</button>
        </div>
      </header>

      {section === "books" ? (
        <div className="mt-8 grid gap-8 lg:grid-cols-[280px_1fr]">
          <aside className="space-y-2">
            <button onClick={startNewBook} className={btnPrimary + " w-full"}>
              + New Book
            </button>
            <div className="mt-3 max-h-[72vh] space-y-1 overflow-y-auto pr-1">
              {books.map((b) => (
                <button
                  key={b.id}
                  onClick={() => selectBook(b)}
                  className={
                    "cursor-pointer flex w-full items-center gap-3 rounded-md border px-2.5 py-2 text-left transition-colors " +
                    (selectedId === b.id ? "border-ink/25 bg-surface-2" : "border-transparent hover:bg-surface")
                  }
                >
                  <div className="h-10 w-7 shrink-0 overflow-hidden rounded-[2px] border border-hair" style={{ background: b.spineColor ?? "#2a2a2a" }}>
                    {sanitizeHttpUrl(b.coverUrl) && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={sanitizeHttpUrl(b.coverUrl)!} alt="" className="h-full w-full object-cover" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-serif text-[14px] text-ink">{b.title}</div>
                    <div className="truncate font-mono text-[10px] text-faint">{b.author}</div>
                  </div>
                </button>
              ))}
            </div>
          </aside>

          <form onSubmit={saveBook} className="space-y-6 rounded-xl border border-hair bg-surface p-6 sm:p-8">
            <div className="flex items-center justify-between border-b border-hair pb-4">
              <h2 className="font-serif text-xl font-light">{selectedId === "new" ? "Add a Book" : draft.title || "Edit Book"}</h2>
              <div className="flex gap-2">
                {selectedId !== "new" && (
                  <button type="button" onClick={deleteBook} disabled={busy} className="cursor-pointer rounded-md border border-red-500/30 px-3 py-2 text-[12px] text-red-400 hover:bg-red-500/10">
                    Delete
                  </button>
                )}
                <button type="submit" disabled={busy} className={btnPrimary}>
                  {busy ? "Saving…" : "Save"}
                </button>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={labelCls}>Title *</label>
                <input required value={draft.title ?? ""} onChange={(e) => setDraft({ ...draft, title: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Author *</label>
                <input required value={draft.author ?? ""} onChange={(e) => setDraft({ ...draft, author: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Status</label>
                <select value={draft.status ?? "reading_list"} onChange={(e) => setDraft({ ...draft, status: e.target.value as Status })} className={inputCls}>
                  {STATUS_OPTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Finished Date (YYYY-MM-DD)</label>
                <input value={draft.finishedAt ?? ""} onChange={(e) => setDraft({ ...draft, finishedAt: e.target.value })} placeholder="2026-12-19" className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Pages</label>
                <input type="number" value={draft.pages ?? ""} onChange={(e) => setDraft({ ...draft, pages: e.target.value ? Number(e.target.value) : null })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Language</label>
                <input value={draft.language ?? ""} onChange={(e) => setDraft({ ...draft, language: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Themes (comma-separated)</label>
                <input value={draft.themesStr} onChange={(e) => setDraft({ ...draft, themesStr: e.target.value })} placeholder="Philosophy, Mindset" className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>ISBN</label>
                <input value={draft.isbn ?? ""} onChange={(e) => setDraft({ ...draft, isbn: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Spine Color</label>
                <div className="flex gap-2">
                  <input type="color" value={/^#[0-9a-f]{6}$/i.test(draft.spineColor ?? "") ? draft.spineColor! : "#3a3f47"} onChange={(e) => setDraft({ ...draft, spineColor: e.target.value })} className="h-[38px] w-11 cursor-pointer rounded border border-hair bg-canvas p-1" />
                  <input value={draft.spineColor ?? ""} onChange={(e) => setDraft({ ...draft, spineColor: e.target.value })} placeholder="#3a3f47" className={inputCls} />
                </div>
              </div>
              <div className="flex items-end gap-6 pb-2">
                <label className="flex cursor-pointer items-center gap-2 text-[13px] text-muted">
                  <input type="checkbox" checked={Boolean(draft.owned)} onChange={(e) => setDraft({ ...draft, owned: e.target.checked })} className="accent-ink" />
                  Owned
                </label>
                <div>
                  <span className={labelCls}>Rating (optional)</span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        type="button"
                        key={n}
                        onClick={() => setDraft({ ...draft, rating: draft.rating === n ? null : n })}
                        className={"cursor-pointer text-lg leading-none " + ((draft.rating ?? 0) >= n ? "text-ink" : "text-faint/40")}
                      >
                        ★
                      </button>
                    ))}
                    {draft.rating != null && (
                      <button type="button" onClick={() => setDraft({ ...draft, rating: null })} className="ml-2 cursor-pointer font-mono text-[10px] text-faint hover:text-ink">
                        clear
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="grid gap-4 border-t border-hair pt-5 sm:grid-cols-2">
              <div>
                <label className={labelCls}>Front Cover URL or Upload</label>
                <div className="flex gap-2">
                  <input value={draft.coverUrl ?? ""} onChange={(e) => setDraft({ ...draft, coverUrl: e.target.value })} placeholder="/covers/..." className={inputCls} />
                  <label className={btnGhost + " shrink-0"}>
                    Upload
                    <input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" className="hidden" onChange={(e) => e.target.files?.[0] && uploadImage(e.target.files[0], "cover")} />
                  </label>
                </div>
              </div>
              <div>
                <label className={labelCls}>Back Cover Image URL or Upload (optional)</label>
                <div className="flex gap-2">
                  <input value={draft.backCoverUrl ?? ""} onChange={(e) => setDraft({ ...draft, backCoverUrl: e.target.value })} placeholder="Leave empty for blurb text" className={inputCls} />
                  <label className={btnGhost + " shrink-0"}>
                    Upload
                    <input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" className="hidden" onChange={(e) => e.target.files?.[0] && uploadImage(e.target.files[0], "back-cover")} />
                  </label>
                </div>
              </div>
            </div>

            <div>
              <label className={labelCls}>Back Cover Text / Hintertext (shown on 3D book back)</label>
              <textarea
                rows={3}
                value={draft.backText ?? ""}
                onChange={(e) => setDraft({ ...draft, backText: e.target.value })}
                placeholder="Book blurb shown on the back of the 3D book…"
                className={inputCls}
              />
            </div>

            <div>
              <label className={labelCls}>Short Thoughts (optional)</label>
              <textarea
                rows={3}
                value={draft.thoughts ?? ""}
                onChange={(e) => setDraft({ ...draft, thoughts: e.target.value })}
                placeholder="What stayed with you…"
                className={inputCls}
              />
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <label className={labelCls + " mb-0"}>Favorite Quotes (max 3, optional)</label>
                {quotes.length < 3 && (
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, quotes: [...quotes, { text: "", page: null }] })}
                    className="cursor-pointer font-mono text-[11px] text-muted hover:text-ink"
                  >
                    + Add Quote
                  </button>
                )}
              </div>
              <div className="space-y-2.5">
                {quotes.map((q, idx) => (
                  <div key={idx} className="flex gap-2">
                    <input
                      value={q.text}
                      onChange={(e) => {
                        const next = [...quotes];
                        next[idx] = { ...next[idx], text: e.target.value };
                        setDraft({ ...draft, quotes: next });
                      }}
                      placeholder="Quote text…"
                      className={inputCls}
                    />
                    <input
                      type="number"
                      value={q.page ?? ""}
                      onChange={(e) => {
                        const next = [...quotes];
                        next[idx] = { ...next[idx], page: e.target.value ? Number(e.target.value) : null };
                        setDraft({ ...draft, quotes: next });
                      }}
                      placeholder="p."
                      className={inputCls + " !w-20 shrink-0"}
                    />
                    <button
                      type="button"
                      onClick={() => setDraft({ ...draft, quotes: quotes.filter((_, i) => i !== idx) })}
                      className={btnGhost}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </form>
        </div>
      ) : profile ? (
        <form onSubmit={saveProfile} className="mt-8 max-w-2xl space-y-6 rounded-xl border border-hair bg-surface p-6 sm:p-8">
          <div className="flex items-center justify-between border-b border-hair pb-4">
            <h2 className="font-serif text-xl font-light">Profile &amp; Appearance</h2>
            <button type="submit" disabled={busy} className={btnPrimary}>
              {busy ? "Saving…" : "Save Profile"}
            </button>
          </div>

          <div>
            <label className={labelCls}>Banner</label>
            <div
              className={"relative h-32 overflow-hidden rounded-lg border border-hair " + (cssSafeUrl(profile.bannerUrl) ? "" : "banner")}
              style={cssSafeUrl(profile.bannerUrl) ? { background: cssSafeUrl(profile.bannerUrl)! + " center/cover" } : undefined}
            />
            <div className="mt-2.5 flex gap-2">
              <label className={btnGhost}>
                Upload Banner
                <input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" className="hidden" onChange={(e) => e.target.files?.[0] && uploadImage(e.target.files[0], "banner")} />
              </label>
              {profile.bannerUrl && (
                <button type="button" onClick={() => setProfile({ ...profile, bannerUrl: null })} className={btnGhost}>
                  Reset to Default
                </button>
              )}
            </div>
          </div>

          <div>
            <label className={labelCls}>Avatar</label>
            <div className="flex items-center gap-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={sanitizeHttpUrl(profile.avatarUrl) || "/example-avatar.png"} alt="Avatar" className="h-16 w-16 rounded-full border border-hair object-cover" />
              <label className={btnGhost}>
                Upload Avatar
                <input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" className="hidden" onChange={(e) => e.target.files?.[0] && uploadImage(e.target.files[0], "avatar")} />
              </label>
            </div>
          </div>

          <div>
            <label className={labelCls}>Display Name</label>
            <input value={profile.displayName} onChange={(e) => setProfile({ ...profile, displayName: e.target.value })} className={inputCls} />
          </div>

          <div>
            <label className={labelCls}>Bio</label>
            <input value={profile.bio} onChange={(e) => setProfile({ ...profile, bio: e.target.value })} className={inputCls} />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className={labelCls + " mb-0"}>Social Links</label>
              <button
                type="button"
                onClick={() => setProfile({ ...profile, socials: [...profile.socials, { label: "", href: "https://" }] })}
                className="cursor-pointer font-mono text-[11px] text-muted hover:text-ink"
              >
                + Add Link
              </button>
            </div>
            <div className="space-y-2.5">
              {profile.socials.map((s: SocialLink, idx: number) => (
                <div key={idx} className="flex gap-2">
                  <input
                    value={s.label}
                    onChange={(e) => {
                      const next = [...profile.socials];
                      next[idx] = { ...next[idx], label: e.target.value };
                      setProfile({ ...profile, socials: next });
                    }}
                    placeholder="Label"
                    className={inputCls + " !w-40 shrink-0"}
                  />
                  <input
                    value={s.href}
                    onChange={(e) => {
                      const next = [...profile.socials];
                      next[idx] = { ...next[idx], href: e.target.value };
                      setProfile({ ...profile, socials: next });
                    }}
                    placeholder="https://..."
                    className={inputCls}
                  />
                  <button
                    type="button"
                    onClick={() => setProfile({ ...profile, socials: profile.socials.filter((_, i) => i !== idx) })}
                    className={btnGhost}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          </div>
        </form>
      ) : null}
    </main>
  );
}
