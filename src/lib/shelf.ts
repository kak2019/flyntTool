export const SHELF_KEY_RE = /^shelf\/(\d{10})_[a-f0-9]{8}\/[^/]+$/;

export function shelfKeyOk(key: string) {
  return SHELF_KEY_RE.test(key);
}

export function shelfExpiry(key: string) {
  const match = key.match(SHELF_KEY_RE);
  return match ? Number(match[1]) : 0;
}

const WINDOW_MS = 60_000;
const MAX_HITS = 30;
const hits = new Map<string, { n: number; t: number }>();

export function shelfClientIp(headers: { get(name: string): string | null }) {
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip") || "local";
}

export function shelfRateLimited(ip: string) {
  const now = Date.now();
  const rec = hits.get(ip);
  if (!rec || now - rec.t > WINDOW_MS) {
    hits.set(ip, { n: 1, t: now });
    return false;
  }
  rec.n += 1;
  return rec.n > MAX_HITS;
}
