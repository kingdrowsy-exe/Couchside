export interface ProgramListing {
  id: string;
  title: string;
  start: string;
  end: string;
}

export interface ScoreSides {
  away: { abbr: string; score?: number };
  home: { abbr: string; score?: number };
}

/** Epoch milliseconds from an Xtream EPG field (unix seconds or an ISO string). */
export function programTime(value: string): number {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : n * 1000;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? 0 : t;
}

export interface NowNext {
  now: ProgramListing | null;
  next: ProgramListing | null;
}

/** The listing covering `now`, and the one that starts after it. */
export function nowAndNext(listings: ProgramListing[], now = Date.now()): NowNext {
  const ordered = listings
    .map((listing) => ({ listing, start: programTime(listing.start), end: programTime(listing.end) }))
    .filter((item) => item.start > 0 && item.end > item.start)
    .sort((a, b) => a.start - b.start);
  const current = ordered.find((item) => item.start <= now && now < item.end) ?? null;
  const upcoming = ordered.find((item) => item.start > (current?.start ?? now - 1) && item.start >= now) ?? null;
  return { now: current?.listing ?? null, next: upcoming?.listing ?? null };
}

/** A finished program the provider still archives. */
export function canCatchUp(endMs: number, now: number, archive: boolean | undefined, archiveDays: number | undefined): boolean {
  if (archive === false || endMs <= 0 || endMs > now) return false;
  if (archiveDays && archiveDays > 0 && now - endMs > archiveDays * 24 * 60 * 60 * 1000) return false;
  return true;
}

export function guideSpan(now: number): { start: number; end: number } {
  return { start: now - 2 * 60 * 60 * 1000, end: now + 4 * 60 * 60 * 1000 };
}

/** Left and width, as percentages of the guide window. Empty when the listing misses the window. */
export function guideBox(
  listing: ProgramListing,
  window: { start: number; end: number },
): { left: number; width: number } | null {
  const start = programTime(listing.start);
  const end = programTime(listing.end);
  if (!start || end <= start) return null;
  const left = Math.max(start, window.start);
  const right = Math.min(end, window.end);
  if (right <= left) return null;
  const span = window.end - window.start;
  return { left: ((left - window.start) / span) * 100, width: ((right - left) / span) * 100 };
}

export interface ScoreSnap {
  away: number;
  home: number;
}

/** A card is due when either side's score goes up. The first reading is not an event. */
export function scoreEvent(previous: ScoreSnap | null, game: ScoreSides): { card: string; snap: ScoreSnap } | null {
  const away = game.away.score;
  const home = game.home.score;
  if (away === undefined || home === undefined) return null;
  const snap = { away, home };
  if (!previous) return { card: "", snap };
  if (away < previous.away || home < previous.home) return { card: "", snap };
  if (away === previous.away && home === previous.home) return null;
  const who = away > previous.away ? game.away.abbr : game.home.abbr;
  return { card: `${who} scores · ${game.away.abbr} ${away}, ${game.home.abbr} ${home}`, snap };
}
