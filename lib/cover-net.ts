import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { MAX_IMAGE_BYTES, sniffImage } from "@/lib/image";
import { sanitizeHttpUrl } from "@/lib/safe";

const COVER_FETCH_MS = 8_000;
const MAX_COVER_REDIRECTS = 3;
const MAX_CONCURRENT_FETCHES = 2;

let activeFetches = 0;
const fetchWaiters: Array<() => void> = [];

function ipv4Octets(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function expandIpv6(ip: string): number[] | null {
  const raw = ip.trim().toLowerCase();
  if (!raw || raw.includes(".")) return null;
  const halves = raw.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part ? part.split(":") : []);
  const head = parse(halves[0] ?? "");
  const tail = halves.length === 2 ? parse(halves[1] ?? "") : [];
  if ([...head, ...tail].some((h) => !/^[0-9a-f]{1,4}$/.test(h))) return null;
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 && head.length !== 8) return null;
  if (halves.length === 2 && fill < 0) return null;
  const groups = halves.length === 2 ? [...head, ...Array(fill).fill("0"), ...tail] : head;
  if (groups.length !== 8) return null;
  return groups.map((g) => parseInt(g, 16));
}

function ipv4FromMapped(ip: string): string | null {
  const v = ip.trim().toLowerCase();
  if (v.startsWith("::ffff:")) {
    const rest = v.slice(7);
    if (isIP(rest) === 4) return rest;
  }
  const groups = expandIpv6(v);
  if (!groups) return null;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const hi = groups[6];
    const lo = groups[7];
    return [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255].join(".");
  }
  return null;
}

function isBlockedIpv4(ip: string): boolean {
  const o = ipv4Octets(ip);
  if (!o) return true;
  const [a, b] = o;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0 && o[2] === 0) return true;
  if (a === 192 && b === 88 && o[2] === 99) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && o[2] === 100) return true;
  if (a === 203 && b === 0 && o[2] === 113) return true;
  if (a >= 224) return true;
  return false;
}

/** True for loopback, private, link-local, CGNAT, multicast, NAT64, and other non-public addresses. */
export function isBlockedIp(ip: string): boolean {
  const v = ip.trim().toLowerCase();
  if (!v) return true;

  const mapped = ipv4FromMapped(v);
  if (mapped) return isBlockedIpv4(mapped);

  if (isIP(v) === 4) return isBlockedIpv4(v);

  if (isIP(v) === 6) {
    const groups = expandIpv6(v);
    if (!groups) return true;
    if (groups.every((g) => g === 0)) return true;
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true;
    if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((groups[0] & 0xffc0) === 0xfec0) return true; // fec0::/10
    if ((groups[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true; // 2001:db8::/32
    if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true; // 100::/64
    // NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48
    if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
      if (groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) return true;
      if (groups[2] === 1) return true;
    }
    return false;
  }

  return true;
}

function hostnameOf(url: URL): string {
  return url.hostname.replace(/\.$/, "").toLowerCase();
}

function isBlockedHostname(hostname: string): boolean {
  const h = hostname.replace(/\.$/, "").toLowerCase();
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) {
    return true;
  }
  if (isIP(h) && isBlockedIp(h)) return true;
  return false;
}

export type ResolvedCoverTarget = {
  url: URL;
  ip: string;
};

export async function resolvePublicCoverTarget(raw: string): Promise<ResolvedCoverTarget> {
  const sanitized = sanitizeHttpUrl(raw, false);
  if (!sanitized) throw new Error("invalid cover url");
  const url = new URL(sanitized);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("invalid cover url");
  if (url.username || url.password) throw new Error("invalid cover url");
  const host = hostnameOf(url);
  if (isBlockedHostname(host)) throw new Error("blocked cover host");

  if (isIP(host)) {
    if (isBlockedIp(host)) throw new Error("blocked cover host");
    return { url, ip: host };
  }

  const records = await lookup(host, { all: true, verbatim: true });
  if (!records.length) throw new Error("cover host did not resolve");
  if (records.some((r) => isBlockedIp(r.address))) throw new Error("blocked cover host");
  return { url, ip: records[0].address };
}

async function withFetchSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeFetches >= MAX_CONCURRENT_FETCHES) {
    await new Promise<void>((resolve) => fetchWaiters.push(resolve));
  }
  activeFetches += 1;
  try {
    return await fn();
  } finally {
    activeFetches -= 1;
    const next = fetchWaiters.shift();
    if (next) next();
  }
}

function readCapped(stream: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    stream.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        stream.destroy();
        reject(new Error("cover too large"));
        return;
      }
      chunks.push(buf);
    });
    stream.on("end", () => resolve(chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0)));
    stream.on("error", reject);
  });
}

type PinnedResponse = {
  status: number;
  location: string | null;
  body: Buffer;
};

function pinnedRequest(target: ResolvedCoverTarget): Promise<PinnedResponse> {
  const { url, ip } = target;
  const lib = url.protocol === "https:" ? https : http;
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  const hostHeader = url.port ? url.hostname + ":" + url.port : url.hostname;

  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: ip,
        ...(url.protocol === "https:" ? { servername: url.hostname } : {}),
        port,
        path: url.pathname + url.search,
        method: "GET",
        headers: {
          Host: hostHeader,
          Accept: "image/jpeg,image/png,image/webp,image/gif,image/avif",
        },
        timeout: COVER_FETCH_MS,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === "string" ? res.headers.location : null;
        if (status >= 300 && status < 400) {
          res.resume();
          resolve({ status, location, body: Buffer.alloc(0) });
          return;
        }
        readCapped(res, MAX_IMAGE_BYTES)
          .then((body) => resolve({ status, location, body }))
          .catch(reject);
      }
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("cover fetch timeout"));
    });
    req.on("error", reject);
    req.end();
  });
}

export type FetchedCover = { bytes: Buffer; mime: string; ext: string };

/**
 * Download an off-host cover using a DNS-pinned public address.
 * Redirect hops are re-resolved and re-pinned independently.
 */
export async function fetchExternalCover(rawUrl: string): Promise<FetchedCover> {
  return withFetchSlot(async () => {
    let current = rawUrl;
    for (let hop = 0; hop <= MAX_COVER_REDIRECTS; hop++) {
      const target = await resolvePublicCoverTarget(current);
      const res = await pinnedRequest(target);
      if (res.status >= 300 && res.status < 400) {
        if (!res.location || hop === MAX_COVER_REDIRECTS) throw new Error("cover redirect rejected");
        current = new URL(res.location, target.url).toString();
        continue;
      }
      if (res.status < 200 || res.status >= 300) throw new Error("cover fetch failed");
      const sniffed = sniffImage(res.body);
      if (!sniffed) throw new Error("cover is not an image");
      return { bytes: res.body, mime: sniffed.mime, ext: sniffed.ext };
    }
    throw new Error("cover redirect rejected");
  });
}
