"use client";
import { useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { Book } from "@/lib/books";
import { sanitizeHttpUrl } from "@/lib/safe";

type Props = {
  book: Pick<Book, "title" | "author" | "coverUrl" | "backCoverUrl" | "backText" | "isbn" | "spineColor" | "pages">;
  width: number;
  rest?: { x: number; y: number };
  hoverTilt?: boolean;
  draggable?: boolean;
  shadow?: boolean;
};

export function depthFor(pages: number | null | undefined, width: number) {
  const p = pages ?? 260;
  return Math.round(width * Math.min(0.24, Math.max(0.07, p / 2600)));
}

function isLightHex(hex: string) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return false;
  const n = parseInt(m[1], 16);
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150;
}

export function FallbackCover({ title, author, color }: { title: string; author: string; color: string }) {
  const light = isLightHex(color);
  return (
    <div
      className="flex h-full w-full flex-col justify-between p-[9%]"
      style={{ background: color, color: light ? "rgba(20,20,20,.9)" : "rgba(252,252,252,.92)" }}
    >
      <div className="font-serif text-[clamp(10px,1.1em,22px)] leading-[1.1]">{title}</div>
      <div className="font-mono text-[0.55em] uppercase tracking-[0.14em] opacity-60">{author}</div>
    </div>
  );
}

export default function Book3D({ book, width, rest = { x: 0, y: -28 }, hoverTilt = true, draggable = false, shadow = true }: Props) {
  const w = width, h = Math.round(width * 1.5), d = depthFor(book.pages, width);
  const color = book.spineColor ?? "#2a2a2a";
  const light = isLightHex(color);
  const [rot, setRot] = useState(rest);
  const [hover, setHover] = useState(false);
  const [drag, setDrag] = useState(false);
  const start = useRef<{ px: number; py: number; x: number; y: number } | null>(null);

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggable) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    start.current = { px: e.clientX, py: e.clientY, x: rot.x, y: rot.y };
    setDrag(true);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag || !start.current) return;
    const s = start.current;
    setRot({ x: Math.max(-45, Math.min(45, s.x - (e.clientY - s.py) * 0.4)), y: s.y + (e.clientX - s.px) * 0.65 });
  };
  const onUp = () => { setDrag(false); start.current = null; };

  const r = hover && hoverTilt && !drag ? { x: rot.x + 4, y: rot.y + 16 } : rot;
  const yaw = (r.y * Math.PI) / 180;
  const shadowShift = Math.sin(yaw) * w * 0.18;
  const shadowScale = Math.max(0.72, Math.cos(yaw));
  const aaFace: CSSProperties = {
    position: "absolute",
    outline: "1px solid transparent",
    backfaceVisibility: "hidden",
    WebkitBackfaceVisibility: "hidden",
  };
  const face = (s: CSSProperties): CSSProperties => ({ ...aaFace, ...s });
  const radius = Math.max(2, w * 0.02);

  return (
    <div
      className={"book-scene relative select-none " + (draggable ? (drag ? "cursor-grabbing" : "cursor-grab") : "")}
      style={{ width: w, height: h, touchAction: draggable ? "none" : undefined }}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => { setHover(false); onUp(); }}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
      onDoubleClick={() => draggable && setRot(rest)}
    >
      {shadow && (
        <div
          aria-hidden
          className="book-shadow pointer-events-none absolute left-1/2 transition-all duration-500"
          style={{
            bottom: -h * 0.13,
            width: w * (hover ? 1.12 : 1.02) * shadowScale,
            height: h * 0.11,
            opacity: hover ? 0.9 : 0.7,
            transform: "translateX(calc(-50% + " + shadowShift + "px))",
          }}
        />
      )}
      <div
        className={"book " + (drag ? "dragging" : "")}
        style={{ width: w, height: h, transform: "rotateX(" + r.x + "deg) rotateY(" + r.y + "deg)" }}
      >
        {/* front cover */}
        <div
          className="face overflow-hidden"
          style={face({
            inset: 0,
            transform: "translateZ(" + d / 2 + "px)",
            borderRadius: "1px " + radius + "px " + radius + "px 1px",
            background: color,
          })}
        >
          {sanitizeHttpUrl(book.coverUrl) ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={sanitizeHttpUrl(book.coverUrl)!}
              alt={book.title + " cover"}
              draggable={false}
              decoding="async"
              style={{ imageRendering: "auto" }}
              className="h-full w-full object-cover"
            />
          ) : (
            <div style={{ fontSize: w / 9 }} className="h-full w-full">
              <FallbackCover title={book.title} author={book.author} color={color} />
            </div>
          )}
          <div className="cover-sheen pointer-events-none absolute inset-0" />
        </div>

        {/* back cover */}
        <div
          className="face overflow-hidden"
          style={face({
            inset: 0,
            transform: "rotateY(180deg) translateZ(" + d / 2 + "px)",
            background: color,
            borderRadius: radius + "px 1px 1px " + radius + "px",
            boxShadow: "inset 0 0 0 1px rgba(255,255,255,.05)",
            color: light ? "rgba(20,20,20,.88)" : "rgba(252,252,252,.88)",
          })}
        >
          {sanitizeHttpUrl(book.backCoverUrl) ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={sanitizeHttpUrl(book.backCoverUrl)!}
              alt={book.title + " back cover"}
              draggable={false}
              decoding="async"
              style={{ imageRendering: "auto" }}
              className="h-full w-full object-cover"
            />
          ) : (
            <div
              className="flex h-full w-full flex-col justify-between"
              style={{ padding: Math.round(w * 0.11) + "px " + Math.round(w * 0.12) + "px" }}
            >
              <div>
                <div
                  className="font-mono uppercase tracking-[0.14em] opacity-55"
                  style={{ fontSize: Math.max(6, Math.round(w * 0.036)) }}
                >
                  {book.title}
                </div>
                <div className="mt-2 h-px w-8 opacity-25" style={{ background: "currentColor" }} />
                {book.backText?.trim() ? (
                  <p
                    className="mt-3 font-serif leading-[1.45] opacity-90"
                    style={{
                      fontSize: Math.max(7, Math.min(11, w * 0.052)),
                      display: "-webkit-box",
                      WebkitLineClamp: 11,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {book.backText}
                  </p>
                ) : (
                  <p
                    className="mt-3 font-serif italic opacity-50"
                    style={{ fontSize: Math.max(7, Math.min(10.5, w * 0.05)) }}
                  >
                    {book.author}
                  </p>
                )}
              </div>
              <div
                className="flex items-end justify-between border-t pt-2 font-mono uppercase tracking-[0.1em] opacity-55"
                style={{
                  borderColor: light ? "rgba(20,20,20,0.16)" : "rgba(255,255,255,0.14)",
                  fontSize: Math.max(5.5, Math.round(w * 0.032)),
                }}
              >
                <span className="truncate pr-2">{book.author}</span>
                {book.isbn && <span className="shrink-0 opacity-80">{book.isbn}</span>}
              </div>
            </div>
          )}
          <div className="back-sheen pointer-events-none absolute inset-0" />
        </div>

        {/* spine (left) */}
        <div
          className="face flex items-center justify-center overflow-hidden"
          style={face({
            width: d + 1,
            height: h,
            left: (w - d) / 2 - 0.5,
            transform: "rotateY(-90deg) translateZ(" + w / 2 + "px)",
            background: "linear-gradient(90deg, rgba(0,0,0,.35), rgba(255,255,255,.08) 45%, rgba(0,0,0,.25)), " + color,
            color: light ? "rgba(20,20,20,.82)" : "rgba(252,252,252,.84)",
          })}
        >
          <span
            className="spine-text truncate font-serif"
            style={{ fontSize: Math.max(7, Math.min(d * 0.42, 15)), maxHeight: h * 0.86 }}
          >
            {book.title}
          </span>
        </div>

        {/* page edges */}
        <div
          className="face pages"
          style={face({
            width: d + 1,
            height: h,
            top: 0,
            left: (w - d) / 2 - 0.5,
            transform: "rotateY(90deg) translateZ(" + w / 2 + "px)",
            boxShadow: "inset 6px 0 8px rgba(0,0,0,.16)",
          })}
        />
        <div
          className="face pages-h"
          style={face({
            width: w,
            height: d + 1,
            left: 0,
            top: (h - d) / 2 - 0.5,
            transform: "rotateX(90deg) translateZ(" + h / 2 + "px)",
          })}
        />
        <div
          className="face pages-h"
          style={face({
            width: w,
            height: d + 1,
            left: 0,
            top: (h - d) / 2 - 0.5,
            transform: "rotateX(-90deg) translateZ(" + h / 2 + "px)",
          })}
        />
      </div>
    </div>
  );
}
