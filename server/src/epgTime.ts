/** Epoch milliseconds from an Xtream EPG field (unix seconds or an ISO string). */
export function epgTime(value: string): number {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : n * 1000;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? 0 : t;
}
