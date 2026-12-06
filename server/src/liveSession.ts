import { spawn as nodeSpawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** How long a session stays up after the last viewer leaves, so a playlist poll can return. */
export const SESSION_GRACE_MS = 12_000;

export type LiveDelivery = "proxy" | "session";

/** H.264 + AAC stays on the proxy. HEVC or unplayable audio gets one ffmpeg, when ffmpeg exists. */
export function deliveryFor(needsSession: boolean, ffmpegAvailable: boolean): LiveDelivery {
  return needsSession && ffmpegAvailable ? "session" : "proxy";
}

export function liveFfmpegArgs(inputUrl: string, dir: string): string[] {
  return [
    "-hide_banner",
    "-loglevel", "error",
    "-nostdin",
    "-protocol_whitelist", "http,https,tls,tcp,hls,crypto",
    "-probesize", "5000000",
    "-analyzeduration", "5000000",
    "-fflags", "+genpts+discardcorrupt",
    "-reconnect", "1",
    "-reconnect_streamed", "1",
    "-reconnect_on_http_error", "4xx,5xx",
    "-reconnect_delay_max", "10",
    "-i", inputUrl,
    "-map", "0:v:0",
    "-map", "0:a:0?",
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-c:a", "aac",
    "-b:a", "192k",
    "-ac", "2",
    "-f", "hls",
    "-hls_time", "4",
    "-hls_list_size", "6",
    "-hls_flags", "independent_segments+delete_segments+omit_endlist",
    "-hls_segment_type", "mpegts",
    "-hls_segment_filename", path.join(dir, "seg%04d.ts"),
    path.join(dir, "index.m3u8"),
  ];
}

export function rewriteSessionPlaylist(body: string, channelId: string): string {
  const media = (raw: string) => {
    const name = path.basename(raw.split("?")[0]);
    return `/api/stream/live/${encodeURIComponent(channelId)}/media/${encodeURIComponent(name)}`;
  };
  return body
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) return line.replace(/URI="([^"]+)"/g, (_match, uri) => `URI="${media(uri)}"`);
      return media(trimmed);
    })
    .join("\n");
}

export interface Spawned {
  kill(signal?: NodeJS.Signals): boolean;
  once(event: "close" | "error", listener: () => void): void;
}

interface Session {
  id: string;
  dir: string;
  child: Spawned;
  inflight: number;
  grace: ReturnType<typeof setTimeout> | null;
  stopped: boolean;
}

export interface LiveSessionManager {
  ensure(id: string, inputUrl: string): Promise<void>;
  acquire(id: string): boolean;
  release(id: string): void;
  has(id: string): boolean;
  playlist(id: string): Promise<string | null>;
  segmentPath(id: string, file: string): string | null;
}

export function createLiveSessionManager(options: {
  binary: string;
  graceMs?: number;
  spawn?: (binary: string, args: string[]) => Spawned;
  tmpRoot?: string;
}): LiveSessionManager {
  const graceMs = options.graceMs ?? SESSION_GRACE_MS;
  const spawnProcess =
    options.spawn ??
    ((binary: string, args: string[]) => {
      const child = nodeSpawn(binary, args, { windowsHide: true, stdio: "ignore" });
      return {
        kill(signal) {
          return child.kill(signal);
        },
        once(event, listener) {
          child.once(event, listener);
        },
      };
    });
  const sessions = new Map<string, Session>();
  const starting = new Map<string, Promise<void>>();

  function stop(session: Session) {
    if (session.stopped) return;
    session.stopped = true;
    if (session.grace) clearTimeout(session.grace);
    session.grace = null;
    sessions.delete(session.id);
    try {
      session.child.kill("SIGKILL");
    } catch {
      // The process has already exited.
    }
    fs.rm(session.dir, { recursive: true, force: true }).catch(() => {});
  }

  function armGrace(session: Session) {
    if (session.stopped) return;
    if (session.grace) clearTimeout(session.grace);
    session.grace = setTimeout(() => stop(session), graceMs);
    session.grace.unref?.();
  }

  async function waitForPlaylist(file: string, session: Session) {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (session.stopped) throw new Error("session stopped");
      try {
        const text = await fs.readFile(file, "utf8");
        if (text.includes(".ts")) return;
      } catch {
        // ffmpeg has not written the playlist yet
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("transcode playlist was not ready");
  }

  async function start(id: string, inputUrl: string) {
    const dir = await fs.mkdtemp(path.join(options.tmpRoot ?? os.tmpdir(), "couchside-live-"));
    const args = liveFfmpegArgs(inputUrl, dir);
    const child = spawnProcess(options.binary, args);
    const session: Session = { id, dir, child, inflight: 0, grace: null, stopped: false };
    sessions.set(id, session);
    child.once("close", () => stop(session));
    child.once("error", () => stop(session));
    try {
      await waitForPlaylist(path.join(dir, "index.m3u8"), session);
    } catch (err) {
      stop(session);
      throw err;
    }
    if (session.inflight === 0) armGrace(session);
  }

  return {
    ensure(id, inputUrl) {
      const existing = sessions.get(id);
      if (existing && !existing.stopped) return Promise.resolve();
      const pending = starting.get(id);
      if (pending) return pending;
      const promise = start(id, inputUrl).finally(() => starting.delete(id));
      starting.set(id, promise);
      return promise;
    },
    acquire(id) {
      const session = sessions.get(id);
      if (!session || session.stopped) return false;
      if (session.grace) {
        clearTimeout(session.grace);
        session.grace = null;
      }
      session.inflight += 1;
      return true;
    },
    release(id) {
      const session = sessions.get(id);
      if (!session || session.stopped) return;
      session.inflight = Math.max(0, session.inflight - 1);
      if (session.inflight === 0) armGrace(session);
    },
    has(id) {
      const session = sessions.get(id);
      return Boolean(session && !session.stopped);
    },
    async playlist(id) {
      const session = sessions.get(id);
      if (!session || session.stopped) return null;
      try {
        const text = await fs.readFile(path.join(session.dir, "index.m3u8"), "utf8");
        return rewriteSessionPlaylist(text, id);
      } catch {
        return null;
      }
    },
    segmentPath(id, file) {
      if (!/^seg\d{1,8}\.ts$/.test(file)) return null;
      const session = sessions.get(id);
      if (!session || session.stopped) return null;
      const full = path.resolve(session.dir, file);
      const root = path.resolve(session.dir) + path.sep;
      if (!full.startsWith(root)) return null;
      return full;
    },
  };
}
