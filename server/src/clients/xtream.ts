import { NotConfiguredError, settingsStore } from "../settingsStore.js";

export interface XtreamCategory {
  category_id: string;
  category_name: string;
}

export interface XtreamLiveStream {
  stream_id: number;
  name: string;
  stream_icon?: string;
  category_id: string;
  tv_archive?: number | string;
  tv_archive_duration?: number | string;
}

export interface XtreamEpgEntry {
  id: string;
  title: string;
  start: string;
  end: string;
  description?: string;
}

interface RawEpgEntry {
  id: string | number;
  title: string;
  start: string;
  end: string;
  start_timestamp?: string | number;
  stop_timestamp?: string | number;
  description?: string;
}

function requireXtream() {
  const xtream = settingsStore.getXtream();
  if (!xtream) {
    throw new NotConfiguredError("xtream");
  }
  return xtream;
}

function apiUrl(action: string, extra: Record<string, string> = {}) {
  const xtream = requireXtream();
  const url = new URL(`${xtream.baseUrl}/player_api.php`);
  url.searchParams.set("username", xtream.username);
  url.searchParams.set("password", xtream.password);
  url.searchParams.set("action", action);
  for (const [key, value] of Object.entries(extra)) {
    url.searchParams.set(key, value);
  }
  return url;
}

async function xtreamFetch<T>(action: string, extra: Record<string, string> = {}): Promise<T> {
  const res = await fetch(apiUrl(action, extra));
  if (!res.ok) {
    throw new Error(`Xtream request failed: ${res.status} action=${action}`);
  }
  return (await res.json()) as T;
}

export async function listLiveCategories(): Promise<XtreamCategory[]> {
  return xtreamFetch<XtreamCategory[]>("get_live_categories");
}

export async function listLiveStreams(): Promise<XtreamLiveStream[]> {
  return xtreamFetch<XtreamLiveStream[]>("get_live_streams");
}

function decodeBase64Maybe(value: string): string {
  try {
    return Buffer.from(value, "base64").toString("utf-8");
  } catch {
    return value;
  }
}

function mapEpg(listings: RawEpgEntry[]): XtreamEpgEntry[] {
  return listings.map((entry) => ({
    id: String(entry.id),
    title: decodeBase64Maybe(entry.title),
    start: entry.start_timestamp ? String(entry.start_timestamp) : entry.start,
    end: entry.stop_timestamp ? String(entry.stop_timestamp) : entry.end,
    description: entry.description ? decodeBase64Maybe(entry.description) : undefined,
  }));
}

export async function getShortEpg(streamId: number, limit = 8): Promise<XtreamEpgEntry[]> {
  const data = await xtreamFetch<{ epg_listings?: RawEpgEntry[] }>("get_short_epg", {
    stream_id: String(streamId),
    limit: String(limit),
  });
  return mapEpg(data.epg_listings ?? []);
}

/** A wider listing for the guide. Falls back to the short list when the panel has no table. */
export async function getGuideEpg(streamId: number): Promise<XtreamEpgEntry[]> {
  try {
    const data = await xtreamFetch<{ epg_listings?: RawEpgEntry[] }>("get_simple_data_table", {
      stream_id: String(streamId),
    });
    if (data.epg_listings?.length) return mapEpg(data.epg_listings);
  } catch {
    // The short list still has now and the next few programs.
  }
  return getShortEpg(streamId, 24);
}

export function timeshiftStreamUrl(streamId: number, startMs: number, endMs: number): string {
  const xtream = requireXtream();
  const minutes = Math.max(1, Math.round((endMs - startMs) / 60_000));
  const d = new Date(startMs);
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}:${p(d.getUTCHours())}-${p(d.getUTCMinutes())}`;
  return `${xtream.baseUrl}/timeshift/${xtream.username}/${xtream.password}/${minutes}/${stamp}/${streamId}.m3u8`;
}

export function liveStreamUrl(streamId: number, extension = "m3u8"): string {
  const xtream = requireXtream();
  return `${xtream.baseUrl}/live/${xtream.username}/${xtream.password}/${streamId}.${extension}`;
}
