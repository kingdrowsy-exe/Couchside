import type { FastifyInstance, FastifyReply } from "fastify";
import fs from "node:fs";
import { Readable, pipeline } from "node:stream";
import { resolvePlexStreamUrl } from "../clients/plex.js";
import { invalidateSiloStreamUrl, resolveSiloStreamUrl } from "../clients/silo.js";
import { resolveEmbyStreamUrl } from "../clients/emby.js";
import { liveStreamUrl, timeshiftStreamUrl } from "../clients/xtream.js";
import { audioNeedsTranscode, channelNeedsLiveSession, createTsAudioFilter } from "../tsAudioFilter.js";
import { ffmpegBinary, isAudioTranscodeAvailable, peekHead, transcodeAudioToAac } from "../audioTranscode.js";
import { cachedChunk, dedupeLivePlaylist } from "../liveDedupe.js";
import { createLiveSessionManager, deliveryFor, type LiveSessionManager } from "../liveSession.js";
import { hlsSignatureValid, signHlsPath } from "../hlsAuth.js";
import { UnsafeUrlError, assertSafeOutboundUrl, classifyOutboundError, fetchOutbound } from "../outboundUrl.js";

// Enough of a segment's start to be sure of catching its PAT/PMT (they lead each segment).
const PEEK_BYTES = 188 * 64;

function isPlaylist(contentType: string, url: string): boolean {
  return /mpegurl/i.test(contentType) || /\.m3u8(\?|$)/i.test(url);
}

// Xtream/IPTV CDNs vary in whether they send CORS headers, so hls.js (which fetches
// the manifest and every segment via XHR, unlike a plain <video src>) can be blocked
// mid-stream by a provider that doesn't. Proxying everything through this same-origin
// endpoint sidesteps that entirely, and also keeps the upstream credentials/URL out of
// the browser. Playlists are rewritten so every segment/key/nested-playlist reference
// routes back through this proxy too.
function proxiedUrl(absolute: string): string {
  return signHlsPath(absolute);
}

async function fetchChunk(url: string): Promise<Buffer> {
  const { response } = await fetchOutbound(url);
  if (!response.ok) throw new Error(`chunk ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function rewritePlaylist(body: string, baseUrl: string): string {
  const proxied = (raw: string): string => proxiedUrl(new URL(raw, baseUrl).toString());

  return body
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/i, (_m, uri) => `URI="${proxied(uri)}"`);
      }
      return proxied(trimmed);
    })
    .join("\n");
}

// Some providers sit several edge servers behind one playlist URL, and those servers are not in step:
// consecutive requests alternate between a playlist whose newest chunk is N and one whose newest chunk
// is N-1. A player that receives the older list sees the live edge move backwards and jumps back about a
// chunk. So the playlist handed to the player never goes backwards: if an older window arrives shortly
// after a newer one, the newer one is served again (its chunks are still valid for a while).
const MAX_REGRESSION = 6;
const PLAYLIST_MEMORY_MS = 60_000;
const lastPlaylists = new Map<string, { sequence: number; body: string; at: number }>();

function mediaSequence(playlist: string): number | null {
  const m = playlist.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
  return m ? Number(m[1]) : null;
}

function monotonicPlaylist(key: string, rewritten: string, original: string): string {
  const sequence = mediaSequence(original);
  if (sequence === null || /#EXT-X-ENDLIST/.test(original)) return rewritten;

  const now = Date.now();
  const last = lastPlaylists.get(key);
  if (last && now - last.at < PLAYLIST_MEMORY_MS && sequence < last.sequence && last.sequence - sequence <= MAX_REGRESSION) {
    return last.body;
  }

  lastPlaylists.set(key, { sequence, body: rewritten, at: now });
  if (lastPlaylists.size > 200) {
    for (const [k, v] of lastPlaylists) if (now - v.at > PLAYLIST_MEMORY_MS) lastPlaylists.delete(k);
  }
  return rewritten;
}

// Whole-segment transport-stream responses get their unplayable audio tracks stripped (see tsAudioFilter.ts),
// or converted when there is nothing else to fall back to. This changes the body length, so content-length is
// deliberately not forwarded for these.
async function sendTransportStream(raw: Readable, reply: FastifyReply) {
  const { head, stream } = await peekHead(raw, PEEK_BYTES);

  // Audio the browser can't decode with no AAC track to fall back to (e.g. AC-3-only
  // feeds) has to be converted; if that isn't possible, fall through to the filter, which
  // at least keeps the video playable.
  if (isAudioTranscodeAvailable() && audioNeedsTranscode(head)) {
    return reply.send(transcodeAudioToAac(stream));
  }

  const filter = createTsAudioFilter();
  // pipeline (not .pipe) so that when the client goes away and Fastify destroys `filter`,
  // the upstream response is torn down too instead of being left half-read.
  pipeline(stream, filter, () => {});
  return reply.send(filter);
}

async function sendProxiedPlaylist(targetUrl: string, original: string, resolvedUrl: string, reply: FastifyReply) {
  // Repeated chunks are dropped when the playlist is a plain live one; otherwise (or on any trouble) it is
  // passed through as before.
  let prepared: string | null = null;
  try {
    // Off unless UMH_DEDUPE=1: on NFL 09 it dropped every other real chunk and made the picture jump.
    if (process.env.UMH_DEDUPE === "1") {
      prepared = await dedupeLivePlaylist(targetUrl, original, resolvedUrl, proxiedUrl, fetchChunk);
    }
  } catch {
    prepared = null;
  }
  const rewritten = monotonicPlaylist(targetUrl, prepared ?? rewritePlaylist(original, resolvedUrl), original);
  reply.header("content-type", "application/vnd.apple.mpegurl");
  reply.header("cache-control", "no-store");
  return reply.send(rewritten);
}

const LIVE_DECISION_MS = 10 * 60_000;
const liveDecisions = new Map<string, { session: boolean; at: number }>();
let liveSessions: LiveSessionManager | null = null;

function liveSessionManager(): LiveSessionManager | null {
  const binary = ffmpegBinary();
  if (!binary) return null;
  if (!liveSessions) liveSessions = createLiveSessionManager({ binary });
  return liveSessions;
}

function rememberedSession(id: string): boolean | null {
  const hit = liveDecisions.get(id);
  if (!hit) return null;
  if (Date.now() - hit.at > LIVE_DECISION_MS) {
    liveDecisions.delete(id);
    return null;
  }
  return hit.session;
}

function firstMediaUrl(body: string, base: string): string | null {
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    try {
      return new URL(trimmed, base).toString();
    } catch {
      return null;
    }
  }
  return null;
}

async function readLimited(response: Response, max: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (total < max) {
      const next = await reader.read();
      if (next.done) break;
      const buf = Buffer.from(next.value);
      chunks.push(buf);
      total += buf.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).subarray(0, max);
}

async function playlistNeedsSession(body: string, resolved: string, signal?: AbortSignal): Promise<boolean> {
  let mediaBody = body;
  let mediaBase = resolved;
  const first = firstMediaUrl(body, resolved);
  if (!first) return false;
  if (/\.m3u8(\?|$)/i.test(first)) {
    const nested = await fetchOutbound(first, { signal });
    if (!nested.response.ok) return false;
    mediaBody = await nested.response.text();
    mediaBase = nested.url;
  }
  const segment = firstMediaUrl(mediaBody, mediaBase);
  if (!segment || /\.m3u8(\?|$)/i.test(segment)) return false;
  const fetched = await fetchOutbound(segment, { signal, headers: { Range: `bytes=0-${PEEK_BYTES - 1}` } });
  if (!fetched.response.ok && fetched.response.status !== 206) return false;
  const head = await readLimited(fetched.response, PEEK_BYTES);
  return channelNeedsLiveSession(head);
}

function holdSession(reply: FastifyReply, manager: LiveSessionManager, id: string): (() => void) | null {
  if (!manager.acquire(id)) return null;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    manager.release(id);
  };
  reply.raw.once("close", release);
  return release;
}

async function sendSessionPlaylist(reply: FastifyReply, manager: LiveSessionManager, id: string) {
  if (!holdSession(reply, manager, id)) return reply.code(404).send({ error: "stream ended" });
  const body = await manager.playlist(id);
  if (!body) return reply.code(502).send({ error: "transcode playlist was not ready" });
  reply.header("content-type", "application/vnd.apple.mpegurl");
  reply.header("cache-control", "no-store");
  return reply.send(body);
}

async function serveLive(id: string, reply: FastifyReply, range: string | undefined, signal: AbortSignal) {
  const manager = liveSessionManager();
  const url = liveStreamUrl(Number(id));
  if (manager?.has(id)) return sendSessionPlaylist(reply, manager, id);

  const remembered = rememberedSession(id);
  if (!manager || remembered === false) return proxyHlsResource(url, reply, range, signal);

  if (remembered === true) {
    try {
      await manager.ensure(id, url);
      if (signal.aborted) return;
      return sendSessionPlaylist(reply, manager, id);
    } catch (err) {
      if (classifyOutboundError(err, signal) !== "other") throw err;
      liveDecisions.set(id, { session: false, at: Date.now() });
      return proxyHlsResource(url, reply, range, signal);
    }
  }

  const fetched = await fetchOutbound(url, { signal });
  if (!fetched.response.ok) {
    await fetched.response.body?.cancel().catch(() => {});
    return reply.code(502).send({ error: "Failed to reach stream" });
  }
  const contentType = fetched.response.headers.get("content-type") ?? "";
  if (!isPlaylist(contentType, url)) {
    await fetched.response.body?.cancel().catch(() => {});
    return proxyHlsResource(url, reply, range, signal);
  }
  const original = await fetched.response.text();
  let needsSession = false;
  try {
    needsSession = await playlistNeedsSession(original, fetched.url, signal);
  } catch (err) {
    if (classifyOutboundError(err, signal) !== "other") throw err;
    needsSession = false;
  }
  const mode = deliveryFor(needsSession, true);
  liveDecisions.set(id, { session: mode === "session", at: Date.now() });
  if (mode === "session") {
    try {
      await manager.ensure(id, url);
      if (signal.aborted) return;
      return sendSessionPlaylist(reply, manager, id);
    } catch (err) {
      if (classifyOutboundError(err, signal) !== "other") throw err;
      liveDecisions.set(id, { session: false, at: Date.now() });
    }
  }
  return sendProxiedPlaylist(url, original, fetched.url, reply);
}

function abortWhenClientLeaves(reply: FastifyReply): AbortController {
  const controller = new AbortController();
  reply.raw.on("close", () => controller.abort());
  return controller;
}

function settleOutbound(err: unknown, signal: AbortSignal, reply: FastifyReply) {
  const kind = classifyOutboundError(err, signal);
  if (kind === "abort" || reply.sent) return;
  if (kind === "timeout") return reply.code(504).send({ error: "upstream timed out" });
  throw err;
}

async function proxyHlsResource(targetUrl: string, reply: FastifyReply, range?: string, signal?: AbortSignal) {
  // A chunk the playlist step already downloaded (to fingerprint it) is served from memory.
  if (!range) {
    const cached = cachedChunk(targetUrl);
    if (cached) {
      reply.header("content-type", "video/mp2t");
      return sendTransportStream(Readable.from([cached]), reply);
    }
  }

  const fetched = await fetchOutbound(targetUrl, range ? { headers: { range }, signal } : { signal });
  const upstream = fetched.response;
  if (!upstream.ok && upstream.status !== 206) {
    return reply.code(502).send({ error: "Failed to reach stream" });
  }

  const contentType = upstream.headers.get("content-type") ?? "";

  if (isPlaylist(contentType, targetUrl)) {
    // Xtream panels 302/301 the given URL on to the real CDN edge server, so relative
    // segment paths in the playlist must resolve against the post-redirect URL,
    // not the original targetUrl - the origin domain often doesn't serve segments at all.
    const original = await upstream.text();
    return sendProxiedPlaylist(targetUrl, original, fetched.url, reply);
  }

  reply.header("content-type", contentType || "video/mp2t");

  const isTransportStream = /mp2t/i.test(contentType) || /\.ts(\?|$)/i.test(targetUrl);
  if (isTransportStream && !range && upstream.status === 200 && upstream.body) {
    return sendTransportStream(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]), reply);
  }

  const length = upstream.headers.get("content-length");
  if (length) reply.header("content-length", length);
  if (upstream.status === 206) {
    reply.code(206);
    reply.header("accept-ranges", "bytes");
    const contentRange = upstream.headers.get("content-range");
    if (contentRange) reply.header("content-range", contentRange);
  }
  if (!upstream.body) return reply.send();
  return reply.send(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]));
}

export async function streamRoutes(app: FastifyInstance) {
  app.get("/api/stream/live/:id/media/:file", async (request, reply) => {
    const { id, file } = request.params as { id: string; file: string };
    const manager = liveSessionManager();
    const release = manager && holdSession(reply, manager, id);
    if (!manager || !release) return reply.code(404).send({ error: "stream ended" });
    const full = manager.segmentPath(id, file);
    if (!full || !fs.existsSync(full)) {
      release();
      return reply.code(404).send({ error: "segment not ready" });
    }
    reply.header("content-type", "video/mp2t");
    reply.header("cache-control", "no-store");
    return reply.send(fs.createReadStream(full));
  });

  app.get("/api/hls", async (request, reply) => {
    const { u, sig } = request.query as { u?: string; sig?: string };
    if (!u || !hlsSignatureValid(u, sig)) return reply.code(403).send({ error: "forbidden" });
    try {
      assertSafeOutboundUrl(u);
    } catch (err) {
      if (err instanceof UnsafeUrlError) return reply.code(400).send({ error: "That URL is not allowed" });
      throw err;
    }
    const controller = abortWhenClientLeaves(reply);
    try {
      return await proxyHlsResource(u, reply, request.headers.range as string | undefined, controller.signal);
    } catch (err) {
      return settleOutbound(err, controller.signal, reply);
    }
  });

  app.get("/api/stream/live/:id/catchup", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { start, end } = request.query as { start?: string; end?: string };
    const startMs = Number(start);
    const endMs = Number(end);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return reply.code(400).send({ error: "start and end are required" });
    }
    const controller = abortWhenClientLeaves(reply);
    try {
      return await proxyHlsResource(timeshiftStreamUrl(Number(id), startMs, endMs), reply, undefined, controller.signal);
    } catch (err) {
      return settleOutbound(err, controller.signal, reply);
    }
  });

  app.get("/api/stream/:source/:id", async (request, reply) => {
    const { source, id } = request.params as { source: string; id: string };

    if (source === "silo") {
      // Unlike Plex/Xtream, Silo's stream endpoint requires an Authorization header
      // (not just a token embedded in the URL), which a 302 redirect can't hand off to
      // the browser - so we proxy the video through this server instead of redirecting.
      //
      // resolveSiloStreamUrl caches the resolved URL per title (see silo.ts), so a seek -
      // which makes the browser fire a new Range request at this route - reuses the same
      // upstream playback session instead of opening a new one. That's what makes it safe
      // to forward Range/206 here and let the browser seek normally.
      const range = request.headers.range as string | undefined;
      const controller = abortWhenClientLeaves(reply);
      try {
        let { url, accessToken } = await resolveSiloStreamUrl(id);
        const siloHeaders = (token: string): Record<string, string> => {
          const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
          if (range) headers.Range = range;
          return headers;
        };
        let upstream = (await fetchOutbound(url, { headers: siloHeaders(accessToken), signal: controller.signal })).response;

        // The cached URL/session can go stale server-side before our own TTL does - if Silo
        // rejects it, drop the cache entry and resolve (and retry) exactly once more.
        if (upstream.status === 401 || upstream.status === 403) {
          invalidateSiloStreamUrl(id);
          ({ url, accessToken } = await resolveSiloStreamUrl(id));
          upstream = (await fetchOutbound(url, { headers: siloHeaders(accessToken), signal: controller.signal })).response;
        }

        if ((!upstream.ok && upstream.status !== 206) || !upstream.body) {
          return reply.code(502).send({ error: "Failed to reach Silo stream" });
        }
        reply.header("content-type", upstream.headers.get("content-type") ?? "video/mp4");
        const length = upstream.headers.get("content-length");
        if (length) reply.header("content-length", length);
        if (upstream.status === 206) {
          reply.code(206);
          reply.header("accept-ranges", "bytes");
          const contentRange = upstream.headers.get("content-range");
          if (contentRange) reply.header("content-range", contentRange);
        } else {
          reply.header("accept-ranges", "bytes");
        }
        return reply.send(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]));
      } catch (err) {
        return settleOutbound(err, controller.signal, reply);
      }
    }

    if (source === "live") {
      // See the comment on proxyHlsResource: live TV is HLS, played via hls.js, which
      // fetches every segment itself - so it's proxied rather than redirected.
      // HEVC, and audio the browser cannot play, are the exception: one ffmpeg session
      // rewrites that channel to H.264/AAC and this route serves its playlist.
      const controller = abortWhenClientLeaves(reply);
      try {
        return await serveLive(id, reply, request.headers.range as string | undefined, controller.signal);
      } catch (err) {
        return settleOutbound(err, controller.signal, reply);
      }
    }

    if (source === "plex") {
      const url = assertSafeOutboundUrl(await resolvePlexStreamUrl(id)).toString();
      return reply.code(302).redirect(url);
    }

    if (source === "emby") {
      // Unlike Silo, Emby accepts its auth token as a plain URL query param and its
      // stream endpoint natively supports Range requests, so - like Plex - this can be a
      // redirect straight to Emby's own server instead of proxying through this one.
      const url = assertSafeOutboundUrl(await resolveEmbyStreamUrl(id)).toString();
      return reply.code(302).redirect(url);
    }

    return reply.code(400).send({ error: `Unknown source: ${source}` });
  });
}
