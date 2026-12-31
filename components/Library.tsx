"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Book, Status } from "@/lib/books";
import type { Profile } from "@/lib/profile";
import { cssSafeUrl, sanitizeHref, sanitizeHttpUrl } from "@/lib/safe";
import Book3D, { FallbackCover } from "./Book3D";

const LABEL: Record<Status, string> = { read: "Read", reading: "Reading", reading_list: "Reading List" };
type Tab = "all" | Status;
type View = "gallery" | "shelf" | "rating";
const VIEWS: View[] = ["gallery", "shelf", "rating"];
const TABS: Tab[] = ["all", "read", "reading", "reading_list"];

function hash(s: string) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }
const tone = (b: Book) => b.spineColor ?? ["#2f3a33", "#3a2f2f", "#2f3340", "#44392c", "#353535"][hash(b.id) % 5];
function isLight(hex: string) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex); if (!m) return false;
  const n = parseInt(m[1], 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150;
}
const fmtDate = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const isView = (v: string | null): v is View => v === "gallery" || v === "shelf" || v === "rating";

export default function Library({ books, profile }: { books: Book[]; profile: Profile }) {
  const [tab, setTab] = useState<Tab>("all");
  const [view, setView] = useState<View>("gallery");
  const [openId, setOpenId] = useState<string | null>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const [tabInk, setTabInk] = useState({ x: 0, w: 0 });

  useEffect(() => { const v = localStorage.getItem("view"); if (isView(v)) setView(v); }, []);
  const changeView = (v: View) => { setView(v); localStorage.setItem("view", v); };

  const measureTabs = useCallback(() => {
    const root = tabsRef.current; if (!root) return;
    const el = root.querySelector<HTMLElement>("[aria-selected='true']"); if (!el) return;
    setTabInk({ x: el.offsetLeft, w: el.offsetWidth });
  }, []);
  useLayoutEffect(() => { measureTabs(); }, [tab, measureTabs]);
  useEffect(() => {
    window.addEventListener("resize", measureTabs);
    return () => window.removeEventListener("resize", measureTabs);
  }, [measureTabs]);

  const order: Record<Status, number> = { reading: 0, read: 1, reading_list: 2 };
  const shown = useMemo(() => books.filter((b) => tab === "all" || b.status === tab)
    .sort((a, b) => order[a.status] - order[b.status] || (b.finishedAt ?? "").localeCompare(a.finishedAt ?? "")), [books, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = books.find((b) => b.id === openId) ?? null;
  const viewIndex = VIEWS.indexOf(view);

  return (
    <main className="mx-auto max-w-[1120px] px-5 pb-28 sm:px-8">
      <ProfileHeader profile={profile} />

      <nav className="mt-12 flex items-end justify-between gap-3 border-b border-hair">
        <div ref={tabsRef} className="relative -mb-px flex min-w-0 flex-1 gap-4 overflow-x-auto scrollbar-none sm:gap-8" role="tablist">
          {TABS.map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={"cursor-pointer whitespace-nowrap border-b border-transparent pb-3 text-[14px] transition-colors duration-300 " + (tab === t ? "text-ink" : "text-muted hover:text-ink")}
            >
              {t === "all" ? "All" : LABEL[t]}
            </button>
          ))}
          <span className="tab-ink pointer-events-none absolute bottom-0 left-0 h-px bg-ink" style={{ width: tabInk.w, transform: "translateX(" + tabInk.x + "px)" }} />
        </div>
        <div className="relative mb-2 flex shrink-0 gap-1" aria-label="View">
          <span className="view-pill pointer-events-none absolute top-0 left-0 h-8 w-8 rounded-md bg-surface-2" style={{ transform: "translateX(" + viewIndex * 36 + "px)" }} />
          <ViewBtn active={view === "gallery"} onClick={() => changeView("gallery")} label="Cover gallery">
            <rect x="3.2" y="3.2" width="5.8" height="5.8" />
            <rect x="11" y="3.2" width="5.8" height="5.8" />
            <rect x="3.2" y="11" width="5.8" height="5.8" />
            <rect x="11" y="11" width="5.8" height="5.8" />
          </ViewBtn>
          <ViewBtn active={view === "shelf"} onClick={() => changeView("shelf")} label="Shelf view">
            <path d="M3 4v12M7 6v10M11 3v13M15 7v9M2 16.5h16" />
          </ViewBtn>
          <ViewBtn active={view === "rating"} onClick={() => changeView("rating")} label="Rating view">
            <path d="M10 2.6l1.7 4.1 4.4.4-3.3 2.9 1 4.3L10 12.2 6.2 14.3l1-4.3-3.3-2.9 4.4-.4z" />
          </ViewBtn>
        </div>
      </nav>

      <section className={"view-swap " + (view === "rating" ? "mt-2" : "mt-10")} key={tab + view}>
        {shown.length === 0 ? (
          <p className="py-24 text-center font-serif text-lg italic text-faint">Nothing here yet.</p>
        ) : view === "shelf" ? (
          <Shelf books={shown} onOpen={setOpenId} />
        ) : view === "rating" ? (
          <RatingList books={shown} onOpen={setOpenId} />
        ) : (
          <Gallery books={shown} onOpen={setOpenId} />
        )}
      </section>

      {open && <Drawer book={open} onClose={() => setOpenId(null)} />}
    </main>
  );
}

function ViewBtn({ active, onClick, label, children }: { active: boolean; onClick: () => void; label: string; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={"relative z-10 cursor-pointer grid h-8 w-8 place-items-center rounded-md transition-colors duration-300 " + (active ? "text-ink" : "text-faint hover:text-muted")}
    >
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.3">{children}</svg>
    </button>
  );
}

function ProfileHeader({ profile }: { profile: Profile }) {
  const banner = profile.bannerUrl ? cssSafeUrl(profile.bannerUrl) : null;
  const avatar = sanitizeHttpUrl(profile.avatarUrl) || "/example-avatar.png";
  return (
    <header className="pt-5 sm:pt-8">
      <div
        className={"grain relative h-36 overflow-hidden rounded-xl border border-hair sm:h-48 " + (banner ? "" : "banner")}
        style={banner ? { background: banner + " center/cover" } : undefined}
      />
      <div className="px-2 sm:px-6">
        <div className="-mt-12 flex flex-wrap items-end justify-between gap-x-4 gap-y-3 sm:-mt-14">
          <div className="flex min-w-0 items-end gap-3 sm:gap-5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={avatar}
              alt={profile.displayName}
              className="relative h-24 w-24 shrink-0 rounded-full border-[6px] border-canvas bg-surface object-cover sm:h-28 sm:w-28"
            />
            <h1 className="truncate pb-1.5 font-serif text-[32px] font-light leading-none tracking-[-0.01em] sm:text-[40px]">{profile.displayName}</h1>
          </div>
          <div className="flex w-full justify-end gap-4 pb-1 text-[13px] sm:w-auto sm:pb-2">
            {profile.socials.map((s) => {
              const href = sanitizeHref(s.href);
              if (!href) return null;
              return (
                <a key={s.label + href} href={href} target="_blank" rel="noopener noreferrer" className="cursor-pointer text-muted transition-colors hover:text-ink">
                  {s.label}
                </a>
              );
            })}
          </div>
        </div>
        {profile.bio && <p className="mt-4 max-w-xl font-serif text-[18px] italic text-muted">{profile.bio}</p>}
      </div>
    </header>
  );
}

function Shelf({ books, onOpen }: { books: Book[]; onOpen: (id: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  return (
    <div className="overflow-x-auto scrollbar-none pt-6">
      <div className="relative inline-flex min-w-full items-end gap-[3px] px-1">
        {books.map((b) => {
          const w = Math.round(Math.max(24, Math.min(58, (b.pages ?? 250) / 9)));
          const h = 236 + (hash(b.id) % 6) * 8;
          const c = tone(b), light = isLight(c);
          const up = hover === b.id;
          return (
            <div key={b.id} className="relative" onMouseEnter={() => setHover(b.id)} onMouseLeave={() => setHover(null)}>
              <button
                onClick={() => onOpen(b.id)}
                aria-label={b.title + " by " + b.author}
                className="spine cursor-pointer relative flex flex-col items-center justify-between overflow-hidden rounded-[2px] py-4 focus-visible:outline focus-visible:outline-1 focus-visible:outline-ink"
                style={{
                  width: w,
                  height: h,
                  transform: up ? "translateY(-14px)" : "none",
                  background: "linear-gradient(90deg, rgba(0,0,0,.28), rgba(255,255,255,.07) 30%, rgba(255,255,255,.02) 60%, rgba(0,0,0,.3)), " + c,
                  boxShadow: up ? "0 18px 30px -12px rgba(0,0,0,.8)" : "inset 0 0 0 1px rgba(255,255,255,.04)",
                  color: light ? "rgba(20,20,20,.85)" : "rgba(252,252,252,.86)",
                }}
              >
                <span className="block h-px w-1/2 opacity-30" style={{ background: "currentColor" }} />
                <span className="spine-text min-h-0 flex-1 truncate py-3 font-serif font-light" style={{ fontSize: Math.min(16, w * 0.42) }}>
                  {b.title}
                </span>
                <span className="font-mono text-[9px] uppercase tracking-[0.1em] opacity-55">
                  {b.author.split(/[\s&]/)[0].slice(0, 3)}
                </span>
                {b.status === "reading" && <span className="absolute top-0 h-[3px] w-full bg-ink/70" aria-hidden />}
              </button>
            </div>
          );
        })}
      </div>
      <div className="h-px w-full bg-[rgba(255,255,255,0.14)]" />
      <div className="h-6 w-full bg-gradient-to-b from-black/30 to-transparent" />
    </div>
  );
}

function Gallery({ books, onOpen }: { books: Book[]; onOpen: (id: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-x-8 gap-y-14 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
      {books.map((b, i) => (
        <button key={b.id} onClick={() => onOpen(b.id)} className="rise group cursor-pointer flex flex-col items-center text-left focus-visible:outline-none" style={{ animationDelay: Math.min(i, 12) * 28 + "ms" }}>
          <Book3D book={{ ...b, spineColor: tone(b) }} width={140} rest={{ x: 0, y: -18 }} />
          <div className="mt-6 w-[150px]">
            <div className="truncate font-serif text-[15px] text-ink group-hover:underline group-focus-visible:underline">{b.title}</div>
            <div className="truncate text-[12px] text-faint">{b.author}</div>
          </div>
        </button>
      ))}
    </div>
  );
}

function RatingList({ books, onOpen }: { books: Book[]; onOpen: (id: string) => void }) {
  const ranked = useMemo(() => [...books].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || a.title.localeCompare(b.title)), [books]);
  return (
    <div className="divide-y divide-hair">
      {ranked.map((b, i) => {
        const c = tone(b);
        return (
          <button
            key={b.id}
            onClick={() => onOpen(b.id)}
            className="rise group flex w-full cursor-pointer items-center gap-5 py-4 text-left transition-colors duration-300 hover:bg-surface/60 focus-visible:bg-surface/60 focus-visible:outline-none sm:gap-6 sm:py-5"
            style={{ animationDelay: Math.min(i, 14) * 24 + "ms" }}
          >
            <span className="relative h-[72px] w-12 shrink-0 overflow-hidden rounded-[2px] shadow-[0_8px_18px_-10px_rgba(0,0,0,.8)]" style={{ background: c }}>
              {sanitizeHttpUrl(b.coverUrl) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={sanitizeHttpUrl(b.coverUrl)!} alt="" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]" />
              ) : (
                <span className="block h-full w-full" style={{ fontSize: 8 }}>
                  <FallbackCover title={b.title} author={b.author} color={c} />
                </span>
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-serif text-[17px] text-ink group-hover:underline">{b.title}</span>
              <span className="mt-1 block truncate text-[12px] text-faint">{b.author}</span>
            </span>
            <span className="shrink-0 text-right">
              <Stars n={b.rating ?? 0} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

function Stars({ n }: { n: number }) {
  return (
    <span className="tracking-[2px]" aria-label={n ? n + " out of 5" : "Unrated"}>
      {[1, 2, 3, 4, 5].map((i) => <span key={i} className={i <= n ? "text-ink" : "text-faint/50"}>★</span>)}
    </span>
  );
}

function lockScroll() {
  const html = document.documentElement;
  const body = document.body;
  const gap = Math.max(0, window.innerWidth - html.clientWidth);
  const prev = { html: html.style.overflow, body: body.style.overflow, pad: body.style.paddingRight };
  html.style.overflow = "hidden";
  body.style.overflow = "hidden";
  if (gap > 0) body.style.paddingRight = gap + "px";
  return () => {
    html.style.overflow = prev.html;
    body.style.overflow = prev.body;
    body.style.paddingRight = prev.pad;
  };
}

function Drawer({ book, onClose }: { book: Book; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  const close = useCallback(() => {
    if (leaving) return;
    setLeaving(true);
    window.setTimeout(onClose, 320);
  }, [leaving, onClose]);
  const esc = useCallback((e: KeyboardEvent) => { if (e.key === "Escape") close(); }, [close]);
  useEffect(() => {
    document.addEventListener("keydown", esc);
    const unlock = lockScroll();
    ref.current?.focus();
    return () => { document.removeEventListener("keydown", esc); unlock(); };
  }, [esc]);

  const meta: [string, string][] = [
    ["Status", LABEL[book.status]],
    ...(book.status === "read" && book.finishedAt ? [["Finished", fmtDate(book.finishedAt)] as [string, string]] : []),
    ...(book.pages ? [["Pages", String(book.pages)] as [string, string]] : []),
    ...(book.language ? [["Language", book.language] as [string, string]] : []),
    ...(book.themes.length ? [["Themes", book.themes.join(", ")] as [string, string]] : []),
  ];

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={book.title}>
      <div className={"absolute inset-0 bg-black/60 backdrop-blur-[2px] " + (leaving ? "fade-out" : "fade")} onClick={close} />
      <div ref={ref} tabIndex={-1} className={(leaving ? "drawer-out" : "drawer") + " absolute right-0 top-0 flex h-full w-full max-w-[480px] flex-col overflow-y-auto border-l border-hair bg-surface outline-none"}>
        <div className="flex justify-end p-4">
          <button onClick={close} aria-label="Close" className="cursor-pointer grid h-8 w-8 place-items-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-ink">
            <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.4"><path d="M3 3l10 10M13 3L3 13" /></svg>
          </button>
        </div>
        <div className="flex flex-col items-center pb-10 pt-4">
          <Book3D book={{ ...book, spineColor: tone(book) }} width={200} rest={{ x: 4, y: -30 }} draggable />
        </div>
        <div className="border-t border-hair px-7 py-8 sm:px-9">
          <h2 className="font-serif text-[30px] font-light leading-[1.1]">{book.title}</h2>
          <div className="mt-2 text-[15px] text-muted">{book.author}</div>
          {book.rating != null && <div className="mt-4 text-[15px]"><Stars n={book.rating} /></div>}

          <dl className="mt-7 grid grid-cols-[96px_1fr] gap-y-2.5 text-[13px]">
            {meta.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="font-mono text-[11px] uppercase tracking-[0.1em] leading-[19px] text-faint">{k}</dt>
                <dd className="text-muted">{v}</dd>
              </div>
            ))}
          </dl>

          {book.thoughts?.trim() && (
            <section className="mt-9">
              <h3 className="font-mono text-[11px] uppercase tracking-[0.12em] text-faint">Thoughts</h3>
              <p className="mt-3 whitespace-pre-line font-serif text-[18px] leading-[1.55] text-ink/90">{book.thoughts}</p>
            </section>
          )}

          {book.quotes?.length > 0 && (
            <section className="mt-9">
              <h3 className="font-mono text-[11px] uppercase tracking-[0.12em] text-faint">Quotes</h3>
              <div className="mt-4 space-y-6">
                {book.quotes.slice(0, 3).map((q, i) => (
                  <blockquote key={i} className="border-l border-[rgba(255,255,255,0.18)] pl-5">
                    <p className="font-serif text-[18px] italic leading-[1.5] text-ink/90">“{q.text}”</p>
                    {q.page != null && <footer className="mt-2 font-mono text-[11px] text-faint">p. {q.page}</footer>}
                  </blockquote>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

export { FallbackCover };
