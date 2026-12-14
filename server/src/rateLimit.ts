export const READ_LIMIT = { capacity: 8, refillPerSecond: 1 };

const LIMITED_PREFIXES = [
  "/api/sports/scoreboard",
  "/api/ondemand",
  "/api/popular",
  "/api/details/",
  "/api/live/channels",
  "/api/live/epg",
  "/api/trakt/watchlist",
  "/api/trakt/recommendations",
  "/api/tmdb-lookup",
  "/api/sources",
  "/api/match",
];

interface Bucket {
  tokens: number;
  updatedAt: number;
}

export function createRateLimiter(options: {
  capacity: number;
  refillPerSecond: number;
  now?: () => number;
  maxKeys?: number;
}) {
  const buckets = new Map<string, Bucket>();
  const nowFn = options.now ?? Date.now;
  const maxKeys = options.maxKeys ?? 400;

  return {
    allow(key: string): boolean {
      const now = nowFn();
      const bucket = buckets.get(key);
      if (!bucket) {
        if (buckets.size >= maxKeys) {
          const oldest = buckets.keys().next().value;
          if (oldest !== undefined) buckets.delete(oldest);
        }
        buckets.set(key, { tokens: options.capacity - 1, updatedAt: now });
        return true;
      }
      const elapsedSeconds = Math.max(0, now - bucket.updatedAt) / 1000;
      const tokens = Math.min(options.capacity, bucket.tokens + elapsedSeconds * options.refillPerSecond);
      if (tokens < 1) {
        bucket.tokens = tokens;
        bucket.updatedAt = now;
        return false;
      }
      bucket.tokens = tokens - 1;
      bucket.updatedAt = now;
      return true;
    },
  };
}

export function isRateLimitedRoute(url: string): boolean {
  const path = url.split("?")[0] ?? url;
  return LIMITED_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix));
}

/** One bucket per path and query, so a refresh loop cannot stampede upstream. */
export function rateLimitKey(url: string): string {
  return url.split("#")[0] ?? url;
}
