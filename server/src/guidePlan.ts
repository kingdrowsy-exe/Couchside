/** Planner for guide actions. No disk and no ffmpeg, so the rules can be tested on their own. */

export interface PlannedListing {
  title: string;
  start: number;
  end: number;
}

export interface PlannedRecording {
  channelId: number;
  title: string;
  start: number;
  end: number;
  series: boolean;
}

export function programTitleKey(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Xtream timeshift wants `YYYY-MM-DD:HH-MM` in UTC. */
export function timeshiftStamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}:${p(d.getUTCHours())}-${p(d.getUTCMinutes())}`;
}

export function timeshiftDurationMinutes(start: number, end: number): number {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 1;
  return Math.max(1, Math.round((end - start) / 60_000));
}

/** A catch-up request is a finished program inside the provider's archive window. */
export function canCatchUp(end: number, now: number, archive: boolean | undefined, archiveDays: number | undefined): boolean {
  if (archive === false || !Number.isFinite(end) || end <= 0 || end > now) return false;
  if (archiveDays && archiveDays > 0 && now - end > archiveDays * 24 * 60 * 60 * 1000) return false;
  return true;
}

export function sameProgram(a: PlannedRecording, b: PlannedRecording): boolean {
  return a.channelId === b.channelId && a.start === b.start;
}

/** Future airings of the same title on this channel, plus the one the user clicked. */
export function expandSeries(
  channelId: number,
  title: string,
  start: number,
  end: number,
  listings: PlannedListing[],
  now: number,
): PlannedRecording[] {
  const key = programTitleKey(title);
  const picked: PlannedRecording = { channelId, title, start, end, series: true };
  const more = listings
    .filter((listing) => programTitleKey(listing.title) === key && listing.end > now)
    .map((listing) => ({ channelId, title: listing.title, start: listing.start, end: listing.end, series: true }));
  const all = [picked, ...more].filter((item) => item.end > now);
  const seen = new Set<number>();
  return all.filter((item) => {
    if (seen.has(item.start)) return false;
    seen.add(item.start);
    return true;
  });
}

export function dueToStart(jobs: PlannedRecording[], now: number): PlannedRecording[] {
  return jobs.filter((job) => now >= job.start && now < job.end - 15_000);
}

export function recordingSecondsLeft(end: number, now: number): number {
  return Math.max(30, Math.ceil((end - now) / 1000));
}
