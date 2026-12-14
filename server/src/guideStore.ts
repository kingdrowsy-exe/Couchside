import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ffmpegBinary } from "./audioTranscode.js";
import { getGuideEpg, liveStreamUrl } from "./clients/xtream.js";
import { epgTime } from "./epgTime.js";
import {
  dueToStart,
  expandSeries,
  programTitleKey,
  recordingSecondsLeft,
  type PlannedListing,
  type PlannedRecording,
} from "./guidePlan.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface Reminder {
  id: string;
  channelId: number;
  channelName: string;
  title: string;
  start: number;
  end: number;
}

export interface Recording extends PlannedRecording {
  id: string;
  status: "scheduled" | "recording" | "done" | "failed";
  file?: string;
  error?: string;
}

interface GuideFile {
  reminders: Reminder[];
  recordings: Recording[];
}

function paths() {
  const dataDir = process.env.DATA_DIR ?? path.join(__dirname, "..", "data");
  return { dataDir, file: path.join(dataDir, "guide.json"), recordings: path.join(dataDir, "recordings") };
}

function readFile(): GuideFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(paths().file, "utf8")) as GuideFile;
    return { reminders: parsed.reminders ?? [], recordings: parsed.recordings ?? [] };
  } catch {
    return { reminders: [], recordings: [] };
  }
}

function writeFile(data: GuideFile) {
  const { dataDir, file } = paths();
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

export function listGuide(): GuideFile {
  return readFile();
}

export function addReminder(input: Omit<Reminder, "id">): Reminder {
  const data = readFile();
  const reminder: Reminder = { ...input, id: `${input.channelId}-${input.start}` };
  data.reminders = data.reminders.filter((item) => item.id !== reminder.id);
  data.reminders.push(reminder);
  writeFile(data);
  return reminder;
}

export function removeReminder(id: string) {
  const data = readFile();
  data.reminders = data.reminders.filter((item) => item.id !== id);
  writeFile(data);
}

function remember(jobs: PlannedRecording[]): Recording[] {
  const data = readFile();
  const added: Recording[] = [];
  for (const job of jobs) {
    if (data.recordings.some((item) => item.channelId === job.channelId && item.start === job.start && item.status !== "failed")) {
      continue;
    }
    const recording: Recording = { ...job, id: `${job.channelId}-${job.start}`, status: "scheduled" };
    data.recordings.push(recording);
    added.push(recording);
  }
  writeFile(data);
  return added;
}

export async function addRecording(input: {
  channelId: number;
  title: string;
  start: number;
  end: number;
  series: boolean;
}): Promise<Recording[]> {
  let listings: PlannedListing[] = [];
  if (input.series) {
    try {
      const epg = await getGuideEpg(input.channelId);
      listings = epg
        .map((listing) => ({ title: listing.title, start: epgTime(listing.start), end: epgTime(listing.end) }))
        .filter((listing) => listing.start > 0 && listing.end > listing.start);
    } catch {
      listings = [];
    }
  }
  const jobs = input.series
    ? expandSeries(input.channelId, input.title, input.start, input.end, listings, Date.now())
    : [{ ...input }];
  return remember(jobs);
}

export function removeRecording(id: string) {
  const data = readFile();
  data.recordings = data.recordings.filter((item) => item.id !== id);
  writeFile(data);
  running.get(id)?.kill();
  running.delete(id);
}

const running = new Map<string, ChildProcess>();

function patch(id: string, fields: Partial<Recording>) {
  const data = readFile();
  data.recordings = data.recordings.map((item) => (item.id === id ? { ...item, ...fields } : item));
  writeFile(data);
}

export async function runDueRecordings(now = Date.now()) {
  const binary = ffmpegBinary();
  const data = readFile();
  const due = dueToStart(
    data.recordings.filter((item) => item.status === "scheduled"),
    now,
  );
  if (!binary) {
    for (const job of due) patch(job.channelId + "-" + job.start, { status: "failed", error: "ffmpeg is not available" });
    return;
  }
  const { recordings } = paths();
  fs.mkdirSync(recordings, { recursive: true });
  for (const job of due) {
    const id = `${job.channelId}-${job.start}`;
    if (running.has(id)) continue;
    let url: string;
    try {
      url = liveStreamUrl(job.channelId);
    } catch {
      patch(id, { status: "failed", error: "Xtream is not connected" });
      continue;
    }
    const safe = programTitleKey(job.title).slice(0, 40) || "program";
    const file = path.join(recordings, `${safe}-${id}.ts`);
    const child = spawn(
      binary,
      ["-hide_banner", "-loglevel", "error", "-y", "-i", url, "-c", "copy", "-t", String(recordingSecondsLeft(job.end, now)), file],
      { windowsHide: true, stdio: "ignore" },
    );
    running.set(id, child);
    patch(id, { status: "recording", file });
    child.once("close", (code) => {
      running.delete(id);
      patch(id, code === 0 ? { status: "done" } : { status: "failed", error: `ffmpeg exited ${code}` });
    });
  }
}

export function startGuideRunner() {
  const timer = setInterval(() => {
    void runDueRecordings().catch(() => {});
  }, 15_000);
  timer.unref?.();
  void runDueRecordings().catch(() => {});
}
