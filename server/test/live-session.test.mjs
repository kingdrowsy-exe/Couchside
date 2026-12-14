import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, mock, test } from "node:test";
import {
  SESSION_GRACE_MS,
  createLiveSessionManager,
  deliveryFor,
  liveFfmpegArgs,
  rewriteSessionPlaylist,
} from "../dist/liveSession.js";
import { channelNeedsLiveSession } from "../dist/tsAudioFilter.js";

function tsPacket(pid, payload) {
  const packet = Buffer.alloc(188, 0xff);
  packet[0] = 0x47;
  packet[1] = 0x40 | ((pid >> 8) & 0x1f);
  packet[2] = pid & 0xff;
  packet[3] = 0x10;
  packet[4] = 0;
  payload.copy(packet, 5);
  return packet;
}

function program(types) {
  const streams = types.map((type, index) => ({ type, pid: 0x110 + index }));
  const elementary = Buffer.concat(
    streams.map((stream) => {
      const entry = Buffer.alloc(5);
      entry[0] = stream.type;
      entry[1] = 0xe0 | ((stream.pid >> 8) & 0x1f);
      entry[2] = stream.pid & 0xff;
      entry[3] = 0xf0;
      entry[4] = 0;
      return entry;
    }),
  );
  const sectionLength = 13 + elementary.length;
  const section = Buffer.alloc(3 + sectionLength);
  section[0] = 0x02;
  section[1] = 0xb0 | ((sectionLength >> 8) & 0x0f);
  section[2] = sectionLength & 0xff;
  section[3] = 0x00;
  section[4] = 0x01;
  section[5] = 0xc1;
  section[6] = 0x00;
  section[7] = 0x00;
  section[8] = 0xe1;
  section[9] = 0x00;
  section[10] = 0xf0;
  section[11] = 0x00;
  elementary.copy(section, 12);

  const pat = Buffer.alloc(16);
  pat[0] = 0x00;
  pat[1] = 0xb0;
  pat[2] = 13;
  pat[3] = 0x00;
  pat[4] = 0x01;
  pat[5] = 0xc1;
  pat[8] = 0x00;
  pat[9] = 0x01;
  pat[10] = 0xe1;
  pat[11] = 0x00;
  return Buffer.concat([tsPacket(0, pat), tsPacket(0x100, section)]);
}

describe("live transcode sessions", { concurrency: 1 }, () => {
  test("HEVC or AC-3-only channels use one session and H.264 with AAC stays proxied", () => {
    const h264 = 0x1b;
    const hevc = 0x24;
    const aac = 0x0f;
    const eac3 = 0x87;
    assert.equal(channelNeedsLiveSession(program([h264, aac])), false);
    assert.equal(channelNeedsLiveSession(program([h264, eac3, aac])), false);
    assert.equal(channelNeedsLiveSession(program([hevc, aac])), false);
    assert.equal(channelNeedsLiveSession(program([hevc, eac3, aac])), false);
    assert.equal(channelNeedsLiveSession(program([h264, eac3])), true);
    assert.equal(channelNeedsLiveSession(program([hevc, eac3])), true);
    assert.equal(deliveryFor(false, true), "proxy");
    assert.equal(deliveryFor(true, false), "proxy");
    assert.equal(deliveryFor(true, true), "session");
  });

  test("the session ffmpeg reconnects, copies the video, and only converts the audio", () => {
    const args = liveFfmpegArgs("http://cdn.example/live/1.m3u8", "/tmp/sess");
    assert.equal(args.filter((arg) => arg === "-i").length, 1);
    const input = args.indexOf("-i");
    assert.equal(args[input + 1], "http://cdn.example/live/1.m3u8");
    assert.ok(args.indexOf("-reconnect") < input);
    assert.ok(args.indexOf("-reconnect_streamed") < input);
    assert.ok(args.includes("4xx,5xx"));
    assert.equal(args[args.indexOf("-c:v") + 1], "copy");
    assert.equal(args.includes("-preset"), false);
    assert.equal(args[args.indexOf("-c:a") + 1], "aac");
    assert.equal(args[args.indexOf("-hls_time") + 1], "4");
    assert.equal(args[args.indexOf("-hls_list_size") + 1], "6");
    assert.match(args[args.indexOf("-hls_flags") + 1], /delete_segments/);
    assert.match(args[args.indexOf("-hls_flags") + 1], /omit_endlist/);
    assert.ok(args.indexOf("-c:v") > input);
  });

  test("one process serves the channel and dies after the last viewer leaves", async () => {
    assert.ok(SESSION_GRACE_MS >= 5_000 && SESSION_GRACE_MS <= 20_000);
    const kills = [];
    let spawns = 0;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "couchside-session-test-"));
    const manager = createLiveSessionManager({
      binary: "ffmpeg",
      graceMs: 12_000,
      tmpRoot: root,
      spawn(_binary, args) {
        spawns += 1;
        fs.writeFileSync(args[args.length - 1], "#EXTM3U\n#EXTINF:4,\nseg0003.ts\n");
        return {
          kill(signal) {
            kills.push(signal);
            return true;
          },
          once() {},
        };
      },
    });
    try {
      await manager.ensure("9", "http://cdn.example/live/9.m3u8");
      await manager.ensure("9", "http://cdn.example/live/9.m3u8");
      assert.equal(spawns, 1);
      const playlist = await manager.playlist("9");
      assert.match(playlist, /\/api\/stream\/live\/9\/media\/seg0003\.ts/);
      assert.equal(manager.segmentPath("9", "../index.m3u8"), null);
      assert.equal(path.basename(manager.segmentPath("9", "seg0003.ts")), "seg0003.ts");

      assert.equal(manager.acquire("9"), true);
      assert.equal(manager.acquire("9"), true);
      manager.release("9");
      assert.equal(manager.has("9"), true);
      mock.timers.enable({ apis: ["setTimeout"] });
      manager.release("9");
      mock.timers.tick(11_999);
      assert.deepEqual(kills, []);
      assert.equal(manager.has("9"), true);
      mock.timers.tick(1);
      assert.deepEqual(kills, ["SIGKILL"]);
      assert.equal(manager.has("9"), false);
      assert.equal(manager.segmentPath("9", "seg0003.ts"), null);
    } finally {
      mock.timers.reset();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("session playlists point segment and map URIs at the live route", () => {
    const rewritten = rewriteSessionPlaylist('#EXT-X-MAP:URI="/tmp/init.mp4"\nseg0001.ts\n', "4");
    assert.match(rewritten, /URI="\/api\/stream\/live\/4\/media\/init\.mp4"/);
    assert.match(rewritten, /^\/api\/stream\/live\/4\/media\/seg0001\.ts$/m);
  });
});
